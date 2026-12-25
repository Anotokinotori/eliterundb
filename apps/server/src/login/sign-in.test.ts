import { env as workerEnv } from 'cloudflare:workers';
import { ENTRANCE_MODES } from '@eliterundb/api-contract';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { migrate, type SharedDb } from '../shared/db.ts';
import { DISCORD_TOKEN_URL } from './discord.ts';
import { fakeAuthenticator } from './fake-authenticator.ts';
import { type FakeDiscord, fakeDiscord } from './fake-discord.ts';
import { CLEARED_FLOW_COOKIE, FLOW_COOKIE, flowOf } from './flow.ts';
import { provesGate } from './gate.ts';
import { readSession, SESSION_COOKIE, tokenOf } from './session.ts';
import { beginLogin, finishLogin, LOGIN_CALLBACK_PATH, type LoginBindings } from './sign-in.ts';

// Discord でログインする（DK-0071）。Discord には、つながない（答えは、作り物。login/fake-discord.ts）。
// 共有のデータは、試験の実行環境の D1（手元の入れ物）。秘密の値は、どれも、試験のための作り物。

const db: SharedDb = workerEnv.DB;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const KEY = 'entrance-key-for-the-tests';
const APP = { clientId: '100000000000071004', clientSecret: 'sample-app-secret-for-tests-71e4' };
const ORIGIN = 'https://app.example';
const ONE = { id: '200000000000000001', username: 'runner.one', discriminator: '0', global_name: 'Runner One' };
const TWO = { id: '200000000000000002', username: 'Nelly', discriminator: '1337' };

const ENV: LoginBindings = { DB: workerEnv.DB, SESSION_EPOCH: EPOCH, GATE_KEY: KEY, DISCORD_CLIENT_ID: APP.clientId, DISCORD_CLIENT_SECRET: APP.clientSecret };

type AccountRow = { id: string; discord_id: string; created_at: number; admitted_at: number | null };
const accounts = async () => (await db.prepare(`SELECT id, discord_id, created_at, admitted_at FROM accounts ORDER BY created_at, discord_id`).all<AccountRow>()).results;
const applications = async () => (await db.prepare(`SELECT account_id, discord_name, applied_at FROM applications ORDER BY applied_at`).all<{ account_id: string; discord_name: string; applied_at: number }>()).results;
const sessions = async () => (await db.prepare(`SELECT account_id, epoch, created_at FROM sessions ORDER BY created_at`).all<{ account_id: string; epoch: string; created_at: number }>()).results;
const addAccount = (id: string, discordId: string, admittedAt: number | null = null) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, discordId, NOW - 9000, admittedAt).run();

/** `Set-Cookie` の値の、頭の「名前=値」。 */
const pairOf = (cookie: string) => cookie.split(';')[0] ?? '';

let discord: FakeDiscord;

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  discord = fakeDiscord(APP);
  // この試験から出る要求は、どれも、作り物の Discord に届く（ほかのアドレスへの要求は、作り物が、投げる）。
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => discord.fetch(input as RequestInfo | URL, init));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** 始めて、Discord で、その人が許可した、戻りの要求を作る。 */
async function returned(user: unknown, key: string | undefined, env: LoginBindings = ENV, origin = ORIGIN) {
  const begun = await beginLogin(env, origin, key);
  return { begun, request: { url: discord.approve(begun.url, user), cookie: pairOf(begun.cookie) } };
}

describe('ログインを始める（beginLogin）', () => {
  test('返すのは、Discord の、許可を求める画面のアドレスと、途中の覚えのクッキー。Discord には、つながない。共有のデータは、使わない', async () => {
    const untouchable = { ...ENV, DB: { prepare: () => { throw new Error('must not be used'); }, batch: () => { throw new Error('must not be used'); } } } as unknown as LoginBindings;
    const begun = await beginLogin(untouchable, ORIGIN, undefined);
    const url = new URL(begun.url);
    expect(`${url.origin}${url.pathname}`).toBe('https://discord.com/oauth2/authorize');
    expect(url.searchParams.get('client_id')).toBe(APP.clientId);
    expect(url.searchParams.get('redirect_uri')).toBe('https://app.example/api/login/discord/callback');
    expect(LOGIN_CALLBACK_PATH).toBe('/api/login/discord/callback');
    expect(begun.cookie).toMatch(/^__Host-login=[^;]+; Max-Age=600; Path=\/; Secure; HttpOnly; SameSite=Lax$/);
    expect(discord.calls).toStrictEqual([]);
    expect(begun.keyed).toBe(false);
  });

  test('アドレスの state は、クッキーの state。アドレスの code_challenge は、クッキーの verifier のハッシュ（verifier そのものは、アドレスに無い）', async () => {
    const begun = await beginLogin(ENV, ORIGIN, undefined);
    const flow = flowOf(pairOf(begun.cookie));
    const url = new URL(begun.url);
    expect(flow).not.toBeNull();
    expect(url.searchParams.get('state')).toBe(flow?.state);
    const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(flow?.verifier ?? '')));
    expect(url.searchParams.get('code_challenge')).toBe(btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', ''));
    expect(begun.url).not.toContain(flow?.verifier ?? 'x');
    expect(flow?.state).not.toBe(flow?.verifier);
  });

  test('呼ぶたびに、state も、verifier も、違う', async () => {
    const flows = await Promise.all(Array.from({ length: 16 }, async () => flowOf(pairOf((await beginLogin(ENV, ORIGIN, KEY)).cookie))));
    expect(new Set(flows.map((flow) => flow?.state)).size).toBe(16);
    expect(new Set(flows.map((flow) => flow?.verifier)).size).toBe(16);
    expect(new Set(flows.map((flow) => flow?.proof)).size).toBe(16);
  });

  test('入口の鍵が合えば、keyed と、鍵を出した印（state に結んだもの）。鍵そのものは、アドレスにも、クッキーにも、無い', async () => {
    const begun = await beginLogin(ENV, ORIGIN, KEY);
    const flow = flowOf(pairOf(begun.cookie));
    expect(begun.keyed).toBe(true);
    expect(flow?.proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await provesGate(ENV, flow?.state ?? '', flow?.proof)).toBe(true);
    expect(begun.url).not.toContain(KEY);
    expect(begun.cookie).not.toContain(KEY);
    expect(begun.url).not.toContain(flow?.proof ?? 'x');
  });

  test('鍵が、無い・合わない・サーバーに鍵が無い、ときも、始める（keyed は false。印は、空）', async () => {
    const cases: readonly [LoginBindings, string | undefined][] = [
      [ENV, undefined],
      [ENV, ''],
      [ENV, `${KEY}x`],
      [ENV, KEY.toUpperCase()],
      [{ ...ENV, GATE_KEY: undefined }, KEY],
      [{ ...ENV, GATE_KEY: 'short' }, 'short'],
    ];
    for (const [env, key] of cases) {
      const begun = await beginLogin(env, ORIGIN, key);
      expect(begun.keyed, String(key)).toBe(false);
      expect(flowOf(pairOf(begun.cookie))?.proof, String(key)).toBeNull();
      expect(begun.url, String(key)).toMatch(/^https:\/\/discord\.com\/oauth2\/authorize\?/);
    }
  });

  test('Discord のアプリの番号・秘密か、ログインの代が、無い・読めないときは、投げる（アドレスも、クッキーも、出さない）', async () => {
    const lacking: readonly (LoginBindings | undefined)[] = [
      undefined,
      {},
      { ...ENV, DISCORD_CLIENT_ID: undefined },
      { ...ENV, DISCORD_CLIENT_ID: 'not-a-number' },
      { ...ENV, DISCORD_CLIENT_SECRET: undefined },
      { ...ENV, DISCORD_CLIENT_SECRET: 'short' },
      { ...ENV, SESSION_EPOCH: undefined },
      { ...ENV, SESSION_EPOCH: 'mark-71e4' },
    ];
    for (const env of lacking) await expect(beginLogin(env, ORIGIN, KEY), JSON.stringify(env)).rejects.toThrow('login is not configured');
    expect(discord.calls).toStrictEqual([]);
  });

  test('戻り先は、要求の届いた出どころの、戻りの道', async () => {
    for (const origin of ['http://localhost:8280', 'https://www.example.workers.dev']) {
      expect(new URL((await beginLogin(ENV, origin, undefined)).url).searchParams.get('redirect_uri')).toBe(`${origin}/api/login/discord/callback`);
    }
  });
});

describe('Discord から戻ってきた要求を、終わらせる（finishLogin）', () => {
  test('approval・鍵を出した、初めての人：アカウントと、申請と、ログインを作る。途中の覚えを消し、ログインのクッキーを付ける', async () => {
    const { request } = await returned(ONE, KEY);
    const finished = await finishLogin(ENV, 'approval', request, NOW);
    expect(finished.result).toBe('signed-in');
    expect(finished.error).toBeUndefined();
    expect(finished.cookies).toHaveLength(2);
    expect(finished.cookies[0]).toBe(CLEARED_FLOW_COOKIE);
    expect(finished.cookies[1]).toMatch(/^__Host-session=[A-Za-z0-9_-]{43}; Max-Age=\d+; Path=\/; Secure; HttpOnly; SameSite=Strict$/);
    const [account] = await accounts();
    expect(await accounts()).toStrictEqual([{ id: account?.id, discord_id: ONE.id, created_at: NOW, admitted_at: null }]);
    expect(await applications()).toStrictEqual([{ account_id: account?.id, discord_name: 'runner.one', applied_at: NOW }]);
    expect(await sessions()).toStrictEqual([{ account_id: account?.id, epoch: EPOCH, created_at: NOW }]);
    // 付けたクッキーで、その人として、確かめられる（入室は、まだ）。
    const token = tokenOf(pairOf(finished.cookies[1] ?? ''));
    expect(await readSession(db, token ?? '', EPOCH, NOW + 1)).toEqual({ id: account?.id, admitted: false, suspended: false, withdrawing: null });
  });

  test('Discord に送るのは、替える要求と、聞く要求の、2つ。戻り先は、戻りの要求の出どころ。PKCE の値は、クッキーのもの', async () => {
    const { begun, request } = await returned(ONE, KEY);
    await finishLogin(ENV, 'approval', request, NOW);
    expect(discord.calls.map((call) => `${call.method} ${call.url}`)).toStrictEqual(['POST https://discord.com/api/oauth2/token', 'GET https://discord.com/api/v10/users/@me']);
    const form = new URLSearchParams(discord.calls[0]?.body ?? '');
    expect(form.get('redirect_uri')).toBe('https://app.example/api/login/discord/callback');
    expect(form.get('code_verifier')).toBe(flowOf(pairOf(begun.cookie))?.verifier);
    expect(form.get('code')).toBe(new URL(request.url).searchParams.get('code'));
  });

  test('Discord から受け取ったもの（アクセストークン・表示の名前）は、クッキーにも、共有のデータにも、残さない。ユーザー名は、申請にだけ', async () => {
    const { request } = await returned(ONE, KEY);
    const finished = await finishLogin(ENV, 'approval', request, NOW);
    const stored = JSON.stringify([await accounts(), await sessions(), await db.prepare(`SELECT * FROM sessions`).all(), finished.cookies]);
    expect(discord.issued).toHaveLength(1);
    for (const secret of [...discord.issued, 'Runner One', 'runner.one', 'refresh-', new URL(request.url).searchParams.get('code') ?? 'x']) expect(stored).not.toContain(secret);
    expect(JSON.stringify(await applications())).toContain('runner.one');
    expect(JSON.stringify(await applications())).not.toContain('Runner One');
  });

  test('approval・鍵を出していない、初めての人：key-needed。Discord で確かめたあとでも、共有のデータを、書かない', async () => {
    for (const key of [undefined, '', `${KEY}x`]) {
      const { request } = await returned(ONE, key);
      const finished = await finishLogin(ENV, 'approval', request, NOW);
      expect(finished, String(key)).toStrictEqual({ result: 'key-needed', cookies: [CLEARED_FLOW_COOKIE] });
    }
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
    expect(await sessions()).toStrictEqual([]);
    expect(discord.calls).toHaveLength(6);
  });

  test('前からアカウントのある人は、鍵を出さなくても、ログインできる（入室の欄・申請は、変えない）', async () => {
    await addAccount('acc-pending', ONE.id);
    await addAccount('acc-admitted', TWO.id, NOW - 5000);
    for (const [user, id, admitted] of [
      [ONE, 'acc-pending', false],
      [TWO, 'acc-admitted', true],
    ] as const) {
      const { request } = await returned(user, undefined);
      const finished = await finishLogin(ENV, 'approval', request, NOW);
      expect(finished.result).toBe('signed-in');
      expect(await readSession(db, tokenOf(pairOf(finished.cookies[1] ?? '')) ?? '', EPOCH, NOW + 1)).toEqual({ id, admitted, suspended: false, withdrawing: null });
    }
    expect((await accounts()).map((row) => [row.id, row.admitted_at])).toStrictEqual([
      ['acc-pending', null],
      ['acc-admitted', NOW - 5000],
    ]);
    expect(await applications()).toStrictEqual([]);
  });

  test('アカウントを引いてから、ログインを作るまでに、そのアカウントの Discord の番号が替わったら、failed：ログインは、作らない', async () => {
    for (const other of ['moved:acc-1', TWO.id]) {
      await db.prepare(`DELETE FROM accounts`).run();
      await addAccount('acc-1', ONE.id, NOW - 5000);
      let starting = false;
      const DB: SharedDb = {
        prepare: (sql) => ((starting ||= sql.startsWith('INSERT INTO sessions')), db.prepare(sql)),
        batch: async (statements) => (starting && (await db.prepare(`UPDATE accounts SET discord_id = ? WHERE id = 'acc-1'`).bind(other).run()), db.batch(statements)),
      };
      const { request } = await returned(ONE, undefined);
      const finished = await finishLogin({ ...ENV, DB }, 'approval', request, NOW);
      expect([finished.result, finished.cookies, await sessions()], other).toStrictEqual(['failed', [CLEARED_FLOW_COOKIE], []]);
      expect((await accounts()).map((row) => row.discord_id), other).toStrictEqual([other]);
    }
  });

  test('鍵を出した印は、今の鍵で、確かめ直す：始めたあとで、鍵を取り替えたら・鍵を外したら、初めての人は、key-needed', async () => {
    for (const GATE_KEY of ['another-entrance-key-71e4', undefined, 'short']) {
      const { begun, request } = await returned(ONE, KEY);
      expect(begun.keyed).toBe(true);
      expect((await finishLogin({ ...ENV, GATE_KEY }, 'approval', request, NOW)).result, String(GATE_KEY)).toBe('key-needed');
    }
    expect(await accounts()).toStrictEqual([]);
  });

  test('ほかのやりとりの印は、使えない（鍵を出したやりとりの印を、鍵を出していないやりとりのクッキーに、書き足しても、key-needed）', async () => {
    const keyed = flowOf(pairOf((await beginLogin(ENV, ORIGIN, KEY)).cookie));
    const { begun, request } = await returned(ONE, undefined);
    const bare = flowOf(pairOf(begun.cookie));
    const forged = `${FLOW_COOKIE}=${bare?.state}.${bare?.verifier}.${keyed?.proof}`;
    expect(flowOf(forged)).not.toBeNull();
    expect((await finishLogin(ENV, 'approval', { url: request.url, cookie: forged }, NOW)).result).toBe('key-needed');
    expect(await accounts()).toStrictEqual([]);
  });

  test('途中の覚えが、無い・読めない・state が合わない、ときは、expired。クッキーには、触らない。Discord にも、共有のデータにも、つながない', async () => {
    const { request } = await returned(ONE, KEY);
    const other = await returned(TWO, KEY);
    const noState = new URL(request.url);
    noState.searchParams.delete('state');
    const emptyState = new URL(request.url);
    emptyState.searchParams.set('state', '');
    const before = discord.calls.length;
    const untouchable = { ...ENV, DB: undefined } as LoginBindings;
    const cases: readonly { url: string; cookie: string | null | undefined }[] = [
      { url: request.url, cookie: null },
      { url: request.url, cookie: undefined },
      { url: request.url, cookie: '' },
      { url: request.url, cookie: `${SESSION_COOKIE}=${'t'.repeat(43)}` },
      { url: request.url, cookie: `${FLOW_COOKIE}=broken` },
      { url: request.url, cookie: `${request.cookie}; ${request.cookie}` },
      // ほかのやりとりのクッキー（state が、合わない）。
      { url: request.url, cookie: other.request.cookie },
      { url: other.request.url, cookie: request.cookie },
      { url: noState.href, cookie: request.cookie },
      { url: emptyState.href, cookie: request.cookie },
      { url: `${ORIGIN}${LOGIN_CALLBACK_PATH}`, cookie: request.cookie },
      { url: `${ORIGIN}${LOGIN_CALLBACK_PATH}?error=access_denied&state=nope`, cookie: request.cookie },
    ];
    for (const [index, one] of cases.entries()) expect(await finishLogin(untouchable, 'approval', one, NOW), String(index)).toStrictEqual({ result: 'expired', cookies: [] });
    expect(discord.calls).toHaveLength(before);
    expect(await accounts()).toStrictEqual([]);
    // 断られたあとでも、そのやりとりは、続けられる（覚えを、消していない）。
    expect((await finishLogin(ENV, 'approval', request, NOW)).result).toBe('signed-in');
  });

  test('その人が、Discord で、やめたときは、cancelled。ほかの訳で、Discord が断ったときは、failed（投げた値は、無い）。どちらも、覚えを消し、Discord に、つながない', async () => {
    for (const [error, result] of [
      ['access_denied', 'cancelled'],
      ['invalid_scope', 'failed'],
      ['server_error', 'failed'],
      ['', 'failed'],
    ] as const) {
      const begun = await beginLogin(ENV, ORIGIN, KEY);
      const finished = await finishLogin(ENV, 'approval', { url: discord.deny(begun.url, error), cookie: pairOf(begun.cookie) }, NOW);
      expect(finished, error).toStrictEqual({ result, cookies: [CLEARED_FLOW_COOKIE] });
    }
    expect(discord.calls).toStrictEqual([]);
    expect(await accounts()).toStrictEqual([]);
  });

  test('やめた、という戻りに、引換券が付いていても、使わない', async () => {
    const { request } = await returned(ONE, KEY);
    const url = new URL(request.url);
    url.searchParams.set('error', 'access_denied');
    expect(await finishLogin(ENV, 'approval', { url: url.href, cookie: request.cookie }, NOW)).toStrictEqual({ result: 'cancelled', cookies: [CLEARED_FLOW_COOKIE] });
    expect(discord.calls).toStrictEqual([]);
  });

  test('引換券が、無い・空・長すぎる、ときは、expired（覚えを消す。Discord に、つながない）', async () => {
    for (const code of [null, '', 'x'.repeat(513)]) {
      const { request } = await returned(ONE, KEY);
      const url = new URL(request.url);
      if (code === null) url.searchParams.delete('code');
      else url.searchParams.set('code', code);
      expect(await finishLogin(ENV, 'approval', { url: url.href, cookie: request.cookie }, NOW), String(code).slice(0, 8)).toStrictEqual({ result: 'expired', cookies: [CLEARED_FLOW_COOKIE] });
    }
    expect(discord.calls).toStrictEqual([]);
    // 512 字までは、Discord に、聞く（Discord が、知らない引換券として、断る）。
    const { request } = await returned(ONE, KEY);
    const url = new URL(request.url);
    url.searchParams.set('code', 'x'.repeat(512));
    expect((await finishLogin(ENV, 'approval', { url: url.href, cookie: request.cookie }, NOW)).result).toBe('expired');
    expect(discord.calls).toHaveLength(1);
  });

  test('Discord が、引換券を断ったら、expired：同じ戻りを、もう1回・ほかの人の引換券を、自分のやりとりに持ち込む（PKCE の値が、合わない）', async () => {
    const { request } = await returned(ONE, KEY);
    expect((await finishLogin(ENV, 'approval', request, NOW)).result).toBe('signed-in');
    expect(await finishLogin(ENV, 'approval', request, NOW + 1)).toStrictEqual({ result: 'expired', cookies: [CLEARED_FLOW_COOKIE] });
    expect(await sessions()).toHaveLength(1);

    // 持ち込む人は、自分で始めたやりとり（自分の state と、クッキー）に、ほかの人の引換券を入れる。
    const victim = await returned(TWO, KEY);
    const attacker = await beginLogin(ENV, ORIGIN, KEY);
    const url = new URL(victim.request.url);
    url.searchParams.set('state', flowOf(pairOf(attacker.cookie))?.state ?? '');
    expect(await finishLogin(ENV, 'approval', { url: url.href, cookie: pairOf(attacker.cookie) }, NOW + 2)).toStrictEqual({ result: 'expired', cookies: [CLEARED_FLOW_COOKIE] });
    expect((await accounts()).map((row) => row.discord_id)).toStrictEqual([ONE.id]);
  });

  test('Discord の不調（落ちた・届かない・決めた形で答えない）は、failed と、投げられた値。共有のデータは、書かない', async () => {
    const down = new TypeError('network down');
    const replies: readonly (() => Response | Promise<Response>)[] = [() => Response.json({ error: 'server_error' }, { status: 500 }), () => Promise.reject(down), () => Response.json({ error: 'invalid_client' }, { status: 401 }), () => new Response('<html>')];
    for (const [index, reply] of replies.entries()) {
      const { request } = await returned(ONE, KEY);
      discord.tokenReply = reply;
      const finished = await finishLogin(ENV, 'approval', request, NOW);
      expect(finished.result, String(index)).toBe('failed');
      expect(finished.cookies, String(index)).toStrictEqual([CLEARED_FLOW_COOKIE]);
      expect(finished.error, String(index)).toBeInstanceOf(Error);
      discord.tokenReply = null;
    }
    const { request } = await returned(ONE, KEY);
    discord.userReply = () => Response.json({ id: 'not-a-number', username: 'x' });
    expect((await finishLogin(ENV, 'approval', request, NOW)).result).toBe('failed');
    expect(await accounts()).toStrictEqual([]);
    expect(await sessions()).toStrictEqual([]);
  });

  test('戻ってきたときに、Discord のアプリか、ログインの代が、読めなければ、failed（Discord に、つながない。共有のデータを、書かない）', async () => {
    for (const lack of [{ DISCORD_CLIENT_ID: undefined }, { DISCORD_CLIENT_SECRET: undefined }, { SESSION_EPOCH: undefined }, { SESSION_EPOCH: 'mark-71e4' }]) {
      const { request } = await returned(ONE, KEY);
      const before = discord.calls.length;
      const finished = await finishLogin({ ...ENV, ...lack }, 'approval', request, NOW);
      expect(finished.result, JSON.stringify(lack)).toBe('failed');
      expect((finished.error as Error).message).toBe('login is not configured');
      expect(discord.calls).toHaveLength(before);
    }
    expect(await accounts()).toStrictEqual([]);
  });

  test('共有のデータが、落ちたら、failed。その日の枠が尽きていたら、busy。どちらも、投げられた値を添える（finishLogin は、投げない）', async () => {
    const failing = (message: string): LoginBindings => ({ ...ENV, DB: { prepare: () => { throw new Error(message); }, batch: () => { throw new Error(message); } } } as unknown as LoginBindings);
    for (const [message, result] of [
      ['D1_ERROR: no such table', 'failed'],
      ["D1_ERROR: Your account has exceeded D1's free tier daily row read limit.", 'busy'],
    ] as const) {
      const { request } = await returned(ONE, KEY);
      const finished = await finishLogin(failing(message), 'approval', request, NOW);
      expect(finished.result, message).toBe(result);
      expect(finished.cookies, message).toStrictEqual([CLEARED_FLOW_COOKIE]);
      expect(finished.error, message).toBeInstanceOf(Error);
    }
    const { request } = await returned(ONE, KEY);
    expect((await finishLogin({ ...ENV, DB: undefined } as LoginBindings, 'approval', request, NOW)).result).toBe('failed');
  });

  test('サイトを止めているあいだ（site・all・読めない値）：初めての人のアカウントは、作らない（maintenance）。前からアカウントのある人は、ログインできる', async () => {
    await addAccount('acc-old', TWO.id, NOW - 5000);
    for (const HALT of ['site', 'all', 'site later', 'nope', 5]) {
      const env = { ...ENV, HALT } as LoginBindings;
      const fresh = await returned(ONE, KEY, env);
      expect(await finishLogin(env, 'approval', fresh.request, NOW), String(HALT)).toStrictEqual({ result: 'maintenance', cookies: [CLEARED_FLOW_COOKIE] });
      const old = await returned(TWO, undefined, env);
      expect((await finishLogin(env, 'approval', old.request, NOW)).result, String(HALT)).toBe('signed-in');
    }
    expect((await accounts()).map((row) => row.id)).toStrictEqual(['acc-old']);
    expect(await applications()).toStrictEqual([]);
    // ほかの切り替え（あとでよい処理を休ませる・ほかの機能を止める）では、作る。
    for (const [HALT, user] of [
      ['later', ONE],
      ['health session', { ...ONE, id: '200000000000000009' }],
    ] as const) {
      const env = { ...ENV, HALT } as LoginBindings;
      expect((await finishLogin(env, 'approval', (await returned(user, KEY, env)).request, NOW)).result, HALT).toBe('signed-in');
    }
    expect(await accounts()).toHaveLength(3);
  });

  test('管理者（設定の番号の人）だけは、サイトを止めていても、止めていないときと同じ（DK-0093）：入口の鍵が、要る。申請として入り、入室の許可は、付かない。設定が、そろっていなければ、ほかの人と同じ', async () => {
    const admin = { ADMIN_DISCORD_ID: ONE.id, ADMIN_PASSKEYS: (await fakeAuthenticator('es256')).setting };
    const land = async (env: LoginBindings, user: unknown, key?: string) => (await finishLogin(env, 'approval', (await returned(user, key, env)).request, NOW)).result;
    for (const HALT of ['site', 'all', 'nope']) {
      const env = { ...ENV, ...admin, HALT } as LoginBindings;
      expect([await land(env, TWO, KEY), await land(env, ONE)], HALT).toStrictEqual(['maintenance', 'key-needed']);
      for (const broken of [{ ADMIN_DISCORD_ID: undefined }, { ADMIN_DISCORD_ID: TWO.id }, { ADMIN_PASSKEYS: undefined }, { ADMIN_PASSKEYS: 'nope' }]) expect(await land({ ...env, ...broken } as LoginBindings, ONE, KEY), `${HALT} ${JSON.stringify(broken)}`).toBe('maintenance');
      expect(await accounts()).toStrictEqual([]);
      expect(await land(env, ONE, KEY), HALT).toBe('signed-in');
      expect((await accounts()).map((row) => [row.discord_id, row.admitted_at])).toStrictEqual([[ONE.id, null]]);
      expect(await applications()).toHaveLength(1);
      // 2回めからは、鍵が、要らない（アカウントがある）。
      expect(await land(env, ONE), HALT).toBe('signed-in');
      await db.prepare(`DELETE FROM accounts`).run();
    }
    // 利用を止められていれば、管理者でも、入れない。
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, 1, NULL)`).bind(ONE.id).run();
    expect(await land({ ...ENV, ...admin, HALT: 'site' } as LoginBindings, ONE, KEY)).toBe('suspended');
    await db.prepare(`DELETE FROM suspensions`).run();
  });

  test('関所の形ごと：token は、鍵を出した、初めての人に、入室の欄を付ける。open は、鍵が無くても、作る。どちらも、申請は、作らない', async () => {
    expect((await finishLogin(ENV, 'token', (await returned(ONE, undefined)).request, NOW)).result).toBe('key-needed');
    expect(await accounts()).toStrictEqual([]);
    expect((await finishLogin(ENV, 'token', (await returned(ONE, KEY)).request, NOW)).result).toBe('signed-in');
    expect((await finishLogin(ENV, 'open', (await returned(TWO, undefined)).request, NOW + 1)).result).toBe('signed-in');
    expect((await accounts()).map((row) => [row.discord_id, row.admitted_at])).toStrictEqual([
      [ONE.id, NOW],
      [TWO.id, null],
    ]);
    expect(await applications()).toStrictEqual([]);
    expect(ENTRANCE_MODES).toHaveLength(3);
  });

  test('token：許可を取り消した人（入室の欄が、空のアカウント）は、鍵を出して、ログインし直しても、入室の欄が、付かない', async () => {
    await addAccount('acc-revoked', ONE.id, null);
    const finished = await finishLogin(ENV, 'token', (await returned(ONE, KEY)).request, NOW);
    expect(await readSession(db, tokenOf(pairOf(finished.cookies[1] ?? '')) ?? '', EPOCH, NOW + 1)).toEqual({ id: 'acc-revoked', admitted: false, suspended: false, withdrawing: null });
  });

  test('同じ人の戻りが、2つ、同時に来ても、アカウントも、申請も、1つ（ログインは、それぞれ）', async () => {
    const first = await returned(ONE, KEY);
    const second = await returned(ONE, KEY);
    const finished = await Promise.all([finishLogin(ENV, 'approval', first.request, NOW), finishLogin(ENV, 'approval', second.request, NOW + 1)]);
    expect(finished.map((one) => one.result)).toStrictEqual(['signed-in', 'signed-in']);
    expect(await accounts()).toHaveLength(1);
    expect(await applications()).toHaveLength(1);
    expect(await sessions()).toHaveLength(2);
  });

  test('この試験の中の fetch は、作り物の Discord（知らないアドレス・知らない方法への要求は、投げる。外には、出ない）', async () => {
    await expect(fetch('https://elsewhere.example/')).rejects.toThrow('fake discord: unexpected request');
    await expect(fetch(DISCORD_TOKEN_URL)).rejects.toThrow('fake discord: unexpected request');
    await expect(fetch('https://discord.com/api/oauth2/token/revoke', { method: 'POST' })).rejects.toThrow('fake discord: unexpected request');
  });
});
