// 試験のための、作り物（DK-0084）。週ごとの写しの束（落ちる・返らないものにできる）と、入れ物の写しを、じかに読む・置く所と、
// 写しだけから、空の共有のデータを組み直す所。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import { env, runInDurableObject } from 'cloudflare:test';
import { migrate, MIGRATIONS, type SharedDb } from '../shared/db.ts';
import { type PackedCopy, type PackedTable, type SharedCopy, unpack } from './backup-format.ts';
import { BACKUP_STORE_NAME, type BackupBindings, type BackupStoreStub } from './backups.ts';

type Backups = NonNullable<BackupBindings['BACKUPS']>;

/** 本物の束を、包む。呼ばれた口を、`happened` に、順に書き留める。`broken` の口は、呼ぶと落ちるか、返らない。 */
export function watchedBackups(real: Backups, broken: Partial<Record<keyof BackupStoreStub, 'fails' | 'hangs'>> = {}, happened: string[] = []): Backups {
  const through =
    <A extends unknown[], T>(method: keyof BackupStoreStub, run: (store: BackupStoreStub, ...args: A) => Promise<T>) =>
    async (...args: A): Promise<T> => {
      happened.push(`backups ${method}`);
      if (broken[method] === 'hangs') return new Promise<never>(() => undefined);
      if (broken[method] === 'fails') throw new Error('fake backups: failed');
      return run(real.get(real.idFromName(BACKUP_STORE_NAME) as never), ...args);
    };
  const stub: BackupStoreStub = { visit: through('visit', (store, now, paused) => store.visit(now, paused)), list: through('list', (store, now) => store.list(now)) };
  return { idFromName: (name) => name, get: () => stub };
}

const store = () => env.BACKUPS.get(env.BACKUPS.idFromName(BACKUP_STORE_NAME));

/** 写しを、全部消す。 */
export const forgetBackups = () => runInDurableObject(store(), (_instance, state) => void state.storage.sql.exec(`DELETE FROM parts; DELETE FROM backups`));

/** 入れ物に残った、その時刻の写しの中身（中身を返す口は、無いので、入れ物の表を、じかに読む）。 */
export async function backupOf(takenAt: number): Promise<SharedCopy> {
  const packed = await runInDurableObject(store(), (_instance, { storage: { sql } }) => {
    const row = sql.exec<{ version: number; tables: string }>(`SELECT version, tables FROM backups WHERE taken_at = ?`, takenAt).one();
    const bodies = sql.exec<{ body: string }>(`SELECT body FROM parts WHERE taken_at = ? ORDER BY seq`, takenAt).toArray();
    return { version: row.version, tables: JSON.parse(row.tables) as PackedTable[], bodies: bodies.map(({ body }) => body) };
  });
  return unpack(packed);
}

/** 写しを、入れ物の表へ、じかに置く（前の版の共有のデータの写しを作るため。入れ物は、いつも、今の版の共有のデータから取る）。 */
export const placeBackup = (takenAt: number, { version, tables, bodies }: PackedCopy) =>
  runInDurableObject(store(), (_instance, { storage: { sql } }) => {
    sql.exec(`INSERT INTO backups (taken_at, version, tables) VALUES (?, ?, ?)`, takenAt, version, JSON.stringify(tables));
    bodies.forEach((body, seq) => void sql.exec(`INSERT INTO parts (taken_at, seq, body) VALUES (?, ?, ?)`, takenAt, seq, body));
  });

/** 共有のデータの表を、全部消す（空のデータベースと、同じにする）。指す表があるうちは消せないので、無くなるまで回す。 */
export async function emptyShared(db: SharedDb): Promise<void> {
  const tables = async () => (await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'`).all<{ name: string }>()).results;
  for (let left = await tables(); left.length > 0; left = await tables()) {
    const dropped = await Promise.allSettled(left.map(({ name }) => db.prepare(`DROP TABLE "${name}"`).run()));
    if (dropped.every((one) => one.status === 'rejected')) throw new Error('cannot empty the shared data');
  }
}

/**
 * 空の共有のデータを、写しだけから組み直す：写しの版まで表を作り、行を入れ、いまの版まで直す。版の表は、表を作るときに入る。
 * 行を入れるのは、1つの batch（外部キーは、終わりに、まとめて確かめさせる）。
 */
export async function rebuild(db: SharedDb, { version, tables }: SharedCopy): Promise<number> {
  await migrate(db, MIGRATIONS.slice(0, version));
  const statements = [db.prepare(`PRAGMA defer_foreign_keys = on`)];
  for (const { name, rows } of tables) {
    if (name === 'schema_versions') continue;
    for (const row of rows) {
      const columns = Object.keys(row);
      statements.push(db.prepare(`INSERT INTO ${name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...Object.values(row)));
    }
  }
  await db.batch(statements);
  return migrate(db);
}
