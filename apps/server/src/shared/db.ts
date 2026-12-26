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
  //   （`discord_id`）の、どちらか。相手の無い操作（`recovery-apply`・`recovery-restore`。DK-0083・DK-0091）と、ゲームの表の操作（版 7 の `subject`）では、どちらも、NULL。記録への操作では、記録を出した人のアカウントの番号と、`subject`。`ends_at` は、止めたときの期限（ほかの操作では、NULL）。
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
  // - admin_log の `subject`：表の操作の、相手（種類と、名前と、選んだ分け）と、記録への操作の、記録の番号。ほかの操作では、NULL。
  [
    `CREATE TABLE catalog_entries (kind TEXT NOT NULL, key TEXT NOT NULL, entry TEXT, found TEXT, found_at INTEGER, declined_at INTEGER, PRIMARY KEY (kind, key)) STRICT`,
    `CREATE TABLE catalog_state (id INTEGER PRIMARY KEY CHECK (id = 1), checked_at INTEGER, failure TEXT, failed_at INTEGER, missing TEXT, unreadable TEXT) STRICT`,
    `ALTER TABLE admin_log ADD COLUMN subject TEXT`,
  ],
  // 版 8：地図の敵の種類の、追加の分類（DK-0116）。
  // - enemy_kind_sets：管理者が決めるたびに、1行足す（書き換えない。効くのは、番号のいちばん大きい行。戻すのも、前の中身で、1行足す）。
  //   `kinds` は、決めた中身の全部（JSON。形は、admin/enemyKinds.ts）。`decided_at` は、決めた時刻（前の行より、必ず大きい）。
  [`CREATE TABLE enemy_kind_sets (id INTEGER PRIMARY KEY, decided_at INTEGER NOT NULL, kinds TEXT NOT NULL) STRICT`],
  // 版 9：公開する記録と、その申請（DK-0125）。中身の分け方は、packages/domain の recordParts.ts。書くのも読むのも、records/ の下。
  // - runners：走者（公開する人）に、1行。`id` は、公開する番号（アカウントの番号とは、別）。`account_id` は、その人のアカウント
  //   （アカウントを消すと、一緒に消える）。`added_on`・`added` は、承認なしで足した日と、その日の回数。
  // - records：掲載した記録1つに、1行。`core`・`extras`・`description`・`link` が、中身。`board`（順位を分ける区分。無ければ NULL）・
  //   `total_ms`・`video`（YouTube の動画の番号）・`route_version` は、中身から作った、引くための欄。
  //   `hidden_at`：管理者が隠した時刻。`dropped_at`・`due_at`：本人が取り下げた時刻と、消す時刻。`erasing_at`：消し始めた時刻
  //   （付いたら、戻せない）。`narrowed_at`：本人が、出す範囲を、最後に狭めた時刻。`revision` は、中身が変わるたびに、1つ進む。
  // - record_runners：記録と走者のつながり。`seat` の 0 は、その記録を出した人。
  // - record_requests：申請1つに、1行。`id` は、新しい記録なら、これから掲載する番号。直す申請なら、直す記録の番号（`fixes` も同じ値）。
  //   `sent_key` は、送り直しを見分ける値。`route` は、中身の `route_version` の、公開する形のルート（JSON。使っていなければ NULL）。
  //   `bytes` は、中身とルートの大きさ。`declined_at`・`declined_for`：断られた時刻と、訳。`revision` の始まりは、records/requests.ts。
  // - public_route_ids：公開に使われた、ルートと版の番号と、使った走者。走者を指さない（走者が消えても、番号は残る）。
  // - public_routes・public_route_versions：公開したルートの、見出しと、版。版は、作ったら変えない。索引は、走者を消すときに、一緒に消える行を引く。
  [
    `CREATE TABLE runners (id TEXT NOT NULL PRIMARY KEY, account_id TEXT UNIQUE REFERENCES accounts (id) ON DELETE CASCADE, ja TEXT NOT NULL, romaji TEXT NOT NULL, made_at INTEGER NOT NULL, added_on TEXT, added INTEGER NOT NULL) STRICT`,
    `CREATE TABLE records (id TEXT NOT NULL PRIMARY KEY, core TEXT NOT NULL, extras TEXT NOT NULL, description TEXT, link TEXT, board TEXT, total_ms INTEGER NOT NULL, video TEXT, route_version TEXT, hidden_at INTEGER, dropped_at INTEGER, due_at INTEGER, erasing_at INTEGER, narrowed_at INTEGER, revision INTEGER NOT NULL, published_at INTEGER NOT NULL, changed_at INTEGER NOT NULL) STRICT`,
    `CREATE INDEX records_route_version ON records (route_version)`,
    `CREATE TABLE record_runners (record_id TEXT NOT NULL REFERENCES records (id) ON DELETE CASCADE, seat INTEGER NOT NULL, runner_id TEXT NOT NULL REFERENCES runners (id) ON DELETE CASCADE, PRIMARY KEY (record_id, seat)) STRICT`,
    `CREATE INDEX record_runners_runner ON record_runners (runner_id, record_id)`,
    `CREATE TABLE record_requests (id TEXT NOT NULL PRIMARY KEY, fixes TEXT UNIQUE REFERENCES records (id) ON DELETE CASCADE, account_id TEXT NOT NULL REFERENCES accounts (id) ON DELETE CASCADE, sent_key TEXT NOT NULL, core TEXT NOT NULL, extras TEXT NOT NULL, description TEXT, link TEXT, board TEXT, total_ms INTEGER NOT NULL, video TEXT, route_version TEXT, route TEXT, bytes INTEGER NOT NULL, revision INTEGER NOT NULL, asked_at INTEGER NOT NULL, declined_at INTEGER, declined_for TEXT) STRICT`,
    `CREATE UNIQUE INDEX record_requests_sent ON record_requests (account_id, sent_key)`,
    `CREATE TABLE public_route_ids (id TEXT NOT NULL PRIMARY KEY, runner_id TEXT) STRICT`,
    `CREATE TABLE public_routes (id TEXT NOT NULL PRIMARY KEY, runner_id TEXT NOT NULL REFERENCES runners (id) ON DELETE CASCADE, name TEXT NOT NULL, reuse INTEGER NOT NULL) STRICT`,
    `CREATE INDEX public_routes_runner ON public_routes (runner_id)`,
    `CREATE TABLE public_route_versions (id TEXT NOT NULL PRIMARY KEY, route_id TEXT NOT NULL REFERENCES public_routes (id) ON DELETE CASCADE, stops TEXT NOT NULL, published_at INTEGER NOT NULL) STRICT`,
    `CREATE INDEX public_route_versions_route ON public_route_versions (route_id)`,
  ],
  // 版 10：記録の `returned_at`（本人が、取り下げを、最後に戻した時刻）と、取り下げた・戻した・隠した・狭めた行だけの索引（DK-0133）。
  // 時刻で動く処理が、毎回、引く（records/erase.ts・recovery/cuts.ts）。
  [
    `ALTER TABLE records ADD COLUMN returned_at INTEGER`,
    `CREATE INDEX records_due ON records (due_at) WHERE due_at IS NOT NULL`,
    `CREATE INDEX records_returned ON records (returned_at) WHERE returned_at IS NOT NULL`,
    `CREATE INDEX records_hidden ON records (hidden_at) WHERE hidden_at IS NOT NULL`,
    `CREATE INDEX records_narrowed ON records (narrowed_at) WHERE narrowed_at IS NOT NULL`,
  ],
  // 版 11：記録の `shown_at`（管理者が、隠したのを、最後に外した時刻）と、管理者が見る一覧・本人への知らせを引く索引（DK-0135・DK-0136）。
  // - 申請（送られた順）・同じ動画の、記録と申請・記録への操作の履歴（相手のアカウントごと）。
  [
    `ALTER TABLE records ADD COLUMN shown_at INTEGER`,
    `CREATE INDEX record_requests_asked ON record_requests (asked_at, id)`,
    `CREATE INDEX records_video ON records (video) WHERE video IS NOT NULL`,
    `CREATE INDEX record_requests_video ON record_requests (video) WHERE video IS NOT NULL`,
    `CREATE INDEX admin_log_records ON admin_log (account_id, id) WHERE subject IS NOT NULL`,
  ],
  // 版 12：記録の一覧が、変わっていないことの印（DK-0144。使うのは、records/shown-mark.ts）と、一覧の並びの索引。
  // - shown_mark：1行だけ。`mark` は、でたらめな値。一覧の文が読む表の行が、足される・書き換わる・消えるたびに、引き金が、作り直す
  //   （つながりで消える行でも、動く。落ちた取引では、もとに戻る）。はじめの1行は、ここで入れる。
  // - 引き金が触るのは、印の表だけ。一覧の文が読む表を増やしたら、その表の引き金を足す（足りないと、試験が止まる）。
  // - 印の表を消す直しは、作らない（引き金のある表への、書く文が、どれも落ちる）。
  [
    `CREATE TABLE shown_mark (one INTEGER PRIMARY KEY CHECK (one = 1), mark TEXT NOT NULL) STRICT`,
    `INSERT INTO shown_mark (one, mark) VALUES (1, hex(randomblob(16)))`,
    ...['records', 'record_runners', 'runners', 'withdrawals', 'catalog_entries'].flatMap((table) =>
      ['INSERT', 'UPDATE', 'DELETE'].map((event) => `CREATE TRIGGER shown_mark_${table}_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`),
    ),
    `CREATE INDEX records_published ON records (published_at, id)`,
  ],
  // 版 13：1日1投稿の切り替え（DK-0148。使うのは、records/daily.ts と records/rules.ts）と、走者の欄（DK-0147・DK-0149）。
  // - daily_limit：行があるあいだ、効かせる（1行だけ。`since` は、効かせた時刻）。
  // - runners の `sent_on`：効かせているあいだに、新しい記録を最後に申請した日。`renamed_at`：管理者が、名前を最後に直した時刻。
  //   `named_on`・`named`：本人が、名前を最後に変えた日と、その日に変えた回数。
  [
    `CREATE TABLE daily_limit (one INTEGER PRIMARY KEY CHECK (one = 1), since INTEGER NOT NULL) STRICT`,
    `ALTER TABLE runners ADD COLUMN sent_on TEXT`,
    `ALTER TABLE runners ADD COLUMN renamed_at INTEGER`,
    `ALTER TABLE runners ADD COLUMN named_on TEXT`,
    `ALTER TABLE runners ADD COLUMN named INTEGER`,
    `CREATE INDEX runners_renamed ON runners (renamed_at) WHERE renamed_at IS NOT NULL`,
  ],
  // 版 14：管理者が、記録を置くために作ったアカウントの行（席。DK-0153）の、作った時刻。本人が、はじめてログインすると、空になる。
  // 席だけの行かは、この列だけでは決めない（login/accounts.ts の `seatOnly`）。
  [`ALTER TABLE accounts ADD COLUMN reserved_at INTEGER`],
  // 版 15：アカウントの Discord の番号を、管理者が、最後に外したか、付けた時刻（DK-0155）。まだなら、空。
  [`ALTER TABLE accounts ADD COLUMN renumbered_at INTEGER`, `CREATE INDEX accounts_renumbered ON accounts (renumbered_at) WHERE renumbered_at IS NOT NULL`],
  // 版 16：管理の画面のボタンで止めている物（DK-0159）と、サイト全体への知らせ（DK-0160）。書く所は、admin/site.ts。
  // - site_stops：止めている物1つに、1行（行があるあいだ、止める）。`name` は、`site` か、機能の名前（読む所は、stops.ts）。`stopped_at` は、止めた時刻。
  // - site_notices：知らせの種類ごとに、1行まで。`set_at` は、その文にした時刻。
  [
    `CREATE TABLE site_stops (name TEXT NOT NULL PRIMARY KEY CHECK (length(name) BETWEEN 1 AND 64), stopped_at INTEGER NOT NULL) STRICT`,
    `CREATE TABLE site_notices (kind TEXT NOT NULL PRIMARY KEY CHECK (kind IN ('accident', 'closing')), text TEXT NOT NULL, set_at INTEGER NOT NULL) STRICT`,
  ],
  // 版 17：speedrun.com から読んで載せる記録（DK-0162・DK-0163。書く所は、records/src-place.ts）。
  // - records の `source`：記録の出どころ（JSON。domain の `RecordSource`）。ほかの場所から読んだ記録でなければ、空。
  // - src_state：どこまで見たか（1行だけ。まだ見ていなければ、行が無い）。`seen_until`：この時刻までの走りは、見終えている。
  //   `position`：もとの場所の一覧（確かめられた古い順）での、次に見る場所。
  [`ALTER TABLE records ADD COLUMN source TEXT`, `CREATE TABLE src_state (one INTEGER PRIMARY KEY CHECK (one = 1), seen_until INTEGER NOT NULL, position INTEGER NOT NULL) STRICT`],
  // 版 18：speedrun.com の走者を、アカウントに結び付ける（DK-0166。書く所は、records/src-link.ts）。
  // - runners の `linked_to`：アカウントの無い走者を、結び付けた先のアカウント（アカウントを消すと、一緒に消える。結び付いていなければ、空）。
  //   `linked_at`：結び付けたか、外した、最後の時刻（1人の中で、必ず大きくなる）。
  // - records の `placed_as`：ほかの場所から読んで載せたときの走者（変えない）。前からある行は、出した人（席 0）から埋める。
  [
    `ALTER TABLE runners ADD COLUMN linked_to TEXT REFERENCES accounts (id) ON DELETE CASCADE`,
    `ALTER TABLE runners ADD COLUMN linked_at INTEGER`,
    `ALTER TABLE records ADD COLUMN placed_as TEXT`,
    `UPDATE records SET placed_as = (SELECT s.runner_id FROM record_runners AS s WHERE s.record_id = records.id AND s.seat = 0) WHERE source IS NOT NULL`,
    `CREATE INDEX runners_linked_to ON runners (linked_to) WHERE linked_to IS NOT NULL`,
    `CREATE INDEX runners_linked_at ON runners (linked_at) WHERE linked_at IS NOT NULL`,
    `CREATE INDEX records_placed_as ON records (placed_as) WHERE placed_as IS NOT NULL`,
  ],
  // 版 19：集計に使う分の文（DK-0171。records/shown.ts）が読む、ルートの2つの表でも、印（版 12）を作り直す。
  ['public_routes', 'public_route_versions'].flatMap((table) =>
    ['INSERT', 'UPDATE', 'DELETE'].map((event) => `CREATE TRIGGER shown_mark_${table}_${event.toLowerCase()} AFTER ${event} ON ${table} BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`),
  ),
];

/**
 * 表ごとに、週ごとの写し（recovery/backup-format.ts。DK-0084）に、入れるか。`take`：入れる。`skip`：入れない（戻したあとは、空）。
 * 表を足したら、ここにも書く（書いていないと、試験が止まる。shared/db.test.ts）。`take` の表が、共有のデータに無いあいだは、写しを取らない。
 * - `sessions`・`admin_checks` は、入れない：戻したあとの当て直し（recovery/reapply.ts）が、ログインの行を、全部消す。
 *   全員が、ログインし直す。
 * - `pulse` は、入れない：写しから戻す所（recovery/rebuild.ts）が、戻した時刻で、書き直す。
 * - `catalog_state` は、入れない：次に取得元を見たときに、書き直す。
 * - `shown_mark` は、入れない：表の直しが、はじめの1行を入れる（値は、でたらめなので、前と同じ印には、ならない）。
 * - `site_notices` は、入れない：前の知らせは、戻したあとの今に、合わない。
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
  runners: 'take',
  records: 'take',
  record_runners: 'take',
  record_requests: 'take',
  public_route_ids: 'take',
  public_routes: 'take',
  public_route_versions: 'take',
  shown_mark: 'skip',
  daily_limit: 'take',
  site_stops: 'take',
  site_notices: 'skip',
  src_state: 'take',
};

/**
 * 写しに入れる表（`take`）の、列と、その列を足した版。写しの形が、その版の形と、同じかを見る（recovery/backup-format.ts の
 * `misfitOf`。DK-0091）。表・列を足したら、ここにも書く（違うと、試験が止まる。shared/db.test.ts）。
 */
export const SHARED_COLUMNS: Readonly<Record<string, Readonly<Record<string, number>>>> = {
  schema_versions: { version: 1 },
  accounts: { id: 1, discord_id: 1, created_at: 1, admitted_at: 1, reserved_at: 14, renumbered_at: 15 },
  applications: { account_id: 2, discord_name: 2, applied_at: 2 },
  invitations: { discord_id: 3, invited_at: 3 },
  suspensions: { discord_id: 4, suspended_at: 4, ends_at: 4 },
  admin_log: { id: 4, at: 4, actor: 4, action: 4, account_id: 4, discord_id: 4, ends_at: 4, subject: 7 },
  withdrawals: { account_id: 5, requested_at: 5, due_at: 5, erasing_at: 5 },
  catalog_entries: { kind: 7, key: 7, entry: 7, found: 7, found_at: 7, declined_at: 7 },
  enemy_kind_sets: { id: 8, decided_at: 8, kinds: 8 },
  runners: { id: 9, account_id: 9, ja: 9, romaji: 9, made_at: 9, added_on: 9, added: 9, sent_on: 13, renamed_at: 13, named_on: 13, named: 13, linked_to: 18, linked_at: 18 },
  records: { id: 9, core: 9, extras: 9, description: 9, link: 9, board: 9, total_ms: 9, video: 9, route_version: 9, hidden_at: 9, dropped_at: 9, due_at: 9, erasing_at: 9, narrowed_at: 9, revision: 9, published_at: 9, changed_at: 9, returned_at: 10, shown_at: 11, source: 17, placed_as: 18 },
  record_runners: { record_id: 9, seat: 9, runner_id: 9 },
  record_requests: { id: 9, fixes: 9, account_id: 9, sent_key: 9, core: 9, extras: 9, description: 9, link: 9, board: 9, total_ms: 9, video: 9, route_version: 9, route: 9, bytes: 9, revision: 9, asked_at: 9, declined_at: 9, declined_for: 9 },
  public_route_ids: { id: 9, runner_id: 9 },
  public_routes: { id: 9, runner_id: 9, name: 9, reuse: 9 },
  public_route_versions: { id: 9, route_id: 9, stops: 9, published_at: 9 },
  daily_limit: { one: 13, since: 13 },
  site_stops: { name: 16, stopped_at: 16 },
  src_state: { one: 17, seen_until: 17, position: 17 },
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
