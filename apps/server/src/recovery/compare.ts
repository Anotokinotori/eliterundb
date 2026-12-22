// 共有のデータの、2つの時点の姿を比べる（DK-0088）。戻す前の写しから、足し直す人を選ぶ所と、戻して変わったものの一覧。
// ここは、何も読まない・書かない（姿は、backup-format.ts の形で、受け取る）。
import type { SharedCopy } from './backup-format.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 足し直す人（reapply.ts）：アカウントの番号・Discord の番号・作った時刻。`name` は、申請に置く、ユーザー名（申請を置かない人は、null）。
 * `admitted`：入室していたか（申請を置く訳が、入室していたことだけの人。あとで取り消していれば、置かない）。
 */
export type Person = { readonly id: string; readonly discordId: string; readonly createdAt: number; readonly name: string | null; readonly appliedAt: number; readonly admitted: boolean };

type Row = Record<string, unknown>;
const rowsIn = (copy: SharedCopy, name: string): readonly Row[] => copy.tables.find((table) => table.name === name)?.rows ?? [];
const numberOr = (value: unknown, other: number): number => (typeof value === 'number' ? value : other);

/**
 * 足し直す人を選ぶ：写し（戻す前の姿）の中で、戻した先（`after`）より後に、出来た・入室した・申請したアカウント。
 * 時計のずれの分だけ、1日前から選ぶ（戻したあとにも、いる人は、足す側が、変えない）。
 * 申請を置くのは、写しで、申請のある人（その中身のまま）と、入室していた人（通すと、申請は消えるので、ユーザー名は、空）。
 */
export function peopleOf(copy: SharedCopy, after: number): readonly Person[] {
  const applied = new Map(rowsIn(copy, 'applications').map((row) => [row['account_id'], row]));
  const since = after - DAY_MS;
  return rowsIn(copy, 'accounts').flatMap((row) => {
    const application = applied.get(row['id']);
    const admittedAt = row['admitted_at'];
    const admitted = typeof admittedAt === 'number';
    const createdAt = numberOr(row['created_at'], 0);
    const appliedAt = numberOr(application?.['applied_at'], numberOr(admittedAt, createdAt));
    if (Math.max(createdAt, numberOr(admittedAt, 0), application === undefined ? 0 : appliedAt) <= since) return [];
    const name = application === undefined ? (admitted ? '' : null) : String(application['discord_name']);
    return [{ id: String(row['id']), discordId: String(row['discord_id']), createdAt, name, appliedAt, admitted: application === undefined && admitted }];
  });
}

/** 一覧の1つ。アカウントの無い相手（止め・声をかけた人）は、`accountId` が null。 */
export type Who = { readonly accountId: string | null; readonly discordId: string | null };
/** 前には、あって、今は、無いもの（`gone`）と、前には、無くて、今は、あるもの（`back`）。それぞれ `WHO_MAX` 件までと、全部の数。 */
export type Change = { readonly gone: readonly Who[]; readonly goneTotal: number; readonly back: readonly Who[]; readonly backTotal: number };
export type Differences = {
  /** アカウント。 */
  readonly accounts: Change;
  /** 入室している人。 */
  readonly members: Change;
  readonly applications: Change;
  readonly invitations: Change;
  /** 利用の停止（期限の過ぎたものは、数えない）。 */
  readonly suspensions: Change;
  /** 退会の予約。 */
  readonly withdrawals: Change;
  /** 前にはあって、今は無い、操作の履歴の数。 */
  readonly logGone: number;
};

/** 一覧1つに並べる数の上限。 */
export const WHO_MAX = 200;

/** 前の姿（`before`）と、今の姿の違い。 */
export function differencesOf(before: SharedCopy, now: SharedCopy, at: number): Differences {
  const discordOf = new Map([...rowsIn(before, 'accounts'), ...rowsIn(now, 'accounts')].map((row) => [row['id'], String(row['discord_id'])]));
  const change = (name: string, key: string, keep: (row: Row) => boolean = () => true): Change => {
    const [had, has] = [before, now].map((copy) => new Set(rowsIn(copy, name).filter(keep).map((row) => String(row[key])))) as [Set<string>, Set<string>];
    const who = (id: string): Who => (key === 'discord_id' ? { accountId: null, discordId: id } : { accountId: id, discordId: discordOf.get(id) ?? null });
    const [gone, back] = [[...had].filter((id) => !has.has(id)), [...has].filter((id) => !had.has(id))];
    return { gone: gone.slice(0, WHO_MAX).map(who), goneTotal: gone.length, back: back.slice(0, WHO_MAX).map(who), backTotal: back.length };
  };
  // 履歴の番号は、戻したあとに、続きから付くので、番号だけでは、同じ行か分からない。
  const line = (row: Row): string => JSON.stringify([row['id'], row['at'], row['action']]);
  const logged = new Set(rowsIn(now, 'admin_log').map(line));
  return {
    accounts: change('accounts', 'id'),
    members: change('accounts', 'id', (row) => row['admitted_at'] !== null),
    applications: change('applications', 'account_id'),
    invitations: change('invitations', 'discord_id'),
    suspensions: change('suspensions', 'discord_id', (row) => row['ends_at'] === null || numberOr(row['ends_at'], 0) > at),
    withdrawals: change('withdrawals', 'account_id'),
    logGone: rowsIn(before, 'admin_log').filter((row) => !logged.has(line(row))).length,
  };
}
