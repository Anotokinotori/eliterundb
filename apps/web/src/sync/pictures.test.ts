import { REFUSALS, refusalBody } from '@eliterundb/api-contract';
import { type CatalogEntry, catalogOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import type { CatalogShown } from './catalog.ts';
import { FakeClock, tick } from './fakes.ts';
import { Pictures, PICTURES_ASK_MS, PICTURES_GAP_MS, PICTURES_MEMORY, PICTURES_TIMEOUT_MS } from './pictures.ts';

// 画像の引き方の、画面の側（DK-0102・DK-0104・DK-0106）。サーバー・時計・覚える所・表は、にせもの。

const START = 1_800_000_000_000;
const PLACE = 'https://pictures.some-name.workers.dev';
const NEW = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test', cost: 'limited5' } as unknown as CatalogEntry;
const character = (key: string) => ({ kind: 'character', key: key as never }) as const;
const weapon = (key: string) => ({ kind: 'weapon', key: key as never }) as const;
const artifactSet = (key: string) => ({ kind: 'artifactSet', key: key as never }) as const;
const AYAKA = character('10000002');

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

function bench({ hostname = 'www.some-name.workers.dev', memory = memoryOf() as ReturnType<typeof memoryOf> | null } = {}) {
  const clock = new FakeClock(START);
  const asked: AbortSignal[] = [];
  const server = { answer: (): Response | Promise<Response> => Response.json({ on: true }) };
  const client = createApiClient({
    fetch: (input, init) => {
      expect(new URL(input instanceof Request ? input.url : String(input), 'http://localhost').pathname).toBe('/api/pictures');
      asked.push(init?.signal as AbortSignal);
      return server.answer();
    },
  });
  const shelf = { now: { version: null, catalog: catalogOf(CATALOG_BASE) } as CatalogShown, heard: new Set<() => void>() };
  const catalog = {
    shown: () => shelf.now,
    subscribe: (heard: () => void) => {
      shelf.heard.add(heard);
      return () => void shelf.heard.delete(heard);
    },
  };
  const page = { visible: true };
  /** 開き直した画面を、1つ。 */
  const tab = () => new Pictures({ catalog, client, clock, hostname, memory, visible: () => page.visible });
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
  return { clock, asked, server, shelf, memory, page, tab, advance };
}
const stopped = () => Response.json({ on: false });

afterEach(() => {
  vi.restoreAllMocks();
});

describe('場所を引く', () => {
  it('表のものの、使う形の画像の場所を返す。聖遺物は、部位も', () => {
    const { src } = bench().tab().shown();
    expect(src(AYAKA, 'small')).toBe(`${PLACE}/small/UI_AvatarIcon_Ayaka.webp`);
    expect(src(AYAKA, 'tall')).toBe(`${PLACE}/tall/UI_Gacha_AvatarIcon_Ayaka.webp`);
    expect(src(weapon('15502'), 'large')).toBe(`${PLACE}/large/UI_EquipIcon_Bow_Amos.webp`);
    expect(src(artifactSet('15001'), 'small')).toBe(`${PLACE}/small/UI_RelicIcon_15001_4.webp`);
    expect(src(artifactSet('15001'), 'small', 'circlet')).toBe(`${PLACE}/small/UI_RelicIcon_15001_3.webp`);
  });

  it('表に無いもの（承認の前のもの）・作っていない形・置き場所の分からない住所では、空の文字', () => {
    const { src } = bench().tab().shown();
    expect([src(character('10000999'), 'small'), src(weapon('99999'), 'small'), src(artifactSet('99999'), 'small'), src(character('10000005'), 'tall'), src(weapon('15502'), 'tall')]).toStrictEqual(['', '', '', '', '']);
    for (const hostname of ['', 'example.com', '127.0.0.1']) expect(bench({ hostname }).tab().shown().src(AYAKA, 'small'), hostname).toBe('');
    expect(bench({ hostname: 'localhost' }).tab().shown().src(AYAKA, 'small')).toBe('http://localhost:8281/small/UI_AvatarIcon_Ayaka.webp');
  });

  it('表が変わると、知らせて、新しいものも引ける。変わるまでは、同じ値を返す', () => {
    const { shelf, tab } = bench();
    const pictures = tab();
    const heard = vi.fn();
    const forget = pictures.subscribe(heard);
    const before = pictures.shown();
    expect(pictures.shown()).toBe(before);
    shelf.now = { version: 'v1', catalog: catalogOf(CATALOG_BASE, [NEW]) };
    for (const tell of shelf.heard) tell();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(pictures.shown()).not.toBe(before);
    expect(pictures.shown().src(character('10000999'), 'small')).toBe(`${PLACE}/small/UI_AvatarIcon_Test.webp`);
    forget();
    expect(shelf.heard.size).toBe(0);
  });
});

describe('まとめて止める', () => {
  it('作っただけでは、要求を出さない。止まっている、と聞くと、知らせて、どれも空の文字。戻すと、また引ける', async () => {
    const { asked, server, memory, tab, advance } = bench();
    const pictures = tab();
    const heard = vi.fn();
    pictures.subscribe(heard);
    await advance(PICTURES_ASK_MS * 3);
    await pictures.wake();
    expect(asked).toHaveLength(0);
    server.answer = stopped;
    await pictures.open();
    expect([asked.length, heard.mock.calls.length]).toStrictEqual([1, 1]);
    for (const src of [pictures.shown().src(AYAKA, 'small'), pictures.shown().src(AYAKA, 'tall'), pictures.shown().src(weapon('15502'), 'large')]) expect(src).toBe('');
    expect(pictures.shown()).toBe(pictures.shown());
    expect([...(memory?.kept ?? [])]).toStrictEqual([[PICTURES_MEMORY, 'stopped']]);
    server.answer = () => Response.json({ on: true });
    await advance(PICTURES_ASK_MS);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(pictures.shown().src(AYAKA, 'small')).not.toBe('');
    expect(memory?.kept.size).toBe(0);
  });

  it('開いたままの画面にも、決めた間のうちに、効く。画面に出ていないあいだは、聞かない。戻ったら、すぐ聞く', async () => {
    const { asked, server, page, tab, advance } = bench();
    const pictures = tab();
    await pictures.open();
    server.answer = stopped;
    await advance(PICTURES_ASK_MS - 1);
    expect([asked.length, pictures.shown().src(AYAKA, 'small') === '']).toStrictEqual([1, false]);
    await advance(1);
    expect([asked.length, pictures.shown().src(AYAKA, 'small')]).toStrictEqual([2, '']);
    page.visible = false;
    await advance(PICTURES_ASK_MS * 20);
    expect(asked).toHaveLength(2);
    page.visible = true;
    server.answer = () => Response.json({ on: true });
    await pictures.wake();
    expect([asked.length, pictures.shown().src(AYAKA, 'small') === '']).toStrictEqual([3, false]);
    // 戻ったあとも、続けて聞く。
    await advance(PICTURES_ASK_MS);
    expect(asked).toHaveLength(4);
  });

  it('止まっている、と聞いた端末は、開き直すと、はじめから出さない（つながらなくても）。止まっていない、と聞いた分は、覚えない', async () => {
    const { server, tab, memory } = bench();
    await tab().open();
    expect(memory?.kept.size).toBe(0);
    server.answer = stopped;
    await tab().open();
    const again = tab();
    expect(again.shown().src(AYAKA, 'small')).toBe('');
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await again.open();
    expect(again.shown().src(AYAKA, 'small')).toBe('');
  });

  it('聞けなかったとき（つながらない・落ちた・おかしな答え）は、前のまま。次に戻ったとき、間を置かずに、聞き直す', async () => {
    const answers: readonly (() => Response | Promise<Response>)[] = [
      () => Promise.reject(new TypeError('Failed to fetch')),
      () => Response.json(refusalBody('failed'), { status: REFUSALS.failed }),
      () => Response.json(refusalBody('busy'), { status: REFUSALS.busy }),
      () => new Response('<!doctype html>', { status: 200 }),
      () => Response.json(null),
      () => Response.json({ on: 'false' }),
    ];
    for (const was of [true, false]) {
      for (const [i, answer] of answers.entries()) {
        const { asked, server, tab } = bench();
        server.answer = () => Response.json({ on: was });
        const pictures = tab();
        await pictures.open();
        const heard = vi.fn();
        pictures.subscribe(heard);
        server.answer = answer;
        await pictures.open();
        await pictures.wake();
        expect([asked.length, heard.mock.calls.length, pictures.shown().src(AYAKA, 'small') !== ''], `${i}`).toStrictEqual([3, 0, was]);
      }
    }
  });

  it('続けて戻っても、間が短ければ、聞き直さない。聞く予定は、いつも1つ', async () => {
    const { clock, asked, tab, advance } = bench();
    const pictures = tab();
    const heard = vi.fn();
    pictures.subscribe(heard);
    // はじめの答えを待っているあいだに戻っても、重ねて聞かない。
    await Promise.all([pictures.open(), pictures.wake(), pictures.wake()]);
    expect(asked).toHaveLength(1);
    await advance(PICTURES_GAP_MS - 1);
    for (let i = 0; i < 5; i++) await pictures.wake();
    expect([asked.length, clock.planned()]).toStrictEqual([1, [START + PICTURES_ASK_MS]]);
    await advance(1);
    await Promise.all([pictures.wake(), pictures.wake()]);
    expect([asked.length, clock.planned()]).toStrictEqual([2, [START + PICTURES_GAP_MS + PICTURES_ASK_MS]]);
    // 端末の時計が、戻っても、聞く。
    clock.set(START - 1000);
    await pictures.wake();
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
    const pictures = tab();
    void pictures.open();
    await advance(PICTURES_TIMEOUT_MS - 1);
    expect(asked[0]?.aborted).toBe(false);
    await advance(1);
    expect(asked[0]?.aborted).toBe(true);
    server.answer = stopped;
    await advance(PICTURES_ASK_MS);
    expect([asked.length, pictures.shown().src(AYAKA, 'small')]).toStrictEqual([2, '']);
    pictures.close();
    expect(clock.planned()).toStrictEqual([]);
    await advance(PICTURES_ASK_MS * 3);
    await pictures.wake();
    expect(asked).toHaveLength(2);
  });

  it('覚える所が使えなくても、動く（覚えないだけ）', async () => {
    for (const memory of [memoryOf(true), null]) {
      const { server, tab } = bench({ memory });
      server.answer = stopped;
      const pictures = tab();
      expect(pictures.shown().src(AYAKA, 'small')).not.toBe('');
      await pictures.open();
      expect(pictures.shown().src(AYAKA, 'small')).toBe('');
      expect(tab().shown().src(AYAKA, 'small')).not.toBe('');
    }
  });

  it('聞き手の誤りで、ほかの聞き手は、止まらない', async () => {
    const report = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { server, tab } = bench();
    server.answer = stopped;
    const pictures = tab();
    const heard = vi.fn();
    pictures.subscribe(() => {
      throw new Error('broken');
    });
    pictures.subscribe(heard);
    await pictures.open();
    expect([heard.mock.calls.length, report.mock.calls.length]).toStrictEqual([1, 1]);
  });
});
