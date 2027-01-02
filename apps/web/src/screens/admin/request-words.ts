// 記録の申請の、画面に出す言葉と、直す申請の、前と後の違い。
import { type Catalog, type RecordContent, type RecordRules, recordSummary, splitContent } from '@eliterundb/domain';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { rulesName } from '../../game/category-name.ts';
import { refinementMark, SAYS } from '../../game/labels.ts';
import { fullName, weaponName } from '../../game/names.ts';
import { timeText } from '../../ui/time-text.ts';

type Records = ApiClient['api']['admin']['records'];
/** 確認待ちの一覧の1枚と、その1行。 */
export type Waiting = OkBody<Awaited<ReturnType<Records['waiting']['$get']>>>;
export type Asked = Waiting['waiting'][number];
/** 1件の全部。 */
export type Whole = Exclude<OkBody<Awaited<ReturnType<Records['one']['$get']>>>, { refused: unknown }>;
/** 一覧でも、1件の全部でも、同じ形で出す分。 */
export type Outline = Pick<Asked, 'summary' | 'description' | 'link'>;

const after = (one: Asked, last: Asked) => one.askedAt > last.askedAt || (one.askedAt === last.askedAt && one.id > last.id);
/** 読み直した1枚めに、手元の続きをつなぐ（続きにある1件を開いているあいだに読み直しても、消えない）。 */
export function rejoined(was: Waiting, next: Waiting): Waiting {
  const last = next.waiting.at(-1);
  if (next.next === null || last === undefined) return next;
  const tail = was.waiting.filter((one) => after(one, last));
  return { ...next, waiting: [...next.waiting, ...tail], next: tail.length > 0 && was.next !== null ? was.next : next.next };
}
/** 続きの1枚を、足す。 */
export function longer(was: Waiting, more: Waiting): Waiting {
  const got = new Set(more.waiting.map(({ id }) => id));
  return { ...more, waiting: [...was.waiting.filter(({ id }) => !got.has(id)), ...more.waiting].sort((a, b) => (after(a, b) ? 1 : -1)) };
}
/** 読み直した1枚めが、この1件の所まで届いているか（届いていて、無ければ、もう待っていない）。 */
export const reaches = ({ waiting, next }: Waiting, one: Asked) => next === null || waiting.some((other) => !after(one, other));

type Content = NonNullable<Whole['request']>['content'];
/** 全部の中身から、一覧と同じ形を作る。 */
export function outlineOf(content: Content): Outline {
  const parts = splitContent(content as RecordContent);
  return { summary: recordSummary(parts) as Outline['summary'], description: parts.description, link: parts.link };
}

export const exact = (ms: number) => {
  const { main, rest } = timeText(ms, 2);
  return main + rest;
};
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
/** 編成の違い。人数が同じなら、替わった人だけを、1人ずつ。 */
function team(was: readonly string[] | null, now: readonly string[] | null): Change[] {
  if (was === null || now === null || was.length !== now.length) return [{ what: '編成', was: was?.join('\n') ?? UNKNOWN, now: now?.join('\n') ?? UNKNOWN }];
  return was.map((one, i) => ({ what: `編成の${i + 1}人め`, was: one, now: now[i] ?? UNKNOWN }));
}
/** 違う所だけを、前と後で。中身を出さないものは、直したことだけを言う。 */
export function changesOf(catalog: Catalog, was: Content, now: Content): Change[] {
  const [a, b] = [splitContent(was as RecordContent), splitContent(now as RecordContent)];
  const member = ({ character, constellation, weapon }: NonNullable<typeof a.core.team>[number]) =>
    `${fullName(catalog, character)} ${constellation ?? '?'}${SAYS.constellation}・${weapon === null ? UNKNOWN : `${weaponName(catalog, weapon.weapon)} ${refinementMark(weapon.refinement ?? '?')}`}`;
  const startOf = ({ video }: typeof a.core) => (video.kind === 'youtube' && video.startMs !== null ? exact(video.startMs) : UNKNOWN);
  const said = (what: string, get: (parts: typeof a) => string): Change => ({ what, was: get(a), now: get(b) });
  const hidden = (what: string, get: (parts: typeof a) => unknown): Change => {
    const [x, y] = [get(a), get(b)];
    if (JSON.stringify(x) === JSON.stringify(y)) return { what, was: '', now: '' };
    return x === null ? { what, was: NONE, now: 'あり' } : y === null ? { what, was: 'あり', now: NONE } : { what, was: REWRITTEN[0], now: REWRITTEN[1] };
  };
  const video = (parts: typeof a) => videoWord({ summary: recordSummary(parts) as Outline['summary'], description: null, link: parts.link });
  return [
    said('タイム', ({ core }) => exact(core.totalMs)),
    said('動画', video),
    said('動画の中の、始まり', ({ core }) => startOf(core)),
    said('部門', ({ core }) => rulesWord(core.rules)),
    said('走った日', ({ core }) => (core.date === null ? UNKNOWN : dateWord(core.date))),
    said('ゲームの版', ({ core }) => core.gameVersion ?? UNKNOWN),
    ...team(a.core.team?.map(member) ?? null, b.core.team?.map(member) ?? null),
    said('説明', ({ description }) => description ?? NONE),
    said('ロード除外', ({ extras }) => (extras.loadExcludedMs === null ? NONE : exact(extras.loadExcludedMs))),
    hidden('区切り', ({ extras }) => extras.splits),
    hidden('ルート', ({ extras }) => extras.route),
    hidden('鶴観の配置', ({ extras }) => extras.tsurumi),
    hidden('聖遺物など', ({ extras }) => extras.build),
  ].filter((one) => one.was !== one.now);
}
