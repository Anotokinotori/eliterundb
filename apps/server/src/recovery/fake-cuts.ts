// 試験のための、作り物（DK-0083）。切ったもの・消したものの記録の束（落ちる・返らないものにできる）・記録の入れ物を空にする所と、
// 共有のデータを、前の時点に戻す所（事業者の巻き戻しの、代わり）。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import { env, runInDurableObject } from 'cloudflare:test';
import type { SharedDb } from '../shared/db.ts';
import { CUT_LOG_NAME, type CutBindings, type CutLogStub } from './cuts.ts';

type Cuts = NonNullable<CutBindings['CUTS']>;
type Method = keyof CutLogStub;

/** 記録の口が、どうなるか。`fails`：呼ぶと落ちる。`hangs`：返らない。`late`：入れ物は動いたのに、答えが返る前に落ちる。 */
export type Broken = Partial<Record<Method, 'fails' | 'hangs' | 'late'>>;

/** 本物の束を、包む。呼ばれた口を、`happened` に、順に書き留める（落ちたものも）。`broken` は、あとから書き換えられる。 */
export function watchedCuts(real: Cuts, broken: Broken = {}, happened: string[] = []): { readonly CUTS: Cuts; readonly happened: string[]; readonly broken: Broken } {
  const through =
    <A extends unknown[], T>(method: Method, run: (log: CutLogStub, ...args: A) => Promise<T>) =>
    async (...args: A): Promise<T> => {
      happened.push(`cuts ${method}`);
      if (broken[method] === 'hangs') return new Promise<never>(() => undefined);
      if (broken[method] === 'fails') throw new Error('fake cuts: failed');
      const answer = await run(real.get(real.idFromName('cuts') as never), ...args);
      if (broken[method] === 'late') throw new Error('fake cuts: lost');
      return answer;
    };
  const stub: CutLogStub = {
    note: through('note', (log, cuts) => log.note(cuts)),
    drop: through('drop', (log, topic, id, upTo) => log.drop(topic, id, upTo)),
    list: through('list', (log) => log.list()),
    sweep: through('sweep', (log, before, now) => log.sweep(before, now)),
    seen: through('seen', (log) => log.seen()),
    saw: through('saw', (log, pulse, open) => log.saw(pulse, open)),
    copyRestores: through('copyRestores', (log, store) => log.copyRestores(store)),
    startCopyRestore: through('startCopyRestore', (log, store, restore) => log.startCopyRestore(store, restore)),
    undoOfCopyRestore: through('undoOfCopyRestore', (log, store, at, undo) => log.undoOfCopyRestore(store, at, undo)),
    endCopyRestore: through('endCopyRestore', (log, store, at, outcome) => log.endCopyRestore(store, at, outcome)),
    openCopyRestores: through('openCopyRestores', (log, store, now) => log.openCopyRestores(store, now)),
  };
  return { CUTS: { idFromName: (name) => name, get: () => stub }, happened, broken };
}

/** 記録の入れ物を、空にする（記録・共有のデータの印・復元の並び・利用者1人分の復元）。 */
export const forgetCuts = () => runInDurableObject(env.CUTS.get(env.CUTS.idFromName(CUT_LOG_NAME)), (_instance, state) => void state.storage.sql.exec(`DELETE FROM cuts; DELETE FROM pulse; DELETE FROM restores; DELETE FROM copy_restores`));

/** 共有のデータの、ある時点の写し（表の名前と、行の全部。表の版も）。 */
export type Snapshot = readonly (readonly [table: string, rows: readonly Record<string, unknown>[]])[];

/** 今の、共有のデータの写しを取る。 */
export async function snapshot(db: SharedDb): Promise<Snapshot> {
  const { results } = await db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' ORDER BY rowid`).all<{ name: string }>();
  const taken: [string, Record<string, unknown>[]][] = [];
  for (const { name } of results) taken.push([name, (await db.prepare(`SELECT * FROM ${name}`).all()).results]);
  return taken;
}

/** 共有のデータを、その写しの時点に戻す（中身の全部を、入れ替える。記録の入れ物・利用者ごとの入れ物には、触らない）。 */
export async function restore(db: SharedDb, taken: Snapshot): Promise<void> {
  const statements = taken.map(([name]) => db.prepare(`DELETE FROM ${name}`));
  for (const [name, rows] of taken) {
    for (const row of rows) {
      const columns = Object.keys(row);
      statements.push(db.prepare(`INSERT INTO ${name} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).bind(...Object.values(row)));
    }
  }
  await db.batch(statements);
}
