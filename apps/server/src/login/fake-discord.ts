// 試験のための、Discord の作り物（DK-0071）。試験は、Discord には、つながない。Worker の入口（index.ts）からは、読み込まない。
//
// - `approve`：許可を求める画面のアドレスを受けて、その人が許可した、として、戻りのアドレス（引換券つき）を返す。
// - `deny`：その人が、やめた、として、戻りのアドレス（`error=access_denied`）を返す。
// - `fetch`：引換券を替える口と、本人を聞く口の、答えを作る。引換券は、1回だけ使え、アプリの番号と秘密・戻り先・
//   PKCE の値（先に渡されたハッシュと、合うか）を確かめる。ほかのアドレスへの要求は、投げる。
import { DISCORD_AUTHORIZE_URL, DISCORD_TOKEN_URL, DISCORD_USER_URL } from './discord.ts';

/** 作り物が受けた要求。 */
export type FakeCall = {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | null;
  readonly redirect: string | undefined;
  readonly signal: AbortSignal | null;
};

type Reply = () => Response | Promise<Response>;

async function s256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

export function fakeDiscord(app: { readonly clientId: string; readonly clientSecret: string }) {
  const calls: FakeCall[] = [];
  const codes = new Map<string, { readonly challenge: string; readonly redirectUri: string; readonly user: unknown }>();
  const tokens = new Map<string, unknown>();
  let serial = 0;
  const fake = {
    /** 受けた要求（順に）。 */
    calls,
    /** 引換券を替える口の答えを、差し替える（null なら、ふつうに答える）。 */
    tokenReply: null as Reply | null,
    /** 本人を聞く口の答えを、差し替える（null なら、ふつうに答える）。 */
    userReply: null as Reply | null,
    /** 出したアクセストークン（答えや記録に、出ていないことを見るのに使う）。 */
    issued: [] as string[],

    approve: (authorizeUrl: string, user: unknown): string => {
      const asked = new URL(authorizeUrl);
      const query = asked.searchParams;
      if (`${asked.origin}${asked.pathname}` !== DISCORD_AUTHORIZE_URL) throw new Error('fake discord: not the authorize url');
      if (query.get('client_id') !== app.clientId || query.get('response_type') !== 'code' || query.get('code_challenge_method') !== 'S256') throw new Error('fake discord: unexpected authorize request');
      const code = `code-${++serial}-${crypto.randomUUID()}`;
      codes.set(code, { challenge: query.get('code_challenge') ?? '', redirectUri: query.get('redirect_uri') ?? '', user });
      const back = new URL(query.get('redirect_uri') ?? '');
      back.search = new URLSearchParams({ code, state: query.get('state') ?? '', iss: 'https://discord.com' }).toString();
      return back.href;
    },

    deny: (authorizeUrl: string, error = 'access_denied'): string => {
      const query = new URL(authorizeUrl).searchParams;
      const back = new URL(query.get('redirect_uri') ?? '');
      back.search = new URLSearchParams({ error, error_description: 'The resource owner or authorization server denied the request', state: query.get('state') ?? '', iss: 'https://discord.com' }).toString();
      return back.href;
    },

    fetch: async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const method = init?.method ?? 'GET';
      const headers = Object.fromEntries(new Headers(init?.headers).entries());
      const body = typeof init?.body === 'string' ? init.body : null;
      calls.push({ url, method, headers, body, redirect: init?.redirect, signal: init?.signal ?? null });
      if (url === DISCORD_TOKEN_URL && method === 'POST') {
        if (fake.tokenReply !== null) return fake.tokenReply();
        if (headers['content-type'] !== 'application/x-www-form-urlencoded') return Response.json({ error: 'invalid_request' }, { status: 400 });
        const form = new URLSearchParams(body ?? '');
        if (form.get('client_id') !== app.clientId || form.get('client_secret') !== app.clientSecret) return Response.json({ error: 'invalid_client' }, { status: 401 });
        const code = form.get('code') ?? '';
        const grant = codes.get(code);
        codes.delete(code);
        if (form.get('grant_type') !== 'authorization_code' || grant === undefined || form.get('redirect_uri') !== grant.redirectUri || (await s256(form.get('code_verifier') ?? '')) !== grant.challenge) {
          return Response.json({ error: 'invalid_grant', error_description: 'Invalid "code" in request.' }, { status: 400 });
        }
        const token = `access-${++serial}-${crypto.randomUUID()}`;
        tokens.set(token, grant.user);
        fake.issued.push(token);
        return Response.json({ access_token: token, token_type: 'Bearer', expires_in: 604800, refresh_token: `refresh-${serial}`, scope: 'identify' });
      }
      if (url === DISCORD_USER_URL && method === 'GET') {
        if (fake.userReply !== null) return fake.userReply();
        const token = /^Bearer (.+)$/.exec(headers.authorization ?? '')?.[1] ?? '';
        if (!tokens.has(token)) return Response.json({ message: '401: Unauthorized', code: 0 }, { status: 401 });
        return Response.json(tokens.get(token));
      }
      throw new Error('fake discord: unexpected request');
    },
  };
  return fake;
}

export type FakeDiscord = ReturnType<typeof fakeDiscord>;
