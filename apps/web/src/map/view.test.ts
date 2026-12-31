import { MAP_CELL } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import { tilesOf } from './fakes.ts';
import { aimed, boxOf, fitZoom, groundOf, kept, limitsOf, middleOf, NO_SIDES, openOf, pointOf, scaleOf, type Sides, sidesOf, spotOf, stretched, type View, zoomedAt } from './view.ts';

// 地図の視点の計算（DK-0174）。場所はゲームの座標、点は画面の px。

const GROUND = groundOf(tilesOf());
const SIZE = { width: 1440, height: 900 };
const SIDES: Sides = { top: 60, right: 20, bottom: 0, left: 420 };
const MIDDLE = middleOf(SIZE, SIDES);
const VIEW: View = { x: 900, y: 700, zoom: -0.5 };

describe('場所と、画面の点', () => {
  it('隠れていない所の真ん中に、視点の場所が来る', () => {
    expect(MIDDLE).toEqual({ x: 920, y: 480 });
    expect(pointOf(VIEW, MIDDLE, VIEW)).toEqual(MIDDLE);
    // 段 -1 では、ゲームの2が、1px。
    expect(pointOf({ ...VIEW, zoom: -1 }, MIDDLE, { x: 920, y: 700 })).toEqual({ x: 930, y: 480 });
  });
  it('行って戻ると、同じ場所になる', () => {
    const spot = spotOf(VIEW, MIDDLE, { x: 13, y: 877 });
    const point = pointOf(VIEW, MIDDLE, spot);
    expect(point.x).toBeCloseTo(13, 9);
    expect(point.y).toBeCloseTo(877, 9);
  });
  it('点の下の場所を動かさずに、寄る', () => {
    const point = { x: 1200, y: 100 };
    const before = spotOf(VIEW, MIDDLE, point);
    const after = spotOf(zoomedAt(VIEW, MIDDLE, point, 0.7), MIDDLE, point);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });
  it('全部が隠れても、数が壊れない', () => {
    const sides = { top: 900, right: 1440, bottom: 900, left: 1440 };
    const view = aimed({ fit: GROUND.whole }, VIEW, GROUND, SIZE, sides);
    expect([view.x, view.y, view.zoom].every(Number.isFinite)).toBe(true);
    expect(middleOf(SIZE, sides)).toEqual({ x: 720, y: 450 });
    // ほとんど隠れても、点になるまでは引かない。
    expect(openOf(SIZE, sides)).toEqual({ width: 160, height: 160 });
  });
});

describe('板に隠れる分', () => {
  const phone = { width: 390, height: 700 };
  const half = { ...NO_SIDES, bottom: 350 };
  it('いっぱいに開いて、地図が見えなくなったら、前の分のまま', () => {
    expect(sidesOf(half, NO_SIDES, phone)).toBe(half);
    expect(sidesOf({ ...NO_SIDES, bottom: 700 }, half, phone)).toBe(half);
    expect(sidesOf({ ...NO_SIDES, bottom: 637 }, half, phone)).toBe(half);
    // 64px 見えていれば、見えている分だけを数える。
    expect(sidesOf({ ...NO_SIDES, bottom: 636 }, half, phone)).toEqual({ ...NO_SIDES, bottom: 636 });
    // 横も、同じ。
    expect(sidesOf({ ...NO_SIDES, left: 327 }, half, phone)).toBe(half);
  });
  it('開いたまま、前の分でも見えない大きさになったら、板は無いものとして数える', () => {
    expect(sidesOf({ ...NO_SIDES, bottom: 340 }, half, { width: 700, height: 390 })).toEqual(NO_SIDES);
    expect(sidesOf({ ...NO_SIDES, bottom: 700 }, NO_SIDES, phone)).toEqual(NO_SIDES);
  });
});

describe('動ける広さ', () => {
  it('絵のあるマスだけを、囲む', () => {
    // 段 0 は 16×12 マス。左の2列は外、上の1行は1色。
    const tiles = tilesOf({ cellOf: (_, x, y) => (x < 2 ? MAP_CELL.nothing : y === 0 ? 'a' : MAP_CELL.picture) });
    expect(groundOf(tiles)).toEqual({ whole: [512 - 1000, 256 - 500, 4096 - 1000, 3072 - 500], max: 1 });
  });
  it('はみ出したマスは、組の大きさまで。絵が1枚も無ければ、組の全体', () => {
    expect(groundOf(tilesOf({ size: [1000, 700], origin: [0, 0], zooms: [0, 0] })).whole).toEqual([0, 0, 1000, 700]);
    expect(groundOf(tilesOf({ size: [1000, 700], origin: [0, 0], zooms: [0, 0], cellOf: () => MAP_CELL.nothing })).whole).toEqual([0, 0, 1000, 700]);
  });
  it('引ける限りは、全部が、隠れていない所に入る所', () => {
    const view = kept({ ...VIEW, zoom: -20 }, GROUND, SIZE, SIDES);
    expect(view.zoom).toBe(limitsOf(GROUND, SIZE, SIDES).min);
    const box = boxOf(aimed({ fit: GROUND.whole }, VIEW, GROUND, SIZE, SIDES), MIDDLE, SIZE, SIDES);
    const [left, top, right, bottom] = GROUND.whole;
    expect(box[0] <= left && box[1] <= top && box[2] >= right && box[3] >= bottom).toBe(true);
  });
  it('引っ張っているあいだは、端の外へ、重くなりながら付いてくる', () => {
    const over = (px: number) => (stretched({ ...VIEW, x: 3096 + px, zoom: 0 }, GROUND, SIZE, SIDES).x - 3096) * scaleOf(0);
    expect(over(-10)).toBe(-10);
    expect(over(40)).toBeGreaterThan(10);
    expect(over(80) - over(40)).toBeLessThan(over(40));
    expect(over(1e9)).toBeLessThanOrEqual(120);
  });
});

describe('見せたい所', () => {
  const now = VIEW;
  it('場所だけなら、寄り方は、今のまま', () => {
    expect(aimed({ spot: { x: 10, y: 20 } }, now, GROUND, SIZE, SIDES)).toEqual({ x: 10, y: 20, zoom: -0.5 });
    expect(aimed({ spot: { x: 10, y: 20 }, zoom: 99 }, now, GROUND, SIZE, SIDES).zoom).toBe(GROUND.max);
  });
  it('収める：範囲の全部が、隠れていない所に入る', () => {
    const fit = [100, 100, 700, 300] as const;
    const box = boxOf(aimed({ fit }, now, GROUND, SIZE, SIDES), MIDDLE, SIZE, SIDES);
    expect(box[0] < 100 && box[1] < 100 && box[2] > 700 && box[3] > 300).toBe(true);
    // 小さな範囲でも、言った所より寄らない。
    expect(aimed({ fit: [0, 0, 1, 1], zoom: -1 }, now, GROUND, SIZE, SIDES).zoom).toBe(-1);
    expect(fitZoom([0, 0, 0, 0], SIZE)).toBeLessThan(Infinity);
  });
  it.each([undefined, { x: 300, y: 200 }, { x: -900, y: 0 }, { x: 3000, y: 800 }, { x: 1000, y: 2500 }, { x: 1000, y: -450 }, { x: 99_999, y: 0 }])('埋める：板の下まで含めて、範囲の外を見せない（真ん中 %o）', (spot) => {
    const fill = GROUND.whole;
    for (const sides of [NO_SIDES, SIDES]) {
      const view = aimed({ fill, ...(spot === undefined ? {} : { spot }) }, now, { ...GROUND, max: 9 }, SIZE, sides);
      const box = boxOf(view, middleOf(SIZE, sides), SIZE);
      expect(box[0]).toBeGreaterThanOrEqual(fill[0] - 1e-6);
      expect(box[1]).toBeGreaterThanOrEqual(fill[1] - 1e-6);
      expect(box[2]).toBeLessThanOrEqual(fill[2] + 1e-6);
      expect(box[3]).toBeLessThanOrEqual(fill[3] + 1e-6);
    }
  });
});
