// 切ったもの・消したものの記録の、入れ物（Durable Object。SQLite。DK-0083）。Worker に、1つだけ（名前は、cuts.ts の `CUT_LOG_NAME`）。
//
// - 呼べるのは、この Worker の中のコードだけ。呼ぶ所は、cuts.ts の関数（何を・いつ書くかも、そこ）。
// - 1つの相手の、1つの事がらに、1行。新しい時刻のものだけが、前の行を書き換える（同じ時刻・古い時刻は、何も変えない）。
//   消し始めた種類（cuts.ts の `LAST_KINDS`）だけは、別：時刻によらず勝ち、ほかの種類では、書き換わらない。
// - 共有のデータの印（pulse.ts。DK-0090）も、ここが覚える：見た、いちばん新しい値と、前の時点に戻した分の並び。
// - 利用者1人分の入れ物を、前の時点に戻した分（DK-0094）も、ここが覚える：その入れ物の中に置くと、一緒に、前の時点へ戻る。
// - 口は、どれも、待つ所が無い（1つの呼び出しの途中に、ほかの呼び出しは、挟まらない）。何回呼んでも、同じ。
// - 表は、動き始めるたびに、まだ当てていない版だけを当てる（user/schema.ts の `migrate`。足し方の決まりも、同じ）。
import { DurableObject } from 'cloudflare:workers';
import { reportFailure, sealed } from '../refuse.ts';
import { migrate } from '../user/schema.ts';
import { type CopyOutcome, type CopyRestore, type Cut, CUT_KEEP_MS, type CutTopic, LAST_KINDS, type Pulse, type Seen, TOPIC_OF } from './cuts.ts';

/** 表の形の版ごとの、当てる文（前から、1・2…。済んだ行は、書き換えない）。 */
export const CUT_SCHEMA: readonly (readonly string[])[] = [
  // 1：記録。`id` は、相手の番号（ボタンで止めた物は、その名前。cuts.ts の `Cut`）。`at`・`until` は、1970 年からのミリ秒。
  [`CREATE TABLE cuts (topic TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER, PRIMARY KEY (topic, id)) STRICT, WITHOUT ROWID`],
  // 2：共有のデータの印。`pulse` は、見た、いちばん新しい値（1行だけ）。`restores` は、前の時点に戻した分に、1行（`back_to`・`back_at` は、
  //    戻した先と、戻した時刻。`opened` は、そのあとに、サイトを開けたか）。
  [
    `CREATE TABLE pulse (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL) STRICT`,
    `CREATE TABLE restores (back_at INTEGER PRIMARY KEY, back_to INTEGER NOT NULL, opened INTEGER NOT NULL) STRICT`,
  ],
  // 3：利用者1人分の入れ物を、前の時点に戻した分（DK-0094）。`store` は、入れ物の番号の文字。ほかの列は、cuts.ts の `CopyRestore`。
  [
    `CREATE TABLE copy_restores (store TEXT NOT NULL, back_at INTEGER NOT NULL, back_to INTEGER NOT NULL, erased_at INTEGER, undo TEXT, outcome TEXT, opened_at INTEGER, PRIMARY KEY (store, back_at)) STRICT, WITHOUT ROWID`,
  ],
  // 4：共有のデータの印のうち、サイトを開けているのを見た、いちばん新しい値（まだ無ければ、NULL）。
  [`ALTER TABLE pulse ADD COLUMN open_at INTEGER`],
  // 5：記録の、2つめの番号（cuts.ts の `Cut` の `other`。無い種類では、NULL）。前の版のコードは、この列を、読まず、書かない。
  [`ALTER TABLE cuts ADD COLUMN other TEXT`],
];

const LAST = `(${LAST_KINDS.map((kind) => `'${kind}'`).join(', ')})`;
const NOTE = `INSERT INTO cuts (topic, id, kind, at, until, other) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (topic, id) DO UPDATE SET kind = excluded.kind, at = excluded.at, until = excluded.until, other = excluded.other WHERE CASE WHEN cuts.kind IN ${LAST} THEN excluded.kind = cuts.kind AND excluded.at > cuts.at ELSE excluded.kind IN ${LAST} OR excluded.at > cuts.at END`;
const DROP = `DELETE FROM cuts WHERE topic = ? AND id = ? AND at <= ?`;
const LIST = `SELECT kind, id, at, until, other FROM cuts ORDER BY at, topic, id`;
const SWEEP = `DELETE FROM cuts WHERE at <= ? OR (topic = 'suspension' AND until <= ?)`;
const SWEEP_RESTORES = `DELETE FROM restores WHERE back_at <= ?`;
const SEEN = `SELECT at, open_at AS openAt FROM pulse`;
const RESTORES = `SELECT back_to AS "to", back_at AS at, opened FROM restores ORDER BY back_at DESC`;
// `?2` は、サイトを開けていれば、印と同じ値、止めていれば、NULL（前の値が、残る）。
const SAW = `INSERT INTO pulse (id, at, open_at) VALUES (1, ?1, ?2) ON CONFLICT (id) DO UPDATE SET at = MAX(pulse.at, excluded.at), open_at = MAX(COALESCE(pulse.open_at, excluded.open_at), COALESCE(excluded.open_at, pulse.open_at))`;
const KNOWN = `SELECT 1 FROM restores WHERE back_at >= ? LIMIT 1`;
// 選び直した：戻した先より後の、まだ開けていない復元は、無かったのと同じ。開けた復元は、残す（そのとき捨てた期間へは、戻せないまま）。
const UNDO = `DELETE FROM restores WHERE back_at > ? AND opened = 0`;
const RESTORED = `INSERT INTO restores (back_at, back_to, opened) VALUES (?, ?, 0)`;
const OPENED = `UPDATE restores SET opened = 1 WHERE opened = 0`;
// 開けた復元の期間が、すっかり覆う、前の復元は、要らなくなる。
const COVERED = `DELETE FROM restores WHERE EXISTS (SELECT 1 FROM restores AS later WHERE later.back_at > restores.back_at AND later.back_to <= restores.back_to)`;

const COPY_RESTORES = `SELECT back_at AS at, back_to AS "to", erased_at AS erasedAt, undo, outcome, opened_at AS openedAt FROM copy_restores WHERE store = ? ORDER BY back_at DESC`;
const START_COPY = `INSERT INTO copy_restores (store, back_at, back_to, erased_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`;
const UNDO_COPY = `UPDATE copy_restores SET undo = ? WHERE store = ? AND back_at = ?`;
const END_COPY = `UPDATE copy_restores SET outcome = ? WHERE store = ? AND back_at = ?`;
// 戻らなかった分には、付けない：あとから戻ったときに、止めを外したあとの復元に、見えてしまう。
const OPEN_COPY = `UPDATE copy_restores SET opened_at = ? WHERE store = ? AND opened_at IS NULL AND outcome IS NOT 'stayed'`;
// 結果の出ていないものは、消さない：入れ物が、まだ起きていない（消すと、起きたときに、戻ったことを知れない）。
const SWEEP_COPY = `DELETE FROM copy_restores WHERE back_at <= ? AND outcome IS NOT NULL`;

export class CutLog extends DurableObject<Cloudflare.Env> {
  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    super(ctx, env);
    migrate(ctx.storage, CUT_SCHEMA);
  }

  /** 記録に入れる（1回の書き込み。途中で落ちれば、どれも入らない）。 */
  note(cuts: readonly Cut[]): void {
    this.#guarded((sql) => {
      this.ctx.storage.transactionSync(() => {
        for (const { kind, id, at, until, other } of cuts) sql.exec(NOTE, TOPIC_OF[kind], id, kind, at, until, other ?? null);
      });
    });
  }

  /** その相手の、その事がらの記録を消す。時刻が、`upTo` より新しければ、残す。 */
  drop(topic: CutTopic, id: string, upTo: number): void {
    this.#guarded((sql) => void sql.exec(DROP, topic, id, upTo));
  }

  /** 記録の、全部（古い順）。 */
  list(): readonly Cut[] {
    return this.#guarded((sql) => sql.exec<Omit<Cut, 'other'> & { other: string | null }>(LIST).toArray().map(({ other, ...cut }) => (other === null ? cut : { ...cut, other })));
  }

  /** 時刻が `before` までの記録・復元と、期限が `now` までの止めの記録を、消す。 */
  sweep(before: number, now: number): void {
    this.#guarded((sql) => {
      sql.exec(SWEEP, before, now);
      sql.exec(SWEEP_RESTORES, before);
      sql.exec(SWEEP_COPY, before);
    });
  }

  /** 覚えている印と、復元の並び（新しい順）。 */
  seen(): Seen {
    return this.#guarded((sql) => ({
      ...(sql.exec<{ at: number; openAt: number | null }>(SEEN).toArray()[0] ?? { at: null, openAt: null }),
      restores: sql.exec<{ to: number; at: number; opened: number }>(RESTORES).toArray().map(({ to, at, opened }) => ({ to, at, opened: opened === 1 })),
    }));
  }

  /**
   * 共有のデータの印を、覚える。値は、進むだけ。印の持つ復元が、覚えているどれよりも新しければ、足す（残す長さの過ぎたものは、足さない）。
   * `open`（サイトを止めていない）なら、覚えている復元の、どれも、開けたものにして、その値を、開けているのを見た時刻にもする。
   */
  saw({ at, to, restoredAt }: Pulse, open: boolean): void {
    this.#guarded((sql) => {
      this.ctx.storage.transactionSync(() => {
        if (to !== null && restoredAt !== null && restoredAt > at - CUT_KEEP_MS && sql.exec(KNOWN, restoredAt).toArray().length === 0) {
          sql.exec(UNDO, to);
          sql.exec(RESTORED, restoredAt, to);
        }
        if (open) {
          sql.exec(OPENED);
          sql.exec(COVERED);
        }
        sql.exec(SAW, at, open ? at : null);
      });
    });
  }

  /** その入れ物を、前の時点に戻した分（新しい順）。 */
  copyRestores(store: string): readonly CopyRestore[] {
    return this.#guarded((sql) => sql.exec<CopyRestore>(COPY_RESTORES, store).toArray());
  }

  /** 戻し始めたことを、書く。もうあれば、何も変えない。 */
  startCopyRestore(store: string, { at, to, erasedAt }: Pick<CopyRestore, 'at' | 'to' | 'erasedAt'>): void {
    this.#guarded((sql) => void sql.exec(START_COPY, store, at, to, erasedAt));
  }

  /** 戻す前へ戻る印を、書き足す。 */
  undoOfCopyRestore(store: string, at: number, undo: string): void {
    this.#guarded((sql) => void sql.exec(UNDO_COPY, undo, store, at));
  }

  /** 結果を書く。戻らなかった行も、残す：事業者が、頼みを、あとから聞き入れたら、その行で、戻ったことに気づく（user/rewind.ts の `arrivalOf`）。 */
  endCopyRestore(store: string, at: number, outcome: CopyOutcome): void {
    this.#guarded((sql) => void sql.exec(END_COPY, outcome, store, at));
  }

  /** 同期の止めを外す時刻を、まだ付いていない分の全部に、付ける（戻らなかった分を除く）。 */
  openCopyRestores(store: string, now: number): void {
    this.#guarded((sql) => void sql.exec(OPEN_COPY, now, store));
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
