// 切ったもの・消したものの記録の、入れ物（Durable Object。SQLite。DK-0083）。Worker に、1つだけ（名前は、cuts.ts の `CUT_LOG_NAME`）。
//
// - 呼べるのは、この Worker の中のコードだけ。呼ぶ所は、cuts.ts の関数（何を・いつ書くかも、そこ）。
// - 1つの相手の、1つの事がらに、1行。新しい時刻のものだけが、前の行を書き換える（同じ時刻・古い時刻は、何も変えない）。
//   `erase`（消し始めた）だけは、別：時刻によらず勝ち、ほかの種類では、書き換わらない（消した人の番号は、もう使われない）。
// - 口は、どれも、待つ所が無い（1つの呼び出しの途中に、ほかの呼び出しは、挟まらない）。何回呼んでも、同じ。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（user/schema.ts の `migrate`。足し方の決まりも、同じ）。
import { DurableObject } from 'cloudflare:workers';
import { reportFailure, sealed } from '../refuse.ts';
import { migrate } from '../user/schema.ts';
import { type Cut, type CutTopic, TOPIC_OF } from './cuts.ts';

/** 表の形の版ごとの、当てる文（前から、1・2…。済んだ行は、書き換えない）。 */
export const CUT_SCHEMA: readonly (readonly string[])[] = [
  // 1：記録。`id` は、アカウントの番号か、Discord の番号。`at`・`until` は、1970 年からのミリ秒。
  [`CREATE TABLE cuts (topic TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER, PRIMARY KEY (topic, id)) STRICT, WITHOUT ROWID`],
];

const NOTE = `INSERT INTO cuts (topic, id, kind, at, until) VALUES (?, ?, ?, ?, ?) ON CONFLICT (topic, id) DO UPDATE SET kind = excluded.kind, at = excluded.at, until = excluded.until WHERE CASE WHEN cuts.kind = 'erase' THEN excluded.kind = 'erase' AND excluded.at > cuts.at ELSE excluded.kind = 'erase' OR excluded.at > cuts.at END`;
const DROP = `DELETE FROM cuts WHERE topic = ? AND id = ? AND at <= ?`;
const LIST = `SELECT kind, id, at, until FROM cuts ORDER BY at, topic, id`;
const SWEEP = `DELETE FROM cuts WHERE at <= ? OR (topic = 'suspension' AND until <= ?)`;

export class CutLog extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    migrate(ctx.storage, CUT_SCHEMA);
  }

  /** 記録に入れる（1回の書き込み。途中で落ちれば、どれも入らない）。 */
  note(cuts: readonly Cut[]): void {
    this.#guarded((sql) => {
      this.ctx.storage.transactionSync(() => {
        for (const { kind, id, at, until } of cuts) sql.exec(NOTE, TOPIC_OF[kind], id, kind, at, until);
      });
    });
  }

  /** その相手の、その事がらの記録を消す。時刻が、`upTo` より新しければ、残す。 */
  drop(topic: CutTopic, id: string, upTo: number): void {
    this.#guarded((sql) => void sql.exec(DROP, topic, id, upTo));
  }

  /** 記録の、全部（古い順）。 */
  list(): readonly Cut[] {
    return this.#guarded((sql) => sql.exec<Cut>(LIST).toArray());
  }

  /** 時刻が `before` までの記録と、期限が `now` までの止めの記録を、消す。 */
  sweep(before: number, now: number): void {
    this.#guarded((sql) => void sql.exec(SWEEP, before, now));
  }

  /** 中で落ちたら、種類の名前と、位置だけを、記録に出してから、決まった文の例外に替えて、投げる（user/user-store.ts と同じ）。 */
  #guarded<T>(run: (sql: SqlStorage) => T): T {
    try {
      return run(this.ctx.storage.sql);
    } catch (error) {
      reportFailure(error, 'cut log failed');
      throw sealed(error);
    }
  }
}
