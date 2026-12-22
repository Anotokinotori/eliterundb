// 共有のデータ（D1）が、前の時点に戻ったことに気づくための、印（DK-0090。SEC-DEC-0014 の5）。
//
// - D1 に、1行（表 `pulse`。shared/db.ts の版6）。時刻で動く処理（scheduled.ts）が、1時間ごとに、今の時刻へ進める。進めた値は、記録の入れ物
//   （cut-log.ts。D1 と一緒には、戻らない）が覚える。先に D1、あとで入れ物：途中で落ちても、D1 の印は、覚えた値より、古くならない。
// - D1 の印が、覚えた値より古ければ、D1 は、前の時点に戻っていて、まだ、記録を当て直していない（`back`）。印が無ければ、中身を失っている
//   （`lost`。表を作り直しただけの、空のデータベースも）。どちらでもなければ、`level`。
// - 戻っているあいだは、だれも、印を進めない（1つの文の中で、比べてから、進める）。今にするのは、戻したあとの当て直し（reapply.ts）と、
//   写しから戻す所（rebuild.ts）だけで、どちらも、その取引の中で書く。なので、印が今なら、当て直しは、済んでいる（別に、覚えは持たない）。
// - 気づけないもの：いちばん新しい印よりあとの時点へ、戻したとき（最長で、1時間分。戻す前の支度〔restore.ts〕が、印を進めておく）。
// - 捨てた期間：前の時点に戻すと、戻した先より後・戻した時までの中身は、捨てたことになる。戻した先と、戻した時刻を、同じ1行に、戻すのと
//   同じ取引で書き、入れ物が、写し取って、並べて持つ（`Restore`）。サイトを開けたあとは、その期間の写し・時点へは、戻さない（`isDiscarded`）。
import type { SharedDb, SharedStatement } from '../shared/db.ts';
import { type CutBindings, type Pulse, type Restore, saw, type Seen, seenOf } from './cuts.ts';

/** 共有のデータの、今の様子（上の説明）。 */
export type Standing = 'level' | 'back' | 'lost';

const READ = `SELECT at, back_to AS "to", back_at AS restoredAt FROM pulse WHERE id = 1`;
// 覚えた値（`?2`。まだ無ければ、NULL）より古い・無い印は、進めない。答えの行が無ければ、進めていない。
const BEAT = `INSERT INTO pulse (id, at) SELECT 1, ?1 WHERE ?2 IS NULL OR EXISTS (SELECT 1 FROM pulse WHERE at >= ?2) ON CONFLICT (id) DO UPDATE SET at = MAX(pulse.at, excluded.at) RETURNING at, back_to AS "to", back_at AS restoredAt`;
/** 戻したことを書く（`?1`：戻した時刻。`?2`：戻した先）。戻すのと同じ取引の中だけで、使う。 */
export const RESTORED = `INSERT INTO pulse (id, at, back_to, back_at) VALUES (1, ?1, ?2, ?1) ON CONFLICT (id) DO UPDATE SET at = excluded.at, back_to = excluded.back_to, back_at = excluded.back_at`;

// 印が、読んだときのままでなければ、取引ごと、落とす（版の表の、主キーが重なる）。
const STILL_AT = `INSERT INTO schema_versions (version) SELECT 1 WHERE (SELECT at FROM pulse WHERE id = 1) IS NOT ?1`;
/** 取引の先頭に置く文：印が、`at`（無ければ、null）のままでなければ、その取引は、何も変えずに、落ちる。 */
export const stillAt = (db: SharedDb, at: number | null): SharedStatement => db.prepare(STILL_AT).bind(at);

/** D1 の印。無ければ、null。 */
export async function readPulse(db: SharedDb): Promise<Pulse | null> {
  return db.prepare(READ).first<Pulse>();
}

/** 覚えた値と、D1 の印から、今の様子を決める。 */
export function standingOf(seen: Seen, pulse: Pulse | null): Standing {
  if (seen.at === null) return 'level';
  if (pulse === null) return 'lost';
  return pulse.at < seen.at ? 'back' : 'level';
}

/** 印を進める文（`seenAt` は、覚えた値）。 */
export const beatWith = (db: SharedDb, now: number, seenAt: number | null): SharedStatement => db.prepare(BEAT).bind(now, seenAt);

/**
 * 印を、今へ進めて、入れ物に覚えさせる。戻っている・失っているときは、進めずに、そう答える。`open`：サイトを止めていないか
 * （止めていなければ、入れ物は、前に戻した分を、開けたものとして覚える）。
 */
export async function beat(env: CutBindings | undefined, db: SharedDb, now: number, open: boolean): Promise<Standing> {
  const seen = await seenOf(env);
  const pulse = await beatWith(db, now, seen.at).first<Pulse>();
  if (pulse === null) return standingOf(seen, await readPulse(db));
  await saw(env, pulse, open);
  return 'level';
}

/** その時刻（写しを取った時刻か、印）が、前の復元で捨てた期間のものか。開ける前の復元の分は、数えない（選び直せるように）。 */
export const isDiscarded = (restores: readonly Restore[], at: number): boolean => restores.some((one) => one.opened && one.to < at && at < one.at);
