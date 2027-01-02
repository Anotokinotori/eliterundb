// 記録・利用者の画面の、様子の言葉・手元の並び（DK-0226〜）。
import type { RecordRules } from '@eliterundb/domain';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { clockOf, dayWord } from './log-words.ts';
import { dateWord, rulesWord, type Whole } from './request-words.ts';

type Runners = ApiClient['api']['admin']['runners'];
/** 1人の記録の、1つの分けの一覧。 */
export type Ones = Exclude<OkBody<Awaited<ReturnType<Runners['records']['$get']>>>, { refused: unknown }>;
export type One = Ones['records'][number];
export type HiddenRunners = OkBody<Awaited<ReturnType<Runners['hidden']['$get']>>>;

/** 「1月3日（日） 14:05」。今年でなければ、年も。 */
export const momentWord = (at: number) => `${dayWord(at)} ${clockOf(at)}`;

// ---- 様子 ----
export const STATES = ['shown', 'hidden', 'dropped'] as const;
export type State = (typeof STATES)[number];
export const STATE_NAMES: Record<State, string> = { shown: '載っている', hidden: '隠してある', dropped: '取り下げてある' };
type Seen = Pick<One, 'hidden' | 'dropped'>;
export const stateOf = ({ hidden, dropped }: Seen): State => (dropped !== null ? 'dropped' : hidden ? 'hidden' : 'shown');
/** 1件の様子を、大きく言う1行。 */
export const stateWord = (one: Seen) => ({ shown: '載っています', hidden: '隠してあります', dropped: one.hidden ? '取り下げてあり、隠してもあります' : '本人が、取り下げてあります' })[stateOf(one)];

/** 見せる前に、言うこと。前の時点に戻したあと、管理者が直す前の姿に、戻っていることがある。null は、控えが読めず、分からない。 */
export function risksOf({ outdated, nameOutdated }: Pick<Whole, 'outdated' | 'nameOutdated'>): string[] {
  const said = (is: boolean | null, yes: string, unsure: string) => (is === false ? [] : [is === null ? unsure : yes]);
  return [
    ...said(outdated, '中身が、管理者が直す前のものに、戻っています。見せると、直す前の中身が、みんなに見えます。', '中身が、管理者が直す前のものに戻っているかは、分かりません。'),
    ...said(nameOutdated, '名前が、管理者が直す前のものに、戻っています。先に、名前を直してください。', '名前が、管理者が直す前のものに戻っているかは、分かりません。'),
  ];
}

/** 部門・走った日・動画。 */
export const factsOf = ({ rules, date, video }: { readonly rules: RecordRules; readonly date: string | null; readonly video: { readonly kind: 'link' } | { readonly kind: 'youtube'; readonly id: string } }) =>
  [rulesWord(rules), date === null ? '走った日は、分からない' : `${dateWord(date)}に走った`, video.kind === 'youtube' ? `動画 ${video.id}` : '動画は、YouTube でない'].join('・');

// ---- 1人の並び ----
export type Answer = Ones | { readonly refused: 'gone' };
const older = (one: One, last: One) => one.publishedAt < last.publishedAt || (one.publishedAt === last.publishedAt && one.id < last.id);
/** 読み直した1枚めに、手元の続きをつなぐ（続きの1件を開いて、戻っても、消えない）。 */
export function joined<A extends Answer>(was: A, next: A): A {
  if ('refused' in was || 'refused' in next) return next;
  const last = next.records.at(-1);
  if (next.next === null || last === undefined) return next;
  const tail = was.records.filter((one) => older(one, last));
  return { ...next, records: [...next.records, ...tail], next: tail.length > 0 && was.next !== null ? was.next : next.next };
}
/** 続きの1枚を、足す。 */
export function longer(was: Ones, more: Ones): Ones {
  const got = new Set(more.records.map(({ id }) => id));
  return { ...more, records: [...was.records.filter(({ id }) => !got.has(id)), ...more.records].sort((a, b) => (older(a, b) ? 1 : -1)) };
}

/** この画面で、済んだこと。ほかの面の、手元の分にも映す。 */
export type Did =
  | { readonly what: 'hidden'; readonly id: string; readonly hidden: boolean }
  | { readonly what: 'erased'; readonly id: string }
  | { readonly what: 'all-hidden'; readonly runner: string }
  | { readonly what: 'named'; readonly runner: string; readonly name: { readonly ja: string; readonly romaji: string } };

/** 済んだことを、1人の並びに映す。隠した行・見せた行は、外さない（すぐ下の行が、押したばかりの所へ、上がってこない）。at：いま。 */
export function applied<A extends Answer>(was: A, did: Did, at: number): A {
  if ('refused' in was) return was;
  if (did.what === 'named') return did.runner === was.runner.id ? { ...was, runner: { ...was.runner, name: did.name } } : was;
  const one = did.what === 'all-hidden' ? undefined : was.records.find(({ id }) => id === did.id);
  if (one === undefined || did.what === 'all-hidden') return was;
  const now = did.what === 'erased' ? null : { ...one, hidden: did.hidden, hiddenAt: did.hidden ? at : null };
  const totals = { ...was.totals };
  totals[stateOf(one)] -= 1;
  if (now !== null) totals[stateOf(now)] += 1;
  return { ...was, totals, records: was.records.flatMap((it) => (it !== one ? [it] : now === null ? [] : [now])) };
}
