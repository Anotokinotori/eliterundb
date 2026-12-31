// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、サーバーの写しを消す予約（DK-0079）。
//
// - 本人が、サーバーの写しを消す、と選んでも、その場では、消さない。予約を1行置き、`ERASE_WAIT_MS` が過ぎてから、消す
//   （DATA-DEC-0018@r3）。期限の前なら、取り消せる（予約の行を消すだけ。写しも、つないだ端末の一覧も、そのまま）。
// - 予約があるあいだ、同期の受け口は、どの端末の要求も受けず、つなぐ道は、端末を足さない。期限が来たかを見て、消すのも、
//   入れ物の口（見る所は、user-store.ts）。ここは、予約の行と、消す文だけを持つ。
// - 入れ物の口が、止める切り替え（DK-0065）で、本人が取り消すのに通る道の、どれかが止まっているのを見たら、消さずに、消す時刻を、
//   後ろへずらす（`postpone`。見る所は、user-store.ts。どの道かは、stores.ts の `ERASING_AS`）。分からなければ、消さず、ずらしもしない。
// - 消すのは、`ERASED_TABLES` の表の行の全部（1回の書き込み）。予約の行も、一緒に消える。表そのものと、表の形の版と、
//   管理者が置いた、同期を止める印（hold.ts。DK-0081）は、残す。
//   消したあとに、つなぎ直した端末の要求には、新しい世代の台帳が出来る（端末は、見比べ直して、手元の全部を、送り直す。DK-0053）。
// - 端末の中身には、触らない（消すのは、サーバーの写しだけ。DATA-DEC-0012@r2）。
import type { Erasing } from './stores.ts';

/** 表の形（入れ物の表の形の、3つめの版。schema.ts）。 */
export const ERASURE_TABLES = [
  // 写しを消す予約（あっても、1行）。`requested_at` は、予約を置いた時刻（本人か、管理者が選んだ時。DK-0080）。`due_at` は、消す時刻（どちらも、1970 年からのミリ秒）。
  `CREATE TABLE copy_erasure (id INTEGER PRIMARY KEY CHECK (id = 1), requested_at INTEGER NOT NULL, due_at INTEGER NOT NULL) STRICT`,
] as const;

/** 予約してから、消すまでに、空ける間（DATA-DEC-0018@r3）。入れ物の口が、止める切り替えで、取り消すのに通る道が止まっているのを見たら、そこから、数え直す。 */
export const ERASE_WAIT_MS = 7 * 24 * 60 * 60 * 1000;

/** 予約があるあいだ、目覚ましが、止める切り替えを見に来る間隔（期限のほうが近ければ、期限に来る）。 */
export const ERASE_WATCH_MS = 60 * 60 * 1000;

/**
 * 次に、目覚ましを鳴らす時刻：期限か、今から `ERASE_WATCH_MS` あとの、早いほう。期限を過ぎて残っている予約（止まっているかが分からずに、
 * 消さなかった）は、今から `ERASE_WATCH_MS` あと（過ぎた時刻には、掛けない）。
 */
export function ringAt(erasing: Erasing, now: number): number {
  const next = now + ERASE_WATCH_MS;
  return erasing.dueAt > now ? Math.min(erasing.dueAt, next) : next;
}

/**
 * 期限が来たときに、行を全部消す表（同期の台帳・まとまり・つないだ端末の一覧と手がかり・予約）。
 * 入れ物に、表を足す版は、その表を、ここに足すか、残すかを、決める（試験が、表の形の版の表と、ここを、比べる。erasure.test.ts）。
 */
export const ERASED_TABLES = ['sync_groups', 'sync_ledger', 'sync_devices', 'sync_device_traits', 'copy_erasure'] as const;

/** 利用者1人分の、写しを消す予約。Durable Object の中で、1つ作って使う。 */
export class Erasure {
  readonly #sql: SqlStorage;
  readonly #atomic: <T>(run: () => T) => T;

  constructor(storage: DurableObjectStorage) {
    this.#sql = storage.sql;
    this.#atomic = (run) => storage.transactionSync(run);
  }

  /** 置いてある予約。無ければ、null。 */
  pending(): Erasing | null {
    const row = this.#sql.exec<{ requested_at: number; due_at: number }>(`SELECT requested_at, due_at FROM copy_erasure WHERE id = 1`).toArray()[0];
    return row === undefined ? null : { requestedAt: row.requested_at, dueAt: row.due_at };
  }

  /** 予約を置いて、返す。もう置いてあれば、何も変えずに、それを返す（期限を、延ばさない）。 */
  request(now: number): Erasing {
    return this.#atomic(() => {
      const before = this.pending();
      if (before !== null) return before;
      const made: Erasing = { requestedAt: now, dueAt: now + ERASE_WAIT_MS };
      this.#sql.exec(`INSERT INTO copy_erasure (id, requested_at, due_at) VALUES (1, ?, ?)`, made.requestedAt, made.dueAt);
      return made;
    });
  }

  /**
   * 消す時刻を、`until` より前にならないように、後ろへずらして、予約を返す（もう、それより後ろなら、何も変えない。前へは、動かさない）。
   * 予約が無ければ、何も変えずに、null。選んだ時刻は、変えない。
   */
  postpone(until: number): Erasing | null {
    this.#sql.exec(`UPDATE copy_erasure SET due_at = ? WHERE id = 1 AND due_at < ?`, until, until);
    return this.pending();
  }

  /** 予約を取り消す。置いてあって、取り消したら、true。無ければ、何も変えずに、false。 */
  cancel(): boolean {
    return this.#sql.exec(`DELETE FROM copy_erasure WHERE id = 1 RETURNING id`).toArray().length > 0;
  }

  /** `ERASED_TABLES` の行を、全部消す（1回の書き込み。途中で止まれば、何も消えない）。期限を見るのは、呼ぶ側。 */
  erase(): void {
    this.#atomic(() => {
      for (const table of ERASED_TABLES) this.#sql.exec(`DELETE FROM ${table}`);
    });
  }
}
