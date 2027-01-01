import type { EpochMs, Route, RouteDraft, RouteDraftId, RouteVersion, Run, RunId } from '@eliterundb/domain';
import { newId, ownId, runDateOf } from '@eliterundb/domain';
import { Dexie } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, expect, it, vi } from 'vitest';
import { watchLive } from '../app/watch.ts';
import { mark, markOf, type Phone, twoPhones, World } from './fakes.ts';
import { readByNumber, readLost, readMissing, readNewDrafts, readRan, readRoute, readRoutes, readState } from './route-drafts.ts';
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
  expect([unsent, missed?.what, missed?.n.length]).toEqual([false, 'version', 1]);
  for (const n of missed?.n ?? []) await b.records.discard('notices', n);
  expect(await state(b)).toEqual(none);
  await renameRoute(a.records, route.id, '甲');
  await renameRoute(b.records, route.id, '乙');
  await a.sync();
  await b.sync();
  expect((await state(b)).missed?.what).toBe('name');
  // 同じ値になったら、言うことは無い。
  await renameRoute(b.records, route.id, '乙');
  expect((await state(b)).missed).toBeNull();
});
