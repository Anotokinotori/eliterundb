// 祈願履歴の形と、取り込み・合わせ・回数の計算（DK-0043）。
import { describe, expect, it } from 'vitest';
import type { ZodType } from 'zod';
import { GAME_SERVERS, gameServerSchema, gameUidSchema } from './game.ts';
import { jst } from './testing.ts';
import {
  WISH_LIMITS,
  WISH_POOLS,
  WISH_TYPE_POOLS,
  addWishes,
  compareWishIds,
  fetchedWishSchema,
  mergeWishPools,
  seesWishStart,
  wishCountsAt,
  wishEntrySchema,
  wishHoles,
  wishIdSchema,
  wishPoolForAi,
  wishPoolSchema,
  wishTimeSchema,
  wishTypeSchema,
  wishesSince,
  type FetchedWish,
  type WishImport,
  type WishPool,
  type WishPoolForAi,
} from './wish.ts';

/** 断られた所（項目の道筋）。通ったら null。 */
function failedAt(schema: ZodType, value: unknown): string[] | null {
  const result = schema.safeParse(value);
  return result.success ? null : result.error.issues.map((issue) => issue.path.join('.'));
}
const passes = (schema: ZodType, value: unknown) => expect(failedAt(schema, value), JSON.stringify(value)).toBeNull();
const fails = (schema: ZodType, value: unknown) => expect(failedAt(schema, value), JSON.stringify(value)).not.toBeNull();

const AT = jst('2026-12-15T12:00:00');
const LATER = jst('2026-12-16T12:00:00');
const TIME = '2026-12-01T19:03:11';
const UID = gameUidSchema.parse('800000001');
const OTHER_UID = gameUidSchema.parse('800000002');

const timeAt = (index: number) =>
  `2026-12-01T${String(Math.floor(index / 3600) % 24).padStart(2, '0')}:${String(Math.floor(index / 60) % 60).padStart(2, '0')}:${String(index % 60).padStart(2, '0')}`;

/** 読んだ祈願の1回。`mark` の `3` は ★3、`4`・`5` は ★4・★5。 */
function fetchedWish(mark: string, id: number, index: number): FetchedWish {
  // 301 と 400 を、混ぜる。
  const type = id % 2 === 0 ? 301 : 400;
  if (mark === '3') return fetchedWishSchema.parse({ rarity: 3, id: String(id), time: timeAt(index), type });
  return fetchedWishSchema.parse({
    rarity: Number(mark),
    id: String(id),
    time: timeAt(index),
    type,
    item: mark === '5' ? { kind: 'character', character: `char-${id}` } : { kind: 'weapon', weapon: `weapon-${id}` },
  });
}

/** 祈願の列を、短い書き方から作る。番号は、`from` から1つずつ増える。 */
const wishes = (marks: string, from = 1001): FetchedWish[] => marks.split('').map((mark, index) => fetchedWish(mark, from + index, index));

const incoming = (fetched: readonly FetchedWish[], more: Partial<WishImport> = {}): WishImport => ({
  pool: 'character',
  uid: UID,
  server: 'asia',
  fetched,
  reachedStart: false,
  importedAt: AT,
  ...more,
});

/** 値の中の、全部の入れ物（オブジェクトと並び）。 */
function containers(value: unknown, found = new Set<object>()): Set<object> {
  if (typeof value !== 'object' || value === null || found.has(value)) return found;
  found.add(value);
  for (const inner of Object.values(value)) containers(inner, found);
  return found;
}
/** 返した値が、渡した値の入れ物を、どの深さでも、そのまま持っていないこと。 */
function expectFresh(result: unknown, ...sources: unknown[]): void {
  const given = new Set<object>();
  for (const source of sources) containers(source, given);
  const made = containers(result);
  expect(made.size).toBeGreaterThan(0);
  expect([...made].filter((entry) => given.has(entry)).map((entry) => JSON.stringify(entry))).toEqual([]);
}

/** 取り込んで、通った状態を返す。 */
function added(prior: WishPool | null, fetched: readonly FetchedWish[], more: Partial<WishImport> = {}): WishPool {
  const result = addWishes(prior, incoming(fetched, more));
  if (!result.has) throw new Error(`取り込めなかった：${result.why}`);
  return wishPoolSchema.parse(result.value);
}

function merged(a: WishPool, b: WishPool): WishPool {
  const result = mergeWishPools(a, b);
  if (!result.has) throw new Error(result.why);
  return wishPoolSchema.parse(result.value);
}

/** 回数と印だけの、短い形（`4:2!` は、★4 で、あいだが2回、全部見た。`?` は、全部は見ていない）。 */
function brief(pool: WishPool): string {
  const entries = pool.entries.map((entry) => `${entry.rarity}:${entry.gap}${entry.gapComplete ? '!' : '?'}`);
  const end = pool.end === null ? 'none' : `end@${pool.end.lastId}:${pool.end.since}${pool.end.complete ? '!' : '?'}`;
  return [...entries, end].join(' ');
}

describe('ゲームのアカウント', () => {
  it('番号は、数字だけで、先頭に 0 を付けない。サーバーは、5つ', () => {
    // 6桁から、12桁まで。
    for (const uid of ['800000001', '1800000001', '100000', '1'.repeat(12)]) passes(gameUidSchema, uid);
    for (const uid of ['', '0', '080000001', '8000', '10000', '1'.repeat(13), '80000000a', 800000001, null]) fails(gameUidSchema, uid);
    expect(GAME_SERVERS).toEqual(['america', 'europe', 'asia', 'tw-hk-mo', 'china']);
    fails(gameServerSchema, 'os_asia');
  });
});

describe('祈願の番号・時刻・種類', () => {
  it('番号は、数字だけで、先頭に 0 を付けない。20桁まで', () => {
    for (const id of ['1', '1700000000000000001', '9'.repeat(20)]) passes(wishIdSchema, id);
    for (const id of ['', '0', '012', '1'.repeat(21), '12a', ' 12', '1.5', 12, null]) fails(wishIdSchema, id);
  });

  it('番号は、数として比べる', () => {
    expect(compareWishIds('9', '10')).toBeLessThan(0);
    expect(compareWishIds('10', '9')).toBeGreaterThan(0);
    expect(compareWishIds('123', '124')).toBeLessThan(0);
    expect(compareWishIds('124', '123')).toBeGreaterThan(0);
    expect(compareWishIds('123', '123')).toBe(0);
    expect(compareWishIds('1700000000000000002', '1700000000000000001')).toBeGreaterThan(0);
  });

  it('時刻は、暦にある日時だけ。時差を付けない', () => {
    for (const time of [TIME, '2024-02-29T00:00:00', '2026-12-31T23:59:59']) passes(wishTimeSchema, time);
    for (const time of ['2026-12-01 19:03:11', '2026-12-01T19:03', '2026-12-01T19:03:11Z', '2026-12-01T19:03:11+08:00', '2026-02-30T00:00:00', '2025-02-29T00:00:00', '2026-12-01T24:00:00', '2026-12-01T19:60:00', '', null, 0]) {
      fails(wishTimeSchema, time);
    }
  });

  it('種類の番号は6つ。301 と 400 は、同じ単位', () => {
    expect(WISH_TYPE_POOLS).toEqual({ 100: 'novice', 200: 'standard', 301: 'character', 302: 'weapon', 400: 'character', 500: 'chronicled' });
    expect(new Set(Object.values(WISH_TYPE_POOLS))).toEqual(new Set(WISH_POOLS));
    for (const type of [100, 200, 301, 302, 400, 500]) passes(wishTypeSchema, type);
    for (const type of [0, 300, 401, '301', null]) fails(wishTypeSchema, type);
  });
});

describe('★4・★5 の1回と、種類1つ分の形', () => {
  it('持てる幅：あいだの回数は 1000 まで、★4・★5 は 8000 個まで', () => {
    expect(WISH_LIMITS).toEqual({ gap: 1000, entries: 8000 });
  });

  const entry = { id: '1005', time: TIME, type: 301, rarity: 5, item: { kind: 'character', character: 'char-a' }, gap: 4, gapComplete: false };
  const pool = { pool: 'character', uid: '800000001', server: 'asia', entries: [entry], end: { lastId: '1007', since: 2, complete: true }, coveredFrom: TIME, importedAt: AT };

  it('★4 か ★5。出たものは、キャラか武器。あいだの回数は、0 から上限ちょうどまで', () => {
    passes(wishEntrySchema, entry);
    passes(wishEntrySchema, { ...entry, rarity: 4, item: { kind: 'weapon', weapon: 'weapon-a' }, gap: 0, gapComplete: true });
    passes(wishEntrySchema, { ...entry, gap: WISH_LIMITS.gap });
    expect(failedAt(wishEntrySchema, { ...entry, gap: WISH_LIMITS.gap + 1 })).toEqual(['gap']);
    expect(failedAt(wishEntrySchema, { ...entry, gap: -1 })).toEqual(['gap']);
    expect(failedAt(wishEntrySchema, { ...entry, rarity: 3 })).toEqual(['rarity']);
    expect(failedAt(wishEntrySchema, { ...entry, type: 300 })).toEqual(['type']);
    fails(wishEntrySchema, { ...entry, item: { kind: 'character', weapon: 'weapon-a' } });
    fails(wishEntrySchema, { ...entry, item: { kind: 'weapon', weapon: 'weapon-a', character: 'char-a' } });
    fails(wishEntrySchema, { ...entry, item: null });
    expect(failedAt(wishEntrySchema, { ...entry, gapComplete: null })).toEqual(['gapComplete']);
    for (const key of Object.keys(entry)) {
      const { [key as 'id']: _dropped, ...rest } = entry;
      fails(wishEntrySchema, rest);
    }
  });

  it('種類は5つ。どのアカウントの履歴かを持つ。1回も見ていなければ、末尾も、いちばん古い時刻も null', () => {
    expect(WISH_POOLS).toEqual(['novice', 'standard', 'character', 'weapon', 'chronicled']);
    passes(wishPoolSchema, pool);
    for (const key of WISH_POOLS) passes(wishPoolSchema, { ...pool, pool: key, entries: [], end: null, coveredFrom: null });
    expect(failedAt(wishPoolSchema, { ...pool, pool: 'event' })).toEqual(['pool']);
    expect(failedAt(wishPoolSchema, { ...pool, uid: null })).toEqual(['uid']);
    expect(failedAt(wishPoolSchema, { ...pool, server: 'moon' })).toEqual(['server']);
    for (const key of Object.keys(pool)) {
      const { [key as 'pool']: _dropped, ...rest } = pool;
      fails(wishPoolSchema, rest);
    }
    expect(failedAt(wishPoolSchema, { ...pool, end: null })).toEqual(['end', 'coveredFrom']);
    expect(failedAt(wishPoolSchema, { ...pool, coveredFrom: null })).toEqual(['coveredFrom']);
    expect(failedAt(wishPoolSchema, { ...pool, entries: [], end: null })).toEqual(['coveredFrom']);
  });

  it('★4・★5 は、番号の古い順で、同じ番号を2つ持たない', () => {
    const second = { ...entry, id: '1006', gap: 0, gapComplete: true };
    passes(wishPoolSchema, { ...pool, entries: [entry, second] });
    expect(failedAt(wishPoolSchema, { ...pool, entries: [second, entry] })).toEqual(['entries']);
    expect(failedAt(wishPoolSchema, { ...pool, entries: [entry, { ...entry, gapComplete: true }] })).toEqual(['entries']);
    // 数として比べる（文字の順では、ない）。
    passes(wishPoolSchema, { ...pool, entries: [{ ...entry, id: '999' }, { ...entry, gapComplete: true }] });
    // いちばん古いものが「全部見た」なら、履歴の始まりから見ている。
    passes(wishPoolSchema, { ...pool, entries: [{ ...entry, gapComplete: true }] });
    // 形の合わない番号は、その項目だけを断る。
    expect(failedAt(wishPoolSchema, { ...pool, entries: [entry, { ...second, id: '012' }] })).toEqual(['entries.1.id']);
    expect(failedAt(wishPoolSchema, { ...pool, entries: [{ ...entry, id: '99999999999999999999x' }, second] })).toEqual(['entries.0.id']);
  });

  it('種類の番号は、その単位のものだけ', () => {
    passes(wishPoolSchema, { ...pool, entries: [{ ...entry, type: 400 }] });
    expect(failedAt(wishPoolSchema, { ...pool, entries: [{ ...entry, type: 302 }] })).toEqual(['entries']);
    passes(wishPoolSchema, { ...pool, pool: 'weapon', entries: [{ ...entry, type: 302 }] });
    expect(failedAt(wishPoolSchema, { ...pool, pool: 'weapon' })).toEqual(['entries']);
    // 知らない番号・知らない単位は、その項目だけを断る。
    expect(failedAt(wishPoolSchema, { ...pool, entries: [{ ...entry, type: 300 }] })).toEqual(['entries.0.type']);
    expect(failedAt(wishPoolSchema, { ...pool, pool: 'event' })).toEqual(['pool']);
  });

  it('末尾は、最後の ★4・★5 より古くない。最後の ★4・★5 そのものなら、回数は 0 で「全部見た」。そうでなければ、回数は 1 以上', () => {
    passes(wishPoolSchema, { ...pool, end: { lastId: '1005', since: 0, complete: true } });
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1004', since: 1, complete: true } })).toEqual(['end']);
    // 数として比べる。
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '999', since: 1, complete: true } })).toEqual(['end']);
    passes(wishPoolSchema, { ...pool, end: { lastId: '10000', since: 1, complete: true } });
    // 末尾が、最後の ★4・★5 そのもの。
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1005', since: 1, complete: true } })).toEqual(['end']);
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1005', since: 0, complete: false } })).toEqual(['end']);
    // 末尾が、★3。
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1007', since: 0, complete: true } })).toEqual(['end']);
    passes(wishPoolSchema, { ...pool, end: { lastId: '1007', since: 1, complete: false } });
    // ★4・★5 を1つも見ていない：「全部見た」なら、履歴の始まりから、★3 だけ。
    passes(wishPoolSchema, { ...pool, entries: [], end: { lastId: '1007', since: 7, complete: false } });
    passes(wishPoolSchema, { ...pool, entries: [], end: { lastId: '1007', since: 7, complete: true } });
    expect(failedAt(wishPoolSchema, { ...pool, entries: [], end: { lastId: '1007', since: 0, complete: false } })).toEqual(['end']);
  });

  it('末尾の項目の値がおかしいときは、その項目だけを断る', () => {
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1007', since: -1, complete: true } })).toEqual(['end.since']);
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1007', since: WISH_LIMITS.gap + 1, complete: true } })).toEqual(['end.since']);
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '1007', since: 1.5, complete: true } })).toEqual(['end.since']);
    expect(failedAt(wishPoolSchema, { ...pool, end: { lastId: '012', since: 2, complete: true } })).toEqual(['end.lastId']);
    expect(failedAt(wishPoolSchema, { ...pool, entries: [{ ...entry, id: '0' }] })).toEqual(['entries.0.id']);
    expect(failedAt(wishPoolSchema, { ...pool, entries: [{ ...entry, id: '99999999999999999999x' }] })).toEqual(['entries.0.id']);
    passes(wishPoolSchema, { ...pool, end: { lastId: '1007', since: WISH_LIMITS.gap, complete: true } });
  });

  it('★4・★5 は、上限の数まで', () => {
    const many = (count: number) => Array.from({ length: count }, (_, index) => ({ ...entry, id: String(2001 + index), gap: 0, gapComplete: index > 0 }));
    const end = (count: number) => ({ lastId: String(2000 + count), since: 0, complete: true });
    passes(wishPoolSchema, { ...pool, entries: many(WISH_LIMITS.entries), end: end(WISH_LIMITS.entries) });
    expect(failedAt(wishPoolSchema, { ...pool, entries: many(WISH_LIMITS.entries + 1), end: end(WISH_LIMITS.entries + 1) })).toEqual(['entries']);
  });

  it('形の合わない値で、確かめが投げない', () => {
    for (const value of [null, {}, { ...pool, entries: null }, { ...pool, entries: [null] }, { ...pool, end: {} }, { ...pool, entries: [{ ...entry, id: 5 }] }, { ...pool, entries: [{ ...entry, type: null }] }, { ...pool, pool: 7 }]) {
      expect(() => wishPoolSchema.safeParse(value), JSON.stringify(value)).not.toThrow();
      fails(wishPoolSchema, value);
    }
  });
});

describe('取り込み', () => {
  it('初めての取り込み：最初の ★4・★5 の回数は「少なくとも」。その先は、正確', () => {
    const pool = added(null, wishes('3343335333'));
    expect(brief(pool)).toBe('4:2? 5:3! end@1010:3!');
    expect(pool.coveredFrom).toBe('2026-12-01T00:00:00');
    expect(pool.importedAt).toBe(AT);
    expect(pool.entries.map((entry) => [entry.id, entry.type])).toEqual([
      ['1003', 400],
      ['1007', 400],
    ]);
    expect([pool.pool, pool.uid, pool.server]).toEqual(['character', '800000001', 'asia']);
  });

  it('★4・★5 を1つも読んでいなければ、末尾の回数は「少なくとも」', () => {
    expect(brief(added(null, wishes('333')))).toBe('end@1003:3?');
    expect(brief(added(null, []))).toBe('none');
  });

  it('履歴の始まりまで読めたと分かっていれば、最初の回数も、正確', () => {
    const all = wishes('3343335333');
    const whole = added(null, all, { reachedStart: true });
    expect(brief(whole)).toBe('4:2! 5:3! end@1010:3!');
    expect(seesWishStart(whole)).toBe(true);
    expect(seesWishStart(added(null, all))).toBe(false);
    // ★3 だけでも。
    const plain = added(null, wishes('333'), { reachedStart: true });
    expect(brief(plain)).toBe('end@1003:3!');
    expect(seesWishStart(plain)).toBe(true);
    expect(seesWishStart(added(null, wishes('333')))).toBe(false);
    expect(seesWishStart(added(null, [], { reachedStart: true }))).toBe(false);
    // 続きを足しても、始まりからの回数は、正確なまま。
    const more = wishes('333' + '3343');
    expect(brief(added(added(null, more.slice(0, 3), { reachedStart: true }), more.slice(2)))).toBe('4:5! end@1007:1!');
    // 始まりを見ていない履歴に、始まりからの読み直しを足すと、始まりからになる。
    expect(brief(added(added(null, all.slice(4)), all, { reachedStart: true }))).toBe(brief(whole));
    expect(brief(merged(added(null, all.slice(4)), whole))).toBe(brief(whole));
  });

  it('「これより前に祈願は無い」と言うのに、持っている履歴が、それより古い祈願を見ていれば、取り込まない', () => {
    const all = wishes('3343335333');
    const refused = { has: false, why: 'mismatch' };
    // 古い ★4・★5 を、持っている。
    expect(addWishes(added(null, all.slice(0, 5)), incoming(all.slice(3), { reachedStart: true }))).toEqual(refused);
    expect(addWishes(added(null, all.slice(0, 5)), incoming(all.slice(7), { reachedStart: true }))).toEqual(refused);
    // 古い ★3 だけを、見ている（読んだ範囲より、前）。
    expect(addWishes(added(null, all.slice(0, 2)), incoming(all.slice(2), { reachedStart: true }))).toEqual(refused);
    expect(addWishes(added(null, all.slice(0, 2)), incoming(all.slice(2))).has).toBe(true);
    // 同じ所から読んでいれば、食い違わない。
    expect(addWishes(added(null, all.slice(0, 2)), incoming(all, { reachedStart: true })).has).toBe(true);
  });

  it('続きの取り込み：重なっていれば、あいだの回数は、正確なまま', () => {
    const all = wishes('3343335333' + '33433');
    const first = added(null, all.slice(0, 10));
    // 2回めは、前の末尾の ★3（1010）から先を読んだ（前の ★4・★5 は、読んだ範囲に無い）。
    const second = added(first, all.slice(9), { importedAt: LATER });
    expect(brief(second)).toBe('4:2? 5:3! 4:5! end@1015:2!');
    expect(second.importedAt).toBe(LATER);
    // 広く重ねて読んでも、同じ。
    expect(brief(added(first, all.slice(2), { importedAt: LATER }))).toBe(brief(second));
    expect(brief(added(first, all, { importedAt: LATER }))).toBe(brief(second));
    // 古い時刻の取り込みが、あとから足されても、最後に取り込んだ時刻は、戻らない。
    expect(added(second, all.slice(9)).importedAt).toBe(LATER);
  });

  it('続きに ★4・★5 が無ければ、末尾の回数だけが増える', () => {
    const all = wishes('3353' + '333');
    const first = added(null, all.slice(0, 4));
    expect(brief(added(first, all.slice(3)))).toBe('5:2? end@1007:4!');
    // 新しい祈願が無ければ、変わらない。
    expect(brief(added(first, all.slice(2, 4)))).toBe(brief(first));
    expect(brief(added(first, []))).toBe(brief(first));
  });

  it('★4・★5 を1つも見ていない履歴に、続きを足す：回数は、数え続けるが、「少なくとも」のまま', () => {
    const all = wishes('333' + '3343');
    const first = added(null, all.slice(0, 3));
    expect(brief(added(first, all.slice(2)))).toBe('4:5? end@1007:1!');
    expect(brief(added(first, all.slice(2, 5)))).toBe('end@1005:5?');
  });

  it('届いていない取り込み：あいだに見ていない所があるので、その先の最初の回数は「少なくとも」', () => {
    const all = wishes('3353' + '3333' + '33433');
    const first = added(null, all.slice(0, 4));
    const second = added(first, all.slice(8));
    expect(brief(second)).toBe('5:2? 4:2? end@1013:2!');
    expect(wishHoles(second)).toBe(1);
    // あとで、あいだを含めて読み直せたら、正確になる。
    const healed = added(second, all.slice(2));
    expect(brief(healed)).toBe('5:2? 4:7! end@1013:2!');
    expect(wishHoles(healed)).toBe(0);
  });

  it('持っている ★4・★5 は、消さない。古い所を、あとから足しても、新しい所は変わらない', () => {
    const all = wishes('3353' + '33433' + '335');
    const newest = added(null, all.slice(4));
    expect(brief(newest)).toBe('4:2? 5:4! end@1012:0!');
    const withOld = added(newest, all.slice(0, 6));
    // 2つの窓は重なっているが、重なりに ★4・★5 が無いので、つなぎ目の回数は「少なくとも」のまま。
    expect(brief(withOld)).toBe('5:2? 4:2? 5:4! end@1012:0!');
    expect(withOld.coveredFrom).toBe('2026-12-01T00:00:00');
    expect(brief(added(withOld, all.slice(0, 4)))).toBe(brief(withOld));
    // 重なりに ★4・★5 があれば、つなぎ目も、正確になる。
    expect(brief(added(newest, all.slice(0, 7)))).toBe('5:2? 4:3! 5:4! end@1012:0!');
  });

  it('同じ取り込みを、もう一度しても、変わらない', () => {
    const all = wishes('33433353343');
    const once = added(null, all);
    expect(added(once, all)).toEqual(once);
  });

  it('同じ番号が2つあれば、取り込まない。別の種類の祈願が混じっていれば（★3 でも）、取り込まない', () => {
    const all = wishes('334');
    expect(addWishes(null, incoming([...all, all[0] as FetchedWish]))).toEqual({ has: false, why: 'duplicate-id' });
    const weapon = fetchedWishSchema.parse({ rarity: 4, id: '2000', time: TIME, type: 302, item: { kind: 'weapon', weapon: 'weapon-x' } });
    expect(addWishes(null, incoming([...all, weapon]))).toEqual({ has: false, why: 'different-pool' });
    expect(addWishes(null, incoming([weapon], { pool: 'weapon' })).has).toBe(true);
    const plain = fetchedWishSchema.parse({ rarity: 3, id: '2001', time: TIME, type: 200 });
    expect(addWishes(null, incoming([...all, plain]))).toEqual({ has: false, why: 'different-pool' });
    expect(addWishes(null, incoming([plain], { pool: 'standard' })).has).toBe(true);
  });

  it('読んだ祈願の形：★3 は、出たものを持たない。★4・★5 は、持つ', () => {
    passes(fetchedWishSchema, { rarity: 3, id: '2001', time: TIME, type: 301 });
    fails(fetchedWishSchema, { rarity: 3, id: '2001', time: TIME, type: 301, item: { kind: 'weapon', weapon: 'weapon-x' } });
    fails(fetchedWishSchema, { rarity: 3, id: '2001', time: TIME });
    passes(fetchedWishSchema, { rarity: 5, id: '2001', time: TIME, type: 400, item: { kind: 'character', character: 'char-x' } });
    fails(fetchedWishSchema, { rarity: 5, id: '2001', time: TIME, type: 400 });
    fails(fetchedWishSchema, { rarity: 2, id: '2001', time: TIME, type: 400 });
  });

  it('読んだ範囲にあるはずの ★4・★5 が無いか、中身が違えば、取り込まない', () => {
    const mine = added(null, wishes('33433'));
    // 番号は重なるが、中身が違う（別の履歴）。
    expect(addWishes(mine, incoming(wishes('33333')))).toEqual({ has: false, why: 'mismatch' });
    expect(addWishes(mine, incoming(wishes('33533')))).toEqual({ has: false, why: 'mismatch' });
    const renamed = wishes('33433').map((wish) => (wish.rarity === 3 ? wish : { ...wish, item: { kind: 'weapon' as const, weapon: 'weapon-other' as never } }));
    expect(addWishes(mine, incoming(renamed))).toEqual({ has: false, why: 'mismatch' });
    // 持っている履歴が「全部見た」と言うあいだに、読んだ ★4・★5 がある。
    const wide = added(null, wishes('3343335333'));
    expect(addWishes(wide, incoming(wishes('4', 1005)))).toEqual({ has: false, why: 'mismatch' });
    expect(addWishes(wide, incoming(wishes('4', 1009)))).toEqual({ has: false, why: 'mismatch' });
    // 番号が重ならなければ、中身からは見分けられない（足される）。
    expect(addWishes(mine, incoming(wishes('33333', 2001))).has).toBe(true);
  });

  it('読んだ範囲にある、持っている ★4・★5 が、読んだ中で ★3 になっているか、無ければ、回数が合っていても、取り込まない', () => {
    // 持っている履歴：★4（1003）のあとに、★3 を2回（1005 まで）。
    const mine = added(null, wishes('33433'));
    const next = wishes('34', 1006);
    // 1003 が ★3 になっている（読み始めが、ちょうど 1003）。次の ★4（1007）までの ★3 の数は、続きとして数えた回数と合う。
    const demoted = [fetchedWish('3', 1003, 0), fetchedWish('3', 1005, 1), ...next];
    expect(addWishes(mine, incoming(demoted))).toEqual({ has: false, why: 'mismatch' });
    // 1003 が、読んだ中に無い。
    const absent = [fetchedWish('3', 1002, 0), fetchedWish('3', 1005, 1), ...next];
    expect(addWishes(mine, incoming(absent))).toEqual({ has: false, why: 'mismatch' });
    // 1003 が、★4 のまま読めていれば、取り込む。
    expect(addWishes(mine, incoming([fetchedWish('4', 1003, 2), fetchedWish('3', 1004, 3), fetchedWish('3', 1005, 4), ...next])).has).toBe(true);
  });

  it('持っている履歴の、いちばん新しい祈願が、読んだ範囲にあるのに、読んだ中に無ければ、取り込まない', () => {
    const all = wishes('3343333');
    const mine = added(null, all.slice(0, 5));
    expect(mine.end?.lastId).toBe('1005');
    const without = all.filter((wish) => wish.id !== '1005');
    expect(addWishes(mine, incoming(without))).toEqual({ has: false, why: 'mismatch' });
    expect(addWishes(mine, incoming(all)).has).toBe(true);
    // 読んだ範囲の外なら、見ない。
    expect(addWishes(mine, incoming(all.slice(5))).has).toBe(true);
    expect(addWishes(mine, incoming(all.slice(0, 4))).has).toBe(true);
    // ★3 として見た祈願が、★4・★5 になっている。
    const promoted = [...all.slice(0, 4), fetchedWish('4', 1005, 4), ...all.slice(5)];
    expect(addWishes(mine, incoming(promoted))).toEqual({ has: false, why: 'mismatch' });
    // 回数が「少なくとも」どうしで、食い違いが回数に出ないときも、取り込まない。
    const loose = added(null, wishes('33', 1004));
    expect(brief(loose)).toBe('end@1005:2?');
    const skipped = [fetchedWish('3', 1004, 0), fetchedWish('3', 1006, 1), fetchedWish('4', 1007, 2)];
    expect(addWishes(loose, incoming(skipped))).toEqual({ has: false, why: 'mismatch' });
    expect(brief(added(loose, [fetchedWish('3', 1005, 0), fetchedWish('3', 1006, 1), fetchedWish('4', 1007, 2)]))).toBe('4:3? end@1007:0!');
  });

  it('続きとして数えた回数が、読んだ回数と合わなければ、取り込まない', () => {
    // 持っている履歴：★4（1003）のあとに、★3 を2回見た（1005 まで）。
    const mine = added(null, wishes('33433'));
    expect(brief(mine)).toBe('4:2? end@1005:2!');
    // 読んだもの：1004 が無く、★4 のあとの ★3 は、1005 から。次の ★4（1007）までに、★3 は2回。持っている回数から数えると、3回。
    const fewer = [...wishes('334'), ...wishes('334', 1005)];
    expect(addWishes(mine, incoming(fewer))).toEqual({ has: false, why: 'mismatch' });
    // 次の ★4・★5 が無いときは、末尾の回数で。
    const fewerPlain = [...wishes('334'), ...wishes('33', 1005)];
    expect(addWishes(mine, incoming(fewerPlain))).toEqual({ has: false, why: 'mismatch' });
    // 読んだ回数の方が、多い（持っている履歴が見ていない ★3 が、あいだにある）。番号を、飛び飛びにする。
    const spaced = (marks: string, ids: number[]) => marks.split('').map((mark, index) => fetchedWish(mark, ids[index] as number, index));
    const sparse = added(null, spaced('33433', [1000, 1010, 1020, 1030, 1050]));
    expect(brief(sparse)).toBe('4:2? end@1050:2!');
    expect(addWishes(sparse, incoming(spaced('3343333' + '4', [1000, 1010, 1020, 1030, 1040, 1050, 1060, 1070])))).toEqual({ has: false, why: 'mismatch' });
    expect(addWishes(sparse, incoming(spaced('3343333', [1000, 1010, 1020, 1030, 1040, 1050, 1060])))).toEqual({ has: false, why: 'mismatch' });
    // 読んだ窓に、手前の ★4・★5 が無く、「少なくとも」の回数が、持っている正確な回数から数えた値を越える。
    expect(addWishes(sparse, incoming(spaced('3333' + '4', [1035, 1040, 1050, 1060, 1070])))).toEqual({ has: false, why: 'mismatch' });
    expect(brief(added(sparse, spaced('333' + '4', [1030, 1050, 1060, 1070])))).toBe('4:2? 4:3! end@1070:0!');
    // 「少なくとも」の回数が、読んだ正確な回数を越える。
    const loose = { ...mine, entries: [], end: { ...(mine.end as NonNullable<WishPool['end']>), since: 4, complete: false } };
    passes(wishPoolSchema, loose);
    expect(addWishes(loose, incoming(wishes('3343334')))).toEqual({ has: false, why: 'mismatch' });
    expect(addWishes(loose, incoming(wishes('3343333')))).toEqual({ has: false, why: 'mismatch' });
    expect(addWishes({ ...loose, end: { ...loose.end, since: 2 } }, incoming(wishes('3343334'))).has).toBe(true);
  });

  it('持てる幅を越える結果は、返さない', () => {
    expect(addWishes(null, incoming(wishes('4'.repeat(WISH_LIMITS.entries + 1))))).toEqual({ has: false, why: 'too-large' });
    expect(addWishes(null, incoming(wishes('4'.repeat(WISH_LIMITS.entries)))).has).toBe(true);
    const long = wishes('3'.repeat(WISH_LIMITS.gap + 1) + '4');
    expect(addWishes(null, incoming(long))).toEqual({ has: false, why: 'too-large' });
    expect(addWishes(null, incoming(long.slice(0, -1)))).toEqual({ has: false, why: 'too-large' });
    expect(addWishes(null, incoming(long.slice(1))).has).toBe(true);
    // 続きとして数えた回数が、幅を越える。
    const first = added(null, long.slice(1, 600));
    expect(addWishes(first, incoming(long.slice(599))).has).toBe(true);
    expect(addWishes(first, incoming(long.slice(598, -1))).has).toBe(true);
    const start = added(null, long.slice(0, 600));
    expect(addWishes(start, incoming(long.slice(599)))).toEqual({ has: false, why: 'too-large' });
    expect(addWishes(start, incoming(long.slice(599, -1)))).toEqual({ has: false, why: 'too-large' });
  });

  it('種類・アカウントの違う履歴には、足さない', () => {
    const mine = added(null, wishes('334'));
    expect(addWishes({ ...mine, pool: 'standard' }, incoming(wishes('3343')))).toEqual({ has: false, why: 'different-pool' });
    expect(addWishes(mine, incoming(wishes('3343'), { uid: OTHER_UID }))).toEqual({ has: false, why: 'different-account' });
    expect(addWishes(mine, incoming(wishes('3343'), { server: 'europe' }))).toEqual({ has: false, why: 'different-account' });
    expect(addWishes(mine, incoming(wishes('33333', 2001), { uid: OTHER_UID }))).toEqual({ has: false, why: 'different-account' });
    // 中身が食い違っていても、理由は、種類・アカウントの違い。
    expect(addWishes(mine, incoming(wishes('33333'), { uid: OTHER_UID }))).toEqual({ has: false, why: 'different-account' });
    expect(addWishes(mine, incoming(wishes('33333'), { server: 'china' }))).toEqual({ has: false, why: 'different-account' });
    expect(addWishes({ ...mine, pool: 'standard' }, incoming(wishes('33333')))).toEqual({ has: false, why: 'different-pool' });
  });

  it('渡した値を、書き換えない。返した値は、渡した値の入れ物を、どの深さでも、そのまま持たない', () => {
    const all = wishes('3343335333');
    const first = added(null, all.slice(0, 6));
    const before = JSON.stringify([first, all]);
    for (const result of [addWishes(first, incoming(all.slice(3))), addWishes(null, incoming(all)), addWishes(first, incoming([]))]) {
      if (!result.has) throw new Error(result.why);
      expectFresh(result.value, first, all);
    }
    expect(JSON.stringify([first, all])).toBe(before);
  });
});

describe('回数', () => {
  it('最後の ★5（★4）からあとに引いた回数', () => {
    const pool = added(null, wishes('3353343345333'));
    expect(brief(pool)).toBe('5:2? 4:2! 4:2! 5:0! end@1013:3!');
    expect(wishesSince(pool, 5)).toEqual({ count: 3, exact: true });
    // 最後の ★4 のあとは、★5 が1回と、★3 が3回。
    expect(wishesSince(pool, 4)).toEqual({ count: 4, exact: true });
  });

  it('そのレア度を1回も見ていなければ、確かでない', () => {
    const pool = added(null, wishes('3343343'));
    expect(wishesSince(pool, 5)).toEqual({ count: 7, exact: false });
    expect(wishesSince(pool, 4)).toEqual({ count: 1, exact: true });
    expect(wishesSince(added(null, []), 5)).toEqual({ count: 0, exact: false });
    expect(wishesSince(added(null, wishes('33')), 4)).toEqual({ count: 2, exact: false });
  });

  it('見ていない所に行き当たったら、そこまでに続けて見えた回数で、確かでない（その先へは、数えない）', () => {
    // ★5、★4、（見ていない所）、★4、★3。見ていない所に、★5 があったかもしれない。
    const all = wishes('335' + '334' + '3333' + '343');
    const holed = added(added(null, all.slice(0, 6)), all.slice(10));
    expect(brief(holed)).toBe('5:2? 4:2! 4:1? end@1013:1!');
    expect(wishesSince(holed, 5)).toEqual({ count: 3, exact: false });
    expect(wishesSince(holed, 4)).toEqual({ count: 1, exact: true });
    // 末尾の手前が見えていなければ、末尾の回数だけ。
    const tail = added(added(null, all.slice(0, 6)), wishes('33', 3001));
    expect(brief(tail)).toBe('5:2? 4:2! end@3002:2?');
    expect(wishesSince(tail, 4)).toEqual({ count: 2, exact: false });
    expect(wishesSince(tail, 5)).toEqual({ count: 2, exact: false });
    expect(wishHoles(tail)).toBe(1);
  });

  it('それぞれの ★5（★4）が、何回めに出たか', () => {
    const pool = added(null, wishes('3353343345333'));
    expect(wishCountsAt(pool, 5)).toEqual([
      { id: '1003', count: 3, exact: false },
      { id: '1010', count: 7, exact: true },
    ]);
    expect(wishCountsAt(pool, 4)).toEqual([
      { id: '1006', count: 6, exact: false },
      { id: '1009', count: 3, exact: true },
    ]);
    expect(wishCountsAt(added(null, wishes('333')), 5)).toEqual([]);
  });

  it('何回めかも、見ていない所をまたいでは、数えない', () => {
    // ★5、★4、（見ていない所）、★4、★3、★5。
    const all = wishes('335' + '334' + '3333' + '3435');
    const holed = added(added(null, all.slice(0, 6)), all.slice(10));
    expect(brief(holed)).toBe('5:2? 4:2! 4:1? 5:1! end@1014:0!');
    expect(wishCountsAt(holed, 5)).toEqual([
      { id: '1003', count: 3, exact: false },
      // 見ていない所のあとに見えたのは、★3・★4・★3・★5 の4回。
      { id: '1014', count: 4, exact: false },
    ]);
    expect(wishCountsAt(holed, 4)).toEqual([
      // 1つめの ★4 より前に、★4 を見ていない。
      { id: '1006', count: 6, exact: false },
      { id: '1012', count: 2, exact: false },
    ]);
  });

  it('履歴の始まりから見ていれば、そのレア度が1回も出ていなくても、始まりからの回数で、正確', () => {
    const pool = added(null, wishes('3343343'), { reachedStart: true });
    expect(wishesSince(pool, 5)).toEqual({ count: 7, exact: true });
    expect(wishesSince(pool, 4)).toEqual({ count: 1, exact: true });
    expect(wishCountsAt(pool, 4)).toEqual([
      { id: '1003', count: 3, exact: true },
      { id: '1006', count: 3, exact: true },
    ]);
    expect(wishCountsAt(added(null, wishes('3353343'), { reachedStart: true }), 4)).toEqual([{ id: '1006', count: 6, exact: true }]);
    expect(wishesSince(added(null, wishes('333'), { reachedStart: true }), 5)).toEqual({ count: 3, exact: true });
    // 途中に見ていない所があれば、始まりを見ていても、確かでない。
    const all = wishes('334' + '3333' + '343');
    const holed = added(added(null, all.slice(0, 3), { reachedStart: true }), all.slice(7));
    expect(brief(holed)).toBe('4:2! 4:1? end@1010:1!');
    expect(wishesSince(holed, 5)).toEqual({ count: 3, exact: false });
    expect(wishCountsAt(holed, 4)).toEqual([
      { id: '1003', count: 3, exact: true },
      { id: '1009', count: 2, exact: false },
    ]);
  });

  it('見ていない所の数。いちばん古い所より前は、数えない', () => {
    expect(wishHoles(added(null, []))).toBe(0);
    expect(wishHoles(added(null, wishes('333')))).toBe(0);
    expect(wishHoles(added(null, wishes('3343')))).toBe(0);
  });
});

describe('AIに見せる形', () => {
  it('ゲームのアカウントの番号を、落とす。ほかは、そのまま', () => {
    const pool = added(null, wishes('3343335333'));
    const shared = wishPoolForAi(pool);
    expect(Object.keys(shared).sort()).toEqual(['coveredFrom', 'end', 'entries', 'importedAt', 'pool', 'server']);
    expect(JSON.stringify(shared)).not.toContain(UID);
    const { uid: _uid, ...rest } = pool;
    expect(shared).toEqual(rest);
    expectFresh(shared, pool);
    expect(wishPoolForAi(added(null, [])).end).toBeNull();
  });

  it('番号を持つ形は、そのままでは、AIに見せる形として渡せない（型で止まる）', () => {
    const pool = added(null, wishes('334'));
    // @ts-expect-error -- 番号（uid）を持つ形は、AIに見せる形ではない
    const leaked: WishPoolForAi = pool;
    expect(leaked).toBe(pool);
    const shared: WishPoolForAi = wishPoolForAi(pool);
    expect('uid' in shared).toBe(false);
  });
});

describe('2つの状態を合わせる', () => {
  it('どちらの ★4・★5 も残る。あいだの回数は、全部見た方', () => {
    const all = wishes('3353' + '33433' + '335' + '33');
    const a = added(null, all.slice(0, 9));
    const b = added(null, all.slice(6), { importedAt: LATER });
    expect(brief(a)).toBe('5:2? 4:3! end@1009:2!');
    expect(brief(b)).toBe('4:0? 5:4! end@1014:2!');
    const both = merged(a, b);
    expect(brief(both)).toBe('5:2? 4:3! 5:4! end@1014:2!');
    expect(both.importedAt).toBe(LATER);
    expect(both.coveredFrom).toBe(a.coveredFrom);
  });

  it('重なっていない2つを合わせても、あいだの回数を「全部見た」にしない', () => {
    const all = wishes('3353' + '3333' + '33433');
    const a = added(null, all.slice(0, 4));
    const b = added(null, all.slice(8));
    expect(brief(merged(a, b))).toBe('5:2? 4:2? end@1013:2!');
  });

  it('末尾の番号が同じなら、全部見た方。どちらも同じなら、大きい方', () => {
    const all = wishes('3353' + '333');
    const whole = added(null, all);
    const tail = added(null, all.slice(5));
    expect(brief(tail)).toBe('end@1007:2?');
    expect(brief(merged(whole, tail))).toBe('5:2? end@1007:4!');
    expect(brief(merged(tail, added(null, all.slice(4))))).toBe('end@1007:3?');
  });

  it('合わせた ★4・★5 の数が、持てる数を越えれば、合わせない', () => {
    const half = (from: number) => added(null, wishes('4'.repeat(WISH_LIMITS.entries / 2 + 1), from));
    const a = half(1_000_001);
    const b = half(2_000_001);
    expect(mergeWishPools(a, b)).toEqual({ has: false, why: 'too-large' });
    expect(mergeWishPools(a, a).has).toBe(true);
    const fits = added(null, wishes('4'.repeat(WISH_LIMITS.entries / 2 - 1), 2_000_001));
    expect(merged(a, fits).entries.length).toBe(WISH_LIMITS.entries);
  });

  it('種類・アカウントが違えば、合わせない', () => {
    const a = added(null, wishes('334'));
    expect(mergeWishPools(a, { ...a, pool: 'standard' })).toEqual({ has: false, why: 'different-pool' });
    expect(mergeWishPools(a, { ...a, uid: OTHER_UID })).toEqual({ has: false, why: 'different-account' });
    expect(mergeWishPools(a, { ...a, server: 'china' })).toEqual({ has: false, why: 'different-account' });
  });

  it('食い違う2つは、合わせない', () => {
    const a = added(null, wishes('3343335333'));
    // 同じ番号の祈願の、中身が違う。
    for (const change of [{ rarity: 5 as const }, { time: wishTimeSchema.parse(TIME) }, { type: 301 as const }, { item: { kind: 'weapon' as const, weapon: 'weapon-other' as never } }]) {
      const b = { ...a, entries: a.entries.map((entry, index) => (index === 0 ? { ...entry, ...change } : entry)) };
      expect(mergeWishPools(a, b), JSON.stringify(change)).toEqual({ has: false, why: 'mismatch' });
      expect(mergeWishPools(b, a), JSON.stringify(change)).toEqual({ has: false, why: 'mismatch' });
    }
    // 片方が「全部見た」と言うあいだ（★4・★5 のあいだと、末尾まで）に、もう片方の ★4・★5 がある。
    for (const id of [1005, 1009, 1010]) {
      const b = added(null, wishes('4', id));
      expect(mergeWishPools(a, b), String(id)).toEqual({ has: false, why: 'mismatch' });
      expect(mergeWishPools(b, a), String(id)).toEqual({ has: false, why: 'mismatch' });
    }
    // いちばん古い ★4・★5 より前と、末尾よりあとは、見ていないので、食い違わない。
    expect(mergeWishPools(a, added(null, wishes('4', 1001))).has).toBe(true);
    expect(mergeWishPools(a, added(null, wishes('4', 1011))).has).toBe(true);
    // 履歴の始まりから見たと言うなら、いちばん古い ★4・★5 より前も、食い違う。
    const fromStart = added(null, wishes('3343335333'), { reachedStart: true });
    expect(mergeWishPools(fromStart, added(null, wishes('4', 1001)))).toEqual({ has: false, why: 'mismatch' });
    expect(mergeWishPools(added(null, wishes('4', 1001)), fromStart)).toEqual({ has: false, why: 'mismatch' });
  });

  it('片方が ★3 として見た、いちばん新しい祈願が、もう片方では ★4・★5 なら、合わせない（そこまでを全部見ていなくても）', () => {
    // 1007 までを見た。1007 は ★3。その手前は、見ていない。
    const plain = added(null, wishes('33', 1006));
    expect(brief(plain)).toBe('end@1007:2?');
    const kept = added(null, wishes('4', 1007));
    expect(mergeWishPools(plain, kept)).toEqual({ has: false, why: 'mismatch' });
    expect(mergeWishPools(kept, plain)).toEqual({ has: false, why: 'mismatch' });
    // 相手が、その先まで見ていても（末尾の番号が違っても）、同じ。
    const further = added(null, wishes('43', 1007));
    expect(mergeWishPools(plain, further)).toEqual({ has: false, why: 'mismatch' });
    expect(mergeWishPools(further, plain)).toEqual({ has: false, why: 'mismatch' });
    // 手前（1006）は、見たかどうかが分からないので、食い違わない。
    expect(mergeWishPools(plain, added(null, wishes('4', 1006))).has).toBe(true);
  });

  it('同じあいだの回数が合わなければ、合わせない', () => {
    const a = added(null, wishes('3343335333'));
    expect(brief(a)).toBe('4:2? 5:3! end@1010:3!');
    const withGap = (index: number, gap: number, gapComplete: boolean) => ({ ...a, entries: a.entries.map((entry, at) => (at === index ? { ...entry, gap, gapComplete } : entry)) });
    const refused = { has: false, why: 'mismatch' };
    // どちらも「全部見た」のに、違う。
    expect(mergeWishPools(a, withGap(1, 4, true))).toEqual(refused);
    expect(mergeWishPools(withGap(1, 2, true), a)).toEqual(refused);
    // 「少なくとも」の方が、「全部見た」方より大きい。
    expect(mergeWishPools(a, withGap(1, 4, false))).toEqual(refused);
    expect(mergeWishPools(withGap(1, 4, false), a)).toEqual(refused);
    // 「少なくとも」の方が、小さいか同じなら、食い違わない。「少なくとも」どうしも、食い違わない。
    expect(brief(merged(a, withGap(1, 3, false)))).toBe(brief(a));
    expect(brief(merged(a, withGap(1, 0, false)))).toBe(brief(a));
    expect(brief(merged(a, withGap(0, 7, false)))).toBe('4:7? 5:3! end@1010:3!');
    // 末尾の回数も、同じ。
    const withSince = (since: number, complete: boolean) => ({ ...a, end: { lastId: wishIdSchema.parse('1010'), since, complete } });
    expect(mergeWishPools(a, withSince(2, true))).toEqual(refused);
    expect(mergeWishPools(withSince(4, true), a)).toEqual(refused);
    expect(mergeWishPools(a, withSince(4, false))).toEqual(refused);
    expect(mergeWishPools(withSince(4, false), a)).toEqual(refused);
    expect(brief(merged(a, withSince(3, false)))).toBe(brief(a));
    expect(brief(merged(withSince(1, false), a))).toBe(brief(a));
    // 末尾の番号が違い、相手の末尾が、こちらの見た範囲のあとなら、回数は比べない。
    expect(mergeWishPools(a, { ...a, end: { lastId: wishIdSchema.parse('1011'), since: 9, complete: false } }).has).toBe(true);
  });

  it('片方の、いちばん新しい ★3 までに続いた回数が、もう片方が「全部見た」と言うあいだに収まらなければ、合わせない', () => {
    const at = (marks: [string, number][]) => marks.map(([mark, id], index) => fetchedWish(mark, id, index));
    const refused = { has: false, why: 'mismatch' };
    const both = (a: WishPool, b: WishPool) => [mergeWishPools(a, b), mergeWishPools(b, a)];

    // 1099 を ★3 として見た。もう片方は、1098 と 1100 のあいだを「全部見た・0 回」と言う（1099 が抜けた取り込み）。
    const good = added(null, at([['3', 1097], ['4', 1098], ['3', 1099]]));
    const dropped = added(null, at([['3', 1097], ['4', 1098], ['4', 1100]]));
    expect(brief(good)).toBe('4:1? end@1099:1!');
    expect(brief(dropped)).toBe('4:1? 4:0! end@1100:0!');
    expect(both(good, dropped)).toEqual([refused, refused]);
    // 取り込みで足しても、同じく断る（同期の前でも、あとでも、同じ答え）。
    expect(addWishes(good, incoming(at([['3', 1097], ['4', 1098], ['4', 1100]])))).toEqual(refused);

    // 末尾どうし：1098 のあとの ★3 は、1101 までに1回だけ、と言うのに、もう片方は、1099 を ★3 として見た。
    const one = added(null, at([['4', 1098], ['3', 1101]]));
    const other = added(null, at([['4', 1098], ['3', 1099]]));
    expect(brief(one)).toBe('4:0? end@1101:1!');
    expect(both(one, other)).toEqual([refused, refused]);
    // 取り込み：持っているのは、1100 までに1回だけ。読んだのは、1099 が ★3。
    expect(addWishes(added(null, at([['4', 1098], ['3', 1100]])), incoming(at([['4', 1098], ['3', 1099]])))).toEqual(refused);

    // 回数が足りていれば、食い違わない。
    const whole = added(null, at([['3', 1097], ['4', 1098], ['3', 1099], ['4', 1100]]));
    expect(brief(merged(whole, good))).toBe('4:1? 4:1! end@1100:0!');
    expect(brief(merged(added(null, at([['4', 1098], ['3', 1099], ['3', 1101]])), other))).toBe('4:0? end@1101:2!');
    // 「全部見た」と言っていないあいだなら、食い違わない。
    const later = added(null, at([['4', 1100]]));
    expect(brief(merged(later, good))).toBe('4:1? 4:0? end@1100:0!');
    const tail = added(null, at([['3', 1101]]));
    expect(brief(merged(tail, other))).toBe('4:0? end@1101:1?');
    // 続いた回数が、あいだの回数を、1つでも越えれば、食い違う。
    const run = added(null, wishes('333', 1001));
    expect(brief(run)).toBe('end@1003:3?');
    expect(merged(added(null, wishes('43334', 1000)), run).entries.map((entry) => entry.gap)).toEqual([0, 3]);
    expect(both(added(null, at([['4', 1000], ['3', 1002], ['3', 1003], ['4', 1004]])), run)).toEqual([refused, refused]);
  });

  it('食い違う状態がまざると、断るかどうかは、合わせる順番で変わりうる（★3 の番号を持たないため）', () => {
    // a と c は、同じ番号（1100）を、★3 と ★4 として見ている（食い違う）。b は、その先の ★3 だけを見た。
    const a = added(null, [fetchedWish('3', 1100, 0)]);
    const b = added(null, [fetchedWish('3', 1101, 1)]);
    const c = added(null, [fetchedWish('4', 1100, 0)]);
    expect(mergeWishPools(a, c)).toEqual({ has: false, why: 'mismatch' });
    // a と b を先に合わせると、a の末尾（1100 は ★3）が、b の末尾に置き換わり、食い違いが見えなくなる。
    expect(mergeWishPools(merged(a, b), c).has).toBe(true);
    expect(mergeWishPools(a, merged(b, c))).toEqual({ has: false, why: 'mismatch' });
    // 断らなかった結果も、★4・★5 を消さず、「全部見た」と言わない。
    expect(brief(merged(merged(a, b), c))).toBe('4:0? end@1101:1?');
  });

  it('渡した値を、書き換えない。返した値は、渡した値の入れ物を、どの深さでも、そのまま持たない', () => {
    const all = wishes('33433' + '3353' + '34');
    const a = added(null, all.slice(0, 7));
    const b = added(null, all.slice(2));
    const before = JSON.stringify([a, b]);
    // 確かめ（parse）を通すと、新しい値になるので、返した値を、そのまま見る。
    for (const result of [mergeWishPools(a, b), mergeWishPools(b, a), mergeWishPools(a, a)]) {
      if (!result.has) throw new Error(result.why);
      expect(result.value.entries.length).toBeGreaterThan(0);
      expectFresh(result.value, a, b);
    }
    expect(JSON.stringify([a, b])).toBe(before);
  });
});

// ---- でたらめな筋書き：本物の列を作り、端末ごとに、でたらめな窓で取り込み、でたらめな順で合わせる。
const SEED = 0x5eed_2026;

function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  return { int: (min: number, max: number) => min + Math.floor(next() * (max - min + 1)), chance: (probability: number) => next() < probability };
}

/** 本物の列（番号は、飛び飛びに増える）。 */
function truth(random: ReturnType<typeof seeded>, length: number): FetchedWish[] {
  let id = 1_000_000 + random.int(0, 1000);
  return Array.from({ length }, (_, index) => {
    id += random.int(1, 50);
    const roll = random.int(1, 100);
    return fetchedWish(roll <= 4 ? '5' : roll <= 20 ? '4' : '3', id, index);
  });
}

/** 状態が、本物の列について、嘘を言っていないか。 */
function expectTruthful(pool: WishPool, all: readonly FetchedWish[], round: string): void {
  expect(wishPoolSchema.safeParse(pool).success, round).toBe(true);
  const position = new Map(all.map((wish, index) => [wish.id as string, index]));
  const rarityAt = (index: number) => (all[index] as FetchedWish).rarity;
  /** その位置より前の、いちばん近い、当てはまる祈願の位置（無ければ -1）。 */
  const before = (index: number, matches: (rarity: 3 | 4 | 5) => boolean) => {
    for (let at = index - 1; at >= 0; at--) if (matches(rarityAt(at))) return at;
    return -1;
  };
  const kept = (rarity: 3 | 4 | 5) => rarity !== 3;

  pool.entries.forEach((entry, index) => {
    const at = position.get(entry.id);
    expect(at, `${round}：無い祈願 ${entry.id}`).toBeDefined();
    if (at === undefined) return;
    expect(rarityAt(at), round).toBe(entry.rarity);
    const previous = before(at, kept);
    const trueGap = at - previous - 1;
    if (entry.gapComplete) {
      expect(entry.gap, `${round}：${entry.id} のあいだの回数`).toBe(trueGap);
      // 「全部見た」なら、1つ前の ★4・★5 も、持っている。
      expect(pool.entries[index - 1]?.id, `${round}：${entry.id} の1つ前`).toBe((all[previous] as FetchedWish | undefined)?.id);
    } else {
      expect(entry.gap, `${round}：${entry.id} のあいだの回数（少なくとも）`).toBeLessThanOrEqual(trueGap);
    }
  });

  if (pool.end !== null) {
    const at = position.get(pool.end.lastId);
    expect(at, round).toBeDefined();
    if (at === undefined) return;
    const lastKept = kept(rarityAt(at)) ? at : before(at, kept);
    const trueSince = at - lastKept;
    if (pool.end.complete) {
      expect(pool.end.since, `${round}：末尾の回数`).toBe(trueSince);
      expect(pool.entries.at(-1)?.id, `${round}：最後の ★4・★5`).toBe((all[lastKept] as FetchedWish | undefined)?.id);
    } else {
      expect(pool.end.since, `${round}：末尾の回数（少なくとも）`).toBeLessThanOrEqual(trueSince);
    }
    for (const rarity of [4, 5] as const) {
      const since = wishesSince(pool, rarity);
      const last = rarityAt(at) === rarity ? at : before(at, (value) => value === rarity);
      // そのレア度が1回も出ていなければ、始まりからの回数（正確と言えるのは、始まりから見ているときだけ）。
      const trueCount = at - last;
      if (last < 0 && since.exact) expect(seesWishStart(pool), `${round}：★${rarity}`).toBe(true);
      if (since.exact) {
        expect(since.count, `${round}：★${rarity} からの回数`).toBe(trueCount);
      } else {
        expect(since.count, `${round}：★${rarity} からの回数（少なくとも）`).toBeLessThanOrEqual(trueCount);
      }
    }
  }

  for (const rarity of [4, 5] as const) {
    for (const counted of wishCountsAt(pool, rarity)) {
      const at = position.get(counted.id) as number;
      const previous = before(at, (value) => value === rarity);
      const trueCount = at - previous;
      if (counted.exact) {
        expect(counted.count, `${round}：★${rarity} ${counted.id} が何回めか`).toBe(trueCount);
      } else {
        expect(counted.count, `${round}：★${rarity} ${counted.id} が何回めか（少なくとも）`).toBeLessThanOrEqual(trueCount);
      }
    }
  }
}

describe('でたらめな筋書き', () => {
  it('端末・取り込みの窓・合わせる順番を変えても、言った値は、本物と合う（「少なくとも」は、本物を越えない）', () => {
    const random = seeded(SEED);
    for (let round = 0; round < 300; round++) {
      const label = `種 ${SEED}・${round} 回め`;
      const all = truth(random, random.int(1, 120));
      const devices: (WishPool | null)[] = [null, null, null];
      for (let step = 0; step < random.int(1, 12); step++) {
        const device = random.int(0, devices.length - 1);
        if (random.chance(0.7)) {
          // 取り込み：列の中の、続いた所を、でたらめな長さで。
          const until = random.int(1, all.length);
          const from = Math.max(0, until - random.int(1, 40));
          // 列の始まりから読んだときは、半分の割合で、「これより前に祈願は無い」と言う。
          const reachedStart = from === 0 && random.chance(0.5);
          const result = addWishes(devices[device] ?? null, incoming(all.slice(from, until), { reachedStart }));
          expect(result.has, `${label}：取り込み`).toBe(true);
          if (result.has) devices[device] = result.value;
        } else {
          // 合わせる：ほかの端末の状態を、もらう。
          const other = devices[random.int(0, devices.length - 1)] ?? null;
          const mine = devices[device] ?? null;
          if (other !== null) devices[device] = mine === null ? other : merged(mine, other);
        }
        const state = devices[device];
        if (state !== null && state !== undefined) expectTruthful(state, all, `${label}・${step} 手め`);
      }
      // 最後に、全部を合わせる。順番を変えても、同じ結果になる。
      const states = devices.filter((state): state is WishPool => state !== null);
      if (states.length === 0) continue;
      const forward = states.reduce((sum, state) => merged(sum, state));
      const backward = [...states].reverse().reduce((sum, state) => merged(sum, state));
      expect(backward, label).toEqual(forward);
      expect(merged(forward, forward), label).toEqual(forward);
      for (const state of states) expect(merged(forward, state), label).toEqual(forward);
      expectTruthful(forward, all, `${label}・全部を合わせたあと`);
      // どの端末が持っていた ★4・★5 も、残っている。
      const ids = new Set(forward.entries.map((entry) => entry.id as string));
      for (const state of states) for (const entry of state.entries) expect(ids.has(entry.id), label).toBe(true);
      // 2つずつ合わせる順を変えても、同じ（3つあるとき）。
      const [a, b, c] = states;
      if (a !== undefined && b !== undefined && c !== undefined) {
        expect(merged(merged(a, b), c), label).toEqual(merged(a, merged(b, c)));
        expect(merged(a, b), label).toEqual(merged(b, a));
      }
    }
  });

  it('1台で、前に読んだ所まで届くように取り込み続ければ、最初の ★4・★5 のほかは、全部「全部見た」になる。始まりから読めていれば、最初も', () => {
    const random = seeded(SEED + 1);
    for (let round = 0; round < 100; round++) {
      const all = truth(random, random.int(20, 150));
      const fromStart = round % 2 === 0;
      let state: WishPool | null = null;
      let until = 0;
      while (until < all.length) {
        const next = Math.min(all.length, until + random.int(1, 30));
        // 新しい方から、前に読んだ所の、いちばん新しい祈願か、それより古い所まで読む。
        const from = Math.max(0, until - random.int(1, 10));
        state = added(state, all.slice(from, next), { reachedStart: fromStart && from === 0 });
        until = next;
      }
      if (state === null) continue;
      expect(seesWishStart(state), `${round} 回め`).toBe(fromStart);
      expect(state.entries.slice(1).every((entry) => entry.gapComplete), `${round} 回め`).toBe(true);
      expect(state.entries.length, `${round} 回め`).toBe(all.filter((wish) => wish.rarity !== 3).length);
      if (state.entries.length > 0) expect(state.end?.complete, `${round} 回め`).toBe(true);
      expect(wishHoles(state), `${round} 回め`).toBe(0);
      expectTruthful(state, all, `${round} 回め`);
    }
  });

  it('別の履歴（同じアカウントの番号を名乗る、違う列）を合わせようとしても、嘘の状態は作らない：断るか、番号が重ならないときだけ通す', () => {
    const random = seeded(SEED + 2);
    let refused = 0;
    for (let round = 0; round < 200; round++) {
      const mine = added(null, truth(random, random.int(10, 80)));
      const theirs = added(null, truth(random, random.int(10, 80)));
      const result = mergeWishPools(mine, theirs);
      if (!result.has) {
        expect(result.why, `${round} 回め`).toBe('mismatch');
        refused += 1;
      } else {
        expect(wishPoolSchema.safeParse(result.value).success, `${round} 回め`).toBe(true);
      }
    }
    // 番号の幅が重なる、ほとんどの組は、断る。
    expect(refused).toBeGreaterThan(150);
  });
});
