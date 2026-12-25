// 共有のデータの、2つの時点の姿を比べる（DK-0092）。戻す前の写しから、足し直す人を選ぶ所と、戻して変わったものの一覧。
// ここは、何も読まない・書かない（姿は、backup-format.ts の形で、受け取る）。
import { recordSubject, runnerSubject } from '../admin/log.ts';
import { isDetached, numberIn } from '../login/accounts.ts';
import { sourceOf } from '../records/content.ts';
import { rowsIn, type SharedCopy } from './backup-format.ts';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 足し直す人（reapply.ts）：アカウントの番号・Discord の番号・作った時刻。`name` は、申請に置く、ユーザー名（申請を置かない人は、null）。
 * `admitted`：入室していたか（申請を置く訳が、入室していたことだけの人。あとで取り消していれば、置かない）。`reservedAt`：席（login/accounts.ts の
 * `seatOnly`）なら、その時刻。`renumberedAt`：管理者が、番号を最後に外したか、付けた時刻（無ければ、null。admin/numbers.ts）。
 */
export type Person = { readonly id: string; readonly discordId: string; readonly createdAt: number; readonly reservedAt: number | null; readonly renumberedAt: number | null; readonly name: string | null; readonly appliedAt: number; readonly admitted: boolean };

type Row = Record<string, unknown>;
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
    const [reservedAt, renumberedAt] = [row['reserved_at'], row['renumbered_at']].map((time) => (typeof time === 'number' ? time : null)) as [number | null, number | null];
    return [{ id: String(row['id']), discordId: String(row['discord_id']), createdAt, reservedAt, renumberedAt, name, appliedAt, admitted: application === undefined && admitted }];
  });
}

/** 写し（戻す前の姿）で、もう本人がログインしてある（席でない）アカウントの番号。戻した先で、まだ席のままなら、席でなくする。 */
export const settledIn = (copy: SharedCopy): readonly string[] => rowsIn(copy, 'accounts').flatMap((row) => (typeof row['reserved_at'] === 'number' ? [] : [String(row['id'])]));

/** 記録の番号から、出した人（席 0）のアカウントの番号を引く表。 */
export function ownersIn(copy: SharedCopy): ReadonlyMap<unknown, string> {
  const accounts = new Map(rowsIn(copy, 'runners').map((row) => [row['id'], row['account_id']]));
  return new Map(
    rowsIn(copy, 'record_runners').flatMap((row) => {
      const account = row['seat'] === 0 ? accounts.get(row['runner_id']) : null;
      return typeof account === 'string' ? [[row['record_id'], account] as const] : [];
    }),
  );
}

/** だれか（アカウントの無い走者も）が、席 0 につながっている記録の番号。 */
const seatedIn = (copy: SharedCopy): ReadonlySet<unknown> => new Set(rowsIn(copy, 'record_runners').flatMap((row) => (row['seat'] === 0 ? [row['record_id']] : [])));

/**
 * 一覧の1つ。アカウントの無い相手（止め・声をかけた人）は、`accountId` が null。公開する記録なら、記録の番号と、出した人（アカウントの無い走者の
 * 記録なら、null）。`run` は、speedrun.com から載せた記録の、もとの走りの番号（番号を指して、載せ直せる。records/src-place.ts）。
 * `runnerId` は、結び付いた、speedrun.com の走者の番号（`links` だけ）。
 */
export type Who = { readonly accountId: string | null; readonly discordId: string | null; readonly recordId?: string; readonly run?: string; readonly runnerId?: string };
/** 前には、あって、今は、無いもの（`gone`）と、前には、無くて、今は、あるもの（`back`）。それぞれ `WHO_MAX` 件までと、全部の数。 */
export type Change = { readonly gone: readonly Who[]; readonly goneTotal: number; readonly back: readonly Who[]; readonly backTotal: number };
/** Discord の番号が、前と違うアカウント。`before` は前の番号、`now` は今の番号（どちらも、外れていれば、null）。 */
export type Renumbered = { readonly accountId: string; readonly before: string | null; readonly now: string | null };
export type Differences = {
  /** アカウント。 */
  readonly accounts: Change;
  /** Discord の番号が変わったアカウント（消し始めたものは、数えない）。`WHO_MAX` 件までと、全部の数。 */
  readonly numbers: { readonly changed: readonly Renumbered[]; readonly total: number };
  /** 入室している人。 */
  readonly members: Change;
  readonly applications: Change;
  readonly invitations: Change;
  /** 利用の停止（期限の過ぎたものは、数えない）。 */
  readonly suspensions: Change;
  /** 退会の予約（消し始めたものは、数えない）。 */
  readonly withdrawals: Change;
  /** 公開する記録。取り下げてあったものと、出した人が、もういないものと、写しのあとに管理者が消したものは、無くなったものに数えない。だれにもつながらない行（見えず、時刻で動く処理が消す）は、数えない。 */
  readonly records: Change;
  /** 隠してある、公開する記録。`back`：前には出ていて、今は隠れているもの（中身が、承認した直しより前に戻ったので、隠したものも）。 */
  readonly hidden: Change;
  /** speedrun.com の走者の結び付き（相手は、結び付いた先のアカウント）。その先のアカウントが、もういないものは、無くなったものに数えない。`gone` は、管理者が、もう1度、結び付ける。 */
  readonly links: Change;
  /** 前にはあって、今は無い、操作の履歴の数。 */
  readonly logGone: number;
};

/** 一覧1つに並べる数の上限。 */
export const WHO_MAX = 200;

/**
 * 前の姿（`before`。`takenAt` に取った写し）と、今の姿の違い。`at` は、今。
 * 写しより後の、ふつうの操作は、数えない（この一覧は、開けたあとにも見る。写しが、事故の直前のものでないこともある）：写しより後に出来た行は、
 * 戻ってきたものではない。写しより後に、管理者が、入室を取り消した人・控えから外した人・消した記録・見せた記録・結び付けたか外した走者と、入室したか、番号を付けるか
 * 外して、控えの消えた人は、無くなったものではない。写しより後に、管理者が、外したか付けた番号は、変わったものではない。
 * 数えると、正しく切った人を、元に戻すかを、聞くことになる。
 */
export function differencesOf(before: SharedCopy, now: SharedCopy, { takenAt, at }: { readonly takenAt: number; readonly at: number }): Differences {
  const discordOf = new Map([...rowsIn(before, 'accounts'), ...rowsIn(now, 'accounts')].map((row) => [row['id'], numberIn(String(row['discord_id']))]));
  /** 写しより後に、管理者が、その操作をした相手（履歴で見る）。 */
  const undone = (action: string, key: string) => new Set(rowsIn(now, 'admin_log').filter((row) => row['action'] === action && numberOr(row['at'], 0) > takenAt).map((row) => String(row[key])));
  /** 今、入室している人の、Discord の番号（控えは、入室を許可すると、消える）。 */
  const admitted = rowsIn(now, 'accounts').filter((row) => row['admitted_at'] !== null).map((row) => String(row['discord_id']));
  /** `since`：行が出来た時刻の列。`keep`：数える行。`except`：無くなったものに、数えない相手。 */
  const change = (name: string, key: string, since: string, { keep = () => true, except }: { readonly keep?: (row: Row) => boolean; readonly except?: ReadonlySet<string> } = {}): Change => {
    const idsOf = (rows: readonly Row[]) => new Set(rows.map((row) => String(row[key])));
    const [had, rows] = [idsOf(rowsIn(before, name).filter(keep)), rowsIn(now, name).filter(keep)];
    const has = idsOf(rows);
    const who = (id: string): Who => (key === 'discord_id' ? { accountId: null, discordId: id } : { accountId: id, discordId: discordOf.get(id) ?? null });
    const gone = [...had].filter((id) => !has.has(id) && except?.has(id) !== true);
    const back = [...idsOf(rows.filter((row) => numberOr(row[since], 0) <= takenAt))].filter((id) => !had.has(id));
    return { gone: gone.slice(0, WHO_MAX).map(who), goneTotal: gone.length, back: back.slice(0, WHO_MAX).map(who), backTotal: back.length };
  };
  const owners = new Map([...ownersIn(before), ...ownersIn(now)]);
  const present = new Set(rowsIn(now, 'accounts').map((row) => row['id']));
  const [hadSeat, hasSeat] = [seatedIn(before), seatedIn(now)];
  // 出した人が、まだいるか、アカウントの無い走者の記録。
  const isMissed = ({ id }: Row): boolean => (owners.has(id) ? present.has(owners.get(id)) : hadSeat.has(id));
  const numbered = new Map(rowsIn(before, 'accounts').map((row) => [row['id'], String(row['discord_id'])]));
  const renumbered = rowsIn(now, 'accounts').flatMap((row): readonly Renumbered[] => {
    const [was, is] = [numbered.get(row['id']), String(row['discord_id'])];
    if (was === undefined || was === is || numberOr(row['renumbered_at'], 0) > takenAt || (numberIn(is) === null && !isDetached(is))) return [];
    return [{ accountId: String(row['id']), before: numberIn(was), now: numberIn(is) }];
  });
  const recordsOf = (rows: readonly Row[]): { readonly list: readonly Who[]; readonly total: number } => ({
    list: rows.slice(0, WHO_MAX).map(({ id, source }) => {
      const run = sourceOf(typeof source === 'string' ? source : null)?.id;
      return { accountId: owners.get(id) ?? null, discordId: discordOf.get(owners.get(id)) ?? null, recordId: String(id), ...(run === undefined ? {} : { run }) };
    }),
    total: rows.length,
  });
  const inRecords = (gone: readonly Row[], back: readonly Row[]): Change => {
    const [left, came] = [recordsOf(gone), recordsOf(back)];
    return { gone: left.list, goneTotal: left.total, back: came.list, backTotal: came.total };
  };
  const [hadRecords, hasRecords] = [before, now].map((copy) => new Map(rowsIn(copy, 'records').map((row) => [row['id'], row]))) as [Map<unknown, Row>, Map<unknown, Row>];
  const [erased, shown] = [undone('record-erase', 'subject'), undone('record-show', 'subject')];
  const isHidden = (row: Row | undefined): boolean => row !== undefined && row['hidden_at'] !== null;
  const relinked = new Set(['runner-link', 'runner-part'].flatMap((action) => [...undone(action, 'subject')]));
  const linksIn = (copy: SharedCopy) => new Map(rowsIn(copy, 'runners').flatMap((row) => (typeof row['linked_to'] === 'string' && !relinked.has(runnerSubject(String(row['id']))) ? [[String(row['id']), { to: row['linked_to'], at: numberOr(row['linked_at'], 0) }] as const] : [])));
  const [hadLinks, hasLinks] = [linksIn(before), linksIn(now)];
  const leftLinks = [...hadLinks].filter(([id, { to }]) => hasLinks.get(id)?.to !== to && present.has(to));
  const newLinks = [...hasLinks].filter(([id, { to, at: linkedAt }]) => hadLinks.get(id)?.to !== to && linkedAt <= takenAt);
  const linksOf = (links: typeof leftLinks): readonly Who[] => links.slice(0, WHO_MAX).map(([runnerId, { to }]) => ({ accountId: to, discordId: discordOf.get(to) ?? null, runnerId }));
  // 履歴の番号は、戻したあとに、続きから付くので、番号だけでは、同じ行か分からない。
  const line = (row: Row): string => JSON.stringify([row['id'], row['at'], row['action']]);
  const logged = new Set(rowsIn(now, 'admin_log').map(line));
  return {
    accounts: change('accounts', 'id', 'created_at'),
    numbers: { changed: renumbered.slice(0, WHO_MAX), total: renumbered.length },
    members: change('accounts', 'id', 'admitted_at', { keep: (row) => row['admitted_at'] !== null, except: undone('revoke', 'account_id') }),
    applications: change('applications', 'account_id', 'applied_at'),
    invitations: change('invitations', 'discord_id', 'invited_at', { except: new Set([...['uninvite', 'number-attach', 'number-detach'].flatMap((action) => [...undone(action, 'discord_id')]), ...admitted]) }),
    suspensions: change('suspensions', 'discord_id', 'suspended_at', { keep: (row) => row['ends_at'] === null || numberOr(row['ends_at'], 0) > at }),
    withdrawals: change('withdrawals', 'account_id', 'requested_at', { keep: (row) => (row['erasing_at'] ?? null) === null }),
    records: inRecords(
      [...hadRecords.values()].filter((row) => !hasRecords.has(row['id']) && !erased.has(recordSubject(String(row['id']))) && row['dropped_at'] === null && isMissed(row)),
      [...hasRecords.values()].filter((row) => !hadRecords.has(row['id']) && hasSeat.has(row['id']) && numberOr(row['published_at'], 0) <= takenAt),
    ),
    hidden: inRecords(
      [...hadRecords.values()].filter((row) => isHidden(row) && hasRecords.has(row['id']) && !isHidden(hasRecords.get(row['id'])) && !shown.has(recordSubject(String(row['id'])))),
      [...hasRecords.values()].filter((row) => isHidden(row) && !isHidden(hadRecords.get(row['id'])) && numberOr(row['hidden_at'], 0) <= takenAt),
    ),
    links: { gone: linksOf(leftLinks), goneTotal: leftLinks.length, back: linksOf(newLinks), backTotal: newLinks.length },
    logGone: rowsIn(before, 'admin_log').filter((row) => !logged.has(line(row))).length,
  };
}
