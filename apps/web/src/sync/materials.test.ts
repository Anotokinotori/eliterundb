import { REFUSALS, refusalBody } from '@eliterundb/api-contract';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { FakeClock, tick } from './fakes.ts';
import { type Material, Materials, MATERIALS_ASK_MS, MATERIALS_GAP_MS, MATERIALS_TIMEOUT_MS } from './materials.ts';

// 画像と地図を、出してよいかの、画面の側（DK-0106・DK-0115）。サーバー・時計・覚える所は、にせもの。

const START = 1_800_000_000_000;

/** 覚える所の、にせもの。`broken` なら、触るたびに投げる（使わせないブラウザ）。 */
function memoryOf(broken = false) {
  const kept = new Map<string, string>();
  const touch = <T>(work: () => T): T => {
    if (broken) throw new DOMException('denied', 'SecurityError');
    return work();
  };
  return {
    kept,
    getItem: (name: string) => touch(() => kept.get(name) ?? null),
    setItem: (name: string, value: string) => touch(() => void kept.set(name, value)),
    removeItem: (name: string) => touch(() => void kept.delete(name)),
  };
}

function bench({ memory = memoryOf() as ReturnType<typeof memoryOf> | null } = {}) {
  const clock = new FakeClock(START);
  const asked: AbortSignal[] = [];
  const server = { answer: (): Response | Promise<Response> => Response.json({ on: true, map: true }) };
  const client = createApiClient({
    fetch: (input, init) => {
      expect(new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname).toBe('/api/pictures');
      asked.push(init?.signal as AbortSignal);
      return server.answer();
    },
  });
  const page = { visible: true };
  /** 開き直した画面を、1つ。 */
  const tab = () => new Materials({ client, clock, memory, visible: () => page.visible });
  const advance = async (ms: number): Promise<void> => {
    const end = clock.now() + ms;
    for (;;) {
      for (let turn = 0; turn < 10; turn++) await tick();
      const task = clock.due(end);
      if (task === undefined) break;
      clock.set(Math.max(clock.now(), task.at));
      task.run();
    }
    clock.set(end);
  };
  return { clock, asked, server, memory, page, tab, advance };
}
/** `off` だけを止めている、という答え。 */
const stopped = (...off: Material[]) => () => Response.json({ on: !off.includes('pictures'), map: !off.includes('map') });
const both = (materials: Materials) => [materials.on('pictures'), materials.on('map')];

afterEach(() => {
  vi.restoreAllMocks();
});

describe('出してよいか', () => {
  it('作っただけでは、要求を出さない。止まっている、と聞くと、知らせる。戻すと、また出す。画像と地図は、別々に', async () => {
    const { asked, server, memory, tab, advance } = bench();
    const materials = tab();
    const heard = vi.fn();
    materials.subscribe(heard);
    await advance(MATERIALS_ASK_MS * 3);
    await materials.wake();
    expect([asked.length, both(materials)]).toStrictEqual([0, [true, true]]);
    server.answer = stopped('map');
    await materials.open();
    expect([asked.length, heard.mock.calls.length, both(materials)]).toStrictEqual([1, 1, [true, false]]);
    expect([...(memory?.kept ?? [])]).toStrictEqual([['eliterundb:map', 'stopped']]);
    server.answer = stopped('pictures');
    await advance(MATERIALS_ASK_MS);
    // 1つの答えで、両方が変わっても、知らせるのは、1度。
    expect([heard.mock.calls.length, both(materials)]).toStrictEqual([2, [false, true]]);
    expect([...(memory?.kept ?? [])]).toStrictEqual([['eliterundb:pictures', 'stopped']]);
    server.answer = stopped();
    await advance(MATERIALS_ASK_MS);
    expect([heard.mock.calls.length, both(materials), memory?.kept.size]).toStrictEqual([3, [true, true], 0]);
  });

  it('開いたままの画面にも、決めた間のうちに、効く。画面に出ていないあいだは、聞かない。戻ったら、すぐ聞く', async () => {
    const { asked, server, page, tab, advance } = bench();
    const materials = tab();
    await materials.open();
    server.answer = stopped('pictures', 'map');
    await advance(MATERIALS_ASK_MS - 1);
    expect([asked.length, both(materials)]).toStrictEqual([1, [true, true]]);
    await advance(1);
    expect([asked.length, both(materials)]).toStrictEqual([2, [false, false]]);
    page.visible = false;
    await advance(MATERIALS_ASK_MS * 20);
    expect(asked).toHaveLength(2);
    page.visible = true;
    server.answer = () => Response.json({ on: true, map: true });
    await materials.wake();
    expect([asked.length, both(materials)]).toStrictEqual([3, [true, true]]);
    // 戻ったあとも、続けて聞く。
    await advance(MATERIALS_ASK_MS);
    expect(asked).toHaveLength(4);
  });

  it('止まっている、と聞いた端末は、開き直すと、はじめから出さない（つながらなくても）。止まっていない、と聞いた分は、覚えない', async () => {
    const { server, tab, memory } = bench();
    await tab().open();
    expect(memory?.kept.size).toBe(0);
    server.answer = stopped('pictures', 'map');
    await tab().open();
    const again = tab();
    expect(both(again)).toStrictEqual([false, false]);
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await again.open();
    expect(both(again)).toStrictEqual([false, false]);
    // 覚えるのは、画像と地図で、別々。
    for (const off of ['pictures', 'map'] as const) {
      const one = bench();
      one.server.answer = stopped(off);
      await one.tab().open();
      expect(both(one.tab()), off).toStrictEqual([off !== 'pictures', off !== 'map']);
    }
  });

  it('止まっている、と聞くたびに、覚え直す（戻ったのを見たほかのタブが、消していても）。止まっているのを知らないタブが、出してよいと聞いても、ほかのタブの覚えは、消えない', async () => {
    const { server, clock, tab, memory } = bench();
    const [slow, quick, unaware] = [tab(), tab(), tab()];
    await unaware.open();
    server.answer = stopped('pictures', 'map');
    for (const one of [slow, quick]) await one.open();
    // 戻ったのを見たのは、quick だけ。
    server.answer = stopped();
    clock.set(START + MATERIALS_GAP_MS);
    await quick.wake();
    expect([both(slow), both(quick), memory?.kept.size]).toStrictEqual([[false, false], [true, true], 0]);
    // また止めた。slow の見方は、止まったまま、変わらない。
    server.answer = stopped('pictures', 'map');
    await slow.wake();
    expect(both(tab())).toStrictEqual([false, false]);
    server.answer = stopped();
    await unaware.wake();
    expect([both(unaware), both(tab())]).toStrictEqual([[true, true], [false, false]]);
  });

  it('聞けなかったとき（つながらない・落ちた・おかしな答え）は、前のまま。次に戻ったとき、間を置かずに、聞き直す', async () => {
    const answers: readonly (() => Response | Promise<Response>)[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Response.json(refusalBody('failed'), { status: REFUSALS.failed }),
      () => Response.json(refusalBody('busy'), { status: REFUSALS.busy }),
      () => new Response('<!doctype html>', { status: 200 }),
      () => Response.json(null),
      () => Response.json({ on: 'false', map: 'false' }),
      () => Response.json({}),
    ];
    for (const was of [true, false]) {
      for (const [i, answer] of answers.entries()) {
        const { asked, server, tab } = bench();
        server.answer = () => Response.json({ on: was, map: was });
        const materials = tab();
        await materials.open();
        const heard = vi.fn();
        materials.subscribe(heard);
        server.answer = answer;
        await materials.open();
        await materials.wake();
        expect([asked.length, heard.mock.calls.length, both(materials)], `${i}`).toStrictEqual([3, 0, [was, was]]);
      }
    }
  });

  it('前の版のサーバー（`map` を答えない）でも、画像は、止まる・戻る。地図は、前のまま', async () => {
    const { asked, server, tab } = bench();
    for (const map of [true, false]) {
      server.answer = () => Response.json({ on: true, map });
      const materials = tab();
      await materials.open();
      for (const on of [false, true]) {
        server.answer = () => Response.json({ on });
        await materials.open();
        expect(both(materials)).toStrictEqual([on, map]);
      }
      // 答えは、返っている（間を置かずに、聞き直さない）。
      const count = asked.length;
      await materials.wake();
      expect(asked).toHaveLength(count);
    }
  });

  it('続けて戻っても、間が短ければ、聞き直さない。聞く予定は、いつも1つ', async () => {
    const { clock, asked, tab, advance } = bench();
    const materials = tab();
    const heard = vi.fn();
    materials.subscribe(heard);
    // はじめの答えを待っているあいだに戻っても、重ねて聞かない。
    await Promise.all([materials.open(), materials.wake(), materials.wake()]);
    expect(asked).toHaveLength(1);
    await advance(MATERIALS_GAP_MS - 1);
    for (let i = 0; i < 5; i++) await materials.wake();
    expect([asked.length, clock.planned()]).toStrictEqual([1, [START + MATERIALS_ASK_MS]]);
    await advance(1);
    await Promise.all([materials.wake(), materials.wake()]);
    expect([asked.length, clock.planned()]).toStrictEqual([2, [START + MATERIALS_GAP_MS + MATERIALS_ASK_MS]]);
    // 端末の時計が、戻っても、聞く。
    clock.set(START - 1000);
    await materials.wake();
    expect(asked).toHaveLength(3);
    // 答えが同じなら、知らせない（画面を、描き直させない）。
    expect(heard).not.toHaveBeenCalled();
  });

  it('返らない答えは、時間で切って、次の間に、聞き直す。閉じたら、もう聞かない', async () => {
    const { clock, asked, server, tab, advance } = bench();
    server.answer = () =>
      new Promise((_, reject) => {
        asked.at(-1)?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const materials = tab();
    void materials.open();
    await advance(MATERIALS_TIMEOUT_MS - 1);
    expect(asked[0]?.aborted).toBe(false);
    await advance(1);
    expect(asked[0]?.aborted).toBe(true);
    server.answer = stopped('pictures', 'map');
    await advance(MATERIALS_ASK_MS);
    expect([asked.length, both(materials)]).toStrictEqual([2, [false, false]]);
    materials.close();
    expect(clock.planned()).toStrictEqual([]);
    await advance(MATERIALS_ASK_MS * 3);
    await materials.wake();
    expect(asked).toHaveLength(2);
  });

  it('覚える所が使えなくても、動く（覚えないだけ）', async () => {
    for (const memory of [memoryOf(true), null]) {
      const { server, tab } = bench({ memory });
      server.answer = stopped('pictures', 'map');
      const materials = tab();
      expect(both(materials)).toStrictEqual([true, true]);
      await materials.open();
      expect(both(materials)).toStrictEqual([false, false]);
      expect(both(tab())).toStrictEqual([true, true]);
    }
  });

  it('聞き手の誤りで、ほかの聞き手は、止まらない', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { server, tab } = bench();
    server.answer = stopped('pictures', 'map');
    const materials = tab();
    const heard = vi.fn();
    materials.subscribe(() => {
      throw new Error('broken');
    });
    materials.subscribe(heard);
    await materials.open();
    expect([heard.mock.calls.length, report.mock.calls.length]).toStrictEqual([1, 1]);
  });
});
