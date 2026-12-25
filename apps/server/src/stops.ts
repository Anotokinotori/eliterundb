// 止める物を読む（DK-0156）：載せた先の秘密 `HALT` と、管理の画面のボタンの分（共有のデータの表 `site_stops`）を、合わせる。決まりは、halt.ts。
//
// - 覚えない。要る所が、要るたびに読む（入口〔entry.ts〕・時刻で動く処理は、始めに1度・利用者ごとの入れ物の目覚ましは、鳴るたびに1度）。
//   押したあとに始まった読みは、どれも、押したとおりになる。
// - 1つの要求の中で、2度は読まない：入口が読む道には、読んだ値を渡す（`c.var.stops`）。`open` を名乗る道では、入口は読まず、要る所だけが読む。
// - 待つのは、`STOPS_WAIT_MS` まで。読めない・間に合わないときは、「分からない」（前に読んだ値は、使わない）。
// - 載せた直後の、表が、まだ無いときも、`shared.open` が作ってから読む。
// - `HALT` が全部を止めているときは、ボタンの分を、読まない（足すものが無い）。
import { type HaltBindings, haltSecretOf, mergeStops, type Reading, type Stops } from './halt.ts';
import { within } from './recovery/backups.ts';
import { reportFailure } from './refuse.ts';
import { shared, type SharedBindings } from './shared/db.ts';

/** Worker に渡される値のうち、ここで使う分。 */
export type StopBindings = HaltBindings & SharedBindings;

/** ボタンの分を読むのを、待つ長さの上限（ミリ秒）。 */
export const STOPS_WAIT_MS = 2_000;

const NAMES = `SELECT name FROM site_stops`;

async function namesOf(env: SharedBindings | undefined): Promise<readonly string[]> {
  const { results } = await (await shared.open(env)).prepare(NAMES).all<{ name: string }>();
  return results.map((row) => row.name);
}

/** 止める物を読む。分からなければ、投げる。 */
export async function readStops(env: StopBindings | undefined): Promise<Stops> {
  const secret = haltSecretOf(env);
  return mergeStops(secret, secret.all ? [] : await within(namesOf(env), STOPS_WAIT_MS));
}

/** 止める物を読む。投げない（分からなければ、記録に出して、そう答える）。 */
export async function stopsOf(env: StopBindings | undefined): Promise<Reading> {
  try {
    return await readStops(env);
  } catch (error) {
    reportFailure(error, 'stops failed');
    return { secret: haltSecretOf(env), error };
  }
}
