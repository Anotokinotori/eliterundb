// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、同期の部分（DK-0056）。
//
// 決まりは、`@eliterundb/sync` の関数が持つ。ここは、その手順（`memory.ts` の `serve`・`purge`）を、1回の書き込みの中で行う。
// 約束は、「模型と同じ結果になること」。試験は、同じ操作を、模型とここに流して、1手ごとに見比べる。
// - 1回の要求は、`transactionSync` の中で、読む・決める・書く・返す分を読む、を済ませる（途中で止まれば、何も書かれない）。
// - 1件を、1行ずつには持たない。種類ごとの「まとまり」に入れて、変わったまとまりだけを書く（OPS-DEC-0011。事業者が数えるのは、
//   書いた行の数なので、まとめて入ってきたものを、少ない行で書く）。索引は、持たない（索引に書く行も、数えられる）。
// - まとまりは、目次（1件ごとの、ID・番号・消した時刻）と、中身（1件が1行の JSON。目次と、同じ並び）。新しい1件は、その種類の、
//   いちばん新しいまとまりに足す。いっぱいなら、新しいまとまりを作る。前からある1件は、その場で書き換える。
// - 台帳の行に、まとまりの一覧（種類・番号の範囲・いちばん古い、消した時刻）も持つ。どのまとまりを読むかは、一覧から決める
//   （送るものも、受け取るものも無い要求は、台帳の1行しか読まない）。一覧は、まとまりの行から、作り直せる。
// - 一覧は、目次の写しで、目次は、中身の写し。まとまりを読んだときに、手元にある分を突き合わせて、合わなければ、止まる
//   （作り直さない・推し量らない）。
// - 書くのは、変わったまとまりと、台帳の1行（受け取るだけの要求では、何も書かない）。
import {
  SYNC_KINDS,
  SYNC_LIMITS,
  afterPurge,
  applyBatch,
  costOf,
  deviceNameSchema,
  epochSchema,
  gate,
  isPurgeable,
  itemKey,
  kindOf,
  markRestored,
  newServerMeta,
  pageRows,
  readRequest,
  respond,
  type ServerItem,
  type ServerMeta,
  type SyncKinds,
  type SyncQuota,
  type SyncRequest,
  type SyncResponse,
} from '@eliterundb/sync';
import { z } from 'zod';
import type { CopyShape } from './stores.ts';

/** 表の形（入れ物の表の形の、1つめの版。当てるのは、schema.ts の `migrate`。変えるときは、そこに、次の版を足す）。 */
export const SYNC_TABLES = [
  // 台帳（1行）。中身は JSON（同期の台帳〔世代・系譜・通し番号・掃除した番号・保存量・端末の保存の名前ごとの、最後に受けた送りの覚え〕と、
  // まとまりの一覧・次に作るまとまりの番号）。
  `CREATE TABLE sync_ledger (id INTEGER PRIMARY KEY CHECK (id = 1), body TEXT NOT NULL) STRICT`,
  // まとまり。`toc` は、目次（JSON。1件ごとに、ID・番号・消した時刻）。`body` は、中身（1件が1行の JSON。目次と、同じ並び）。
  `CREATE TABLE sync_groups (n INTEGER PRIMARY KEY, toc TEXT NOT NULL, body TEXT NOT NULL) STRICT`,
] as const;

/** まとまりの一覧の1つ（台帳の行に持つ。まとまりの行から、作り直せる）。 */
interface Group {
  /** まとまりの番号（行の主キー）。作った順に、大きくなる。 */
  readonly n: number;
  readonly kind: string;
  /** 入っている1件の番号の、いちばん小さいものと、いちばん大きいもの。 */
  readonly min: number;
  readonly max: number;
  /** 入っている消した印の、いちばん古い、消した時刻。印が無ければ、null。 */
  readonly gone: number | null;
}

/** 台帳の行の中身。 */
interface Ledger {
  readonly meta: ServerMeta;
  /** 次に作るまとまりの番号。 */
  readonly next: number;
  /** まとまりの一覧（番号の小さい順）。 */
  readonly groups: readonly Group[];
}

/** 台帳の形。保存から読んだものは、形を確かめてから使う（合わなければ、止まる。黙って作り直さない）。 */
const seq = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const metaSchema: z.ZodType<ServerMeta> = z.strictObject({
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
const ledgerSchema: z.ZodType<Ledger> = z
  .strictObject({
    meta: metaSchema,
    next: seq.min(1),
    groups: z.array(
      z.strictObject({
        n: seq,
        kind: z.string().min(1),
        min: seq.min(1),
        max: seq,
        gone: z.int().min(0).nullable(),
      }),
    ),
  })
  // まとまりの番号は、1 から。小さい順に並び、次に作る番号より小さい（同じ番号が2つあったり、次に作る番号とぶつかったりすると、
  // 新しいまとまりを書くときに、前からあるまとまりを、上書きして失う）。1件の番号の範囲は、逆にならない。
  .refine((ledger) =>
    ledger.groups.every(
      (group, index) => group.n < ledger.next && group.n > (ledger.groups[index - 1]?.n ?? 0) && group.min <= group.max,
    ),
  );

/** 目次の1つ：ID・番号・消した時刻（消していなければ、null）。 */
type Entry = readonly [id: string, seq: number, deletedAt: number | null];

/** 読んだまとまり。`toc` と `lines` は、同じ並び。`lines` が null なら、まだ、目次しか読んでいない。 */
interface Open {
  readonly kind: string;
  readonly toc: Entry[];
  lines: string[] | null;
  dirty: boolean;
}

/** まとまりの大きさ（中身の文字の数）の、始めの値。1件で、これを越えるものは、1件だけのまとまりになる。 */
const GROUP_SIZE = 100_000;

/** 掃除で、1回に消す印の数。 */
const PURGE_CHUNK = 500;

/**
 * 1人の保存量の上限（DATA-DEC-0033）。始めの値で、実際の量を測ってから、決め直す（OPS-DEC-0011）。
 * 1件の上限は、SQLite の1つの値の上限より、小さくする（1件だけのまとまりが、1行に収まる）。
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
  /** まとまりの大きさ（中身の文字の数）。 */
  readonly groupSize?: number;
}

/** 中身の文字の数（行と、行のあいだの改行）。空のまとまりには、使わない。 */
const sizeOf = (lines: readonly string[]): number => lines.reduce((sum, line) => sum + line.length + 1, -1);

/** 目次から、一覧に持つ数（番号の範囲と、いちばん古い、消した時刻）を作る。 */
function outline(toc: readonly Entry[]): Pick<Group, 'min' | 'max' | 'gone'> {
  const seqs = toc.map(([, seq]) => seq);
  const gone = toc.flatMap(([, , deletedAt]) => (deletedAt === null ? [] : [deletedAt]));
  return { min: Math.min(...seqs), max: Math.max(...seqs), gone: gone.length === 0 ? null : Math.min(...gone) };
}

/**
 * 中身の1件を読む。目次と合わなければ、止まる（目次は、中身の写し。ずれたまま続けると、別の1件を、その1件として扱う）。
 */
function itemAt(n: number, open: Open & { readonly lines: string[] }, at: number): ServerItem {
  const item = JSON.parse(open.lines[at] as string) as ServerItem;
  const [id, seq, deletedAt] = open.toc[at] as Entry;
  if (item.kind !== open.kind || item.id !== id || item.seq !== seq || item.deletedAt !== deletedAt) {
    throw new Error(`sync store: group ${n} does not match its contents`);
  }
  return item;
}

/**
 * 1回の書き込みの中で、まとまりを読み書きする。読んだまとまりは、覚えておく（同じ行を、2回読まない・最後に、1回だけ書く）。
 * 何が残り、何が負けるかは、ここでは決めない。1件を、どのまとまりに置くかだけを決める。
 */
class Work {
  readonly #sql: SqlStorage;
  readonly #size: number;
  /** まとまりの一覧（番号の小さい順）。`flush` が、書いた分を直す。 */
  readonly #groups: Map<number, Group>;
  readonly #open = new Map<number, Open>();
  /** 探した1件の、いる所（まとまりの番号）。探して、無かったものは、null。 */
  readonly #where = new Map<string, number | null>();
  /** 種類ごとの、いちばん新しいまとまり（この書き込みの中で、作ったものを含む）。 */
  readonly #tails = new Map<string, number>();
  #next: number;

  constructor(sql: SqlStorage, ledger: Ledger, size: number) {
    this.#sql = sql;
    this.#size = size;
    this.#groups = new Map(ledger.groups.map((group) => [group.n, group]));
    this.#next = ledger.next;
    for (const group of ledger.groups) this.#tails.set(group.kind, group.n);
  }

  /** いまの、まとまりの一覧と、次の番号（台帳の行に書く）。 */
  listing(): Pick<Ledger, 'next' | 'groups'> {
    return { next: this.#next, groups: [...this.#groups.values()] };
  }

  /**
   * まとまりの行を読む（`whole` なら、中身ごと）。目次が、一覧と合わなければ、止まる
   * （一覧は、目次の写し。ずれたまま続けると、返す分から、1件が抜ける）。
   */
  #load(n: number, whole: boolean): Open {
    const group = this.#groups.get(n);
    const row = this.#sql
      .exec<{ toc: string; body: string }>(whole ? `SELECT toc, body FROM sync_groups WHERE n = ?` : `SELECT toc FROM sync_groups WHERE n = ?`, n)
      .toArray()[0];
    if (group === undefined || row === undefined) throw new Error(`sync store: group ${n} is missing`);
    const toc = JSON.parse(row.toc) as Entry[];
    const now = outline(toc);
    if (now.min !== group.min || now.max !== group.max || now.gone !== group.gone) {
      throw new Error(`sync store: group ${n} does not match its listing`);
    }
    const open: Open = { kind: group.kind, toc, lines: whole ? row.body.split('\n') : null, dirty: false };
    this.#open.set(n, open);
    return open;
  }

  /** まとまりの目次を読む（中身は、要るときに読む）。 */
  #peek(n: number): Open {
    return this.#open.get(n) ?? this.#load(n, false);
  }

  /** まとまりを、中身ごと読む。目次と、中身の行の数が合わなければ、止まる。 */
  #whole(n: number): Open & { lines: string[] } {
    const open = this.#open.get(n) ?? this.#load(n, true);
    if (open.lines === null) {
      // 目次を読んだ行は、同じ書き込みの中なので、必ずある（`one` は、無ければ止まる）。
      open.lines = this.#sql.exec<{ body: string }>(`SELECT body FROM sync_groups WHERE n = ?`, n).one().body.split('\n');
    }
    if (open.lines.length !== open.toc.length) throw new Error(`sync store: group ${n} does not match its contents`);
    return open as Open & { lines: string[] };
  }

  /**
   * 変更の相手の1件を読む（名前は `itemKey`。サーバーに無いものは、入れない）。
   * その種類の、いちばん新しいまとまりは、中身ごと読む（直したばかりの1件も、新しく足す先も、そこにあることが多い）。
   * 残りは、新しい順に、目次だけを読んで探し、見つかったまとまりだけ、中身を読む。全部見つかったら、そこで止める。
   */
  read(changes: readonly { readonly kind: string; readonly id: string }[]): Map<string, ServerItem> {
    const wanted = new Map<string, Set<string>>();
    for (const { kind, id } of changes) {
      this.#where.set(itemKey(kind, id), null);
      wanted.set(kind, (wanted.get(kind) ?? new Set()).add(id));
    }
    const found = new Map<string, ServerItem>();
    for (const [kind, ids] of wanted) {
      const groups = [...this.#groups.values()].filter((group) => group.kind === kind).reverse();
      for (const [index, group] of groups.entries()) {
        if (ids.size === 0) break;
        const open = index === 0 ? this.#whole(group.n) : this.#peek(group.n);
        for (const [at, [id]] of open.toc.entries()) {
          if (!ids.delete(id)) continue;
          this.#where.set(itemKey(kind, id), group.n);
          found.set(itemKey(kind, id), itemAt(group.n, this.#whole(group.n), at));
        }
      }
    }
    return found;
  }

  /**
   * 1件の新しい姿を置く。`read` で探した1件だけを、置ける（探していない1件を足すと、同じ1件が、2か所に入りうる）。
   * 前からある1件は、その場で書き換える。新しい1件は、その種類の、いちばん新しいまとまりに足す（入らなければ、新しいまとまりを作る）。
   * 書き換えて、まとまりの大きさを越えるときは、その1件を、いちばん新しいまとまりへ移す（1件だけのまとまりは、越えてよい）。
   */
  put(item: ServerItem): void {
    const key = itemKey(item.kind, item.id);
    const at = this.#where.get(key);
    if (at === undefined) throw new Error('sync store: an item was written without being read');
    const entry: Entry = [item.id, item.seq, item.deletedAt];
    const line = JSON.stringify(item);
    if (at !== null) {
      const open = this.#whole(at);
      const index = open.toc.findIndex(([id]) => id === item.id);
      open.dirty = true;
      if (open.toc.length === 1 || sizeOf(open.lines) - (open.lines[index] as string).length + line.length <= this.#size) {
        open.toc[index] = entry;
        open.lines[index] = line;
        return;
      }
      open.toc.splice(index, 1);
      open.lines.splice(index, 1);
    }
    const last = this.#tails.get(item.kind);
    let tail = last === undefined ? undefined : this.#whole(last);
    let n = last;
    if (tail === undefined || n === undefined || sizeOf(tail.lines) + 1 + line.length > this.#size) {
      n = this.#next;
      this.#next += 1;
      tail = { kind: item.kind, toc: [], lines: [], dirty: true };
      this.#open.set(n, tail);
      this.#tails.set(item.kind, n);
    }
    tail.toc.push(entry);
    tail.lines.push(line);
    tail.dirty = true;
    this.#where.set(key, n);
  }

  /** 変わったまとまりを書く（空になったまとまりは、行を消す）。一覧を、書いた中身に合わせる。1回だけ呼ぶ。このあとは、置かない。 */
  flush(): void {
    for (const [n, open] of this.#open) {
      if (!open.dirty) continue;
      const whole = this.#whole(n);
      if (whole.toc.length === 0) {
        this.#sql.exec(`DELETE FROM sync_groups WHERE n = ?`, n);
        this.#groups.delete(n);
      } else {
        this.#sql.exec(
          `INSERT INTO sync_groups (n, toc, body) VALUES (?, ?, ?) ON CONFLICT (n) DO UPDATE SET toc = excluded.toc, body = excluded.body`,
          n,
          JSON.stringify(whole.toc),
          whole.lines.join('\n'),
        );
        this.#groups.set(n, { n, kind: whole.kind, ...outline(whole.toc) });
      }
    }
  }

  /**
   * `cursor` より後の1件を、番号の順に、大きさの目安（`limit`）を越える所まで読む。`complete` は、その先が無いこと。
   * `cursor` より後の1件を持つまとまりを、いちばん小さい番号の順に読む。まだ読んでいないまとまりの1件は、どれも、
   * 次に読むまとまりの、いちばん小さい番号より前には無い。それより前の1件が、目安を越えるだけ集まったら、そこで止める
   * （まとめて入れた1件は、番号の続いたまとまりに並ぶので、全部を受け取り直す端末にも、1回に、少しのまとまりしか読まない）。
   * 大きさは、文字の数で数える（バイトの数より、大きくならないので、足りないうちに止めることは無い）。
   */
  after(cursor: number, limit: number): { readonly candidates: ServerItem[]; readonly complete: boolean } {
    const groups = [...this.#groups.values()].filter((group) => group.max > cursor).sort((a, b) => a.min - b.min);
    const read: { readonly item: ServerItem; readonly size: number }[] = [];
    const inOrder = (rows: typeof read): ServerItem[] => rows.map((row) => row.item).sort((a, b) => a.seq - b.seq);
    for (const group of groups) {
      const ready = read.filter((row) => row.item.seq < group.min);
      if (ready.reduce((sum, row) => sum + row.size, 0) > limit) return { candidates: inOrder(ready), complete: false };
      const open = this.#whole(group.n);
      for (const [at, [, seq]] of open.toc.entries()) {
        if (seq <= cursor) continue;
        read.push({ item: itemAt(group.n, open, at), size: (open.lines[at] as string).length });
      }
    }
    return { candidates: inOrder(read), complete: true };
  }

  /**
   * 掃除してよい、消した印を、`most` 個まで、まとまりから外して、返す（外したまとまりを書くのは、`flush`）。
   * いちばん古い印を持つまとまりから見る。まとまりの中では、消した時刻の古い順。掃除するものが無ければ、まとまりを読まない。
   */
  purge(now: number, most: number): ServerItem[] {
    const due = (deletedAt: number | null): boolean => isPurgeable({ deletedAt }, now);
    const groups = [...this.#groups.values()].filter((group) => due(group.gone)).sort((a, b) => (a.gone as number) - (b.gone as number));
    const removed: ServerItem[] = [];
    for (const group of groups) {
      if (removed.length >= most) break;
      const open = this.#whole(group.n);
      const picked = open.toc
        .map(([, , deletedAt], at) => ({ at, deletedAt }))
        .filter((entry) => due(entry.deletedAt))
        .sort((a, b) => (a.deletedAt as number) - (b.deletedAt as number))
        .slice(0, most - removed.length);
      for (const { at } of picked) removed.push(itemAt(group.n, open, at));
      // 後ろから外す（前から外すと、位置がずれる）。
      for (const at of picked.map((entry) => entry.at).sort((a, b) => b - a)) {
        open.toc.splice(at, 1);
        open.lines.splice(at, 1);
      }
      open.dirty = true;
    }
    return removed;
  }
}

/** 利用者1人分の、同期の保存。Durable Object の中で、1つ作って使う。 */
export class SyncStore {
  readonly #sql: SqlStorage;
  readonly #atomic: <T>(run: () => T) => T;
  readonly #kinds: SyncKinds;
  readonly #quota: SyncQuota;
  readonly #newEpoch: () => string;
  readonly #purgeChunk: number;
  readonly #groupSize: number;

  constructor(storage: DurableObjectStorage, quota: SyncQuota, options: SyncStoreOptions = {}) {
    this.#sql = storage.sql;
    this.#atomic = (run) => storage.transactionSync(run);
    this.#kinds = options.kinds ?? SYNC_KINDS;
    this.#quota = quota;
    this.#newEpoch = options.newEpoch ?? (() => crypto.randomUUID());
    this.#purgeChunk = options.purgeChunk ?? PURGE_CHUNK;
    this.#groupSize = options.groupSize ?? GROUP_SIZE;
  }

  /** 台帳の行を読む。まだ無ければ、null。形に合わなければ、止まる。 */
  #stored(): Ledger | null {
    const row = this.#sql.exec<{ body: string }>(`SELECT body FROM sync_ledger WHERE id = 1`).toArray()[0];
    return row === undefined ? null : ledgerSchema.parse(JSON.parse(row.body));
  }

  /** 新しい台帳（まだ、保存していない）。世代の名前は、でたらめに作る。 */
  #fresh(): Ledger {
    return { meta: newServerMeta(epochSchema.parse(this.#newEpoch())), next: 1, groups: [] };
  }

  #save(ledger: Ledger): void {
    this.#sql.exec(
      `INSERT INTO sync_ledger (id, body) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body`,
      JSON.stringify(ledger),
    );
  }

  /**
   * 端末からの要求を、1つ受ける（`memory.ts` の `serve` と同じ手順）。
   * `body` は、形の確かめの前の値（合わなければ、null を返して、何も読まない）。`pullBytes` は、試験が、返す分を小さく区切るときにだけ渡す。
   * その端末が、つないだ端末かは、ここでは見ない（見るのは、user-store.ts の `sync`。形を確かめたあと、`answer` を呼ぶ前）。
   */
  serve(body: unknown, now: number, pullBytes: number = SYNC_LIMITS.pullBytes): SyncResponse | null {
    const request = readRequest(body);
    return request === null ? null : this.answer(request, now, pullBytes);
  }

  /**
   * 形を確かめた要求（`readRequest` を通したもの）を、1つ受ける。
   * だれの入れ物かは、呼ぶ側が、ログインから決める（ここは、1人分）。送りの覚えは、要求に載っている、端末の保存の名前で引く。
   */
  answer(request: SyncRequest, now: number, pullBytes: number = SYNC_LIMITS.pullBytes): SyncResponse {
    return this.#atomic(() => {
      const stored = this.#stored();
      const ledger = stored ?? this.#fresh();
      const refused = gate(ledger.meta, request);
      if (refused !== null) {
        if (stored === null) this.#save(ledger);
        return refused;
      }
      const work = new Work(this.#sql, ledger, this.#groupSize);
      const applied = applyBatch(this.#kinds, ledger.meta, work.read(request.changes), request, now, this.#quota);
      for (const item of applied.written) work.put(item);
      // 先に書いて、一覧を直してから、返す分を読む（いま入れた1件も、返す分に入る）。
      work.flush();
      // 1件でも入れば、台帳も変わる（通し番号と、送りの覚え）。受け取るだけの要求では、台帳も、書かない。
      if (stored === null || applied.meta !== ledger.meta) this.#save({ meta: applied.meta, ...work.listing() });
      const { candidates, complete } = work.after(request.cursor, pullBytes);
      return respond(applied, pageRows(candidates, complete, request.cursor, applied.meta.seq, pullBytes));
    });
  }

  /**
   * 決めた日数が過ぎた、消した印を掃除する（`memory.ts` の `purge`。1回に消す数を限る）。消した数を返す。
   * 要求に答えたあとで呼ぶ。0 が返るまで、何回呼んでもよい。
   * 掃除するものが無ければ、台帳の1行を読むだけで、何も書かない（要求のたびに呼んでも、重くならない）。
   */
  purge(now: number): number {
    return this.#atomic(() => {
      const ledger = this.#stored();
      if (ledger === null) return 0;
      const work = new Work(this.#sql, ledger, this.#groupSize);
      const removed = work.purge(now, this.#purgeChunk);
      if (removed.length === 0) return 0;
      work.flush();
      this.#save({ meta: afterPurge(ledger.meta, removed), ...work.listing() });
      return removed.length;
    });
  }

  /** 写しの様子を、数える。まとまりの行を、全部読む。何も変えない。壊れていても、投げない（`whole` が false。数えられた分だけを返す）。 */
  inspect(): CopyShape {
    let ledger: Ledger | null = null;
    let whole = true;
    try {
      ledger = this.#stored();
    } catch {
      whole = false;
    }
    const listed = new Map(ledger?.groups.map((group) => [group.n, group]));
    const kinds: Record<string, { live: number; gone: number; odd: number }> = {};
    const known = new Set<string>();
    let [bytes, stray] = [0, 0];
    for (const row of this.#sql.exec<{ n: number; toc: string; body: string }>(`SELECT n, toc, body FROM sync_groups`)) {
      const group = listed.get(row.n);
      if (group === undefined) {
        stray += 1;
        continue;
      }
      listed.delete(row.n);
      try {
        const toc = JSON.parse(row.toc) as Entry[];
        const lines = row.body.split('\n');
        const now = outline(toc);
        if (now.min !== group.min || now.max !== group.max || now.gone !== group.gone || lines.length !== toc.length) whole = false;
        for (const at of toc.keys()) {
          const item = itemAt(row.n, { kind: group.kind, toc, lines, dirty: false }, at);
          const count = (kinds[item.kind] ??= { live: 0, gone: 0, odd: 0 });
          bytes += costOf(item);
          if (known.has(itemKey(item.kind, item.id)) || item.seq > (ledger as Ledger).meta.seq) whole = false;
          known.add(itemKey(item.kind, item.id));
          if (item.value === null) count.gone += 1;
          else {
            count.live += 1;
            if (kindOf(this.#kinds, item.kind)?.idOf(item.value) !== item.id) count.odd += 1;
          }
        }
      } catch {
        whole = false;
      }
    }
    // 一覧にあるのに、行が無い・行があるのに、台帳が無い。
    if (listed.size > 0 || (ledger === null && stray > 0)) whole = false;
    const sent = Object.values(ledger?.meta.batches ?? {}).map((receipt) => receipt.at);
    return { whole, kinds, bytes, stray, changedAt: sent.length === 0 ? null : Math.max(...sent) };
  }

  /**
   * 保存を、前の時点に戻したあとで、1回呼ぶ（世代を変える。DK-0053）。呼ぶのは、入れ物が起きて、戻ったことに気づいた所
   * （user-store.ts。DK-0094）。
   * 呼ばないと、戻す前の番号を覚えている端末が、戻ったことに気づかない。
   */
  markRestored(epoch: string = this.#newEpoch()): void {
    // 形に合わない名前は、書く前に断る（書いてしまうと、台帳が読めなくなって、全部の要求が止まる）。
    const name = epochSchema.parse(epoch);
    this.#atomic(() => {
      const ledger = this.#stored() ?? this.#fresh();
      this.#save({ ...ledger, meta: markRestored(ledger.meta, name) });
    });
  }
}
