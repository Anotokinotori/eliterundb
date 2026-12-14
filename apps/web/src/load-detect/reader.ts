// 録画のファイルを、デコーダに渡すパケットに分ける所（DK-0013）。動画を分けて読む部品（Mediabunny）は、ここでだけ使う
// （部品を替えるときは、このファイルだけを書き換える）。
//
// - ファイルは、大きな塊で読む（部品の先読みを、続けて読むと大きくなる形にする。Safari と iOS のブラウザで、
//   小さく何度も読まないように。DK-0013）。ファイルの全部をメモリに載せない。
// - 入れ物に書かれた向き（回転と、左右の反転）は、デコーダの設定に入らないので、別に返す（縮める所で重ねる）。
// - パケットの時刻は、部品が入れ物の時刻から作るマイクロ秒の整数（EncodedVideoChunk の timestamp）のまま。
import { ALL_FORMATS, CustomSource, EncodedPacketSink, Input } from 'mediabunny';

/** 読めない録画。 */
export class RecordingError extends Error {
  override name = 'RecordingError';
  constructor(
    /** no-video：動画の映像が無い。unsupported：この端末では読めない形式。 */
    readonly code: 'no-video' | 'unsupported',
    message: string,
  ) {
    super(message);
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
      async *keyChunks() {
        for (let p = await sink.getFirstKeyPacket(); p; p = await sink.getNextKeyPacket(p)) {
          yield p.toEncodedVideoChunk();
        }
      },
      async *chunks() {
        for await (const p of sink.packets()) yield p.toEncodedVideoChunk();
      },
      close: () => input.dispose(),
    };
  } catch (e) {
    input.dispose();
    throw e;
  }
}
