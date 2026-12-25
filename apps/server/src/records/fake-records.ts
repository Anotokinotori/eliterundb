// 試験のための、記録の作り物（DK-0125・DK-0126）。中身とルートは、どれも、形の確かめ（`parse`）を通す。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import { categoryOf, publicRouteSchema, publicRouteVersionSchema, recordContentSchema, type RecordConditions, type RunnerName, runnerNameSchema, submittedRecordSchema } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import type { Admin } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { readSession, startSession } from '../login/session.ts';
import type { SharedDb } from '../shared/db.ts';
import { approveRequest } from './approve.ts';
import { nameRunner, type Runner } from './names.ts';
import { type SentContent, sendRecord } from './requests.ts';
import type { SentRoute } from './rules.ts';

export const EPOCH = '2026-01-01';
/** 2027-01-15 の、日本時間の17時。 */
export const NOW = 1_800_000_000_000;
/** 管理者。 */
export const BY = { account: 'acc-admin' } as Admin;

/** 表の行と、操作の履歴を、全部消す（アカウントを指す表は、一緒に消える）。 */
export async function forgetRecords(db: SharedDb): Promise<void> {
  for (const table of ['accounts', 'records', 'runners', 'public_route_ids', 'suspensions', 'daily_limit', 'src_state', 'admin_log']) await db.prepare(`DELETE FROM ${table}`).run();
}

/** 入室を許可された人を作って、ログインの確かめが作った値を返す。 */
export async function personOf(db: SharedDb, id: string, discordId: string): Promise<Insider> {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, 1, 1)`).bind(id, discordId).run();
  const account = await readSession(db, await startSession(db, id, EPOCH, NOW), EPOCH, NOW);
  if (account === null) throw new Error('fake records: not signed in');
  return account as Insider;
}
/** 走者の名前を、1つ作る。`romaji` は、英字。 */
export const nameLike = (romaji: string, ja = `${romaji}の名`): RunnerName => runnerNameSchema.parse({ ja, romaji });
/** 名前を決めて、走者を返す。 */
export async function named(db: SharedDb, account: Insider, name: RunnerName, now: number = NOW): Promise<Runner> {
  const done = await nameRunner(db, account, name, now);
  if (!('runner' in done)) throw new Error(`fake records: ${done.refused}`);
  return done.runner;
}
/** 名前も決めた人。`name` は、英字。 */
export async function runnerPerson(db: SharedDb, id: string, discordId: string, name: string): Promise<Insider> {
  const account = await personOf(db, id, discordId);
  await named(db, account, nameLike(name));
  return account;
}

const uuid = (head: string, n: number): string => `${head}${String(n).padStart(8 - head.length, '0')}-0000-4000-8000-000000000000`;
const AT = { map: 'teyvat', floor: null, x: 12.5, y: -3 };

/** 公開する形のルート。番号は `route` と `version` の数から決まる。`count` は、点の数（中身は、`mark` で変わる）。 */
export function routeLike({ route = 1, version = 1, count = 3, mark = 1, name = 'いつものルート', reuse = true } = {}): SentRoute {
  const id = uuid('a', route);
  const stops = Array.from({ length: count }, (_, i) => (i === 0 ? { kind: 'warp', warp: 'warp-1', at: AT, name: '入口' } : { kind: 'enemyGroup', at: { ...AT, x: i }, name: null, plannedCount: mark }));
  return { route: publicRouteSchema.parse({ id, name, reuse }), version: publicRouteVersionSchema.parse({ id: uuid('b', version), route: id, stops }) };
}

const NONE: RecordConditions = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
const both = (base10: number) => ({ base10, total10: base10 + 1 });
const MEMBER = {
  character: '10000002',
  level: 90,
  constellation: 0,
  talents: { normal: 1, skill: 9, burst: 10 },
  weapon: { weapon: '11501', level: 90, refinement: 1 },
  stats: { hp: both(150_000), atk: both(3_000), def: both(7_000), elementalMastery10: 0, critRate10: 700, critDamage10: 2_000, energyRecharge10: 1_300, bonuses: [] },
  artifacts: { kind: 'sets', sets: [{ set: '14001', count: 4 }] },
};
export const VIDEO = 'dQw4w9WgXcQ';

type Like = { readonly video?: string; readonly conditions?: Partial<RecordConditions>; readonly route?: SentRoute | null; readonly [field: string]: unknown };
/** 任意の部分が、全部ある中身（と、添えるルート）。`more` は、上書きする欄。`conditions` は、区分の条件。`video` は、動画の番号。 */
export function contentLike({ video = VIDEO, conditions = {}, route = null, ...more }: Like = {}): SentContent {
  const category = categoryOf('solo', 'npui', { ...NONE, ...conditions });
  if (!category.has) throw new Error(category.why);
  const content = recordContentSchema.parse({
    rules: { kind: 'current', category: category.value, tools: null, blessing: false },
    gameVersion: '6.2',
    date: '2026-12-15',
    timing: { kind: 'splits', totalMs: 600_000, splits: [{ at: 1_000, by: 'load', loadMs: 500 }, { at: 9_000, by: 'load', loadMs: 700 }] },
    measuredBy: 'desktop',
    loadExcludedMs: 598_800,
    video: { kind: 'youtube', id: video, startMs: 5_000 },
    team: [MEMBER],
    tsurumi: { cycle: '呼び方"\\', layout: 'CBCCCBCCCB' },
    description: '1行目\n"2行目" \\ 🚀',
    route: route === null ? null : { route: route.route.id, version: route.version.id },
    ...more,
  });
  return { content, route };
}
/** 任意の部分が、1つも無い中身。 */
export const bareLike = (more: Like = {}): SentContent =>
  contentLike({ timing: { kind: 'total', totalMs: 600_000 }, measuredBy: null, loadExcludedMs: null, team: null, tsurumi: null, description: null, ...more });

/** 本物の大きさの申請：区切り 300・点 700・4人とも、聖遺物を1つずつ。 */
export function largeLike(): SentContent {
  const stat = (name: string, value10: number) => ({ stat: name, value10 });
  const pieces = ['flower', 'plume', 'sands', 'goblet', 'circlet'].map((slot, i) => ({
    set: '14001',
    slot,
    rarity: 5,
    level: 20,
    main: [stat('hp', 47_800), stat('atk', 3_110), stat('atkPercent', 466), stat('atkPercent', 466), stat('atkPercent', 466)][i],
    subs: [stat('critRate', 105), stat('critDamage', 210), stat('elementalMastery', 400), stat('energyRecharge', 110)],
  }));
  const route = routeLike({ count: 700 });
  const splits = Array.from({ length: 300 }, (_, i) => ({ at: (i + 1) * 9_000 + 123, by: 'load', loadMs: 1_234 }));
  const made = contentLike({ route, timing: { kind: 'splits', totalMs: 2_800_000, splits }, loadExcludedMs: 2_800_000 - 300 * 1_234, team: Array.from({ length: 4 }, () => ({ ...MEMBER, artifacts: { kind: 'pieces', pieces } })), description: '説明'.repeat(200) });
  submittedRecordSchema.parse(made.content);
  return made;
}

let keys = 0;
/** 送り直しを見分ける値（呼ぶたびに、別）。 */
export const freshKey = (): string => uuid('c', (keys += 1));

/** 承認する。 */
export const approve = (db: SharedDb, id: string, revision: number, now: number = NOW): Promise<boolean> => approveRequest(env, db, BY, { id, revision }, now);
/** 申請して、受けた番号を返す。 */
export async function sent(db: SharedDb, account: Insider, content: SentContent = contentLike()): Promise<string> {
  const done = await sendRecord(db, account, freshKey(), content, NOW);
  if (!('sent' in done)) throw new Error(`fake records: ${done.refused}`);
  return done.sent.id;
}
/** 申請して、承認した、記録の番号を返す。 */
export async function published(db: SharedDb, account: Insider, content: SentContent = contentLike()): Promise<string> {
  const id = await sent(db, account, content);
  if (!(await approve(db, id, 1))) throw new Error('fake records: not approved');
  return id;
}

/** 見たあと、書く前に、`work` が入る、共有のデータ。 */
export const racing = (db: SharedDb, work: () => Promise<unknown>): SharedDb => ({
  prepare: (sql) => db.prepare(sql),
  batch: async (statements) => {
    await work();
    return db.batch(statements);
  },
});
/** 書く取引の、`n` 番めの文が落ちる、共有のデータ。 */
export const breaking = (db: SharedDb, n: number): SharedDb => ({ prepare: (sql) => db.prepare(sql), batch: (statements) => db.batch(statements.map((statement, i) => (i === n ? db.prepare(`INSERT INTO no_such_table VALUES (1)`) : statement))) });

/** 記録に関わる表と、操作の履歴の、全部の行（何も変わっていないことを、見る）。`except` の表は、除く。 */
export async function everything(db: SharedDb, except: string | null = null): Promise<string> {
  const tables = ['runners', 'records', 'record_runners', 'record_requests', 'public_route_ids', 'public_routes', 'public_route_versions', 'daily_limit', 'src_state', 'admin_log'].filter((table) => table !== except);
  return JSON.stringify(await Promise.all(tables.map(async (table) => (await db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2`).all()).results)));
}
