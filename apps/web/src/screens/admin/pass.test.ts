import { ACCOUNT_HEADER, REFUSALS, type RefusalCode } from '@eliterundb/api-contract';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { createApiClient } from '../../api/client.ts';
import { bytes, type Caller, type CheckWhy, KEEP, Pass, text } from './pass.ts';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const json = (status: number, body: unknown, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
const refused = (code: RefusalCode) => json(REFUSALS[code], { error: code });
const BEGUN = { challenge: text(Uint8Array.of(1, 2, 251, 255).buffer), rpId: 'localhost', credentialIds: ['_-8'], userVerification: 'required', timeoutMs: 300_000 };
const MADE = { rawId: Uint8Array.of(255, 239).buffer, response: { clientDataJSON: Uint8Array.of(1).buffer, authenticatorData: Uint8Array.of(2).buffer, signature: Uint8Array.of(3).buffer } } as unknown as Credential;

/** answers：道の終わりの語 → 答え。無ければ、うまくいった答え。 */
function rig(answers: Record<string, () => Response | Promise<Response>> = {}) {
  const sent: { to: string; body: unknown; who: string | null }[] = [];
  const fine: typeof answers = { challenge: () => json(200, BEGUN), verify: () => json(200, { until: 1 }), leave: () => json(200, {}) };
  const client = createApiClient({
    baseUrl: 'https://site.test',
    fetch: async (input, init) => {
      const request = new Request(input, init);
      const to = request.url.split('/').at(-1) ?? '';
      const typed = await request.text();
      sent.push({ to, body: typed === '' ? null : JSON.parse(typed), who: request.headers.get(ACCOUNT_HEADER) });
      const answer = answers[to] ?? fine[to];
      if (!answer) throw new Error(`知らない道：${to}`);
      return answer();
    },
  });
  const device = { able: vi.fn(() => true), get: vi.fn<(options: CredentialRequestOptions) => Promise<Credential | null>>(async () => MADE), now: () => Date.now() };
  const pass = new Pass(device);
  const caller = (id = 'a1'): Caller => ({ client, headers: { [ACCOUNT_HEADER]: id } });
  return { pass, device, sent, caller, to: () => sent.map((one) => one.to) };
}
const OK = { type: 'ok', body: {} } as const;
const NEEDED = { type: 'refused', code: 'passkey-needed' } as const;

test('答えから、確かめが要るかを読む：押した操作だけが、閉じた窓を、また開く', () => {
  const { pass } = rig();
  pass.heard(OK, pass.shown());
  expect(pass.shown()).toMatchObject({ at: 'open', turn: 0 });
  const before = pass.shown();
  pass.heard(NEEDED, pass.shown());
  expect(pass.shown()).toMatchObject({ at: 'needed', acted: false, put: false });
  pass.put(true);
  pass.heard(NEEDED, pass.shown()); // 読みに行っただけ
  expect(pass.shown()).toMatchObject({ acted: false, put: true });
  pass.heard(NEEDED, pass.shown(), true);
  pass.heard(NEEDED, pass.shown());
  expect(pass.shown()).toMatchObject({ acted: true, put: false });
  pass.heard({ type: 'offline' }, pass.shown());
  expect(pass.shown().at).toBe('needed');
  pass.heard(OK, pass.shown()); // ほかのタブで確かめた
  expect(pass.shown()).toMatchObject({ at: 'open', acted: false, turn: 1 });
  pass.heard(NEEDED, before); // 確かめる前に送った分
  expect(pass.shown().at).toBe('open');
});

test('断られる前に送った分の、よい答えが、あとから届いても、窓は閉じない。そのあとに送った分なら、閉じる', () => {
  const { pass } = rig();
  pass.heard(OK, pass.shown());
  const before = pass.shown();
  pass.heard(NEEDED, before); // 切れた
  pass.put(true);
  pass.heard(OK, before); // 切れる前に、サーバーが受けた分
  expect(pass.shown()).toMatchObject({ at: 'needed', put: true, turn: 0 });
  pass.heard(OK, pass.shown()); // ほかのタブで確かめた
  expect(pass.shown()).toMatchObject({ at: 'open', put: false, turn: 1 });
});

test('確かめる：もらった挑戦を端末に渡し、答えを4つの字にして送る', async () => {
  const { pass, device, sent, caller } = rig();
  pass.heard(NEEDED, pass.shown());
  expect(await pass.check(caller())).toBeNull();
  expect(pass.shown()).toMatchObject({ at: 'open', turn: 1 });
  const { publicKey } = device.get.mock.calls[0]?.[0] ?? {};
  expect(publicKey).toMatchObject({ challenge: Uint8Array.of(1, 2, 251, 255), rpId: 'localhost', allowCredentials: [{ type: 'public-key', id: Uint8Array.of(255, 239) }], userVerification: 'required', timeout: 300_000 });
  expect(sent).toEqual([
    { to: 'challenge', body: null, who: 'a1' },
    { to: 'verify', body: { id: '_-8', clientDataJSON: 'AQ', authenticatorData: 'Ag', signature: 'Aw' }, who: 'a1' },
  ]);
  expect(text(bytes('AQL7_w').buffer)).toBe('AQL7_w');
});

test('済まなかった訳', async () => {
  const fails = (name: string) => () => Promise.reject(Object.assign(new Error(), { name }));
  const table: [CheckWhy, (all: ReturnType<typeof rig>) => void, Parameters<typeof rig>[0]?][] = [
    ['undone', ({ device }) => device.get.mockImplementation(fails('NotAllowedError'))],
    ['undone', ({ device }) => device.get.mockResolvedValue(null)],
    ['place', ({ device }) => device.get.mockImplementation(fails('SecurityError'))],
    ['browser', ({ device }) => device.able.mockReturnValue(false)],
    ['wrong', () => {}, { verify: () => refused('passkey-needed') }],
    [{ type: 'refused', code: 'not-admin' }, () => {}, { challenge: () => refused('not-admin') }],
    [{ type: 'busy', retryAfterMs: 60_000 }, () => {}, { challenge: () => json(429, {}, { 'retry-after': '60' }) }],
    [{ type: 'offline' }, () => {}, { verify: () => Promise.reject(new TypeError()) }],
  ];
  for (const [why, before, answers] of table) {
    const all = rig(answers);
    all.pass.heard(NEEDED, all.pass.shown());
    before(all);
    expect(await all.pass.check(all.caller())).toEqual(why);
    expect(all.pass.shown()).toMatchObject({ at: 'needed', turn: 0 });
  }
});

test('使わなかった挑戦は、期限の手前まで、また使う。送った挑戦は、合わなくても、もう使わない', async () => {
  const { pass, device, caller, to } = rig({ verify: () => refused('passkey-needed') });
  device.get.mockResolvedValueOnce(null).mockResolvedValueOnce(null);
  await pass.check(caller());
  vi.setSystemTime(Date.now() + KEEP);
  await pass.check(caller());
  expect(to()).toEqual(['challenge']);
  vi.setSystemTime(Date.now() + 1);
  await pass.check(caller());
  await pass.check(caller());
  expect(to()).toEqual(['challenge', 'challenge', 'verify', 'challenge', 'verify']);
});

test('窓を閉じたら、端末への頼みをやめ、あとから来た答えも送らない', async () => {
  const { pass, device, caller, to } = rig();
  let give: (made: Credential) => void = () => {};
  device.get.mockImplementation(() => new Promise((done) => (give = done)));
  pass.heard(NEEDED, pass.shown());
  const going = pass.check(caller());
  await vi.waitFor(() => expect(device.get).toHaveBeenCalled());
  pass.put(true);
  expect(device.get.mock.calls[0]?.[0].signal?.aborted).toBe(true);
  expect(await going).toBeNull();
  give(MADE);
  await vi.runAllTimersAsync();
  expect(to()).toEqual(['challenge']);
  expect(pass.shown()).toMatchObject({ at: 'needed', put: true });
});

test('出たら、確かめを消してもらう。飛んでいるあいだに入り直したら、済むのを待つ', async () => {
  let answer: (response: Response) => void = () => {};
  const { pass, caller, to } = rig({ leave: () => new Promise((done) => (answer = done)) });
  pass.entered(caller());
  pass.heard(OK, pass.shown());
  pass.left(caller());
  await vi.advanceTimersByTimeAsync(1);
  expect(to()).toEqual(['leave']);
  expect(pass.shown().at).toBe('unknown');
  pass.entered(caller());
  const waited = vi.fn();
  void pass.quiet().then(waited);
  const checking = pass.check(caller());
  await vi.advanceTimersByTimeAsync(100);
  expect([waited.mock.calls.length, to().length]).toEqual([0, 1]);
  answer(json(200, {}));
  await checking;
  expect(waited).toHaveBeenCalled();
  expect(to()).toEqual(['leave', 'challenge', 'verify']);
});

test('出たときに消してもらうのは、効いている確かめだけ。送っている途中の分は、答えを待って消す', async () => {
  const none = rig();
  none.pass.heard(NEEDED, none.pass.shown());
  none.pass.left(none.caller());
  const out = rig();
  out.pass.heard(OK, out.pass.shown());
  out.pass.left(null); // もう、ログインしていない
  let answer: (response: Response) => void = () => {};
  const late = rig({ verify: () => new Promise((done) => (answer = done)) });
  const checking = late.pass.check(late.caller());
  await vi.waitFor(() => expect(late.to()).toEqual(['challenge', 'verify']));
  late.pass.left(late.caller());
  await vi.advanceTimersByTimeAsync(1);
  answer(json(200, { until: 1 }));
  await checking;
  await vi.runAllTimersAsync();
  expect([none.to(), out.to(), late.to()]).toEqual([[], [], ['challenge', 'verify', 'leave']]);
  expect(late.pass.shown().at).toBe('unknown');
});

test('同じ人が、すぐ入り直したら、出なかったことにする。別の人なら、前の人の今と挑戦を、すぐ捨てる', async () => {
  const { pass, device, caller, to } = rig();
  pass.entered(caller());
  device.get.mockResolvedValueOnce(null);
  await pass.check(caller());
  pass.heard(OK, pass.shown());
  const { turn } = pass.shown();
  pass.left(caller());
  pass.entered(caller());
  await vi.runAllTimersAsync();
  expect(pass.shown()).toMatchObject({ at: 'open', turn });
  pass.left(null);
  pass.entered(caller('b1'));
  expect(pass.shown()).toMatchObject({ at: 'unknown', turn: turn + 1 });
  await vi.runAllTimersAsync();
  await pass.check(caller('b1'));
  expect(to()).toEqual(['challenge', 'challenge', 'verify']);
  // 確かめを通していない人が出ても、消してもらう物は無い。
  pass.left(null);
  pass.entered(caller('c1'));
  pass.left(caller('c1'));
  await vi.runAllTimersAsync();
  expect(to()).toHaveLength(3);
});

test('頭より先に出た画面が読んだ分は、頭が入っても、捨てない。前にいた人の確かめは、数えない', async () => {
  const { pass, caller, to } = rig();
  pass.heard(NEEDED, pass.shown());
  pass.entered(caller());
  expect(pass.shown()).toMatchObject({ at: 'needed', turn: 0 });
  await pass.check(caller());
  pass.left(null);
  await vi.runAllTimersAsync();
  const { turn } = pass.shown();
  pass.heard(NEEDED, pass.shown());
  pass.entered(caller('b1'));
  expect(pass.shown()).toMatchObject({ at: 'needed', turn });
  pass.left(caller('b1'));
  await vi.runAllTimersAsync();
  expect(to()).toEqual(['challenge', 'verify']);
  // 読んで通っていたなら、出るときに、消してもらう。
  pass.heard(OK, pass.shown());
  pass.entered(caller('b1'));
  pass.left(caller('b1'));
  await vi.runAllTimersAsync();
  expect(to()).toEqual(['challenge', 'verify', 'leave']);
});

test('人が替わったあとに、前の人の確かめの答えが届いても、次の人の今にしない', async () => {
  let answer: (response: Response) => void = () => {};
  const { pass, caller, to } = rig({ verify: () => new Promise((done) => (answer = done)) });
  pass.entered(caller());
  const checking = pass.check(caller());
  await vi.waitFor(() => expect(to()).toEqual(['challenge', 'verify']));
  pass.left(null);
  pass.entered(caller('b1'));
  answer(json(200, { until: 1 }));
  expect(await checking).toBeNull();
  expect(pass.shown().at).toBe('unknown');
});

test('出たことを伝えるのを待つあいだに、やめたら、挑戦も、もらいに行かない', async () => {
  const { pass, caller, to } = rig({ leave: () => new Promise(() => {}) });
  pass.entered(caller());
  pass.heard(OK, pass.shown());
  pass.left(caller());
  await vi.advanceTimersByTimeAsync(0);
  const checking = pass.check(caller());
  pass.put(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(await checking).toBeNull();
  expect(to()).toEqual(['leave']);
});

test('ページから出たら、今と挑戦を捨てる。生き返っても、聞き直すまで、見せない', async () => {
  const { pass, device, caller, to } = rig();
  device.get.mockResolvedValueOnce(null);
  await pass.check(caller());
  pass.heard(OK, pass.shown());
  pass.hide();
  expect(pass.shown()).toMatchObject({ at: 'unknown', away: true, turn: 1 });
  pass.back();
  expect(pass.shown().away).toBe(false);
  await pass.check(caller());
  expect(to()).toEqual(['challenge', 'challenge', 'verify']);
});
