// 走者の名前（DK-0049・DK-0126）。決めると、走者（表 `runners`）の行ができる。変えると、すぐ効く（記録は、走者を指し、出すときに、今の名前を引く）。
import { newShortId, type RunnerId, type RunnerName } from '@eliterundb/domain';
import type { Insider } from '../login/admit.ts';
import type { SharedDb } from '../shared/db.ts';
import { selfOf } from './rules.ts';

/** 走者：公開する番号と、今の名前。 */
export type Runner = { readonly id: string; readonly name: { readonly ja: string; readonly romaji: string } };
export type RunnerRow = { readonly id: string; readonly ja: string; readonly romaji: string };
export const runnerOf = ({ id, ja, romaji }: RunnerRow): Runner => ({ id, name: { ja, romaji } });

const NAME = `INSERT INTO runners (id, account_id, ja, romaji, made_at, added_on, added) VALUES (?1, ?2, ?3, ?4, ?5, NULL, 0) ON CONFLICT (account_id) DO UPDATE SET ja = excluded.ja, romaji = excluded.romaji RETURNING id, ja, romaji`;

/** 名前を、決める・変える。返すのは、決めたあとの走者（番号は、はじめに決めたときのまま、変わらない）。 */
export async function nameRunner(db: SharedDb, account: Insider, name: RunnerName, now: number): Promise<Runner> {
  const row = await db.prepare(NAME).bind(newShortId<RunnerId>(), selfOf(account), name.ja, name.romaji, now).first<RunnerRow>();
  if (row === null) throw new Error('the name was not set');
  return runnerOf(row);
}
