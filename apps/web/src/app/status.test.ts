import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { SiteStatus, stopped } from './status.ts';

type Answer = { status: number; body?: unknown; retryAfter?: number } | null;
const SOMEONE = (id = 'a1'): Answer => ({ status: 200, body: { id, admitted: true, suspended: false, withdrawing: null } });
const WITH = (more: object): Answer => ({ status: 200, body: { id: 'a1', admitted: true, suspended: false, withdrawing: null, ...more } });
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

/** 端末の覚えの、作り物。 */
const memoryOf = (kept: Record<string, string> = {}) => ({ kept, get: (name: string) => kept[name] ?? null, set: (name: string, value: string | null) => {
    if (value === null) delete kept[name];
    else kept[name] = value;
  } });

function setUp(first: Record<string, Answer> = {}, memory = memoryOf()) {
  const answers: Record<string, Answer> = { health: healthy(), session: NOBODY, 'session/sign-out': { status: 200, body: {} }, ...first };
  const asked: string[] = [];
  /** 待つのをやめて、取りやめた要求。 */
  const cut: string[] = [];
  /** 答えるのを、止めておく道。 */
  const held = new Map<string, Promise<void>>();
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const name = new URL(url).pathname.slice('/api/'.length);
    asked.push(name);
    init?.signal?.addEventListener('abort', () => cut.push(name));
    const answer = answers[name];
    await held.get(name);
    if (!answer) throw new TypeError('届かない');
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status, headers: { 'content-type': 'application/json', ...(answer.retryAfter === undefined ? {} : { 'retry-after': String(answer.retryAfter) }) } });
  };
  const rung: unknown[] = [];
  let ring: (event: { data: unknown }) => void = () => {};
  let visible = true;
  const status = new SiteStatus({
    client: createApiClient({ baseUrl: 'https://site.test', fetch: send }),
    bell: { postMessage: (message) => void rung.push(message), addEventListener: (_, heard) => (ring = heard) },
    now: () => Date.now(),
    visible: () => visible,
    memory,
  });
  return { status, answers, asked, cut, held, rung, ring: (data = 'changed') => ring({ data }), see: (seen: boolean) => (visible = seen), count: (name: string) => asked.filter((one) => one === name).length };
}

describe('だれがログインしているか', () => {
  test('答えのとおりに', async () => {
    const { status, answers } = setUp();
    expect(status.shown().session).toEqual({ state: 'asking' });
    await status.askSession();
    expect(status.shown().session).toEqual({ state: 'out' });
    answers.session = { status: 200, body: { id: 'a1', admitted: false, suspended: false, withdrawing: { requestedAt: 1, dueAt: 2 } } };
    await status.askSession();
    expect(status.shown().session).toEqual({ state: 'in', id: 'a1', admitted: false, suspended: false, withdrawing: { dueAt: 2 }, name: null, named: true, admin: false });
  });

  test('名前と、管理者か。欄の無い、前の版の答えでも、入っている', async () => {
    const name = { ja: '走者', romaji: 'Runner' };
    const { status, answers } = setUp({ session: WITH({ name, admin: true }) });
    await status.askSession();
    expect(status.shown().session).toMatchObject({ state: 'in', name, admin: true });
    answers.session = SOMEONE();
    await status.askSession();
    expect(status.shown().session).toMatchObject({ state: 'in', name: null, admin: false });
  });

  test('名前を変えたあと：変える前に聞き始めた答えを使わず、ほかのタブにも伝える', async () => {
    const { status, answers, held, rung } = setUp({ session: WITH({ name: { ja: '前', romaji: 'Old' } }) });
    await status.askSession();
    let go = () => {};
    held.set('session', new Promise((r) => (go = r)));
    const late = status.askSession();
    held.delete('session');
    answers.session = WITH({ name: { ja: '後', romaji: 'New' } });
    await status.changed();
    expect(status.shown().session).toMatchObject({ name: { ja: '後' } });
    go();
    await late;
    expect(status.shown().session).toMatchObject({ name: { ja: '後' } });
    expect(rung).toHaveLength(1);
  });

  test('変えたあと、聞き直しが届かなければ、前の名前は出さない。届いたら、出す。変えていなければ、届かなくても、そのまま', async () => {
    const { status, answers, ring } = setUp({ session: WITH({ name: { ja: '前', romaji: 'Old' } }) });
    await status.askSession();
    answers.session = null;
    await status.askSession();
    expect(status.shown().session).toMatchObject({ state: 'in', name: { ja: '前' } });
    await status.changed();
    expect(status.shown().session).toMatchObject({ state: 'in', name: null });
    answers.session = WITH({ name: { ja: '後', romaji: 'New' } });
    await status.askSession();
    answers.session = null;
    await status.askSession();
    expect(status.shown().session).toMatchObject({ name: { ja: '後' } });
    ring(); // ほかのタブで変えた
    await vi.waitFor(() => expect(status.shown().session).toMatchObject({ state: 'in', name: null }));
  });

  test('退会して、ログインが切れたら、名前も残らない', async () => {
    const { status, answers } = setUp({ session: WITH({ name: { ja: '前', romaji: 'Old' } }) });
    await status.askSession();
    answers.session = NOBODY;
    await status.askSession();
    expect(status.shown().session).toEqual({ state: 'out' });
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
    const { status, answers, held, rung } = setUp({ session: SOMEONE() });
    await status.askSession();
    let go = () => {};
    held.set('session', new Promise((r) => (go = r)));
    const late = status.askSession();
    expect(await status.signOut()).toBe(true);
    go();
    await late;
    expect(status.shown().session).toEqual({ state: 'out', left: true });
    expect(rung).toEqual(['left']);
    held.clear();
    answers.session = NOBODY;
    await status.askSession();
    expect(status.shown().session, '聞き直しても、自分でログアウトしたまま').toEqual({ state: 'out', left: true });
  });

  test('ほかのタブで、本人が離れた：聞き直して、切れたのと分ける。入り直したら、忘れる', async () => {
    const { status, answers, ring } = setUp({ session: SOMEONE() });
    await status.askSession();
    answers.session = null;
    ring('left');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().session, '届かなければ、そのまま').toMatchObject({ state: 'in', id: 'a1' });
    ring('changed'); // 続けて、ほかの合図が来ても、忘れない
    await vi.advanceTimersByTimeAsync(0);
    for (const [message, session, seen] of [['', NOBODY, { state: 'out', elsewhere: true }], ['changed', SOMEONE(), { state: 'in', id: 'a1' }], ['changed', NOBODY, { state: 'out' }]] as const) {
      answers.session = session;
      if (message) ring(message);
      else void status.askSession();
      await vi.advanceTimersByTimeAsync(0);
      if (seen.state === 'in') expect(status.shown().session).toMatchObject(seen);
      else expect(status.shown().session).toEqual(seen);
    }
  });

  test('退会：自分で離れたのと同じに扱い、消える時刻を残す。ほかのタブに伝える', async () => {
    const { status, answers, rung } = setUp({ session: SOMEONE() });
    await status.askSession();
    const here = status.stays();
    status.withdrew({ id: 'a1', dueAt: 7 });
    const GONE = { state: 'out', left: true, gone: { id: 'a1', dueAt: 7 } };
    expect([status.shown().session, here(), rung]).toEqual([GONE, false, ['left']]);
    answers.session = NOBODY;
    await status.askSession();
    expect(status.shown().session, '聞き直しても、そのまま').toEqual(GONE);
    answers.session = SOMEONE();
    await status.askSession();
    expect(status.shown().session, '入り直したら、忘れる').toMatchObject({ state: 'in', id: 'a1' });
  });

  test('退会が置けたか分からない：入っていると、新しい答えで分かるまで。前と同じ答えでも、分かったことを伝える', async () => {
    const { status, answers } = setUp({ session: SOMEONE() });
    await status.askSession();
    for (const session of [SOMEONE(), WITH({ withdrawing: { dueAt: 7 } }), SOMEONE('b2')]) {
      const unsure = status.unsure();
      const told: boolean[] = [];
      const stop = status.subscribe(() => told.push(unsure()));
      const seen = [unsure()];
      for (const answer of [null, NOBODY, session]) {
        answers.session = answer;
        await status.askSession();
        seen.push(unsure());
      }
      stop();
      expect([seen, told.at(-1)]).toEqual([[true, true, true, false], false]);
    }
    // ログインが切れないまま、同じ人が入っていると分かった。
    const unsure = status.unsure();
    const told: boolean[] = [];
    status.subscribe(() => told.push(unsure()));
    await status.askSession();
    await status.askSession();
    expect(told, '伝えるのは、1度だけ').toEqual([false]);
  });

  test('退会を頼んだ答えが、来なかった：聞き直して、まだ入っていると、いま分かったときだけ true。頼む前に聞き始めた答えは、使わない', async () => {
    const { status, answers, held } = setUp({ session: SOMEONE() });
    await status.askSession();
    const seen: boolean[] = [];
    for (const session of [SOMEONE(), { status: 429, retryAfter: 30 }, null]) {
      answers.session = session;
      seen.push(await status.stillIn());
      expect(status.shown().session, '分からなければ、前のまま').toMatchObject({ state: 'in', id: 'a1' });
    }
    expect(seen).toEqual([true, false, false]);
    answers.session = SOMEONE();
    let go = () => {};
    held.set('session', new Promise((done) => (go = done)));
    void status.askSession();
    await vi.advanceTimersByTimeAsync(0);
    held.delete('session');
    answers.session = NOBODY;
    expect(await status.stillIn(), '予約が置けていて、ログインは切れていた').toBe(false);
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().session).toEqual({ state: 'out' });
  });

  test('答えが遅ければ、5秒で、分からないことにする。遅れて届いた答えは、使う', async () => {
    const { status, held } = setUp({ session: SOMEONE() });
    let go = () => {};
    held.set('session', new Promise((done) => (go = done)));
    const asked = status.askSession();
    await vi.advanceTimersByTimeAsync(4_900);
    expect(status.shown().session).toEqual({ state: 'asking' });
    await vi.advanceTimersByTimeAsync(200);
    expect(status.shown().session).toEqual({ state: 'unknown' });
    await asked;
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().session).toMatchObject({ state: 'in', id: 'a1' });
  });

  test('答えが来ないまま止まっても、もう一度聞けば、新しく送る。止まったままの物が、あとで届かなくても、変えない', async () => {
    const { status, answers, held, count } = setUp();
    let go = () => {};
    held.set('session', new Promise((done) => (go = done)));
    answers.session = null;
    void status.askSession();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(status.shown().session).toEqual({ state: 'unknown' });
    held.clear();
    answers.session = SOMEONE();
    await status.askSession();
    expect([count('session'), status.shown().session]).toEqual([2, expect.objectContaining({ state: 'in', id: 'a1' })]);
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().session).toMatchObject({ state: 'in', id: 'a1' });
  });

  test('1日の枠が尽きていて、だれかを答えられない：混んでいると分かる。続けて送りすぎただけなら、言わない', async () => {
    const { status, answers, count } = setUp({ session: { status: 429, retryAfter: 60 }, health: healthy({}, { stopped: null }) });
    await status.askSession();
    expect([status.shown().session, status.shown().busy, count('health')]).toEqual([{ state: 'unknown' }, null, 0]);
    answers.session = { status: 429, retryAfter: 3600 };
    await status.askSession();
    await vi.waitFor(() => expect(status.shown().busy?.parts).toContain('login'));
    expect(status.shown().session).toEqual({ state: 'unknown' });
  });

  test('ログアウトの答えが来ないまま止まったら、10秒で、できなかったと言う', async () => {
    const { status, held, cut } = setUp({ session: SOMEONE() });
    await status.askSession();
    held.set('session/sign-out', new Promise(() => {}));
    const said: boolean[] = [];
    void status.signOut().then((out) => said.push(out));
    await vi.advanceTimersByTimeAsync(9_999);
    expect(said).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect([said, status.shown().session, cut]).toEqual([[false], expect.objectContaining({ state: 'in' }), ['session/sign-out']]);
  });

  test('ログアウトの答えが来なくても、ほかのタブで済んでいれば、できたと言う', async () => {
    const { status, answers, held } = setUp({ session: SOMEONE() });
    await status.askSession();
    held.set('session/sign-out', new Promise(() => {}));
    const said: boolean[] = [];
    void status.signOut().then((out) => said.push(out));
    answers.session = NOBODY;
    await status.askSession();
    await vi.advanceTimersByTimeAsync(10_000);
    expect([said, status.shown().session.state]).toEqual([[true], 'out']);
  });

  test('名前を決めた：聞き直さずに映し、ほかのタブに伝える', async () => {
    const { status, answers, held, rung, count } = setUp({ session: WITH({ name: null }) });
    await status.askSession();
    expect(status.shown().session).toMatchObject({ name: null, named: false });
    const name = { ja: '走者', romaji: 'Runner' };
    const steps: unknown[] = [];
    expect(status.naming()(name, (put) => (steps.push(status.shown().session), put()))).toBe(true);
    expect(steps, '映す前に、することを済ませる').toEqual([expect.objectContaining({ name: null })]);
    expect(status.shown().session).toMatchObject({ state: 'in', name, named: true });
    expect([rung.length, count('session')]).toEqual([1, 1]);
    // 変えたあとの名前を、まだ聞けていない：名前は出さないが、決めてあることは、忘れない。
    answers.session = null;
    held.clear();
    await status.changed();
    expect(status.shown().session).toMatchObject({ name: null, named: true });
  });

  test('名前の答えが、前に聞き始めたログインの答えより、先に着いた：前の名前に戻さず、聞き直す', async () => {
    const [name, old] = [{ ja: '走者', romaji: 'Runner' }, { ja: 'まえ', romaji: 'Mae' }];
    const { status, answers, held, count } = setUp({ session: WITH({ name: old }) });
    await status.askSession();
    let go = () => {};
    held.set('session', new Promise((done) => (go = done)));
    const late = status.askSession();
    const told = status.naming();
    held.clear();
    answers.session = WITH({ name, admin: true });
    expect(told(name)).toBe(true);
    await vi.waitFor(() => expect(status.shown().session).toMatchObject({ name, admin: true }));
    go();
    await late;
    expect(status.shown().session, '遅れて着いた前の答えは、使わない').toMatchObject({ name, admin: true });
    expect(count('session')).toBe(3);
  });

  describe('名前の答えを待つあいだに、ほかのタブで替わった：映さずに、聞き直す', () => {
    const [name, other] = [{ ja: '走者', romaji: 'Runner' }, { ja: 'べつ', romaji: 'Betsu' }];
    test.each([
      ['別の人', WITH({ id: 'b2', name: other }), { state: 'in', id: 'b2', name: other }],
      ['別の人で、名前は、まだ', WITH({ id: 'b2', name: null }), { state: 'in', id: 'b2', name: null, named: false }],
      ['同じ人が、もう1度変えた', WITH({ name: other }), { state: 'in', id: 'a1', name: other }],
      ['ログアウト', NOBODY, { state: 'out' }],
    ])('%s', async (_, session, want) => {
      for (const isTold of [true, false]) {
        const { status, answers, held, ring, rung } = setUp({ session: WITH({ name: { ja: 'まえ', romaji: 'Mae' } }) });
        await status.askSession();
        const told = status.naming();
        answers.session = session;
        // 替わったことを、先に聞けているか、聞いている途中か。
        let go = () => {};
        if (!isTold) held.set('session', new Promise((done) => (go = done)));
        ring();
        if (isTold) await vi.waitFor(() => expect(status.shown().session).toMatchObject(want));
        const show = vi.fn();
        expect(told(name, show)).toBe(false);
        go();
        await status.askSession();
        expect(show).not.toHaveBeenCalled();
        expect(status.shown().session).toMatchObject(want);
        expect(rung, 'ほかのタブにも、伝える').toHaveLength(1);
      }
    });
    test('ほかのタブの知らせが無くても、聞いた答えで分かる', async () => {
      for (const session of [WITH({ id: 'b2', name: other }), NOBODY]) {
        const { status, answers } = setUp({ session: WITH({ name: other }) });
        await status.askSession();
        const told = status.naming();
        answers.session = session;
        await status.askSession();
        const now = status.shown().session;
        expect(told(name)).toBe(false);
        await status.askSession();
        expect(status.shown().session).toEqual(now);
      }
    });
    test('届かないあいだは、前の名前を出さない', async () => {
      const { status, answers, ring } = setUp({ session: WITH({ name: other }) });
      await status.askSession();
      const told = status.naming();
      answers.session = null;
      ring();
      told(name);
      await status.askSession();
      expect(status.shown().session).toMatchObject({ state: 'in', name: null, named: true });
    });
  });

  test('いま入っている人の控え（stays）：その人が入ったままで、見たいことも、そのままか', async () => {
    const { status, answers } = setUp({ session: WITH({ withdrawing: { dueAt: 5 } }) });
    const none = status.stays();
    await status.askSession();
    expect(none(), 'だれも入っていないときの控えは、いつも偽').toBe(false);
    const [same, going] = [status.stays(), status.stays(({ withdrawing }) => withdrawing !== null)];
    expect([same(), going()]).toEqual([true, true]);
    const seen = [];
    for (const session of [WITH({ withdrawing: null }), WITH({ id: 'b2', withdrawing: { dueAt: 5 } }), NOBODY, WITH({ withdrawing: { dueAt: 6 } })]) {
      answers.session = session;
      await status.askSession();
      seen.push([same(), going()]);
    }
    expect(seen).toEqual([[true, false], [false, false], [false, false], [true, true]]);
  });

  test('控えるときに、もう当たらないことは、見ない。当たっていたほうだけを、見続ける', async () => {
    const { status, answers } = setUp({ session: WITH({ withdrawing: null }) });
    await status.askSession();
    let on = true;
    const [stale, both] = [status.stays(({ withdrawing }) => withdrawing !== null), status.stays(({ withdrawing }) => withdrawing !== null, () => on)];
    expect([stale(), both()]).toEqual([true, true]);
    on = false;
    expect([stale(), both()]).toEqual([true, false]);
    answers.session = WITH({ id: 'b2', withdrawing: null });
    await status.askSession();
    expect(stale(), '人が替わったかは、いつも見る').toBe(false);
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
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(count('health')).toBe(asked);
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(count('health')).toBe(asked + 1);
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
    expect([count('health'), status.shown().halted, status.shown().busy]).toEqual([4, null, null]);
    answers.health = healthy({}, { stopped: { all: false, site: true, features: [] } });
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([5, 'site']);
    answers.health = healthy();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([6, null]);
  });

  test('開いたままの人にも、10分までに届く。見えていないあいだは、聞かない', async () => {
    const { status, answers, count, see } = setUp();
    await status.askHealth();
    answers.health = healthy({}, { notices: [{ kind: 'accident', text: '直しています', at: 1 }] });
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect([count('health'), status.shown().notices.length]).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(60 * MINUTE);
    expect(count('health')).toBe(8);
    see(false);
    await vi.advanceTimersByTimeAsync(120 * MINUTE);
    expect(count('health')).toBe(8);
    see(true);
    status.wake();
    expect(count('health')).toBe(9);
  });

  test('はじめの答えが届かなくても、10分ごとに聞く', async () => {
    const { status, answers, count } = setUp({ health: null });
    await status.askHealth();
    answers.health = healthy({ site: true });
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([2, 'site']);
  });

  test('聞き直せないまま1日たったら、事故の知らせだけ、下げる', async () => {
    const notices = [{ kind: 'accident', text: '直しています', at: 1 }, { kind: 'closing', text: '終わります', at: 2 }];
    for (const none of [null, { status: 429 }, healthy({}, { stopped: null, notices: null })]) {
      const { status, answers } = setUp({ health: healthy({}, { notices }) });
      await status.askHealth();
      answers.health = none;
      vi.setSystemTime(Date.now() + 24 * 60 * MINUTE - 1000);
      await status.askHealth();
      expect(status.shown().notices).toEqual(notices);
      vi.setSystemTime(Date.now() + 2000);
      await status.askHealth();
      expect(status.shown().notices).toEqual([notices[1]]);
    }
  });

  test('前に聞けた答えを、端末に覚え、開いてすぐ使う。止めているかは、覚えだけでは決めない', async () => {
    const notices = [{ kind: 'accident', text: '直しています', at: 1 }, { kind: 'closing', text: '終わります', at: 2 }];
    const memory = memoryOf();
    const first = setUp({ health: healthy({ site: true }, { notices }) }, memory);
    expect(first.status.shown()).toMatchObject({ before: null, notices: [] });
    await first.status.askHealth();
    const again = setUp({ health: healthy() }, memory);
    expect(again.status.shown()).toMatchObject({ halted: null, before: 'site', stops: 'asking', notices });
    vi.setSystemTime(Date.now() + 25 * 60 * MINUTE);
    expect(setUp({}, memory).status.shown().notices).toEqual([notices[1]]); // 1日より前の事故は、出さない
    await again.status.askHealth();
    expect(setUp({}, memory).status.shown()).toMatchObject({ before: null, notices: [] });
    for (const broken of ['{', '[]', 'null', '{"told":1,"notices":[null]}', '{"told":1,"halted":"x","notices":[{"kind":"other","text":"a","at":1},{"kind":"closing","text":1,"at":1}]}']) expect(setUp({}, memoryOf({ 'erd:site': broken })).status.shown()).toMatchObject({ before: null, notices: [] });
  });

  test('端末の時計が戻って、覚えが先の時刻になったとき：1日より離れていれば、事故は出さない', () => {
    const notices = [{ kind: 'accident', text: '直しています', at: 1 }, { kind: 'closing', text: '終わります', at: 2 }];
    const kept = (told: number) => setUp({}, memoryOf({ 'erd:site': JSON.stringify({ told, halted: null, notices }) })).status.shown().notices;
    expect(kept(Date.now() + 23 * 60 * MINUTE)).toEqual(notices);
    expect(kept(Date.now() + 25 * 60 * MINUTE)).toEqual([notices[1]]);
  });

  test('止まっているかを読めない答えでは、覚えを書き替えない。読めたら、書き替える', async () => {
    const memory = memoryOf();
    await setUp({ health: healthy({ site: true }) }, memory).status.askHealth();
    const later = setUp({ health: healthy({}, { stopped: null }) }, memory);
    await later.status.askHealth();
    expect(later.status.shown()).toMatchObject({ halted: null, before: 'site', stops: 'unknown' });
    expect(setUp({}, memory).status.shown().before).toBe('site');
    later.answers.health = healthy();
    await later.status.askHealth();
    later.answers.health = healthy({}, { stopped: null });
    await later.status.askHealth(); // 読めたあとは、前の答えのまま
    expect(setUp({}, memory).status.shown().before).toBeNull();
    const cut = memoryOf({ 'erd:site': '{"told":1,"notices":[],"halted":"site"}' });
    await setUp({ health: healthy({}, { stopped: null, halt: { all: true, site: false, features: [] } }) }, cut).status.askHealth();
    expect(setUp({}, cut).status.shown().before).toBe('all'); // 切り替えの分は、読めている
  });

  test('はじめの答えが来ないとき：待つのは、長くて10秒。あとから来た答えも、使う', async () => {
    const { status, held } = setUp({ health: healthy({ site: true }) });
    let answer = () => {};
    held.set('health', new Promise((done) => (answer = done)));
    void status.askHealth();
    await vi.advanceTimersByTimeAsync(9999);
    expect(status.shown().stops).toBe('asking');
    await vi.advanceTimersByTimeAsync(1);
    expect(status.shown()).toMatchObject({ stops: 'unknown', halted: null });
    answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown()).toMatchObject({ stops: 'known', halted: 'site' });
  });

  test('答えが来ないまま止まっても、聞き続ける。待つ限りを過ぎたら、押して聞き直せる', async () => {
    const { status, held, answers, count } = setUp();
    held.set('health', new Promise(() => {}));
    void status.askHealth();
    await vi.advanceTimersByTimeAsync(10 * MINUTE + 9_999);
    expect(count('health')).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(count('health'), '待つ限りから、10分').toBe(2);
    held.clear();
    answers.health = healthy({ site: true });
    void status.askHealth();
    expect(count('health'), '待っているあいだは、もう1つ送らない').toBe(2);
    await vi.advanceTimersByTimeAsync(10_000);
    await status.askHealth();
    expect([count('health'), status.shown().halted]).toEqual([3, 'site']);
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

  test('止めているあいだは、5分ごとに聞き、戻ったら、ふだんの10分に', async () => {
    const { status, answers, count } = setUp({ health: healthy({ site: true }) });
    await status.askHealth();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(count('health')).toBe(2);
    answers.health = healthy();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect([count('health'), status.shown().halted]).toEqual([3, null]);
    await vi.advanceTimersByTimeAsync(9 * MINUTE);
    expect(count('health')).toBe(3);
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(count('health')).toBe(4);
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

  const full = (retryAfter: string | null) => async () => new Response('{"error":"busy"}', { status: 429, headers: retryAfter === null ? {} : { 'retry-after': retryAfter } });
  const ALL = ['shown', 'login', 'sync', 'submit', 'ai'];

  test('共有のデータの、その日の枠が尽きたとき：サーバーが答えても、枠が戻るまで、混んでいる。止まるのは、全部', async () => {
    const { status } = setUp({ health: healthy({}, { stopped: null, notices: null }) });
    const at = Date.now();
    await status.listening(full('7200'))('/api/records/send');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy).toEqual({ at, back: at + 120 * MINUTE, parts: ALL });
    await vi.advanceTimersByTimeAsync(115 * MINUTE);
    expect(status.shown().busy).toEqual({ at: Date.now(), back: at + 120 * MINUTE, parts: ALL }); // 聞き直すたびに、見た時刻が進む（日付をまたぐと、「あすの」が外れる）
    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    expect(status.shown().busy).toBeNull();
  });

  test.each([
    ['/api/sync/push', ['sync']],
    ['https://site.test/api/login/discord', ['login']],
    ['/api/records/shown?after=1', ['shown']],
    ['/api/records/send', ['submit']],
    ['/api/catalog', null],
  ])('止めている物を読めるのに、断られた：止まっているのは、その使い道だけ（%s）', async (path, parts) => {
    const { status } = setUp();
    const send = status.listening(full('7200'));
    for (const input of [path, new URL(path, 'https://site.test'), new Request(new URL(path, 'https://site.test'))]) await send(input);
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy?.parts ?? null).toEqual(parts);
  });

  test('断られた使い道は、足していく。枠が戻ったら、はじめから', async () => {
    const { status } = setUp();
    await status.listening(full('7200'))('/api/sync');
    await status.listening(full('7200'))('/api/login/discord');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy?.parts).toEqual(['login', 'sync']);
    await vi.advanceTimersByTimeAsync(130 * MINUTE);
    expect(status.shown().busy).toBeNull();
    await status.listening(full('7200'))('/api/records/send');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy?.parts).toEqual(['submit']);
  });

  test('時刻を言わずに断られても、サーバーがすぐに答えたら、混んでいることにしない', async () => {
    const { status } = setUp();
    await status.listening(full(null))('/api/sync');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy).toBeNull();
  });

  test.each([
    ['つながらない', null],
    ['その人の要求が、続きすぎた', { status: 429, body: { error: 'busy' }, retryAfter: 60 }],
  ])('混んでいるあいだに、答えが読めなくなっても、見た時刻は進む。戻る見込みを過ぎたら、下げる（%s）', async (_, answer) => {
    const { status, answers } = setUp();
    const back = Date.now() + 120 * MINUTE;
    await status.listening(full('7200'))('/api/sync');
    await vi.advanceTimersByTimeAsync(0);
    answers.health = answer;
    await vi.advanceTimersByTimeAsync(115 * MINUTE);
    expect(status.shown().busy).toEqual({ at: Date.now(), back, parts: ['sync'] });
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(status.shown().busy).toBeNull();
  });

  test('その人の要求が、続きすぎただけなら、混んでいることにしない', async () => {
    const { status } = setUp();
    await status.listening(full('60'))('/api/records');
    await vi.advanceTimersByTimeAsync(0);
    expect(status.shown().busy).toBeNull();
  });

  test('サーバーそのものが、枠を使い切ったとき（待ち時間は、言われない）：止まるのは全部、戻るのは、次の UTC 0時', async () => {
    const { status, answers } = setUp({ health: { status: 429 } });
    await status.askHealth();
    expect(status.shown().busy).toEqual({ at: Date.now(), back: Math.ceil(Date.now() / 86_400_000) * 86_400_000, parts: ALL });
    answers.health = healthy();
    await vi.advanceTimersByTimeAsync(5 * MINUTE);
    expect(status.shown().busy).toBeNull();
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
