import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Camera } from './camera.ts';
import { randomOf, tilesOf } from './fakes.ts';
import { flightOf, glideOf } from './flight.ts';
import { Hands } from './hands.ts';
import { groundOf, isInside, pointOf, scaleOf, spotOf, type View } from './view.ts';

// 視点の動き方・視点を動かす物・指（DK-0174）。時刻は、渡した数だけ進む。

const GROUND = groundOf(tilesOf());
const SIZE = { width: 1440, height: 900 };
const BOARD = { top: 0, right: 0, bottom: 0, left: 400 };
const AT: View = { x: 1000, y: 800, zoom: -0.5 };

let isStill = false;
let now = 0;
let camera: Camera;
/** 動き終わるまで、進める。返すもの：途中の視点。 */
function settle(limit = 5000): View[] {
  const seen: View[] = [];
  for (const end = now + limit; now < end; ) {
    now += 16;
    const goesOn = camera.step(now);
    seen.push(camera.view);
    if (!goesOn) return seen;
  }
  throw new Error('止まらない');
}
beforeEach(() => {
  isStill = false;
  now = 1000;
  camera = new Camera(() => isStill);
  camera.resize(SIZE);
  camera.open(GROUND, AT);
});

describe('飛ぶ道', () => {
  const near = { x: 1300, y: 700, zoom: 0.5 };
  const far = { x: 40_000, y: 2000, zoom: -0.5 };
  it('はじめと終わりが、合う', () => {
    for (const to of [near, far, { ...AT, zoom: 1 }, { ...far, zoom: 0.8 }]) {
      const flight = flightOf(AT, to, 1000);
      const start = flight.at(0);
      expect(start.x).toBeCloseTo(AT.x, 6);
      expect(start.zoom).toBeCloseTo(AT.zoom, 6);
      const end = flight.at(0.999999);
      expect(Math.abs(end.x - to.x)).toBeLessThan(2);
      expect(end.zoom).toBeCloseTo(to.zoom, 2);
      expect(flight.at(1)).toEqual(to);
    }
  });
  it('近い所へは引かずに、遠い所へは、いったん引いてから寄る', () => {
    const lowest = (to: View) => Math.min(...Array.from({ length: 100 }, (_, i) => flightOf(AT, to, 1000).at(i / 100).zoom));
    expect(lowest({ ...near, zoom: AT.zoom })).toBe(AT.zoom);
    expect(lowest(far)).toBeLessThan(AT.zoom - 2);
    expect(flightOf(AT, far, 1000).ms).toBeGreaterThan(flightOf(AT, near, 1000).ms);
  });
  it('勢いは、静かに止まる。速すぎる送りは、限りまで', () => {
    const glide = glideOf({ x: 1, y: -2 });
    expect(glide.at(0)).toEqual({ x: 0, y: -0 });
    expect(glide.at(Infinity).y).toBeCloseTo(-600);
    expect(Math.abs(glide.at(glide.ms).y + 600)).toBeLessThan(0.6);
    expect(glideOf({ x: 100, y: 0 }).at(Infinity).x).toBeCloseTo(1200);
  });
});

describe('視点を動かす', () => {
  it('板が開いても閉じても、見ていた場所は、見える所の真ん中に残る', () => {
    expect(camera.middle.x).toBe(720);
    camera.hide(BOARD, false);
    settle();
    expect(camera.view).toEqual(AT);
    expect(camera.middle.x).toBe(920);
    camera.hide({ ...BOARD, left: 0 }, true);
    expect(camera.view).toEqual(AT);
    expect(camera.middle.x).toBe(720);
  });
  it('手で持っているあいだは、ほかから動かされない', () => {
    camera.grab();
    camera.go({ spot: { x: 0, y: 0 } }, true);
    camera.zoom(1);
    camera.pan(50, 0);
    camera.wheel(1, { x: 0, y: 0 });
    camera.step((now += 500));
    expect(camera.view).toEqual(AT);
  });
  it('範囲を収めたあとは、手で動かすまで、大きさと板に合わせて収め直す', () => {
    const fit = [0, 0, 900, 500] as const;
    camera.go({ fit }, true);
    const wide = camera.view.zoom;
    camera.hide(BOARD, false);
    settle();
    expect(camera.view.zoom).toBeLessThan(wide);
    camera.hide({ ...BOARD, left: 0 }, true);
    camera.resize({ width: 390, height: 844 });
    expect(camera.view.zoom).toBeLessThan(wide - 1);
    camera.pan(10, 0);
    settle();
    const kept = camera.view;
    camera.resize(SIZE);
    expect(camera.view).toEqual(kept);
    // 手で引っ張ったあとも。
    camera.go({ fit }, true);
    camera.grab();
    camera.hold(camera.spotUnder({ x: 700, y: 400 }), { x: 650, y: 400 }, camera.view.zoom);
    camera.release(null);
    const held = camera.view;
    camera.resize({ width: 1200, height: 800 });
    expect(camera.view).toEqual(held);
  });
  it('続けて寄ると、足していく。限りで止まる', () => {
    camera.zoom(1);
    camera.zoom(0.25);
    settle();
    expect(camera.view.zoom).toBeCloseTo(0.75);
    camera.zoom(50);
    settle();
    expect(camera.view.zoom).toBe(GROUND.max);
  });
  it('車輪は、こまの間に何度来ても進み、指した場所が、動かない', () => {
    const point = { x: 200, y: 700 };
    const spot = spotOf(camera.view, camera.middle, point);
    for (let i = 0; i < 10; i++) {
      camera.wheel(0.05, point);
      now += 16;
      camera.step(now);
    }
    expect(camera.view.zoom).toBeGreaterThan(AT.zoom + 0.15);
    for (const view of settle()) {
      expect(pointOf(view, camera.middle, spot).x).toBeCloseTo(point.x, 6);
      expect(pointOf(view, camera.middle, spot).y).toBeCloseTo(point.y, 6);
    }
    expect(camera.view.zoom).toBeCloseTo(AT.zoom + 0.5);
    // こまが遅くても、遅れない。
    for (let i = 0; i < 10; i++) {
      camera.wheel(-0.1, point);
      now += 50;
      camera.step(now);
    }
    expect(camera.view.zoom - camera.goal.zoom).toBeLessThan(0.12);
  });
  it('触ると、途中で止まる。止まりかけなら、動いていたと数えない', () => {
    camera.go({ spot: { x: 2500, y: 2000 } });
    camera.step((now += 60));
    const { view } = camera;
    expect(camera.grab()).toBe(true);
    expect(camera.step((now += 500))).toBe(false);
    expect(camera.view).toEqual(view);
    camera.release(null);
    camera.pan(100, 0);
    camera.step((now += 16));
    camera.step((now += 280));
    expect(camera.grab()).toBe(false);
  });
  it('板が動いている途中に触っても、絵が跳ねない', () => {
    camera.hide(BOARD, false);
    camera.step((now += 40));
    const spot = spotOf(camera.view, camera.middle, { x: 700, y: 300 });
    camera.grab();
    expect(camera.middle.x).toBe(920);
    expect(pointOf(camera.view, camera.middle, spot).x).toBeCloseTo(700, 6);
  });
  it('動きを減らす設定では、途中を見せない', () => {
    isStill = true;
    camera.go({ spot: { x: -500, y: 0 }, zoom: 0 });
    expect(camera.view).toEqual({ x: -500, y: 0, zoom: 0 });
    camera.wheel(-0.5, { x: 0, y: 0 });
    expect(camera.view.zoom).toBe(-0.5);
    camera.hide(BOARD, false);
    expect(camera.middle.x).toBe(920);
    camera.grab();
    camera.release({ x: 3, y: 0 });
    expect(camera.isMoving).toBe(false);
  });
  it('板が開くと、収めた範囲は、動いて収め直す', () => {
    camera.go({ fit: [0, 0, 900, 500] }, true);
    const { zoom } = camera.view;
    camera.hide(BOARD, false);
    camera.step((now += 16));
    expect(camera.view.zoom).toBeLessThan(zoom);
    expect(camera.view.zoom).toBeGreaterThan(camera.goal.zoom);
  });
  it('新しい版の地図が届いても、いまの動きのまま、行き先に着く。外に出る分だけ、収め直す', () => {
    const goal = { x: 2500, y: 2000, zoom: 0.5 };
    camera.go({ spot: goal, zoom: goal.zoom });
    camera.step((now += 60));
    const { view } = camera;
    camera.reground(GROUND);
    expect(camera.view).toEqual(view);
    settle();
    expect(camera.view).toEqual(goal);
    // 狭くなった版。収めた範囲も、収め直す。
    const small = groundOf(tilesOf({ size: [1024, 1024], origin: [0, 0], zooms: [-3, -1] }));
    camera.reground(small);
    settle();
    expect(camera.view).toEqual({ x: 1024, y: 1024, zoom: small.max });
    camera.go({ fit: [0, 0, 100, 100] }, true);
    camera.reground(GROUND);
    settle();
    expect(camera.view.zoom).toBe(GROUND.max);
    // 手で持っているあいだは、動かさない。離したら、収まる。
    camera.go({ spot: goal }, true);
    camera.grab();
    const held = camera.view;
    camera.reground(small);
    expect(camera.view).toEqual(held);
    camera.release(null);
    settle();
    expect(isInside(small.whole, camera.view)).toBe(true);
  });
  it('前に見ていた所から、開ける', () => {
    camera.open(groundOf(tilesOf({ size: [1000, 1000], origin: [0, 0] })), { x: 300, y: 5000, zoom: 0.5 });
    expect(camera.view).toEqual({ x: 300, y: 1000, zoom: 0.5 });
  });
});

describe('指', () => {
  const pressed = vi.fn<(point: { x: number; y: number }, isAgain: boolean, isTouch: boolean) => void>();
  let hands: Hands;
  beforeEach(() => {
    pressed.mockReset();
    hands = new Hands(camera, pressed);
  });
  const under = (x: number, y: number) => spotOf(camera.view, camera.middle, { x, y });

  it('少し動いただけなら押したもの。越えたら引っ張ったもので、そこから先は、指の下がずれない', () => {
    hands.down(1, { x: 500, y: 400 }, 8);
    hands.move(1, { x: 505, y: 400 }, now);
    expect(camera.view).toEqual(AT);
    hands.up(1, now);
    expect(pressed.mock.calls).toEqual([[{ x: 505, y: 400 }, false, false]]);
    // 指で触ったことも、届く（押した所の、当て方が替わる）。
    hands.down(1, { x: 100, y: 400 }, 8, true);
    hands.up(1, now);
    expect(pressed.mock.lastCall).toEqual([{ x: 100, y: 400 }, false, true]);

    hands.down(1, { x: 500, y: 400 }, 8);
    const start = under(508, 400);
    hands.move(1, { x: 512, y: 400 }, now);
    // 待った 8px の分だけ、遅れて付いてくる。
    expect(pointOf(camera.view, camera.middle, start).x).toBeCloseTo(512, 6);
    const spot = under(512, 400);
    hands.move(1, { x: 700, y: 310 }, now);
    expect(pointOf(camera.view, camera.middle, spot)).toEqual({ x: expect.closeTo(700, 6), y: expect.closeTo(310, 6) });
    // 元の所へ戻って離しても、押したことにしない。
    hands.move(1, { x: 500, y: 400 }, now);
    hands.up(1, now + 200);
    expect(pressed).toHaveBeenCalledTimes(2);
  });
  it('続けて2度押すと、2度めと分かる。3度めは、また1度めから', () => {
    const press = (x: number, time: number) => {
      hands.down(1, { x, y: 100 }, 8);
      hands.up(1, time);
    };
    press(100, 0);
    press(110, 200);
    press(110, 400);
    press(110, 900);
    press(300, 1000);
    expect(pressed.mock.calls.map(([, isAgain]) => isAgain)).toEqual([false, true, false, false, false]);
  });
  it('2本の指で寄ると、どちらの指の下も、ずれない。指が増えても減っても、跳ねない', () => {
    hands.down(1, { x: 500, y: 400 }, 8);
    hands.move(1, { x: 560, y: 400 }, now);
    const before = camera.view;
    hands.down(2, { x: 760, y: 500 }, 8);
    expect(camera.view).toEqual(before);
    const [a, b] = [under(560, 400), under(760, 500)];
    hands.move(1, { x: 460, y: 350 }, now);
    hands.move(2, { x: 860, y: 550 }, now);
    expect(camera.view.zoom).toBeCloseTo(before.zoom + 1);
    expect(pointOf(camera.view, camera.middle, a).x).toBeCloseTo(460, 6);
    expect(pointOf(camera.view, camera.middle, b).y).toBeCloseTo(550, 6);
    const wide = camera.view;
    hands.up(1, now);
    expect(camera.view).toEqual(wide);
    const rest = under(860, 550);
    hands.move(2, { x: 800, y: 500 }, now);
    expect(pointOf(camera.view, camera.middle, rest).x).toBeCloseTo(800, 6);
    hands.up(2, now + 100);
    // 2本で触って、動かさずに離しても、押したことにしない。
    hands.down(1, { x: 560, y: 400 }, 8);
    hands.down(2, { x: 760, y: 500 }, 8);
    hands.up(1, now + 200);
    hands.up(2, now + 200);
    expect(pressed).not.toHaveBeenCalled();
  });
  it('送って離すと滑り、止めてから離すと滑らない。取り上げられたら、押したことにも勢いにもしない', () => {
    const drag = (rest: number, end: 'up' | 'cancel') => {
      hands.down(1, { x: 800, y: 400 }, 4);
      for (let i = 1; i <= 5; i++) hands.move(1, { x: 800 - i * 16, y: 400 }, (now += 16));
      if (end === 'up') hands.up(1, now + rest);
      else hands.cancel(1);
      return camera.isMoving;
    };
    expect(drag(5, 'up')).toBe(true);
    const { x } = camera.view;
    settle();
    expect(camera.view.x).toBeGreaterThan(x);
    expect(drag(120, 'up')).toBe(false);
    expect(drag(5, 'cancel')).toBe(false);
    hands.down(1, { x: 800, y: 400 }, 4);
    hands.cancel(1);
    expect(pressed).not.toHaveBeenCalled();
    // 端へ向けて送っても、外へは出ない。
    camera.go({ spot: { x: GROUND.whole[2] - 200, y: 800 } }, true);
    expect(drag(5, 'up')).toBe(true);
    expect(settle().every((view) => isInside(GROUND.whole, view))).toBe(true);
    expect(camera.view.x).toBe(GROUND.whole[2]);
  });
  it('動いている地図に触ったときは、止めるだけ。そのまま、少しでも動かせば、付いてくる', () => {
    camera.go({ spot: { x: 2500, y: 2000 } });
    camera.step((now += 40));
    hands.down(1, { x: 500, y: 400 }, 8);
    hands.up(1, now);
    expect(pressed).not.toHaveBeenCalled();
    expect(camera.isMoving).toBe(false);
    camera.go({ spot: { x: 2500, y: 2000 } });
    camera.step((now += 40));
    hands.down(1, { x: 500, y: 400 }, 8);
    const spot = under(500, 400);
    hands.move(1, { x: 502, y: 401 }, now);
    expect(pointOf(camera.view, camera.middle, spot)).toEqual({ x: expect.closeTo(502, 6), y: expect.closeTo(401, 6) });
  });
  it('動かせる物の上から引っ張ると、地図の代わりに、その物が動く。押しただけなら、押したもの', () => {
    const [moves, ends] = [vi.fn(), vi.fn()];
    const take = vi.fn((point: { x: number }) => (point.x < 600 ? { move: moves, end: ends } : null));
    const mine = new Hands(camera, pressed, take);
    const drag = () => {
      mine.down(1, { x: 500, y: 400 }, 8, true);
      mine.move(1, { x: 504, y: 400 }, now);
      mine.move(1, { x: 540, y: 410 }, now);
      mine.move(1, { x: 700, y: 500 }, now);
    };
    mine.down(1, { x: 500, y: 400 }, 8);
    mine.up(1, now);
    expect([pressed.mock.calls.length, take.mock.calls.length]).toEqual([1, 0]);
    drag();
    // 聞くのは、触った点。勢いも、つかない。
    expect([take.mock.calls, moves.mock.calls, camera.view, mine.isDragging]).toEqual([[[{ x: 500, y: 400 }, true]], [[{ x: 540, y: 410 }], [{ x: 700, y: 500 }]], AT, true]);
    mine.up(1, now);
    expect([ends.mock.calls, camera.isMoving, pressed.mock.calls.length]).toEqual([[[true]], false, 1]);
    // 取り上げられた・2本めの指・Esc・地図が替わった。どれも、途中でやめる。
    for (const stop of [() => mine.cancel(1), () => mine.down(2, { x: 800, y: 400 }, 8), () => mine.letGo(), () => mine.clear()]) {
      ends.mockClear();
      drag();
      stop();
      expect(ends.mock.calls).toEqual([[false]]);
      // やめたあとの指は、その物も、（1本のままなら）地図も、動かさない。
      moves.mockClear();
      const before = camera.view;
      if (mine.count === 1) mine.move(1, { x: 400, y: 400 }, now);
      for (const id of [1, 2]) mine.up(id, now + 500);
      expect([moves.mock.calls.length, ends.mock.calls.length, camera.view, pressed.mock.calls.length]).toEqual([0, 1, before, 1]);
    }
    expect(mine.letGo()).toBe(false);
    // 動かせる物が無い点からは、地図が動く。
    mine.down(1, { x: 800, y: 400 }, 8);
    mine.move(1, { x: 700, y: 400 }, now);
    expect([mine.letGo(), camera.view.x > AT.x]).toEqual([false, true]);
  });
  it('持っているあいだに、少しずつ送れる。端で止まる', () => {
    camera.grab();
    const before = camera.view;
    camera.nudge(30, 0);
    expect((camera.view.x - before.x) * scaleOf(before.zoom)).toBeCloseTo(30, 6);
    for (let i = 0; i < 500; i++) camera.nudge(60, -60);
    expect([camera.view.x, camera.view.y]).toEqual([GROUND.whole[2], GROUND.whole[1]]);
    const edge = camera.view;
    camera.release(null);
    expect([camera.isMoving, camera.view]).toEqual([false, edge]);
  });
  it('送ったあとは、前に見せていた所へ戻らない。指の下の場所も、送ったあとの物', () => {
    camera.go({ fit: [0, 0, 900, 500] }, true);
    camera.grab();
    camera.nudge(50, 0);
    camera.release(null);
    const sent = camera.view;
    camera.resize({ width: 1200, height: 800 });
    expect(camera.view).toEqual(sent);
    // 端の外まで引っ張ったあとで送っても。
    const from = { x: 600, y: 400 };
    camera.grab();
    camera.hold({ x: GROUND.whole[2] + 3000, y: 800 }, from, camera.view.zoom);
    camera.nudge(-10, 0);
    expect(camera.spotUnder(from)).toEqual(spotOf(camera.view, camera.middle, from));
  });
  it('2本の指で送ってから、1本ずつ離しても、離した拍子に、滑らない', () => {
    hands.down(1, { x: 500, y: 400 }, 8);
    hands.down(2, { x: 700, y: 400 }, 8);
    for (let i = 1; i <= 4; i++) {
      now += 16;
      hands.move(1, { x: 500 - i * 20, y: 400 }, now);
      hands.move(2, { x: 700 - i * 20, y: 400 }, now);
    }
    hands.up(1, now);
    hands.move(2, { x: 620, y: 400 }, (now += 4));
    hands.up(2, now);
    expect(camera.isMoving).toBe(false);
  });
});

it.each([1, 2, 3, 4, 5, 6, 7, 8])('でたらめに触りつづけても、壊れず、はみ出さず、指の下がずれない（種 %i）', (seed) => {
  const random = randomOf(seed);
  const between = (from: number, to: number) => from + random() * (to - from);
  const hands = new Hands(camera, () => undefined);
  const fingers = new Map<number, { x: number; y: number }>();
  const point = () => ({ x: between(-50, camera.size.width + 50), y: between(-50, camera.size.height + 50) });
  const pick = () => [...fingers.keys()][Math.floor(random() * fingers.size)] ?? 0;
  const acts: (() => void)[] = [
    () => {
      const id = Math.floor(random() * 3) + 1;
      if (fingers.has(id)) return;
      const at = point();
      const before = camera.view;
      hands.down(id, at, 8);
      // 触った瞬間に、絵が動かない（持ち直すだけ）。
      if (fingers.size > 0) expect(camera.view).toEqual(before);
      fingers.set(id, at);
    },
    () => {
      const id = pick();
      if (fingers.delete(id)) {
        if (random() < 0.8) hands.up(id, now);
        else hands.cancel(id);
      }
    },
    () => camera.wheel(between(-1, 1), point()),
    () => camera.zoom(between(-3, 3), random() < 0.5 ? point() : undefined),
    () => camera.pan(between(-900, 900), between(-900, 900)),
    () => camera.go({ spot: { x: between(-9e4, 9e4), y: between(-9e4, 9e4) }, zoom: between(-9, 9) }, random() < 0.2),
    () => camera.go({ fit: [0, 0, between(0, 4000), between(0, 4000)] }),
    () => camera.hide({ top: between(0, 200), right: between(0, 600), bottom: between(0, 600), left: between(0, 900) }, random() < 0.2),
    () => camera.resize({ width: between(1, 3840), height: between(1, 2160) }),
  ];
  for (let turn = 0; turn < 1500; turn++) {
    if (random() < 0.45) {
      const id = pick();
      const from = fingers.get(id);
      if (from !== undefined) {
        const to = { x: from.x + between(-40, 40), y: from.y + between(-40, 40) };
        const [free, spot] = [fingers.size === 1 && hands.isDragging && isInside(GROUND.whole, camera.view), camera.spotUnder(from)];
        fingers.set(id, to);
        hands.move(id, to, now);
        // 手で引っ張っても、端の外へは、120px まで。
        const { view } = camera;
        const over = Math.max(GROUND.whole[0] - view.x, view.x - GROUND.whole[2], GROUND.whole[1] - view.y, view.y - GROUND.whole[3]);
        if (hands.isDragging) expect(over * scaleOf(view.zoom)).toBeLessThanOrEqual(121);
        if (free && isInside(GROUND.whole, camera.view)) {
          const at = pointOf(camera.view, camera.middle, spot);
          expect(Math.hypot(at.x - to.x, at.y - to.y)).toBeLessThan(1e-3);
        }
      }
    } else acts[Math.floor(random() * acts.length)]?.();
    now += between(1, 40);
    camera.step(now);
    const { view, middle, goal } = camera;
    expect([view.x, view.y, view.zoom, middle.x, middle.y, goal.x, goal.y, goal.zoom].every(Number.isFinite)).toBe(true);
    expect(view.zoom).toBeLessThanOrEqual(GROUND.max + 1e-9);
  }
  for (const id of fingers.keys()) hands.up(id, now);
  const { goal } = camera;
  if (camera.isMoving) settle();
  expect(camera.view).toEqual(goal);
  expect(isInside(GROUND.whole, camera.view)).toBe(true);
  expect(camera.view.zoom).toBeGreaterThanOrEqual(camera.limits.min - 1e-9);
});
