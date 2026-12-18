import { afterEach, describe, expect, test, vi } from 'vitest';
import { authorizeUrl, DISCORD_AUTHORIZE_URL, DISCORD_SCOPE, DISCORD_TOKEN_URL, DISCORD_USER_URL, type DiscordApp, discordApp, discordState, identify, nameOf, TIMEOUT_MS, userAgentOf } from './discord.ts';
import { fakeDiscord } from './fake-discord.ts';

// Discord とのやりとり（DK-0071）。Discord には、つながない（答えは、作り物。login/fake-discord.ts）。
// アプリの番号と秘密は、試験のための作り物。

const ID = '100000000000071004';
const SECRET = 'sample-app-secret-for-tests-71e4';
const APP: DiscordApp = { clientId: ID, clientSecret: SECRET };
const HERE = 'https://app.example/api/login/discord/callback';
const STATE = 's'.repeat(43);
const VERIFIER = 'v'.repeat(43);
const USER = { id: '200000000000000001', username: 'runner.one', discriminator: '0', global_name: 'Runner One', avatar: null, locale: 'ja' };

afterEach(() => {
  vi.restoreAllMocks();
});

async function s256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
}

describe('Discord のアプリの番号と秘密（discordState・discordApp）', () => {
  test('どちらも、決めた書き方なら、ready。前後の空白は、落とす', () => {
    for (const [id, secret] of [
      [ID, SECRET],
      [` ${ID}\n`, `\t${SECRET} `],
      ['1'.repeat(15), 'x'.repeat(16)],
      ['9'.repeat(20), '~'.repeat(128)],
      [ID, 'Aa0!#$%&()*+,-./:;<=>?@[]^_{|}~'],
    ] as const) {
      const env = { DISCORD_CLIENT_ID: id, DISCORD_CLIENT_SECRET: secret };
      expect(discordState(env), `${id} ${secret}`).toStrictEqual({ id: 'ready', secret: 'ready' });
      expect(discordApp(env), `${id} ${secret}`).toStrictEqual({ clientId: id.trim(), clientSecret: secret.trim() });
    }
  });

  test('無ければ、missing。アプリは、読めない（片方だけでも）', () => {
    expect(discordState(undefined)).toStrictEqual({ id: 'missing', secret: 'missing' });
    expect(discordState({})).toStrictEqual({ id: 'missing', secret: 'missing' });
    expect(discordState({ DISCORD_CLIENT_ID: ID })).toStrictEqual({ id: 'ready', secret: 'missing' });
    expect(discordState({ DISCORD_CLIENT_SECRET: SECRET })).toStrictEqual({ id: 'missing', secret: 'ready' });
    for (const env of [undefined, {}, { DISCORD_CLIENT_ID: ID }, { DISCORD_CLIENT_SECRET: SECRET }]) expect(discordApp(env), JSON.stringify(env)).toBeNull();
  });

  test('番号：数字だけの 15〜20 字でなければ、unreadable', () => {
    const bad: readonly unknown[] = ['', ' ', '1'.repeat(14), '1'.repeat(21), `${ID}x`, `x${ID}`, `${ID.slice(0, 9)} ${ID.slice(9)}`, `-${ID.slice(1)}`, `${ID.slice(0, 17)}.5`, '１'.repeat(18), SECRET, null, 0, 100000000000071000, true, {}, [ID]];
    for (const value of bad) {
      expect(discordState({ DISCORD_CLIENT_ID: value, DISCORD_CLIENT_SECRET: SECRET }), JSON.stringify(value)).toStrictEqual({ id: 'unreadable', secret: 'ready' });
      expect(discordApp({ DISCORD_CLIENT_ID: value, DISCORD_CLIENT_SECRET: SECRET }), JSON.stringify(value)).toBeNull();
    }
  });

  test('秘密：空白の無い、ASCII の 16〜128 字でなければ、unreadable', () => {
    const bad: readonly unknown[] = ['', ' ', 'x'.repeat(15), 'x'.repeat(129), `${SECRET} ${SECRET}`, `${SECRET}\n${SECRET}`, `${SECRET}あ`, `${SECRET}\u0000`, `${SECRET}\u007f`, null, 0, true, {}, [SECRET]];
    for (const value of bad) {
      expect(discordState({ DISCORD_CLIENT_ID: ID, DISCORD_CLIENT_SECRET: value }), JSON.stringify(value)).toStrictEqual({ id: 'ready', secret: 'unreadable' });
      expect(discordApp({ DISCORD_CLIENT_ID: ID, DISCORD_CLIENT_SECRET: value }), JSON.stringify(value)).toBeNull();
    }
  });
});

describe('ブラウザを移す先のアドレス（authorizeUrl）', () => {
  test('Discord の、許可を求める画面。付けるのは、決めた8つだけ。アプリの秘密と、PKCE の元の値は、入れない', async () => {
    const url = new URL(await authorizeUrl(APP, { state: STATE, verifier: VERIFIER }, HERE));
    expect(`${url.origin}${url.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(DISCORD_AUTHORIZE_URL).toBe('https://discord.com/oauth2/authorize');
    expect(url.hash).toBe('');
    expect(Object.fromEntries(url.searchParams.entries())).toStrictEqual({
      response_type: 'code',
      client_id: ID,
      scope: 'identify',
      state: STATE,
      redirect_uri: HERE,
      code_challenge: await s256(VERIFIER),
      code_challenge_method: 'S256',
      prompt: 'none',
    });
    expect([...url.searchParams.keys()]).toHaveLength(8);
    expect(url.href).not.toContain(SECRET);
    expect(url.href).not.toContain(VERIFIER);
  });

  test('求める範囲は、identify だけ（メールアドレスの範囲・入っているサーバーの範囲は、求めない）', () => {
    expect(DISCORD_SCOPE).toBe('identify');
  });

  test('PKCE のハッシュは、元の値ごとに違う。戻り先は、字を置き換えて、そのまま届く', async () => {
    const a = new URL(await authorizeUrl(APP, { state: STATE, verifier: VERIFIER }, 'http://localhost:8280/api/login/discord/callback'));
    const b = new URL(await authorizeUrl(APP, { state: STATE, verifier: 'w'.repeat(43) }, 'http://localhost:8280/api/login/discord/callback'));
    expect(a.searchParams.get('code_challenge')).not.toBe(b.searchParams.get('code_challenge'));
    expect(a.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.searchParams.get('redirect_uri')).toBe('http://localhost:8280/api/login/discord/callback');
    expect(a.href).toContain('redirect_uri=http%3A%2F%2Flocalhost%3A8280%2Fapi%2Flogin%2Fdiscord%2Fcallback');
  });
});

describe('申請の一覧に出す、ユーザー名（nameOf）', () => {
  test('今の形のアカウント（番号が 0）は、ユーザー名だけ。前の形は、# と、4 桁の番号を足す', () => {
    const cases: readonly [unknown, unknown, string][] = [
      ['runner.one', '0', 'runner.one'],
      ['runner_1', undefined, 'runner_1'],
      ['runner', '0000', 'runner'],
      ['Nelly', '1337', 'Nelly#1337'],
      ['Nelly', '0001', 'Nelly#0001'],
      ['走る人', '4242', '走る人#4242'],
      // 4 桁の数字でない番号は、足さない。
      ['runner', '133', 'runner'],
      ['runner', '13370', 'runner'],
      ['runner', 1337, 'runner'],
      ['runner', '13a7', 'runner'],
      ['runner', null, 'runner'],
      ['a', '0', 'a'],
      ['x'.repeat(32), '0', 'x'.repeat(32)],
      ['😀'.repeat(32), '0', '😀'.repeat(32)],
    ];
    for (const [username, discriminator, expected] of cases) expect(nameOf({ username, discriminator }), JSON.stringify([username, discriminator])).toBe(expected);
  });

  test('文字でない・空・32 字より長い・見えない字や、向きを変える字がある、ときは、空', () => {
    const bad: readonly unknown[] = [undefined, null, 0, true, {}, ['runner'], '', 'x'.repeat(33), '😀'.repeat(33), 'run\nner', 'run\tner', 'run\u0000ner', 'run\u007fner', 'run\u0085ner', 'run\u200bner', 'run\u200dner', 'run\u202ener', 'run\u2066ner', 'run\ufeffner', 'run\u2028ner', 'run\u2029ner', '\u202enimda'];
    for (const username of bad) {
      expect(nameOf({ username, discriminator: '0' }), JSON.stringify(username)).toBe('');
      expect(nameOf({ username, discriminator: '1337' }), JSON.stringify(username)).toBe('');
    }
    expect(nameOf({})).toBe('');
  });
});

describe('引換券を替えて、本人を聞く（identify）', () => {
  /** 許可を求める画面を経て、引換券をもらう。 */
  async function granted(user: unknown = USER, verifier = VERIFIER, redirectUri = HERE) {
    const discord = fakeDiscord(APP);
    const back = new URL(discord.approve(await authorizeUrl(APP, { state: STATE, verifier }, redirectUri), user));
    return { discord, code: back.searchParams.get('code') ?? '' };
  }
  const grantOf = (code: string) => ({ code, verifier: VERIFIER, redirectUri: HERE });
  const json = (body: unknown, status = 200) => () => Response.json(body, { status });

  test('本人の番号と、ユーザー名を返す。Discord に送る要求は、2つ（替える・聞く）だけ', async () => {
    const { discord, code } = await granted();
    expect(await identify(APP, grantOf(code), discord.fetch)).toStrictEqual({ discordId: '200000000000000001', name: 'runner.one' });
    expect(discord.calls.map((call) => `${call.method} ${call.url}`)).toStrictEqual(['POST https://discord.com/api/oauth2/token', 'GET https://discord.com/api/v10/users/@me']);
    expect([DISCORD_TOKEN_URL, DISCORD_USER_URL]).toStrictEqual(['https://discord.com/api/oauth2/token', 'https://discord.com/api/v10/users/@me']);
  });

  test('替える要求：フォームの形で、決めた6つを送る。行き先の変わる答えは、たどらない。待つ時間に、限りがある', async () => {
    const { discord, code } = await granted();
    await identify(APP, grantOf(code), discord.fetch);
    const [exchange] = discord.calls;
    expect(exchange?.headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(Object.fromEntries(new URLSearchParams(exchange?.body ?? '').entries())).toStrictEqual({
      grant_type: 'authorization_code',
      code,
      redirect_uri: HERE,
      code_verifier: VERIFIER,
      client_id: ID,
      client_secret: SECRET,
    });
    expect(exchange?.redirect).toBe('manual');
    expect(exchange?.signal).toBeInstanceOf(AbortSignal);
    expect(exchange?.signal?.aborted).toBe(false);
    // アプリの秘密は、アドレスにも、ヘッダーにも、書かない（本文だけ）。
    expect(exchange?.url).not.toContain(SECRET);
    expect(JSON.stringify(exchange?.headers)).not.toContain(SECRET);
  });

  test('どちらの要求にも、Discord の文書の形の User-Agent（中の URL は、戻り先の出どころ）', async () => {
    expect(userAgentOf('https://app.example')).toBe('DiscordBot (https://app.example, 1)');
    const { discord, code } = await granted();
    await identify(APP, grantOf(code), discord.fetch);
    expect(discord.calls.map((call) => call.headers['user-agent'])).toStrictEqual(['DiscordBot (https://app.example, 1)', 'DiscordBot (https://app.example, 1)']);
    const local = await granted(USER, VERIFIER, 'http://localhost:8280/api/login/discord/callback');
    await identify(APP, { ...grantOf(local.code), redirectUri: 'http://localhost:8280/api/login/discord/callback' }, local.discord.fetch);
    expect(local.discord.calls.map((call) => call.headers['user-agent'])).toStrictEqual(['DiscordBot (http://localhost:8280, 1)', 'DiscordBot (http://localhost:8280, 1)']);
  });

  test('待つ時間の限りは、10 秒。2つの要求に、同じ限り（合わせて、10 秒）を渡す', async () => {
    expect(TIMEOUT_MS).toBe(10_000);
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const { discord, code } = await granted();
    await identify(APP, grantOf(code), discord.fetch);
    expect(timeout.mock.calls).toStrictEqual([[10_000]]);
    const made = timeout.mock.results[0]?.value as AbortSignal;
    expect(discord.calls.map((call) => call.signal === made)).toStrictEqual([true, true]);
  });

  test('読まない答えの本文は、捨てる（替える口・聞く口が、200 でも 400 でもない番号で答えたとき）', async () => {
    const cancelled: string[] = [];
    const streaming = (name: string, status: number) => () =>
      new Response(new ReadableStream({ pull: (controller) => controller.enqueue(new TextEncoder().encode('x')), cancel: () => void cancelled.push(name) }), { status });
    const first = await granted();
    first.discord.tokenReply = streaming('token', 500);
    await expect(identify(APP, grantOf(first.code), first.discord.fetch)).rejects.toThrow('discord did not exchange the code');
    const second = await granted();
    second.discord.userReply = streaming('user', 503);
    await expect(identify(APP, grantOf(second.code), second.discord.fetch)).rejects.toThrow('discord did not identify the user');
    expect(cancelled).toStrictEqual(['token', 'user']);
  });

  test('聞く要求：受け取ったアクセストークンだけを付ける。アプリの秘密も、引換券も、送らない', async () => {
    const { discord, code } = await granted();
    await identify(APP, grantOf(code), discord.fetch);
    const [, ask] = discord.calls;
    expect(ask?.headers.authorization).toBe(`Bearer ${discord.issued[0] ?? ''}`);
    expect(ask?.body).toBeNull();
    expect(ask?.redirect).toBe('manual');
    expect(ask?.signal).toBeInstanceOf(AbortSignal);
    const sent = JSON.stringify([ask?.url, ask?.headers, ask?.body]);
    expect(sent).not.toContain(SECRET);
    expect(sent).not.toContain(code);
    expect(sent).not.toContain(VERIFIER);
  });

  test('ユーザー名は、前の形なら、番号つき。受け取れない名前でも、本人の番号は、返す', async () => {
    const legacy = await granted({ id: '200000000000000002', username: 'Nelly', discriminator: '1337' });
    expect(await identify(APP, grantOf(legacy.code), legacy.discord.fetch)).toStrictEqual({ discordId: '200000000000000002', name: 'Nelly#1337' });
    const odd = await granted({ id: '200000000000000003', username: 'ad\u202enim' });
    expect(await identify(APP, grantOf(odd.code), odd.discord.fetch)).toStrictEqual({ discordId: '200000000000000003', name: '' });
  });

  test('Discord が、引換券を断ったら（invalid_grant）、null。本人は、聞かない：知らない引換券・使った引換券・PKCE の値が違う・戻り先が違う', async () => {
    const unknown = fakeDiscord(APP);
    expect(await identify(APP, grantOf('code-nope'), unknown.fetch)).toBeNull();
    expect(unknown.calls).toHaveLength(1);

    const used = await granted();
    expect(await identify(APP, grantOf(used.code), used.discord.fetch)).not.toBeNull();
    expect(await identify(APP, grantOf(used.code), used.discord.fetch)).toBeNull();
    expect(used.discord.calls).toHaveLength(3);

    const other = await granted();
    expect(await identify(APP, { ...grantOf(other.code), verifier: 'w'.repeat(43) }, other.discord.fetch)).toBeNull();

    const elsewhere = await granted();
    expect(await identify(APP, { ...grantOf(elsewhere.code), redirectUri: 'https://other.example/api/login/discord/callback' }, elsewhere.discord.fetch)).toBeNull();
  });

  test('替える口の、ほかの不調は、投げる（本人は、聞かない）：アプリの秘密が違う・断りの訳が違う・混んでいる・落ちた・行き先が変わる・JSON でない・形が違う', async () => {
    const wrongSecret = await granted();
    await expect(identify({ clientId: ID, clientSecret: `${SECRET}x` }, grantOf(wrongSecret.code), wrongSecret.discord.fetch)).rejects.toThrow();
    expect(wrongSecret.discord.calls).toHaveLength(1);

    const replies: readonly (() => Response)[] = [
      json({ error: 'invalid_request' }, 400),
      json({ error: 'invalid_client' }, 400),
      json({}, 400),
      json([], 400),
      json({ error: 'invalid_grant' }, 401),
      json({ error: 'invalid_grant' }, 403),
      json({ message: 'You are being rate limited.', retry_after: 1 }, 429),
      json({ error: 'server_error' }, 500),
      json({ error: 'invalid_grant' }, 503),
      () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
      () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      () => new Response('<html>', { status: 400, headers: { 'content-type': 'text/html' } }),
      json(null),
      json('token'),
      json([{ access_token: 'x', token_type: 'Bearer' }]),
      json({ access_token: 'x', token_type: 'Bearer' }, 201),
    ];
    for (const [index, reply] of replies.entries()) {
      const { discord, code } = await granted();
      discord.tokenReply = reply;
      await expect(identify(APP, grantOf(code), discord.fetch), String(index)).rejects.toThrow();
      expect(discord.calls, String(index)).toHaveLength(1);
    }
  });

  test('受け取ったものが、アクセストークンの形でなければ、投げる（本人は、聞かない）', async () => {
    const bad: readonly unknown[] = [
      { token_type: 'Bearer' },
      { access_token: '', token_type: 'Bearer' },
      { access_token: 71004, token_type: 'Bearer' },
      { access_token: null, token_type: 'Bearer' },
      { access_token: 'has space', token_type: 'Bearer' },
      { access_token: 'line\r\nx-injected: 1', token_type: 'Bearer' },
      { access_token: 'x'.repeat(513), token_type: 'Bearer' },
      { access_token: 'ok-token' },
      { access_token: 'ok-token', token_type: 'MAC' },
      { access_token: 'ok-token', token_type: '' },
      { access_token: 'ok-token', token_type: 1 },
    ];
    for (const body of bad) {
      const { discord, code } = await granted();
      discord.tokenReply = json(body);
      await expect(identify(APP, grantOf(code), discord.fetch), JSON.stringify(body)).rejects.toThrow();
      expect(discord.calls, JSON.stringify(body)).toHaveLength(1);
    }
  });

  test('アクセストークンの種類の、大文字と小文字は、区別しない', async () => {
    for (const type of ['Bearer', 'bearer', 'BEARER']) {
      const { discord, code } = await granted();
      const real = discord.fetch;
      discord.tokenReply = async () => {
        discord.tokenReply = null;
        const reply = (await (await real(DISCORD_TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: discord.calls[0]?.body ?? '' })).json()) as Record<string, unknown>;
        return Response.json({ ...reply, token_type: type });
      };
      expect(await identify(APP, grantOf(code), discord.fetch), type).toStrictEqual({ discordId: '200000000000000001', name: 'runner.one' });
    }
  });

  test('本人を聞く口の不調は、投げる：断られた・落ちた・行き先が変わる・JSON でない・番号が、決めた形でない', async () => {
    const replies: readonly (() => Response)[] = [
      json({ message: '401: Unauthorized', code: 0 }, 401),
      json({ message: 'rate limited' }, 429),
      json({}, 500),
      json(USER, 201),
      () => new Response(null, { status: 302, headers: { location: 'https://elsewhere.example/' } }),
      () => new Response('<html>', { status: 200, headers: { 'content-type': 'text/html' } }),
      json(null),
      json([USER]),
      json({ username: 'runner.one' }),
      json({ ...USER, id: Number(USER.id) }),
      json({ ...USER, id: '' }),
      json({ ...USER, id: '1'.repeat(14) }),
      json({ ...USER, id: '1'.repeat(21) }),
      json({ ...USER, id: '20000000000000000x' }),
      json({ ...USER, id: ' 200000000000000001' }),
      json({ ...USER, id: '-200000000000000001' }),
      json({ ...USER, id: null }),
    ];
    for (const [index, reply] of replies.entries()) {
      const { discord, code } = await granted();
      discord.userReply = reply;
      await expect(identify(APP, grantOf(code), discord.fetch), String(index)).rejects.toThrow();
      expect(discord.calls, String(index)).toHaveLength(2);
    }
  });

  test('届かない・時間切れ（要求が投げた）ときは、そのまま投げる', async () => {
    const down = new TypeError('network down');
    await expect(identify(APP, grantOf('code-x'), () => Promise.reject(down))).rejects.toBe(down);
    const { discord, code } = await granted();
    const timeout = new DOMException('timed out', 'TimeoutError');
    discord.userReply = () => Promise.reject(timeout);
    await expect(identify(APP, grantOf(code), discord.fetch)).rejects.toBe(timeout);
  });

  test('答えの本文を、読んでいる途中で落ちたときも、その誤りを、そのまま投げる（JSON として読めない、とは、別）', async () => {
    const broken = (error: unknown, status: number) => () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.error(error);
          },
        }),
        { status },
      );
    for (const status of [200, 400]) {
      const { discord, code } = await granted();
      const cut = new TypeError('connection lost');
      discord.tokenReply = broken(cut, status);
      await expect(identify(APP, grantOf(code), discord.fetch), String(status)).rejects.toBe(cut);
    }
    const { discord, code } = await granted();
    const timeout = new DOMException('timed out', 'TimeoutError');
    discord.userReply = broken(timeout, 200);
    await expect(identify(APP, grantOf(code), discord.fetch)).rejects.toBe(timeout);
  });

  test('投げる値のメッセージに、Discord の答えの中身・引換券・アプリの秘密・アクセストークンを、入れない', async () => {
    const MARK = 'mark-71e4';
    const messages: string[] = [];
    const run = async (arrange: (discord: Awaited<ReturnType<typeof granted>>['discord']) => void, app: DiscordApp = APP) => {
      const { discord, code } = await granted({ ...USER, id: MARK });
      arrange(discord);
      try {
        await identify(app, grantOf(code), discord.fetch);
        throw new Error('did not throw');
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        messages.push(message);
        for (const secret of [MARK, code, SECRET, VERIFIER, ...discord.issued]) expect(message).not.toContain(secret);
      }
    };
    await run((discord) => (discord.tokenReply = json({ error: MARK, error_description: MARK }, 400)));
    await run((discord) => (discord.tokenReply = json({ error: MARK }, 500)));
    await run((discord) => (discord.tokenReply = json({ access_token: `${MARK} x`, token_type: 'Bearer' })));
    await run((discord) => (discord.userReply = json({ message: MARK }, 401)));
    await run(() => undefined);
    await run(() => undefined, { clientId: ID, clientSecret: `${SECRET}x` });
    // JSON として読めない答え：実行環境の誤りの文には、本文の一部が入る。決まった文の誤りに、替わっていること。
    const page = (status: number) => () => new Response(`${MARK} <html>`, { status, headers: { 'content-type': 'text/html' } });
    await run((discord) => (discord.tokenReply = page(200)));
    await run((discord) => (discord.tokenReply = page(400)));
    await run((discord) => (discord.userReply = page(200)));
    // JSON だが、入れ物でない答え。
    await run((discord) => (discord.tokenReply = json([MARK])));
    await run((discord) => (discord.tokenReply = json(MARK, 400)));
    await run((discord) => (discord.userReply = json([MARK])));
    expect(messages.slice(6)).toStrictEqual(Array.from({ length: 6 }, () => 'discord answered in an unexpected shape'));
    expect(messages).toHaveLength(12);
    expect(messages).not.toContain('did not throw');
    // 自分で投げる誤りの文は、決まった文（場面ごとに、1つ）。
    expect(messages.slice(0, 6)).toStrictEqual([
      'discord refused the exchange',
      'discord did not exchange the code',
      'discord granted an unexpected token',
      'discord did not identify the user',
      'discord identified an unexpected user',
      'discord did not exchange the code',
    ]);
  });
});
