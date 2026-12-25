import { edit, erase, incoming, type MemoryDevice, newMemoryDevice, outgoing, SYNC_KINDS, syncResponseSchema } from '@eliterundb/sync';
import { createExecutionContext, runInDurableObject } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { CopyLook, CopyRestored, CopyRestoreRefused } from './admin/copies.ts';
import type { Bindings } from './api.ts';
import { RUNNING } from './fake-stops.ts';
import entrypoint from './index.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { handedToken } from './login/fake-admin.ts';
import { SESSION_COOKIE, startSession } from './login/session.ts';
import { CutLog } from './recovery/cut-log.ts';
import { mustNote } from './recovery/cuts.ts';
import { forgetCuts } from './recovery/fake-cuts.ts';
import { shared, type SharedDb } from './shared/db.ts';
import { ERASE_WAIT_MS } from './user/erasure.ts';
import { timeMachine } from './user/fake-rewind.ts';
import { REWIND_MAX_MS } from './user/rewind.ts';
import type { UserStores } from './user/stores.ts';

// 利用者1人分の写しを、前の時点に戻す道（POST /api/admin/sync/copy/look・…/restore。DK-0094）を、Worker の入口（index.ts）から呼ぶ。
// はじめの試験は、練習の通し：手順の文書のとおりの順に、道だけを呼んで、終わりまで通す。
// 作り物なのは、事業者の2つの口（user/fake-rewind.ts）と、認証器と、時計だけ。入れ物が起き直すこと・同期の規則（端末の側も）は、本物。
// 管理者でない人・ほかの出どころからの要求が、断られることは、api-admin.test.ts。入れ物の中の、途中で落ちたときは、user/rewind.test.ts。

const db: SharedDb = workerEnv.DB;
const EPOCH = '2026-01-01';
const ADMIN_ID = '500000000000000001';
const HERE = 'http://localhost';
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const HOUR = 60 * 60 * 1000;
const START = 4_000_000_000_000;
const LOOK = '/api/admin/sync/copy/look';
const RESTORE = '/api/admin/sync/copy/restore';
const RELEASE = '/api/admin/sync/release';

let key: FakeAuthenticator;
let now = START;
let machine: ReturnType<typeof timeMachine>;
let run = 0;
const ids = { admin: '', one: '', two: '' };
let tokens = { admin: '', one: '' };

const storeOf = (account: string) => workerEnv.USER.get(workerEnv.USER.idFromName(account));
/** 前の時点に戻す口の前に、事業者の2つの口を、差し替える、入れ物の束。 */
const USER: UserStores = {
  idFromName: (name) => workerEnv.USER.idFromName(name),
  get: (id) => {
    const stub = workerEnv.USER.get(id);
    return new Proxy(stub, {
      get: (target, name) =>
        name === 'rewindCopy'
          ? async (...args: Parameters<typeof stub.rewindCopy>) => {
              await machine.fit(target);
              return await target.rewindCopy(...args);
            }
          : (Reflect.get(target, name) as unknown),
    });
  },
};
const envOf = (rest: Bindings = {}): Bindings => ({ DB: db, SESSION_EPOCH: EPOCH, ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: key.setting, USER, CUTS: workerEnv.CUTS, ...rest });
const post = (token: string, path: string, body: unknown, env = envOf()) =>
  entrypoint.fetch(new Request(`${HERE}${path}`, { method: 'POST', headers: { ...OWN, cookie: `${SESSION_COOKIE}=${token}` }, body: JSON.stringify(body) }) as Parameters<typeof entrypoint.fetch>[0], env, createExecutionContext());
async function ok<T>(answer: Promise<Response>): Promise<T> {
  const res = await answer;
  const text = await res.text();
  expect([res.status, res.status === 200 ? '' : text]).toStrictEqual([200, '']);
  return JSON.parse(text) as T;
}
/** 管理者として、道を呼ぶ（パスキーの確かめは、30 分で切れるので、そのたびに、通す）。 */
async function admin(path: string, body: unknown, env = envOf()): Promise<Response> {
  tokens.admin = await startSession(db, ids.admin, EPOCH, now);
  const { challenge, rpId } = await ok<{ challenge: string; rpId: string }>(post(tokens.admin, '/api/admin/passkey/challenge', '', env));
  const res = await post(tokens.admin, '/api/admin/passkey/verify', await key.answer({ challenge, origin: HERE, rpId }), env);
  expect(res.status).toBe(200);
  tokens.admin = handedToken(res);
  return post(tokens.admin, path, body, env);
}
const look = async (accountId = ids.one) => (await ok<{ copy: CopyLook | null }>(admin(LOOK, { accountId }))).copy;
const restore = async (target: { to: number } | { undo: number }, accountId = ids.one) => (await ok<{ restored: CopyRestored | CopyRestoreRefused | null }>(admin(RESTORE, { accountId, ...target }))).restored;
async function restored(target: { to: number } | { undo: number }): Promise<CopyRestored> {
  const answer = await restore(target);
  if (answer === null || 'refused' in answer) throw new Error(`refused: ${JSON.stringify(answer)}`);
  return answer;
}
const release = () => ok(admin(RELEASE, { accountId: ids.one }));

/** 本人の端末で、送るものも、受け取るものも、無くなるまで、同期の受け口と往復する。断られたら、その名前。 */
async function sync(device: MemoryDevice): Promise<MemoryDevice | string> {
  let at = device;
  for (let turn = 0; turn < 20; turn += 1) {
    const out = outgoing(SYNC_KINDS, at);
    const res = await post(tokens.one, '/api/sync', out.request);
    if (res.status !== 200) return ((await res.json()) as { error: string }).error;
    const response = syncResponseSchema.parse(await res.json());
    at = incoming(SYNC_KINDS, out.device, out.request, response);
    if (response.status === 'ok' && !response.more && [...at.items.values()].every((item) => item.dirty.length === 0)) return at;
  }
  throw new Error('did not settle');
}
async function synced(device: MemoryDevice): Promise<MemoryDevice> {
  const after = await sync(device);
  if (typeof after === 'string') throw new Error(`refused: ${after}`);
  return after;
}
const link = (device: string) => ok(post(tokens.one, '/api/sync/devices/link', { device }));
const R = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const put = (device: MemoryDevice, n: number, name: string) => edit(SYNC_KINDS, device, 'route', R(n), { id: R(n), name, currentVersion: R(n), createdAt: 1_800_000_000_000 });
const titles = (device: MemoryDevice) => Object.fromEntries([...device.items.values()].filter((item) => item.value !== null).map((item) => [item.id, item.value?.['name']]));
/** 時計を進める（本人のログインも、その時刻で、作り直す）。 */
async function pass(ms: number): Promise<void> {
  now += ms;
  tokens.one = await startSession(db, ids.one, EPOCH, now);
}
const actions = async () => (await db.prepare(`SELECT action, account_id FROM admin_log ORDER BY id`).all<{ action: string; account_id: string }>()).results.map((row) => [row.action, row.account_id]);

beforeAll(async () => {
  await shared.check({ DB: db });
  key = await fakeAuthenticator('es256');
});
beforeEach(async () => {
  run += 1;
  now = START;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  machine = timeMachine();
  for (const name of ['admin', 'one', 'two'] as const) ids[name] = `acc-rewind-${run}-${name}`;
  for (const table of ['accounts', 'admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await db
    .prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, NULL), (?, '500000000000000002', ?, ?), (?, '500000000000000003', ?, ?)`)
    .bind(ids.admin, ADMIN_ID, now, ids.one, now, now, ids.two, now, now)
    .run();
  tokens.one = await startSession(db, ids.one, EPOCH, now);
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.reject(new Error('the tests do not reach the network')));
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** 端末2台で、1日使って、こわれた（画面のまちがいで、消えて、書き換わった）人。`good`：こわれる前の時刻。 */
async function damaged() {
  for (const device of ['phone', 'desk']) await link(device);
  let phone = await synced(put(put(newMemoryDevice('phone'), 1, '周回'), 2, '予備'));
  let desk = await synced(newMemoryDevice('desk'));
  await machine.keep(storeOf(ids.one), now);
  const good = now + 1;
  await pass(24 * HOUR);
  phone = await synced(erase(put(phone, 1, 'こわれた'), 'route', R(2)));
  desk = await synced(desk);
  await machine.keep(storeOf(ids.one), now);
  await pass(HOUR);
  return { phone, desk, good };
}

describe('練習の通し', () => {
  test('端末を失った人の写しを、こわれる前に戻す：見る → 戻す → 数を見る → 選び直す → 新しい端末をつなぐ → 止めを外す → 届く', async () => {
    const { phone, desk, good } = await damaged();
    // 段：見る。
    const first = await look();
    expect(first).toMatchObject({ shape: { whole: true, kinds: { route: { live: 1, gone: 1, odd: 0 } }, stray: 0, changedAt: START + 24 * HOUR }, devices: 2, erasing: null, heldSince: null, broken: false, last: null, restores: [], since: now - REWIND_MAX_MS + 1 });
    // 段：戻す。まず、行きすぎた時点（こわれたあと）を選んでしまった。
    const wrong = await restored({ to: now - 1 });
    expect(wrong).toMatchObject({ outcome: 'landed', state: { shape: { kinds: { route: { live: 1, gone: 1 } } }, devices: 0, heldSince: now } });
    // 数が、こわれたあとのままなので、選び直す（止めを外す前は、何度でも）。
    await pass(60_000);
    const right = await restored({ to: good });
    expect(right.state.shape.kinds).toStrictEqual({ route: { live: 2, gone: 0, odd: 0 } });
    expect((await look())?.restores).toStrictEqual([
      { at: right.at, to: good, outcome: 'landed', openedAt: null, undoable: true },
      { at: wrong.at, to: START + 25 * HOUR - 1, outcome: 'landed', openedAt: null, undoable: true },
    ]);
    // 段：本人が、新しい端末をつなぐ。止めを外すまでは、中身は、動かない。
    expect(await sync(phone)).toBe('unlinked');
    await link('new-phone');
    expect(await sync(newMemoryDevice('new-phone'))).toBe('sync-held');
    // 段：止めを外す。
    expect(await release()).toStrictEqual({ released: true });
    const fresh = await synced(newMemoryDevice('new-phone'));
    expect(titles(fresh)).toStrictEqual({ [R(1)]: '周回', [R(2)]: '予備' });
    // 外したあとは、その前の時点へも・戻す前へも、戻さない。
    const last = await look();
    expect(last?.restores.map((row) => [row.openedAt, row.undoable])).toStrictEqual([[now, false], [now, false]]);
    expect(last?.since).toBe(now + 1);
    await pass(HOUR);
    expect(await restore({ to: good })).toStrictEqual({ refused: 'discarded' });
    expect(await restore({ undo: right.at })).toStrictEqual({ refused: 'discarded' });
    // こわれた中身を持つ端末を、つなぐと、こわれた中身が、送り直される（手順が、つなぐ端末を選ばせる訳）。
    await link('desk');
    await synced(desk);
    expect(titles(await synced(fresh))).toStrictEqual({ [R(1)]: 'こわれた' });
    // 段ごとに、履歴に1行。
    expect(await actions()).toStrictEqual([...Array.from({ length: 2 }, () => ['copy-restore', ids.one]), ['sync-release', ids.one], ...Array.from({ length: 2 }, () => ['copy-restore', ids.one])]);
  });

  test('まちがいだったので、戻す前へ戻る：端末をつなぎ直して、止めを外せば、戻す前と同じ', async () => {
    const { phone, desk, good } = await damaged();
    const before = titles(phone);
    const { at } = await restored({ to: good });
    await pass(60_000);
    expect(await restored({ undo: at })).toMatchObject({ outcome: 'landed', state: { shape: { kinds: { route: { live: 1, gone: 1 } } } } });
    for (const device of ['phone', 'desk']) await link(device);
    expect(await release()).toStrictEqual({ released: true });
    expect(titles(await synced(phone))).toStrictEqual(before);
    expect(titles(await synced(desk))).toStrictEqual(before);
    expect(titles(await synced(phone))).toStrictEqual(before);
  });

  test('どの端末も、こわれた中身のとき：中身を消してからつなげば、戻した写しが入る。消さずにつなぐと、こわれた中身が勝ち、元の中身は、先に受け取っていた端末の、退避とごみ箱にだけ残る', async () => {
    const { phone, good } = await damaged();
    await restored({ to: good });
    // 中身を消した端末は、新しい名前の、空の端末と同じ（DK-0078）。
    await link('phone-again');
    await release();
    const again = await synced(newMemoryDevice('phone-again'));
    expect(titles(again)).toStrictEqual({ [R(1)]: '周回', [R(2)]: '予備' });
    // 消さずに、つないだ端末。
    await link('phone');
    const sent = await synced(phone);
    const after = await synced(again);
    const kept = (device: MemoryDevice) => device.effects.flatMap((one) => ('value' in one ? [[one.type, one.id, one.value['name']]] : []));
    expect([titles(sent), titles(after)]).toStrictEqual([{ [R(1)]: 'こわれた' }, { [R(1)]: 'こわれた' }]);
    // こわれた端末のほうには、増えない（あるのは、前に自分で消したときの、ごみ箱だけ）。先に受け取る端末が無ければ、元の中身は、どこにも残らない。
    expect(kept(sent)).toStrictEqual(kept(phone));
    expect(kept(after)).toStrictEqual([['trash', R(2), '予備'], ['stash', R(1), '周回']]);
  });

  test('戻った先が壊れていたら：broken。止めは、外れない（broken: true）。別の時点へ戻せば、外せる', async () => {
    const { good } = await damaged();
    const inside = (sql: string) => runInDurableObject(storeOf(ids.one), (_instance, state) => void state.storage.sql.exec(sql));
    await inside(`UPDATE sync_groups SET toc = '['`);
    await machine.keep(storeOf(ids.one), now);
    await pass(HOUR);
    expect(await restored({ to: now - 1 })).toMatchObject({ outcome: 'broken', state: { broken: true, shape: { whole: false } } });
    expect(await release()).toStrictEqual({ released: false, broken: true });
    expect(await restored({ to: good })).toMatchObject({ outcome: 'landed', state: { broken: false } });
    expect(await release()).toStrictEqual({ released: true });
  });
});

describe('記録の入れ物と、合わせる', () => {
  test('戻す前の印を残せずに落ちた復元は、戻す前へ戻れない（undoable が false。頼めば、gone）', async () => {
    const { good } = await damaged();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    machine.faults.ask = 'lost';
    const { at } = await restored({ to: good });
    expect((await look())?.restores).toStrictEqual([{ at, to: good, outcome: 'landed', openedAt: null, undoable: false }]);
    await pass(1000);
    expect(await restore({ undo: at })).toStrictEqual({ refused: 'gone' });
  });

  test('記録の入れ物に書けずに、戻らなかったとき：failed（前の復元の結果を、今の結果として、返さない）', async () => {
    const { good } = await damaged();
    const first = await restored({ to: good });
    await pass(60_000);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const starting = vi.spyOn(CutLog.prototype, 'startCopyRestore').mockImplementation(() => {
      throw new Error('down');
    });
    const res = await admin(RESTORE, { accountId: ids.one, undo: first.at });
    expect([res.status, await res.json()]).toStrictEqual([500, { error: 'failed' }]);
    starting.mockRestore();
    expect(await look()).toMatchObject({ last: { at: first.at, outcome: 'landed' }, shape: { kinds: { route: { live: 2, gone: 0 } } } });
    expect(await restored({ undo: first.at })).toMatchObject({ outcome: 'landed', state: { shape: { kinds: { route: { live: 1, gone: 1 } } } } });
  });

  test('写しを消すと決めた記録で断るのは、その人の、その記録だけ（ほかの人の分・ほかの種類は、見ない）', async () => {
    const { good } = await damaged();
    const cut = (kind: 'revoke' | 'copy-erase', id: string) => ({ kind, id, at: now, until: null });
    await mustNote(envOf(), [cut('revoke', ids.one), cut('copy-erase', ids.two)]);
    expect((await look())?.since).toBe(now - REWIND_MAX_MS + 1);
    expect(await restored({ to: good })).toMatchObject({ outcome: 'landed' });
    await mustNote(envOf(), [cut('copy-erase', ids.one)]);
    expect((await look())?.since).toBe(now + 1);
    await pass(1000);
    expect(await restore({ to: good })).toStrictEqual({ refused: 'erased' });
  });
});

describe('断る', () => {
  test('時刻が先・古すぎる（time）・退会の予約（withdrawing）・共有のデータが戻ったまま（back）・失っている（lost）：履歴に入れず、入れ物に触らない', async () => {
    const { good } = await damaged();
    const [prepared, asked] = [vi.spyOn(machine, 'fit'), await look()];
    for (const to of [now, now + 1, now - REWIND_MAX_MS]) expect(await restore({ to }), String(to)).toStrictEqual({ refused: 'time' });
    expect(await restore({ undo: now - REWIND_MAX_MS })).toStrictEqual({ refused: 'time' });
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, NULL)`).bind(ids.one, now, now + HOUR).run();
    expect(await restore({ to: good })).toStrictEqual({ refused: 'withdrawing' });
    await db.prepare(`DELETE FROM withdrawals`).run();
    const cuts = workerEnv.CUTS.get(workerEnv.CUTS.idFromName('cuts'));
    await cuts.saw({ at: now, to: null, restoredAt: null }, true);
    expect(await restore({ to: good })).toStrictEqual({ refused: 'lost' });
    await db.prepare(`INSERT INTO pulse (id, at) VALUES (1, ?)`).bind(now - HOUR).run();
    expect(await restore({ to: good })).toStrictEqual({ refused: 'back' });
    expect(prepared).not.toHaveBeenCalled();
    expect(await actions()).toStrictEqual([]);
    expect(await look()).toStrictEqual(asked);
  });

  test('アカウントが無ければ、どちらも null で、入れ物を呼ばない。本文は、どちらか1つだけを受ける', async () => {
    expect(await look('acc-none')).toBeNull();
    expect(await restore({ to: now - 1 }, 'acc-none')).toBeNull();
    for (const body of [{ accountId: ids.one }, { accountId: ids.one, to: now - 1, undo: now - 1 }, { accountId: ids.one, to: 0 }, { accountId: ids.one, to: '1' }, { to: now - 1 }]) {
      expect((await admin(RESTORE, body)).status, JSON.stringify(body)).toBe(400);
    }
    expect(await actions()).toStrictEqual([]);
  });

  test('写しを消す予約がある（erasing）・消したあと、その前へ（erased）。消すと決めた時刻の記録だけがあって、入れ物が知らないときも、断る', async () => {
    const { good } = await damaged();
    await ok(admin('/api/admin/sync/copy/erase', { accountId: ids.one }));
    expect(await restore({ to: good })).toStrictEqual({ refused: 'erasing' });
    await pass(ERASE_WAIT_MS);
    expect(await restore({ to: good })).toStrictEqual({ refused: 'erased' });
    const seen = await look();
    expect([seen?.erasedAt, seen?.since]).toStrictEqual([now, now + 1]);
    // 入れ物の印だけを、失わせる（この版より前に消した入れ物と、同じ形）。記録の時刻が、残っている。
    await runInDurableObject(storeOf(ids.one), (_instance, state) => void state.storage.sql.exec(`DELETE FROM copy_erased`));
    expect(await restore({ to: good })).toStrictEqual({ refused: 'erased' });
    expect((await look())?.since).toBe(now - ERASE_WAIT_MS + 1);
  });
});

describe('落ちたとき・ほかの人', () => {
  test('時刻から引けない・頼みが通らない：500（履歴の行は残る）か stayed。どちらも、写しは変わらない。答えにも、記録にも、番号・中身は、出ない', async () => {
    const { phone, good } = await damaged();
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    machine.faults.lookup = 'fails';
    const res = await admin(RESTORE, { accountId: ids.one, to: good });
    expect([res.status, await res.text()]).toStrictEqual([500, '{"error":"failed"}']);
    expect(await actions()).toStrictEqual([['copy-restore', ids.one]]);
    delete machine.faults.lookup;
    machine.faults.ask = 'refused';
    expect(await restored({ to: good })).toMatchObject({ outcome: 'stayed', state: { devices: 2, heldSince: null } });
    // 戻らなかった分は、一覧に出ない。別の訳で、同期を止めて、外しても、戻せる範囲は、狭くならない。
    await ok(admin('/api/admin/sync/hold', { accountId: ids.one }));
    expect(await ok(admin('/api/admin/sync/release', { accountId: ids.one }))).toMatchObject({ released: true });
    expect(await look()).toMatchObject({ restores: [], since: now - REWIND_MAX_MS + 1 });
    expect(titles(await synced(phone))).toStrictEqual({ [R(1)]: 'こわれた' });
    expect(error).toHaveBeenCalled();
    expect(JSON.stringify(error.mock.calls)).not.toMatch(new RegExp(`${ids.one}|${String(storeOf(ids.one).id)}|周回|こわれた|mark-`));
    // 見る答えにも、事業者の印・端末の名前・中身は、出ない。
    delete machine.faults.ask;
    await restored({ to: good });
    expect(JSON.stringify(await look())).not.toMatch(/mark-|phone|desk|周回|予備/);
  });

  test('ほかの人の入れ物は、変わらない。サイトを止めていても、戻せる', async () => {
    const { good } = await damaged();
    await storeOf(ids.two).linkDevice('other', RUNNING);
    const before = await look(ids.two);
    const env = envOf({ HALT: 'site' });
    expect(await ok(admin(RESTORE, { accountId: ids.one, to: good }, env))).toMatchObject({ restored: { outcome: 'landed' } });
    expect(await look(ids.two)).toStrictEqual(before);
  });

  test('同時に2回呼んでも、行き着くのは、戻って、直した姿（片方は、落ちてもよい）', async () => {
    const { good } = await damaged();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await look();
    const statuses = (await Promise.all([1, 2].map(() => post(tokens.admin, RESTORE, { accountId: ids.one, to: good })))).map((res) => res.status);
    expect(statuses).toContain(200);
    expect(await look()).toMatchObject({ shape: { whole: true, kinds: { route: { live: 2, gone: 0 } } }, devices: 0, heldSince: now, last: { outcome: 'landed' } });
  });
});
