import { API_FEATURES, STOP_NAMES } from '@eliterundb/api-contract';
import { env as workerEnv } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { api } from './api.ts';
import { entry, type EntryBindings, entryOf } from './entry.ts';
import { type FakeStops, stoppedDb } from './fake-stops.ts';
import { haltedAs, haltedBySecret, type Stops } from './halt.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { failure, reportFailure } from './refuse.ts';
import { shared, type SharedDb } from './shared/db.ts';
import { readStops, STOPS_WAIT_MS, stopsOf } from './stops.ts';

// 止める物を読む所（DK-0159）と、入口が、それで断る順。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 期待は、決めたことから、ここで書き起こす（本体の式を写さない）。

const db: SharedDb = workerEnv.DB;
const HERE = 'https://app.example';
const EPOCH = '2026-01-01';

const stopRow = (name: string, at = 1) => db.prepare(`INSERT INTO site_stops (name, stopped_at) VALUES (?, ?)`).bind(name, at).run();

beforeAll(async () => {
  await shared.check({ DB: db });
});
beforeEach(async () => {
  await db.prepare(`DELETE FROM site_stops`).run();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe('止める物を読む（readStops・stopsOf）', () => {
  test('HALT の分と、表の分を、合わせる。覚えない：書いたあとに始めた読みは、いつも、書いたとおり', async () => {
    const env = { DB: db, HALT: 'later' };
    expect(await readStops(env)).toStrictEqual({ all: false, site: false, later: true, features: [], readable: true });
    await stopRow('records');
    expect(await stopsOf(env)).toStrictEqual({ all: false, site: false, later: true, features: ['records'], readable: true });
    await stopRow('site');
    expect(await stopsOf(env)).toMatchObject({ site: true, features: ['records'] });
    await db.prepare(`DELETE FROM site_stops WHERE name = 'site'`).run();
    expect(await stopsOf(env)).toMatchObject({ site: false, features: ['records'] });
  });

  test('HALT が全部を止めていれば（読めない値でも）、表を読まない。ほかの値では、1回だけ読む', async () => {
    for (const [HALT, reads] of [['all', 0], ['all site', 0], ['nope', 0], ['site', 1], ['records', 1], ['later', 1], ['off', 1], ['', 1]] as const) {
      const fake = stoppedDb(db, { answer: [] });
      await stopsOf({ HALT, DB: fake.DB });
      expect(fake.reads(), HALT).toBe(reads);
    }
    // 縛りが無くても・落ちても、`all` は、分かる。
    expect(await stopsOf({ HALT: 'all' })).toMatchObject({ all: true });
  });

  test('読めない・縛りが無いときは、stopsOf は「分からない」（HALT の分と、訳）。記録に1行。readStops は、投げる', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fake = stoppedDb(db, { answer: 'fails' });
    for (const env of [{ HALT: 'site', DB: fake.DB }, { HALT: 'site' }, { HALT: 'site', DB: { prepare: () => { throw new Error('down'); }, batch: () => Promise.reject(new Error('down')) } as SharedDb }]) {
      error.mockClear();
      expect(await stopsOf(env)).toStrictEqual({ secret: { all: false, site: true, later: false, features: [], readable: true }, error: expect.any(Error) });
      expect(error.mock.calls.map((line) => line.slice(0, 2))).toStrictEqual([['stops failed', 'Error']]);
      await expect(readStops(env)).rejects.toThrow();
    }
    expect(await stopsOf(undefined)).toHaveProperty('error');
  });

  test('返らなければ、2秒で「分からない」。あとから返っても・落ちても、変わらない（宙に残らない）', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(STOPS_WAIT_MS).toBe(2_000);
    for (const end of ['never', 'answers', 'fails'] as const) {
      vi.useFakeTimers();
      let answer: (names: readonly string[]) => void = () => undefined;
      let fail: (error: unknown) => void = () => undefined;
      const late = new Promise<readonly string[]>((resolve, reject) => ([answer, fail] = [resolve, reject]));
      const read = stopsOf({ DB: stoppedDb(db, { answer: end === 'never' ? 'hangs' : late }).DB });
      let settled = false;
      void read.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(STOPS_WAIT_MS - 1);
      expect(settled, end).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      const reading = await read;
      expect('secret' in reading, end).toBe(true);
      if (end === 'answers') answer([]);
      if (end === 'fails') fail(new Error('late'));
      vi.useRealTimers();
      await scheduler.wait(5);
      expect('secret' in reading, end).toBe(true);
    }
    // 間に合えば、その値。
    expect(await stopsOf({ DB: stoppedDb(db, { answer: scheduler.wait(20).then(() => ['map']) }).DB })).toMatchObject({ features: ['map'] });
  });

  test('表が、まだ無い（載せた直後）でも、作ってから読む', async () => {
    const { sharedData } = await import('./shared/db.ts');
    // この実行環境の入口（`shared`）は、もう作り終えている。はじめての入口を、作り直して、同じ道筋（open → 読む文）で見る。
    await db.batch([db.prepare(`DROP TABLE site_stops`), db.prepare(`DROP TABLE site_notices`), db.prepare(`DROP TABLE src_state`), db.prepare(`ALTER TABLE records DROP COLUMN source`), db.prepare(`DELETE FROM schema_versions WHERE version >= 16`)]);
    const { results } = await (await sharedData().open({ DB: db })).prepare(`SELECT name FROM site_stops`).all();
    expect(results).toStrictEqual([]);
    const open = vi.spyOn(shared, 'open');
    const bindings = { DB: db };
    expect(await stopsOf(bindings)).toMatchObject({ site: false });
    expect(open.mock.calls).toStrictEqual([[bindings]]);
  });
});

describe('止められる名前（STOP_NAMES）', () => {
  test('サイトと、止めても答える道（open: maintenance）を持たない機能の、全部', () => {
    const kept = new Set(api.routes.flatMap((route) => {
      const found = entryOf(route.handler);
      return found?.open === 'maintenance' ? [found.feature] : [];
    }));
    expect([...kept].toSorted()).toStrictEqual(['admin', 'health', 'login', 'session']);
    expect(STOP_NAMES).toStrictEqual(['site', ...API_FEATURES.filter((feature) => !kept.has(feature))]);
    expect(STOP_NAMES).toStrictEqual(['site', 'sync', 'withdrawal', 'catalog', 'pictures', 'map', 'records', 'own-records', 'shown-records']);
  });

  test('止められる機能は、どれも、止まる道を持つ（押して、何も起きない名前が、無い）', () => {
    for (const name of STOP_NAMES.slice(1)) expect(api.routes.some((route) => entryOf(route.handler)?.feature === name && entryOf(route.handler)?.open === undefined), name).toBe(true);
  });
});

// 道の種類：止められる機能・あとでよい道・サイトを止めても答える道・いつも答える道。
const DECLARED = {
  plain: { feature: 'records' },
  later: { feature: 'catalog', later: true },
  admin: { feature: 'admin', open: 'maintenance' },
  always: { feature: 'health', open: 'always' },
} as const;
const KINDS = ['plain', 'later', 'admin', 'always'] as const;
/** `-` 答える・`M` maintenance・`F` feature-stopped・`R` feature-resting・`?` 確かめられない（落ちたときの断り）。並びは、`KINDS` の順。 */
type Cell = '-' | 'M' | 'F' | 'R' | '?';
type Row = readonly [plain: Cell, later: Cell, admin: Cell, always: Cell];
const row = (text: string) => Array.from(text) as unknown as Row;
/** 止められる機能でない名前（どれも、`site` として読む）。 */
const OTHERS = ['nope', 'Records', 'site ', 'admin', 'login', 'session', 'health', 'all', 'later', 'off'];
/** `HALT` の値 → ボタンが［なし・site・records・止められない名前・分からない］のとき。`HALT` だけで止まる道は、ボタンの分によらず、その断り。 */
const TABLE: readonly (readonly [HALT: string | undefined, none: Row, site: Row, records: Row, others: Row, unsure: Row])[] = [
  [undefined, row('----'), row('MM--'), row('F---'), row('MM--'), row('??--')],
  ['off', row('----'), row('MM--'), row('F---'), row('MM--'), row('??--')],
  ['all', row('MMM-'), row('MMM-'), row('MMM-'), row('MMM-'), row('MMM-')],
  ['site', row('MM--'), row('MM--'), row('MM--'), row('MM--'), row('MM--')],
  ['later', row('-R--'), row('MR--'), row('FR--'), row('MR--'), row('?R--')],
  ['records', row('F---'), row('FM--'), row('F---'), row('FM--'), row('F?--')],
  ['admin', row('--F-'), row('MMF-'), row('F-F-'), row('MMF-'), row('??F-')],
  ['nope', row('MMM-'), row('MMM-'), row('MMM-'), row('MMM-'), row('MMM-')],
];
const CODE = { M: 'maintenance', F: 'feature-stopped', R: 'feature-resting', '?': 'failed' } as const;

/** 1つの入口に、来た人・止める物の読み方を決めて、要求を送る。 */
const app = new Hono<{ Bindings: EntryBindings }>()
  .get('/plain', entry({ ...DECLARED.plain, who: 'anyone' }), (c) => c.json({ stops: c.var.stops }))
  .get('/later', entry({ ...DECLARED.later, who: 'anyone' }), (c) => c.json({ stops: c.var.stops }))
  .get('/admin', entry({ ...DECLARED.admin, who: 'anyone' }), (c) => c.json({ stops: 'stops' in c.var }))
  .get('/always', entry({ ...DECLARED.always, who: 'anyone' }), (c) => c.json({ stops: 'stops' in c.var }))
  .get('/member', entry({ feature: 'sync', who: 'member' }), (c) => c.json({ account: c.var.account.id, site: c.var.stops.site }))
  .onError((error) => {
    reportFailure(error);
    return failure(error);
  });

describe('HALT の値 × ボタンの分 × 道の種類', () => {
  test('入口の答えと、判断する関数の答えが、どちらも、表のとおり。中身が走るのは、答える道だけ。読むのは、要るときの1回だけ', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const seen = new Set<Cell>();
    for (const [HALT, none, site, records, others, unsure] of TABLE) {
      const secret = HALT === undefined ? {} : { HALT };
      const cases: readonly (readonly [readonly string[] | 'fails', Row])[] = [[[], none], [['site'], site], [['records'], records], ...OTHERS.map((name) => [[name], others] as const), [['records', 'nope'], others], ['fails', unsure]];
      for (const [answer, expected] of cases) {
        for (const [at, kind] of KINDS.entries()) {
          const name = `HALT=${String(HALT)} ${String(answer)} ${kind}`;
          const cell = expected[at] ?? '-';
          seen.add(cell);
          const fake = stoppedDb(db, { answer });
          const res = await app.request(`${HERE}/${kind}`, {}, { ...secret, DB: fake.DB });
          expect(res.status, name).toBe(cell === '-' ? 200 : cell === '?' ? 500 : 503);
          const body: unknown = await res.json();
          const bySecret = haltedBySecret(secret, DECLARED[kind]);
          if (cell !== '-') expect(body, name).toStrictEqual({ error: CODE[cell] });
          // `open` を名乗る道は、読まない・渡さない。ほかの道は、`HALT` だけで決まらなければ、1回だけ読んで、道へ渡す。
          const opens = kind === 'admin' || kind === 'always';
          expect(fake.reads(), name).toBe(opens || bySecret !== null ? 0 : 1);
          if (cell === '-') expect(body, name).toStrictEqual({ stops: opens ? false : expect.objectContaining({ site: false }) });
          // 判断する関数だけでも、同じ。
          const direct = bySecret ?? (opens ? null : answer === 'fails' ? 'failed' : haltedAs(await readStops({ ...secret, DB: stoppedDb(db, { answer }).DB }), DECLARED[kind]));
          expect(direct, name).toBe(cell === '-' ? null : CODE[cell]);
        }
      }
    }
    expect(seen).toStrictEqual(new Set(['-', 'M', 'F', 'R', '?']));
  });
});

describe('入口の順：HALT → 送り元 → ボタンの分 → ログイン', () => {
  let member = '';
  beforeEach(async () => {
    await db.prepare(`DELETE FROM accounts`).run();
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-member', 'd-1', 1, 1)`).run();
    member = await startSession(db, 'acc-member', EPOCH, Date.now());
  });
  const cookie = () => ({ cookie: `${SESSION_COOKIE}=${member}` });

  /** ログインを読む文が、どうなるか。 */
  type Signing = 'real' | 'fails' | 'hangs';
  function env(stops: FakeStops, signing: Signing, HALT = '') {
    const fake = stoppedDb(db, stops);
    const asked: string[] = [];
    const DB: SharedDb = {
      prepare: (sql) => {
        if (!sql.includes('FROM sessions')) return fake.DB.prepare(sql);
        asked.push(sql);
        if (signing === 'real') return fake.DB.prepare(sql);
        const broken = () => (signing === 'hangs' ? new Promise<never>(() => undefined) : Promise.reject(new Error('sessions are down')));
        return { bind: () => ({ first: broken, all: broken }) } as unknown as ReturnType<SharedDb['prepare']>;
      },
      batch: (statements) => fake.DB.batch(statements),
    };
    return { asked, reads: fake.reads, env: { HALT, DB, SESSION_EPOCH: EPOCH } satisfies EntryBindings };
  }
  const ask = async (bindings: EntryBindings, headers: Record<string, string>) => {
    const res = await app.request(`${HERE}/member`, { headers }, bindings);
    return [res.status, await res.json()];
  };

  test('通れば、アカウントと、読んだ止める物が、道へ渡る', async () => {
    expect(await ask(env({ answer: [] }, 'real').env, cookie())).toStrictEqual([200, { account: 'acc-member', site: false }]);
    // 本物の表でも。
    expect(await ask({ DB: db, SESSION_EPOCH: EPOCH }, cookie())).toStrictEqual([200, { account: 'acc-member', site: false }]);
    await stopRow('sync');
    expect(await ask({ DB: db, SESSION_EPOCH: EPOCH }, cookie())).toStrictEqual([503, { error: 'feature-stopped' }]);
  });

  test('HALT・ほかの出どころで断るときは、止める物も、ログインも、読まない', async () => {
    for (const [HALT, headers, answer] of [
      ['site', {}, [503, { error: 'maintenance' }]],
      ['sync', { 'sec-fetch-site': 'cross-site' }, [503, { error: 'feature-stopped' }]],
      ['', { 'sec-fetch-site': 'cross-site' }, [403, { error: 'cross-origin' }]],
    ] as const) {
      const made = env({ answer: ['site'] }, 'real', HALT);
      expect(await ask(made.env, { ...cookie(), ...headers })).toStrictEqual(answer);
      expect([made.reads(), made.asked]).toStrictEqual([0, []]);
    }
  });

  test('ボタンで止まっていれば、ログインしていなくても・読めなくても・返らなくても、止めた断り（待たない）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const [names, code] of [[['site'], 'maintenance'], [['sync'], 'feature-stopped'], [['nope'], 'maintenance']] as const) {
      for (const signing of ['real', 'fails', 'hangs'] as const) {
        for (const headers of [cookie(), {}]) expect(await ask(env({ answer: names }, signing).env, headers), `${names.join()} ${signing}`).toStrictEqual([503, { error: code }]);
      }
    }
    // 落ちたログインの読みは、宙に残らない（あとで、受けられていない誤りにならない）。止まっていると答えたので、記録にも出ない。
    await scheduler.wait(5);
    expect(error.mock.calls).toStrictEqual([]);
  });

  test('止める物が分からなければ、だれが来ても、落ちたときの断り（signed-out・not-admitted とは、答えない）。枠が尽きていれば、busy', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    for (const headers of [cookie(), {}, { cookie: `${SESSION_COOKIE}=${'z'.repeat(43)}` }]) expect(await ask(env({ answer: 'fails' }, 'real').env, headers)).toStrictEqual([500, { error: 'failed' }]);
    const spent = Promise.reject(new Error("D1_ERROR: Your account has exceeded D1's free tier daily row read limit."));
    spent.catch(() => undefined);
    const res = await app.request(`${HERE}/plain`, {}, { DB: stoppedDb(db, { answer: spent }).DB });
    expect([res.status, await res.json(), res.headers.get('retry-after') !== null]).toStrictEqual([429, { error: 'busy' }, true]);
  });

  test('返らなければ、2秒で断る（道は、走らない）。止まっていないと分かったら、ログインの答えを待つ', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const started = Date.now();
    expect(await ask(env({ answer: 'hangs' }, 'real').env, cookie())).toStrictEqual([500, { error: 'failed' }]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(STOPS_WAIT_MS - 50);
    expect(Date.now() - started).toBeLessThan(STOPS_WAIT_MS + 1_500);
    expect(await ask(env({ answer: scheduler.wait(20).then(() => []) }, 'real').env, cookie())).toStrictEqual([200, { account: 'acc-member', site: false }]);
    expect(await ask(env({ answer: scheduler.wait(20).then(() => ['sync']) }, 'real').env, cookie())).toStrictEqual([503, { error: 'feature-stopped' }]);
    expect(await ask(env({ answer: [] }, 'fails').env, cookie())).toStrictEqual([500, { error: 'failed' }]);
  });

  test('並べて読み始める：止める物の答えを待つあいだに、ログインも、もう読んでいる', async () => {
    let answer: (names: readonly string[]) => void = () => undefined;
    const made = env({ answer: new Promise<readonly string[]>((resolve) => (answer = resolve)) }, 'real');
    const asking = ask(made.env, cookie());
    await vi.waitFor(() => expect([made.reads(), made.asked.length]).toStrictEqual([1, 1]));
    answer([]);
    expect(await asking).toStrictEqual([200, { account: 'acc-member', site: false }]);
  });

  test('道に渡る型：`open` を名乗らない道にだけ、合わせた値が渡る', () => {
    new Hono()
      .get('/a', entry({ feature: 'sync', who: 'anyone' }), (c) => {
        expectTypeOf(c.var.stops).toEqualTypeOf<Stops>();
        return c.body(null);
      })
      .get('/b', entry({ feature: 'admin', who: 'anyone', open: 'maintenance' }), (c) => {
        // @ts-expect-error 入口は、読んでいない。
        return c.json(c.var.stops);
      });
  });
});
