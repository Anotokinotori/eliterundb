// 録画1本から、ロードの区間を出す（MEAS-DEC-0013・DK-0030。縮めと判定は DK-0025）。
//
// 流れは、検証と同じ2段階。
// 1. キーフレームだけをデコードして、ゲームの画面の範囲を探す（黒い帯と、重ねた表示を外す）。
// 2. 全部のコマをデコードして、範囲を切り取って縮め、1コマずつ判定する。終わったら、区間を組み立てる。
// 切り取り・縮め・判定・区間は、芯（WebAssembly）の中。ここは、読んで・デコードして・写して・渡すだけ。
import type { AreaResult, Core, LoadSegment } from './core.ts';
import { copyFrame } from './frame.ts';
import { type OpenedVideo, openVideo, RecordingError } from './reader.ts';

export type Phase = 'area' | 'scan';

/** 進み具合。 */
export interface Progress {
  phase: Phase;
  /** 0〜1（その段階の中の、時刻で見た進み）。 */
  fraction: number;
  /** その段階で、判定に渡したコマの数。 */
  frames: number;
}

export interface AnalyzeOptions {
  onProgress?: (p: Progress) => void;
  signal?: AbortSignal;
}

/** 録画1本の解析の結果。時刻は、録画の時刻（マイクロ秒の整数。デコーダが返すコマの時刻と同じ物差し）。 */
export interface AnalysisResult {
  segments: LoadSegment[];
  /** ゲームの画面の範囲探しの結果。 */
  area: AreaResult;
  /** 判定に渡したコマの数。 */
  frames: number;
  /** 判定に渡したコマの、いちばん早い時刻と、いちばん遅い時刻（コマが無ければ null）。 */
  firstFrameUs: number | null;
  lastFrameUs: number | null;
  /**
   * 入れ物に書かれた、映像の終わりの時刻（分からなければ null）。
   * 後ろが切れた録画は、読めた所までで結果を返す（そのとき、この値は null になることがある。DK-0030）。
   */
  declaredEndUs: number | null;
  video: {
    codec: string;
    /** 回す前の画素の数（最初のコマ）。 */
    width: number;
    height: number;
    /** 入れ物に書かれた向き：回転（時計回り）と、そのあとの左右の反転。 */
    rotation: number;
    flip: boolean;
    /** デコーダに頼んだもの（prefer-software が使えないときは no-preference）。 */
    hardwareAcceleration: HardwareAcceleration;
  };
}

/** デコーダの待ち行列の上限（検証と同じ）。 */
const QUEUE_KEY = 4;
const QUEUE_ALL = 16;
/** 写し終わっていないコマの上限。デコーダのコマを長く持つと、デコーダが止まることがある。 */
const MAX_PENDING = 4;
/** 進み具合を知らせる間隔（ミリ秒）。 */
const PROGRESS_MS = 200;

/**
 * 録画1本を解析する。
 * デコーダは、ソフトウェアを先に頼む（コマを CPU のメモリで受けるので、写すのが速い。ハードウェアのデコーダのコマは、
 * 写すのに時間がかかる）。使えない形式（HEVC など）では、ブラウザに任せる。どちらでも、コマの値は同じになるはず
 * （H.264・HEVC・VP9・AV1 のデコードは、規格で値まで決まっている）。
 */
export async function analyzeVideo(core: Core, file: Blob, options: AnalyzeOptions = {}): Promise<AnalysisResult> {
  const { signal } = options;
  signal?.throwIfAborted();
  if (typeof VideoDecoder === 'undefined') {
    throw new RecordingError('unsupported', 'このブラウザには、動画を1コマずつ読む機能（WebCodecs）がありません。');
  }
  const video = await openVideo(file);
  const session = core.session();
  try {
    const hw = await pickAcceleration(video.config);
    if (!hw) throw new RecordingError('unsupported', `この端末では、この動画の形式（${video.codec}）を読めません。`);
    const report = progressReporter(video, options.onProgress);
    const size = { width: 0, height: 0 };
    const track = { rotation: video.rotation, flip: video.flip };

    // 1. ゲームの画面の範囲。
    let keyframes = 0;
    await decodeAll(video.config, hw, video.keyChunks(), QUEUE_KEY, signal, async (frame) => {
      const shape = await copyFrame(frame, session, track);
      session.pushKeyframe(shape);
      keyframes++;
      report('area', frame.timestamp, keyframes);
    });
    const area = session.finishArea();

    // 2. 全部のコマ。
    let frames = 0;
    let firstFrameUs: number | null = null;
    let lastFrameUs: number | null = null;
    await decodeAll(video.config, hw, video.chunks(), QUEUE_ALL, signal, async (frame) => {
      const ts = frame.timestamp;
      const shape = await copyFrame(frame, session, track);
      if (frames === 0) {
        size.width = shape.width;
        size.height = shape.height;
      }
      session.pushFrame(ts, shape);
      frames++;
      firstFrameUs = firstFrameUs === null ? ts : Math.min(firstFrameUs, ts);
      lastFrameUs = lastFrameUs === null ? ts : Math.max(lastFrameUs, ts);
      report('scan', ts, frames);
    });
    report('scan', null, frames);

    return {
      segments: session.finish(),
      area,
      frames,
      firstFrameUs,
      lastFrameUs,
      declaredEndUs: video.endUs,
      video: { codec: video.codec, ...size, ...track, hardwareAcceleration: hw },
    };
  } finally {
    session.free();
    video.close();
  }
}

async function pickAcceleration(config: VideoDecoderConfig): Promise<HardwareAcceleration | null> {
  for (const hardwareAcceleration of ['prefer-software', 'no-preference'] as const) {
    const r = await VideoDecoder.isConfigSupported({ ...config, hardwareAcceleration }).catch(() => null);
    if (r?.supported) return hardwareAcceleration;
  }
  return null;
}

function progressReporter(video: OpenedVideo, onProgress: AnalyzeOptions['onProgress']) {
  let last = 0;
  const span = video.firstUs !== null && video.endUs !== null && video.endUs > video.firstUs ? video.endUs - video.firstUs : null;
  return (phase: Phase, ts: number | null, frames: number) => {
    if (!onProgress) return;
    const now = performance.now();
    if (ts !== null && now - last < PROGRESS_MS) return;
    last = now;
    const fraction = ts === null ? 1 : span === null ? 0 : Math.min(1, Math.max(0, (ts - (video.firstUs ?? 0)) / span));
    onProgress({ phase, fraction, frames });
  };
}

/**
 * パケットを順にデコードし、出てきたコマを、1つずつ順に `onFrame` へ渡す（前のコマが終わってから次）。
 * コマは、`onFrame` のあとに閉じる。デコーダのエラー・`onFrame` のエラー・止める合図のどれかで、止まって投げる。
 * デコーダのエラーは、`RecordingError` にして投げる（設定を受けない＝unsupported、途中でデコードできない＝broken）。
 */
async function decodeAll(
  config: VideoDecoderConfig,
  hardwareAcceleration: HardwareAcceleration,
  chunks: AsyncGenerator<EncodedVideoChunk>,
  maxQueue: number,
  signal: AbortSignal | undefined,
  onFrame: (frame: VideoFrame) => Promise<void>,
): Promise<void> {
  let failure: { error: unknown } | null = null;
  let chain: Promise<void> = Promise.resolve();
  let pending = 0;
  // デコーダの空きを待っている所を、エラーのときに起こす。
  let wake = () => {};
  const fail = (error: unknown) => {
    failure ??= { error };
    wake();
  };
  const decoder = new VideoDecoder({
    output: (frame) => {
      pending++;
      chain = chain.then(async () => {
        try {
          if (!failure && !signal?.aborted) await onFrame(frame);
        } catch (e) {
          fail(e);
        } finally {
          frame.close();
          pending--;
        }
      });
    },
    error: (e) => fail(decodeError(e)),
  });
  try {
    try {
      decoder.configure({ ...config, hardwareAcceleration });
    } catch (e) {
      throw decodeError(e);
    }
    for await (const chunk of chunks) {
      if (failure || signal?.aborted) break;
      while (!failure && (decoder.decodeQueueSize > maxQueue || pending > MAX_PENDING)) {
        await (pending > MAX_PENDING
          ? chain
          : new Promise<void>((resolve) => {
              wake = resolve;
              dequeued(decoder).then(resolve, resolve);
            }));
      }
      if (failure) break;
      try {
        decoder.decode(chunk);
      } catch (e) {
        fail(decodeError(e));
      }
    }
    if (!failure && !signal?.aborted) await decoder.flush().catch((e: unknown) => fail(decodeError(e)));
    await chain;
  } finally {
    await chunks.return(undefined);
    if (decoder.state !== 'closed') decoder.close();
    await chain;
  }
  signal?.throwIfAborted();
  if (failure) throw (failure as { error: unknown }).error;
}

/** デコーダが投げた・知らせたものを、`RecordingError` にする。 */
function decodeError(e: unknown): RecordingError {
  if (e instanceof RecordingError) return e;
  if (e instanceof Error && e.name === 'NotSupportedError') {
    return new RecordingError('unsupported', 'この端末では、この動画の形式をデコードできません。', { cause: e });
  }
  return new RecordingError('broken', 'この動画は、途中でデコードできなくなりました（ファイルが壊れているかもしれません）。', { cause: e });
}

function dequeued(decoder: VideoDecoder): Promise<void> {
  if ('ondequeue' in decoder) {
    return new Promise((resolve) => decoder.addEventListener('dequeue', () => resolve(), { once: true }));
  }
  return new Promise((resolve) => setTimeout(resolve, 1));
}

