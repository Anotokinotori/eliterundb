// 記録と申請の、書き込みに共通の決まり（DK-0125・DK-0126）：量の上限・断る訳・文に入れる条件・ルートを公開する文。
//
// - 条件は、どれも SQL の式で、値の場所（`?3` や、列の名前）を受け取る。同じ条件を、書く文と、断った訳を調べる文の、両方が使う。
// - だれの要求かは、ログインの確かめが作ったアカウント（`selfOf`）からだけ取る。
import type { publicRouteSchema, publicRouteVersionSchema } from '@eliterundb/domain';
import type { z } from 'zod';
import { type Account, isVerified } from '../login/session.ts';

/** 1人の、待っている申請（断られたものは、数えない）の上限：数と、大きさの合計（バイト）。 */
export const WAITING_MAX = 10;
export const WAITING_BYTES = 1_000_000;
/** 1人が、1日（日本時間の朝5時から）に、承認なしで足せる回数。結び付いた日に、その人の記録の全部に足せる数（DK-0126）。 */
export const ADDS_PER_DAY = 50;
/** 1人が、1日（同じ）に、走者の名前を変えられる回数（はじめて決めるのは、数えない）。 */
export const NAMES_PER_DAY = 5;

/** まだ公開していないルートの、公開する形（見出しと、版）。 */
export type SentRoute = { readonly route: z.infer<typeof publicRouteSchema>; readonly version: z.infer<typeof publicRouteVersionSchema> };

/** 同じ区分・同じ動画の、自分の記録か、申請。 */
export type Twin = { readonly kind: 'record' | 'request'; readonly id: string };

/**
 * 受けなかった訳。
 * - `no-name`：走者の名前を、まだ決めていない。
 * - `date`：走った日が、明日より先。
 * - `category`：編成が、区分に合わない（金数の分からないキャラ・武器があって、決められないときも）。
 * - `route`：添えたルートの番号を、ほかの人が使っている・公開した版と、中身が違う。
 * - `twice`：同じ区分・同じ動画の、自分の記録か申請が、もうある（`other`）。
 * - `full`：待っている申請が、上限まである。
 * - `today`：1日の数の決まっていること（4項目を足す・1日1投稿を効かせているときの、新しい記録の申請・名前を変える）の、今日の分を、もう使った。
 * - `gone`：その番号の、自分の記録・申請が、無い。
 * - `changed`：見たあとに、変わっている（中身・取り下げ・直す申請が待っている、など）。読み直せば、分かる。
 */
export type Refused = { readonly refused: 'no-name' | 'date' | 'category' | 'route' | 'full' | 'today' | 'gone' | 'changed' } | { readonly refused: 'twice'; readonly other: Twin };

/** そのアカウントの番号。ログインの確かめが作った値でなければ、投げる。 */
export function selfOf(account: Account): string {
  if (!isVerified(account)) throw new Error('account is not verified');
  return account.id;
}

/** 走者の名前を、決めてある。 */
export const named = (account: string): string => `EXISTS (SELECT 1 FROM runners AS n WHERE n.account_id = ${account})`;

/** その記録を出した人（席 0）である。 */
export const mine = (record: string, account: string): string => `EXISTS (SELECT 1 FROM record_runners AS m JOIN runners AS n ON n.id = m.runner_id WHERE m.record_id = ${record} AND m.seat = 0 AND n.account_id = ${account})`;

/** その記録を出した人（席 0）の、アカウントの番号（いなければ NULL）。 */
export const ownerOf = (record: string): string => `(SELECT n.account_id FROM record_runners AS m JOIN runners AS n ON n.id = m.runner_id WHERE m.record_id = ${record} AND m.seat = 0)`;

/** その人の、条件 `same`（行 `t` の式）に合う、記録と申請。 */
const theirs = (account: string, same: string): string =>
  `SELECT 'record' AS kind, t.id AS id FROM records AS t JOIN record_runners AS m ON m.record_id = t.id AND m.seat = 0 JOIN runners AS n ON n.id = m.runner_id WHERE n.account_id = ${account} AND ${same} UNION ALL SELECT 'request', t.id FROM record_requests AS t WHERE t.account_id = ${account} AND ${same}`;
/** 同じ人の、同じ区分・同じ動画の、記録と申請（`except` の番号のほか）。区分の無い記録（古い決まり）と、YouTube でない動画の記録には、当たらない。 */
export const twins = ({ account, board, video, except }: Readonly<Record<'account' | 'board' | 'video' | 'except', string>>): string => theirs(account, `t.board = ${board} AND t.video = ${video} AND t.id <> ${except}`);
type Run = Readonly<Record<'core' | 'link' | 'board' | 'video', string>>;
/** 記録か申請（行 `t`）が、その走りと、同じ決まり・同じ動画。古い決まりなら、その呼び名も同じもの。YouTube でない動画なら、URL が同じもの。 */
const same = ({ core, link, board, video }: Run): string => `(t.board = ${board} OR (t.board IS NULL AND ${board} IS NULL AND t.core -> '$.rules' = ${core} -> '$.rules')) AND (t.video = ${video} OR t.link = ${link})`;
/** 同じ人の、同じ決まり・同じ動画の、記録と申請。 */
export const sameRun = ({ account, ...run }: Run & { readonly account: string }): string => theirs(account, same(run));
/** そのうち、本人が出したもの（ほかの場所から読んで載せた記録と、直す申請を、除く）。 */
export const ownRun = ({ account, ...run }: Run & { readonly account: string }): string =>
  `SELECT o.kind, o.id FROM (${theirs(account, same(run))}) AS o WHERE NOT EXISTS (SELECT 1 FROM records AS x WHERE x.id = o.id AND (o.kind = 'request' OR x.source IS NOT NULL))`;

/**
 * 読んで載せた記録（records の `placed_as`）の、出した人（席 0）を決める文（DK-0166）：載せたときの走者が、アカウントに結び付いていれば、その人の走者、
 * いなければ、載せたときの走者。書く所は、どれも、この2つを使う。
 * - `SEATED`：載せたときの走者（`p`）につなげて引く、出した人の番号。`seatedOf` は、その引き方。
 * - `reseating`：`runners`（番号を返す問い合わせ）の走者が載せた記録の席 0 を、いまの結び付きに合わせる。もう合っている行は、書き換えない。
 */
export const SEATED = `COALESCE(o.id, p.id)`;
export const seatedOf = (runner: string): string => `runners AS p ON p.id = ${runner} LEFT JOIN runners AS o ON o.account_id = p.linked_to`;
export const reseating = (runners: string): string =>
  `UPDATE record_runners SET runner_id = b.runner FROM (SELECT r.id, ${SEATED} AS runner FROM records AS r JOIN ${seatedOf('r.placed_as')} WHERE r.placed_as IN (${runners})) AS b WHERE record_runners.record_id = b.id AND record_runners.seat = 0 AND record_runners.runner_id <> b.runner`;

/**
 * `from` で引いた記録（行 `r`）のどれを掲載した・見せた時刻よりも、前にならない時刻（記録が無ければ、0）。走者への操作（結び付ける・名前を直す）の時刻は、
 * これより前にしない：前の時点に戻したあとの当て直しは、その操作より後に掲載した・見せた記録には、触らない（recovery/records.ts）。
 */
export const sinceShown = (from: string): string => `(SELECT COALESCE(MAX(MAX(r.published_at, COALESCE(r.shown_at, -1) + 1)), 0) ${from})`;

/** 待っている申請が（`except` のほかに）、`bytes` を足しても、上限を越えない。 */
export const room = ({ account, bytes, except }: Readonly<Record<'account' | 'bytes' | 'except', string>>): string =>
  `(SELECT COUNT(*) < ${WAITING_MAX} AND COALESCE(SUM(t.bytes), 0) + ${bytes} <= ${WAITING_BYTES} FROM record_requests AS t WHERE t.account_id = ${account} AND t.declined_at IS NULL AND t.id <> ${except})`;

/** 1日1投稿を効かせていて（表 `daily_limit` に、行がある。daily.ts）、その人が、`today` の分を、もう申請してある。 */
export const postedOn = ({ account, today }: Readonly<Record<'account' | 'today', string>>): string =>
  `(EXISTS (SELECT 1 FROM daily_limit) AND EXISTS (SELECT 1 FROM runners AS n WHERE n.account_id = ${account} AND n.sent_on >= ${today}))`;

/** ルート（JSON。無ければ NULL）の番号が、その人のものか、まだだれも使っていない。もう公開した版なら、同じルートの、同じ中身。 */
export const routeFree = (route: string, account: string): string =>
  `NOT EXISTS (SELECT 1 FROM public_route_ids AS i WHERE i.id IN (${route} ->> '$.route.id', ${route} ->> '$.version.id') AND NOT EXISTS (SELECT 1 FROM runners AS n WHERE n.id = i.runner_id AND n.account_id = ${account})) AND NOT EXISTS (SELECT 1 FROM public_route_versions AS v WHERE v.id = ${route} ->> '$.version.id' AND (v.route_id <> ${route} ->> '$.route.id' OR v.stops <> ${route} -> '$.version.stops'))`;

/**
 * ルートを公開する文（番号を使ったこと・見出し・版）。`source` は、`route`（JSON）と `account_id` の列を、1行か、0行、返す問い合わせ。
 * もうある番号・見出し・版は、変えない（見出しが効くのは、はじめて公開するときだけ）。`routeFree` を、同じ取引の中で確かめて使う。
 */
export const publishRoute = (source: string, now: string): readonly string[] => [
  `INSERT INTO public_route_ids (id, runner_id) SELECT j.value, n.id FROM (${source}) AS f JOIN runners AS n ON n.account_id = f.account_id JOIN json_each(json_array(f.route ->> '$.route.id', f.route ->> '$.version.id')) AS j WHERE TRUE ON CONFLICT (id) DO NOTHING`,
  `INSERT INTO public_routes (id, runner_id, name, reuse) SELECT f.route ->> '$.route.id', n.id, f.route ->> '$.route.name', f.route ->> '$.route.reuse' FROM (${source}) AS f JOIN runners AS n ON n.account_id = f.account_id WHERE TRUE ON CONFLICT (id) DO NOTHING`,
  `INSERT INTO public_route_versions (id, route_id, stops, published_at) SELECT f.route ->> '$.version.id', f.route ->> '$.route.id', f.route -> '$.version.stops', ${now} FROM (${source}) AS f WHERE TRUE ON CONFLICT (id) DO NOTHING`,
];

/** 添えたルートを、置く形（JSON）にする。 */
export const routeText = (sent: SentRoute | null): string | null => (sent === null ? null : JSON.stringify(sent));
