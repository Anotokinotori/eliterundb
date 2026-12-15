// 祈願履歴（DK-0043）。
//
// - 項目は、祈願の種類（天井を数える単位）ごとに1つ。
// - ★4・★5 は、1回ずつ持つ。★3 は、あいだの回数だけ持つ。
// - 並べるのも、重なりを除くのも、ゲームが祈願に付けた番号で行う。時刻では、並べない。
// - 見ていない所を、0 回と読まない：あいだの回数には、そのあいだを全部見たか（`gapComplete`）を付ける。
//   全部は見ていないときの回数は、「その直前に続けて出た ★3 の、見えた分」。
// - 取り込み直しでは、前に取り込んだ分を消さない。2つの状態を合わせる計算（`mergeWishPools`）は、食い違いが無ければ、
//   順番によらない。
import { z } from 'zod';
import { has, hasNot, type Computed } from './basis.ts';
import { characterKeySchema, gameServerSchema, gameUidSchema, weaponKeySchema, type GameServer, type GameUid } from './game.ts';
import { epochMsSchema, type EpochMs } from './time.ts';

/** 祈願の種類。天井は、この単位で数える。 */
export const WISH_POOLS = ['novice', 'standard', 'character', 'weapon', 'chronicled'] as const;
export const wishPoolKeySchema = z.enum(WISH_POOLS);
export type WishPoolKey = z.infer<typeof wishPoolKeySchema>;

/** ゲームが祈願に付けた、種類の番号と、その天井を数える単位。301 と 400 は、同じ単位。 */
export const WISH_TYPE_POOLS = {
  100: 'novice',
  200: 'standard',
  301: 'character',
  302: 'weapon',
  400: 'character',
  500: 'chronicled',
} as const satisfies Readonly<Record<number, WishPoolKey>>;
export const wishTypeSchema = z.literal([100, 200, 301, 302, 400, 500]);
export type WishType = z.infer<typeof wishTypeSchema>;

const poolByType = new Map<number, string>(Object.entries(WISH_TYPE_POOLS).map(([type, pool]) => [Number(type), pool]));

/** 上限。`gap` は、あいだの ★3 の回数。`entries` は、1つの種類に持つ ★4・★5 の数（1つの項目を、2 MB より小さく保つ）。 */
export const WISH_LIMITS = { gap: 1000, entries: 8000 } as const;

const WISH_ID = /^[1-9][0-9]{0,19}$/;

/** ゲームが祈願に付けた番号。数字だけで、先頭に 0 を付けない。新しい祈願ほど、大きい。 */
export const wishIdSchema = z.string().regex(WISH_ID).brand<'WishId'>();
export type WishId = z.infer<typeof wishIdSchema>;

/** 番号の大小（負：a が古い。0：同じ。正：a が新しい）。数として比べる（桁の多い方が大きい）。 */
export function compareWishIds(a: string, b: string): number {
  if (a.length !== b.length) return a.length - b.length;
  return a < b ? -1 : a > b ? 1 : 0;
}

function isCalendarTime(text: string): boolean {
  const ms = Date.parse(`${text}Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19) === text;
}

/** ゲームの画面に出る時刻（`YYYY-MM-DDTHH:MM:SS`）。ゲームのサーバーの時刻で、時差は付けない。 */
export const wishTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/)
  .refine(isCalendarTime)
  .brand<'WishTime'>();
export type WishTime = z.infer<typeof wishTimeSchema>;

/** 祈願で出たもの（キャラか、武器）。 */
export const wishItemSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('character'), character: characterKeySchema }),
  z.strictObject({ kind: z.literal('weapon'), weapon: weaponKeySchema }),
]);
export type WishItem = z.infer<typeof wishItemSchema>;

const isGap = (value: number) => Number.isInteger(value) && value >= 0 && value <= WISH_LIMITS.gap;
const gapSchema = z.int().min(0).max(WISH_LIMITS.gap);

/**
 * ★4・★5 の祈願の1回。
 * - `type`：ゲームが付けた、種類の番号。
 * - `gap`：同じ種類の、1つ前の ★4・★5 からあとに出た、★3 の回数。
 * - `gapComplete`：そのあいだを、全部見たか。偽なら、`gap` は、直前に続けて出た ★3 の、見えた分（少なくとも、この回数）。
 */
export const wishEntrySchema = z.strictObject({
  id: wishIdSchema,
  time: wishTimeSchema,
  type: wishTypeSchema,
  rarity: z.literal([4, 5]),
  item: wishItemSchema,
  gap: gapSchema,
  gapComplete: z.boolean(),
});
export type WishEntry = z.infer<typeof wishEntrySchema>;

/**
 * 見た中で、いちばん新しい祈願（どのレア度でも）。
 * - `since`：最後の ★4・★5 からあとに出た、★3 の回数。
 * - `complete`：そのあいだを、全部見たか。偽なら、`since` は、直前に続けて出た ★3 の、見えた分。
 */
export const wishEndSchema = z.strictObject({ lastId: wishIdSchema, since: gapSchema, complete: z.boolean() });
export type WishEnd = z.infer<typeof wishEndSchema>;

/**
 * 祈願履歴の、種類1つ分。種類ごとに1つ（`pool` で見分ける）。
 * - `uid`・`server`：どのゲームのアカウントの履歴か。
 * - `entries`：★4・★5。番号の古い順で、同じ番号を2つ持たない。種類の番号は、この単位のものだけ。
 *   いちばん古いものの `gapComplete` が真なら、その種類の履歴を、始まり（最初の祈願）から見ている。
 * - `end`：見た中で、いちばん新しい祈願。1回も見ていなければ null。
 *   いちばん新しい祈願が、最後の ★4・★5 そのものなら、`since` は 0 で、`complete` は真。そうでなければ、`since` は 1 以上。
 *   ★4・★5 を1つも見ていないときの `complete` が真なら、履歴の始まりから、★3 だけを、全部見ている。
 * - `coveredFrom`：見た中で、いちばん古い祈願の時刻。1回も見ていなければ null。
 * - `importedAt`：最後に取り込んだ時刻。
 */
export const wishPoolSchema = z
  .strictObject({
    pool: wishPoolKeySchema,
    uid: gameUidSchema,
    server: gameServerSchema,
    entries: z.array(wishEntrySchema).max(WISH_LIMITS.entries),
    end: wishEndSchema.nullable(),
    coveredFrom: wishTimeSchema.nullable(),
    importedAt: epochMsSchema,
  })
  // 形の合わない番号は、その項目の確かめが断る（同じ所を、2回断らない）。
  // 知らない種類の番号・知らない種類のときは、この確かめまで来ない。
  .refine(
    (pool) =>
      pool.entries.every((entry, index) => {
        const previous = pool.entries[index - 1];
        const inOrder = previous === undefined || !WISH_ID.test(previous.id) || !WISH_ID.test(entry.id) || compareWishIds(previous.id, entry.id) < 0;
        return inOrder && poolByType.get(entry.type) === pool.pool;
      }),
    { path: ['entries'] },
  )
  .refine(
    (pool) => {
      const last = pool.entries.at(-1);
      if (pool.end === null) return last === undefined;
      if (!isGap(pool.end.since) || !WISH_ID.test(pool.end.lastId) || (last !== undefined && !WISH_ID.test(last.id))) return true;
      if (last !== undefined && last.id === pool.end.lastId) return pool.end.since === 0 && pool.end.complete;
      // いちばん新しい祈願は、★3。
      return pool.end.since > 0 && (last === undefined || compareWishIds(last.id, pool.end.lastId) < 0);
    },
    { path: ['end'] },
  )
  .refine((pool) => (pool.end === null) === (pool.coveredFrom === null), { path: ['coveredFrom'] });
export type WishPool = z.infer<typeof wishPoolSchema>;

/** 取り込みで読んだ、祈願の1回（★3 を含む）。★3 は、出たものを持たない。 */
export const fetchedWishSchema = z.discriminatedUnion('rarity', [
  z.strictObject({ rarity: z.literal(3), id: wishIdSchema, time: wishTimeSchema, type: wishTypeSchema }),
  z.strictObject({ rarity: z.literal(4), id: wishIdSchema, time: wishTimeSchema, type: wishTypeSchema, item: wishItemSchema }),
  z.strictObject({ rarity: z.literal(5), id: wishIdSchema, time: wishTimeSchema, type: wishTypeSchema, item: wishItemSchema }),
]);
export type FetchedWish = z.infer<typeof fetchedWishSchema>;

/** 1回の取り込みで読んだもの。 */
export interface WishImport {
  readonly pool: WishPoolKey;
  readonly uid: GameUid;
  readonly server: GameServer;
  /** その種類の、新しい方から続けて読んだ祈願の全部（★3 を含む。並びの順は問わない）。途中を抜かさない。 */
  readonly fetched: readonly FetchedWish[];
  /** 読んだ中で、いちばん古い祈願より前に、その種類の祈願が無いと、分かっているか。分からなければ、偽。 */
  readonly reachedStart: boolean;
  readonly importedAt: EpochMs;
}

/**
 * 合わせられない理由。
 * - `different-pool`：種類が違う。
 * - `different-account`：ゲームのアカウントが違う。
 * - `mismatch`：2つの履歴が、食い違う（同じ番号の祈願の中身が違う。片方が「全部見た」と言うあいだに、もう片方の ★4・★5 がある。
 *   片方が ★3 として見た祈願が、もう片方では ★4・★5。同じあいだの回数が、合わない。片方の、いちばん新しい ★3 までに
 *   続いた ★3 の回数が、もう片方が「全部見た」と言う、そのあいだの回数に、収まらない）。
 * - `too-large`：合わせた結果が、持てる幅（`WISH_LIMITS`）を越える。
 */
export type WishMergeRefusal = 'different-pool' | 'different-account' | 'mismatch' | 'too-large';

/** 取り込めない理由。`duplicate-id`：読んだ祈願の中に、同じ番号が2つある。ほかは、`WishMergeRefusal`。 */
export type AddWishesRefusal = WishMergeRefusal | 'duplicate-id';

interface Count {
  readonly count: number;
  readonly complete: boolean;
}

/** 回数と、全部見たかの組。全部見た方を取る。どちらも同じなら、大きい方を取る。 */
function joinCounts(a: Count, b: Count): Count {
  if (a.complete !== b.complete) return a.complete ? a : b;
  return a.count >= b.count ? a : b;
}

/** 同じあいだの、2つの回数が、食い違うか（どちらも「全部見た」のに違う。「少なくとも」の方が、「全部見た」方より大きい）。 */
function countsConflict(a: Count, b: Count): boolean {
  if (a.complete && b.complete) return a.count !== b.count;
  if (a.complete) return b.count > a.count;
  return b.complete && a.count > b.count;
}

const gapOf = (entry: WishEntry): Count => ({ count: entry.gap, complete: entry.gapComplete });
const sinceOf = (end: WishEnd): Count => ({ count: end.since, complete: end.complete });

function sameItem(a: WishItem, b: WishItem): boolean {
  if (a.kind === 'character') return b.kind === 'character' && a.character === b.character;
  return b.kind === 'weapon' && a.weapon === b.weapon;
}

/** `state` が言っていることと、`other` の ★4・★5・末尾が、食い違うか。 */
function contradicts(state: WishPool, other: WishPool): boolean {
  let next = 0;
  for (const entry of other.entries) {
    while (next < state.entries.length && compareWishIds((state.entries[next] as WishEntry).id, entry.id) < 0) next += 1;
    const held = state.entries[next];
    if (held === undefined) {
      // `state` の最後の ★4・★5 より、あと。
      if (state.end !== null) {
        const byEnd = compareWishIds(entry.id, state.end.lastId);
        // `state` は、いちばん新しい祈願を、★3 として見た。または、そこまでを、全部見た。
        if (byEnd === 0 || (byEnd < 0 && state.end.complete)) return true;
      }
    } else if (held.id === entry.id) {
      if (held.time !== entry.time || held.type !== entry.type || held.rarity !== entry.rarity || !sameItem(held.item, entry.item)) return true;
      if (countsConflict(gapOf(held), gapOf(entry))) return true;
    } else if (held.gapComplete) {
      // `held` の1つ前（無ければ、履歴の始まり）から `held` までを、全部見たと言っているのに、そのあいだに、知らない ★4・★5 がある。
      return true;
    }
  }
  if (state.end === null || other.end === null) return false;
  if (state.end.lastId === other.end.lastId) return countsConflict(sinceOf(state.end), sinceOf(other.end));
  // `other` の、いちばん新しい祈願までには、★3 が `since` 回は続いている（★4・★5 なら、0 回）。
  // `state` が、その祈願をはさむあいだを「全部見た」と言うなら、そのあいだの回数は、それより少なくない。
  const lastId = other.end.lastId;
  const after = state.entries.find((entry) => compareWishIds(entry.id, lastId) > 0);
  if (after !== undefined) return after.gapComplete && after.gap < other.end.since;
  // `state` の末尾までのあいだ。`other` の末尾よりあとに、`state` の末尾（★3）が、少なくとも1回ある。
  return state.end.complete && compareWishIds(lastId, state.end.lastId) < 0 && state.end.since <= other.end.since;
}

/** 持てる幅に、収まっているか。 */
function fits(pool: WishPool): boolean {
  return (
    pool.entries.length <= WISH_LIMITS.entries &&
    pool.entries.every((entry) => entry.gap <= WISH_LIMITS.gap) &&
    (pool.end === null || pool.end.since <= WISH_LIMITS.gap)
  );
}

/**
 * 2つの状態（別々の端末で取り込んだ、同じ種類の履歴）を、1つに合わせる。どちらの ★4・★5 も、消さない。
 * 食い違いが無ければ（どちらも、同じ本物の履歴から作った状態なら）、合わせる順番や回数によらず、同じ結果になる。
 * 食い違う状態がまざると、断るかどうかは、合わせる順番で変わりうる（★3 の番号を持たないので、合わせたあとでは、
 * 見つけられなくなる食い違いがある）。
 * - ★4・★5 は、番号で1つにする。あいだの回数は、全部見た方。どちらも同じなら、大きい方。
 * - いちばん新しい祈願は、番号の大きい方。
 * - 2つの窓が重なっていても、重なりに ★4・★5 が無ければ、つなぎ目のあいだの回数は「少なくとも」のまま
 *   （★3 の番号を持たないので、重なりの数が分からない）。
 */
export function mergeWishPools(a: WishPool, b: WishPool): Computed<WishPool, WishMergeRefusal> {
  if (a.pool !== b.pool) return hasNot('different-pool');
  if (a.uid !== b.uid || a.server !== b.server) return hasNot('different-account');
  if (contradicts(a, b) || contradicts(b, a)) return hasNot('mismatch');

  const byId = new Map<string, WishEntry>();
  for (const entry of [...a.entries, ...b.entries]) {
    const held = byId.get(entry.id);
    const gap = held === undefined ? gapOf(entry) : joinCounts(gapOf(held), gapOf(entry));
    byId.set(entry.id, { ...entry, item: { ...entry.item }, gap: gap.count, gapComplete: gap.complete });
  }
  const entries = [...byId.values()].sort((x, y) => compareWishIds(x.id, y.id));
  if (entries.length > WISH_LIMITS.entries) return hasNot('too-large');

  let end: WishEnd | null = null;
  if (a.end !== null && b.end !== null) {
    const byLast = compareWishIds(a.end.lastId, b.end.lastId);
    if (byLast !== 0) {
      end = { ...(byLast > 0 ? a.end : b.end) };
    } else {
      const since = joinCounts(sinceOf(a.end), sinceOf(b.end));
      end = { lastId: a.end.lastId, since: since.count, complete: since.complete };
    }
  } else {
    const only = a.end ?? b.end;
    end = only === null ? null : { ...only };
  }

  const times = [a.coveredFrom, b.coveredFrom].filter((time): time is WishTime => time !== null).sort();
  return has({
    pool: a.pool,
    uid: a.uid,
    server: a.server,
    entries,
    end,
    coveredFrom: times[0] ?? null,
    importedAt: a.importedAt >= b.importedAt ? a.importedAt : b.importedAt,
  });
}

/** 続けて読んだ祈願だけから、状態を作る。読み始め（いちばん古い所）より前は、`reachedStart` でなければ、見ていない。 */
function windowOf(incoming: WishImport, sorted: readonly FetchedWish[]): WishPool {
  const entries: WishEntry[] = [];
  let since = 0;
  for (const wish of sorted) {
    if (wish.rarity === 3) {
      since += 1;
      continue;
    }
    entries.push({
      id: wish.id,
      time: wish.time,
      type: wish.type,
      rarity: wish.rarity,
      item: { ...wish.item },
      gap: since,
      gapComplete: entries.length > 0 || incoming.reachedStart,
    });
    since = 0;
  }
  const newest = sorted.at(-1);
  return {
    pool: incoming.pool,
    uid: incoming.uid,
    server: incoming.server,
    entries,
    end: newest === undefined ? null : { lastId: newest.id, since, complete: entries.length > 0 || incoming.reachedStart },
    coveredFrom: sorted[0]?.time ?? null,
    importedAt: incoming.importedAt,
  };
}

/**
 * 取り込みで読んだ祈願を、持っている履歴（その端末にある、同じ種類のもの。無ければ null）に足す。
 * 途中で切れた取得は、渡さない。
 *
 * - 持っている履歴の、いちばん新しい祈願まで届いていれば、続きとして数える（あいだの回数は、正確なまま）。
 * - 届いていなければ、あいだに見ていない所がある。その先の最初の ★4・★5 の回数は「少なくとも」になる。
 * - 持っている ★4・★5 は、消さない。
 * - 読んだものが、持っている履歴と食い違えば、取り込まない（持っている履歴は、変わらない）。
 */
export function addWishes(prior: WishPool | null, incoming: WishImport): Computed<WishPool, AddWishesRefusal> {
  const sorted = [...incoming.fetched].sort((a, b) => compareWishIds(a.id, b.id));
  if (sorted.some((wish, index) => index > 0 && (sorted[index - 1] as FetchedWish).id === wish.id)) return hasNot('duplicate-id');
  if (sorted.some((wish) => WISH_TYPE_POOLS[wish.type] !== incoming.pool)) return hasNot('different-pool');
  const window = windowOf(incoming, sorted);
  if (prior === null) return fits(window) ? has(window) : hasNot('too-large');
  if (prior.pool !== incoming.pool) return hasNot('different-pool');
  if (prior.uid !== incoming.uid || prior.server !== incoming.server) return hasNot('different-account');

  const oldest = sorted[0];
  const newest = sorted.at(-1);
  if (oldest !== undefined && newest !== undefined) {
    const inRange = (id: string) => compareWishIds(id, oldest.id) >= 0 && compareWishIds(id, newest.id) <= 0;
    const read = new Map<string, 3 | 4 | 5>(sorted.map((wish) => [wish.id, wish.rarity]));
    // 読んだ範囲にある、持っている ★4・★5 は、読んだ中にも、★4・★5 として無ければならない（中身の違いは、合わせるときに見る）。
    if (prior.entries.some((entry) => inRange(entry.id) && (read.get(entry.id) ?? 3) === 3)) return hasNot('mismatch');
    if (prior.end !== null) {
      // 持っている履歴の、いちばん新しい祈願も、読んだ範囲にあるなら、読んだ中に無ければならない。
      if (inRange(prior.end.lastId) && !read.has(prior.end.lastId)) return hasNot('mismatch');
      // 「これより前に祈願は無い」と言うのに、それより古い祈願を、見ている。
      if (incoming.reachedStart && compareWishIds(prior.end.lastId, oldest.id) < 0) return hasNot('mismatch');
    }
  }

  const base = mergeWishPools(prior, window);
  if (!base.has) return base;
  const result = base.value;

  // 持っている履歴の、いちばん新しい祈願まで届いていれば、その先の最初の ★4・★5（無ければ、末尾）の回数を、
  // 持っている回数から数え続けた値と比べて、確かな方にする。
  const priorEnd = prior.end;
  if (priorEnd !== null && oldest !== undefined && compareWishIds(oldest.id, priorEnd.lastId) <= 0) {
    const fresh = sorted.filter((wish) => compareWishIds(wish.id, priorEnd.lastId) > 0);
    const firstKept = fresh.find((wish) => wish.rarity !== 3);
    const carried: Count = { count: priorEnd.since + (firstKept === undefined ? fresh.length : fresh.indexOf(firstKept)), complete: priorEnd.complete };
    const entry = firstKept === undefined ? undefined : result.entries.find((candidate) => candidate.id === firstKept.id);
    if (entry !== undefined) {
      if (countsConflict(gapOf(entry), carried)) return hasNot('mismatch');
      const joined = joinCounts(gapOf(entry), carried);
      entry.gap = joined.count;
      entry.gapComplete = joined.complete;
    } else if (result.end !== null) {
      if (countsConflict(sinceOf(result.end), carried)) return hasNot('mismatch');
      const joined = joinCounts(sinceOf(result.end), carried);
      result.end = { lastId: result.end.lastId, since: joined.count, complete: joined.complete };
    }
  }
  return fits(result) ? has(result) : hasNot('too-large');
}

/** 回数。`exact` が偽なら、「少なくとも、この回数」。 */
export interface WishCount {
  readonly count: number;
  readonly exact: boolean;
}

/**
 * そのレア度（★4 か ★5）が最後に出てから、あとに引いた回数（見た中で、いちばん新しい祈願まで）。
 * - 見ていない所に行き当たったら、そこまでに続けて見えた回数で、「少なくとも」。
 * - 履歴の始まりまで、全部見ていて、そのレア度が1回も出ていなければ、始まりからの回数で、正確。
 */
export function wishesSince(pool: WishPool, rarity: 4 | 5): WishCount {
  if (pool.end === null) return { count: 0, exact: false };
  let count = pool.end.since;
  if (!pool.end.complete) return { count, exact: false };
  for (let index = pool.entries.length - 1; index >= 0; index--) {
    const entry = pool.entries[index] as WishEntry;
    if (entry.rarity === rarity) return { count, exact: true };
    count += 1 + entry.gap;
    if (!entry.gapComplete) return { count, exact: false };
  }
  return { count, exact: true };
}

/**
 * そのレア度（★4 か ★5）のそれぞれが、1つ前の同じレア度（無ければ、履歴の始まり）から数えて、何回めに出たか（古い順）。
 * あいだに見ていない所があるものは、そこからあとに続けて見えた回数で、「少なくとも」。
 */
export function wishCountsAt(pool: WishPool, rarity: 4 | 5): (WishCount & { readonly id: WishId })[] {
  const result: (WishCount & { readonly id: WishId })[] = [];
  let count = 0;
  let exact = true;
  for (const entry of pool.entries) {
    if (!entry.gapComplete) {
      count = 0;
      exact = false;
    }
    count += 1 + entry.gap;
    if (entry.rarity !== rarity) continue;
    result.push({ id: entry.id, count, exact });
    count = 0;
    exact = true;
  }
  return result;
}

/** その種類の履歴を、始まり（最初の祈願）から見ているか。 */
export function seesWishStart(pool: WishPool): boolean {
  const first = pool.entries[0];
  return first === undefined ? pool.end !== null && pool.end.complete : first.gapComplete;
}

/**
 * AIに見せる形（種類の「祈願履歴」）。ゲームのアカウントの番号は、入れない。
 * 番号を持つ形（`WishPool`）を、そのまま渡すと、型の確かめで止まる。
 */
export type WishPoolForAi = Omit<WishPool, 'uid'> & { readonly uid?: never };

/** AIに見せる形にする。ゲームのアカウントの番号を、落とす（AIとの接続は、祈願履歴を、これを通して出す）。 */
export function wishPoolForAi(pool: WishPool): WishPoolForAi {
  return {
    pool: pool.pool,
    server: pool.server,
    entries: pool.entries.map((entry) => ({ ...entry, item: { ...entry.item } })),
    end: pool.end === null ? null : { ...pool.end },
    coveredFrom: pool.coveredFrom,
    importedAt: pool.importedAt,
  };
}

/** 見ていない所（穴）の数。いちばん古い所より前は、数えない（`seesWishStart`）。 */
export function wishHoles(pool: WishPool): number {
  const between = pool.entries.filter((entry, index) => index > 0 && !entry.gapComplete).length;
  const atEnd = pool.end !== null && !pool.end.complete && pool.entries.length > 0 ? 1 : 0;
  return between + atEnd;
}
