// 走者の名前を、本人が決める（DK-0049・DK-0126・DK-0149）。決めると、走者（表 `runners`）の行ができる（まだ決めていない人の記録を、管理者が
// 代わりに置くときにも、できる。place.ts）。変えると、すぐ効く（記録は、走者を指し、出すときに、今の名前を引く）。管理者が直すのは、runners.ts。
//
// - 今と同じ名前なら、何も書かない（行を書き換えると、だれにでも見せる一覧が、変わったことになる。shown-mark.ts）。
// - 変えるのは、1日に `NAMES_PER_DAY` 回まで。
import { type EpochMs, newShortId, runDateOf, type RunnerId, type RunnerName } from '@eliterundb/domain';
import { rowsOf } from '../admin/log.ts';
import type { Insider } from '../login/admit.ts';
import type { SharedDb } from '../shared/db.ts';
import { NAMES_PER_DAY, selfOf } from './rules.ts';

/** 走者：公開する番号と、今の名前。 */
export type Runner = { readonly id: string; readonly name: { readonly ja: string; readonly romaji: string } };
export type RunnerRow = { readonly id: string; readonly ja: string; readonly romaji: string };
export const runnerOf = ({ id, ja, romaji }: RunnerRow): Runner => ({ id, name: { ja, romaji } });

const NAME = `INSERT INTO runners (id, account_id, ja, romaji, made_at, added_on, added) VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0) ON CONFLICT (account_id) DO UPDATE SET ja = excluded.ja, romaji = excluded.romaji, named = CASE WHEN named_on IS ?6 THEN named + 1 ELSE 1 END, named_on = ?6 WHERE (ja IS NOT excluded.ja OR romaji IS NOT excluded.romaji) AND (named_on IS NOT ?6 OR named < ${NAMES_PER_DAY})`;
const MINE = `SELECT id, ja, romaji FROM runners WHERE account_id = ?1`;

/** 名前を、決める・変える。返すのは、決めたあとの走者（番号は、はじめに決めたときのまま、変わらない）。今日は、もう変えられなければ、`today`。 */
export async function nameRunner(db: SharedDb, account: Insider, name: RunnerName, now: number): Promise<{ readonly runner: Runner } | { readonly refused: 'today' }> {
  const self = selfOf(account);
  const [, rows] = await db.batch([db.prepare(NAME).bind(newShortId<RunnerId>(), self, name.ja, name.romaji, now, runDateOf(now as EpochMs)), db.prepare(MINE).bind(self)]);
  const [row] = rowsOf<RunnerRow>(rows);
  if (row === undefined) throw new Error('the name was not set');
  return row.ja === name.ja && row.romaji === name.romaji ? { runner: runnerOf(row) } : { refused: 'today' };
}
