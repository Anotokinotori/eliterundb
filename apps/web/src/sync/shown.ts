// だれにでも見せる記録の一覧と、集計に使う分（聖遺物のセットの数・鶴観の配置・ルートの点。DK-0168）を、端末が受け取る所。
//
// - 答えは、1回分ずつ来る。続きを聞いて、はじめから終わりまでそろったものだけを返す（そろわない分は、渡さない）。
// - 途中で中身が変わったと断られたら（`changed`）、はじめから聞き直す。`TRIES` 回続いたら、あきらめる。
// - 使うのは、要る画面だけ（集計に使う分は、集計を出す画面だけ）。開いたときに、呼ぶ。変わっていなければ、ブラウザが `ETag` で確かめて、
//   前の答えを使う（ここでは、覚えない）。
// - 一覧と、集計に使う分は、別に読む。間に中身が変わることがあるので、記録の番号で合わせる（片方にしか無い記録は、その集計で数えない。
//   domain の trend.ts がする）。
import { type PartsList, partsListOf, type RecordList, recordListOf } from '@eliterundb/domain';
import type { ApiReply } from '@eliterundb/api-contract';
import { ask } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import type { Clock } from './runner.ts';

/** 1回の通信の、時間の上限。 */
export const SHOWN_TIMEOUT_MS = 30_000;
/** はじめから聞く回数の上限。 */
export const TRIES = 3;
/** 1とおり聞くあいだに、続きを聞く回数の上限（集計に使う分なら、4 万件）。終わらない答えで、聞き続けない。 */
export const MOST_PAGES = 200;

export interface ShownOptions {
  readonly client: ApiClient;
  readonly clock: Clock;
}
type Changed = { readonly refused: 'changed' };
type Page = { readonly records: readonly unknown[]; readonly after: string | null; readonly next: string | null };
type Asked<One> = (query: { after?: string }, init: { readonly init: { readonly signal: AbortSignal } }) => Promise<ApiReply<One | Changed>>;

const OFFLINE = { type: 'offline' } as const;
const isPlace = (at: unknown): boolean => at === null || typeof at === 'string';
const hasId = (one: unknown): boolean => typeof (one as { readonly id?: unknown } | null)?.id === 'string';
/** 受け取った答えが、1回分の形か。`lists` は、番号のある物が並ぶ欄（1件ずつの、番号のほかの欄は、見ない）。 */
function isPage<One extends Page>(body: One | Changed, lists: readonly (keyof One)[]): body is One {
  const page = (body ?? {}) as Partial<Record<keyof One, unknown>>;
  const listed = (name: keyof One): boolean => {
    const all = page[name];
    return Array.isArray(all) && all.every(hasId);
  };
  return isPlace(page.after) && isPlace(page.next) && lists.every(listed);
}

/** はじめから終わりまで、1とおり聞く。途中で変わったら、null。 */
async function once<One extends Page>(clock: Clock, asked: Asked<One>, lists: readonly (keyof One)[]): Promise<ApiReply<readonly One[] | null>> {
  const pages: One[] = [];
  let after: string | null = null;
  while (pages.length < MOST_PAGES) {
    const flight = new AbortController();
    const cancel = clock.after(SHOWN_TIMEOUT_MS, () => flight.abort());
    const reply: ApiReply<One | Changed> = await asked(after === null ? {} : { after }, { init: { signal: flight.signal } }).finally(cancel);
    if (reply.type !== 'ok') return reply;
    if (!isPage(reply.body, lists)) return (reply.body as Partial<Changed> | null)?.refused === 'changed' ? { type: 'ok', body: null } : OFFLINE;
    pages.push(reply.body);
    after = reply.body.next;
    if (after === null) return { type: 'ok', body: pages };
  }
  return OFFLINE;
}

/** 全部の回をそろえる。投げない。形が違う・終わらない・聞き直しても変わり続けるときは、`offline`（あとで、やり直せる）。 */
async function gathered<One extends Page, Whole>(clock: Clock, asked: Asked<One>, lists: readonly (keyof One)[], wholeOf: (pages: readonly One[]) => Whole | null): Promise<ApiReply<Whole>> {
  for (let tried = 0; tried < TRIES; tried++) {
    const reply = await once(clock, asked, lists);
    if (reply.type !== 'ok') return reply;
    const whole = reply.body === null ? null : wholeOf(reply.body);
    if (whole !== null) return { type: 'ok', body: whole };
  }
  return OFFLINE;
}

/** 記録の一覧の、全部。 */
export const readList = ({ client, clock }: ShownOptions): Promise<ApiReply<RecordList>> => gathered(clock, (query, init) => ask(() => client.api.records.shown.$get({ query }, init)), ['records'], recordListOf);
/** 集計に使う分の、全部。 */
export const readParts = ({ client, clock }: ShownOptions): Promise<ApiReply<PartsList>> => gathered(clock, (query, init) => ask(() => client.api.records.shown.parts.$get({ query }, init)), ['records', 'routes'], partsListOf);
