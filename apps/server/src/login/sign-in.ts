// Discord でログインする（DK-0071）。始める（`beginLogin`）と、戻ってきたあと（`finishLogin`）。道は、api.ts。
//
// 1. 画面が、始める道を呼ぶ（入口の鍵を持っていれば、一緒に送る）。サーバーは、途中の覚え（login/flow.ts）を、クッキーで
//    持たせ、Discord の、許可を求める画面のアドレスを返す。共有のデータは、読まない・書かない。
// 2. 画面が、ブラウザを、そのアドレスへ移す。Discord が、本人を確かめて、戻りの道へ移す。
// 3. 戻りの道が、途中の覚えと、アドレスの `state` を突き合わせ、引換券を、Discord で替えて、本人の番号を聞く。
//    アカウントを引き（無ければ、作る。login/accounts.ts）、ログインを作って（login/session.ts）、クッキーを付ける。
// 4. 戻りの道は、どの結果でも、画面へ移す（結果の名前を、アドレスに付ける。@eliterundb/api-contract の login.ts）。
//
// - 途中の覚えは、アドレスの `state` と合ったときに、消す（1回で、使い切る）。合わない戻りでは、触らない
//   （ほかの人が、でたらめな戻りを開かせても、進めているやりとりを、壊せない）。
// - 共有のデータを書くのは、Discord が、本人を確かめたあとだけ。
// - サイトを止めているあいだと、止めているかが分からないときは、初めての人のアカウントを、作らない（login/accounts.ts）。管理者の設定（login/admin.ts）の番号の人
//   だけは、止めていないときと、同じ（DK-0093）。
import type { EntranceMode, LoginResult } from '@eliterundb/api-contract';
import { siteHalting } from '../halt.ts';
import { failureOf } from '../refuse.ts';
import { shared } from '../shared/db.ts';
import { type StopBindings, stopsOf } from '../stops.ts';
import { arrive } from './accounts.ts';
import { type AdminBindings, isAdminDiscordId } from './admin.ts';
import { authorizeUrl, discordApp, type DiscordBindings, identify } from './discord.ts';
import { CLEARED_FLOW_COOKIE, flowCookie, flowOf, randomPart } from './flow.ts';
import { type GateBindings, gateProof, provesGate } from './gate.ts';
import { readEpoch, type SessionBindings, sessionCookie, startSession } from './session.ts';

/** Worker に渡される値のうち、ログインを作るのに使う分。 */
export type LoginBindings = StopBindings & SessionBindings & GateBindings & DiscordBindings & AdminBindings;

/** Discord からの、戻りの道（Discord のアプリに、戻り先として、登録する道）。 */
export const LOGIN_CALLBACK_PATH = '/api/login/discord/callback';

/** 引換券（`code`）の長さの上限（字）。 */
const CODE_MAX = 512;

/** Discord に伝える、戻り先のアドレス。`origin` は、要求の届いたアドレスの出どころ。 */
function redirectUriOf(origin: string): string {
  return `${origin}${LOGIN_CALLBACK_PATH}`;
}

/** ログインを作れる設定か（Discord のアプリと、ログインの代。login/session.ts）。そろっていなければ、投げる。 */
function configured(env: LoginBindings | undefined) {
  const app = discordApp(env);
  const { epoch } = readEpoch(env);
  if (app === null || epoch === null) throw new Error('login is not configured');
  return { app, epoch };
}

/**
 * ログインを始める。返すのは、ブラウザを移す先（Discord）・入口の鍵が合ったか・途中の覚えを付ける `Set-Cookie` の値。
 * `origin` は、要求の届いたアドレスの出どころ。`key` は、画面が持っていた、入口の鍵（無ければ、undefined）。
 * 鍵が合わなくても、始める（前からアカウントのある人は、鍵が無くても、ログインできる）。設定がそろっていなければ、投げる。
 */
export async function beginLogin(env: LoginBindings | undefined, origin: string, key: string | undefined): Promise<{ readonly url: string; readonly keyed: boolean; readonly cookie: string }> {
  const { app } = configured(env);
  const state = randomPart();
  const verifier = randomPart();
  const proof = key === undefined ? null : await gateProof(env, key, state);
  return { url: await authorizeUrl(app, { state, verifier }, redirectUriOf(origin)), keyed: proof !== null, cookie: flowCookie({ state, verifier, proof }) };
}

/**
 * 戻りの道の結果。`cookies` は、答えに付ける `Set-Cookie` の値。`error` は、落ちたときに、投げられた値
 * （Error でない値が投げられたときは、代わりの Error）。落ちていなければ、無い。
 */
export type Finished = { readonly result: LoginResult; readonly cookies: readonly string[]; readonly error?: Error };

/**
 * Discord から戻ってきた要求を、終わらせる。投げない（落ちたときは、結果を `failed` か `busy` にして、投げられた値を添える）。
 * `request.url` は、要求の届いたアドレス。`request.cookie` は、要求の `Cookie` ヘッダー。`now` は、今の時刻（ミリ秒）。
 */
export async function finishLogin(
  env: LoginBindings | undefined,
  mode: EntranceMode,
  request: { readonly url: string; readonly cookie: string | null | undefined },
  now: number,
): Promise<Finished> {
  const url = new URL(request.url);
  const flow = flowOf(request.cookie);
  if (flow === null || url.searchParams.get('state') !== flow.state) return { result: 'expired', cookies: [] };
  // ここから先は、このやりとりを、使い切る。
  const cookies = [CLEARED_FLOW_COOKIE];
  const refused = url.searchParams.get('error');
  if (refused !== null) return { result: refused === 'access_denied' ? 'cancelled' : 'failed', cookies };
  const code = url.searchParams.get('code');
  if (code === null || code === '' || code.length > CODE_MAX) return { result: 'expired', cookies };
  try {
    const { app, epoch } = configured(env);
    const person = await identify(app, { code, verifier: flow.verifier, redirectUri: redirectUriOf(url.origin) });
    if (person === null) return { result: 'expired', cookies };
    const db = await shared.open(env);
    const keyed = flow.proof !== null && (await provesGate(env, flow.state, flow.proof));
    // 管理者は、サイトを止めていても、止めていないときと同じに扱う（DK-0093）。
    const halted = !isAdminDiscordId(env, person.discordId) && siteHalting(await stopsOf(env)) !== 'running';
    const arrived = await arrive(db, mode, person, { keyed, halted }, now);
    if (typeof arrived === 'string') return { result: arrived, cookies };
    return { result: 'signed-in', cookies: [...cookies, sessionCookie(await startSession(db, arrived.accountId, epoch, now, person.discordId))] };
  } catch (error) {
    return { result: failureOf(error) === 'busy' ? 'busy' : 'failed', cookies, error: error instanceof Error ? error : new Error('login failed') };
  }
}
