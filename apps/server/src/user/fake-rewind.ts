// 試験のための、作り物（DK-0094）。事業者の「前の時点に戻す」（利用者ごとの入れ物の、時刻から印を引く口と、次に起きるときに戻ると頼む口）の、
// 代わり。手元の実行環境では、本物の2つの口は、投げる。入れ物が起き直すこと（`ctx.abort`）は、本物。
// 本物と違うのは：中身が、起き直すときではなく、頼んだときに、入れ替わる（そのあと、起き直すまで、入れ物は、自分の表を読まない）・時刻から引く印が、
// 取っておいた写しの、その時刻より前の、いちばん新しいもの。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import { evictDurableObject, runInDurableObject } from 'cloudflare:test';
import type { UserStore } from './user-store.ts';

type Rows = readonly Record<string, SqlStorageValue>[];
/** 入れ物の、ある時点の全部：表を作る文と、行。 */
type Contents = readonly { readonly name: string; readonly sql: string; readonly rows: Rows }[];
type Stub = DurableObjectStub<UserStore>;

const TABLES = `SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY rowid`;

function contentsOf(sql: SqlStorage): Contents {
  return sql.exec<{ name: string; sql: string }>(TABLES).toArray().map((table) => ({ ...table, rows: sql.exec(`SELECT * FROM ${table.name}`).toArray() }));
}
function putBack(storage: DurableObjectStorage, contents: Contents): void {
  storage.transactionSync(() => {
    for (const { name } of storage.sql.exec<{ name: string }>(TABLES).toArray()) storage.sql.exec(`DROP TABLE ${name}`);
    for (const { name, sql, rows } of contents) {
      storage.sql.exec(sql);
      for (const row of rows) storage.sql.exec(`INSERT INTO ${name} (${Object.keys(row).join(', ')}) VALUES (${Object.keys(row).map(() => '?').join(', ')})`, ...Object.values(row));
    }
  });
}

/**
 * どこで、どうなるか。`lookup`：時刻から印を引く口。`ask`：次に起きるときに戻ると頼む口（`refused`：頼みが通らずに、落ちる。`lost`：通ったのに、
 * 落ちる。`late`：通らずに落ちたのに、あとから効く〔効くのは、`takeEffect` を呼んだとき〕）。
 */
export type RewindFaults = { lookup?: 'fails' | 'hangs'; ask?: 'refused' | 'lost' | 'hangs' | 'late' };

/** 前の時点の写しを、取っておいて、戻す。1つの試験で、1つ作る。 */
export function timeMachine() {
  const kept = new Map<string, { readonly at: number; readonly contents: Contents }[]>();
  const marks = new Map<string, Contents>();
  const late = new Map<string, Contents>();
  const faults: RewindFaults = {};
  /** その時刻の写しとして、今の中身を、取っておく。 */
  const keep = async (stub: Stub, at: number): Promise<void> => {
    const contents = await runInDurableObject(stub, (_instance, state) => contentsOf(state.storage.sql));
    kept.set(String(stub.id), [...(kept.get(String(stub.id)) ?? []), { at, contents }]);
  };
  /** 今、起きている入れ物の、2つの口を、差し替える（起き直すと、消える）。 */
  const fit = (stub: Stub): Promise<void> =>
    runInDurableObject(stub, (_instance, { storage, id }) => {
      const lookup = async (time: number): Promise<string> => {
        if (faults.lookup === 'hangs') return new Promise<never>(() => undefined);
        const found = (kept.get(String(id)) ?? []).filter(({ at }) => at <= time).at(-1);
        if (faults.lookup === 'fails' || found === undefined) throw new Error('fake rewind: no bookmark');
        const mark = `mark-${marks.size}`;
        marks.set(mark, found.contents);
        return mark;
      };
      const ask = async (mark: string): Promise<string> => {
        const contents = marks.get(mark);
        if (contents !== undefined && faults.ask === 'late') late.set(String(id), contents);
        if (contents === undefined || faults.ask === 'refused' || faults.ask === 'late') throw new Error('fake rewind: refused');
        const undo = `mark-${marks.size}`;
        marks.set(undo, contentsOf(storage.sql));
        putBack(storage, contents);
        await storage.sync();
        if (faults.ask === 'hangs') return new Promise<never>(() => undefined);
        if (faults.ask === 'lost') throw new Error('fake rewind: lost');
        return undo;
      };
      Object.defineProperties(storage, { getBookmarkForTime: { value: lookup, configurable: true }, onNextSessionRestoreBookmark: { value: ask, configurable: true } });
    });
  /** `late` の頼みが、効く：中身が入れ替わって、起き直す。 */
  const takeEffect = async (stub: Stub): Promise<void> => {
    const contents = late.get(String(stub.id));
    if (contents === undefined) throw new Error('fake rewind: nothing was asked');
    await runInDurableObject(stub, (_instance, { storage }) => putBack(storage, contents));
    await evictDurableObject(stub);
  };
  return { keep, fit, faults, takeEffect };
}
