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

export interface ShownOptions {
  readonly client: ApiClient;
  readonly clock: Clock;
}
type Changed = { readonly refused: 'changed' };
type Page = { readonly records: readonly unknown[]; readonly next: string | null };
type Asked<One> = (query: { after?: string }, init: { readonly init: { readonly signal: AbortSignal } }) => Promise<ApiReply<One | Changed>>;

const OFFLINE = { type: 'offline' } as const;
/** 受け取った答えが、1回分の形か（中の1件ずつは、見ない）。 */
function isPage<One extends Page>(body: One | Changed): body is One {
  const { records, next } = (body ?? {}) as Partial<Record<keyof Page, unknown>>;
  return Array.isArray(records) && (next === null || typeof next === 'string');
}

/** はじめから終わりまで、1とおり聞く。途中で変わったら、null。 */
async function once<One extends Page>(clock: Clock, asked: Asked<One>): Promise<ApiReply<readonly One[] | null>> {
  const pages: One[] = [];
  for (let after: string | null = null; ; ) {
    const flight = new AbortController();
    const cancel = clock.after(SHOWN_TIMEOUT_MS, () => flight.abort());
    const reply: ApiReply<One | Changed> = await asked(after === null ? {} : { after }, { init: { signal: flight.signal } }).finally(cancel);
    if (reply.type !== 'ok') return reply;
    if (!isPage(reply.body)) return (reply.body as Partial<Changed> | null)?.refused === 'changed' ? { type: 'ok', body: null } : OFFLINE;
    pages.push(reply.body);
    after = reply.body.next;
    if (after === null) return { type: 'ok', body: pages };
  }
}

/** 全部の回をそろえる。投げない。形が違う・聞き直しても変わり続けるときは、`offline`（あとで、やり直せる）。 */
async function gathered<One extends Page, Whole>(clock: Clock, asked: Asked<One>, wholeOf: (pages: readonly One[]) => Whole | null): Promise<ApiReply<Whole>> {
  for (let tried = 0; tried < TRIES; tried++) {
    const reply = await once(clock, asked);
    if (reply.type !== 'ok') return reply;
    const whole = reply.body === null ? null : wholeOf(reply.body);
    if (whole !== null) return { type: 'ok', body: whole };
  }
  return OFFLINE;
}

/** 記録の一覧の、全部。 */
export const readList = ({ client, clock }: ShownOptions): Promise<ApiReply<RecordList>> => gathered(clock, (query, init) => ask(() => client.api.records.shown.$get({ query }, init)), recordListOf);
/** 集計に使う分の、全部。 */
export const readParts = ({ client, clock }: ShownOptions): Promise<ApiReply<PartsList>> => gathered(clock, (query, init) => ask(() => client.api.records.shown.parts.$get({ query }, init)), partsListOf);
