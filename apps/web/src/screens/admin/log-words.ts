// 操作の履歴の言葉（DK-0075・DK-0216）。サーバーに残る名前を、ここの1か所で、言葉にする。
import type { AdminAction, NoticeKind } from '@eliterundb/api-contract';
import type { CatalogKind, CostClass } from '@eliterundb/domain';
import { dueWord, whenWord } from '../../frame/band-words.ts';
import { nameOf } from './stop-words.ts';

/** 履歴の1行（サーバーの答えのまま）。 */
export type LogEntry = {
  readonly id: number;
  readonly at: number;
  readonly actor: string;
  readonly action: string;
  readonly accountId: string | null;
  readonly discordId: string | null;
  readonly endsAt: number | null;
  readonly subject: string | null;
};
/** 履歴の、手元にある分（新しい順）。more：これより古い行が、まだある。 */
export type Log = { readonly entries: readonly LogEntry[]; readonly more: boolean };

/** 何をしたか。「頼んだ」：その人の入れ物へ命じたことだけが残る。変わったかは、この行からは分からない。 */
export const ACTIONS: Record<AdminAction, string> = {
  grant: '入室を許可した',
  refuse: '入室の申請を見送った',
  revoke: '入室の許可を取り消した',
  invite: '声をかけた人の控えに足した',
  uninvite: '声をかけた人の控えから消した',
  suspend: '利用を止めた',
  lift: '利用の停止を外した',
  'sign-out': 'ログインを切った',
  'device-unlink': 'つないだ端末を外すように頼んだ',
  'copy-erase': 'サーバーの写しを消す予約を頼んだ',
  'copy-keep': 'サーバーの写しを消す予約の取り消しを頼んだ',
  'sync-hold': '同期を止めるように頼んだ',
  'sync-release': '同期を戻すように頼んだ',
  'withdrawal-cancel': '退会の予約を取り消した',
  'recovery-apply': '前の時点に戻したあとの、当て直しをした',
  'recovery-restore': '共有のデータを、写しから戻した',
  'copy-restore': '写しを前の時点に戻すように頼んだ',
  'catalog-approve': '表に載せるのを承認した',
  'catalog-decline': '表に載せるのを断った',
  'catalog-withdraw': '表の承認を取り消した',
  'catalog-cost': '金数の分けを替えた',
  'map-kinds': '敵の種類の分けを決めた',
  'record-approve': '記録の申請を承認した',
  'record-decline': '記録の申請を断った',
  'record-amend': '記録の申請の中身を直した',
  'record-fix': '載っている記録を直した',
  'record-hide': '記録を隠した',
  'record-show': '記録をまた見せた',
  'record-erase': '記録を消した',
  'runner-hide': '走者の記録をまとめて隠した',
  'runner-rename': '走者の名前を直した',
  'post-limit-on': '1日1投稿を効かせた',
  'post-limit-off': '1日1投稿を外した',
  'record-place': '記録を代わりに載せた',
  'seat-erase': '代わりに作った席を消した',
  'number-detach': 'Discord の番号を外した',
  'number-attach': 'Discord の番号を付けた',
  'site-stop': '止めた',
  'site-resume': '戻した',
  'notice-set': '全体への知らせを出した',
  'notice-clear': '全体への知らせを消した',
  'src-place': 'speedrun.com の記録を載せた',
  'src-seen': 'speedrun.com の走りを、ここまで見た',
  'runner-link': 'speedrun.com の走者を結び付けた',
  'runner-part': 'speedrun.com の走者を外した',
};
/** 何をしたか。いまの版に無い名前（前や、先の版の行）は、そのまま出す。 */
export const actionOf = (action: string) => (Object.hasOwn(ACTIONS, action) ? ACTIONS[action as AdminAction] : action);

export const NOTICE_NAMES: Record<NoticeKind, string> = { accident: '事故', closing: '終わる予定' };
export const KIND_NAMES: Record<CatalogKind, string> = { character: 'キャラ', weapon: '武器', artifactSet: '聖遺物のセット' };
const COSTS: Record<CostClass, string> = { limited5: '限定の★5', standard5: '恒常の★5', other: 'そのほか' };
const wordIn = (words: Readonly<Record<string, string>>, name: string) => (Object.hasOwn(words, name) ? words[name] : undefined) ?? name;

/** 相手の1つ。code：写し取る番号。 */
export type Target = { readonly word?: string; readonly code?: string };
/** 相手が Discord の番号の操作：番号は、残す長さを過ぎると、消える。 */
const NUMBERED: readonly string[] = ['invite', 'uninvite', 'suspend', 'lift', 'number-detach', 'number-attach'] satisfies readonly AdminAction[];

/** 相手。無い操作（1日1投稿など）なら、空。 */
export function targetsOf({ action, accountId, discordId, endsAt, subject }: LogEntry): readonly Target[] {
  const out: Target[] = [];
  if (subject !== null) out.push(subjectOf(action, subject));
  if (accountId !== null) out.push({ word: 'アカウント', code: accountId });
  if (discordId !== null) out.push({ word: 'Discord', code: discordId });
  else if (NUMBERED.includes(action)) out.push({ word: 'Discord の番号は、もう消してあります' });
  if (action === 'suspend') out.push({ word: endsAt === null ? '期限なし' : `${dayWord(endsAt)} ${clockOf(endsAt)} まで` });
  return out;
}
function subjectOf(action: string, subject: string): Target {
  if (action === 'site-stop' || action === 'site-resume') return { word: nameOf(subject) };
  if (action.startsWith('notice-')) return { word: wordIn(NOTICE_NAMES, subject) };
  if (action === 'map-kinds') return { word: `${subject}回め` };
  const [head = '', body = '', cost] = subject.split(':');
  if (body === '') return { code: subject };
  if (head === 'record') return { word: '記録', code: body };
  if (head === 'runner') return { word: '走者', code: body };
  if (head === 'src') return { word: `${whenWord(Number(body))} の分まで` };
  return { word: `${wordIn(KIND_NAMES, head)}${cost === undefined ? '' : `（${wordIn(COSTS, cost)}）`}`, code: body };
}

/** 見出しの日：「1月3日（日）」。今年でなければ、年も。 */
export function dayWord(at: number, now = Date.now()): string {
  const year = new Date(at).getFullYear();
  return year === new Date(now).getFullYear() ? dueWord(at) : `${year}年${dueWord(at)}`;
}
/** 「14:05」。 */
export const clockOf = (at: number) => whenWord(at).split(' ')[1] ?? '';

/** 日ごとに分ける（見ている人の時計の、0時で）。日は新しい順、日の中はサーバーの順。0時をまたいで、行の番号と時刻が逆のこともある（2つの操作が重なったとき）ので、並びの切れ目では分けない。 */
export function byDay(entries: readonly LogEntry[], now = Date.now()): readonly { readonly day: string; readonly entries: readonly LogEntry[] }[] {
  const days = new Map<string, [LogEntry, ...LogEntry[]]>();
  for (const entry of entries) {
    const day = dayWord(entry.at, now);
    const its = days.get(day);
    if (its) its.push(entry);
    else days.set(day, [entry]);
  }
  return [...days].map(([day, its]) => ({ day, entries: its })).toSorted((a, b) => b.entries[0].at - a.entries[0].at);
}

/** はじめの1枚を、読み直した。手元のいちばん新しい行が、その中にあれば、前に読み足した分へつなぐ。無ければ（1枚より多く増えた）、あいだが抜けるので、はじめから。 */
export function joined(was: Log, page: Log): Log {
  const top = was.entries[0];
  if (top === undefined || !page.entries.some(({ id }) => id === top.id)) return page;
  const end = page.entries.at(-1)?.id ?? 0;
  const older = was.entries.filter(({ id }) => id < end);
  return older.length === 0 ? page : { entries: [...page.entries, ...older], more: was.more };
}
/** before より古い1枚を、足す。待つあいだに、手元の終わりが替わっていたら、足さない（あいだが抜ける）。 */
export const longer = (was: Log, before: number, page: Log): Log => (was.entries.at(-1)?.id === before ? { entries: [...was.entries, ...page.entries], more: page.more } : was);
