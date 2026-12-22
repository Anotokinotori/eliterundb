// 週ごとの写しの、入れ物（Durable Object。SQLite。DK-0084）。Worker に、1つだけ（名前は、backups.ts の `BACKUP_STORE_NAME`）。
//
// - 呼べるのは、この Worker の中のコードだけ。呼ぶ所は、backups.ts の関数（間隔・残す長さ・止めているときの決まりも、そこ）。
// - 共有のデータ（D1）は、ここが、自分の縛りで読む（写しの中身は、Worker との呼び出しを、通らない）。書くのは、この入れ物の中だけ。
// - 1回分は、読み終えて、小分けにしてから、1つの取引で入れ、同じ取引の中で、読み返して比べる。途中で落ちた・返らなかった回は、
//   何も残らない（使える写しと、見まちがえるものが、できない）。
// - 重なって呼ばれても、写しは、1つ（入れる直前に、もう1度、前の写しから1週間たっているかを見る）。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（user/schema.ts の `migrate`。足し方の決まりも、同じ）。
import { DurableObject } from 'cloudflare:workers';
import { reportFailure, sealed } from '../refuse.ts';
import { shared } from '../shared/db.ts';
import { migrate } from '../user/schema.ts';
import { missingTables, pack, type PackedCopy, type PackedTable, readShared, unpack } from './backup-format.ts';
import { type Backup, BACKUP_EVERY_MS, BACKUP_KEEP_MS, BACKUP_READ_WAIT_MS, BACKUP_USABLE_MS, within } from './backups.ts';

/** 表の形の版ごとの、当てる文（前から、1・2…。済んだ行は、書き換えない）。 */
export const BACKUP_SCHEMA: readonly (readonly string[])[] = [
  // 1：写し1つに、`backups` の1行（`taken_at` は、取り始めた時刻。1970 年からのミリ秒。`tables` は、目次の JSON）と、`parts` の数行。
  [
    `CREATE TABLE backups (taken_at INTEGER PRIMARY KEY, version INTEGER NOT NULL, tables TEXT NOT NULL) STRICT`,
    `CREATE TABLE parts (taken_at INTEGER NOT NULL REFERENCES backups (taken_at) ON DELETE CASCADE, seq INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY (taken_at, seq)) STRICT`,
  ],
];

const NEWEST = `SELECT MAX(taken_at) AS at FROM backups`;
const ADD = `INSERT INTO backups (taken_at, version, tables) VALUES (?, ?, ?)`;
const ADD_PART = `INSERT INTO parts (taken_at, seq, body) VALUES (?, ?, ?)`;
const LIST = `SELECT taken_at, version, tables FROM backups ORDER BY taken_at DESC`;
const PARTS = `SELECT body FROM parts WHERE taken_at = ? ORDER BY seq`;
// 小分けも、一緒に消える（外部キー）。
const SWEEP = `DELETE FROM backups WHERE taken_at <= ?`;

type Row = { taken_at: number; version: number; tables: string };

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
      const copy = await within(
        shared.open(this.env).then((db) => readShared(db)),
        BACKUP_READ_WAIT_MS,
      );
      // 開けたあとは、どの表もあるはず。無いまま取ると、組み直したときに、その表が、黙って空になる。
      if (missingTables(copy).length > 0) throw new Error('shared data lacks a table');
      this.#add(now, await pack(copy));
    });
  }

  /** 写しの一覧（新しい順）。中身を読んで、そろっているかを確かめる。 */
  async list(now: number): Promise<readonly Backup[]> {
    return this.#guarded(async () => {
      const backups: Backup[] = [];
      for (const row of this.ctx.storage.sql.exec<Row>(LIST).toArray()) {
        const { taken_at: takenAt, version } = row;
        let tables: readonly PackedTable[] = [];
        let whole = false;
        try {
          tables = JSON.parse(row.tables) as readonly PackedTable[];
          await unpack({ version, tables, bodies: this.#bodies(takenAt) });
          whole = true;
        } catch {
          // 1つが壊れていても、ほかの写しは、見せる。
        }
        backups.push({ takenAt, version, tables: tables.map(({ name, rows }) => ({ name, rows })), whole, usable: whole && now - takenAt < BACKUP_USABLE_MS });
      }
      return backups;
    });
  }

  #due(now: number): boolean {
    const { at } = this.ctx.storage.sql.exec<{ at: number | null }>(NEWEST).one();
    return at === null || now - at >= BACKUP_EVERY_MS;
  }

  #bodies(takenAt: number): string[] {
    return this.ctx.storage.sql.exec<{ body: string }>(PARTS, takenAt).toArray().map((row) => row.body);
  }

  #add(takenAt: number, packed: PackedCopy): void {
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      // 読んでいるあいだに、ほかの呼び出しが、先に入れた。
      if (!this.#due(takenAt)) return;
      const tables = JSON.stringify(packed.tables);
      sql.exec(ADD, takenAt, packed.version, tables);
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
