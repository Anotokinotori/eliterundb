import type { EpochMs, Route, RouteDraft, RouteDraftId, RouteVersion, Run, RunId } from '@eliterundb/domain';
import { newId, ownId, runDateOf } from '@eliterundb/domain';
import { Dexie } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { watchLive } from '../app/watch.ts';
import { mark, markOf, type Phone, twoPhones, World } from './fakes.ts';
import { readBeaten, readByNumber, readLost, readMissing, readNewDrafts, readRan, readRoute, readRoutes, readState } from './route-drafts.ts';
import { renameRoute, takeLost } from './route-keeper.ts';

const worlds: World[] = [];
const phone = (): Phone => {
  const world = new World();
  worlds.push(world);
  return world.device();
};
afterEach(() => {
  for (const world of worlds.splice(0)) world.close();
});

const DAY = 86_400_000;
const START = 1_800_000_000_000;
type Made = { readonly route: Route; readonly version: RouteVersion };

async function make(on: Phone, name: string, n: number): Promise<Made> {
  const saved = await on.keeper({ base: null, stops: mark(n) }).save({ name });
  if (saved.type !== 'saved') throw new Error(saved.type);
  return saved;
}
const run = (made: Made | null, totalMs: number, over: Partial<Run> & { readonly at?: number } = {}): Run => {
  const { at = START, ...rest } = over;
  return {
    id: newId<RunId>(),
    date: runDateOf(at as EpochMs),
    startedAt: at as EpochMs,
    route: made && { route: made.route.id, version: made.version.id },
    outcome: 'finished',
    source: 'manual',
    timing: { kind: 'total', totalMs: totalMs as never },
    kills: null,
    tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
    team: null,
    ...rest,
  };
};
const draft = (made: Made | null, n: number, over: Partial<RouteDraft> = {}): RouteDraft => ({
  id: newId<RouteDraftId>(),
  origin: 'own',
  base: made && { route: made.route.id, version: made.version.id },
  name: null,
  createdAt: START as EpochMs,
  stops: mark(n),
  ...over,
});
const names = async (on: Phone) => (await readRoutes(on.records)).lines.map(({ route }) => route.name);

it('一覧：今の版・自己ベスト・直しかけを、ルートごとに分ける', async () => {
  const on = phone();
  const [a, b] = [await make(on, 'あ', 1), await make(on, 'い', 2)];
  for (const one of [run(a, 2000), run(a, 1500), run(a, 900, { outcome: 'interrupted' }), run(null, 100), run(b, 3000)]) await on.records.put('run', one);
  await on.records.put('routeDraft', draft(a, 5));
  await on.records.put('routeDraft', draft(b, 6, { name: '別案' }));
  await on.records.put('routeDraft', draft(b, 7, { origin: 'ai' }));
  const { lines, fresh } = await readRoutes(on.records);
  const seen = Object.fromEntries(lines.map(({ route, version, best, isOngoing }) => [route.name, [version && markOf(version), best?.timing.totalMs, isOngoing]]));
  expect([seen, fresh]).toEqual([{ あ: [1, 1500, true], い: [2, 3000, false] }, []]);
});

it('一覧の並び：さいごに、走った・直した順。中断も、走ったに数える。時刻の分からない実走は、その日の始まりとみる', async () => {
  const on = phone();
  const [a, b, c] = [await make(on, 'あ', 1), await make(on, 'い', 2), await make(on, 'う', 3)];
  expect(await names(on)).toEqual(['う', 'い', 'あ']);
  await on.records.put('run', run(a, 2000, { at: START + DAY, outcome: 'interrupted' }));
  expect(await names(on)).toEqual(['あ', 'う', 'い']);
  await on.records.put('routeDraft', draft(b, 5, { createdAt: (START + 2 * DAY) as EpochMs }));
  expect(await names(on)).toEqual(['い', 'あ', 'う']);
  await on.records.put('run', run(c, 2000, { at: START + 4 * DAY, startedAt: null, source: 'entered' }));
  expect(await names(on)).toEqual(['う', 'い', 'あ']);
});

it('一覧の並び：直して保存した日も数える。ルートを作った日でも、もとの版の日でもない', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  await make(on, 'い', 2);
  const keeper = await on.edit(a.route);
  await keeper.keep(mark(3));
  await keeper.save();
  // 保存で片付いた下書きの日ではなく、版の日で並ぶ。
  expect([(await on.records.list('routeDraft')).length, await names(on)]).toEqual([0, ['あ', 'い']]);
});

it('一覧：今の版が届いていないルートも、名前で並ぶ。前の版は、読まない', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  const keeper = await on.edit(a.route);
  await keeper.keep(mark(2));
  await keeper.save();
  const b = await make(on, 'い', 3);
  await on.db.items.delete(['routeVersion', b.version.id]);
  const get = vi.spyOn(on.records, 'get');
  const { lines } = await readRoutes(on.records);
  expect(lines.map(({ version }) => version && markOf(version))).toEqual([null, 2]);
  expect(get.mock.calls.map(([, id]) => id)).not.toContain(a.version.id);
});

it('もとの無い直しかけは、ルートと分ける。空のもの・同じ中身のものは、並べない', async () => {
  const on = phone();
  const at = (n: number) => ({ createdAt: (START + n) as EpochMs });
  for (const one of [draft(null, 5, at(1)), draft(null, 5, at(3)), draft(null, 6, at(2)), draft(null, 7, { ...at(4), stops: [] })]) await on.records.put('routeDraft', one);
  const { lines, fresh } = await readRoutes(on.records);
  expect([lines, fresh.map(markOf)]).toEqual([[], [5, 6]]);
  expect(fresh).toEqual((await readNewDrafts(on.records)).ongoing);
  expect(fresh[0]?.createdAt).toBe(START + 3);
});

it('同じ中身の直しかけが2つあれば、新しい1つだけ', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  for (const [n, at] of [[5, 1], [5, 2], [6, 3]] as const) await on.records.put('routeDraft', draft(a, n, { createdAt: (START + at) as EpochMs }));
  const view = await readRoute(on.records, a.route.id);
  expect(view?.ongoing.map((one) => [markOf(one), one.createdAt - START])).toEqual([[6, 3], [5, 2]]);
});

it('走った記録：この版で完走した数と、いちばん速いもの。この版で走っていなければ、前の版の自己ベスト', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  const ran = async () => {
    const got = await readRan(on.records, (await on.records.get('route', a.route.id)) as Route);
    return got && [got.count, got.best.timing.totalMs];
  };
  await on.records.put('run', run(a, 500, { outcome: 'interrupted' }));
  expect(await ran()).toBeNull();
  for (const ms of [2000, 1500]) await on.records.put('run', run(a, ms));
  expect(await ran()).toEqual([2, 1500]);
  const keeper = await on.edit(a.route);
  await keeper.keep(mark(2));
  const saved = await keeper.save();
  expect(await ran()).toEqual([0, 1500]);
  if (saved.type === 'saved') await on.records.put('run', run(saved, 1800));
  expect(await ran()).toEqual([1, 1800]);
});

it('負けた分を、直しかけに戻す：新しい1件になり、いまの行は、そのまま。負けた分は、消える', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  const now = draft(a, 2, { name: '別案' });
  await on.records.put('routeDraft', now);
  await on.db.stash.add({ kind: 'routeDraft', id: now.id, value: { stops: mark(9) } as never, whole: false, why: 'lost', at: START } as never);
  const [lost] = await readLost(on.records, a.route.id);
  if (lost === undefined) throw new Error('負けた分が、無い');
  // 書けなかったときは、負けた分を、捨てない。
  const full = { together: () => Promise.reject(new Error('書けない')), discard: on.records.discard.bind(on.records) };
  await expect(takeLost(full, lost)).rejects.toThrow('書けない');
  expect(await readLost(on.records, a.route.id)).toEqual([lost]);
  await takeLost(on.records, lost);
  const view = await readRoute(on.records, a.route.id);
  expect([view?.ongoing.map(markOf), view?.plans, await readLost(on.records, a.route.id), (await on.records.stash()).length]).toEqual([[9], [now], [], 0]);
});

it('一覧は、ルート・下書き・実走のどれが替わっても、読み直す', async () => {
  const on = phone();
  const before = { ...Dexie.dependencies };
  Object.assign(Dexie.dependencies, { indexedDB: new IDBFactory(), IDBKeyRange });
  const seen: string[] = [];
  const stop = watchLive(() => readRoutes(on.records), (got) => void seen.push(got ? got.now.lines.map(({ route, best, isOngoing, version }) => `${route.name}${version ? markOf(version) : ''}${best ? best.timing.totalMs : ''}${isOngoing ? '直' : ''}`).join() : 'failed'));
  const last = (text: string) => vi.waitFor(() => expect(seen.at(-1)).toBe(text));
  try {
    await last('');
    const a = await make(on, 'あ', 1);
    await last('あ1');
    await on.records.put('run', run(a, 2000));
    await last('あ12000');
    await on.records.put('routeDraft', draft(a, 5));
    await last('あ12000直');
    await on.records.remove('route', a.route.id);
    await last('');
  } finally {
    stop();
    Object.assign(Dexie.dependencies, before);
  }
});

it('住所の番号から、ルートを引く。消したら、ごみ箱の、いちばん新しい名前と、戻す行が分かる', async () => {
  const on = phone();
  const [a] = [await make(on, 'あ', 1), await make(on, 'い', 2)];
  const own = ownId(a.route.id) as string;
  expect((await readByNumber(on.records, own))?.route).toEqual(a.route);
  expect(await readByNumber(on.records, '000000000000')).toBeNull();
  await on.records.remove('route', a.route.id);
  await on.records.restoreTrash((await on.records.trash())[0]?.n ?? 0);
  await renameRoute(on.records, a.route.id, '新しい名前');
  await on.records.remove('route', a.route.id);
  expect(await readByNumber(on.records, own)).toBeNull();
  const { gone } = await readMissing(on.records, own);
  expect([gone?.id, gone?.name]).toEqual([a.route.id, '新しい名前']);
  expect(await on.records.restoreTrash(gone?.n ?? 0)).toBe('done');
  expect((await readByNumber(on.records, own))?.route.name).toBe('新しい名前');
});

it('無い訳：同期を選んでいなければ、どちらも偽。選んで、まだ受け取り終えていなければ waiting。終えたら linked だけ', async () => {
  const on = phone();
  const why = async () => {
    const { gone, waiting, linked } = await readMissing(on.records, '000000000000');
    return [gone, waiting, linked];
  };
  expect(await why()).toEqual([null, false, false]);
  await on.db.link.put({ name: 'link', account: 'someone', phase: 'on' });
  expect(await why()).toEqual([null, true, true]);
  await on.store.settle({ syncedAt: 1, held: null }); // 1回りが、済んだ
  expect(await why()).toEqual([null, false, true]);
  await on.db.link.put({ name: 'link', account: 'someone', phase: 'off' });
  expect(await why()).toEqual([null, false, false]);
});

it('2台で、つながらずに保存・改名した：入らなかった側だけが、何が入らなかったかを知る。片付けると、消える', async () => {
  const world = new World();
  worlds.push(world);
  const { a, b, route } = await twoPhones(world);
  const state = async (on: Phone) => readState(on.records, (await on.records.get('route', route.id)) as Route);
  const none = { unsent: false, missed: null };
  expect([await state(a), await state(b)]).toEqual([none, none]);
  const save = async (on: Phone, n: number) => {
    const keeper = await on.edit(route);
    await keeper.keep(mark(n));
    await keeper.save();
  };
  await save(a, 2);
  await save(b, 3);
  expect((await state(b)).unsent).toBe(true);
  await a.sync();
  await b.sync();
  await a.sync();
  expect(await state(a)).toEqual(none);
  const { unsent, missed } = await state(b);
  expect([unsent, missed?.what, missed?.n.length]).toEqual([false, ['version'], 1]);
  for (const n of missed?.n ?? []) await b.records.discard('notices', n);
  expect(await state(b)).toEqual(none);
  await renameRoute(a.records, route.id, '甲');
  await renameRoute(b.records, route.id, '乙');
  await a.sync();
  await b.sync();
  expect((await state(b)).missed?.what).toEqual(['name']);
  // 同じ値になったら、言うことは無い。
  await renameRoute(b.records, route.id, '乙');
  expect((await state(b)).missed).toBeNull();
});

it('入らなかったことを言うのは、そのルートの、重なった知らせと、同じときに負けた分だけ', async () => {
  const on = phone();
  const [a, b] = [await make(on, 'あ', 1), await make(on, 'い', 2)];
  const missed = async ({ route }: Made) => (await readState(on.records, route)).missed;
  const stash = (at: number, value: object, why = 'lost') => on.db.stash.add({ kind: 'route', id: a.route.id, value, whole: false, why, at } as never);
  const notice = (over: object = {}) => on.db.notices.add({ kind: 'route', id: a.route.id, what: 'conflict', at: START, ...over } as never);
  await stash(START, { name: '負けた名前' });
  // 知らせが、ほかの種類・ほかのルート・ほかのデータのものなら、言わない。
  for (const over of [{ what: 'rejected' }, { what: 'kept' }, { id: b.route.id }, { kind: 'routeDraft' }]) await notice(over);
  expect([await missed(a), await missed(b)]).toEqual([null, null]);
  const n = await notice();
  // 片付けるのは、そのルートの、重なった知らせだけ。
  expect(await missed(a)).toEqual({ what: ['name'], n: [n] });
  // 同じときでも、負けた分でない退避（戻したときの前の値）と、ほかのときの退避は、数えない。
  await on.db.stash.clear();
  await stash(START, { name: '前の名前' }, 'restored');
  await stash(START + 1, { name: '前の名前' });
  expect(await missed(a)).toBeNull();
  // 両方が負けたら、両方。
  await stash(START, { name: '負けた名前', currentVersion: b.version.id });
  expect(await missed(a)).toEqual({ what: ['version', 'name'], n: [n] });
});

it('届いていない印：ルートだけ・版だけが残っていても、届いていない', async () => {
  const world = new World();
  worlds.push(world);
  const { a, route, first } = await twoPhones(world);
  const unsent = async () => (await readState(a.records, route)).unsent;
  expect(await unsent()).toBe(false);
  for (const [kind, id] of [['route', route.id], ['routeVersion', first.id]] as const) {
    const row = await a.db.items.get([kind, id]);
    if (row === undefined) throw new Error(kind);
    await a.db.items.put({ ...row, dirty: ['name'], unsent: 1 });
    expect([kind, await unsent()]).toEqual([kind, true]);
    await a.db.items.put(row);
  }
  expect(await unsent()).toBe(false);
});

it('消したルート：前の形で、戻せない行は、名前を出さない', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  const own = ownId(a.route.id) as string;
  await on.records.remove('route', a.route.id);
  expect((await readMissing(on.records, own)).gone?.name).toBe('あ');
  await on.db.trash.toCollection().modify((row) => void ((row as { value: object }).value = { id: a.route.id, name: 'あ' }));
  expect((await readMissing(on.records, own)).gone).toBeNull();
});

it('つながらずに変えたルートが、ほかの端末で消されていた：名前と、片付ける知らせが分かる。戻すと、版も戻り、ほかの端末にも届く', async () => {
  const world = new World();
  worlds.push(world);
  const { a, b, route } = await twoPhones(world);
  const keeper = await b.edit(route);
  await keeper.keep(mark(3));
  await keeper.save();
  await renameRoute(b.records, route.id, '乙');
  await a.records.remove('route', route.id);
  await a.sync();
  await b.sync();
  expect([await names(b), await readBeaten(a.records)]).toEqual([[], []]); // 消した側には、言わない
  const [one, ...more] = await readBeaten(b.records);
  expect([one?.id, one?.name, one?.n.length, more]).toEqual([route.id, '乙', 1, []]);
  const row = (await b.records.putAside('route', route.id)).trash[0];
  expect(await b.records.restoreTrash(row?.n ?? 0)).toBe('done');
  expect(await readBeaten(b.records)).toEqual([]);
  await b.sync();
  await a.sync();
  const seen = async (on: Phone) => (await readRoutes(on.records)).lines.map(({ route: { name }, version }) => [name, version && markOf(version)]);
  expect([await seen(b), await seen(a)]).toEqual([[['乙', 3]], [['乙', 3]]]);
  // そのあとで、本人が消したら、言わない。
  await b.records.remove('route', route.id);
  expect(await readBeaten(b.records)).toEqual([]);
});

it('消されていた知らせ：閉じると、言わない。ごみ箱には、残る。ほかのデータの知らせ・前の形の行も、言わない', async () => {
  const on = phone();
  const a = await make(on, 'あ', 1);
  await on.records.remove('route', a.route.id);
  const gone = (kind: string) => on.db.notices.add({ kind, id: a.route.id, what: 'gone', at: START } as never);
  await gone('route');
  expect(await readBeaten(on.records)).toEqual([]); // 自分で消した
  await on.db.trash.toCollection().modify({ why: 'gone' });
  expect((await readBeaten(on.records)).map(({ name, n }) => [name, n.length])).toEqual([['あ', 1]]);
  for (const { n } of await on.records.notices()) await on.records.discard('notices', n);
  await gone('routeDraft');
  expect([await readBeaten(on.records), (await on.records.trash()).length]).toEqual([[], 1]);
  await gone('route');
  await on.db.trash.toCollection().modify((row) => void ((row as { value: object }).value = { id: a.route.id }));
  expect(await readBeaten(on.records)).toEqual([]);
});

it('消されていた知らせ：片付けるのは、そのルートの、その知らせだけ。ほかの端末が戻して、いまあるルートのことは、言わない', async () => {
  const on = phone();
  const [a, b] = [await make(on, 'あ', 1), await make(on, 'い', 2)];
  const told = new Map<string, number>();
  for (const { route } of [a, b]) {
    await on.records.remove('route', route.id);
    await on.db.notices.add({ kind: 'route', id: route.id, what: 'conflict', at: START } as never);
    told.set(route.name, Number(await on.db.notices.add({ kind: 'route', id: route.id, what: 'gone', at: START } as never)));
  }
  await on.db.trash.toCollection().modify({ why: 'gone' });
  const seen = async () => Object.fromEntries((await readBeaten(on.records)).map(({ name, n }) => [name, n]));
  expect(await seen()).toEqual({ あ: [told.get('あ')], い: [told.get('い')] });
  // 同じルートの知らせが2つあっても、行は1つ。片付けるのは、2つとも。
  const twice = Number(await on.db.notices.add({ kind: 'route', id: b.route.id, what: 'gone', at: START } as never));
  expect((await readBeaten(on.records)).filter(({ name }) => name === 'い').map(({ n }) => n.toSorted((x, y) => x - y))).toEqual([[told.get('い'), twice]]);
  await on.db.notices.delete(twice);
  await on.records.put('route', a.route);
  expect(await seen()).toEqual({ い: [told.get('い')] });
});
