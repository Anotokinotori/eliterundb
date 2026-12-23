import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env as workerEnv } from 'cloudflare:workers';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import type { Bindings } from './api.ts';
import { QUIET_WATCH } from './catalog/fake-source.ts';
import entrypoint from './index.ts';
import { handedToken } from './login/fake-admin.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './login/fake-authenticator.ts';
import { type FakeDiscord, fakeDiscord } from './login/fake-discord.ts';
import { SESSION_COOKIE } from './login/session.ts';
import { emptyShared, forgetBackups } from './recovery/fake-backups.ts';
import { forgetCuts, restore, type Snapshot, snapshot } from './recovery/fake-cuts.ts';
import type { Look } from './recovery/restore.ts';
import type { SharedDb } from './shared/db.ts';

// 復元の練習（SEC-DEC-0014 の5。DK-0091）：手順の文書のとおりの順に、Worker の入口から、道だけを呼んで、終わりまで通す。
// ログインは、作り物の Discord と、作り物の認証器。時刻で動く処理は、1時間ごとに、入口から動かす（時計は、試験が進める）。
// 作り物なのは、事業者の巻き戻し（取っておいた中身に、入れ替える）と、データベースを失うこと（表を、全部消す）だけ。
// 事業者の側の操作（命令・画面）は、ここでは、試せない。

const db: SharedDb = workerEnv.DB;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = 1_800_000_000_000;
const HERE = 'http://localhost';
const KEY = 'entrance-key-for-the-tests';
const APP = { clientId: '100000000000071004', clientSecret: 'sample-app-secret-for-tests-71e4' };
const OWN = { origin: HERE, 'sec-fetch-site': 'same-origin', 'content-type': 'application/json' };
const FROM_DISCORD = { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' };
/** 試験の中の人。番号は、並びの順。 */
const PEOPLE = ['admin', 'stays', 'revoked', 'stopped', 'lifted', 'leaver', 'late-leaver', 'asked', 'new-in', 'new-ask', 'stranger'] as const;
type Person = (typeof PEOPLE)[number];
const discordId = (who: Person) => String(300_000_000_000_000_001n + BigInt(PEOPLE.indexOf(who)));

let key: FakeAuthenticator;
let discord: FakeDiscord;
let clock = START;
/** サイトを止める値（事業者の画面で、オーナーが入れるもの）。 */
let halt = '';
/** だれのクッキーか。 */
let cookies: Partial<Record<Person, string>> = {};
let ids: Partial<Record<Person, string>> = {};

const envOf = (): Bindings => ({
  DB: workerEnv.DB, USER: workerEnv.USER, CUTS: workerEnv.CUTS, BACKUPS: workerEnv.BACKUPS, ...QUIET_WATCH, SESSION_EPOCH: '2026-01-01', GATE_KEY: KEY, HALT: halt,
  DISCORD_CLIENT_ID: APP.clientId, DISCORD_CLIENT_SECRET: APP.clientSecret, ADMIN_DISCORD_ID: discordId('admin'), ADMIN_PASSKEYS: key.setting,
});
const call = (path: string, init: RequestInit = {}) => entrypoint.fetch(new Request(`${HERE}${path}`, init) as Parameters<typeof entrypoint.fetch>[0], envOf(), createExecutionContext());
/** その人として、道を呼ぶ（本文を渡せば POST）。 */
const ask = (who: Person | null, path: string, body?: unknown) =>
  call(path, body === undefined ? { headers: { cookie: who === null ? '' : (cookies[who] ?? '') } } : { method: 'POST', headers: { ...OWN, cookie: who === null ? '' : (cookies[who] ?? '') }, body: JSON.stringify(body) });
async function ok<T>(answer: Promise<Response>): Promise<T> {
  const res = await answer;
  const text = await res.text();
  expect([res.status, res.status === 200 ? '' : text]).toStrictEqual([200, '']);
  return JSON.parse(text) as T;
}
/** Discord でログインする。返すのは、画面に戻ったときの、結果の名前。 */
async function login(who: Person, gate?: string): Promise<string> {
  const begun = await call('/api/login/discord', { method: 'POST', headers: OWN, body: JSON.stringify(gate === undefined ? {} : { key: gate }) });
  const { url } = await ok<{ url: string }>(Promise.resolve(begun.clone()));
  const back = new URL(discord.approve(url, { id: discordId(who), username: who, discriminator: '0', global_name: null }));
  const done = await call(`${back.pathname}${back.search}`, { headers: { ...FROM_DISCORD, cookie: (begun.headers.get('set-cookie') ?? '').split(';')[0] ?? '' }, redirect: 'manual' });
  const session = done.headers.getSetCookie().map((cookie) => cookie.split(';')[0] ?? '').find((pair) => pair.includes('session') && !pair.endsWith('='));
  if (session !== undefined) cookies[who] = session;
  return new URL(done.headers.get('location') ?? '', HERE).searchParams.get('login') ?? '';
}
type Mine = { id: string; admitted: boolean; suspended: boolean; withdrawing: { dueAt: number } | null };
const mine = (who: Person) => ok<Mine>(ask(who, '/api/session'));
const admin = <T>(path: string, body: unknown = {}) => ok<T>(ask('admin', `/api/admin/${path}`, body));
const look = () => admin<Look>('recovery/look');

/** 手順の段：管理者として入る（ログインと、パスキーの確かめ）。 */
async function enterAsAdmin(gate?: string): Promise<void> {
  expect(await login('admin', gate)).toBe('signed-in');
  ids.admin = (await mine('admin')).id;
  const { challenge, rpId } = await admin<{ challenge: string; rpId: string }>('passkey/challenge');
  const res = await ask('admin', '/api/admin/passkey/verify', await key.answer({ challenge, origin: HERE, rpId }));
  expect(res.status).toBe(200);
  cookies.admin = `${SESSION_COOKIE}=${handedToken(res)}`;
}
/** 手順の段：サイトを止める・開ける。ヘルスの道の答えで、確かめる。 */
async function setHalt(value: string): Promise<void> {
  halt = value;
  expect(JSON.stringify(await ok(ask(null, '/api/health')))).toContain(value === '' ? '"status":"ok"' : value);
}
/** その時刻まで、1時間ごとに、時刻で動く処理を動かす。 */
async function until(time: number): Promise<void> {
  while (clock + HOUR <= time) {
    clock += HOUR;
    const ctx = createExecutionContext();
    await entrypoint.scheduled({} as never, envOf(), ctx);
    await waitOnExecutionContext(ctx);
  }
  clock = Math.max(clock, time);
}
/** 入室して、端末をつなぐ。 */
async function join(who: Person): Promise<void> {
  expect(await login(who, KEY)).toBe('signed-in');
  ids[who] = (await mine(who)).id;
  await admin('applications/grant', { accountId: ids[who] });
  await ok(ask(who, '/api/sync/devices/link', { device: `device-${who}` }));
}
const devices = async (who: Person) => (await ok<{ devices: { device: string }[] }>(ask(who, '/api/sync/devices'))).devices.length;

/** はじめの1日。1回めの写しと、退会を選んだ人。 */
async function firstDay(): Promise<void> {
  await enterAsAdmin(KEY);
  for (const who of ['stays', 'revoked', 'stopped', 'lifted', 'leaver', 'late-leaver'] as const) await join(who);
  expect(await login('asked', KEY)).toBe('signed-in');
  ids.asked = (await mine('asked')).id;
  await admin('suspensions/add', { discordId: discordId('lifted'), until: null });
  await ok(ask('leaver', '/api/withdrawal/request', {}));
  await until(START + DAY);
}
/** 戻す先より、あとのこと。7日めに、leaver が消える。 */
async function weekAfter(): Promise<void> {
  await enterAsAdmin();
  await admin('members/revoke', { accountId: ids.revoked });
  await admin('suspensions/add', { discordId: discordId('stopped'), until: null });
  await admin('suspensions/remove', { discordId: discordId('lifted') });
  await admin('applications/grant', { accountId: ids.asked });
  await join('new-in');
  expect(await login('new-ask', KEY)).toBe('signed-in');
  ids['new-ask'] = (await mine('new-ask')).id;
  await until(START + 6 * DAY);
  expect(await login('late-leaver')).toBe('signed-in');
  await ok(ask('late-leaver', '/api/withdrawal/request', {}));
  await until(START + 7 * DAY + 5 * HOUR);
  expect((await accounts())['leaver']).toBeUndefined();
}
/** だれが、入室しているか（共有のデータを、じかに読む）。 */
async function accounts(): Promise<Record<string, boolean>> {
  const { results } = await db.prepare(`SELECT id, admitted_at FROM accounts`).all<{ id: string; admitted_at: number | null }>();
  return Object.fromEntries(results.map((row) => [PEOPLE.find((who) => ids[who] === row.id) ?? row.id, row.admitted_at !== null]));
}

/** 戻し方。 */
type Way = (then: Snapshot) => Promise<void>;
/** 巻き戻す：支度 → 事業者の巻き戻し → 入り直す → 見る → 当て直す。 */
const rollback: Way = async (then) => {
  expect(await admin('recovery/prepare', { to: START + DAY + HOUR / 2 })).toStrictEqual({ prepared: { noted: true, before: clock } });
  await restore(db, then);
  cookies = {};
  clock += HOUR / 4;
  await ok(ask(null, '/api/health/data'));
  await enterAsAdmin();
  expect(await look()).toMatchObject({ halted: true, standing: 'back', pulseAt: START + DAY, differences: { takenAt: clock - HOUR / 4 } });
  expect(await admin('recovery/apply')).toMatchObject({ applied: { returned: 2, changed: { revoke: 1, suspend: 1, withdraw: 1, erase: 1 } } });
};
/** 写しから：一覧で、時刻を選ぶ → 戻す。 */
const fromCopy: Way = async () => {
  const { backups } = await look();
  const [first] = backups.filter(({ usable, discarded }) => usable && !discarded).slice(-1);
  expect(first).toMatchObject({ takenAt: START + HOUR, byHand: false });
  expect(await admin('recovery/restore', { takenAt: first?.takenAt })).toMatchObject({ restored: { leftOut: [], prepared: { noted: true, before: clock }, peopleFrom: clock, applied: { returned: 2 } } });
};
/** データベースを、丸ごと失った：空のデータベースに替える → 表を作らせる → 入口の鍵を出して、入る → 写しから戻す。 */
const fromNothing: Way = async () => {
  await emptyShared(db);
  cookies = {};
  expect(await ok(ask(null, '/api/health/data'))).toMatchObject({ status: 'ok' });
  expect(await login('stays', KEY)).toBe('maintenance');
  expect(await login('admin')).toBe('key-needed');
  await enterAsAdmin(KEY);
  expect(await look()).toMatchObject({ halted: true, standing: 'lost' });
  expect(await admin('recovery/apply', { anyway: true })).toStrictEqual({ applied: { refused: 'lost' } });
  const { backups } = await look();
  expect(await admin('recovery/restore', { takenAt: backups.at(-1)?.takenAt })).toMatchObject({ restored: { takenAt: START + HOUR, leftOut: [], prepared: null } });
};

beforeAll(async () => {
  key = await fakeAuthenticator('es256');
});

beforeEach(async () => {
  clock = START;
  halt = '';
  cookies = {};
  ids = {};
  discord = fakeDiscord(APP);
  vi.spyOn(Date, 'now').mockImplementation(() => clock);
  vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => discord.fetch(input as RequestInfo | URL, init));
  await emptyShared(db);
  await forgetCuts();
  await forgetBackups();
  await ok(ask(null, '/api/health/data'));
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('事故に気づいてから、サイトを開けて、ふだんに戻るまで', () => {
  test.each([
    ['巻き戻す', rollback],
    ['週ごとの写しから戻す', fromCopy],
    ['データベースを、丸ごと失ったあとに、写しから戻す', fromNothing],
  ])('%s', async (_name, way) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await firstDay();
    const then = await snapshot(db);
    await weekAfter();
    await setHalt('site');
    await enterAsAdmin();
    expect(await look()).toMatchObject({ halted: true, standing: 'level', restores: [] });
    await way(then);
    // 当て直すと、全員のログインが切れる。入り直して、開ける前に、見る。
    expect((await ask('admin', '/api/admin/recovery/look', {})).status).toBe(401);
    await enterAsAdmin();
    const seen = await look();
    expect(seen).toMatchObject({ halted: true, standing: 'level', restores: [{ opened: false }] });
    const numbers = (change: readonly { accountId: string | null; discordId: string | null }[] | undefined) => (change ?? []).map(({ discordId: number }) => PEOPLE.find((who) => discordId(who) === number) ?? 'unknown').sort();
    // 戻す前の、いちばん新しい写しとの違い：入室の許可が、無くなった人・止めたのを外したのに、また止まっている人。
    expect(numbers(seen.differences?.members.gone)).toStrictEqual(['asked', 'new-in']);
    expect(numbers(seen.differences?.suspensions.back)).toStrictEqual(['lifted']);
    // 違いを見て、直す。
    for (const { accountId } of seen.differences?.members.gone ?? []) expect(await admin('applications/grant', { accountId })).toStrictEqual({ granted: true });
    for (const { discordId: number } of seen.differences?.suspensions.back ?? []) expect(await admin('suspensions/remove', { discordId: number })).toStrictEqual({ lifted: true });
    // 開ける。
    await setHalt('');
    await until(clock + HOUR);
    await enterAsAdmin();
    expect(await look()).toMatchObject({ halted: false, standing: 'level', restores: [{ opened: true }], late: false });
    // 切った・止めた・消えた人は、戻っていない。退会を選んだ人は、予約のまま、まるまる 7 日ある。ほかの人は、同じ番号で、そのまま。
    expect(await accounts()).toStrictEqual({ admin: false, stays: true, revoked: false, stopped: true, lifted: true, 'late-leaver': true, asked: true, 'new-in': true, 'new-ask': false });
    for (const who of ['stays', 'revoked', 'stopped', 'lifted', 'late-leaver', 'asked', 'new-in', 'new-ask'] as const) {
      expect(await login(who), who).toBe('signed-in');
      const { id, admitted, suspended, withdrawing } = await mine(who);
      expect([id, admitted, suspended, withdrawing !== null], who).toStrictEqual([ids[who], !['revoked', 'new-ask'].includes(who), who === 'stopped', who === 'late-leaver']);
      if (withdrawing !== null) expect(withdrawing.dueAt).toBeGreaterThan(clock + 7 * DAY - 2 * HOUR);
    }
    expect(await login('leaver')).toBe('key-needed');
    // 端末のつながりは、残っている（利用者ごとの入れ物は、戻していない）。戻したあとに入った人も。
    for (const who of ['stays', 'lifted', 'new-in'] as const) expect(await devices(who), who).toBe(1);
    // そのあとの1週間も、ふだんどおり：失敗が無く、次の週の写しが取れ、退会を選んだ人が、7日たって、消える。
    await until(clock + 8 * DAY);
    await enterAsAdmin();
    const later = await look();
    expect([later.standing, later.late, (later.backups[0]?.takenAt ?? 0) > clock - 8 * DAY]).toStrictEqual(['level', false, true]);
    expect((await accounts())['late-leaver']).toBeUndefined();
    expect(error).not.toHaveBeenCalled();
  }, 60_000);

  test('続けて2度、戻す（2度めは、開けたあとの、別の事故）。1度めのあとに切った人も、前に切った人も、戻らない', async () => {
    await firstDay();
    const then = await snapshot(db);
    await weekAfter();
    await setHalt('site');
    await enterAsAdmin();
    await rollback(then);
    await setHalt('');
    await until(clock + HOUR);
    await enterAsAdmin();
    await admin('members/revoke', { accountId: ids.stays });
    const { taken } = await admin<{ taken: { takenAt: number } }>('recovery/take');
    expect(taken.takenAt).toBe(clock);
    await until(clock + DAY);
    await setHalt('site');
    await enterAsAdmin();
    // 1度めに捨てた期間の写しは、選べない。いちばん古い写しは、選べる。
    const { backups } = await look();
    expect(backups.map(({ discarded, usable }) => [discarded, usable])).toStrictEqual([[false, true], [true, true], [true, true], [false, true]]);
    for (const { takenAt } of backups.filter(({ discarded }) => discarded)) expect(await admin('recovery/restore', { takenAt, anyway: true })).toStrictEqual({ restored: { refused: 'discarded' } });
    await admin('recovery/restore', { takenAt: backups.at(-1)?.takenAt });
    await setHalt('');
    await until(clock + HOUR);
    await enterAsAdmin();
    expect(await accounts()).toStrictEqual({ admin: false, stays: false, revoked: false, stopped: true, lifted: true, 'late-leaver': true, asked: false, 'new-in': false, 'new-ask': false });
    // いちばん古い写しは、1度めの復元より前のもの：1度めの復元は、今の中身に、続いていない。
    expect((await look()).restores).toMatchObject([{ to: START + HOUR, opened: true }]);
  }, 60_000);
});
