// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、同期を止める印（DK-0081）。
//
// - 管理者が、その人の同期を止める、と命じたときに置く、1行（あっても、1行）。戻すと、行を消す。置く・消すのは、
//   入れ物の口（user-store.ts の `holdSync`・`releaseSync`）で、呼べるのは、管理者の道だけ（stores.ts の `userStoreFor`）。
// - 印があるあいだ、同期の受け口は、つないだ端末の要求も、`sync-held` で断る（見る所は、user-store.ts の `sync`）。
//   つなぐ・外す・一覧・写しを消す予約の口は、印を見ない（止めるのは、同期の要求だけ）。
// - 印は、写しの全消し（erasure.ts の `ERASED_TABLES`）で、消さない（本人が、写しを消して、つなぎ直すだけで、止めが外れないように）。
// - ここは、印の行だけを持つ。同期の中身にも、つないだ端末の一覧にも、触らない。

/** 表の形（入れ物の表の形の、4つめの版。schema.ts）。 */
export const HOLD_TABLES = [
  // 同期を止める印（あっても、1行）。`held_at` は、止めた時刻（1970 年からのミリ秒）。
  `CREATE TABLE sync_hold (id INTEGER PRIMARY KEY CHECK (id = 1), held_at INTEGER NOT NULL) STRICT`,
] as const;

/** 利用者1人分の、同期を止める印。Durable Object の中で、1つ作って使う。 */
export class Hold {
  readonly #sql: SqlStorage;
  readonly #atomic: <T>(run: () => T) => T;

  constructor(storage: DurableObjectStorage) {
    this.#sql = storage.sql;
    this.#atomic = (run) => storage.transactionSync(run);
  }

  /** 止めた時刻。止めていなければ、null。 */
  since(): number | null {
    return this.#sql.exec<{ held_at: number }>(`SELECT held_at FROM sync_hold WHERE id = 1`).toArray()[0]?.held_at ?? null;
  }

  /** 印を置いて、止めた時刻を返す。もう置いてあれば、何も変えずに、前の時刻を返す。 */
  put(now: number): number {
    return this.#atomic(() => {
      const before = this.since();
      if (before !== null) return before;
      this.#sql.exec(`INSERT INTO sync_hold (id, held_at) VALUES (1, ?)`, now);
      return now;
    });
  }

  /** 印を消す。置いてあって、消したら、true。無ければ、何も変えずに、false。 */
  release(): boolean {
    return this.#sql.exec(`DELETE FROM sync_hold WHERE id = 1 RETURNING id`).toArray().length > 0;
  }
}
