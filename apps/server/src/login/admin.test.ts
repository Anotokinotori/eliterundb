import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, expectTypeOf, test } from 'vitest';
import { migrate, type SharedDb } from '../shared/db.ts';
import { type Admin, ADMIN_CHALLENGE_MS, ADMIN_CHECK_MS, type AdminLogin, adminOf, adminState, beginCheck, endCheck, finishCheck, isChecked, PASSED_LOGIN_MS, type PassedCheck } from './admin.ts';
import { type FakeAuthenticator, fakeAuthenticator } from './fake-authenticator.ts';
import { type AdminSession, endSession, isVerified, readAdminSession, readSession, SESSION_MS, startSession } from './session.ts';

// 管理者と、管理の確かめ（DK-0072）。共有のデータは、試験の実行環境の D1（手元の入れ物）。認証器は、作り物。

const db: SharedDb = env.DB;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const ADMIN_ID = '300000000000000001';
const OTHER_ID = '300000000000000002';
const HERE = { origin: 'https://app.example', rpId: 'app.example' };
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

const made: { one: FakeAuthenticator; two: FakeAuthenticator } = {} as never;
const tokens = { admin: '', other: '' };
type CheckRow = { session: string; challenge: string | null; challenge_expires_at: number | null; checked_until: number | null };
const checks = async () => (await db.prepare(`SELECT session, challenge, challenge_expires_at, checked_until FROM admin_checks ORDER BY session`).all<CheckRow>()).results;

beforeAll(async () => {
  await migrate(db);
  made.one = await fakeAuthenticator('es256');
  made.two = await fakeAuthenticator('rs256');
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', ?, ?, NULL), ('acc-other', ?, ?, ?)`).bind(ADMIN_ID, NOW, OTHER_ID, NOW, NOW).run();
  tokens.admin = await startSession(db, 'acc-admin', EPOCH, NOW);
  tokens.other = await startSession(db, 'acc-other', EPOCH, NOW);
});

const settings = () => ({ ADMIN_DISCORD_ID: ADMIN_ID, ADMIN_PASSKEYS: `${made.one.setting}\n${made.two.setting}` });

type LoginRow = { token_hash: string; account_id: string; epoch: string; created_at: number; expires_at: number };
const logins = async () => (await db.prepare(`SELECT token_hash, account_id, epoch, created_at, expires_at FROM sessions ORDER BY account_id, expires_at, token_hash`).all<LoginRow>()).results;
/** そのログインの立場（ログインしていなければ、`signed-out`）。 */
async function standingAt(token: string, now: number): Promise<string> {
  const seen = await readAdminSession(db, token, EPOCH, now);
  return seen === null ? 'signed-out' : adminOf(settings(), seen, now).standing;
}
/** パスキーの確かめを、最後まで通す（`now` に始めて、その 1 秒あとに、終わらせる）。 */
async function pass(token: string, now: number): Promise<PassedCheck> {
  const challenge = await beginCheck(db, await adminNow(now, token), now);
  const passed = await finishCheck(db, await adminNow(now + 1000, token), await made.one.answer({ challenge, ...HERE }), HERE, now + 1000);
  if (passed === null) throw new Error('not passed');
  return passed;
}

/** 今の、管理者のログイン（入口が、道に渡すもの）。 */
async function adminNow(now: number, token: string = tokens.admin): Promise<AdminLogin> {
  const seen = await readAdminSession(db, token, EPOCH, now);
  if (seen === null) throw new Error('not signed in');
  const { admin } = adminOf(settings(), seen, now);
  if (admin === null) throw new Error('not the admin');
  return admin;
}

describe('管理者の設定を読む（adminState）', () => {
  const ONE = `es256.${'c'.repeat(22)}.${'k'.repeat(120)}`;
  const TWO = `rs256.${'d'.repeat(1364)}.${'q'.repeat(1024)}`;

  test('管理者の、Discord の番号：数字 15〜20 桁（前後の空白は、落とす）。ほかは、読めない', () => {
    const cases: readonly [unknown, string][] = [
      ['300000000000000', 'ready'],
      ['30000000000000000001', 'ready'],
      [` ${ADMIN_ID}\n`, 'ready'],
      [undefined, 'missing'],
      ['', 'unreadable'],
      ['30000000000000', 'unreadable'],
      ['300000000000000000001', 'unreadable'],
      [`${ADMIN_ID},${OTHER_ID}`, 'unreadable'],
      [`${ADMIN_ID} ${OTHER_ID}`, 'unreadable'],
      ['３００００００００００００００００１', 'unreadable'],
      [300000000000000, 'unreadable'],
      [null, 'unreadable'],
    ];
    for (const [value, state] of cases) expect(adminState({ ADMIN_DISCORD_ID: value }).id, String(value)).toBe(state);
    expect(adminState(undefined)).toStrictEqual({ id: 'missing', passkeys: 'missing' });
  });

  test('管理者のパスキー：`種類.番号.公開鍵` を、空白か `,` で区切って、1〜8 個。1つでも違えば、全部が、読めない', () => {
    const eight = Array.from({ length: 8 }, (_, i) => `es256.${String(i).repeat(22)}.${'k'.repeat(120)}`);
    const cases: readonly [unknown, string][] = [
      [ONE, 'ready'],
      [TWO, 'ready'],
      [`${ONE} ${TWO}`, 'ready'],
      [`\n${ONE},\n${TWO},\n`, 'ready'],
      [eight.join('\n'), 'ready'],
      [undefined, 'missing'],
      ['', 'unreadable'],
      [' , \n', 'unreadable'],
      [[...eight, ONE].join(' '), 'unreadable'],
      [`${ONE} ${ONE}`, 'unreadable'],
      // 番号が同じなら、鍵の種類が違っても、重なり。
      [`${ONE} rs256.${'c'.repeat(22)}.${'q'.repeat(392)}`, 'unreadable'],
      [`es512.${'c'.repeat(22)}.${'k'.repeat(120)}`, 'unreadable'],
      [`ES256.${'c'.repeat(22)}.${'k'.repeat(120)}`, 'unreadable'],
      [`es256.${'c'.repeat(21)}.${'k'.repeat(120)}`, 'unreadable'],
      [`es256.${'c'.repeat(1365)}.${'k'.repeat(120)}`, 'unreadable'],
      [`es256.${'c'.repeat(22)}.${'k'.repeat(119)}`, 'unreadable'],
      [`es256.${'c'.repeat(22)}.${'k'.repeat(1025)}`, 'unreadable'],
      [`es256.${'c'.repeat(22)}.${'k'.repeat(119)}=`, 'unreadable'],
      [`es256.${'c'.repeat(22)}`, 'unreadable'],
      [`es256.${'c'.repeat(22)}.${'k'.repeat(120)}.x`, 'unreadable'],
      [`${ONE} nope`, 'unreadable'],
      [`${ONE};${TWO}`, 'unreadable'],
      [[ONE], 'unreadable'],
      [null, 'unreadable'],
    ];
    for (const [value, state] of cases) expect(adminState({ ADMIN_PASSKEYS: value }).passkeys, String(value).slice(0, 40)).toBe(state);
  });
});

describe('管理の道のための、ログインの確かめ（readAdminSession）', () => {
  test('ログインの確かめと同じアカウント（作られた値そのもの）と、Discord の番号・ログインの行の番号・管理の確かめ', async () => {
    const seen = await readAdminSession(db, tokens.admin, EPOCH, NOW + 1);
    const plain = await readSession(db, tokens.admin, EPOCH, NOW + 1);
    expect(seen?.account).toEqual({ id: 'acc-admin', admitted: false, suspended: false, withdrawing: null });
    expect(seen?.account).toEqual(plain);
    expect(isVerified(seen?.account)).toBe(true);
    const [row] = (await db.prepare(`SELECT token_hash FROM sessions WHERE account_id = 'acc-admin'`).all<{ token_hash: string }>()).results;
    expect(seen).toStrictEqual({ account: seen?.account, discordId: ADMIN_ID, session: row?.token_hash, challenge: null, challengeExpiresAt: null, checkedUntil: null } satisfies Partial<AdminSession>);
    // 合言葉そのものは、どこにも、入っていない。
    expect(JSON.stringify(seen)).not.toContain(tokens.admin);
    const other = await readAdminSession(db, tokens.other, EPOCH, NOW + 1);
    expect(other).toMatchObject({ discordId: OTHER_ID, checkedUntil: null });
    expect(other?.account).toEqual({ id: 'acc-other', admitted: true, suspended: false, withdrawing: null });
  });

  test('知らない合言葉・切れたログイン・代が違うログインは、null（ログインの確かめと、同じ）', async () => {
    expect(await readAdminSession(db, 'z'.repeat(43), EPOCH, NOW + 1)).toBeNull();
    expect(await readAdminSession(db, tokens.admin, '2026-01-02', NOW + 1)).toBeNull();
    expect(await readAdminSession(db, tokens.admin, EPOCH, NOW + SESSION_MS)).toBeNull();
    expect(await readAdminSession(db, tokens.admin, EPOCH, NOW + SESSION_MS - 1)).not.toBeNull();
  });

  test('管理の確かめの行があれば、同じ読みで、読む（ほかのログインの行は、読まない）', async () => {
    const admin = await adminNow(NOW);
    const challenge = await beginCheck(db, admin, NOW);
    expect(await readAdminSession(db, tokens.admin, EPOCH, NOW + 1)).toMatchObject({ challenge, challengeExpiresAt: NOW + ADMIN_CHALLENGE_MS, checkedUntil: null });
    expect(await readAdminSession(db, tokens.other, EPOCH, NOW + 1)).toMatchObject({ challenge: null, challengeExpiresAt: null, checkedUntil: null });
    // 同じアカウントの、別のログインにも、付かない。
    const second = await startSession(db, 'acc-admin', EPOCH, NOW + 2);
    expect(await readAdminSession(db, second, EPOCH, NOW + 3)).toMatchObject({ discordId: ADMIN_ID, challenge: null, checkedUntil: null });
  });
});

describe('管理者としての立場（adminOf）', () => {
  const seenAs = (rest: Partial<AdminSession>): AdminSession => ({ account: { id: 'acc-admin' } as never, discordId: ADMIN_ID, session: 'hash', challenge: null, challengeExpiresAt: null, checkedUntil: null, ...rest });

  test('設定の番号と、同じ Discord の番号の人だけが、管理者。パスキーの確かめが効いていれば、checked。ほかは、login', () => {
    expect(adminOf(settings(), seenAs({}), NOW).standing).toBe('login');
    expect(adminOf(settings(), seenAs({ discordId: OTHER_ID }), NOW)).toStrictEqual({ standing: 'none', admin: null });
    expect(adminOf(settings(), seenAs({ discordId: OTHER_ID, checkedUntil: NOW + 1000 }), NOW)).toStrictEqual({ standing: 'none', admin: null });
    expect(adminOf(settings(), seenAs({ discordId: `${ADMIN_ID}0` }), NOW).standing).toBe('none');
    expect(adminOf(settings(), seenAs({ discordId: '' }), NOW).standing).toBe('none');
    expect(adminOf(settings(), seenAs({ checkedUntil: NOW + 1 }), NOW).standing).toBe('checked');
    // 期限の、ちょうどその時刻には、切れている。
    expect(adminOf(settings(), seenAs({ checkedUntil: NOW }), NOW).standing).toBe('login');
    expect(adminOf(settings(), seenAs({ checkedUntil: NOW - 1 }), NOW).standing).toBe('login');
  });

  test('設定の、どちらかが、無い・読めないときは、だれも、管理者でない（確かめが効いている行があっても）', () => {
    const checked = seenAs({ checkedUntil: NOW + 1000 });
    expect(adminOf(settings(), checked, NOW).standing).toBe('checked');
    const broken = [
      undefined,
      {},
      { ADMIN_DISCORD_ID: ADMIN_ID },
      { ADMIN_PASSKEYS: made.one.setting },
      { ...settings(), ADMIN_DISCORD_ID: 'nope' },
      { ...settings(), ADMIN_PASSKEYS: 'nope' },
      { ...settings(), ADMIN_PASSKEYS: `${made.one.setting} ${made.one.setting}` },
      { ...settings(), ADMIN_DISCORD_ID: '' },
    ];
    for (const [at, env] of broken.entries()) expect(adminOf(env, checked, NOW), String(at)).toStrictEqual({ standing: 'none', admin: null });
    // 設定の番号が、空でも、Discord の番号が空の人は、管理者でない。
    expect(adminOf({ ...settings(), ADMIN_DISCORD_ID: '' }, seenAs({ discordId: '' }), NOW).standing).toBe('none');
  });

  test('道に渡すもの：ログインの行の番号・切れていない挑戦の値・設定のパスキー。凍らせてある。Discord の番号は、入れない', () => {
    const { admin } = adminOf(settings(), seenAs({ challenge: 'c'.repeat(43), challengeExpiresAt: NOW + 1 }), NOW);
    expect(admin).toStrictEqual({ account: 'acc-admin', session: 'hash', challenge: 'c'.repeat(43), passkeys: [made.one.passkey, made.two.passkey] });
    expect(Object.isFrozen(admin)).toBe(true);
    expect(JSON.stringify(admin)).not.toContain(ADMIN_ID);
    // 切れた挑戦の値・期限の無い挑戦の値は、渡さない。
    expect(adminOf(settings(), seenAs({ challenge: 'c'.repeat(43), challengeExpiresAt: NOW }), NOW).admin?.challenge).toBeNull();
    expect(adminOf(settings(), seenAs({ challenge: 'c'.repeat(43), challengeExpiresAt: null }), NOW).admin?.challenge).toBeNull();
  });

  test('動かしたときの印（isChecked）：立場が checked で、アカウントが、ログインの確かめが作った値そのもののときに作った値だけ', async () => {
    const until = NOW + 1000;
    const read = async (now: number) => {
      const seen = await readAdminSession(db, tokens.admin, EPOCH, now);
      if (seen === null) throw new Error('not signed in');
      return seen;
    };
    // 確かめの前（立場は、login）：覚えに、無い。
    const before = adminOf(settings(), await read(NOW), NOW);
    expect(before.standing).toBe('login');
    expect(isChecked(before.admin)).toBe(false);
    // 確かめが効いている（管理の確かめの行に、期限を置く）：覚えに、ある。
    await db.prepare(`INSERT INTO admin_checks (session, challenge, challenge_expires_at, checked_until) VALUES (?, NULL, NULL, ?)`).bind((await read(NOW)).session, until).run();
    const seen = await read(NOW);
    const checked = adminOf(settings(), seen, NOW);
    expect(checked.standing).toBe('checked');
    expect(isChecked(checked.admin)).toBe(true);
    // 同じ読みから、切れた時刻で作った値は、無い（決めるのは、作ったときの立場）。
    const late = adminOf(settings(), seen, until);
    expect(late.standing).toBe('login');
    expect(isChecked(late.admin)).toBe(false);
    // 管理者でない人（確かめの行が、あっても）・設定が読めないとき：値が、無い。
    expect(adminOf({ ...settings(), ADMIN_DISCORD_ID: OTHER_ID }, seen, NOW)).toStrictEqual({ standing: 'none', admin: null });
    // アカウントが、ログインの確かめが作った値そのものでない読み（手で書いた値・写し）：立場は、checked でも、覚えに、無い。
    for (const account of [{ id: 'acc-admin' }, Object.assign({}, seen.account), structuredClone(seen.account)]) {
      const forged = adminOf(settings(), { ...seen, account: account as never }, NOW);
      expect(forged.standing).toBe('checked');
      expect(isChecked(forged.admin)).toBe(false);
    }
    expect(isChecked(adminOf(settings(), seenAs({ checkedUntil: until }), NOW).admin)).toBe(false);
    // 作られた値そのものでない値：名乗らせた値・写して作り直した値・値でないもの。
    const made = checked.admin;
    if (made === null) throw new Error('not the admin');
    for (const value of [{ ...made }, Object.freeze({ ...made }), Object.assign({}, made), Object.create(made), [made], { account: 'acc-admin' } as Admin, 'acc-admin', 1, null, undefined]) expect(isChecked(value)).toBe(false);
    // 覚えは、値ごと（あとで作った値を足しても、前の値は、そのまま）。
    expect(isChecked(checked.admin)).toBe(true);
    expect(isChecked(before.admin)).toBe(false);
  });

  test('型：パスキーの確かめの前の管理者は、確かめが効いている管理者として、渡せない', () => {
    expectTypeOf<Admin>().toExtend<AdminLogin>();
    expectTypeOf<AdminLogin>().not.toExtend<Admin>();
    const take = (by: Admin) => by.session;
    const { admin } = adminOf(settings(), seenAs({ checkedUntil: NOW + 1 }), NOW);
    if (admin === null) throw new Error('not the admin');
    // @ts-expect-error 入口が、`admin` の道として通した印が無い（確かめが効いていても）。
    expect(take(admin)).toBe('hash');
    // 動かしたときの印を見ても、型は、狭まらない（確かめの前の管理者の型を、確かめが効いている型に、替える道に、しない）。
    // @ts-expect-error 見たあとも、`admin` の道として通した印は、無い。
    if (isChecked(admin)) expect(take(admin)).toBe('hash');
    // @ts-expect-error 欄だけの値は、管理者として、渡せない。
    const plain: AdminLogin = { session: 'hash', challenge: null, passkeys: [] };
    expect(plain.session).toBe('hash');
  });
});

describe('管理の確かめ（beginCheck・finishCheck・endCheck）', () => {
  test('始めると、挑戦の値（でたらめな 43 字）と、その期限が、このログインの行に付く。確かめの期限は、付かない', async () => {
    const admin = await adminNow(NOW);
    const challenge = await beginCheck(db, admin, NOW);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(await checks()).toStrictEqual([{ session: admin.session, challenge, challenge_expires_at: NOW + ADMIN_CHALLENGE_MS, checked_until: null }]);
    expect(ADMIN_CHALLENGE_MS).toBe(5 * 60 * 1000);
    expect(ADMIN_CHECK_MS).toBe(30 * 60 * 1000);
    // 値は、毎回、違う。
    const again = await beginCheck(db, admin, NOW + 1);
    expect(again).not.toBe(challenge);
    expect(await checks()).toStrictEqual([{ session: admin.session, challenge: again, challenge_expires_at: NOW + 1 + ADMIN_CHALLENGE_MS, checked_until: null }]);
  });

  test('設定にあるパスキーの、どれで答えても、確かめが付く（期限は、確かめてから 30 分）。挑戦の値は、消える', async () => {
    for (const one of [made.one, made.two]) {
      await db.prepare(`DELETE FROM admin_checks`).run();
      const login = await startSession(db, 'acc-admin', EPOCH, NOW);
      const challenge = await beginCheck(db, await adminNow(NOW, login), NOW);
      const admin = await adminNow(NOW + 1000, login);
      expect(admin.challenge).toBe(challenge);
      const passed = await finishCheck(db, admin, await one.answer({ challenge, ...HERE }), HERE, NOW + 1000);
      if (passed === null) throw new Error('not passed');
      const { until, token } = passed;
      expect(until, one.passkey.alg).toBe(NOW + 1000 + ADMIN_CHECK_MS);
      expect(await checks(), one.passkey.alg).toStrictEqual([{ session: (await adminNow(NOW + 1000, token)).session, challenge: null, challenge_expires_at: null, checked_until: until }]);
      const seen = await readAdminSession(db, token, EPOCH, NOW + 2000);
      if (seen === null) throw new Error('signed out');
      expect(adminOf(settings(), seen, NOW + 2000).standing).toBe('checked');
      // 期限まで。延びない。
      expect(adminOf(settings(), seen, NOW + 1000 + ADMIN_CHECK_MS - 1).standing).toBe('checked');
      expect(adminOf(settings(), seen, NOW + 1000 + ADMIN_CHECK_MS).standing).toBe('login');
    }
  });

  test('確かめが付くのは、新しい合言葉のログインだけ。アカウント・代・作った時刻・切れる時刻は、前のログインのまま。前の合言葉のログインは、確かめの無いまま、PASSED_LOGIN_MS だけ残って、切れる', async () => {
    const [before] = (await logins()).filter((row) => row.account_id === 'acc-admin');
    const passed = await pass(tokens.admin, NOW + 5000);
    expect(PASSED_LOGIN_MS).toBe(60_000);
    expect(passed.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(passed.token).not.toBe(tokens.admin);
    expect(passed.expiresAt).toBe(NOW + SESSION_MS);
    const { session } = await adminNow(NOW + 6000, passed.token);
    expect((await logins()).filter((row) => row.account_id === 'acc-admin')).toStrictEqual([
      { ...before, expires_at: NOW + 6000 + PASSED_LOGIN_MS },
      { ...before, token_hash: session },
    ]);
    // 合言葉そのものは、共有のデータに、入っていない。
    expect(JSON.stringify([await logins(), await checks()])).not.toContain(passed.token);
    // 前の合言葉は、ログインとしてだけ、残る。
    const end = NOW + 6000 + PASSED_LOGIN_MS;
    expect(await standingAt(passed.token, NOW + 6000)).toBe('checked');
    expect(await standingAt(tokens.admin, NOW + 6000)).toBe('login');
    expect(await standingAt(tokens.admin, end - 1)).toBe('login');
    expect(await standingAt(tokens.admin, end)).toBe('signed-out');
    expect(await standingAt(passed.token, end)).toBe('checked');
    // 新しい合言葉のログインも、前と同じ時刻に、切れる（確かめを通しても、延びない）。
    expect(await standingAt(passed.token, NOW + SESSION_MS - 1)).toBe('login');
    expect(await standingAt(passed.token, NOW + SESSION_MS)).toBe('signed-out');
    // ログアウトは、新しい合言葉で効く。
    await endSession(db, passed.token);
    expect(await standingAt(passed.token, NOW + 6000)).toBe('signed-out');
    expect(await checks()).toStrictEqual([]);
  }, D1_HEAVY_MS);

  test('もうすぐ切れるログインで確かめても、切れる時刻は、延びない（新しい合言葉も・前の合言葉も）', async () => {
    await db.prepare(`UPDATE sessions SET expires_at = ? WHERE account_id = 'acc-admin'`).bind(NOW + 10_000).run();
    const passed = await pass(tokens.admin, NOW);
    expect(passed.expiresAt).toBe(NOW + 10_000);
    expect((await logins()).filter((row) => row.account_id === 'acc-admin').map((row) => row.expires_at)).toStrictEqual([NOW + 10_000, NOW + 10_000]);
  });

  test('確かめが効いているあいだに、もう1度確かめると、確かめは、いちばん新しい合言葉にだけ、残る。切れた前のログインの行は、確かめるときに、消える（その人の分だけ）', async () => {
    const first = await pass(tokens.admin, NOW);
    const second = await pass(first.token, NOW + 5 * 60_000);
    expect(second.expiresAt).toBe(NOW + SESSION_MS);
    const at = NOW + 5 * 60_000 + 1000;
    expect(await standingAt(second.token, at)).toBe('checked');
    expect(await standingAt(first.token, at)).toBe('login');
    expect(await checks()).toHaveLength(1);
    // 1つめの確かめで残った、切れた行は、もう無い。2つめで残った行は、まだ、切れていない。
    expect(await standingAt(tokens.admin, at)).toBe('signed-out');
    expect((await logins()).filter((row) => row.account_id === 'acc-admin')).toHaveLength(2);
    // ほかの人の、切れた行は、残る。
    await db.prepare(`UPDATE sessions SET expires_at = ? WHERE account_id = 'acc-other'`).bind(NOW).run();
    await pass(second.token, NOW + 10 * 60_000);
    expect((await logins()).map((row) => row.account_id)).toStrictEqual(['acc-admin', 'acc-admin', 'acc-other']);
  }, D1_HEAVY_MS);

  test('通らなかった確かめは、ログインの行を、足さない・変えない（合わない答え・切れた挑戦の値・使った答え）', async () => {
    const before = await logins();
    const wrong = await beginCheck(db, await adminNow(NOW), NOW);
    expect(await finishCheck(db, await adminNow(NOW + 1), await made.one.answer({ challenge: wrong, ...HERE, origin: 'https://evil.example' }), HERE, NOW + 1)).toBeNull();
    const late = await beginCheck(db, await adminNow(NOW + 2), NOW + 2);
    const admin = await adminNow(NOW + 3);
    expect(await finishCheck(db, admin, await made.one.answer({ challenge: late, ...HERE }), HERE, NOW + 2 + ADMIN_CHALLENGE_MS)).toBeNull();
    expect(await logins()).toStrictEqual(before);
    const passed = await pass(tokens.admin, NOW + 1000);
    const after = await logins();
    // 使った値を読んだままの要求（答えは、正しい）。
    expect(await finishCheck(db, { ...admin, challenge: late }, await made.one.answer({ challenge: late, ...HERE }), HERE, NOW + 3000)).toBeNull();
    expect(await logins()).toStrictEqual(after);
    expect(await standingAt(passed.token, NOW + 3000)).toBe('checked');
  }, D1_HEAVY_MS);

  test('同じ答えは、2回、使えない（1つの挑戦の値で、通るのは、1回まで）', async () => {
    const challenge = await beginCheck(db, await adminNow(NOW), NOW);
    const admin = await adminNow(NOW + 1);
    const answer = await made.one.answer({ challenge, ...HERE });
    expect(await finishCheck(db, admin, answer, HERE, NOW + 1)).not.toBeNull();
    // 前に読んだままの値で、もう1度（同時に来た、もう片方）。
    expect(await finishCheck(db, admin, answer, HERE, NOW + 2)).toBeNull();
    // 読み直すと、挑戦の値が、もう無い。
    expect((await adminNow(NOW + 3)).challenge).toBeNull();
    expect(await finishCheck(db, await adminNow(NOW + 3), answer, HERE, NOW + 3)).toBeNull();
    // 付いた確かめは、そのまま。
    expect((await checks())[0]?.checked_until).toBe(NOW + 1 + ADMIN_CHECK_MS);
  });

  test('同じ答えが、同時に、いくつ来ても、通るのは、1つだけ', async () => {
    const challenge = await beginCheck(db, await adminNow(NOW), NOW);
    const admin = await adminNow(NOW + 1);
    const answer = await made.one.answer({ challenge, ...HERE });
    const got = await Promise.all(Array.from({ length: 6 }, (_, i) => finishCheck(db, admin, answer, HERE, NOW + 10 + i)));
    expect(got.filter((passed) => passed !== null)).toHaveLength(1);
    // 新しい合言葉の行も、1つだけ。
    expect((await logins()).filter((row) => row.account_id === 'acc-admin')).toHaveLength(2);
    expect(await checks()).toHaveLength(1);
  }, D1_HEAVY_MS);

  test('合わない答えでも、挑戦の値は、消える（そのあとの、正しい答えも、通らない）。確かめは、付かない', async () => {
    const challenge = await beginCheck(db, await adminNow(NOW), NOW);
    const admin = await adminNow(NOW + 1);
    const wrong = await made.one.answer({ challenge, ...HERE, origin: 'https://evil.example' });
    expect(await finishCheck(db, admin, wrong, HERE, NOW + 1)).toBeNull();
    expect(await checks()).toStrictEqual([{ session: admin.session, challenge: null, challenge_expires_at: null, checked_until: null }]);
    expect(await finishCheck(db, admin, await made.one.answer({ challenge, ...HERE }), HERE, NOW + 2)).toBeNull();
    expect((await checks())[0]?.checked_until).toBeNull();
  });

  test('前の挑戦の値を読んだ要求の、合わない答えは、始め直した挑戦の値を、消さない（消すのは、確かめに使った値だけ）', async () => {
    const old = await beginCheck(db, await adminNow(NOW), NOW);
    // 前の値を読んだ要求（入口を通ったあとで、始め直しが、先に済んだ）。
    const before = await adminNow(NOW + 1);
    expect(before.challenge).toBe(old);
    const fresh = await beginCheck(db, before, NOW + 1);
    expect(await finishCheck(db, before, await made.one.answer({ challenge: old, ...HERE, origin: 'https://evil.example' }), HERE, NOW + 2)).toBeNull();
    expect(await checks()).toStrictEqual([{ session: before.session, challenge: fresh, challenge_expires_at: NOW + 1 + ADMIN_CHALLENGE_MS, checked_until: null }]);
    // 始め直した値への、正しい答えは、通る。
    expect((await finishCheck(db, await adminNow(NOW + 3), await made.one.answer({ challenge: fresh, ...HERE }), HERE, NOW + 3))?.until).toBe(NOW + 3 + ADMIN_CHECK_MS);
  });

  test('合わない答えは、前に付いた確かめを、消さない', async () => {
    const { token, until } = await pass(tokens.admin, NOW);
    const second = await beginCheck(db, await adminNow(NOW + 1002, token), NOW + 1002);
    expect(await checks()).toStrictEqual([{ session: (await adminNow(NOW + 1002, token)).session, challenge: second, challenge_expires_at: NOW + 1002 + ADMIN_CHALLENGE_MS, checked_until: until }]);
    expect(await finishCheck(db, await adminNow(NOW + 1003, token), await made.one.answer({ challenge: second, ...HERE, rpId: 'evil.example' }), HERE, NOW + 1003)).toBeNull();
    expect(await checks()).toStrictEqual([{ session: (await adminNow(NOW + 1004, token)).session, challenge: null, challenge_expires_at: null, checked_until: until }]);
  });

  test('挑戦の値が、無い・切れた・始め直して替わったときは、通らない（答えが、正しくても）', async () => {
    // 始めていない。
    const bare = await adminNow(NOW);
    expect(bare.challenge).toBeNull();
    expect(await finishCheck(db, bare, await made.one.answer({ challenge: 'c'.repeat(43), ...HERE }), HERE, NOW)).toBeNull();
    expect(await checks()).toStrictEqual([]);
    // 切れた（入口が、切れた値を、渡さない）。
    const challenge = await beginCheck(db, bare, NOW);
    const late = await adminNow(NOW + ADMIN_CHALLENGE_MS);
    expect(late.challenge).toBeNull();
    expect(await finishCheck(db, late, await made.one.answer({ challenge, ...HERE }), HERE, NOW + ADMIN_CHALLENGE_MS)).toBeNull();
    // 切れる前に読んだ値でも、確かめる時刻に、切れていれば、通らない（消すときに、期限も見る）。
    const early = await adminNow(NOW + ADMIN_CHALLENGE_MS - 1);
    expect(early.challenge).toBe(challenge);
    expect(await finishCheck(db, early, await made.one.answer({ challenge, ...HERE }), HERE, NOW + ADMIN_CHALLENGE_MS)).toBeNull();
    // 始め直すと、前の値への答えは、通らない。
    const old = await beginCheck(db, await adminNow(NOW), NOW);
    const before = await adminNow(NOW + 1);
    const fresh = await beginCheck(db, before, NOW + 1);
    expect(await finishCheck(db, before, await made.one.answer({ challenge: old, ...HERE }), HERE, NOW + 2)).toBeNull();
    expect(await finishCheck(db, await adminNow(NOW + 2), await made.one.answer({ challenge: old, ...HERE }), HERE, NOW + 2)).toBeNull();
    expect(fresh).not.toBe(old);
    expect((await checks())[0]?.checked_until).toBeNull();
  }, D1_HEAVY_MS);

  test('確かめは、ログイン1つごと：ほかのログイン（同じアカウントでも）には、付かない。ほかのログインの挑戦の値への答えは、通らない', async () => {
    const second = await startSession(db, 'acc-admin', EPOCH, NOW);
    const challenge = await beginCheck(db, await adminNow(NOW), NOW);
    // 2つめのログインで、1つめの挑戦の値に答える。
    const other = await adminNow(NOW + 1, second);
    expect(other.challenge).toBeNull();
    expect(await finishCheck(db, other, await made.one.answer({ challenge, ...HERE }), HERE, NOW + 1)).toBeNull();
    // 1つめで、確かめる。2つめには、付かない。
    expect(await finishCheck(db, await adminNow(NOW + 2), await made.one.answer({ challenge, ...HERE }), HERE, NOW + 2)).not.toBeNull();
    const seen = await readAdminSession(db, second, EPOCH, NOW + 3);
    if (seen === null) throw new Error('signed out');
    expect(adminOf(settings(), seen, NOW + 3).standing).toBe('login');
  });

  test('やめると、このログインの確かめだけが、消える。ログアウト・アカウントを消したときも、消える', async () => {
    const { token: first } = await pass(tokens.admin, NOW);
    const { token: second } = await pass(await startSession(db, 'acc-admin', EPOCH, NOW + 1), NOW + 1);
    expect(await checks()).toHaveLength(2);
    await endCheck(db, await adminNow(NOW + 2000, first));
    expect((await checks()).map((row) => row.session)).toStrictEqual([(await adminNow(NOW + 2000, second)).session]);
    // やめても、ログインは、そのまま。無くても、落ちない。
    expect(await standingAt(first, NOW + 2000)).toBe('login');
    await endCheck(db, await adminNow(NOW + 2000, first));
    // ログアウトすると、行ごと、消える。
    await endSession(db, second);
    expect(await checks()).toStrictEqual([]);
    const challenge = await beginCheck(db, await adminNow(NOW + 3000, first), NOW + 3000);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    await db.prepare(`DELETE FROM accounts WHERE id = 'acc-admin'`).run();
    expect(await checks()).toStrictEqual([]);
  }, D1_HEAVY_MS);

  test('確かめが通った答えの届く前に、前の合言葉でログアウトしても、新しい合言葉のログインは残らない。ほかの端末のログインは、残る', async () => {
    const other = await startSession(db, 'acc-admin', EPOCH, NOW + 1);
    const { token } = await pass(tokens.admin, NOW + 2);
    expect(await standingAt(token, NOW + 5000)).toBe('checked');
    await endSession(db, tokens.admin);
    expect(await standingAt(token, NOW + 5000)).toBe('signed-out');
    expect(await standingAt(tokens.admin, NOW + 5000)).toBe('signed-out');
    expect(await checks()).toStrictEqual([]);
    expect(await standingAt(other, NOW + 5000)).toBe('login');
    expect(await standingAt(tokens.other, NOW + 5000)).toBe('none');
  });

  test('無いログインの行には、確かめを、始められない（投げる）', async () => {
    const admin = await adminNow(NOW);
    await endSession(db, tokens.admin);
    await expect(beginCheck(db, admin, NOW)).rejects.toThrow();
    expect(await checks()).toStrictEqual([]);
  });
});
