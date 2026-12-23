// 共有のデータ（D1。DK-0009）の、つなぎ方と、表の作り方・直し方（DK-0068）。
//
// - 表の直しは、番号つきの一覧（MIGRATIONS）。添え字 + 1 が、表の版。済んだ行は、書き換えない。足すだけ。
// - Worker が、実行環境ごとに、最初に使うときに、今の版を読み、足りない直しを、順に当てる（`shared`）。
// - 1つの直しは、1つの batch（1つの取引）。先頭で、版の表に、その番号を書く（主キー）。同時に当てようとした
//   もう片方は、そこで落ちて、丸ごと戻る。読み直して、進んでいれば、続ける。
// - 表のほうが新しい（前の版のコードに戻した）ときは、そのまま使う。なので、直しは、前の版のコードが動く形にする。
// - 当てられなければ、投げる（道は、落ちたときの断りを返す）。「済んだ」の印は立てず、次の要求が、もう一度、試す。
// - 実行環境の中で、進行中の処理を、要求をまたいで持ち回らない。持つのは、「済んだ」の印だけ。
// - 当て終えたあとの道は、版を読むだけ（書かない）。書くのは、版の表がまだ無いときと、当てていない直しがあるとき。
//   そのときは、読むだけの方法の道でも、ログインの前の要求でも、書く（入口の決まりの、分かったうえでの例外。entry.ts）。
//   書く中身は、ここの一覧だけで決まり、要求の中身は、使わない。直しが落ち続けるあいだは、要求のたびに、試す。

/** D1 のうち、ここで使う部分（Workers だけにある型を、画面の型の確かめに出さない。api.ts の注釈）。 */
export type SharedStatement = {
  bind(...values: unknown[]): SharedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  run(): Promise<unknown>;
};
export type SharedDb = {
  prepare(sql: string): SharedStatement;
  batch(statements: SharedStatement[]): Promise<unknown[]>;
};

export type SharedBindings = {
  /** 共有のデータ（wrangler.jsonc の d1_databases）。 */
  DB?: SharedDb;
};

/** 表の直し、1つ分。SQL の文を、1つずつ。 */
export type Migration = readonly string[];

/**
 * 表の直しの一覧。表は、それを使う機能の作業で足す。
 * - 時刻の列は、1970 年からのミリ秒（`Date.now()` の数）。
 * - 前からある表を指す外部キーは、`REFERENCES 表 (主キーの列) ON DELETE CASCADE` の形だけ（指された行を消すと、指す行も消える。
 *   前の版のコードが、指された行を、消せなくならない）。指される主キーの値は、書き換えない。
 * - 共有のデータを書くコードは、`REPLACE` を使わない（重なった行を、消してから入れるので、その行を指す行が、一緒に消える。
 *   重なったら書き換える形は、`ON CONFLICT … DO UPDATE`）。試験が、コードを読んで留める（apps/server/scripts/sql.test.mjs）。
 */
export const MIGRATIONS: readonly Migration[] = [
  // 版 1：アカウントと、ログイン（DK-0069）。
  // - accounts：1人に、1行。`id` は、でたらめな番号（Discord の番号を付け替えても、変わらない）。`admitted_at` は、入室を許可した時刻
  //   （許可していなければ、NULL）。
  // - sessions：ログイン1つに、1行。持つのは、合言葉そのものでなく、そのハッシュ。`epoch` は、作ったときの、ログインの代。
  [
    `CREATE TABLE accounts (id TEXT NOT NULL PRIMARY KEY, discord_id TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, admitted_at INTEGER) STRICT`,
    `CREATE TABLE sessions (token_hash TEXT NOT NULL PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE, epoch TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL) STRICT`,
    `CREATE INDEX sessions_account ON sessions (account_id)`,
  ],
  // 版 2：入室の申請（DK-0071）。
  // - applications：申請1つに、1行（1人に、1つまで）。関所の形が `approval` のあいだに、アカウントを作るとき、一緒に入る
  //   （入口の鍵を出した人だけ）。
  //   `discord_name` は、申請のときの、Discord のユーザー名（受け取れなかったときは、空）。アカウントを消すと、一緒に消える。
  [`CREATE TABLE applications (account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE, discord_name TEXT NOT NULL, applied_at INTEGER NOT NULL) STRICT`],
  // 版 3：管理の確かめ（DK-0072）と、声をかけた人の控え（DK-0073）。
  // - admin_checks：管理者のログイン1つに、1行まで。`session` は、ログインの行（`sessions`）の番号。ログインの行を消すと、一緒に消える。
  //   `challenge`・`challenge_expires_at` は、パスキーの確かめの途中の、挑戦の値と、その期限（確かめたら、消す）。
  //   `checked_until` は、パスキーの確かめが、効く期限（確かめていなければ、NULL）。
  // - invitations：声をかけた人の、Discord の番号（SEC-DEC-0018 の5）。アカウントより先に入るので、アカウントは、指さない。
  [
    `CREATE TABLE admin_checks (session TEXT NOT NULL PRIMARY KEY REFERENCES sessions (token_hash) ON DELETE CASCADE, challenge TEXT, challenge_expires_at INTEGER, checked_until INTEGER) STRICT`,
    `CREATE TABLE invitations (discord_id TEXT NOT NULL PRIMARY KEY, invited_at INTEGER NOT NULL) STRICT`,
  ],
  // 版 4：利用を止めた人（DK-0074）と、管理者の操作の履歴（DK-0075）。どちらも、アカウントを指さない（アカウントを消しても、残る）。
  // - suspensions：止めた人の、Discord の番号に、1行。`ends_at` は、止める期限（一時停止。過ぎたら、効かない）。NULL なら、期限が無い（BAN）。
  // - admin_log：管理の操作1つに、1行。入れるだけ（行を消す文は、無い。書き換えるのは、保存期間の過ぎた行の `discord_id` を、空にするときだけ。
  //   admin/log.ts の `forgetNumbers`）。`actor` は、操作した管理者の、アカウントの番号。
  //   `action` は、操作の名前（admin/log.ts の `ADMIN_ACTIONS`）。相手は、アカウントの番号（`account_id`）か、Discord の番号
  //   （`discord_id`）の、どちらか。相手の無い操作（`recovery-apply`・`recovery-restore`。DK-0083・DK-0091）と、ゲームの表の操作（版 7 の `subject`）では、どちらも、NULL。`ends_at` は、止めたときの期限（ほかの操作では、NULL）。
  [
    `CREATE TABLE suspensions (discord_id TEXT NOT NULL PRIMARY KEY, suspended_at INTEGER NOT NULL, ends_at INTEGER) STRICT`,
    `CREATE TABLE admin_log (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, account_id TEXT, discord_id TEXT, ends_at INTEGER) STRICT`,
  ],
  // 版 5：退会の予約（DK-0082）。
  // - withdrawals：退会を選んだ人に、1行。`requested_at` は、選んだ時刻。`due_at` は、消す時刻。`erasing_at` は、消し始めた時刻
  //   （まだなら、NULL。付いたら、取り消せない。消し直すたびに、新しくなる）。アカウントを消すと、一緒に消える。
  [`CREATE TABLE withdrawals (account_id TEXT NOT NULL PRIMARY KEY REFERENCES accounts (id) ON DELETE CASCADE, requested_at INTEGER NOT NULL, due_at INTEGER NOT NULL, erasing_at INTEGER) STRICT`],
  // 版 6：前の時点に戻ったことに気づくための、印（DK-0090。recovery/pulse.ts）。
  // - pulse：1行だけ。`at` は、時刻で動く処理が、1時間ごとに進める時刻。`back_to`・`back_at` は、この共有のデータを、最後に、前の時点に
  //   戻したときの、戻した先と、戻した時刻（戻したことが無ければ、どちらも NULL）。
  [`CREATE TABLE pulse (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL, back_to INTEGER, back_at INTEGER) STRICT`],
  // 版 7：ゲームの中のもの（キャラ・武器・聖遺物のセット）の表の、はじめの表に重ねる分（DK-0099・DK-0101）。
  // - catalog_entries：もの1つに、1行（`kind` は種類、`key` は名前）。置くのは、はじめの表と違うものだけ。`entry` は、承認した中身（JSON。
  //   無ければ、NULL）。`found` は、取得元で見つけた、承認した中身と違う中身（JSON。無ければ、NULL）と、`found_at` は、見つけた時刻。
  //   `declined_at` は、`found` を断った時刻（断っていなければ、NULL）。
  // - catalog_state：1行だけ。取得元の様子（catalog/watch.ts）。
  // - admin_log の `subject`：表の操作の、相手（種類と、名前と、選んだ分け）。ほかの操作では、NULL。
  [
    `CREATE TABLE catalog_entries (kind TEXT NOT NULL, key TEXT NOT NULL, entry TEXT, found TEXT, found_at INTEGER, declined_at INTEGER, PRIMARY KEY (kind, key)) STRICT`,
    `CREATE TABLE catalog_state (id INTEGER PRIMARY KEY CHECK (id = 1), checked_at INTEGER, failure TEXT, failed_at INTEGER, missing TEXT, unreadable TEXT) STRICT`,
    `ALTER TABLE admin_log ADD COLUMN subject TEXT`,
  ],
  // 版 8：地図の敵の種類の、追加の分類（DK-0116）。
  // - enemy_kind_sets：管理者が決めるたびに、1行足す（書き換えない。効くのは、番号のいちばん大きい行。戻すのも、前の中身で、1行足す）。
  //   `kinds` は、決めた中身の全部（JSON。形は、admin/enemyKinds.ts）。`decided_at` は、決めた時刻（前の行より、必ず大きい）。
  [`CREATE TABLE enemy_kind_sets (id INTEGER PRIMARY KEY, decided_at INTEGER NOT NULL, kinds TEXT NOT NULL) STRICT`],
];

/**
 * 表ごとに、週ごとの写し（recovery/backup-format.ts。DK-0084）に、入れるか。`take`：入れる。`skip`：入れない（戻したあとは、空）。
 * 表を足したら、ここにも書く（書いていないと、試験が止まる。shared/db.test.ts）。`take` の表が、共有のデータに無いあいだは、写しを取らない。
 * - `sessions`・`admin_checks` は、入れない：戻したあとの当て直し（recovery/reapply.ts）が、ログインの行を、全部消す。
 *   全員が、ログインし直す。
 * - `pulse` は、入れない：写しから戻す所（recovery/rebuild.ts）が、戻した時刻で、書き直す。
 * - `catalog_state` は、入れない：次に取得元を見たときに、書き直す。
 */
export const SHARED_TABLES: Readonly<Record<string, 'take' | 'skip'>> = {
  schema_versions: 'take',
  accounts: 'take',
  sessions: 'skip',
  applications: 'take',
  admin_checks: 'skip',
  invitations: 'take',
  suspensions: 'take',
  admin_log: 'take',
  withdrawals: 'take',
  pulse: 'skip',
  catalog_entries: 'take',
  catalog_state: 'skip',
  enemy_kind_sets: 'take',
};

/**
 * 写しに入れる表（`take`）の、列と、その列を足した版。写しの形が、その版の形と、同じかを見る（recovery/backup-format.ts の
 * `misfitOf`。DK-0091）。表・列を足したら、ここにも書く（違うと、試験が止まる。shared/db.test.ts）。
 */
export const SHARED_COLUMNS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  schema_versions: { version: 1 },
  accounts: { id: 1, discord_id: 1, created_at: 1, admitted_at: 1 },
  applications: { account_id: 2, discord_name: 2, applied_at: 2 },
  invitations: { discord_id: 3, invited_at: 3 },
  suspensions: { discord_id: 4, suspended_at: 4, ends_at: 4 },
  admin_log: { id: 4, at: 4, actor: 4, action: 4, account_id: 4, discord_id: 4, ends_at: 4, subject: 7 },
  withdrawals: { account_id: 5, requested_at: 5, due_at: 5, erasing_at: 5 },
  catalog_entries: { kind: 7, key: 7, entry: 7, found: 7, found_at: 7, declined_at: 7 },
  enemy_kind_sets: { id: 8, decided_at: 8, kinds: 8 },
};

/** 版の表を作る文と、当てた版を書く文（写しから戻す所〔recovery/rebuild.ts〕も使う）。 */
export const CREATE_VERSIONS = `CREATE TABLE IF NOT EXISTS schema_versions (version INTEGER PRIMARY KEY) STRICT`;
const READ_VERSION = `SELECT MAX(version) AS version FROM schema_versions`;
export const WRITE_VERSION = `INSERT INTO schema_versions (version) VALUES (?)`;

async function readVersion(db: SharedDb): Promise<number> {
  return (await db.prepare(READ_VERSION).first<{ version: number | null }>())?.version ?? 0;
}

/** 今の版。読めなければ、版の表を作ってから、読み直す（表が無いのか、ほかの不調かは、見分けない。不調なら、ここでも落ちる）。 */
async function versionOf(db: SharedDb): Promise<number> {
  try {
    return await readVersion(db);
  } catch {
    await db.prepare(CREATE_VERSIONS).run();
    return readVersion(db);
  }
}

/** 足りない直しを、順に当てる。返すのは、当て終えたあとの版。 */
export async function migrate(db: SharedDb, migrations: readonly Migration[] = MIGRATIONS): Promise<number> {
  let at = await versionOf(db);
  while (at < migrations.length) {
    const next = at + 1;
    const statements = migrations[at] ?? [];
    try {
      await db.batch([db.prepare(WRITE_VERSION).bind(next), ...statements.map((statement) => db.prepare(statement))]);
      at = next;
    } catch (error) {
      // ほかの実行環境が、先に当てたのかもしれない。読み直して、進んでいなければ、この直しが、当てられない。
      const now = await readVersion(db);
      if (now < next) throw error;
      at = now;
    }
  }
  return at;
}

/** 共有のデータの入口を作る（試験は、直しの一覧を渡して、自分の入口を作る）。 */
export function sharedData(migrations: readonly Migration[] = MIGRATIONS) {
  let settled = false;
  const bound = (env: SharedBindings | undefined): SharedDb => {
    const db = env?.DB;
    if (db === undefined) throw new Error('shared data is not bound');
    return db;
  };
  return {
    /** 表が、このコードの求める版まで来ている、共有のデータ。 */
    async open(env: SharedBindings | undefined): Promise<SharedDb> {
      const db = bound(env);
      if (!settled) {
        await migrate(db, migrations);
        settled = true;
      }
      return db;
    },
    /** 今の版を、読みに行く（「済んだ」の印に頼らない）。足りない直しがあれば、当てる。返すのは、表の版。 */
    async check(env: SharedBindings | undefined): Promise<number> {
      const version = await migrate(bound(env), migrations);
      settled = true;
      return version;
    },
  };
}

/** この Worker の、共有のデータ。 */
export const shared = sharedData();
