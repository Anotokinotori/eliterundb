// 管理者が、相手の、サーバーの写しと、つないだ端末を扱う操作（DK-0080）：つないだ端末の一覧を見る・端末を外す・
// 写しを消す予約を、置く・取り消す。相手の同期を、止める・戻す操作（DK-0081）も、ここ。道は、api.ts。
//
// - どの操作も、パスキーの確かめが効いている管理者（`Admin`。login/admin.ts）として、入口が通した道からだけ、呼ぶ。
//   入れ物への道（user/stores.ts の `userStoreFor`）が、動かしたときにも、入口が作った値そのものかを見る（そうでなければ、
//   履歴を入れる前に、投げる）。
// - 相手は、アカウントの番号。その番号のアカウントが、共有のデータに無ければ、入れ物を呼ばない（履歴にも、入れない）。
//   入室の欄・止めの欄は、見ない（入室の前の人・入室を取り消された人・利用を止められている人の入れ物も、扱う）。
// - 入れ物の中身を変えるのは、入れ物の口（user/user-store.ts）。本人の道が呼ぶのと、同じ口で、動きも同じ
//   （予約は、1人に1つ。だれが置いたかは、持たない。本人が置いた予約を、管理者が取り消せて、管理者が置いた予約を、本人が取り消せる）。
//   同期を止める・戻す口だけは、管理者しか呼べない（本人の道が受け取る型に、無い。user/stores.ts の `OwnStore`）。
// - 変える操作（外す・予約を置く・取り消す・同期を止める・戻す）は、入れ物を呼ぶ前に、操作の履歴に、1行入れる（admin/log.ts。DK-0075）。
//   入れ物と、共有のデータは、1つの取引にならないので、履歴を、先に書く（履歴の無いまま、入れ物が変わることは、無い）。
//   - 入るのは、その操作を命じたこと。入れ物が変わったかは、入らない（一覧に無い端末を外した・予約が、もうあった・無かった・同期を、
//     もう止めてあった・止めていなかった、でも、1行）。
//   - 履歴を入れたあとで、入れ物の呼び出しが落ちたら、行だけが残る（道は、落ちたときの断りを返す。やり直すと、もう1行入る）。
//   - 予約を置く・取り消す口は、入れ物への道が、切ったもの・消したものの記録（recovery/cuts.ts。DK-0083）を添える。置くときは、履歴 →
//     記録 → 入れ物、の順。記録に書けなければ、予約は置かれず、履歴の行だけが残る（上と同じ）。
//   - 入れ物の口は、どれも、何回呼んでも、結果が同じ（やり直せる）。
//   - 相手の欄は、アカウントの番号だけ。端末の保存の名前は、履歴に入れない。
// - 見る操作（一覧）は、履歴に入れない。ただし、入れ物を起こすので、入れ物が書くことがある（表を作る・目覚ましを掛け直す・
//   期限の来た予約を片付ける。user/user-store.ts）。
// - 止める切り替え（DK-0065）：入れ物への道（user/stores.ts の `userStoreFor`）が、ここに渡された値で読んだ切り替えを、入れ物に渡す。
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';
import { type DeviceListing, type Erasing, userStoreFor } from '../user/stores.ts';
import { logSql } from './log.ts';

/** `userStoreFor` に渡す値（入れ物の束と、止める切り替え）。 */
type StoreEnv = Parameters<typeof userStoreFor>[0];

const KNOWN = `SELECT id FROM accounts WHERE id = ?`;
// 履歴に入るのは、相手のアカウントが、あるときだけ。入った行の番号を返す（入らなければ、行を返さない）。
// 続きは、文ごとに、じかに書く（変数に入れて渡すと、履歴を書き換える形を見る試験〔scripts/sql.test.mjs〕から、見えなくなる）。
const UNLINK_LOG = logSql('device-unlink', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 RETURNING id`);
const ERASE_LOG = logSql('copy-erase', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 RETURNING id`);
const KEEP_LOG = logSql('copy-keep', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 RETURNING id`);
const HOLD_LOG = logSql('sync-hold', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 RETURNING id`);
const RELEASE_LOG = logSql('sync-release', `a.id, NULL, NULL FROM accounts AS a WHERE a.id = ?3 RETURNING id`);

/** 履歴に、1行入れる。相手のアカウントがあって、入れたら、true。無ければ、何も入れずに、false。 */
async function noted(db: SharedDb, by: Admin, log: string, accountId: string, now: number): Promise<boolean> {
  return (await db.prepare(log).bind(now, by.account, accountId).first<{ id: number }>()) !== null;
}

/**
 * そのアカウントの、つないだ端末の一覧（つないだ順）と、つないでおける数と、写しを消す予約（無ければ、null）と、
 * 同期を止めた時刻（止めていなければ、null）。
 * アカウントが無ければ、入れ物を呼ばずに、null。履歴には、入れない。
 */
export async function listDevicesOf(env: StoreEnv, db: SharedDb, by: Admin, accountId: string): Promise<DeviceListing | null> {
  const store = userStoreFor(env, by, accountId);
  if ((await db.prepare(KNOWN).bind(accountId).first()) === null) return null;
  return store.listDevices();
}

/**
 * そのアカウントの、つないだ端末を、1つ外す。一覧にあって、外したら、true。一覧に無ければ（アカウントが無いときも）、false。
 * サーバーの写しには、触らない。外した端末は、本人が、つなぎ直せる。
 */
export async function unlinkDeviceOf(env: StoreEnv, db: SharedDb, by: Admin, accountId: string, device: string, now: number): Promise<boolean> {
  const store = userStoreFor(env, by, accountId);
  if (!(await noted(db, by, UNLINK_LOG, accountId, now))) return false;
  return store.unlinkDevice(device);
}

/**
 * そのアカウントの、サーバーの写しを消す予約を置く。返すのは、置いてある予約（もう置いてあれば、何も変えずに、それ）。
 * アカウントが無ければ、入れ物を呼ばずに、null。
 */
export async function eraseCopyOf(env: StoreEnv, db: SharedDb, by: Admin, accountId: string, now: number): Promise<Erasing | null> {
  const store = userStoreFor(env, by, accountId);
  if (!(await noted(db, by, ERASE_LOG, accountId, now))) return null;
  return store.eraseCopy();
}

/**
 * そのアカウントの、写しを消す予約を取り消す。置いてあって、取り消したら、true。予約が無ければ（もう消したあとも・
 * アカウントが無いときも）、false。
 */
export async function keepCopyOf(env: StoreEnv, db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  const store = userStoreFor(env, by, accountId);
  if (!(await noted(db, by, KEEP_LOG, accountId, now))) return false;
  return store.keepCopy();
}

/**
 * そのアカウントの、同期を止める（DK-0081）。返すのは、止めた時刻（もう止めてあれば、何も変えずに、前の時刻）。
 * アカウントが無ければ、入れ物を呼ばずに、null。サーバーの写しにも、つないだ端末の一覧にも、触らない。
 */
export async function holdSyncOf(env: StoreEnv, db: SharedDb, by: Admin, accountId: string, now: number): Promise<number | null> {
  const store = userStoreFor(env, by, accountId);
  if (!(await noted(db, by, HOLD_LOG, accountId, now))) return null;
  return store.holdSync();
}

/**
 * そのアカウントの、止めた同期を戻す（DK-0081）。止めてあって、戻したら、true。止めていなければ（アカウントが無いときも）、false。
 */
export async function releaseSyncOf(env: StoreEnv, db: SharedDb, by: Admin, accountId: string, now: number): Promise<boolean> {
  const store = userStoreFor(env, by, accountId);
  if (!(await noted(db, by, RELEASE_LOG, accountId, now))) return false;
  return store.releaseSync();
}
