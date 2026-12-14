// ロードの判定の芯（Rust を WebAssembly に組み立てたもの）を、型つきで呼ぶ窓口（DK-0013・DK-0025）。
//
// 芯の入口は、C の形の関数だけ（crates/load-detect-wasm）。ここは、その関数を呼ぶ薄い橋で、判定の中身は持たない。
// - 縮める所も芯の中（crates/load-detect の shrink）。ここは、読んだコマの1面を、芯のメモリへ写すだけ。
// - 時刻は、マイクロ秒の整数。端数のある値は、芯が断る。

/** 芯の入口の形の版。芯の側（ABI_VERSION）と合わなければ、読み込みで止める。 */
export const CORE_ABI_VERSION = 2;

/** 升目の大きさ（芯の GRID_W・GRID_H）。 */
export const GRID_W = 64;
export const GRID_H = 36;

/** 芯が出す関数（crates/load-detect-wasm の ld_*）。 */
interface CoreExports {
  memory: WebAssembly.Memory;
  ld_abi_version(): number;
  ld_new(): number;
  ld_free(ctx: number): void;
  ld_area_finish(ctx: number): number;
  ld_finish(ctx: number): number;
  ld_out_ptr(ctx: number): number;
  ld_out_len(ctx: number): number;
  ld_frame_buf(ctx: number, len: number): number;
  ld_area_push_frame(ctx: number, sample: number, width: number, height: number, offset: number, stride: number, orient: number): number;
  ld_frame_push_frame(
    ctx: number,
    tsUs: number,
    sample: number,
    width: number,
    height: number,
    offset: number,
    stride: number,
    orient: number,
  ): number;
}

const EXPORT_NAMES = [
  'ld_abi_version',
  'ld_new',
  'ld_free',
  'ld_area_finish',
  'ld_finish',
  'ld_out_ptr',
  'ld_out_len',
  'ld_frame_buf',
  'ld_area_push_frame',
  'ld_frame_push_frame',
] as const;

/** 芯が返す負の値。 */
const ERR_BAD_TIME = -1;
const ERR_BAD_FRAME = -3;

/** 面の画素の形（芯の sample の番号）。 */
export const Sample = {
  /** YUV の明るさの面。8 ビット・狭い範囲。 */
  Y8Limited: 1,
  Y8Full: 2,
  Y10Limited: 3,
  Y10Full: 4,
  Y12Limited: 5,
  Y12Full: 6,
  /** 色の面（1点4バイト）。 */
  Rgba: 7,
  Bgra: 8,
} as const;
export type SampleCode = (typeof Sample)[keyof typeof Sample];

/** 読んだコマの1面の形（芯のメモリに写したもの）。 */
export interface PlaneShape {
  sample: SampleCode;
  /** 回す前の画素の数。 */
  width: number;
  height: number;
  /** 最初の行の始まりと、行の間隔（バイト）。 */
  offset: number;
  stride: number;
  /** 時計回りの回転（0・90・180・270）。 */
  rotation: number;
  /** 左右の反転（回転のあと）。 */
  flip: boolean;
}

/** 升目の単位の四角（右と下は含まない）。 */
export interface GridRect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** ゲームの画面の範囲を探した結果。 */
export interface AreaResult {
  /** 範囲が決まったか（決まらなければ、画面の全部を使う）。 */
  found: boolean;
  /** 見たキーフレームの数。 */
  keyframes: number;
  /** ロード画面の候補になったキーフレームの数。 */
  candidates: number;
  /** 黒い帯を外した残り。 */
  bars: GridRect;
  /** 次のコマで切り取る所（決まらなければ、画面の全部）。 */
  game: GridRect;
}

export type LoadKind = 'night' | 'day';

/** ロードの区間。時刻は、コマの時刻と同じ物差し（マイクロ秒）。 */
export interface LoadSegment {
  kind: LoadKind;
  /** ロード画面になった最初のコマの時刻。 */
  startUs: number;
  /** ロード画面でなくなった最初のコマの時刻（最後まで続いたときは、最後のコマの時刻に1コマぶんを足した所）。 */
  endUs: number;
}

/** 芯が断った。 */
export class CoreError extends Error {
  override name = 'CoreError';
}

/**
 * 読み込んだ芯。録画ごとに `session()` で作業の場所を作る。
 * 読み込みは、Vite の `?init`（`import initWasm from './generated/load-detect.wasm?init'`）で行い、出したものを `fromExports` に渡す。
 */
export class Core {
  readonly #x: CoreExports;

  private constructor(x: CoreExports) {
    this.#x = x;
  }

  /** 芯が出したものから作る。形か版が合わなければ、投げる。 */
  static fromExports(exports: Record<string, unknown>): Core {
    if (!(exports.memory instanceof WebAssembly.Memory) || EXPORT_NAMES.some((n) => typeof exports[n] !== 'function')) {
      throw new CoreError('判定の芯の形が、思っていたものと違います。');
    }
    const x = exports as unknown as CoreExports;
    const v = x.ld_abi_version();
    if (v !== CORE_ABI_VERSION) {
      throw new CoreError(`判定の芯の版が合いません（芯は ${v}、画面は ${CORE_ABI_VERSION}）。`);
    }
    return new Core(x);
  }

  /** 録画1本ぶんの作業の場所を作る。使い終わったら `free()`。 */
  session(): CoreSession {
    return new CoreSession(this.#x);
  }
}

/** 録画1本ぶんの作業の場所。どの呼び出しも、前の呼び出しが終わってから呼ぶ（写す所は1つ）。 */
export class CoreSession {
  readonly #x: CoreExports;
  #ctx: number;

  constructor(x: CoreExports) {
    this.#x = x;
    this.#ctx = x.ld_new();
  }

  #live(): number {
    if (!this.#ctx) throw new CoreError('作業の場所は、もう返しました。');
    return this.#ctx;
  }

  /** 面を写す所を、len バイト用意して、その見え方を返す（メモリが増えると、前の見え方は使えなくなる）。 */
  frameBuffer(len: number): Uint8Array {
    const ptr = this.#x.ld_frame_buf(this.#live(), len);
    return new Uint8Array(this.#x.memory.buffer, ptr, len);
  }

  /** `frameBuffer` に写したコマ（画面の全部）を、範囲探しのキーフレームとして渡す。 */
  pushKeyframe(shape: PlaneShape): void {
    const r = this.#x.ld_area_push_frame(this.#live(), shape.sample, shape.width, shape.height, shape.offset, shape.stride, orientCode(shape));
    if (r === ERR_BAD_FRAME) throw new CoreError('コマの形を、判定の芯が受けられません。');
    if (r < 0) throw new CoreError(`判定の芯が断りました（${r}）。`);
  }

  /** 範囲探しを終える。次のコマからは、決まった範囲を切り取る。 */
  finishArea(): AreaResult {
    const found = this.#x.ld_area_finish(this.#live()) === 1;
    const o = this.#out();
    const rect = (i: number): GridRect => ({ x0: o[i] ?? 0, y0: o[i + 1] ?? 0, x1: o[i + 2] ?? 0, y1: o[i + 3] ?? 0 });
    return { found, keyframes: o[0] ?? 0, candidates: o[1] ?? 0, bars: rect(2), game: rect(6) };
  }

  /** `frameBuffer` に写したコマを、時刻 tsUs（マイクロ秒の整数）のコマとして渡す。返すのは、そのコマの判定。 */
  pushFrame(tsUs: number, shape: PlaneShape): LoadKind | null {
    const r = this.#x.ld_frame_push_frame(
      this.#live(),
      tsUs,
      shape.sample,
      shape.width,
      shape.height,
      shape.offset,
      shape.stride,
      orientCode(shape),
    );
    if (r === ERR_BAD_TIME) throw new CoreError(`コマの時刻を、判定の芯が受けられません（${tsUs}）。`);
    if (r === ERR_BAD_FRAME) throw new CoreError('コマの形を、判定の芯が受けられません。');
    if (r < 0) throw new CoreError(`判定の芯が断りました（${r}）。`);
    return r === 1 ? 'night' : r === 2 ? 'day' : null;
  }

  /** 受けたコマの全部から、ロードの区間を組み立てる（何度呼んでもよい）。 */
  finish(): LoadSegment[] {
    const n = this.#x.ld_finish(this.#live());
    const o = this.#out();
    const segs: LoadSegment[] = [];
    for (let i = 0; i < n; i++) {
      segs.push({ kind: o[i * 3] === 1 ? 'night' : 'day', startUs: o[i * 3 + 1] ?? 0, endUs: o[i * 3 + 2] ?? 0 });
    }
    return segs;
  }

  /** 作業の場所を返す。 */
  free(): void {
    if (this.#ctx) this.#x.ld_free(this.#ctx);
    this.#ctx = 0;
  }

  #out(): Float64Array {
    const ctx = this.#live();
    const len = this.#x.ld_out_len(ctx);
    return new Float64Array(this.#x.memory.buffer, this.#x.ld_out_ptr(ctx), len).slice();
  }
}

/** 向きの番号：下の2ビットが、時計回りの回転÷90。その上の1ビットが、左右の反転。 */
export function orientCode({ rotation, flip }: Pick<PlaneShape, 'rotation' | 'flip'>): number {
  const r = (((Math.round(rotation / 90) % 4) + 4) % 4) as number;
  return r | (flip ? 4 : 0);
}
