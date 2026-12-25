import { ACCOUNT_HEADER, ENTRANCE, ENTRANCE_MODES, type EntranceMode } from '@eliterundb/api-contract';
import { env as workerEnv } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { entry, type EntryBindings, entryFor, entryOf } from './entry.ts';
import { type Insider, WHO, type Who } from './login/admit.ts';
import { type Account, isVerified, SESSION_COOKIE, SESSION_MS, startSession } from './login/session.ts';
import { failure, refusal, reportFailure } from './refuse.ts';
import { shared, type SharedDb } from './shared/db.ts';

// 道の入口の、ログインと入室の確かめ（DK-0069・DK-0070）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 管理の道の相手（`admin-login`・`admin`。DK-0072）は、entry-admin.test.ts。

/** 管理の道のほかの、通す相手。 */
const PLAIN = ['anyone', 'signed-in', 'reader', 'member'] as const satisfies readonly Who[];
type Plain = (typeof PLAIN)[number];

const HERE = 'https://app.example';
const EPOCH = '2026-01-01';
const db: SharedDb = workerEnv.DB;

type Point = { indexes: string[]; blobs: string[]; doubles: number[] };

/** ボタンで止めている物を読む文（DK-0159）。 */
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
  const env: EntryBindings = { DB, SESSION_EPOCH: EPOCH, USAGE: { writeDataPoint: (point) => void points.push(structuredClone(point)) }, ...rest };
  return { sent, stops, points, env };
}

/** 4つの相手の道を持つ、試しの振り分け。道の中身は、渡されたアカウントを、書き留めて、返す。 */
function appFor(gate: ReturnType<typeof entryFor>) {
  const ran: (readonly [Who, unknown])[] = [];
  const app = new Hono<{ Bindings: EntryBindings }>()
    .get('/anyone', gate({ feature: 'health', who: 'anyone' }), (c) => {
      ran.push(['anyone', undefined]);
      return c.json({ who: 'anyone' });
    })
    .get('/signed-in', gate({ feature: 'health', who: 'signed-in' }), (c) => {
      ran.push(['signed-in', c.var.account]);
      return c.json({ who: 'signed-in', account: c.var.account });
    })
    .get('/reader', gate({ feature: 'health', who: 'reader' }), (c) => {
      ran.push(['reader', c.var.account]);
      return c.json({ who: 'reader', account: c.var.account });
    })
    .get('/member', gate({ feature: 'health', who: 'member' }), (c) => {
      ran.push(['member', c.var.account]);
      return c.json({ who: 'member', account: c.var.account });
    })
    .post('/member', gate({ feature: 'health', who: 'member' }), (c) => {
      ran.push(['member', c.var.account]);
      return c.json({ who: 'member', account: c.var.account });
    })
    .notFound(() => refusal('not-found'))
    .onError((error) => {
      reportFailure(error);
      return failure(error);
    });
  return { app, ran };
}

const cookieOf = (token: string) => ({ cookie: `${SESSION_COOKIE}=${token}` });

/** 来る人。ログインしていない・ログインしたが、入室を許可されていない・入室を許可された。 */
const tokens = { pending: '', admitted: '', expired: '' };
const PENDING = { id: 'acc-pending', admitted: false, suspended: false, withdrawing: null };
const ADMITTED = { id: 'acc-admitted', admitted: true, suspended: false, withdrawing: null };

beforeAll(async () => {
  // 表を作り、「済んだ」の印を立てておく（あとの試験で、共有のデータに送る文が、ログインの確かめの分だけになる）。
  await shared.check({ DB: db });
});

beforeEach(async () => {
  const now = Date.now();
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  for (const [id, admittedAt] of [
    ['acc-pending', null],
    ['acc-admitted', now],
  ] as const) {
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, `d-${id}`, now, admittedAt).run();
  }
  tokens.pending = await startSession(db, 'acc-pending', EPOCH, now);
  tokens.admitted = await startSession(db, 'acc-admitted', EPOCH, now);
  // 切れたログイン（入室を許可された人の）。
  tokens.expired = await startSession(db, 'acc-admitted', EPOCH, now - SESSION_MS);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const P = 'pass';
const S = 'signed-out';
const N = 'not-admitted';
type Verdict = typeof P | typeof S | typeof N;
const STATUS = { [S]: 401, [N]: 403 } as const;

/** [ログインしていない, 入室を許可されていない, 入室を許可された] の順。決めたことから、ここで書き起こす。 */
const GATED: Readonly<Record<Plain, readonly [Verdict, Verdict, Verdict]>> = { anyone: [P, P, P], 'signed-in': [S, P, P], reader: [S, N, P], member: [S, N, P] };
const TABLE: Readonly<Record<EntranceMode, typeof GATED>> = {
  approval: GATED,
  token: GATED,
  open: { anyone: [P, P, P], 'signed-in': [S, P, P], reader: [P, P, P], member: [S, P, P] },
};

describe('通す相手（who）ごとの、入口の答え', () => {
  test('関所の形 × 通す相手 × 来た人：通せば、道が走り、確かめたアカウントが渡る。断れば、道は走らず、signed-out（401）か not-admitted（403）', async () => {
    const visitors = [
      ['nobody', {}, null],
      ['pending', cookieOf(tokens.pending), PENDING],
      ['admitted', cookieOf(tokens.admitted), ADMITTED],
    ] as const;
    const seen = new Set<Verdict>();
    for (const mode of ENTRANCE_MODES) {
      const { app, ran } = appFor(entryFor(mode));
      for (const who of PLAIN) {
        for (const [at, [visitor, headers, account]] of visitors.entries()) {
          const name = `${mode} ${who} ${visitor}`;
          ran.length = 0;
          const { points, env } = watching();
          const res = await app.request(`${HERE}/${who}`, { headers }, env);
          const verdict = TABLE[mode][who][at] ?? P;
          seen.add(verdict);
          if (verdict === P) {
            expect(res.status, name).toBe(200);
            expect(await res.json(), name).toStrictEqual(who === 'anyone' ? { who } : { who, account });
            expect(ran, name).toEqual([[who, who === 'anyone' ? undefined : account]]);
            // 道に渡るのは、ログインの確かめが作った値、そのもの（写しでない）。
            expect(isVerified(ran[0]?.[1]), name).toBe(who !== 'anyone' && account !== null);
            expect(points.map((p) => p.blobs), name).toStrictEqual([['ok', '200']]);
          } else {
            expect(res.status, name).toBe(STATUS[verdict]);
            expect(res.headers.get('content-type'), name).toMatch(/^application\/json/);
            expect(await res.text(), name).toBe(`{"error":"${verdict}"}`);
            expect(ran, name).toStrictEqual([]);
            // 断ったときは、refused で、待った時間は 0。
            expect(points, name).toStrictEqual([{ indexes: ['health'], blobs: ['refused', String(STATUS[verdict])], doubles: [0] }]);
          }
        }
      }
    }
    expect([...seen].sort()).toStrictEqual([N, P, S].sort());
  });

  test('利用を止められている人（DK-0074）：関所の形によらず、中を読む道・その人として動く道は、suspended（403）。ログインだけを見る道は、通って、止めの欄が、渡る。読みは、1回のまま', async () => {
    const now = Date.now();
    // 期限の無い止め（入室の前の人）と、期限が先の止め（入室を許可された人）。
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('d-acc-pending', ?, NULL), ('d-acc-admitted', ?, ?)`).bind(now, now, now + 60_000).run();
    const visitors = [
      ['pending', cookieOf(tokens.pending), { ...PENDING, suspended: true }],
      ['admitted', cookieOf(tokens.admitted), { ...ADMITTED, suspended: true }],
    ] as const;
    for (const mode of ENTRANCE_MODES) {
      const { app, ran } = appFor(entryFor(mode));
      for (const [visitor, headers, account] of visitors) {
        for (const who of ['reader', 'member'] as const) {
          const name = `${mode} ${who} ${visitor}`;
          ran.length = 0;
          const { points, sent, env } = watching();
          const res = await app.request(`${HERE}/${who}`, { headers }, env);
          expect(res.status, name).toBe(403);
          expect(await res.text(), name).toBe('{"error":"suspended"}');
          expect(ran, name).toStrictEqual([]);
          expect(sent, name).toHaveLength(1);
          expect(points, name).toStrictEqual([{ indexes: ['health'], blobs: ['refused', '403'], doubles: [0] }]);
        }
        // その人として動く道の、POST も。
        expect(await (await app.request(`${HERE}/member`, { method: 'POST', headers: { ...headers, origin: HERE } }, watching().env)).json(), `${mode} ${visitor}`).toStrictEqual({ error: 'suspended' });
        for (const who of ['anyone', 'signed-in'] as const) {
          const name = `${mode} ${who} ${visitor}`;
          const res = await app.request(`${HERE}/${who}`, { headers }, watching().env);
          expect(res.status, name).toBe(200);
          expect(await res.json(), name).toStrictEqual(who === 'anyone' ? { who } : { who, account });
        }
      }
      // ログインしていない人は、前と同じ（関所が無ければ、中を読む道は、通る）。
      expect((await app.request(`${HERE}/reader`, {}, watching().env)).status, mode).toBe(mode === 'open' ? 200 : 401);
    }
  });

  test('止めの期限が過ぎた人・ほかの人の番号の止めは、効かない（前の表のとおりに、通る・断る）', async () => {
    const now = Date.now();
    // 過ぎた期限（ちょうど今までの止めも、過ぎている）と、だれのアカウントでもない番号の止め。
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('d-acc-admitted', ?, ?), ('d-acc-nobody', ?, NULL)`).bind(now - 10, now - 1, now).run();
    const { app } = appFor(entryFor('approval'));
    for (const who of ['reader', 'member', 'signed-in'] as const) {
      const res = await app.request(`${HERE}/${who}`, { headers: cookieOf(tokens.admitted) }, watching().env);
      expect(res.status, who).toBe(200);
      expect(await res.json(), who).toStrictEqual({ who, account: ADMITTED });
    }
    expect(await (await app.request(`${HERE}/reader`, { headers: cookieOf(tokens.pending) }, watching().env)).json()).toStrictEqual({ error: 'not-admitted' });
  });

  test('ログインと認めないもの：切れたログイン・知らない合言葉・形の違うクッキー・2つのクッキー・代が違う・代が無い・代が読めない', async () => {
    const { app, ran } = appFor(entryFor('approval'));
    const good = cookieOf(tokens.admitted);
    const cases: readonly [string, Record<string, string>, EntryBindings][] = [
      ['切れた', cookieOf(tokens.expired), {}],
      ['知らない', cookieOf('z'.repeat(43)), {}],
      ['形が違う', cookieOf('short'), {}],
      ['2つ', { cookie: `${good.cookie}; ${good.cookie}` }, {}],
      ['ほかの名前', { cookie: `session=${tokens.admitted}` }, {}],
      ['代が違う', good, { SESSION_EPOCH: '2026-01-02' }],
      ['代が読めない', good, { SESSION_EPOCH: 'nope' }],
    ];
    for (const [name, headers, rest] of cases) {
      for (const who of ['signed-in', 'reader', 'member'] as const) {
        const { points, env } = watching(rest);
        const res = await app.request(`${HERE}/${who}`, { headers }, env);
        expect(res.status, `${name} ${who}`).toBe(401);
        expect(await res.json(), `${name} ${who}`).toStrictEqual({ error: 'signed-out' });
        expect(points.map((p) => p.blobs), `${name} ${who}`).toStrictEqual([['refused', '401']]);
      }
    }
    // 代が無い（縛りごと、無い）。
    const { env } = watching();
    delete env.SESSION_EPOCH;
    expect((await app.request(`${HERE}/member`, { headers: good }, env)).status).toBe(401);
    // 確かめの前提：同じクッキーで、代が合えば、通る。
    expect((await app.request(`${HERE}/member`, { headers: good }, watching().env)).status).toBe(200);
    expect(ran).toEqual([['member', ADMITTED]]);
  });

  test('今の入口（entry）は、今の関所の形（ENTRANCE）で確かめる', async () => {
    expect(ENTRANCE).toBe('approval');
    const { app } = appFor(entry);
    const ask = async (path: string, headers: Record<string, string>) => (await app.request(`${HERE}${path}`, { headers }, watching().env)).status;
    // 関所が無い形なら、通る2つ（中を読む道に、ログインしていない人・その人として動く道に、入室を許可されていない人）を、断る。
    expect(await ask('/reader', {})).toBe(401);
    expect(await ask('/member', cookieOf(tokens.pending))).toBe(403);
    expect(await ask('/reader', cookieOf(tokens.admitted))).toBe(200);
  });
});

describe('共有のデータを読むのは、要るときだけ', () => {
  const READ = /^SELECT .* FROM sessions /;

  test('だれでも通す道（anyone）は、ログインのクッキーがあっても、ログインを読まない（読むのは、ボタンで止めている物だけ）', async () => {
    for (const mode of ENTRANCE_MODES) {
      const { app } = appFor(entryFor(mode));
      const { sent, stops, env } = watching();
      expect((await app.request(`${HERE}/anyone`, { headers: cookieOf(tokens.admitted) }, env)).status, mode).toBe(200);
      expect(sent, mode).toStrictEqual([]);
      expect(stops, mode).toHaveLength(1);
    }
  });

  test('クッキーが無い・形が違う・代が読めない要求では、ログインを読まずに、signed-out', async () => {
    const { app } = appFor(entryFor('approval'));
    const cases: readonly [Record<string, string>, EntryBindings][] = [
      [{}, {}],
      [{ cookie: 'other=1' }, {}],
      [cookieOf('short'), {}],
      [cookieOf(tokens.admitted), { SESSION_EPOCH: 'nope' }],
    ];
    for (const [headers, rest] of cases) {
      const { sent, stops, env } = watching(rest);
      const res = await app.request(`${HERE}/member`, { headers }, env);
      expect(res.status, JSON.stringify(headers)).toBe(401);
      expect(sent, JSON.stringify(headers)).toStrictEqual([]);
      expect(stops, JSON.stringify(headers)).toHaveLength(1);
    }
  });

  test('形の合ったクッキーがあれば、ログインを1回だけ読む（通すときも、断るときも）。ボタンで止めている物も、1回だけ。書かない', async () => {
    const { app } = appFor(entryFor('approval'));
    for (const [headers, status] of [
      [cookieOf(tokens.admitted), 200],
      [cookieOf(tokens.pending), 403],
      [cookieOf('z'.repeat(43)), 401],
    ] as const) {
      const { sent, stops, env } = watching();
      expect((await app.request(`${HERE}/member`, { headers }, env)).status).toBe(status);
      expect([sent.length, stops.length]).toStrictEqual([1, 1]);
      expect(sent[0]).toMatch(READ);
    }
  });

  test('関所が無い形の、中を読む道（reader）は、ログインしていれば、だれかを渡す（していなければ、null）', async () => {
    const { app, ran } = appFor(entryFor('open'));
    expect(await (await app.request(`${HERE}/reader`, {}, watching().env)).json()).toStrictEqual({ who: 'reader', account: null });
    expect(await (await app.request(`${HERE}/reader`, { headers: cookieOf(tokens.pending) }, watching().env)).json()).toStrictEqual({ who: 'reader', account: PENDING });
    expect(ran).toEqual([
      ['reader', null],
      ['reader', PENDING],
    ]);
  });
});

describe('見る順：止める切り替え → 送り元 → ログインと入室', () => {
  test('止めているときは、ログインしていなくても・していても、止めた断り（共有のデータを、読まない）', async () => {
    const { app, ran } = appFor(entryFor('approval'));
    for (const headers of [{}, cookieOf(tokens.admitted), cookieOf(tokens.pending)]) {
      for (const [halt, code] of [
        ['all', 'maintenance'],
        ['site', 'maintenance'],
        ['health', 'feature-stopped'],
        ['nope', 'maintenance'],
      ] as const) {
        const { sent, stops, points, env } = watching({ HALT: halt });
        const res = await app.request(`${HERE}/member`, { headers }, env);
        expect(res.status, halt).toBe(503);
        expect(await res.json(), halt).toStrictEqual({ error: code });
        expect([...sent, ...stops], halt).toStrictEqual([]);
        expect(points.map((p) => p.blobs), halt).toStrictEqual([['halted', '503']]);
      }
    }
    expect(ran).toStrictEqual([]);
  });

  test('ほかの出どころからの要求は、ログインしていなくても・していても、cross-origin（共有のデータを、読まない）', async () => {
    const { app, ran } = appFor(entryFor('approval'));
    const foreign: readonly [string, Record<string, string>][] = [
      ['GET', { 'sec-fetch-site': 'cross-site' }],
      ['GET', { 'sec-fetch-site': 'same-site' }],
      ['GET', { origin: 'https://evil.example' }],
      ['POST', {}],
      ['POST', { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' }],
    ];
    for (const [method, headers] of foreign) {
      for (const cookie of [{}, cookieOf(tokens.admitted)]) {
        const { sent, stops, points, env } = watching();
        const res = await app.request(`${HERE}/member`, { method, headers: { ...headers, ...cookie } }, env);
        const name = `${method} ${JSON.stringify(headers)}`;
        expect(res.status, name).toBe(403);
        expect(await res.json(), name).toStrictEqual({ error: 'cross-origin' });
        expect([...sent, ...stops], name).toStrictEqual([]);
        expect(points.map((p) => p.blobs), name).toStrictEqual([['refused', '403']]);
      }
    }
    expect(ran).toStrictEqual([]);
    // 自分の画面からの POST は、ログインを確かめて、通す。
    const own = { origin: HERE, 'sec-fetch-site': 'same-origin', ...cookieOf(tokens.admitted) };
    expect((await app.request(`${HERE}/member`, { method: 'POST', headers: own }, watching().env)).status).toBe(200);
    expect((await app.request(`${HERE}/member`, { method: 'POST', headers: { origin: HERE } }, watching().env)).status).toBe(401);
  });
});

describe('どのアカウントのつもりで送ったか（x-account）', () => {
  test('書いてあれば、今のログインと比べ、違えば other-account（403。道は、走らない）。同じ・書いてなければ、通る。先の断り（signed-out・not-admitted）は、変わらない。ログインを読まない道では、見ない', async () => {
    const visitors = [
      ['nobody', {}, null],
      ['pending', cookieOf(tokens.pending), 'acc-pending'],
      ['admitted', cookieOf(tokens.admitted), 'acc-admitted'],
    ] as const;
    const seen = { pass: 0, other: 0, before: 0 };
    for (const mode of ENTRANCE_MODES) {
      const { app, ran } = appFor(entryFor(mode));
      for (const who of PLAIN) {
        for (const [at, [visitor, cookie, id]] of visitors.entries()) {
          for (const meant of [undefined, 'acc-admitted', 'acc-pending', 'acc-Admitted', 'acc-admitted, acc-admitted', 'null', '']) {
            const name = `${mode} ${who} ${visitor} ${meant}`;
            ran.length = 0;
            const { sent, points, env } = watching();
            const res = await app.request(`${HERE}/${who}`, { headers: { ...cookie, ...(meant === undefined ? {} : { [ACCOUNT_HEADER]: meant }) } }, env);
            const verdict = TABLE[mode][who][at] ?? P;
            const other = who !== 'anyone' && verdict === P && meant !== undefined && meant !== id;
            if (verdict !== P) seen.before += 1;
            else if (other) seen.other += 1;
            else seen.pass += 1;
            const code = verdict !== P ? verdict : 'other-account';
            if (verdict === P && !other) {
              expect(res.status, name).toBe(200);
              expect(ran, name).toHaveLength(1);
              continue;
            }
            expect(await res.json(), name).toStrictEqual({ error: code });
            expect(res.status, name).toBe(verdict === P ? 403 : STATUS[verdict]);
            expect(ran, name).toStrictEqual([]);
            expect(points.map((p) => [...p.blobs, ...p.doubles]), name).toStrictEqual([['refused', String(res.status), 0]]);
            // 比べるために、共有のデータを、読み足さない（ログインの確かめの、1回だけ）。
            expect(sent.length, name).toBe(id === null ? 0 : 1);
          }
        }
      }
    }
    expect([seen.pass > 0, seen.other > 0, seen.before > 0]).toStrictEqual([true, true, true]);
  });

  test('見る順：止める切り替え・送り元・利用の停止のあと。続けて送られる要求の上限の、前（数えない）', async () => {
    const { app, ran } = appFor(entryFor('approval'));
    const meant = { ...cookieOf(tokens.admitted), [ACCOUNT_HEADER]: 'acc-pending' };
    const answer = async (rest: EntryBindings, headers: Record<string, string>) => {
      const res = await app.request(`${HERE}/member`, { headers }, watching(rest).env);
      return [res.status, await res.json()];
    };
    const asked: unknown[] = [];
    const LIMIT = { limit: (options: { readonly key: string }) => (asked.push(options.key), Promise.resolve({ success: false })) };
    expect(await answer({ HALT: 'site' }, meant)).toStrictEqual([503, { error: 'maintenance' }]);
    expect(await answer({}, { ...meant, 'sec-fetch-site': 'cross-site' })).toStrictEqual([403, { error: 'cross-origin' }]);
    expect(await answer({ LIMIT }, meant)).toStrictEqual([403, { error: 'other-account' }]);
    expect(asked).toStrictEqual([]);
    expect(await answer({ LIMIT }, { ...meant, [ACCOUNT_HEADER]: 'acc-admitted' })).toStrictEqual([429, { error: 'busy' }]);
    expect(asked).toHaveLength(1);
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES ('d-acc-admitted', ?, NULL)`).bind(Date.now()).run();
    expect(await answer({}, meant)).toStrictEqual([403, { error: 'suspended' }]);
    expect(ran).toStrictEqual([]);
  });
});

describe('確かめられないときは、通さない', () => {
  const LIMIT = "D1_ERROR: Your account has exceeded D1's free tier daily row read limit.";
  const broken = (message: string): SharedDb => ({
    prepare: () => {
      throw new Error(message);
    },
    batch: async () => [],
  });

  test('共有のデータが読めなければ、failed（500）。signed-out とは、答えない。道は、走らない。数えるのは、failed・500・待った時間 0', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { app, ran } = appFor(entryFor('approval'));
    for (const who of ['signed-in', 'reader', 'member'] as const) {
      for (const DB of [broken('secret detail 9f3c'), undefined]) {
        error.mockClear();
        const { points, env } = watching();
        if (DB === undefined) delete env.DB;
        else env.DB = DB;
        const res = await app.request(`${HERE}/${who}`, { headers: cookieOf(tokens.admitted) }, env);
        expect(res.status, who).toBe(500);
        expect(res.headers.get('retry-after'), who).toBeNull();
        expect(await res.text(), who).toBe('{"error":"failed"}');
        expect(points, who).toStrictEqual([{ indexes: ['health'], blobs: ['failed', '500'], doubles: [0] }]);
        // 記録には、種類の名前と位置だけ（メッセージは、出さない）。
        expect(error, who).toHaveBeenCalledTimes(1);
        expect(error.mock.calls[0]?.slice(0, 2), who).toStrictEqual(['api failed', 'Error']);
        expect(JSON.stringify(error.mock.calls), who).not.toMatch(/secret|9f3c|bound/);
      }
    }
    expect(ran).toStrictEqual([]);
  });

  test('その日の枠が尽きていれば、busy（429）と、待ち時間。数えるのは、failed・429', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2026, 11, 19, 12));
    const { app, ran } = appFor(entryFor('approval'));
    const { points, env } = watching({ DB: broken(LIMIT) });
    const res = await app.request(`${HERE}/member`, { headers: cookieOf(tokens.admitted) }, env);
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBe(String(12 * 3600 + 60));
    expect(await res.text()).toBe('{"error":"busy"}');
    expect(points).toStrictEqual([{ indexes: ['health'], blobs: ['failed', '429'], doubles: [0] }]);
    expect(error.mock.calls[0]?.slice(0, 3)).toStrictEqual(['api failed', 'Error', 'daily-limit']);
    expect(ran).toStrictEqual([]);
  });

  test('共有のデータが読めなければ、だれでも通す道と、クッキーの無い要求も、failed（止まっているかが、分からない）。止めても答える道（open）の、クッキーの無い要求は、いつもどおり', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = appFor(entryFor('approval'))
      .app.get('/open', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), (c) => c.json({ who: 'open' }))
      .get('/open/signed-in', entry({ feature: 'health', who: 'signed-in', open: 'maintenance' }), (c) => c.json({ who: 'open' }));
    const ask = async (path: string, headers: Record<string, string> = {}) => (await app.request(`${HERE}${path}`, { headers }, watching({ DB: broken('down') }).env)).status;
    expect([await ask('/anyone'), await ask('/anyone', cookieOf(tokens.admitted)), await ask('/member')]).toStrictEqual([500, 500, 500]);
    expect([await ask('/open'), await ask('/open/signed-in'), await ask('/open/signed-in', cookieOf(tokens.admitted))]).toStrictEqual([200, 401, 500]);
  });

  test('道の中で、その日の枠が尽きた誤りが投げられたら、落ちたときの受け止めの busy。数えるのは、failed・429', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const app = new Hono<{ Bindings: EntryBindings }>()
      .get('/throws', entry({ feature: 'health', who: 'anyone' }), () => {
        throw new Error(LIMIT);
      })
      .onError((error) => {
        reportFailure(error);
        return failure(error);
      });
    const { points, env } = watching();
    const res = await app.request(`${HERE}/throws`, {}, env);
    expect(res.status).toBe(429);
    expect(await res.json()).toStrictEqual({ error: 'busy' });
    expect(points.map((p) => p.blobs)).toStrictEqual([['failed', '429']]);
  });
});

describe('名乗りと、道に渡る型', () => {
  test('通す相手は、名乗らないと、型の確かめで止まる。決めた6つのほかは、名乗れない', () => {
    // @ts-expect-error who を、書いていない。
    entry({ feature: 'health' });
    // @ts-expect-error who を、書いていない（open だけ）。
    entry({ feature: 'health', open: 'maintenance' });
    // @ts-expect-error 決めた相手でない。
    entry({ feature: 'health', who: 'owner' });
    // @ts-expect-error 決めた相手でない。
    entry({ feature: 'health', who: true });
    for (const who of WHO) expect(entryOf(entry({ feature: 'session', who }))).toStrictEqual({ feature: 'session', who });
    expect(entryOf(entryFor('open')({ feature: 'health', who: 'member', open: 'maintenance' }))).toStrictEqual({ feature: 'health', who: 'member', open: 'maintenance' });
  });

  test('道の中の型：signed-in は、アカウント。member は、関所の中に入ったアカウント。reader は、それか null。anyone には、渡らない', () => {
    new Hono<{ Bindings: EntryBindings }>()
      .get('/a', entry({ feature: 'health', who: 'signed-in' }), (c) => {
        expectTypeOf(c.var.account).toEqualTypeOf<Account>();
        expectTypeOf(c.get('account')).toEqualTypeOf<Account>();
        // 入室の前の人も来る道のアカウントは、関所の中に入った型では、ない。
        expectTypeOf(c.var.account).not.toExtend<Insider>();
        return c.json({});
      })
      .get('/b', entry({ feature: 'health', who: 'member' }), (c) => {
        expectTypeOf(c.var.account).toEqualTypeOf<Insider>();
        expectTypeOf(c.get('account')).toEqualTypeOf<Insider>();
        return c.json({});
      })
      .get('/c', entry({ feature: 'health', who: 'reader' }), (c) => {
        expectTypeOf(c.var.account).toEqualTypeOf<Insider | null>();
        return c.json({});
      })
      .get('/d', entry({ feature: 'health', who: 'anyone' }), (c) => {
        // @ts-expect-error だれでも通す道には、アカウントが渡らない。
        const account: unknown = c.var.account;
        return c.json({ account: account === undefined });
      });
  });

  test('型：番号と、入室の欄だけの値は、アカウントとして、渡せない', () => {
    const take = (account: Account) => account.id;
    // @ts-expect-error 確かめた印が無い。
    take({ id: 'acc-x', admitted: true, suspended: false, withdrawing: null });
    expectTypeOf<Account['id']>().toEqualTypeOf<string>();
    expectTypeOf<Account['admitted']>().toEqualTypeOf<boolean>();
  });

  test('関所の中に入った型は、アカウントでもある。確かめたアカウントを、そのまま、関所の中に入った型としては、渡せない', () => {
    expectTypeOf<Insider>().toExtend<Account>();
    expectTypeOf<Account>().not.toExtend<Insider>();
    const take = (account: Insider) => account.id;
    const verified = { id: 'acc-x', admitted: true, suspended: false, withdrawing: null } as Account;
    // @ts-expect-error 入口が、中に通した印が無い（入室を許可されていても）。
    expect(take(verified)).toBe('acc-x');
    // 通す相手を、型で決めずに名乗った道（6つのどれか、のまま）には、関所の中に入った型では、渡らない。
    const who = 'member' as Who;
    new Hono<{ Bindings: EntryBindings }>().get('/e', entry({ feature: 'health', who }), (c) => {
      // @ts-expect-error どの相手か、型で分からない道では、アカウントを、読めない。
      const account: unknown = c.var.account;
      return c.json({ account: account === undefined });
    });
  });
});
