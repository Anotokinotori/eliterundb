// 試験のための、止める物の作り物（DK-0156）。読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import { env } from 'cloudflare:test';
import { mergeStops, readHalt, type Stops, type Unsure } from './halt.ts';
import type { SharedDb, SharedStatement } from './shared/db.ts';
import type { HaltSeen } from './user/stores.ts';

/** 入れ物の口に渡す、3つの答え。 */
export const RUNNING: HaltSeen = { halted: false };
export const HALTED: HaltSeen = { halted: true };
export const UNSURE: HaltSeen = { halted: null };

/** `HALT` の値と、ボタンで止めた名前から作った、合わせた値。 */
export const stopsBy = (value?: unknown, names: readonly string[] = []): Stops => mergeStops(readHalt(value), names);
/** `HALT` の値だけが分かって、ボタンの分が、分からない。 */
export const unsureBy = (value?: unknown): Unsure => ({ secret: readHalt(value), error: new Error('fake stops: unknown') });

/** 止めている物を読む文が、どうなるか。`names`：その名前を答える。`fails`：落ちる。`hangs`：返らない。約束なら、その値になってから答える。 */
export type FakeStops = { answer: readonly string[] | 'fails' | 'hangs' | Promise<readonly string[]> };

/** 止めている物を読む文だけを、差し替える（ほかの文は、`db` へ）。`stops.answer` は、あとから書き換えられる。`reads` は、読んだ回数。 */
export function stoppedDb(db: SharedDb, stops: FakeStops): { readonly DB: SharedDb; readonly reads: () => number } {
  let reads = 0;
  const all = async () => {
    reads += 1;
    const { answer } = stops;
    if (answer === 'hangs') return new Promise<never>(() => undefined);
    if (answer === 'fails') throw new Error('fake stops: failed');
    return { results: (await answer).map((name) => ({ name })) };
  };
  const DB: SharedDb = {
    prepare: (sql) => (/^SELECT name FROM site_stops$/.test(sql) ? ({ all } as unknown as SharedStatement) : db.prepare(sql)),
    batch: (statements) => db.batch(statements),
  };
  return { DB, reads: () => reads };
}

/** ボタンでは、何も止めていない縛り（入口だけを見る試験が、足す。ほかの文は、実行環境の、本物の共有のデータへ）。 */
export const QUIET: { readonly DB: SharedDb } = { DB: stoppedDb(env.DB, { answer: [] }).DB };
