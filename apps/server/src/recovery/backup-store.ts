// 週ごとの写しの、入れ物（Durable Object。SQLite。DK-0084）。Worker に、1つだけ（名前は、backups.ts の `BACKUP_STORE_NAME`）。
//
// - 呼べるのは、この Worker の中のコードだけ。呼ぶ所は、backups.ts の関数（間隔・残す長さ・止めているときの決まりも、そこ）。
// - 共有のデータ（D1）は、ここが、自分の縛りで読む（写しの中身は、Worker との呼び出しを、通らない）。書くのは、この入れ物の中と、
//   写しから戻すとき（`restoreFrom`。rebuild.ts）の、共有のデータだけ。
// - 前の時点に戻って、まだ、記録を当て直していない（中身を失っている）共有のデータは、写しにしない（印を見る。pulse.ts。DK-0090）：
//   戻す前の写しと、見まちがえると、足し直す人が、抜ける。
// - 手で取った写し（`take`）は、週の数え方に入れない。数に上限があり、いっぱいなら、断る（古いものを、押し出さない）。
// - 1回分は、読み終えて、小分けにしてから、1つの取引で入れ、同じ取引の中で、読み返して比べる。途中で落ちた・返らなかった回は、
//   何も残らない（使える写しと、見まちがえるものが、できない）。
// - 重なって呼ばれても、写しは、1つ（入れる直前に、もう1度、前の写しから1週間たっているかを見る）。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（user/schema.ts の `migrate`。足し方の決まりも、同じ）。
import { DurableObject } from 'cloudflare:workers';
import { reportFailure, sealed } from '../refuse.ts';
import { MIGRATIONS, shared } from '../shared/db.ts';
import { migrate } from '../user/schema.ts';
import { misfitOf, pack, type PackedCopy, type PackedTable, readShared, type SharedCopy, unpack } from './backup-format.ts';
import { type Backup, BACKUP_EVERY_MS, BACKUP_KEEP_MS, BACKUP_READ_WAIT_MS, BACKUP_USABLE_MS, BACKUPS_BY_HAND, type Compared, type RestoreOrder, type Restored, type Taken, within } from './backups.ts';
import { differencesOf, peopleOf, type Person } from './compare.ts';
import { type Restore, seenOf } from './cuts.ts';
import { isDiscarded, readPulse, standingOf } from './pulse.ts';
import { rebuildFrom } from './rebuild.ts';

/** 表の形の版ごとの、当てる文（前から、1・2…。済んだ行は、書き換えない）。 */
export const BACKUP_SCHEMA: readonly (readonly string[])[] = [
  // 1：写し1つに、`backups` の1行（`taken_at` は、取り始めた時刻。1970 年からのミリ秒。`tables` は、目次の JSON）と、`parts` の数行。
  [
    `CREATE TABLE backups (taken_at INTEGER PRIMARY KEY, version INTEGER NOT NULL, tables TEXT NOT NULL) STRICT`,
    `CREATE TABLE parts (taken_at INTEGER NOT NULL REFERENCES backups (taken_at) ON DELETE CASCADE, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (taken_at, seq)) STRICT`,
  ],
  // 2：手で取った写しの印（1）。週ごとに取ったものは、0。
  [`ALTER TABLE backups ADD COLUMN by_hand INTEGER NOT NULL DEFAULT 0`],
];

const NEWEST = `SELECT MAX(taken_at) AS at FROM backups WHERE by_hand = 0`;
const BY_HAND = `SELECT COUNT(*) AS n FROM backups WHERE by_hand = 1`;
const ADD = `INSERT INTO backups (taken_at, version, tables, by_hand) VALUES (?, ?, ?, ?)`;
const ADD_PART = `INSERT INTO parts (taken_at, seq, body) VALUES (?, ?, ?)`;
const LIST = `SELECT taken_at, version, tables, by_hand FROM backups ORDER BY taken_at DESC`;
const ONE = `SELECT taken_at, version, tables, by_hand FROM backups WHERE taken_at = ?`;
const BETWEEN = `SELECT taken_at, version, tables, by_hand FROM backups WHERE taken_at > ? AND taken_at < ? ORDER BY taken_at DESC`;
const PARTS = `SELECT body FROM parts WHERE taken_at = ? ORDER BY seq`;
// 小分けも、一緒に消える（外部キー）。
const SWEEP = `DELETE FROM backups WHERE taken_at <= ?`;

type Row = { taken_at: number; version: number; tables: string; by_hand: number };

/** 戻す先・足し直すもとに、使ってよい形か：表の版が、このコードの知っているもので、形が、その版の形と、同じ。 */
const fits = (copy: SharedCopy): boolean => copy.version <= MIGRATIONS.length && misfitOf(copy).length === 0;

export class BackupStore extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    migrate(ctx.storage, BACKUP_SCHEMA);
  }

  /** 古い写しを消し、前の写しから1週間たっていれば、新しく取る。`paused`（サイトを止めている）なら、取らず、使えなくなったものだけを消す。 */
  async visit(now: number, paused: boolean): Promise<void> {
    await this.#guarded(async () => {
      // 消すのが、先：取るのが、落ちても・返らなくても、期限は守る。
      this.#sweep(now - (paused ? BACKUP_USABLE_MS : BACKUP_KEEP_MS));
      if (paused || !this.#due(now)) return;
      const packed = await this.#copy();
      if (typeof packed === 'string') throw new Error('shared data went back');
      this.#add(now, packed, false);
    });
  }

  /** 手で、今すぐ、写しを取る。取らなかったら、その訳（いっぱい・共有のデータが戻っている・中身を失っている）。 */
  async take(now: number): Promise<Taken> {
    return this.#guarded(async () => {
      const full = () => this.ctx.storage.sql.exec<{ n: number }>(BY_HAND).one().n >= BACKUPS_BY_HAND;
      if (full()) return { refused: 'full' } as const;
      const packed = await this.#copy();
      if (typeof packed === 'string') return { refused: packed };
      // 読んでいるあいだに、ほかの呼び出しが、最後の1つを使った。
      if (full()) return { refused: 'full' } as const;
      this.#add(now, packed, true);
      return { takenAt: now };
    });
  }

  /** 写しの一覧（新しい順）。中身を読んで、そろっているかを確かめる。 */
  async list(now: number): Promise<readonly Backup[]> {
    return this.#guarded(async () => {
      const backups: Backup[] = [];
      for (const row of this.ctx.storage.sql.exec<Row>(LIST).toArray()) {
        const { taken_at: takenAt, version, by_hand: byHand } = row;
        const copy = await this.#read(row);
        const tables = copy?.tables.map(({ name, rows }) => ({ name, rows: rows.length })) ?? [];
        backups.push({ takenAt, version, byHand: byHand === 1, tables, whole: copy !== null, usable: copy !== null && fits(copy) && now - takenAt < BACKUP_USABLE_MS });
      }
      return backups;
    });
  }

  /**
   * 足し直す人を、選ぶ：`after` より後・`until` より前に取った、いちばん新しい写しから（compare.ts の `peopleOf`）。壊れたもの・形の違うもの・
   * 前の復元で捨てた期間のものは、飛ばす。使える写しが無ければ、null。
   */
  async people(after: number, until: number, restores: readonly Restore[]): Promise<readonly Person[] | null> {
    return this.#guarded(async () => (await this.#peopleBetween(after, until, restores))?.people ?? null);
  }

  /**
   * 今の共有のデータの、表ごとの行の数と、戻す前の写しとの違い。比べる写しは、`takenAt` か、`after` と `until` のあいだの、
   * いちばん新しいもの。そのどちらも無い・読めないときは、`differences` が、null。
   */
  async compare(now: number, against: { readonly takenAt: number } | { readonly after: number; readonly until: number } | null): Promise<Compared> {
    return this.#guarded(async () => {
      const present = await within(
        shared.open(this.env).then((db) => readShared(db)),
        BACKUP_READ_WAIT_MS,
      );
      const { sql } = this.ctx.storage;
      const rows = against === null ? [] : 'takenAt' in against ? sql.exec<Row>(ONE, against.takenAt).toArray() : sql.exec<Row>(BETWEEN, against.after, against.until).toArray();
      let differences: Compared['differences'] = null;
      for (const row of rows) {
        const copy = await this.#read(row);
        if (copy === null) continue;
        differences = { takenAt: row.taken_at, ...differencesOf(copy, present, { takenAt: row.taken_at, at: now }) };
        break;
      }
      return { tables: present.tables.map(({ name, rows: all }) => ({ name, rows: all.length })), differences };
    });
  }

  /**
   * その写しから、共有のデータを、組み直す（rebuild.ts。1つの取引）。写しが無い・壊れている・古い・形が違うときは、何も変えずに、その訳。
   * 戻した先より後の写しがあれば、そこにいる人を、足し直す。
   */
  async restoreFrom(takenAt: number, { cuts, restores, by, at, pulseAt }: RestoreOrder, now: number): Promise<Restored> {
    return this.#guarded(async () => {
      const row = this.ctx.storage.sql.exec<Row>(ONE, takenAt).toArray()[0];
      if (row === undefined) return { refused: 'gone' } as const;
      const copy = await this.#read(row);
      if (copy === null || !fits(copy) || now - takenAt >= BACKUP_USABLE_MS) return { refused: 'unusable' } as const;
      const later = await this.#peopleBetween(takenAt, at, restores);
      const { applied, leftOut } = await rebuildFrom(await shared.open(this.env), copy, { takenAt, cuts, people: later?.people ?? [], by, at, pulseAt });
      return { restored: { takenAt, at, applied, leftOut, peopleFrom: later?.takenAt ?? null } };
    });
  }

  /** 共有のデータの、今の姿を、入れ物に入れる形で。戻っている・中身を失っているときは、その名前。形が、版の形と違えば、投げる。 */
  async #copy(): Promise<PackedCopy | 'back' | 'lost'> {
    const { copy, standing } = await within(
      (async () => {
        const db = await shared.open(this.env);
        // 覚えた印を先に、D1 の印を、あとに読む：読むあいだに戻されても、戻ったと見る。
        const seen = await seenOf(this.env);
        const read = await readShared(db);
        return { copy: read, standing: standingOf(seen, await readPulse(db)) };
      })(),
      BACKUP_READ_WAIT_MS,
    );
    if (standing !== 'level') return standing;
    // 開けたあとは、どの表も、どの列も、あるはず。違うまま取ると、組み直したときに、欠ける。
    if (misfitOf(copy).length > 0) throw new Error('shared data has a different shape');
    return pack(copy);
  }

  /** 写し1つの中身。壊れていれば、null（ほかの写しは、見せる・使う）。 */
  async #read({ taken_at: takenAt, version, tables }: Row): Promise<SharedCopy | null> {
    try {
      return await unpack({ version, tables: JSON.parse(tables) as readonly PackedTable[], bodies: this.#bodies(takenAt) });
    } catch {
      return null;
    }
  }

  async #peopleBetween(after: number, until: number, restores: readonly Restore[]): Promise<{ readonly takenAt: number; readonly people: readonly Person[] } | null> {
    for (const row of this.ctx.storage.sql.exec<Row>(BETWEEN, after, until).toArray()) {
      if (isDiscarded(restores, row.taken_at)) continue;
      const copy = await this.#read(row);
      if (copy !== null && fits(copy)) return { takenAt: row.taken_at, people: peopleOf(copy, after) };
    }
    return null;
  }

  #due(now: number): boolean {
    const { at } = this.ctx.storage.sql.exec<{ at: number | null }>(NEWEST).one();
    return at === null || now - at >= BACKUP_EVERY_MS;
  }

  #bodies(takenAt: number): string[] {
    return this.ctx.storage.sql.exec<{ body: string }>(PARTS, takenAt).toArray().map((row) => row.body);
  }

  #add(takenAt: number, packed: PackedCopy, byHand: boolean): void {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      // 読んでいるあいだに、ほかの呼び出しが、先に入れた。
      if (!byHand && !this.#due(takenAt)) return;
      const tables = JSON.stringify(packed.tables);
      sql.exec(ADD, takenAt, packed.version, tables, byHand ? 1 : 0);
      packed.bodies.forEach((body, seq) => void sql.exec(ADD_PART, takenAt, seq, body));
      const stored = this.#bodies(takenAt);
      if (stored.length !== packed.bodies.length || stored.some((body, i) => body !== packed.bodies[i])) throw new Error('backup was not stored as written');
    });
  }

  #sweep(before: number): void {
    this.ctx.storage.sql.exec(SWEEP, before);
  }

  /** 中で落ちたら、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる（user/user-store.ts と同じ）。 */
  async #guarded<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      reportFailure(error, 'backup failed');
      throw sealed(error);
    }
  }
}
