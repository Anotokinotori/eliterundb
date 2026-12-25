import { ACCOUNT_HEADER, ENTRANCE_MODES } from '@eliterundb/api-contract';
import { env as workerEnv } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { entry, type EntryBindings, entryFor } from './entry.ts';
import { type Admin, ADMIN_CHECK_MS, type AdminLogin } from './login/admin.ts';
import type { Insider } from './login/admit.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { type Account, isVerified, SESSION_COOKIE, SESSION_MS, startSession } from './login/session.ts';
import { failure, refusal, reportFailure } from './refuse.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 道の入口の、管理の道の確かめ（`admin-login`・`admin`。DK-0072）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const HERE = 'https://app.example';
const EPOCH = '2026-01-01';
const ADMIN_ID = '300000000000000001';
const db: SharedDb = workerEnv.DB;
const made: { key: FakeAuthenticator } = {} as never;

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

/** ボタンで止めている物を読む文（DK-0156）。 */
const STOPS = 'SELECT name FROM site_stops';
/** 共有のデータに送った文（ボタンで止めている物を読んだ分は、分けて、`stops` に）と、数えた点を、書き留める。 */
function watching(rest: EntryBindings = {}) {
  const sent: string[] = [];
  const stops: string[] = [];
  const points: Point[] = [];
  const DB: SharedDb = {
    prepare: (sql) => {
      (sql === STOPS ? stops : sent).push(sql);
      return db.prepare(sql);
    },
    batch: (statements) => db.batch(statements),
  };
  const env: EntryBindings = { DB, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: made.key.setting, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest };
  return { sent, stops, points, env };
}

/** 2つの相手の道を持つ、試しの振り分け。道の中身は、渡されたものを、書き留める。 */
function appFor(gate: ReturnType<typeof entryFor>) {
  const ran: { who: string; account: unknown; admin: unknown }[] = [];
  const app = new Hono<{ Bindings: EntryBindings }>()
    .post('/admin-login', gate({ feature: 'admin', who: 'admin-login' }), (c) => {
      ran.push({ who: 'admin-login', account: c.var.account, admin: c.var.admin });
      return c.json({ who: 'admin-login' });
    })
    .post('/admin', gate({ feature: 'admin', who: 'admin' }), (c) => {
      ran.push({ who: 'admin', account: c.var.account, admin: c.var.admin });
      return c.json({ who: 'admin' });
    })
    .get('/admin', gate({ feature: 'admin', who: 'admin' }), (c) => {
      ran.push({ who: 'admin', account: c.var.account, admin: c.var.admin });
      return c.json({ who: 'admin' });
    })
    .notFound(() => refusal('not-found'))
    .onError((error) => {
      reportFailure(error);
      return failure(error);
    });
  return { app, ran };
}

const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin' };
const as = (token: string) => ({ ...OWN, cookie: `${SESSION_COOKIE}=${token}` });

/**
 * 来る人。管理者でない人（入室の前・入室を許可された）・管理者（パスキーの確かめの前・確かめが切れた・確かめが効いている）。
 * 管理者のアカウントは、入室の前（管理の道は、入室の欄を見ない）。
 */
const tokens = { pending: '', admitted: '', login: '', lapsed: '', checked: '', expired: '' };
const hashes: Record<string, string> = {};

beforeAll(async () => {
  // 表を作り、「済んだ」の印を立てておく（あとの試験で、共有のデータに送る文が、ログインの確かめの分だけになる）。
  await shared.check({ DB: db });
  made.key = await fakeAuthenticator('es256');
});

beforeEach(async () => {
  const now = Date.now();
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-pending', '300000000000000002', ?, NULL), ('acc-admitted', '300000000000000003', ?, ?), ('acc-admin', ?, ?, NULL)`).bind(now, now, now, ADMIN_ID, now).run();
  tokens.pending = await startSession(db, 'acc-pending', EPOCH, now);
  tokens.admitted = await startSession(db, 'acc-admitted', EPOCH, now);
  tokens.login = await startSession(db, 'acc-admin', EPOCH, now);
  tokens.lapsed = await startSession(db, 'acc-admin', EPOCH, now + 1);
  tokens.checked = await startSession(db, 'acc-admin', EPOCH, now + 2);
  tokens.expired = await startSession(db, 'acc-admin', EPOCH, now - SESSION_MS);
  const rows = (await db.prepare(`SELECT token_hash, created_at, account_id FROM sessions`).all<{ token_hash: string; created_at: number; account_id: string }>()).results;
  const hashOf = (account: string, createdAt: number) => rows.find((row) => row.account_id === account && row.created_at === createdAt)?.token_hash ?? '';
  hashes['lapsed'] = hashOf('acc-admin', now + 1);
  hashes['checked'] = hashOf('acc-admin', now + 2);
  hashes['expired'] = hashOf('acc-admin', now - SESSION_MS);
  hashes['admitted'] = hashOf('acc-admitted', now);
  // 管理の確かめの行（表に、直に入れる。確かめの道を通したものは、login/admin.test.ts と api-admin.test.ts）。
  await db
    .prepare(`INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) VALUES (?, NULL, NULL, ?), (?, ?, ?, ?), (?, NULL, NULL, ?), (?, NULL, NULL, ?)`)
    .bind(hashes['lapsed'], now - 1, hashes['checked'], 'c'.repeat(43), now + 60_000, now + ADMIN_CHECK_MS, hashes['expired'], now + ADMIN_CHECK_MS, hashes['admitted'], now + ADMIN_CHECK_MS)
    .run();
});

afterEach(() => {
  vi.restoreAllMocks();
});

const P = 'pass';
const S = 'signed-out';
const A = 'not-admin';
const K = 'passkey-needed';
type Verdict = typeof P | typeof S | typeof A | typeof K;
const STATUS = { [S]: 401, [A]: 403, [K]: 403 } as const;

/** [ログインしていない, 入室の前の人, 入室を許可された人（管理の確かめの行が、あっても）, 管理者（確かめの前）, 管理者（確かめが切れた）, 管理者（確かめが効いている）] の順。 */
const TABLE: Readonly<Record<'admin-login' | 'admin', readonly Verdict[]>> = {
  'admin-login': [S, A, A, P, P, P],
  admin: [S, A, A, K, K, P],
};

describe('管理の道の相手（admin-login・admin）ごとの、入口の答え', () => {
  test('関所の形 × 相手 × 来た人：通せば、道が走り、確かめたアカウントと、管理者の印が渡る。断れば、道は走らず、決めた断り', async () => {
    const visitors = [
      ['nobody', OWN, null],
      ['pending', as(tokens.pending), null],
      ['admitted', as(tokens.admitted), null],
      ['login', as(tokens.login), { id: 'acc-admin', admitted: false, suspended: false, withdrawing: null }],
      ['lapsed', as(tokens.lapsed), { id: 'acc-admin', admitted: false, suspended: false, withdrawing: null }],
      ['checked', as(tokens.checked), { id: 'acc-admin', admitted: false, suspended: false, withdrawing: null }],
    ] as const;
    const seen = new Set<Verdict>();
    for (const mode of ENTRANCE_MODES) {
      const { app, ran } = appFor(entryFor(mode));
      for (const who of ['admin-login', 'admin'] as const) {
        for (const [at, [visitor, headers, account]] of visitors.entries()) {
          const name = `${mode} ${who} ${visitor}`;
          ran.length = 0;
          const { points, env, sent } = watching();
          const res = await app.request(`${HERE}/${who}`, { method: 'POST', headers }, env);
          const verdict = TABLE[who][at] ?? S;
          seen.add(verdict);
          // 共有のデータを読むのは、クッキーのある要求で、1回だけ（ログインと、管理の確かめを、一緒に読む）。書かない。
          expect(sent, name).toHaveLength(visitor === 'nobody' ? 0 : 1);
          expect(sent.join(' '), name).not.toMatch(/INSERT|UPDATE|DELETE/);
          if (verdict === P) {
            expect(res.status, name).toBe(200);
            expect(await res.json(), name).toStrictEqual({ who });
            expect(ran, name).toHaveLength(1);
            expect(ran[0]?.account, name).toEqual(account);
            expect(isVerified(ran[0]?.account), name).toBe(true);
            // 管理者の印：ログインの行の番号・切れていない挑戦の値・設定のパスキー。
            expect(ran[0]?.admin, name).toStrictEqual({ account: 'acc-admin', session: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), challenge: visitor === 'checked' ? 'c'.repeat(43) : null, passkeys: [made.key.passkey] });
            expect(points.map((p) => p.blobs), name).toStrictEqual([['ok', '200']]);
          } else {
            expect(res.status, name).toBe(STATUS[verdict]);
            expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
            expect(await res.text(), name).toBe(`{"error":"${verdict}"}`);
            expect(ran, name).toStrictEqual([]);
            expect(points, name).toStrictEqual([{ indexes: ['admin'], blobs: ['refused', String(STATUS[verdict])], doubles: [0] }]);
          }
        }
      }
    }
    expect([...seen].sort()).toStrictEqual([A, K, P, S].sort());
  });

  test('ログインと認めないもの（切れたログイン・知らない合言葉・代が違う・代が無い）は、管理の確かめの行があっても、signed-out', async () => {
    const { app } = appFor(entryFor('approval'));
    const cases: readonly [string, Record<string, string>, EntryBindings][] = [
      ['切れた', as(tokens.expired), {}],
      ['知らない', as('z'.repeat(43)), {}],
      ['2つ', { ...OWN, cookie: `${SESSION_COOKIE}=${tokens.checked}; ${SESSION_COOKIE}=${tokens.checked}` }, {}],
      ['代が違う', as(tokens.checked), { SESSION_EPOCH: '2026-01-02' }],
      ['代が読めない', as(tokens.checked), { SESSION_EPOCH: 'nope' }],
    ];
    for (const [name, headers, rest] of cases) {
      for (const who of ['admin-login', 'admin'] as const) {
        const res = await app.request(`${HERE}/${who}`, { method: 'POST', headers }, watching(rest).env);
        expect(res.status, `${name} ${who}`).toBe(401);
        expect(await res.json(), `${name} ${who}`).toStrictEqual({ error: 'signed-out' });
      }
    }
    // 確かめの前提：同じクッキーで、代が合えば、通る。
    expect((await app.request(`${HERE}/admin`, { method: 'POST', headers: as(tokens.checked) }, watching().env)).status).toBe(200);
  });

  test('管理者の設定の、どちらかが、無い・読めないときは、だれも、通さない（not-admin。確かめが効いているログインでも）', async () => {
    const { app, ran } = appFor(entryFor('approval'));
    const broken: readonly EntryBindings[] = [
      { ADMIN_DISCORD_ID: 'nope' },
      { ADMIN_PASSKEYS: 'nope' },
      { ADMIN_PASSKEYS: `${made.key.setting} ${made.key.setting}` },
      { ADMIN_DISCORD_ID: '300000000000000009' },
      { ADMIN_DISCORD_ID: `${ADMIN_ID} 300000000000000003` },
    ];
    const lacking = ['ADMIN_DISCORD_ID', 'ADMIN_PASSKEYS'] as const;
    for (const who of ['admin-login', 'admin'] as const) {
      for (const [at, rest] of broken.entries()) {
        const res = await app.request(`${HERE}/${who}`, { method: 'POST', headers: as(tokens.checked) }, watching(rest).env);
        expect(res.status, `${who} ${at}`).toBe(403);
        expect(await res.json(), `${who} ${at}`).toStrictEqual({ error: 'not-admin' });
      }
      for (const name of lacking) {
        const { env } = watching();
        delete env[name];
        const res = await app.request(`${HERE}/${who}`, { method: 'POST', headers: as(tokens.checked) }, env);
        expect(await res.json(), `${who} ${name}`).toStrictEqual({ error: 'not-admin' });
      }
    }
    expect(ran).toStrictEqual([]);
  });

  test('見る順：止める切り替え → 送り元 → ログインと、管理者の確かめ（先に断るときは、共有のデータを、読まない）', async () => {
    const { app } = appFor(entry);
    const halted = watching({ HALT: 'all' });
    const stopped = await app.request(`${HERE}/admin`, { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${tokens.checked}`, origin: 'https://evil.example' } }, halted.env);
    expect(await stopped.json()).toStrictEqual({ error: 'maintenance' });
    expect([...halted.sent, ...halted.stops]).toStrictEqual([]);
    const foreign = watching();
    const crossed = await app.request(`${HERE}/admin`, { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${tokens.checked}`, origin: 'https://evil.example' } }, foreign.env);
    expect(await crossed.json()).toStrictEqual({ error: 'cross-origin' });
    expect([...foreign.sent, ...foreign.stops]).toStrictEqual([]);
    // 送り元を言わない POST も、断る。読むだけの方法は、送り元を言わなくても、通す（ログインのクッキーは、要る）。
    const bare = await app.request(`${HERE}/admin`, { method: 'POST', headers: { cookie: `${SESSION_COOKIE}=${tokens.checked}` } }, watching().env);
    expect(await bare.json()).toStrictEqual({ error: 'cross-origin' });
    expect((await app.request(`${HERE}/admin`, { headers: { cookie: `${SESSION_COOKIE}=${tokens.checked}` } }, watching().env)).status).toBe(200);
  });

  test('どのアカウントのつもりかが書いてあれば、管理の道でも、今のログインと比べる（違えば other-account。道は、走らない）。立場の断りが、先', async () => {
    const { app, ran } = appFor(entry);
    const ask = async (who: string, token: string, meant: string) => {
      const { env, points } = watching();
      const res = await app.request(`${HERE}/${who}`, { method: 'POST', headers: { ...as(token), [ACCOUNT_HEADER]: meant } }, env);
      return [res.status, await res.json(), points.map((p) => p.blobs)];
    };
    for (const who of ['admin-login', 'admin']) {
      expect(await ask(who, tokens.checked, 'acc-admitted'), who).toStrictEqual([403, { error: 'other-account' }, [['refused', '403']]]);
      expect(ran, who).toStrictEqual([]);
      expect(await ask(who, tokens.checked, 'acc-admin'), who).toStrictEqual([200, { who }, [['ok', '200']]]);
      expect(ran.splice(0), who).toHaveLength(1);
    }
    expect(await ask('admin', tokens.login, 'acc-admitted')).toStrictEqual([403, { error: 'passkey-needed' }, [['refused', '403']]]);
    expect(await ask('admin', tokens.admitted, 'acc-admin')).toStrictEqual([403, { error: 'not-admin' }, [['refused', '403']]]);
  });

  test('共有のデータが読めないときは、落ちたときの断り（通さない。not-admin とも、signed-out とも、答えない）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { app, ran } = appFor(entryFor('approval'));
    const broken: SharedDb = {
      prepare: () => {
        throw new Error('D1 is down');
      },
      batch: () => Promise.reject(new Error('D1 is down')),
    };
    for (const who of ['admin-login', 'admin'] as const) {
      const { points, env } = watching({ DB: broken });
      const res = await app.request(`${HERE}/${who}`, { method: 'POST', headers: as(tokens.checked) }, env);
      expect(res.status, who).toBe(500);
      expect(await res.json(), who).toStrictEqual({ error: 'failed' });
      expect(points.map((p) => p.blobs), who).toStrictEqual([['failed', '500']]);
    }
    expect(ran).toStrictEqual([]);
  });
});

describe('道に渡る型', () => {
  test('admin の道には、アカウントと、確かめが効いている管理者の印。admin-login の道の印は、その型でない。アカウントは、関所の中に入った型でない', () => {
    new Hono<{ Bindings: EntryBindings }>()
      .post('/a', entry({ feature: 'admin', who: 'admin' }), (c) => {
        expectTypeOf(c.var.account).toEqualTypeOf<Account>();
        expectTypeOf(c.var.admin).toEqualTypeOf<Admin>();
        expectTypeOf(c.var.account).not.toExtend<Insider>();
        return c.json({});
      })
      .post('/b', entry({ feature: 'admin', who: 'admin-login' }), (c) => {
        expectTypeOf(c.var.account).toEqualTypeOf<Account>();
        expectTypeOf(c.var.admin).toEqualTypeOf<AdminLogin>();
        expectTypeOf(c.var.admin).not.toExtend<Admin>();
        return c.json({});
      })
      .get('/c', entry({ feature: 'admin', who: 'member' }), (c) => {
        // @ts-expect-error 管理の道でない道には、管理者の印が渡らない。
        const admin: unknown = c.var.admin;
        return c.json({ admin: admin === undefined });
      })
      .get('/d', entry({ feature: 'admin', who: 'signed-in' }), (c) => {
        // @ts-expect-error 管理の道でない道には、管理者の印が渡らない。
        const admin: unknown = c.var.admin;
        return c.json({ admin: admin === undefined });
      });
  });

  test('管理の道は、ほかのサイトから移ってくる道（from）を、名乗れない', () => {
    // @ts-expect-error `from` を名乗れるのは、だれでも通す道だけ。
    entry({ feature: 'admin', who: 'admin', from: 'navigation' });
    // @ts-expect-error `from` を名乗れるのは、だれでも通す道だけ。
    entry({ feature: 'admin', who: 'admin-login', from: 'navigation' });
  });
});
