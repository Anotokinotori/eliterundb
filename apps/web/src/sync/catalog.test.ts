import { refusalBody, REFUSALS } from '@eliterundb/api-contract';
import { catalogOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { LocalDb } from '../store/db.ts';
import { CATALOG_GAP_MS, CATALOG_STALE_MS, CATALOG_TIMEOUT_MS, CatalogShelf } from './catalog.ts';
import { FakeClock, tick } from './fakes.ts';

// ゲームの中のものの表の、端末の側（DK-0099）。保存は、IndexedDB の作り物。サーバーと時計は、にせもの。

const START = 1_800_000_000_000;
const NEW = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test', cost: 'limited5' };
const KEY = NEW.key as never;
const nameOf = (shelf: CatalogShelf) => shelf.shown().catalog.character(KEY)?.name.ja ?? null;

const opened: LocalDb[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  vi.restoreAllMocks();
});

function bench() {
  const clock = new FakeClock(START);
  const factory = new IDBFactory();
  const asked: { readonly path: string; readonly signal: AbortSignal | null }[] = [];
  const server = { answer: (): Response | Promise<Response> => Response.json({ version: 'v1', entries: [NEW] }) };
  const client = createApiClient({
    fetch: (input, init) => {
      asked.push({ path: String(input instanceof Request ? input.url : input), signal: init?.signal ?? null });
      return server.answer();
    },
  });
  /** 同じ保存を開く、タブを1つ。 */
  const tab = () => {
    const db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
    opened.push(db);
    const heard = vi.fn();
    const shelf = new CatalogShelf({ db, client, clock });
    shelf.subscribe(heard);
    return { db, shelf, heard };
  };
  return { clock, asked, server, tab, later: (ms: number) => clock.set(clock.now() + ms) };
}

describe('引く', () => {
  it('作っただけで、はじめの表が引ける。保存も開かず、要求も出さない', () => {
    const { asked, tab } = bench();
    const { db, shelf, heard } = tab();
    expect(shelf.shown().version).toBeNull();
    expect(shelf.shown().catalog.characters).toStrictEqual(catalogOf(CATALOG_BASE).characters);
    expect(nameOf(shelf)).toBeNull();
    expect([db.isOpen(), asked.length, heard.mock.calls.length]).toStrictEqual([false, 0, 0]);
  });

  it('使い始めると、取って、重ねて、覚える。知らせは1回。中身が変わるまで、同じ値を返す', async () => {
    const { asked, tab } = bench();
    const { db, shelf, heard } = tab();
    await shelf.open();
    expect([shelf.shown().version, nameOf(shelf), shelf.shown().catalog.costs.character(KEY)]).toStrictEqual(['v1', '試験の人', 'limited5']);
    expect(shelf.shown()).toBe(shelf.shown());
    expect(heard).toHaveBeenCalledTimes(1);
    expect(asked.map(({ path }) => path)).toStrictEqual(['/api/catalog']);
    expect(await db.catalog.toArray()).toStrictEqual([{ name: 'catalog', at: START, version: 'v1', entries: [NEW] }]);
  });

  it('読み込み直すと、つながらなくても、覚えている表で引ける', async () => {
    const { server, tab, later } = bench();
    await tab().shelf.open();
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    for (const passed of [0, CATALOG_STALE_MS * 100]) {
      later(passed);
      const { shelf, heard } = tab();
      await shelf.open();
      expect([shelf.shown().version, nameOf(shelf), heard.mock.calls.length]).toStrictEqual(['v1', '試験の人', 1]);
    }
  });

  it('読めない行（知らない種類・壊れた行）は、飛ばす。覚えには、そのまま残す', async () => {
    const { server, tab } = bench();
    const entries = [{ kind: 'pet', key: '1' }, null, { ...NEW, rarity: 9 }, { ...NEW, added: 'later' }];
    server.answer = () => Response.json({ version: 'v2', entries });
    const { db, shelf } = tab();
    await shelf.open();
    expect(nameOf(shelf)).toBe('試験の人');
    expect((await db.catalog.get('catalog'))?.entries).toStrictEqual(entries);
  });

  it('承認が外れたら、名前は、出なくなる。はじめの表の中身も、もとに戻る', async () => {
    const { server, tab, later } = bench();
    const jean = CATALOG_BASE.find((entry) => entry.key === '10000003');
    server.answer = () => Response.json({ version: 'v1', entries: [NEW, { ...jean, cost: 'other' }] });
    const { shelf, heard } = tab();
    await shelf.open();
    expect([nameOf(shelf), shelf.shown().catalog.costs.character('10000003' as never)]).toStrictEqual(['試験の人', 'other']);
    server.answer = () => Response.json({ version: 'v0', entries: [] });
    later(CATALOG_STALE_MS);
    await shelf.wake();
    expect([nameOf(shelf), shelf.shown().catalog.costs.character('10000003' as never), heard.mock.calls.length]).toStrictEqual([null, 'standard5', 2]);
  });

  it('聞くのをやめたら、知らせない', async () => {
    const { tab } = bench();
    const { shelf } = tab();
    const heard = vi.fn();
    shelf.subscribe(heard)();
    await shelf.open();
    expect(heard).not.toHaveBeenCalled();
  });

  it('聞き手が落ちても、ほかの聞き手に知らせ、覚えて、次も取りに行く', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { asked, tab, later } = bench();
    const { db, shelf } = tab();
    const heard = vi.fn();
    shelf.subscribe(() => {
      throw new Error('broken listener');
    });
    shelf.subscribe(heard);
    await shelf.open();
    expect([heard.mock.calls.length, logged.mock.calls.length, (await db.catalog.get('catalog'))?.version]).toStrictEqual([1, 1, 'v1']);
    later(CATALOG_STALE_MS);
    await shelf.wake();
    expect(asked).toHaveLength(2);
  });
});

describe('取りに行く時', () => {
  it('古くなるまでは、画面に戻っても、取りに行かない。同じ版なら、知らせない', async () => {
    const { asked, tab, later, clock } = bench();
    const { db, shelf, heard } = tab();
    await shelf.wake();
    expect(asked).toHaveLength(0);
    await shelf.open();
    later(CATALOG_STALE_MS - 1);
    await shelf.wake();
    expect(asked).toHaveLength(1);
    later(1);
    await shelf.wake();
    expect([asked.length, heard.mock.calls.length, (await db.catalog.get('catalog'))?.at]).toStrictEqual([2, 1, clock.now()]);
  });

  it('表に無い名前に、いくつ会っても、要求は1つ。間を置けば、もう1度、取りに行く', async () => {
    const { asked, tab, later } = bench();
    const { shelf } = tab();
    await Promise.all([shelf.open(), ...Array.from({ length: 100 }, () => shelf.seek())]);
    expect(asked).toHaveLength(1);
    later(CATALOG_GAP_MS - 1);
    await shelf.seek();
    expect(asked).toHaveLength(1);
    later(1);
    await Promise.all([shelf.seek(), shelf.seek(), shelf.wake()]);
    expect(asked).toHaveLength(2);
  });

  it('ほかのタブが、取り終えていれば、覚えを読むだけ', async () => {
    const { asked, server, tab, later } = bench();
    const [one, two] = [tab(), tab()];
    await one.shelf.open();
    await two.shelf.open();
    expect(asked).toHaveLength(1);
    server.answer = () => Response.json({ version: 'v2', entries: [] });
    later(CATALOG_GAP_MS);
    await one.shelf.seek();
    await two.shelf.seek();
    expect([asked.length, two.shelf.shown().version, nameOf(two.shelf)]).toStrictEqual([2, 'v2', null]);
  });

  it('時計が戻っていたら、先の時刻の覚えは、古いものとして、取り直す（覚えていた名前は、そのあいだも、引ける）', async () => {
    const { asked, tab, clock, server } = bench();
    await tab().shelf.open();
    clock.set(START - 1000);
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    const { shelf } = tab();
    await shelf.open();
    expect([asked.length, nameOf(shelf)]).toStrictEqual([2, '試験の人']);
  });
});

describe('うまくいかないとき', () => {
  it.each([
    ['届かない', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['休んでいる', () => Response.json(refusalBody('feature-resting'), { status: REFUSALS['feature-resting'] })],
    ['ログインが切れている', () => Response.json(refusalBody('signed-out'), { status: REFUSALS['signed-out'] })],
    ['形の違う答え', () => Response.json({ version: 1, entries: [NEW] })],
    ['空の答え', () => Response.json(null)],
    ['JSON でない答え', () => new Response('<html>')],
  ] as const)('%s：前の表のまま。覚えも変わらない。間を置いて、やり直す', async (_name, answer) => {
    const { asked, server, tab, later } = bench();
    const { db, shelf, heard } = tab();
    await shelf.open();
    const [before, held] = [shelf.shown(), await db.catalog.toArray()];
    server.answer = answer;
    later(CATALOG_STALE_MS);
    await shelf.wake();
    await shelf.seek();
    expect(asked).toHaveLength(2);
    expect(shelf.shown()).toBe(before);
    expect(await db.catalog.toArray()).toStrictEqual(held);
    server.answer = () => Response.json({ version: 'v3', entries: [] });
    later(CATALOG_GAP_MS);
    await shelf.wake();
    expect([asked.length, shelf.shown().version, heard.mock.calls.length]).toStrictEqual([3, 'v3', 2]);
  });

  it('届かずに終わったあとは、つながったら（wake）、間を置かずに、取りに行く。表に無い名前（seek）では、間を置く', async () => {
    const { asked, server, tab, later } = bench();
    const { shelf } = tab();
    const reach = server.answer;
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    await shelf.open();
    later(1000);
    await shelf.seek();
    expect(asked).toHaveLength(1);
    server.answer = reach;
    await Promise.all([shelf.wake(), shelf.wake()]);
    expect([asked.length, nameOf(shelf)]).toStrictEqual([2, '試験の人']);
  });

  it('届かずに開いた、いくつものタブに、つながったあとで戻っても、取りに行くのは、はじめの1つだけ。ほかは、覚えを読む', async () => {
    const { asked, server, tab, later } = bench();
    const tabs = [tab(), tab(), tab()];
    const reach = server.answer;
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    for (const { shelf } of tabs) await shelf.open();
    expect(asked).toHaveLength(3);
    server.answer = reach;
    later(1000);
    for (const { shelf } of tabs) await shelf.wake();
    expect([asked.length, ...tabs.map(({ shelf }) => nameOf(shelf))]).toStrictEqual([4, '試験の人', '試験の人', '試験の人']);
  });

  it('届かないまま、待っているあいだに、何度画面に戻っても、あと1回だけ、試す。断られた（届いた）あとは、間を置く', async () => {
    const { asked, server, tab, later } = bench();
    const { shelf } = tab();
    let fail = (_error: Error): void => {};
    server.answer = () => new Promise((_resolve, reject) => (fail = reject));
    const opening = shelf.open();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    later(1000);
    const woken = [shelf.wake(), shelf.wake(), shelf.wake()];
    server.answer = () => Promise.reject(new TypeError('Failed to fetch'));
    fail(new TypeError('Failed to fetch'));
    await Promise.all([opening, ...woken]);
    expect(asked).toHaveLength(2);
    server.answer = () => Response.json(refusalBody('feature-resting'), { status: REFUSALS['feature-resting'] });
    later(1);
    await shelf.wake();
    later(1);
    await shelf.wake();
    expect(asked).toHaveLength(3);
  });

  it('答えが返らなければ、時間の上限でやめる。そのあとは、また、取りに行ける', async () => {
    const { asked, server, tab, clock, later } = bench();
    const { shelf } = tab();
    server.answer = () =>
      new Promise((_resolve, reject) => {
        asked.at(-1)?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
      });
    const waiting = shelf.open();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(clock.planned()).toStrictEqual([START + CATALOG_TIMEOUT_MS]);
    clock.set(START + CATALOG_TIMEOUT_MS);
    clock.due(clock.now())?.run();
    await waiting;
    expect([shelf.shown().version, clock.planned().length]).toStrictEqual([null, 0]);
    server.answer = () => Response.json({ version: 'v1', entries: [NEW] });
    later(CATALOG_GAP_MS);
    await shelf.wake();
    // 答えが来たら、時間切れの予定は、残さない。
    expect([shelf.shown().version, clock.planned().length]).toStrictEqual(['v1', 0]);
  });

  it('保存が使えなくても（閉じている・壊れた覚え）、取って、引ける', async () => {
    const { tab } = bench();
    const closed = tab();
    closed.db.close({ disableAutoOpen: true });
    await closed.shelf.open();
    expect(nameOf(closed.shelf)).toBe('試験の人');
    const odd = tab();
    await odd.db.catalog.put({ name: 'catalog', at: START, version: 1, entries: null } as never);
    await odd.shelf.open();
    expect(nameOf(odd.shelf)).toBe('試験の人');
  });

  it('取っている途中で、保存が消されても（wipe）、空の保存を作り直さない。このタブでは、引ける', async () => {
    const { asked, server, tab } = bench();
    const { db, shelf } = tab();
    let answer = (_response: Response): void => {};
    server.answer = () => new Promise((resolve) => (answer = resolve));
    const waiting = shelf.open();
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    await db.delete();
    answer(Response.json({ version: 'v1', entries: [NEW] }));
    await waiting;
    await tick();
    expect([nameOf(shelf), db.isOpen()]).toStrictEqual(['試験の人', false]);
  });
});
