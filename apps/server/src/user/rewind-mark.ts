// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）を、1人分だけ、前の時点に戻したことの印と、写しを消した時刻（DK-0094）。入れ物の表に置く。
// 印から、戻ったかを見分ける決まりは、rewind.ts。いつ書くかは、user-store.ts。
//
// - `leaving`：戻す直前に、これから戻る番号（`CopyRestore` の `at`）を、書いておく。起きたときに、これが残っていれば、戻っていない
//   （戻った先は、書く前の姿なので、この番号を、持っていない）。
// - `settled`：戻ったあとの直しを、済ませた番号。直すのと、同じ1回の書き込みで、書く。
// - `copy_erased`：サーバーの写しを、消した時刻（DK-0079 の予約が、期限に消した時）。その前へは、戻さない（消した写しが、戻る）。
// - どちらの表も、写しを消しても、残す（erasure.ts の `ERASED_TABLES` に、入れない）。
import type { Mark } from './rewind.ts';

/** 表の形（入れ物の表の形の、5つめの版。schema.ts）。 */
export const REWIND_TABLES = [
  // 戻したことの印（あっても、1行）。`how` は、`settled` の結果（`CopyOutcome`）。`broken` は、今の写しが、使えないか（1 か 0）。
  `CREATE TABLE copy_mark (id INTEGER PRIMARY KEY CHECK (id = 1), settled INTEGER NOT NULL, how TEXT NOT NULL, broken INTEGER NOT NULL, leaving INTEGER) STRICT`,
  // 写しを消した時刻（あっても、1行。1970 年からのミリ秒）。
  `CREATE TABLE copy_erased (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL) STRICT`,
] as const;

const MARK = `SELECT settled, how, broken, leaving FROM copy_mark WHERE id = 1`;
const LEAVE = `INSERT INTO copy_mark (id, settled, how, broken, leaving) VALUES (1, 0, 'landed', 0, ?) ON CONFLICT (id) DO UPDATE SET leaving = excluded.leaving`;
const STAY = `UPDATE copy_mark SET settled = ?, how = 'stayed', leaving = NULL WHERE id = 1`;
const LAND = `INSERT INTO copy_mark (id, settled, how, broken, leaving) VALUES (1, ?, ?, ?, NULL) ON CONFLICT (id) DO UPDATE SET settled = excluded.settled, how = excluded.how, broken = excluded.broken, leaving = NULL`;
const MEND = `UPDATE copy_mark SET broken = 0 WHERE id = 1`;
const ERASED = `SELECT at FROM copy_erased WHERE id = 1`;
const NOTE_ERASED = `INSERT INTO copy_erased (id, at) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET at = MAX(copy_erased.at, excluded.at)`;

/** 利用者1人分の、戻したことの印。Durable Object の中で、1つ作って使う。 */
export class RewindMark {
  readonly #sql: SqlStorage;

  constructor(storage: DurableObjectStorage) {
    this.#sql = storage.sql;
  }

  read(): Mark {
    const row = this.#sql.exec<Omit<Mark, 'broken'> & { broken: number }>(MARK).toArray()[0];
    return row === undefined ? { settled: 0, how: 'landed', broken: false, leaving: null } : { ...row, broken: row.broken === 1 };
  }

  /** これから、`at` の番号で、戻る。 */
  leave(at: number): void {
    this.#sql.exec(LEAVE, at);
  }

  /** `at` の番号では、戻らなかった（写しは、前のまま。使えない写しだったなら、それも、そのまま）。 */
  stay(at: number): void {
    this.#sql.exec(STAY, at);
  }

  /** `at` の番号で、戻って、直し終えた。 */
  land(at: number, how: 'landed' | 'broken'): void {
    this.#sql.exec(LAND, at, how, how === 'broken' ? 1 : 0);
  }

  /** 写しを消した時刻。消したことが無ければ、null。 */
  erasedAt(): number | null {
    return this.#sql.exec<{ at: number }>(ERASED).toArray()[0]?.at ?? null;
  }

  /** 写しを消した（消すのと、同じ1回の書き込みの中で呼ぶ）。使えない写しだったことも、これで終わる。 */
  erased(at: number): void {
    this.#sql.exec(NOTE_ERASED, at);
    this.#sql.exec(MEND);
  }
}
