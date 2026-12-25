import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { SiteStatus, stopped } from './status.ts';

type Answer = { status: number; body?: unknown; retryAfter?: number } | null;
const SOMEONE = (id = 'a1'): Answer => ({ status: 200, body: { id, admitted: true, suspended: false, withdrawing: null } });
const NOBODY: Answer = { status: 401, body: { error: 'signed-out' } };
const HALT = { all: false, site: false, later: false, features: [], readable: true };
/** `rest` は、答えの、ほかの欄（`stopped`・`notices`）。無ければ、`stopped` は、`halt` と同じ。 */
const healthy = (halt: object = {}, rest: object = {}): Answer => {
  const { all, site, features } = { ...HALT, ...halt };
  return { status: 200, body: { status: 'ok', commit: null, login: true, halt: { ...HALT, ...halt }, stopped: { all, site, features }, notices: [], ...rest } };
};
const MINUTE = 60_000;

beforeEach(() => void vi.useFakeTimers({ now: 1_000_000_000 }));
afterEach(() => void vi.useRealTimers());

function setUp(first: Record<string, Answer> = {}) {
  const answers: Record<string, Answer> = { health: healthy(), session: NOBODY, 'session/sign-out': { status: 200, body: {} }, ...first };
  const asked: string[] = [];
  /** 答えるのを、止めておく道。 */
  const held = new Map<string, Promise<void>>();
  const send = async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const name = new URL(url).pathname.slice('/api/'.length);
    asked.push(name);
    const answer = answers[name];
    await held.get(name);
    if (!answer) throw new TypeError('届かない');
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: { 'content-type': 'application/json', ...(answer.retryAfter === undefined ? {} : { 'retry-after': String(answer.retryAfter) }) } });
  };
  const rung: unknown[] = [];
  let ring = () => {};
  let visible = true;
  const status = new SiteStatus({
    client: createApiClient({ baseUrl: 'https://site.test', fetch: send }),
    bell: { postMessage: (message) => void rung.push(message), addEventListener: (_, heard) => (ring = heard) },
    now: () => Date.now(),
    visible: () => visible,
  });
  return { status, answers, asked, held, rung, ring: () => ring(), see: (seen: boolean) => (visible = seen), count: (name: string) => asked.filter((one) => one === name).length };
}

describe('だれがログインしているか', () => {
  test('答えのとおりに', async () => {
    const { status, answers } = setUp();
    expect(status.shown().session).toEqual({ state: 'asking' });
    await status.askSession();
    expect(status.shown().session).toEqual({ state: 'out' });
    answers.session = { status: 200, body: { id: 'a1', admitted: false, suspended: false, withdrawing: { requestedAt: 1, dueAt: 2 } } };
    await status.askSession();
    expect(status.shown().session).toEqual({ state: 'in', id: 'a1', admitted: false, suspended: false, withdrawing: true });
  });

  test('届かないときは、前の答えのまま。前の答えが無ければ、分からない', async () => {
    const { status, answers } = setUp({ session: null });
    await status.askSession();
    expect(status.shown().session).toEqual({ state: 'unknown' });
    answers.session = SOMEONE();
    await status.askSession();
    answers.session = null;
    await status.askSession();
    expect(status.shown().session).toMatchObject({ state: 'in', id: 'a1' });
    answers.session = { status: 500, body: { error: 'failed' } };
    await status.askSession();
    expect(status.shown().session).toMatchObject({ state: 'in' });
  });

  test('ログアウト：ほかのタブに伝え、前に聞き始めた答えで、ログインに戻さない', async () => {
    const { status, held, rung } = setUp({ session: SOMEONE() });
    await status.askSession();
    let go = () => {};
    held.set('session', new Promise((r) => (go = r)));
    const late = status.askSession();
    expect(await status.signOut()).toBe(true);
    go();
    await late;
    expect(status.shown().session).toEqual({ state: 'out' });
    expect(rung).toHaveLength(1);
  });

  test('ログアウトが届かなければ、ログインのまま', async () => {
    const { status, rung } = setUp({ session: SOMEONE(), 'session/sign-out': null });
    await status.askSession();
    expect(await status.signOut()).toBe(false);
    expect(status.shown().session).toMatchObject({ state: 'in' });
    expect(rung).toHaveLength(0);
  });

  test('ほかのタブで替わったら、聞き直す（自分からは、鳴らし返さない）', async () => {
    const { status, answers, held, ring, rung } = setUp();
    let go = () => {};
    held.set('session', new Promise((r) => (go = r)));
    const old = status.askSession(); // 替わる前に、聞き始めていた
    answers.session = SOMEONE('b2');
    ring();
    go();
    await old;
    await vi.waitFor(() => expect(status.shown().session).toMatchObject({ state: 'in', id: 'b2' }));
    expect(rung).toHaveLength(0);
  });

  test('ほかの要求が断られたら、聞き直す', async () => {
    const { status, answers, count } = setUp({ session: SOMEONE() });
    await status.askSession();
    answers.session = NOBODY;
    const send = status.listening(async () => new Response('{"error":"signed-out"}', { status: 401 }));
    expect((await send('/api/records')).status).toBe(401);
    await vi.waitFor(() => expect(status.shown().session).toEqual({ state: 'out' }));
    expect(count('session')).toBe(2);
    await status.listening(async () => new Response('{}'))('/api/records');
    expect(count('session')).toBe(2);
    expect(count('health')).toBe(0);
    answers.health = healthy({ site: true });
    await status.listening(async () => new Response('{"error":"maintenance"}', { status: 503 }))('/api/records');
    await vi.waitFor(() => expect(status.shown().halted).toBe('site'));
  });
});

describe('止めているか・混んでいるか', () => {
  test('答えのとおりに。分からなければ、止めない', async () => {
    const { status, answers } = setUp({ health: null });
    await status.askHealth();
    expect(status.shown().halted).toBeNull();
    answers.health = healthy({ site: true, features: ['login'] });
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: 'site', features: ['login'] });
    answers.health = healthy({ all: true, site: true });
    await status.askHealth();
    expect(status.shown().halted).toBe('all');
    answers.health = null;
    await status.askHealth();
    expect(status.shown().halted).toBe('all'); // 届かなかっただけで、戻ったことにしない
  });

  test('ボタンで止めた分（stopped）を読む。HALT の分だけでは、決めない', async () => {
    const { status, answers } = setUp({ health: healthy({}, { stopped: { all: false, site: true, features: ['records'] } }) });
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: 'site', features: ['records'] });
    answers.health = healthy({ features: ['sync'] }, { stopped: { all: false, site: false, features: ['sync', 'records'] } });
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: null, features: ['sync', 'records'] });
    answers.health = healthy();
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: null, features: [] });
  });

  test.each([['読めなかった', null], ['欄が無い（前の版のサーバー）', undefined]])('stopped が分からないとき（%s）：前の答えに、HALT の分を足す。戻ったことにはしない。5分ごとに聞き直す', async (_, none) => {
    const unsure = (halt = {}) => healthy(halt, { stopped: none, notices: none });
    const { status, answers, count } = setUp({ health: unsure() });
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: null, features: [], notices: [] });
    answers.health = unsure({ site: true, features: ['sync'] });
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(count('health')).toBe(2);
    expect(status.shown()).toMatchObject({ halted: 'site', features: ['sync'] });
    const notices = [{ kind: 'accident', text: '直しています', at: 1 }];
    answers.health = healthy({}, { stopped: { all: false, site: true, features: ['records'] }, notices });
    await status.askHealth();
    answers.health = unsure({ features: ['sync'] });
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: 'site', features: ['sync', 'records'], notices });
    answers.health = unsure({ all: true });
    await status.askHealth();
    expect(status.shown().halted).toBe('all');
    answers.health = healthy();
    await status.askHealth();
    expect(status.shown()).toMatchObject({ halted: null, features: [], notices: [] });
    const asked = count('health');
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(count('health')).toBe(asked);
  });

  test('stopped が分からないあと、聞き直しが届かなくても・落ちた答えでも・少し待つように断られても、5分ごとに聞き続ける。分かったら、そのとおりに', async () => {
    const { status, answers, count } = setUp({ health: healthy({}, { stopped: null }) });
    await status.askHealth();
    answers.health = null;
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    answers.health = { status: 500, body: { error: 'failed' } };
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    answers.health = { status: 429, body: { error: 'busy' }, retryAfter: 30 };
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([count('health'), status.shown().halted, status.shown().busy]).toEqual([4, null, false]);
    answers.health = healthy({}, { stopped: { all: false, site: true, features: [] } });
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([5, 'site']);
    answers.health = healthy();
    await vi.advanceTimersByTimeAsync(65 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([6, null]);
  });

  test('はじめの答えが届かないだけなら、聞き続けない（画面に戻ったときに聞く）', async () => {
    const { status, count } = setUp({ health: null });
    await status.askHealth();
    await vi.advanceTimersByTimeAsync(65 * MINUTE);
    expect(count('health')).toBe(1);
    status.wake();
    expect(count('health')).toBe(2);
  });

  test('知らせ：答えのとおりに。同じなら、描き直させない', async () => {
    const notices = [{ kind: 'accident', text: '直しています', at: 1 }, { kind: 'closing', text: '終わります', at: 2 }];
    const { status, answers } = setUp({ health: healthy({}, { notices }) });
    expect(status.shown().notices).toEqual([]);
    await status.askHealth();
    const before = status.shown();
    expect(before.notices).toEqual(notices);
    await status.askHealth();
    expect(status.shown()).toBe(before);
    answers.health = null;
    await status.askHealth();
    expect(status.shown().notices).toEqual(notices);
    answers.health = healthy();
    await status.askHealth();
    expect(status.shown().notices).toEqual([]);
  });

  test('止めているあいだは、5分ごとに聞き、戻ったら、やめる', async () => {
    const { status, answers, count } = setUp({ health: healthy({ site: true }) });
    await status.askHealth();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(count('health')).toBe(2);
    answers.health = healthy();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([3, null]);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(count('health')).toBe(3);
  });

  test('見えていないあいだは聞かず、戻ってきたら、すぐ聞く', async () => {
    const { status, see, count } = setUp({ health: healthy({ site: true }) });
    await status.askHealth();
    see(false);
    await vi.advanceTimersByTimeAsync(30 * MINUTE);
    expect(count('health')).toBe(1);
    status.wake();
    expect(count('health')).toBe(1);
    see(true);
    status.wake();
    expect(count('health')).toBe(2);
  });

  test('画面に戻るたびには、聞かない', async () => {
    const { status, asked } = setUp();
    status.wake();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toEqual(['health', 'session']);
    vi.setSystemTime(Date.now() + MINUTE - 1);
    status.wake();
    expect(asked).toHaveLength(2);
    vi.setSystemTime(Date.now() + 1);
    status.wake();
    expect(asked).toHaveLength(4);
  });

  test('共有のデータの、その日の枠が尽きたとき：サーバーが答えても、枠が戻るまで、混んでいる', async () => {
    const { status } = setUp();
    const send = status.listening(async () => new Response('{"error":"busy"}', { status: 429, headers: { 'retry-after': '7200' } }));
    await send('/api/records');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(115 * MINUTE);
    expect(status.shown().busy).toBe(true);
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(status.shown().busy).toBe(false);
  });

  test('その人の要求が、続きすぎただけなら、混んでいることにしない', async () => {
    const { status } = setUp();
    await status.listening(async () => new Response('{"error":"busy"}', { status: 429, headers: { 'retry-after': '60' } }))('/api/records');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy).toBe(false);
  });

  test('サーバーそのものが、枠を使い切ったとき（待ち時間は、言われない）', async () => {
    const { status, answers } = setUp({ health: { status: 429 } });
    await status.askHealth();
    expect(status.shown().busy).toBe(true);
    answers.health = healthy();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(status.shown().busy).toBe(false);
  });

  test.each([
    [null, 'home', false],
    ['site', 'home', true],
    ['site', 'terms', false],
    ['site', 'adminOps', false],
    ['site', null, true],
    ['all', 'adminOps', true],
    ['all', 'terms', false],
    ['all', null, true],
  ] as const)('差し替えるか：%s %s', (halted, page, is) => {
    expect(stopped(halted, page)).toBe(is);
  });

  test('止めている物を、聞けたか：1度聞けたら、そのまま', async () => {
    for (const none of [null, { status: 429, retryAfter: 60 }, healthy({}, { stopped: null })]) {
      const { status, answers } = setUp({ health: none });
      expect(status.shown().stops).toBe('asking');
      await status.askHealth();
      expect(status.shown().stops).toBe('unknown');
      answers.health = healthy();
      await status.askHealth();
      expect(status.shown().stops).toBe('known');
      answers.health = none;
      await status.askHealth();
      expect(status.shown().stops).toBe('known');
    }
  });
});

test.each(['newer', 'upgraded', 'deleted'] as const)('保存を開けない訳が、%s と分かっていれば、どの順で来ても、その訳', (why) => {
  const { status } = setUp();
  status.storage('closed');
  expect(status.shown().storage).toBe('closed');
  status.storage(why);
  status.storage('closed');
  expect(status.shown().storage).toBe(why);
});

test('同じ中身なら、描き直させない', async () => {
  const { status } = setUp({ session: SOMEONE() });
  await status.askSession();
  await status.askHealth();
  let heard = 0;
  const stop = status.subscribe(() => heard++);
  const before = status.shown();
  await status.askSession();
  await status.askHealth();
  expect([heard, status.shown() === before]).toEqual([0, true]);
  status.storage('upgraded');
  stop();
  status.storage('deleted');
  expect([heard, status.shown().storage]).toEqual([1, 'deleted']);
});
