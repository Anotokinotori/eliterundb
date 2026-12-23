// 使い方の説明の、時刻と、読み上げに渡す形（DK-0119）。止まる・動く・映像は、本物のブラウザで見る（scripts/look.mjs）。
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { Act, ByClock, During, Guide } from './guide.tsx';
import { Clock, framesOf, plan, sceneAt } from './guide-clock.ts';
import { UiProvider } from './provider.tsx';

const TIMING = { ease: 'ease-out', move: 0.5 };
const THREE = plan([2, 3, 5]);

describe('場面の時刻', () => {
  test('場面は、前の場面が終わった時刻に始まる', () => {
    expect(THREE).toEqual({ starts: [0, 2, 5], total: 10 });
  });
  test.each([[0, 0], [1.99, 0], [2, 1], [4.99, 1], [5, 2], [9.99, 2]])('%d 秒は、場面 %d', (at, scene) => {
    expect(sceneAt(THREE, at)).toBe(scene);
  });
});

describe('動きの並び', () => {
  test('動き始めるまでは前の姿のまま、動き終わったら次の姿のまま', () => {
    expect(framesOf({ y: 12, opacity: 0 }, [{ at: 1, y: 0, opacity: 1 }], THREE, 0, TIMING)).toEqual([
      { offset: 0, transform: 'translate(0px, 12px) rotate(0deg) scale(1, 1)', opacity: 0 },
      { offset: 0.1, easing: 'ease-out', transform: 'translate(0px, 12px) rotate(0deg) scale(1, 1)', opacity: 0 },
      { offset: 0.15, transform: 'translate(0px, 0px) rotate(0deg) scale(1, 1)', opacity: 1 },
      { offset: 1, transform: 'translate(0px, 0px) rotate(0deg) scale(1, 1)', opacity: 1 },
    ]);
  });
  test('時刻は場面の頭から数える。場面を書かなければ、置いた場面', () => {
    const offsets = (own: number, scene?: number) => framesOf({}, [{ at: 1, x: 5, ...(scene === undefined ? {} : { scene }) }], THREE, own, TIMING).map((f) => f.offset);
    expect(offsets(1)).toEqual([0, 0.3, 0.35, 1]);
    expect(offsets(1, 2)).toEqual([0, 0.6, 0.65, 1]);
  });
  test('書かないものは、前の姿から引き継ぐ', () => {
    const last = framesOf({ x: '40cqi' }, [{ at: 0, scale: 2 }, { at: 1, turn: 90 }], THREE, 0, TIMING).at(-1);
    expect(last?.['transform']).toBe('translate(40cqi, 0px) rotate(90deg) scale(2, 2)');
  });
  test('透けさせない物には、透け方を書かない。途中から透ける物は、見えている姿から始まる', () => {
    expect(framesOf({}, [{ at: 0, x: 1 }], THREE, 0, TIMING).every((f) => !('opacity' in f))).toBe(true);
    expect(framesOf({}, [{ at: 1, opacity: 0 }], THREE, 0, TIMING)[0]).toMatchObject({ opacity: 1 });
  });
  test('すぐ替わる動きと、同じ速さの動き', () => {
    expect(framesOf({}, [{ at: 1, takes: 0, x: 1 }], THREE, 0, TIMING).map((f) => f.offset)).toEqual([0, 0.1, 0.1, 1]);
    expect(framesOf({ stretch: 0 }, [{ scene: 2, at: 0, takes: 5, stretch: 1, even: true }], THREE, 0, TIMING)[1]).toMatchObject({ offset: 0.5, easing: 'linear', transform: expect.stringContaining('scale(0, 1)') as string });
  });
  test.each([
    ['前の動きが終わる前に始まる', [{ at: 1, x: 1 }, { at: 1.2, x: 2 }]],
    ['説明の終わりを越える', [{ scene: 2, at: 4.8, x: 1 }]],
    ['無い場面', [{ scene: 3, at: 0, x: 1 }]],
  ])('%s動きは、止める', (_, moves) => {
    expect(() => framesOf({}, moves, THREE, 0, TIMING)).toThrow('場面の外');
  });
  test('続けて書いた動きは、小数の端数で止まらない。時刻も、前へ戻らない（ブラウザは、戻る並びを受けない）', () => {
    const next = framesOf({}, [{ at: 0.1, takes: 0.2, x: 1 }, { at: 0.3, takes: 0.3, x: 2 }], THREE, 0, TIMING);
    const last = framesOf({}, [{ scene: 2, at: 0.1, takes: 0.9, x: 0 }], plan([1.1, 2.2, 1]), 0, TIMING);
    for (const frames of [next, last]) {
      const offsets = frames.map((f) => Number(f.offset));
      expect(offsets).toEqual(offsets.toSorted((a, b) => a - b));
      expect(offsets.at(-1)).toBe(1);
    }
  });
});

describe('時計', () => {
  const browser = { currentTime: 0 };
  const made = () => ({ startTime: null as number | null, currentTime: null as number | null, paused: false, pause() { this.paused = true; this.startTime = null; }, cancel: vi.fn() });
  const on = (one: ReturnType<typeof made>) => ({ animate: () => one }) as unknown as Element;
  beforeEach(() => {
    browser.currentTime = 1000;
    vi.useFakeTimers();
    vi.stubGlobal('document', { timeline: browser });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const pass = (ms: number) => {
    browser.currentTime += ms;
    vi.advanceTimersByTime(ms);
  };

  test('動かした分だけ進み、終わると、はじめに戻る。止めると、その時刻に留まる', () => {
    const clock = new Clock(10);
    pass(500);
    expect(clock.at).toBe(0);
    clock.go();
    pass(4000);
    expect(clock.at).toBe(4);
    pass(7000);
    expect(clock.at).toBeCloseTo(1);
    clock.stop();
    pass(3000);
    expect(clock.at).toBeCloseTo(1);
    clock.go();
    pass(1000);
    expect(clock.at).toBeCloseTo(2);
  });
  test('中の動きは、あとから足したものも、同じ時刻にそろう', () => {
    const clock = new Clock(10);
    const [early, late] = [made(), made()];
    clock.move(on(early), []);
    expect([early.paused, early.currentTime]).toEqual([true, 0]);
    clock.go();
    pass(2500);
    clock.move(on(late), []);
    expect([early.startTime, late.startTime]).toEqual([1000, 1000]);
    clock.stop();
    expect([early.currentTime, late.currentTime]).toEqual([2500, 2500]);
  });
  test('時刻を移しても、動いているか、止まっているかは、変わらない', () => {
    const clock = new Clock(10);
    const one = made();
    clock.move(on(one), []);
    clock.seek(6);
    expect(one.currentTime).toBe(6000);
    pass(1000);
    expect(clock.at).toBe(6);
    clock.go();
    clock.seek(3);
    pass(1000);
    expect(clock.at).toBe(4);
  });
  test('字は、動いている間だけ、間を空けて書き替える', () => {
    const clock = new Clock(10);
    const text = vi.fn();
    const drop = clock.text(text);
    expect(text).toHaveBeenLastCalledWith(0);
    clock.go();
    text.mockClear();
    pass(1000);
    expect(text).toHaveBeenCalledTimes(10);
    clock.stop();
    text.mockClear();
    pass(1000);
    expect(text).not.toHaveBeenCalled();
    clock.go();
    drop();
    text.mockClear();
    pass(1000);
    expect(text).not.toHaveBeenCalled();
  });
  test('外した動きは、もう触らない', () => {
    const clock = new Clock(10);
    const one = made();
    clock.move(on(one), [])();
    expect(one.cancel).toHaveBeenCalled();
    clock.seek(4);
    expect(one.currentTime).toBe(0);
  });
});

test('字幕は、順番の決まった並びとして1度だけ伝わり、絵は伝わらない', () => {
  const html = renderToStaticMarkup(
    <UiProvider>
      <Guide label="使い方" scenes={[{ say: 'はじめる', lasts: 1 }, { say: 'とめる', lasts: 1 }]}>
        <Act moves={[]}>絵の中の字</Act>
        <During scene={1}>場面の絵</During>
        <ByClock of={String} />
      </Guide>
    </UiProvider>,
  );
  expect(html).toMatch(/^<div role="group" aria-label="使い方"/);
  // 見せる字幕と絵（aria-hidden の中）を除くと、残るのは、棒の名前だけ。
  expect([...html.matchAll(/<ol.*<\/ol>/g)].join('').match(/aria-label="[^"]*"/g)).toEqual(['aria-label="はじめる"', 'aria-label="とめる"']);
  const hidden = [...html.matchAll(/<div class="[^"]*"[^>]*aria-hidden="true"/g)];
  expect(hidden).toHaveLength(2);
  expect(html.match(/aria-current="step"/g)).toHaveLength(1);
});

test('Act・During・ByClock は、Guide の外では使えない', () => {
  expect(() => renderToStaticMarkup(<Act moves={[]} />)).toThrow('Guide の中');
});
