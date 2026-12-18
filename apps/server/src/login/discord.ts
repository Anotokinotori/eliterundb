// Discord とのやりとり（DK-0071。AUTH-DEC-0001）。Discord に求める範囲は、`identify` だけ。答えから読むのは、本人の番号と、ユーザー名だけ。
//
// - Discord のアプリの番号と、秘密は、Worker の秘密 `DISCORD_CLIENT_ID`・`DISCORD_CLIENT_SECRET` に置く。
//   無い・決めた書き方でないときは、ログインを始めない（今の様子は、`/api/health` の `login.discord`。値は、出さない）。
// - やりとりは、引換券（`code`）を、サーバーが、Discord で替える形（Authorization Code Grant）。PKCE（S256）を付ける。
//   引換券を替えるときは、アプリの秘密も出す（秘密は、Discord にだけ送る）。
// - 替えて受け取ったもの（アクセストークンなど）は、本人の番号と、ユーザー名を、1回聞くのに使って、捨てる
//   （どこにも、置かない。答えにも、記録にも、出さない。DATA-DEC-0010）。
// - Discord へ送る要求は、行き先が変わる答え（3xx）を、たどらない。待つ時間に、限りを付ける（`TIMEOUT_MS`。2つの要求を、合わせて）。
//   どちらの要求にも、Discord の文書が求める形の `User-Agent` を付ける（中の URL は、自分の出どころ）。
// - 落ちたとき（Discord が、決めた形で答えない・届かない）は、投げる。自分で投げる誤りの文は、決まった文（Discord の答えの中身を、入れない）。
//   JSON として読めない答えでは、実行環境の誤り（文に、本文の一部が入る）を、決まった文の誤りに、替える。
import { base64url, type SecretState } from './session.ts';

/** Worker に渡される値のうち、Discord のアプリの分。 */
export type DiscordBindings = {
  /** Discord のアプリの番号（Client ID）。載せた先の秘密。 */
  DISCORD_CLIENT_ID?: string;
  /** Discord のアプリの秘密（Client Secret）。載せた先の秘密。 */
  DISCORD_CLIENT_SECRET?: string;
};

type DiscordEnv = { readonly DISCORD_CLIENT_ID?: unknown; readonly DISCORD_CLIENT_SECRET?: unknown } | undefined;

// アプリの番号：数字だけ（Discord の番号は、64 ビットの整数を、10 進で書いたもの）。
const CLIENT_ID = /^\d{15,20}$/;
// アプリの秘密：空白の無い、ASCII の字（16〜128 字）。字の種類は、Discord が決めるので、絞らない。
const CLIENT_SECRET = /^[\x21-\x7e]{16,128}$/;

function read(value: unknown, shape: RegExp): { readonly state: SecretState; readonly text: string | null } {
  if (value === undefined) return { state: 'missing', text: null };
  if (typeof value !== 'string') return { state: 'unreadable', text: null };
  const text = value.trim();
  return shape.test(text) ? { state: 'ready', text } : { state: 'unreadable', text: null };
}

/** Discord のアプリの秘密の、今の様子（値は、返さない）。投げない。 */
export function discordState(env: DiscordEnv): { readonly id: SecretState; readonly secret: SecretState } {
  return { id: read(env?.DISCORD_CLIENT_ID, CLIENT_ID).state, secret: read(env?.DISCORD_CLIENT_SECRET, CLIENT_SECRET).state };
}

/** Discord のアプリ。 */
export type DiscordApp = { readonly clientId: string; readonly clientSecret: string };

/** Discord のアプリを読む。番号か、秘密が、無い・読めないときは、null。投げない。 */
export function discordApp(env: DiscordEnv): DiscordApp | null {
  const clientId = read(env?.DISCORD_CLIENT_ID, CLIENT_ID).text;
  const clientSecret = read(env?.DISCORD_CLIENT_SECRET, CLIENT_SECRET).text;
  return clientId !== null && clientSecret !== null ? { clientId, clientSecret } : null;
}

/** Discord の、許可を求める画面。 */
export const DISCORD_AUTHORIZE_URL = 'https://discord.com/oauth2/authorize';
/** Discord の、引換券を替える口。 */
export const DISCORD_TOKEN_URL = 'https://discord.com/api/oauth2/token';
/** Discord の、本人を聞く口。 */
export const DISCORD_USER_URL = 'https://discord.com/api/v10/users/@me';

/** Discord に求める範囲（本人を聞く口を、読める）。メールアドレスの範囲も、入っているサーバーの範囲も、求めない。 */
export const DISCORD_SCOPE = 'identify';

/** Discord の答えを待つ長さ（ミリ秒）。引換券を替える要求と、本人を聞く要求を、合わせて。 */
export const TIMEOUT_MS = 10_000;

/** Discord に名乗る `User-Agent`（Discord の文書の形。`origin` は、自分の出どころ）。 */
export function userAgentOf(origin: string): string {
  return `DiscordBot (${origin}, 1)`;
}

/** 読まない答えの本文を、捨てる。 */
async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // 捨てられなくても、このあと投げるのは、同じ。
  }
}

/** Discord に、先に渡すハッシュ（PKCE の `code_challenge`。S256）。 */
async function challengeOf(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/**
 * ブラウザを移す先（Discord の、許可を求める画面）のアドレス。
 * `prompt=none`：前に許可した人は、Discord の画面を、挟まずに戻る（初めての人には、Discord が、許可を求める）。
 */
export async function authorizeUrl(app: DiscordApp, flow: { readonly state: string; readonly verifier: string }, redirectUri: string): Promise<string> {
  const url = new URL(DISCORD_AUTHORIZE_URL);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: app.clientId,
    scope: DISCORD_SCOPE,
    state: flow.state,
    redirect_uri: redirectUri,
    code_challenge: await challengeOf(flow.verifier),
    code_challenge_method: 'S256',
    prompt: 'none',
  }).toString();
  return url.href;
}

/** Discord で確かめた、本人。 */
export type DiscordPerson = {
  /** Discord の番号（変わらない）。 */
  readonly discordId: string;
  /** ユーザー名（@ のあと。変えられる）。受け取れなかったときは、空。 */
  readonly name: string;
};

// Discord の番号（64 ビットの整数を、10 進で書いたもの）。
const SNOWFLAKE = /^\d{15,20}$/;
// アクセストークン：空白の無い、ASCII の字（ヘッダーに、そのまま書ける字）。
const ACCESS_TOKEN = /^[\x21-\x7e]{1,512}$/;
// ユーザー名に、入れない字（見えない字・字の並びの向きを変える字・行を分ける字）。
const HIDDEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
// 前の形のユーザー名に付く、4 桁の番号（今の形では、`0`）。
const TAG = /^\d{4}$/;

/**
 * 申請の一覧に出す、ユーザー名（SEC-DEC-0018 の5）。Discord の答えの `username`（前の形のアカウントは、`#` と、4 桁の番号を足す）。
 * 文字でない・長すぎる（32 字より）・見えない字がある、ときは、空（受け取れなかった。番号は、分かる）。
 */
export function nameOf(user: { readonly username?: unknown; readonly discriminator?: unknown }): string {
  const { username, discriminator } = user;
  if (typeof username !== 'string' || username === '' || Array.from(username).length > 32 || HIDDEN.test(username)) return '';
  return typeof discriminator === 'string' && TAG.test(discriminator) && discriminator !== '0000' ? `${username}#${discriminator}` : username;
}

/**
 * 答えの本文を、JSON の入れ物として読む。JSON として読めない・入れ物でないときは、決まった文の誤りを投げる
 * （実行環境が投げる誤りの文には、本文の一部が入るので、そのままには、投げない）。
 */
async function jsonOf(response: Response): Promise<Record<string, unknown>> {
  let value: unknown;
  try {
    value = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('discord answered in an unexpected shape');
    throw error;
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('discord answered in an unexpected shape');
  return value as Record<string, unknown>;
}

/**
 * 引換券を、Discord で替えて、本人を聞く。返すのは、本人の番号と、ユーザー名。
 * Discord が、その引換券を断ったとき（切れた・使われた・ほかのやりとりのもの）は、null（始めから、やり直せる）。
 * ほかの不調（届かない・時間切れ・アプリの番号や秘密が違う・決めた形で答えない）は、投げる。
 */
export async function identify(
  app: DiscordApp,
  grant: { readonly code: string; readonly verifier: string; readonly redirectUri: string },
  fetchFn: (input: string, init: RequestInit) => Promise<Response> = fetch,
): Promise<DiscordPerson | null> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  const agent = userAgentOf(new URL(grant.redirectUri).origin);
  const exchanged = await fetchFn(DISCORD_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', 'user-agent': agent },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code: grant.code,
      redirect_uri: grant.redirectUri,
      code_verifier: grant.verifier,
      client_id: app.clientId,
      client_secret: app.clientSecret,
    }).toString(),
    redirect: 'manual',
    signal,
  });
  if (exchanged.status === 400) {
    if ((await jsonOf(exchanged)).error === 'invalid_grant') return null;
    throw new Error('discord refused the exchange');
  }
  if (exchanged.status !== 200) {
    await discard(exchanged);
    throw new Error('discord did not exchange the code');
  }
  const granted = await jsonOf(exchanged);
  const { access_token: token, token_type: type } = granted;
  if (typeof token !== 'string' || !ACCESS_TOKEN.test(token) || typeof type !== 'string' || type.toLowerCase() !== 'bearer') throw new Error('discord granted an unexpected token');
  const asked = await fetchFn(DISCORD_USER_URL, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': agent }, redirect: 'manual', signal });
  if (asked.status !== 200) {
    await discard(asked);
    throw new Error('discord did not identify the user');
  }
  const user = await jsonOf(asked);
  if (typeof user.id !== 'string' || !SNOWFLAKE.test(user.id)) throw new Error('discord identified an unexpected user');
  return { discordId: user.id, name: nameOf(user) };
}
