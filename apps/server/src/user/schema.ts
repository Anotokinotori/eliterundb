// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、表の形の版（DK-0056・DK-0077・DK-0079・DK-0081・DK-0094・DK-0180）。
//
// - 版は、入れ物に1つ（`schema_version` の1行）。入れ物が動き始めるたびに、まだ当てていない分だけを、順に当てる。
// - 表を足すときは、`USER_SCHEMA` の後ろに、1つ足す（前の版は、書き換えない。もう当てた入れ物には、当たらない）。
// - 入れ物の版のほうが新しい（前の版のコードに戻した）ときは、そのまま使う。なので、足す版は、前の版のコードが、
//   そのまま読み書きできる形にする。通す形は、新しい表を作る文だけ（試験が、文の形を読んで留める。devices.test.ts）。
//   列や索引を足す形が要るときは、前の版のコードで読み書きできることを確かめてから、試験の見方を広げる。
//   消す・名前を変える・中身を移すのは、前の版のコードに戻す見込みが、無くなってから。
// - 同じ決まりは、前からある表の、中身の形（台帳の行と、まとまりの JSON）にも当たる。表を作る文を足さない直しは、
//   版の番号にも、文の形を読む試験にも、出ない。台帳の行は、知らない欄が1つあるだけで、前の版のコードが読めず、
//   同期の要求が、どれも落ちる（試験が、今の事実として留める。devices.test.ts）。まとまり（目次と中身）は、形の確かめに
//   通さずに読む（見るのは、一覧・目次・中身の食い違いだけ）。中身の形を変えるときは、その直しごとに、
//   前の版のコードで読み書きできることを、確かめる。
// - 戻しているあいだ、前の版のコードは、前からある表を、変え続ける（外せば、一覧の行が消える。同期の要求は、
//   台帳とまとまりを進める）。足した表は、そのあいだ、止まったまま。足した表が、前からある表の中身を指す・写すなら、
//   進め直したコードは、そのずれ（指す先が無い・進んでいる）を、受け止める形にする。
// - 書くのは、版の表がまだ無いとき（入れ物を、初めて起こしたとき・入れ物ごと消した〔DK-0082〕あとに、また呼ばれたとき）と、
//   当てていない版があるとき。そのときは、読むだけの方法の道（つないだ端末の一覧）でも、つないでいない端末の同期の要求でも、
//   書く（入口の決まりの、分かったうえでの例外。entry.ts）。書く中身は、ここの一覧だけで決まり、要求の中身は、使わない。
//   入れ物を起こせるのは、関所の中に入った人の要求（起きるのは、その人の入れ物）と、パスキーの確かめが効いている管理者の
//   要求（起きるのは、相手の入れ物。DK-0080）と、写しを消す予約があるあいだの、入れ物が自分で掛けた目覚ましと、
//   時刻で動く処理（起きるのは、退会の期限が来た人の入れ物。消すために起こす。DK-0082）（stores.ts・user-store.ts）。
// - 当て方（`migrate`）は、切ったもの・消したものの記録の入れ物（recovery/cut-log.ts。DK-0083）と、週ごとの写しの入れ物
//   （recovery/backup-store.ts。DK-0084）も、自分の一覧を渡して、使う。
import { DEVICE_TABLES, DEVICE_TRAIT_TABLES } from './devices.ts';
import { ERASURE_TABLES } from './erasure.ts';
import { HOLD_TABLES } from './hold.ts';
import { REWIND_TABLES } from './rewind-mark.ts';
import { SYNC_TABLES } from './sync-store.ts';

/** 表の形の版ごとの、当てる文（前から、1・2…）。 */
export const USER_SCHEMA: readonly (readonly string[])[] = [
  // 1：同期の台帳と、まとまり（DK-0056）。
  SYNC_TABLES,
  // 2：つないだ端末の一覧（DK-0077）。
  DEVICE_TABLES,
  // 3：サーバーの写しを消す予約（DK-0079）。
  ERASURE_TABLES,
  // 4：同期を止める印（DK-0081）。
  HOLD_TABLES,
  // 5：1人分だけ、前の時点に戻したことの印と、写しを消した時刻（DK-0094）。
  REWIND_TABLES,
  // 6：つないだ端末の、手がかり（DK-0180）。
  DEVICE_TRAIT_TABLES,
];

/**
 * 表を、いまの版まで進める。何回呼んでも、同じ。途中で止まれば、何も当たらない（1回の書き込みの中で、当てる）。
 * 入れ物の版が、ここの知っている版より新しいときは、何もしない（見分けて、止めることは、していない。
 * 前の版のコードが、そのまま読み書きできる形だけを足す、という上の決まりが、その前提）。
 */
export function migrate(storage: DurableObjectStorage, steps: readonly (readonly string[])[] = USER_SCHEMA): void {
  const sql = storage.sql;
  storage.transactionSync(() => {
    sql.exec(`CREATE TABLE IF NOT EXISTS schema_version (id INTEGER PRIMARY KEY CHECK (id = 1), version INTEGER NOT NULL) STRICT`);
    const at = sql.exec<{ version: number }>(`SELECT version FROM schema_version WHERE id = 1`).toArray()[0]?.version ?? 0;
    if (at >= steps.length) return;
    for (const step of steps.slice(at)) for (const statement of step) sql.exec(statement);
    sql.exec(`INSERT INTO schema_version (id, version) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET version = excluded.version`, steps.length);
  });
}
