// 管理の画面のボタン（DK-0159・DK-0160。MOD-DEC-0004）：サイトと機能を、止める・戻す。サイト全体への知らせを、出す・消す。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ。
// - 止めている物は、表 `site_stops` の行（読む所は、stops.ts）。止められる名前は、@eliterundb/api-contract の `STOP_NAMES`。戻すほうは、
//   表にある、どの名前でも、受ける（`STOP_NAMES` に無い名前の行も、消せる）。
// - 行と、操作の履歴（admin/log.ts）は、同じ取引で書く。もうそのとおりなら、何も変えず、履歴にも入れない。
// - 切ったものの記録（recovery/cuts.ts の `site-stop`。DK-0083）は、共有のデータのあとに書く：書けた（効いた）止めだけを、入れる。
//   戻したら、その止めまでの記録を消す。記録に書けなくても、答えは、共有のデータのとおり。
// - `HALT`（載せた先の秘密）で止めている物は、ここでは、変えられない。`site` の答えの `halt` で、見える。
// - 知らせの文は、履歴にも、記録（ログ）にも、出さない。
import { type Notice, type NoticeKind, type StopName } from '@eliterundb/api-contract';
import { type Halt, type HaltBindings, haltSecretOf } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import { NOTICES, noticesIn, type NoticeRow } from '../notices.ts';
import { type CutBindings, dropCut, noteCut } from '../recovery/cuts.ts';
import type { SharedDb } from '../shared/db.ts';
import { logItemSql, rowsOf } from './log.ts';

/** ボタンで止めている物、1つ。`stoppedAt` は、止めた時刻（ミリ秒）。 */
export type SiteStop = { readonly name: string; readonly stoppedAt: number };
/** 止めている物と、知らせの今。`halt`：`HALT` で止めている物（ボタンの分は、入らない）。`stops`：ボタンで止めている物（止めた順）。 */
export type SiteNow = { readonly halt: Halt; readonly stops: readonly SiteStop[]; readonly notices: readonly Notice[] };

const STOPS = `SELECT name, stopped_at FROM site_stops ORDER BY stopped_at, name`;
// `?1`〜`?3` は、履歴の文と同じ（今の時刻・管理者・相手）。
const STOP_LOG = logItemSql('site-stop', `WHERE NOT EXISTS (SELECT 1 FROM site_stops WHERE name = ?3)`);
const STOP = `INSERT INTO site_stops (name, stopped_at) VALUES (?1, ?2) ON CONFLICT (name) DO NOTHING`;
const STOPPED_AT = `SELECT stopped_at FROM site_stops WHERE name = ?1`;
const RESUME_LOG = logItemSql('site-resume', `WHERE EXISTS (SELECT 1 FROM site_stops WHERE name = ?3)`);
const RESUME = `DELETE FROM site_stops WHERE name = ?1 RETURNING stopped_at`;
const SET_LOG = logItemSql('notice-set', `WHERE NOT EXISTS (SELECT 1 FROM site_notices WHERE kind = ?3 AND text = ?4)`);
const SET = `INSERT INTO site_notices (kind, text, set_at) VALUES (?1, ?2, ?3) ON CONFLICT (kind) DO UPDATE SET text = excluded.text, set_at = excluded.set_at WHERE site_notices.text <> excluded.text`;
const CLEAR_LOG = logItemSql('notice-clear', `WHERE EXISTS (SELECT 1 FROM site_notices WHERE kind = ?3)`);
const CLEAR = `DELETE FROM site_notices WHERE kind = ?1`;

/** 今の姿。 */
export async function siteNow(env: HaltBindings | undefined, db: SharedDb, _by: Admin): Promise<SiteNow> {
  const [stops, notices] = await db.batch([db.prepare(STOPS), db.prepare(NOTICES)]);
  return { halt: haltSecretOf(env), stops: rowsOf<{ name: string; stopped_at: number }>(stops).map((row) => ({ name: row.name, stoppedAt: row.stopped_at })), notices: noticesIn(rowsOf<NoticeRow>(notices)) };
}

/** 止める。もう止めてあれば、何も変えない。返すのは、止めた時刻（前から止めてあれば、そのときの時刻）。 */
export async function stopSite(env: CutBindings | undefined, db: SharedDb, by: Admin, name: StopName, now: number): Promise<{ readonly stoppedAt: number }> {
  const [, , after] = await db.batch([db.prepare(STOP_LOG).bind(now, by.account, name), db.prepare(STOP).bind(name, now), db.prepare(STOPPED_AT).bind(name)]);
  const [row] = rowsOf<{ stopped_at: number }>(after);
  if (row === undefined) throw new Error('the stop was not written');
  // 前から止めてあったときも、入れる（前に書けなかった分が、そろう。同じ記録は、1つのまま）。
  await noteCut(env, { kind: 'site-stop', id: name, at: row.stopped_at, until: null });
  return { stoppedAt: row.stopped_at };
}

/** 戻す（その名前の行を消す）。止めてあって、戻したか。 */
export async function resumeSite(env: CutBindings | undefined, db: SharedDb, by: Admin, name: string, now: number): Promise<{ readonly resumed: boolean }> {
  const [, gone] = await db.batch([db.prepare(RESUME_LOG).bind(now, by.account, name), db.prepare(RESUME).bind(name)]);
  const [row] = rowsOf<{ stopped_at: number }>(gone);
  if (row === undefined) return { resumed: false };
  await dropCut(env, 'site', name, row.stopped_at);
  return { resumed: true };
}

/** 知らせを、出す・替える・消す（`text` が null）。同じ文なら、時刻も変えない。返すのは、そのあとの、知らせの全部。 */
export async function setNotice(db: SharedDb, by: Admin, kind: NoticeKind, text: string | null, now: number): Promise<{ readonly notices: readonly Notice[] }> {
  const change = text === null ? [db.prepare(CLEAR_LOG).bind(now, by.account, kind), db.prepare(CLEAR).bind(kind)] : [db.prepare(SET_LOG).bind(now, by.account, kind, text), db.prepare(SET).bind(kind, text, now)];
  const [, , after] = await db.batch([...change, db.prepare(NOTICES)]);
  return { notices: noticesIn(rowsOf<NoticeRow>(after)) };
}
