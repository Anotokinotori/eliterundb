// 記録の申請の、画面に出す言葉と、直す申請の、前と後の違い。
import { type Catalog, type RecordContent, type RecordRules, recordSummary, splitContent } from '@eliterundb/domain';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { rulesName } from '../../game/category-name.ts';
import { refinementMark, SAYS } from '../../game/labels.ts';
import { fullName, weaponName } from '../../game/names.ts';
import { timeText } from '../../ui/time-text.ts';

type Records = ApiClient['api']['admin']['records'];
type Page = OkBody<Awaited<ReturnType<Records['waiting']['$get']>>>;
/** 確認待ちの一覧の1行。past：いまの全部の数を答えた一覧には、無かった行（数に、入っているとは限らない）。 */
export type Asked = Page['waiting'][number] & { readonly past?: true };
/** 確認待ちの一覧。 */
export type Waiting = Omit<Page, 'waiting'> & { readonly waiting: readonly Asked[] };
/** 1件の全部。 */
export type Whole = Exclude<OkBody<Awaited<ReturnType<Records['one']['$get']>>>, { refused: unknown }>;
/** 一覧でも、1件の全部でも、同じ形で出す分。 */
export type Outline = Pick<Asked, 'summary' | 'description' | 'link'>;

const after = (one: Asked, last: Asked) => one.askedAt > last.askedAt || (one.askedAt === last.askedAt && one.id > last.id);
/** 読み直した1枚めに、手元の続きをつなぐ（続きにある1件を開いているあいだに読み直しても、消えない）。 */
export function rejoined(was: Waiting, next: Waiting): Waiting {
  const last = next.waiting.at(-1);
  if (next.next === null || last === undefined) return next;
  const tail = was.waiting.filter((one) => after(one, last)).map((one): Asked => ({ ...one, past: true }));
  return { ...next, waiting: [...next.waiting, ...tail], next: tail.length > 0 && was.next !== null ? was.next : next.next };
}
/** 続きの1枚を、足す。全部の数は、この1枚の答えになるので、もう読んであった行は past。 */
export function longer(was: Waiting, more: Waiting): Waiting {
  const got = new Set(more.waiting.map(({ id }) => id));
  return { ...more, waiting: [...was.waiting.filter(({ id }) => !got.has(id)).map((one): Asked => ({ ...one, past: true })), ...more.waiting].sort((a, b) => (after(a, b) ? 1 : -1)) };
}
export const isIn = ({ waiting }: Waiting, { id }: Pick<Asked, 'id'>) => waiting.some((one) => one.id === id);
/** いまの全部の数に、確かに入っているか。 */
export const isCounted = ({ waiting }: Waiting, { id }: Pick<Asked, 'id'>) => waiting.some((one) => one.id === id && !one.past);

type Content = NonNullable<Whole['request']>['content'];
/** 全部の中身から、一覧と同じ形を作る。 */
export function outlineOf(content: Content): Outline {
  const parts = splitContent(content as RecordContent);
  return { summary: recordSummary(parts) as Outline['summary'], description: parts.description, link: parts.link };
}
/** もう待っていないか（取り下げた・承認した・断った）。 */
export const isDone = ({ request }: Whole) => request === null || request.declined !== null;
/** 1件の全部のほうが新しければ（出し直された）、一覧の1行も、それに合わせる。 */
export function renewed(one: Asked, whole: Whole | null): Asked {
  const request = whole?.request ?? null;
  return whole === null || request === null || request.revision <= one.revision ? one : { ...one, ...outlineOf(request.content), revision: request.revision, askedAt: request.askedAt, owner: whole.owner ?? one.owner, sameVideo: whole.sameVideo.length > 0 };
}

export const exact = (ms: number) => {
  const { main, rest } = timeText(ms, 2);
  return main + rest;
};
/** 1/1000 秒まで。 */
const finest = (ms: number) => `${timeText(ms).main}.${String(ms % 1000).padStart(3, '0')}`;
export const dateWord = (date: string) => {
  const [year, month, day] = date.split('-').map(Number);
  return `${year}年${month}月${day}日`;
};
const UNKNOWN = '分からない';
/** 部門と人数と、添えた決まり。 */
export function rulesWord(rules: RecordRules): string {
  const more = rules.kind === 'legacy' ? [] : [rules.tools && { restricted: 'ツール禁止', unrestricted: 'ツールあり' }[rules.tools], rules.blessing === null ? null : rules.blessing ? '加護あり' : '加護なし'];
  return [rulesName(rules), ...more.filter(Boolean)].join('・');
}
/** 中身を出さず、あることと数だけを言うもの。 */
export function extrasOf({ timing, loadExcludedMs, route, tsurumi, team }: Content, sentRoute: boolean): string[] {
  const built = team?.some(({ artifacts, stats }) => artifacts !== null || stats !== null) ?? false;
  return [timing.kind === 'splits' && `区切り ${timing.splits.length}個`, loadExcludedMs !== null && `ロード除外 ${exact(loadExcludedMs)}`, (route !== null || sentRoute) && 'ルート', tsurumi !== null && '鶴観の配置', built && '聖遺物など'].filter((word) => word !== false);
}

const videoWord = ({ summary, link }: Outline) => (summary.video.kind === 'youtube' ? `https://youtu.be/${summary.video.id}` : (link ?? UNKNOWN));
/** 同じ動画か（始まりの位置だけの違いは、同じ）。 */
export const sameFilm = (a: Outline, b: Outline) => videoWord(a) === videoWord(b);

/** 直す申請の、違う所1つ。 */
export type Change = { readonly what: string; readonly was: string; readonly now: string };
const NONE = 'なし';
const REWRITTEN = ['前の中身', '直した中身'] as const;
/** 違う所だけを、前と後で。中身を出さないものは、直したことだけを言う。違うのに、同じ字になるものは、細かい桁まで出すか、直したことだけを言う。 */
export function changesOf(catalog: Catalog, was: Content, now: Content): Change[] {
  const [a, b] = [splitContent(was as RecordContent), splitContent(now as RecordContent)];
  type Parts = typeof a;
  const member = ({ character, constellation, weapon }: NonNullable<Parts['core']['team']>[number]) =>
    `${fullName(catalog, character)} ${constellation ?? '?'}${SAYS.constellation}・${weapon === null ? UNKNOWN : `${weaponName(catalog, weapon.weapon)} ${refinementMark(weapon.refinement ?? '?')}`}`;
  /** get：くらべる物。ways：その字の書き方。前と後が違う字になる、はじめの1つを使う。 */
  const said = <T>(what: string, get: (parts: Parts) => T, ...ways: readonly ((it: T) => string)[]): Change[] => {
    const [x, y] = [get(a), get(b)];
    if (JSON.stringify(x) === JSON.stringify(y)) return [];
    const way = ways.find((write) => write(x) !== write(y));
    return [{ what, was: way?.(x) ?? REWRITTEN[0], now: way?.(y) ?? REWRITTEN[1] }];
  };
  const or = <T>(none: string, write: (it: T) => string) => (it: T | null) => (it === null ? none : write(it));
  const same = (word: string) => word;
  const hidden = (what: string, get: (parts: Parts) => unknown) => said(what, get, (it) => (it === null ? NONE : 'あり'));
  const teams = ({ core }: Parts) => core.team;
  const [x, y] = [teams(a), teams(b)];
  return [
    ...said('タイム', ({ core }) => core.totalMs, exact, finest),
    ...said('動画', ({ core, link }) => (core.video.kind === 'youtube' ? `https://youtu.be/${core.video.id}` : link), or(UNKNOWN, same)),
    ...said('動画の中の、始まり', ({ core }) => (core.video.kind === 'youtube' ? core.video.startMs : null), or(UNKNOWN, exact), or(UNKNOWN, finest)),
    ...said('部門', ({ core }) => core.rules, rulesWord),
    ...said('走った日', ({ core }) => core.date, or(UNKNOWN, dateWord)),
    ...said('ゲームの版', ({ core }) => core.gameVersion, or(UNKNOWN, same)),
    // 編成は、人数が同じなら、替わった人だけを、1人ずつ。
    ...(x === null || y === null || x.length !== y.length ? said('編成', teams, or(UNKNOWN, (all) => all.map(member).join('\n'))) : x.flatMap((_, i) => said(`編成の${i + 1}人め`, (parts) => teams(parts)?.[i] ?? null, or(UNKNOWN, member)))),
    ...said('説明', ({ description }) => description, or(NONE, same)),
    ...said('ロード除外', ({ extras }) => extras.loadExcludedMs, or(NONE, exact), or(NONE, finest)),
    ...hidden('区切り', ({ extras }) => extras.splits),
    ...hidden('ルート', ({ extras }) => extras.route),
    ...hidden('鶴観の配置', ({ extras }) => extras.tsurumi),
    ...hidden('聖遺物など', ({ extras }) => extras.build),
  ];
}
