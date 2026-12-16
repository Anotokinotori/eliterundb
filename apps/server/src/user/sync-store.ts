// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、同期の部分（DK-0056）。
//
// 決まりは、`@eliterundb/sync` の関数が持つ。ここは、その手順（`memory.ts` の `serve`・`purge`）を、1回の書き込みの中で行う。
// 約束は、「模型と同じ結果になること」。試験は、同じ操作を、模型とここに流して、1手ごとに見比べる。
// - 1回の要求は、`transactionSync` の中で、読む・決める・書く・返す分を読む、を済ませる（途中で止まれば、何も書かれない）。
// - 読むのは、台帳の1行・変更の相手の1件・返す分（番号の順に、大きさの目安を越えるまで）だけ。
// - 書くのは、変わった1件と、台帳の1行（受け取るだけの要求では、何も書かない）。
import {
  SYNC_KINDS,
  SYNC_LIMITS,
  afterPurge,
  applyBatch,
  deviceNameSchema,
  epochSchema,
  gate,
  isPurgeable,
  itemKey,
  jsonSize,
  markRestored,
  newServerMeta,
  pageRows,
  readRequest,
  respond,
  type JsonObject,
  type ServerItem,
  type ServerMeta,
  type SyncKinds,
  type SyncQuota,
  type SyncResponse,
} from '@eliterundb/sync';
import { z } from 'zod';

/** 表の形。変えるときは、版を上げて、移す手順を足す（`migrate`）。 */
const SCHEMA_V1 = [
  // 台帳（1行）。中身は JSON（世代・系譜・通し番号・掃除した番号・保存量・端末の保存の名前ごとの、最後に受けた送りの覚え）。
  `CREATE TABLE sync_ledger (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL) STRICT`,
  // 1件。`value` は JSON（消した印は NULL）。`field_seq` は JSON。
  `CREATE TABLE sync_items (
     kind TEXT NOT NULL,
     id TEXT NOT NULL,
     seq INTEGER NOT NULL,
     value TEXT,
     deleted_at INTEGER,
     field_seq TEXT NOT NULL,
     PRIMARY KEY (kind, id)
   ) STRICT, WITHOUT ROWID`,
  // 受け取りは、番号の順に読む。1つの番号は、1件だけ。
  `CREATE UNIQUE INDEX sync_items_seq ON sync_items (seq)`,
  // 掃除は、消した印だけを、消した時刻の順に読む。
  `CREATE INDEX sync_items_deleted ON sync_items (deleted_at) WHERE deleted_at IS NOT NULL`,
] as const;

const seq = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const ledgerSchema: z.ZodType<ServerMeta> = z.strictObject({
  // 世代の名前は、答えに載る。通信の形に合わない名前は、端末が、答えを読めない。
  epoch: epochSchema,
  lineage: z.record(epochSchema, seq),
  seq,
  purged: seq,
  bytes: seq,
  batches: z.record(
    deviceNameSchema,
    z.strictObject({
      batch: seq,
      held: z.array(z.boolean()).max(SYNC_LIMITS.requestChanges),
      at: z.int().min(0),
      mark: z.int().min(0).max(0xffffffff),
    }),
  ),
});

type Row = {
  kind: string;
  id: string;
  seq: number;
  value: string | null;
  deleted_at: number | null;
  field_seq: string;
};

function toItem(row: Row): ServerItem {
  return {
    kind: row.kind,
    id: row.id,
    seq: row.seq,
    value: row.value === null ? null : (JSON.parse(row.value) as JsonObject),
    deletedAt: row.deleted_at,
    fieldSeq: JSON.parse(row.field_seq) as Record<string, number>,
  };
}

/** 掃除で、1回に消す印の数。 */
const PURGE_CHUNK = 500;

const DAY = 86_400_000;

/**
 * 1人の保存量の上限（DATA-DEC-0033）。始めの値で、実際の量を測ってから、決め直す（OPS-DEC-0011）。
 * 1件の上限は、SQLite の1つの値の上限（2 MB）より、小さくする。
 */
export const SYNC_QUOTA: SyncQuota = { totalBytes: 10_000_000, itemBytes: 1_000_000 };

/** 試験が、差し替えるもの。ふだんは、渡さない。 */
export interface SyncStoreOptions {
  /** 種類の表。 */
  readonly kinds?: SyncKinds;
  /** 新しい世代の名前を作る。 */
  readonly newEpoch?: () => string;
  /** 掃除で、1回に消す印の数。 */
  readonly purgeChunk?: number;
}

/** 同期の入れ物。`storage` は、Durable Object の保存の口。 */
export class SyncStore {
  readonly #sql: SqlStorage;
  readonly #atomic: <T>(run: () => T) => T;
  readonly #kinds: SyncKinds;
  readonly #quota: SyncQuota;
  readonly #newEpoch: () => string;
  readonly #purgeChunk: number;

  constructor(storage: DurableObjectStorage, quota: SyncQuota, options: SyncStoreOptions = {}) {
    this.#sql = storage.sql;
    this.#atomic = (run) => storage.transactionSync(run);
    this.#kinds = options.kinds ?? SYNC_KINDS;
    this.#quota = quota;
    this.#newEpoch = options.newEpoch ?? (() => crypto.randomUUID());
    this.#purgeChunk = options.purgeChunk ?? PURGE_CHUNK;
  }

  /** 表を作る。何回呼んでも、同じ。 */
  migrate(): void {
    this.#atomic(() => {
      this.#sql.exec(`CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL) STRICT`);
      const at = this.#sql.exec<{ version: number }>(`SELECT version FROM schema_version WHERE id = 1`).toArray()[0]?.version ?? 0;
      if (at < 1) {
        for (const statement of SCHEMA_V1) this.#sql.exec(statement);
        this.#sql.exec(`INSERT INTO schema_version (id, version) VALUES (1, 1) ON CONFLICT (id) DO UPDATE SET version = 1`);
      }
    });
  }

  #ledger(): ServerMeta {
    const row = this.#sql.exec<{ body: string }>(`SELECT body FROM sync_ledger WHERE id = 1`).toArray()[0];
    if (row === undefined) {
      const fresh = newServerMeta(epochSchema.parse(this.#newEpoch()));
      this.#writeLedger(fresh);
      return fresh;
    }
    return ledgerSchema.parse(JSON.parse(row.body));
  }

  #writeLedger(meta: ServerMeta): void {
    this.#sql.exec(
      `INSERT INTO sync_ledger (id, body) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body`,
      JSON.stringify(meta),
    );
  }

  #read(kind: string, id: string): ServerItem | undefined {
    const row = this.#sql
      .exec<Row>(`SELECT kind, id, seq, value, deleted_at, field_seq FROM sync_items WHERE kind = ? AND id = ?`, kind, id)
      .toArray()[0];
    return row === undefined ? undefined : toItem(row);
  }

  #write(item: ServerItem): void {
    this.#sql.exec(
      `INSERT INTO sync_items (kind, id, seq, value, deleted_at, field_seq) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (kind, id) DO UPDATE SET seq = excluded.seq, value = excluded.value, deleted_at = excluded.deleted_at, field_seq = excluded.field_seq`,
      item.kind,
      item.id,
      item.seq,
      item.value === null ? null : JSON.stringify(item.value),
      item.deletedAt,
      JSON.stringify(item.fieldSeq),
    );
  }

  /** `cursor` より後の1件を、番号の順に、大きさの目安（`limit`）を越える所まで読む。`complete` は、その先が無いこと。 */
  #after(cursor: number, limit: number): { readonly candidates: ServerItem[]; readonly complete: boolean } {
    const rows = this.#sql.exec<Row>(
      `SELECT kind, id, seq, value, deleted_at, field_seq FROM sync_items WHERE seq > ? ORDER BY seq`,
      cursor,
    );
    const candidates: ServerItem[] = [];
    let size = 0;
    try {
      for (;;) {
        const next = rows.next();
        if (next.done === true) return { candidates, complete: true };
        if (size > limit) return { candidates, complete: false };
        const item = toItem(next.value);
        candidates.push(item);
        size += jsonSize(item as unknown as JsonObject);
      }
    } finally {
      rows.close();
    }
  }

  /**
   * 端末からの要求を、1つ受ける（`memory.ts` の `serve` と同じ手順）。
   * だれの入れ物かは、呼ぶ側が、ログインから決める（ここは、1人分）。送りの覚えは、要求に載っている、端末の保存の名前で引く。
   * `body` は、形の確かめの前の値（合わなければ、null を返して、何も読まない）。`pullBytes` は、試験が、返す分を小さく区切るときにだけ渡す。
   */
  serve(body: unknown, now: number, pullBytes: number = SYNC_LIMITS.pullBytes): SyncResponse | null {
    const request = readRequest(body);
    if (request === null) return null;
    return this.#atomic(() => {
      const meta = this.#ledger();
      const refused = gate(meta, request);
      if (refused !== null) return refused;
      const items = new Map<string, ServerItem>();
      for (const change of request.changes) {
        const key = itemKey(change.kind, change.id);
        if (items.has(key)) continue;
        const item = this.#read(change.kind, change.id);
        if (item !== undefined) items.set(key, item);
      }
      const applied = applyBatch(this.#kinds, meta, items, request, now, this.#quota);
      for (const item of applied.written) this.#write(item);
      if (applied.meta !== meta) this.#writeLedger(applied.meta);
      const { candidates, complete } = this.#after(request.cursor, pullBytes);
      return respond(applied, pageRows(candidates, complete, request.cursor, applied.meta.seq, pullBytes));
    });
  }

  /**
   * 決めた日数が過ぎた、消した印を掃除する（`memory.ts` の `purge`。1回に消す数を限る）。消した数を返す。
   * 掃除するものが無ければ、消した時刻の索引を1回引くだけで、何も書かない（要求のたびに呼んでも、重くならない）。
   */
  purge(now: number): number {
    return this.#atomic(() => {
      const rows = this.#sql
        .exec<Row>(
          `SELECT kind, id, seq, value, deleted_at, field_seq FROM sync_items
           WHERE deleted_at IS NOT NULL AND deleted_at <= ? ORDER BY deleted_at LIMIT ?`,
          now - SYNC_LIMITS.tombstoneDays * DAY,
          this.#purgeChunk,
        )
        .toArray();
      const removed = rows.map(toItem).filter((item) => isPurgeable(item, now));
      if (removed.length === 0) return 0;
      for (const item of removed) this.#sql.exec(`DELETE FROM sync_items WHERE kind = ? AND id = ?`, item.kind, item.id);
      this.#writeLedger(afterPurge(this.#ledger(), removed));
      return removed.length;
    });
  }

  /**
   * 保存を、前の時点に戻したあとで、1回呼ぶ（世代を変える。DK-0053）。呼ぶのは、復元の手順（サーバーの守りと復旧の作業）。
   * 呼ばないと、戻す前の番号を覚えている端末が、戻ったことに気づかない。
   */
  markRestored(epoch: string = this.#newEpoch()): void {
    // 形に合わない名前は、書く前に断る（書いてしまうと、台帳が読めなくなって、全部の要求が止まる）。
    const name = epochSchema.parse(epoch);
    this.#atomic(() => this.#writeLedger(markRestored(this.#ledger(), name)));
  }
}
