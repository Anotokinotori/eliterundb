// 録画のファイルを、デコーダに渡すパケットに分ける所（DK-0013・DK-0030）。動画を分けて読む部品（Mediabunny）は、ここでだけ使う
// （部品を替えるときは、このファイルだけを書き換える）。
//
// - ファイルは、大きな塊で読む（部品の先読みを、続けて読むと大きくなる形にする。Safari と iOS のブラウザで、
//   小さく何度も読まないように。DK-0013）。ファイルの全部をメモリに載せない。
// - 入れ物に書かれた向き（回転と、左右の反転）は、デコーダの設定に入らないので、別に返す（縮める所で重ねる）。
// - パケットの時刻は、部品が入れ物の時刻から作るマイクロ秒の整数（EncodedVideoChunk の timestamp）のまま。
// - 部品が投げるものは、ここで `RecordingError` に包む（呼ぶ側は、部品の例外の名前を知らなくてよい）。
import { ALL_FORMATS, CustomSource, EncodedPacketSink, Input, UnsupportedInputFormatError } from 'mediabunny';

/**
 * 読めない録画。
 * - no-video：動画の映像が無い。
 * - unsupported：読めない形式（ファイルの形式が分からない・この端末では、この形式をデコードできない）。
 * - broken：途中で読めなくなった（ファイルが壊れている・途中でデコードできなくなった・ファイルを読めなくなった）。
 */
export class RecordingError extends Error {
  override name = 'RecordingError';
  constructor(
    readonly code: 'no-video' | 'unsupported' | 'broken',
    message: string,
    options?: { cause?: unknown },
  ) {
    super(message, options);
  }
}

/** 読んでいる途中に投げられたものを、`RecordingError` にする（止める合図と、もう包んであるものは、そのまま）。 */
export function asRecordingError(e: unknown): unknown {
  if (e instanceof RecordingError) return e;
  if (e instanceof Error && e.name === 'AbortError') return e;
  if (e instanceof UnsupportedInputFormatError) {
    return new RecordingError('unsupported', 'このファイルは、動画として読めません（形式が分かりません）。', { cause: e });
  }
  return new RecordingError('broken', 'この動画は、途中で読めなくなりました（ファイルが壊れているかもしれません）。', { cause: e });
}

/** 流れの途中で投げられたものを、`RecordingError` にして投げ直す。 */
export async function* guarded<T>(source: AsyncIterable<T>): AsyncGenerator<T> {
  try {
    yield* source;
  } catch (e) {
    throw asRecordingError(e);
  }
}

/** 開いた録画。使い終わったら `close()`。 */
export interface OpenedVideo {
  /** 符号の文字列（avc1.640028 など）。 */
  readonly codec: string;
  /** デコーダの設定（向きは入らない）。 */
  readonly config: VideoDecoderConfig;
  /** 入れ物に書かれた回転（時計回り。0・90・180・270）。 */
  readonly rotation: number;
  /** 入れ物に書かれた、左右の反転（回転のあと）。 */
  readonly flip: boolean;
  /** 最初のコマの時刻と、終わりの時刻（マイクロ秒。分からなければ null）。進み具合の目安。 */
  readonly firstUs: number | null;
  readonly endUs: number | null;
  /** キーフレームのパケットだけ（頭から順に）。 */
  keyChunks(): AsyncGenerator<EncodedVideoChunk>;
  /** 全部のパケット（デコードの順）。 */
  chunks(): AsyncGenerator<EncodedVideoChunk>;
  close(): void;
}

/** 1回に読む塊の上限（部品の先読みの上限と同じ桁。メモリに持つのは、多くてもこの数倍）。 */
const MAX_CACHE = 64 * 1024 * 1024;

export async function openVideo(file: Blob): Promise<OpenedVideo> {
  const source = new CustomSource({
    getSize: () => file.size,
    read: async (start, end) => new Uint8Array(await file.slice(start, end).arrayBuffer()),
    prefetchProfile: 'network',
    maxCacheSize: MAX_CACHE,
  });
  const input = new Input({ source, formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) throw new RecordingError('no-video', '動画の映像が見つかりません。');
    const codec = (await track.getCodecParameterString()) ?? '';
    const config = await track.getDecoderConfig();
    if (!config) throw new RecordingError('unsupported', `この動画の形式（${codec || '不明'}）は、読めません。`);
    const rotation = await track.getRotation();
    const flip = await track.getFlip();
    const first = await track.getFirstTimestampOrNull();
    const end = await track.computeDurationOrNull();
    const sink = new EncodedPacketSink(track);
    return {
      codec,
      config,
      rotation,
      flip,
      firstUs: first === null ? null : Math.round(first * 1e6),
      endUs: end === null ? null : Math.round(end * 1e6),
      keyChunks: () => guarded(keyPackets(sink)),
      chunks: () => guarded(allPackets(sink)),
      close: () => input.dispose(),
    };
  } catch (e) {
    input.dispose();
    throw asRecordingError(e);
  }
}

async function* keyPackets(sink: EncodedPacketSink): AsyncGenerator<EncodedVideoChunk> {
  for (let p = await sink.getFirstKeyPacket(); p; p = await sink.getNextKeyPacket(p)) {
    yield p.toEncodedVideoChunk();
  }
}

async function* allPackets(sink: EncodedPacketSink): AsyncGenerator<EncodedVideoChunk> {
  for await (const p of sink.packets()) yield p.toEncodedVideoChunk();
}
