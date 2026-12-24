import { createHash } from 'node:crypto';
import { type CatalogEntry } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { LocalDb } from '../store/db.ts';
import { CATALOG_STALE_MS, CatalogShelf } from './catalog.ts';
import { FakeClock, tick } from './fakes.ts';
import { Materials, MATERIALS_GAP_MS } from './materials.ts';
import { Pictures, PICTURES_GAP_MAX_MS, PICTURES_GAP_MS } from './pictures.ts';

// 画像の配信を止め、1枚だけ外してから、戻したとき（DK-0106 の「戻すとき」）。表・出してよいか・画像は、本物の部品。サーバー・保存・時計は、にせもの。

const START = 1_800_000_000_000;
const PLACE = 'https://pictures.some-name.workers.dev/small';
const NEW = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test', cost: 'limited5' } as unknown as CatalogEntry;
const ADDED = { kind: 'character', key: NEW.key as never } as const;
const AYAKA = { kind: 'character', key: '10000002' as never } as const;
/** サーバーの言う版（server の catalog/entries.ts と同じ作り）。 */
const versionOf = (base: readonly CatalogEntry[], entries: readonly CatalogEntry[]): string => createHash('sha256').update(JSON.stringify([base, entries])).digest('hex').slice(0, 16);
/** 頼んだ取り直し。版の計算は、待ち時間が決まらないので、終わるのを待つ。 */
const renewals: Promise<unknown>[] = [];
const settle = async (): Promise<void> => {
  for (let spins = 0; spins < 20; spins++) await tick();
  while (renewals.length > 0) await renewals.pop();
  for (let spins = 0; spins < 20; spins++) await tick();
};

const opened: LocalDb[] = [];
afterEach(() => {
  for (const db of opened.splice(0)) db.close();
  vi.restoreAllMocks();
});

function bench() {
  const clock = new FakeClock(START);
  const factory = new IDBFactory();
  const kept = new Map<string, string>();
  const memory = { getItem: (name: string) => kept.get(name) ?? null, setItem: (name: string, word: string) => void kept.set(name, word), removeItem: (name: string) => void kept.delete(name) };
  /** サーバー：止めているか・コードの持つ、はじめの表・承認した分。`down`：表だけ、答えない。 */
  const server = { on: true, base: CATALOG_BASE as readonly CatalogEntry[], entries: [NEW] as readonly CatalogEntry[], down: false, asked: 0 };
  const answer = (path: string): Response | Promise<Response> => {
    if (path === '/api/pictures') return Response.json({ on: server.on, map: true });
    server.asked++;
    return server.down ? Promise.reject(new TypeError('Failed to fetch')) : Response.json({ version: versionOf(server.base, server.entries), entries: server.entries });
  };
  const client = createApiClient({ fetch: (input) => Promise.resolve(answer(new URL(String(input instanceof Request ? input.url : input), 'https://site.test').pathname)) });
  const tab = async () => {
    const db = new LocalDb('test', { indexedDB: factory, IDBKeyRange });
    opened.push(db);
    const catalog = new CatalogShelf({ db, client, clock });
    const materials = new Materials({ client, clock, memory, visible: () => true });
    const renew = () => {
      const renewed = catalog.renew();
      renewals.push(renewed);
      return renewed;
    };
    const pictures = new Pictures({ catalog: { shown: catalog.shown, subscribe: catalog.subscribe, renew }, materials, clock, memory, origin: 'https://pictures.some-name.workers.dev' });
    const heard = vi.fn();
    pictures.subscribe(heard);
    await Promise.all([catalog.open(), materials.open()]);
    await settle();
    const src = () => [ADDED, AYAKA].map((of) => pictures.shown().src(of, 'small'));
    return { db, catalog, materials, pictures, heard, src };
  };
  /** 時刻を `ms` 進めて、期限の来た予定を走らせる。 */
  const later = async (ms: number): Promise<void> => {
    const end = clock.now() + ms;
    for (let task = clock.due(end); task !== undefined; task = clock.due(end)) {
      clock.set(Math.max(clock.now(), task.at));
      task.run();
      await settle();
    }
    clock.set(end);
  };
  return { clock, server, kept, tab, later };
}
const BOTH = [`${PLACE}/UI_AvatarIcon_Test.webp`, `${PLACE}/UI_AvatarIcon_Ayaka.webp`];

/** 止まっているのを、`tab` に見せてから、`fix` で直して、戻す。 */
async function turned({ clock, server }: ReturnType<typeof bench>, one: Awaited<ReturnType<ReturnType<typeof bench>['tab']>>, fix: () => void): Promise<void> {
  server.on = false;
  clock.set(clock.now() + MATERIALS_GAP_MS);
  await one.materials.wake();
  expect(one.src()).toStrictEqual(['', '']);
  fix();
  server.on = true;
  clock.set(clock.now() + MATERIALS_GAP_MS);
  await one.materials.wake();
}

describe('止めているあいだに外した画像は、戻ったあとも、出さない', () => {
  it('管理者が承認を外したもの：覚えている表が古くなくても、取り直して、届くまでは、どれも出さない', async () => {
    const made = bench();
    const one = await made.tab();
    expect(one.src()).toStrictEqual(BOTH);
    await turned(made, one, () => (made.server.entries = []));
    // 戻ったと聞いた、その時から。
    expect(one.src()).toStrictEqual(['', '']);
    await settle();
    expect([one.src(), made.kept.size]).toStrictEqual([['', BOTH[1]], 0]);
  });

  it('はじめの表（コードの中）から外したもの：前の版のコードのままの画面には、どれも出さない。サーバーと同じコードになれば、出る', async () => {
    const made = bench();
    const one = await made.tab();
    await turned(made, one, () => (made.server.base = CATALOG_BASE.filter(({ key }) => key !== AYAKA.key)));
    expect(one.src()).toStrictEqual(['', '']);
    await made.later(24 * 60 * 60_000);
    expect(one.src()).toStrictEqual(['', '']);
    // 開き直しても、まだ前のコードなら、同じ。
    const again = await made.tab();
    expect(again.src()).toStrictEqual(['', '']);
    expect([...made.kept.keys()]).toStrictEqual(['eliterundb:picture-list']);
    // 画面のコードと、サーバーの、はじめの表が、そろった。
    made.server.base = CATALOG_BASE;
    const fresh = await made.tab();
    expect([fresh.src(), made.kept.size]).toStrictEqual([BOTH, 0]);
  });

  it('届くまでは、開いたままの画面でも、開き直した画面でも、出さない。届かなければ、間を2倍ずつあけて取り直し、つながれば、すぐ取り直して、知らせる', async () => {
    const made = bench();
    const { server, later } = made;
    const one = await made.tab();
    await turned(made, one, () => {
      server.entries = [];
      server.down = true;
      server.asked = 0;
    });
    await settle();
    expect([one.src(), server.asked]).toStrictEqual([['', ''], 1]);
    // 間があくまでは、取り直さない。あいたら、1回だけ。
    const waits: (readonly [number, number])[] = [];
    for (let gap = PICTURES_GAP_MS; waits.length < 8; gap = Math.min(2 * gap, PICTURES_GAP_MAX_MS)) {
      server.asked = 0;
      await later(gap - 1);
      const early = server.asked;
      await later(1);
      waits.push([early, server.asked - early]);
    }
    expect(waits).toStrictEqual(Array(8).fill([0, 1]));
    const again = await made.tab();
    expect(again.src()).toStrictEqual(['', '']);
    server.down = false;
    one.heard.mockClear();
    one.pictures.wake();
    await settle();
    expect([one.src(), one.heard.mock.calls.length > 0, one.pictures.shown() === one.pictures.shown()]).toStrictEqual([['', BOTH[1]], true, true]);
    // 開き直した画面も、自分で確かめる。
    expect(again.src()).toStrictEqual(['', '']);
    again.pictures.wake();
    await settle();
    expect([again.src(), made.kept.size]).toStrictEqual([['', BOTH[1]], 0]);
  });

  it('答えを待つあいだに、また止めて、直して、戻したら、前の答えは使わず、そのあとに取り直したものを使う', async () => {
    const made = bench();
    const { server, clock } = made;
    const one = await made.tab();
    let release: () => void = () => {};
    const held = new Promise<void>((done) => void (release = done));
    const renew = vi.spyOn(one.catalog, 'renew');
    renew.mockImplementationOnce(() => held.then(() => 'same'));
    await turned(made, one, () => {});
    server.on = false;
    clock.set(clock.now() + MATERIALS_GAP_MS);
    await one.materials.wake();
    release();
    await settle();
    expect([one.src(), made.kept.size]).toStrictEqual([['', ''], 2]);
    server.entries = [];
    server.on = true;
    clock.set(clock.now() + MATERIALS_GAP_MS);
    await one.materials.wake();
    await settle();
    expect([one.src(), renew.mock.calls.length]).toStrictEqual([['', BOTH[1]], 2]);
  });

  it('止まっているのを知らないタブが、表を取っても、端末の覚えは、消えない。止めていなければ、余計には取りに行かない', async () => {
    const made = bench();
    const one = await made.tab();
    const unaware = await made.tab();
    expect(made.server.asked).toBe(1);
    await turned(made, one, () => (made.server.down = true));
    made.clock.set(made.clock.now() + CATALOG_STALE_MS);
    made.server.down = false;
    await unaware.catalog.wake();
    unaware.pictures.wake();
    await settle();
    expect([unaware.src(), one.src(), made.kept.size]).toStrictEqual([BOTH, ['', ''], 1]);
  });

  it('届いたが、画面のコードが違うときは、画面に戻っても、間があくまで、取り直さない', async () => {
    const made = bench();
    const one = await made.tab();
    await turned(made, one, () => (made.server.base = CATALOG_BASE.filter(({ key }) => key !== AYAKA.key)));
    await settle();
    made.server.asked = 0;
    one.pictures.wake();
    await settle();
    expect(made.server.asked).toBe(0);
    await made.later(PICTURES_GAP_MS);
    expect(made.server.asked).toBe(1);
  });

  it('止まっているのを見た覚えだけがある端末（表の覚えが無い）でも、確かめるまでは、出さない。確かめ終える前に閉じても、続く', async () => {
    const made = bench();
    const { server, kept, clock } = made;
    const one = await made.tab();
    server.on = false;
    clock.set(clock.now() + MATERIALS_GAP_MS);
    await one.materials.wake();
    // ほかのタブが、表の覚えを消した。
    expect([kept.delete('eliterundb:picture-list'), [...kept.keys()]]).toStrictEqual([true, ['eliterundb:pictures']]);
    server.entries = [];
    server.on = true;
    server.down = true;
    const again = await made.tab();
    expect([again.src(), [...kept.keys()]]).toStrictEqual([['', ''], ['eliterundb:picture-list']]);
    // 戻った、と聞いたときも。
    kept.clear();
    server.on = false;
    clock.set(clock.now() + MATERIALS_GAP_MS);
    await again.materials.wake();
    kept.delete('eliterundb:picture-list');
    server.on = true;
    clock.set(clock.now() + MATERIALS_GAP_MS);
    await again.materials.wake();
    await settle();
    expect([again.src(), [...kept.keys()]]).toStrictEqual([['', ''], ['eliterundb:picture-list']]);
    server.down = false;
    const fresh = await made.tab();
    expect([fresh.src(), kept.size]).toStrictEqual([['', BOTH[1]], 0]);
  });

  it('タブが2つで、2度止まったとき：戻ったのを、片方だけが見ていても、2度めの停止は、端末に残る。開き直した画面に、外した絵は、出ない', async () => {
    const made = bench();
    const { server, kept, clock } = made;
    const [slow, quick] = [await made.tab(), await made.tab()];
    const look = async (one: typeof slow): Promise<void> => {
      clock.set(clock.now() + MATERIALS_GAP_MS);
      await one.materials.wake();
      await settle();
    };
    server.on = false;
    for (const one of [slow, quick]) await look(one);
    server.on = true;
    await look(quick);
    expect([quick.src(), kept.size]).toStrictEqual([BOTH, 0]);
    server.on = false;
    await look(slow);
    for (const one of [slow, quick]) {
      one.materials.close();
      one.pictures.close();
    }
    server.entries = [];
    server.on = true;
    const again = await made.tab();
    expect([again.src(), kept.size]).toStrictEqual([['', BOTH[1]], 0]);
  });

  it('はじめの表が、サーバーと違う画面は、表を端末に覚えられないときも、どれも出さない', async () => {
    const made = bench();
    const one = await made.tab();
    vi.spyOn(one.db.catalog, 'put').mockImplementation(() => Promise.reject(new Error('書けない')) as never);
    await turned(made, one, () => (made.server.base = CATALOG_BASE.filter(({ key }) => key !== AYAKA.key)));
    await made.later(24 * 60 * 60_000);
    expect(one.src()).toStrictEqual(['', '']);
  });

  it('届いた表を、端末に覚えられなければ、この画面では出すが、開き直した画面では、また確かめる', async () => {
    const made = bench();
    const { server, kept } = made;
    const one = await made.tab();
    const put = vi.spyOn(one.db.catalog, 'put').mockImplementation(() => Promise.reject(new Error('書けない')) as never);
    await turned(made, one, () => (server.entries = []));
    await settle();
    expect([one.src(), [...kept.keys()], put.mock.calls.length]).toStrictEqual([['', BOTH[1]], ['eliterundb:picture-list'], 1]);
    // 開き直した画面が覚えているのは、外す前の表。
    server.down = true;
    const again = await made.tab();
    expect(again.src()).toStrictEqual(['', '']);
    server.down = false;
    again.pictures.wake();
    await settle();
    expect([again.src(), kept.size]).toStrictEqual([['', BOTH[1]], 0]);
  });

  it('やめたら、取り直す予定も、残らない', async () => {
    const made = bench();
    const one = await made.tab();
    await turned(made, one, () => (made.server.down = true));
    await settle();
    one.materials.close();
    one.pictures.close();
    expect(made.clock.planned()).toStrictEqual([]);
  });
});
