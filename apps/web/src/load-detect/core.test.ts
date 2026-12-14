// 判定の芯（組み立てた WebAssembly）を、窓口（core.ts）から呼ぶ試験。Node の中で動かす（ブラウザの中で動かすのは、
// リポジトリの外の道具で確かめた。DK-0025）。芯の中身の試験は、Rust の側にある。
import initWasm from './generated/load-detect.wasm?init';
import { beforeAll, describe, expect, test } from 'vitest';
import { Core, CoreError, type CoreSession, GRID_H, GRID_W, orientCode, type PlaneShape, Sample } from './core.ts';
import { combineOrientation, type Orientation, sampleFor } from './frame.ts';

let core: Core;
beforeAll(async () => {
  core = Core.fromExports((await initWasm()).exports);
});

/** 横 w・縦 h の 8 ビットの Y の面を、芯のメモリに書く。f(x, y) が値。 */
function writeY(s: CoreSession, w: number, h: number, f: (x: number, y: number) => number, sample: 1 | 2 = Sample.Y8Full): PlaneShape {
  const buf = s.frameBuffer(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) buf[y * w + x] = f(x, y);
  return { sample, width: w, height: h, offset: 0, stride: w, rotation: 0, flip: false };
}

describe('判定の芯の窓口', () => {
  test('升目の大きさと、入口の版', async () => {
    expect([GRID_W, GRID_H]).toEqual([64, 36]);
    const instance = await initWasm();
    expect(Core.fromExports(instance.exports)).toBeInstanceOf(Core);
    // 版の違う芯と、関数の足りない芯は、読み込みで止める。
    expect(() => Core.fromExports({ ...instance.exports, ld_abi_version: () => 1 })).toThrow(/版が合いません/);
    expect(() => Core.fromExports({ ...instance.exports, ld_frame_push_frame: undefined })).toThrow(/形が/);
    // 中身の無い WebAssembly（関数を出さない）も止める。
    const empty = await WebAssembly.instantiate(new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]), {});
    expect(() => Core.fromExports(empty.instance.exports)).toThrow(CoreError);
  });

  test('読んだコマのまま渡して、範囲を切り取り、区間を返す', () => {
    const s = core.session();
    try {
      // 320×180。上下 30 画素が黒い帯。内側の左 50 画素に、重ねた表示（ロード中も 128）。
      const busy = (x: number, y: number, k: number) => 30 + (((Math.floor(x / 5) * 37 + Math.floor(y / 5) * 11 + k * 101) % 8) * 28);
      const draw = (load: number | null, k: number) => (x: number, y: number) =>
        y < 30 || y >= 150 ? 0 : x < 50 ? 128 : (load ?? busy(x, y, k));
      for (let k = 0; k < 12; k++) s.pushKeyframe(writeY(s, 320, 180, draw(k % 3 === 0 ? 8 : null, k)));
      const area = s.finishArea();
      expect(area.found).toBe(true);
      expect(area.keyframes).toBe(12);
      expect(area.bars).toEqual({ x0: 0, y0: 6, x1: 64, y1: 30 });
      expect(area.game).toEqual({ x0: 10, y0: 6, x1: 64, y1: 30 });

      // 0.5 秒の絵、1 秒の昼、0.5 秒の絵（60 コマ毎秒）。
      const kinds = [];
      for (let i = 0; i < 120; i++) {
        const load = i >= 30 && i < 90 ? 250 : null;
        kinds.push(s.pushFrame(i * 16_667, writeY(s, 320, 180, draw(load, i))));
      }
      expect(kinds.slice(28, 32)).toEqual([null, null, 'day', 'day']);
      expect(s.finish()).toEqual([{ kind: 'day', startUs: 30 * 16_667, endUs: 90 * 16_667 }]);
    } finally {
      s.free();
    }
  });

  test('受けられない時刻と形は、投げて、数えない', () => {
    const s = core.session();
    try {
      const ok = writeY(s, 64, 36, () => 0);
      expect(s.pushFrame(0, ok)).toBe('night');
      expect(() => s.pushFrame(0.5, ok)).toThrow(CoreError);
      expect(() => s.pushFrame(1, { ...ok, height: 37 })).toThrow(CoreError);
      expect(() => s.pushFrame(1, { ...ok, stride: 63 })).toThrow(CoreError);
      expect(() => s.pushKeyframe({ ...ok, sample: Sample.Y10Full })).toThrow(CoreError);
      expect(s.finishArea().keyframes).toBe(0);
    } finally {
      s.free();
    }
    expect(() => s.finish()).toThrow(CoreError);
  });

  test('狭い範囲の Y は、広げてから判定する', () => {
    const s = core.session();
    try {
      // 狭い範囲の 16 は黒（0）、235 は白（255）。
      expect(s.pushFrame(0, writeY(s, 64, 36, () => 235, Sample.Y8Limited))).toBe('day');
      expect(s.pushFrame(1, writeY(s, 64, 36, () => 16, Sample.Y8Limited))).toBe('night');
      // 狭い範囲の 110 は (110-16)*255/219 ≒ 109.45 → 109。夜の上限（100）を超える。
      expect(s.pushFrame(2, writeY(s, 64, 36, () => 110, Sample.Y8Limited))).toBe(null);
      // 狭い範囲の 102 は (102-16)*255/219 ≒ 100.1 → 100 で夜。広い範囲として読めば 102 で、夜でない。
      expect(s.pushFrame(3, writeY(s, 64, 36, () => 102, Sample.Y8Limited))).toBe('night');
      expect(s.pushFrame(4, writeY(s, 64, 36, () => 102, Sample.Y8Full))).toBe(null);
    } finally {
      s.free();
    }
  });

  test('向きの番号', () => {
    expect(orientCode({ rotation: 0, flip: false })).toBe(0);
    expect(orientCode({ rotation: 90, flip: false })).toBe(1);
    expect(orientCode({ rotation: 270, flip: true })).toBe(7);
    expect(orientCode({ rotation: -90, flip: false })).toBe(3);
    expect(orientCode({ rotation: 360, flip: false })).toBe(0);
  });
});

describe('コマの形から、芯に渡す画素の形', () => {
  test('YUV は明るさの面、RGB は色の面、ほかは null', () => {
    expect(sampleFor('I420', false)).toBe(Sample.Y8Limited);
    expect(sampleFor('NV12', null)).toBe(Sample.Y8Limited);
    expect(sampleFor('NV12', true)).toBe(Sample.Y8Full);
    expect(sampleFor('I420P10', false)).toBe(Sample.Y10Limited);
    expect(sampleFor('I444P12', true)).toBe(Sample.Y12Full);
    expect(sampleFor('RGBA', null)).toBe(Sample.Rgba);
    expect(sampleFor('BGRX', true)).toBe(Sample.Bgra);
    expect(sampleFor(null, false)).toBe(null);
    expect(sampleFor('XYZ', false)).toBe(null);
  });
});

describe('コマの向きと、入れ物の向きを重ねる', () => {
  // 向きを、点を動かす 2×2 の行列にする（回転のあとに、左右の反転）。
  type M = [number, number, number, number];
  const mul = (a: M, b: M): M => [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
  ];
  const ROT: Record<number, M> = { 0: [1, 0, 0, 1], 90: [0, -1, 1, 0], 180: [-1, 0, 0, -1], 270: [0, 1, -1, 0] };
  // 掛け算で出る −0 を、0 にそろえる（toEqual は、0 と −0 を別のものとみる）。
  const plain = (m: M): number[] => m.map((v) => v + 0);
  const matrix = (o: Orientation): M => mul(o.flip ? [-1, 0, 0, 1] : [1, 0, 0, 1], ROT[o.rotation] ?? [0, 0, 0, 0]);
  const all: Orientation[] = [0, 90, 180, 270].flatMap((rotation) => [false, true].map((flip) => ({ rotation, flip })));

  test('先にコマの向き、あとに入れ物の向きをかけたものと、同じになる（64 通り）', () => {
    for (const frame of all) {
      for (const track of all) {
        const got = combineOrientation(frame, track);
        expect([0, 90, 180, 270]).toContain(got.rotation);
        expect(plain(matrix(got)), `${JSON.stringify(frame)} ${JSON.stringify(track)}`).toEqual(plain(mul(matrix(track), matrix(frame))));
      }
    }
  });

  test('コマに向きが無ければ、入れ物の向きのまま', () => {
    for (const track of all) expect(combineOrientation({ rotation: 0, flip: false }, track)).toEqual(track);
  });
});
