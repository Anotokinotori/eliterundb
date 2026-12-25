import { env } from 'cloudflare:test';
import { ENTRANCE_MODES, type EntranceMode } from '@eliterundb/api-contract';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { accountOf, type Arrival, arrivalOf, arrive, createAccount, leftNumber, numberIn, reserving } from './accounts.ts';

// アカウントを引く・作る（DK-0071）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const NOW = 1_800_000_000_000;
const ONE = { discordId: '200000000000000001', name: 'runner.one' };
const TWO = { discordId: '200000000000000002', name: 'Nelly#1337' };

type AccountRow = { id: string; discord_id: string; created_at: number; admitted_at: number | null };
type ApplicationRow = { account_id: string; discord_name: string; applied_at: number };
const accounts = async () => (await db.prepare(`SELECT id, discord_id, created_at, admitted_at FROM accounts ORDER BY created_at, discord_id`).all<AccountRow>()).results;
const applications = async () => (await db.prepare(`SELECT account_id, discord_name, applied_at FROM applications ORDER BY applied_at, account_id`).all<ApplicationRow>()).results;
const sessions = async () => (await db.prepare(`SELECT account_id FROM sessions`).all()).results;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** 触ると落ちる、共有のデータ（読まない・書かないことを見る）。 */
const untouchable: SharedDb = {
  prepare: () => {
    throw new Error('must not be used');
  },
  batch: () => {
    throw new Error('must not be used');
  },
};

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  // アカウントを消すと、申請も、ログインも消える（外部キー）。
  await db.prepare(`DELETE FROM accounts`).run();
});

describe('戻ってきた人を、どうするか（arrivalOf）', () => {
  test('関所の形は、3つ（足したら、下の表に足す）', () => {
    expect(ENTRANCE_MODES).toStrictEqual(['approval', 'token', 'open']);
  });

  test('表のとおり（関所の形 × アカウントがあるか × 鍵を出したか × サイトを止めているか、の全部。止められていない人）', () => {
    const expected: Record<EntranceMode, readonly Arrival[]> = {
      // 並びは、[アカウントが無い（鍵なし・鍵あり）, ある（鍵なし・鍵あり）] を、止めていない・止めている、の順。
      // アカウントのある人が、関所があるあいだに、鍵を出して来たら、申請を入れ直す（`re-apply`。サイトを止めていなければ。DK-0073）。
      approval: ['key-needed', 'create', 'sign-in', 're-apply', 'maintenance', 'maintenance', 'sign-in', 'sign-in'],
      token: ['key-needed', 'create', 'sign-in', 're-apply', 'maintenance', 'maintenance', 'sign-in', 'sign-in'],
      open: ['create', 'create', 'sign-in', 'sign-in', 'maintenance', 'maintenance', 'sign-in', 'sign-in'],
    };
    for (const mode of ENTRANCE_MODES) {
      const got: Arrival[] = [];
      for (const halted of [false, true]) for (const exists of [false, true]) for (const keyed of [false, true]) got.push(arrivalOf(mode, { exists, keyed, halted, suspended: false }));
      expect(got, mode).toStrictEqual(expected[mode]);
    }
  });

  test('利用を止められている人（DK-0074）：アカウントが無ければ、作らない（suspended。サイトを止めていれば、maintenance）。あれば、ログインだけ（申請は、入れ直さない）。関所の形・鍵に、よらない', () => {
    // 並びは、上の表と同じ。
    const stopped: readonly Arrival[] = ['suspended', 'suspended', 'sign-in', 'sign-in', 'maintenance', 'maintenance', 'sign-in', 'sign-in'];
    for (const mode of ENTRANCE_MODES) {
      const got: Arrival[] = [];
      for (const halted of [false, true]) for (const exists of [false, true]) for (const keyed of [false, true]) got.push(arrivalOf(mode, { exists, keyed, halted, suspended: true }));
      expect(got, mode).toStrictEqual(stopped);
    }
  });
});

describe('アカウントを引く（accountOf）', () => {
  test('その Discord の番号の、アカウントの番号。無ければ、null', async () => {
    expect(await accountOf(db, ONE.discordId)).toBeNull();
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-1', ?, ?, NULL)`).bind(ONE.discordId, NOW).run();
    expect(await accountOf(db, ONE.discordId)).toBe('acc-1');
    expect(await accountOf(db, TWO.discordId)).toBeNull();
    // 番号の一部が同じだけでは、合わない。
    expect(await accountOf(db, ONE.discordId.slice(0, -1))).toBeNull();
    expect(await accountOf(db, `${ONE.discordId}0`)).toBeNull();
  });
});

describe('アカウントを作る（createAccount）', () => {
  test('approval：入室の欄は、付けない。同じ取引で、申請を1つ作る（Discord のユーザー名は、申請にだけ）', async () => {
    const id = await createAccount(db, 'approval', ONE, true, NOW);
    expect(id).toMatch(UUID);
    expect(await accounts()).toStrictEqual([{ id, discord_id: ONE.discordId, created_at: NOW, admitted_at: null }]);
    expect(await applications()).toStrictEqual([{ account_id: id, discord_name: 'runner.one', applied_at: NOW }]);
    expect(JSON.stringify(await accounts())).not.toContain('runner');
    expect(await sessions()).toStrictEqual([]);
  });

  test('token：作るときに、入室の欄を付ける。申請は、作らない', async () => {
    const id = await createAccount(db, 'token', ONE, true, NOW);
    expect(await accounts()).toStrictEqual([{ id, discord_id: ONE.discordId, created_at: NOW, admitted_at: NOW }]);
    expect(await applications()).toStrictEqual([]);
  });

  test('open：鍵を出していなくても、作る。入室の欄は、付けない。申請は、作らない', async () => {
    const one = await createAccount(db, 'open', ONE, false, NOW);
    const two = await createAccount(db, 'open', TWO, true, NOW + 1);
    expect(await accounts()).toStrictEqual([
      { id: one, discord_id: ONE.discordId, created_at: NOW, admitted_at: null },
      { id: two, discord_id: TWO.discordId, created_at: NOW + 1, admitted_at: null },
    ]);
    expect(await applications()).toStrictEqual([]);
  });

  test('関所があるあいだに、鍵を出していなければ、投げる。共有のデータは、読まない・書かない', async () => {
    for (const mode of ['approval', 'token'] as const) {
      await expect(createAccount(untouchable, mode, ONE, false, NOW), mode).rejects.toThrow('the gate key was not presented');
      await expect(createAccount(db, mode, ONE, false, NOW), mode).rejects.toThrow();
    }
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
  });

  test('アカウントの番号は、でたらめ（Discord の番号を、含まない。人ごとに、違う）', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW);
    expect(one).not.toBe(two);
    for (const id of [one, two]) {
      expect(id).toMatch(UUID);
      expect(id).not.toContain(ONE.discordId);
      expect(id).not.toContain(TWO.discordId);
    }
  });

  test('ユーザー名が、空でも、申請は、作る', async () => {
    const id = await createAccount(db, 'approval', { discordId: ONE.discordId, name: '' }, true, NOW);
    expect(await applications()).toStrictEqual([{ account_id: id, discord_name: '', applied_at: NOW }]);
  });

  test('その人のアカウントが、もう、あれば、足さずに、その番号を返す。入室の欄・作った時刻・申請は、変えない', async () => {
    for (const mode of ENTRANCE_MODES) {
      await db.prepare(`DELETE FROM accounts`).run();
      const first = await createAccount(db, 'approval', ONE, true, NOW);
      expect(await createAccount(db, mode, { discordId: ONE.discordId, name: 'renamed' }, true, NOW + 5000), mode).toBe(first);
      expect(await accounts(), mode).toStrictEqual([{ id: first, discord_id: ONE.discordId, created_at: NOW, admitted_at: null }]);
      expect(await applications(), mode).toStrictEqual([{ account_id: first, discord_name: 'runner.one', applied_at: NOW }]);
    }
  });

  test('前からあるアカウントは、token の形で、鍵を出して呼んでも、入室の欄が、付かない（許可を取り消した人が、鍵で戻れない）', async () => {
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, ?, NULL)`).bind(ONE.discordId, NOW - 9000).run();
    expect(await createAccount(db, 'token', ONE, true, NOW)).toBe('acc-old');
    expect(await accounts()).toStrictEqual([{ id: 'acc-old', discord_id: ONE.discordId, created_at: NOW - 9000, admitted_at: null }]);
  });

  test('同じ人の呼び出しが、同時に、いくつ来ても、アカウントも、申請も、1つ。どれも、同じ番号を返す', async () => {
    const ids = await Promise.all(Array.from({ length: 8 }, (_, i) => createAccount(db, 'approval', { discordId: ONE.discordId, name: `name-${i}` }, true, NOW + i)));
    expect(new Set(ids).size).toBe(1);
    const rows = await accounts();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(ids[0]);
    const applied = await applications();
    expect(applied).toHaveLength(1);
    // 申請は、アカウントを作れた呼び出しのもの（名前と時刻が、その呼び出しの組）。
    expect(applied[0]?.account_id).toBe(ids[0]);
    expect(applied[0]?.applied_at).toBe(rows[0]?.created_at);
    expect(applied[0]?.discord_name).toBe(`name-${(rows[0]?.created_at ?? NOW) - NOW}`);
  });

  test('アカウントを消すと、申請も、消える', async () => {
    const id = await createAccount(db, 'approval', ONE, true, NOW);
    await createAccount(db, 'approval', TWO, true, NOW + 1);
    await db.prepare(`DELETE FROM accounts WHERE id = ?`).bind(id).run();
    expect((await applications()).map((row) => row.discord_name)).toStrictEqual(['Nelly#1337']);
  });
});

describe('戻ってきた人の、アカウント（arrive）', () => {
  test('アカウントのある人：その番号を返す。申請を入れ直すとき（下）のほかは、何も、書かない（鍵を出していなくても・サイトを止めていても・どの形でも）', async () => {
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, ?, NULL)`).bind(ONE.discordId, NOW - 9000).run();
    const before = await accounts();
    for (const mode of ENTRANCE_MODES) {
      for (const keyed of [false, true]) {
        for (const halted of [false, true]) {
          if (arrivalOf(mode, { exists: true, keyed, halted, suspended: false }) !== 'sign-in') continue;
          expect(await arrive(db, mode, ONE, { keyed, halted }, NOW), `${mode} ${keyed} ${halted}`).toStrictEqual({ accountId: 'acc-old' });
        }
      }
    }
    expect(await accounts()).toStrictEqual(before);
    expect(await applications()).toStrictEqual([]);
  });

  describe('申請を、入れ直す（re-apply。DK-0073）', () => {
    const old = (admittedAt: number | null) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-old', ?, ?, ?)`).bind(ONE.discordId, NOW - 9000, admittedAt).run();

    test('申請も、入室の欄も、無い人が、関所があるあいだに、鍵を出して来たら、申請が入る（今のユーザー名と、今の時刻）。入室の欄は、付かない', async () => {
      for (const mode of ['approval', 'token'] as const) {
        await db.prepare(`DELETE FROM accounts`).run();
        await old(null);
        const before = await accounts();
        expect(await arrive(db, mode, ONE, { keyed: true, halted: false }, NOW), mode).toStrictEqual({ accountId: 'acc-old' });
        expect(await accounts(), mode).toStrictEqual(before);
        expect(await applications(), mode).toStrictEqual([{ account_id: 'acc-old', discord_name: 'runner.one', applied_at: NOW }]);
      }
    });

    test('前の申請があれば、そのまま（時刻も、ユーザー名も、変えない）', async () => {
      await old(null);
      await db.prepare(`INSERT INTO applications (account_id, discord_name, applied_at) VALUES ('acc-old', 'first.name', ?)`).bind(NOW - 5000).run();
      expect(await arrive(db, 'approval', { ...ONE, name: 'second.name' }, { keyed: true, halted: false }, NOW)).toStrictEqual({ accountId: 'acc-old' });
      expect(await applications()).toStrictEqual([{ account_id: 'acc-old', discord_name: 'first.name', applied_at: NOW - 5000 }]);
    });

    test('入室を許可されている人には、申請を入れない', async () => {
      await old(NOW - 100);
      for (const mode of ['approval', 'token'] as const) expect(await arrive(db, mode, ONE, { keyed: true, halted: false }, NOW), mode).toStrictEqual({ accountId: 'acc-old' });
      expect(await applications()).toStrictEqual([]);
      expect((await accounts())[0]?.admitted_at).toBe(NOW - 100);
    });

    test('鍵を出していない・サイトを止めている・関所が無い（open）ときは、入れない', async () => {
      await old(null);
      expect(await arrive(db, 'approval', ONE, { keyed: false, halted: false }, NOW)).toStrictEqual({ accountId: 'acc-old' });
      expect(await arrive(db, 'approval', ONE, { keyed: true, halted: true }, NOW)).toStrictEqual({ accountId: 'acc-old' });
      expect(await arrive(db, 'token', ONE, { keyed: true, halted: true }, NOW)).toStrictEqual({ accountId: 'acc-old' });
      expect(await arrive(db, 'open', ONE, { keyed: true, halted: false }, NOW)).toStrictEqual({ accountId: 'acc-old' });
      expect(await applications()).toStrictEqual([]);
    });

    test('同時に来ても、申請は、1つ', async () => {
      await old(null);
      await Promise.all(Array.from({ length: 5 }, (_, i) => arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + i)));
      expect(await applications()).toHaveLength(1);
    });
  });

  test('初めての人が、鍵を出していなければ、key-needed。何も、書かない（関所があるあいだ）', async () => {
    for (const mode of ['approval', 'token'] as const) expect(await arrive(db, mode, ONE, { keyed: false, halted: false }, NOW), mode).toBe('key-needed');
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
  });

  test('初めての人が、鍵を出していれば、作る（approval は、申請つき。token は、入室の欄つき）', async () => {
    const one = await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW);
    const two = await arrive(db, 'token', TWO, { keyed: true, halted: false }, NOW + 1);
    if (typeof one === 'string' || typeof two === 'string') throw new Error('not created');
    expect(await accounts()).toStrictEqual([
      { id: one.accountId, discord_id: ONE.discordId, created_at: NOW, admitted_at: null },
      { id: two.accountId, discord_id: TWO.discordId, created_at: NOW + 1, admitted_at: NOW + 1 },
    ]);
    expect(await applications()).toStrictEqual([{ account_id: one.accountId, discord_name: 'runner.one', applied_at: NOW }]);
  });

  test('open：初めての人は、鍵を出していなくても、作る', async () => {
    const one = await arrive(db, 'open', ONE, { keyed: false, halted: false }, NOW);
    if (typeof one === 'string') throw new Error('not created');
    expect(await accounts()).toStrictEqual([{ id: one.accountId, discord_id: ONE.discordId, created_at: NOW, admitted_at: null }]);
  });

  test('サイトを止めているあいだは、初めての人のアカウントを、作らない（maintenance。鍵を出していても・どの形でも）', async () => {
    for (const mode of ENTRANCE_MODES) for (const keyed of [false, true]) expect(await arrive(db, mode, ONE, { keyed, halted: true }, NOW), `${mode} ${keyed}`).toBe('maintenance');
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
  });

  test('2回めに来たときは、同じアカウント（足さない。申請も、足さない）', async () => {
    const first = await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW);
    const again = await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + 1000);
    const bare = await arrive(db, 'approval', ONE, { keyed: false, halted: false }, NOW + 2000);
    expect(again).toStrictEqual(first);
    expect(bare).toStrictEqual(first);
    expect(await accounts()).toHaveLength(1);
    expect(await applications()).toHaveLength(1);
  });

  test('同じ人の戻りが、同時に来ても、アカウントは、1つ。どれも、同じ番号', async () => {
    const got = await Promise.all(Array.from({ length: 6 }, (_, i) => arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + i)));
    expect(new Set(got.map((one) => (typeof one === 'string' ? one : one.accountId))).size).toBe(1);
    expect(await accounts()).toHaveLength(1);
    expect(await applications()).toHaveLength(1);
  });
});

describe('利用を止められている人（DK-0074）', () => {
  /** その番号の止めを、置く。`endsAt` が null なら、期限が無い。 */
  const stop = (discordId: string, endsAt: number | null) => db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, ?)`).bind(discordId, NOW - 5, endsAt).run();
  /**
   * 最初の文（その人の様子の読み）だけ、決めた答えを返す、共有のデータ。見てから書くまでのあいだに、止められた、を作る
   * （そのあとの文は、本物の D1 に送る）。
   */
  const stale = (answer: { id: string | null; clear: number }): SharedDb => {
    let first = true;
    return {
      prepare: (sql) => {
        if (!first) return db.prepare(sql);
        first = false;
        const fake: SharedStatement = {
          bind: () => fake,
          first: <T>() => Promise.resolve(answer as T),
          all: () => Promise.reject(new Error('must not be used')),
          run: () => Promise.reject(new Error('must not be used')),
        };
        return fake;
      },
      batch: (statements) => db.batch(statements),
    };
  };

  beforeEach(async () => {
    await db.prepare(`DELETE FROM suspensions`).run();
  });

  test('アカウントの無い人は、suspended。アカウントも、申請も、作らない（どの形でも・鍵を出していても）。サイトを止めていれば、maintenance', async () => {
    await stop(ONE.discordId, null);
    for (const mode of ENTRANCE_MODES) {
      for (const keyed of [false, true]) {
        expect(await arrive(db, mode, ONE, { keyed, halted: false }, NOW), `${mode} ${keyed}`).toBe('suspended');
        expect(await arrive(db, mode, ONE, { keyed, halted: true }, NOW), `${mode} ${keyed}`).toBe('maintenance');
      }
    }
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
    // 止められていない人は、同じときに、作れる（確かめの前提）。
    expect(await arrive(db, 'approval', TWO, { keyed: true, halted: false }, NOW)).toStrictEqual({ accountId: expect.stringMatching(UUID) });
  });

  test('期限が先の止めも、効く。期限が、今ちょうど・過ぎた止めは、効かない（作る）', async () => {
    await stop(ONE.discordId, NOW + 1);
    expect(await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW)).toBe('suspended');
    expect(await accounts()).toStrictEqual([]);
    // 同じ止めが、時刻が進むと、効かなくなる。
    expect(await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + 1)).toStrictEqual({ accountId: expect.stringMatching(UUID) });
    expect(await applications()).toHaveLength(1);
    await stop(TWO.discordId, NOW - 1);
    expect(await arrive(db, 'token', TWO, { keyed: true, halted: false }, NOW)).toStrictEqual({ accountId: expect.stringMatching(UUID) });
  });

  test('createAccount は、止められている人には、作らない（投げる。アカウントも、申請も、入らない）。どの形でも', async () => {
    await stop(ONE.discordId, null);
    for (const mode of ENTRANCE_MODES) await expect(createAccount(db, mode, ONE, true, NOW), mode).rejects.toThrow('the account was not created');
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
    // 期限の過ぎた止めなら、作る。
    await db.prepare(`UPDATE suspensions SET ends_at = ?`).bind(NOW).run();
    expect(await createAccount(db, 'approval', ONE, true, NOW)).toMatch(UUID);
  });

  test('見てから作るまでのあいだに、止められた人にも、作らない（作る文の中の条件が、止める）', async () => {
    await stop(ONE.discordId, null);
    for (const mode of ENTRANCE_MODES) await expect(arrive(stale({ id: null, clear: 1 }), mode, ONE, { keyed: true, halted: false }, NOW), mode).rejects.toThrow('the account was not created');
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
  });

  test('期限のある止めでも、作る文の中の条件が、止める（作る時刻で、期限を見る）。どの形でも。見てから作るまでのあいだに付いた止めにも', async () => {
    await stop(ONE.discordId, NOW + 1000);
    for (const mode of ENTRANCE_MODES) {
      await expect(createAccount(db, mode, ONE, true, NOW), mode).rejects.toThrow('the account was not created');
      await expect(createAccount(db, mode, ONE, true, NOW + 999), mode).rejects.toThrow('the account was not created');
      // 様子を読んだあとに、止めが付いた（読みは、止められていない、と答えた）。
      await expect(arrive(stale({ id: null, clear: 1 }), mode, ONE, { keyed: true, halted: false }, NOW), mode).rejects.toThrow('the account was not created');
    }
    expect(await accounts()).toStrictEqual([]);
    expect(await applications()).toStrictEqual([]);
    // 期限が、作る時刻ちょうどなら、効かない（作る。申請も、入る）。
    expect(await createAccount(db, 'approval', ONE, true, NOW + 1000)).toMatch(UUID);
    expect(await applications()).toHaveLength(1);
  });

  test('前からアカウントのある人は、止められていても、番号が返る（ログインは、できる）。申請は、入れ直さない（鍵を出していても）。入室の欄も、変えない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    await db.prepare(`DELETE FROM applications`).run();
    const two = await createAccount(db, 'token', TWO, true, NOW);
    await stop(ONE.discordId, null);
    await stop(TWO.discordId, NOW + 1000);
    for (const mode of ENTRANCE_MODES) {
      for (const keyed of [false, true]) {
        expect(await arrive(db, mode, ONE, { keyed, halted: false }, NOW + 1), `${mode} ${keyed}`).toStrictEqual({ accountId: one });
        expect(await arrive(db, mode, TWO, { keyed, halted: false }, NOW + 1), `${mode} ${keyed}`).toStrictEqual({ accountId: two });
      }
    }
    expect(await applications()).toStrictEqual([]);
    expect((await accounts()).map((row) => [row.id, row.admitted_at])).toStrictEqual([
      [one, null],
      [two, NOW],
    ]);
    // 止めが外れれば（期限が過ぎれば）、鍵を出して来たときに、申請が入り直る（確かめの前提）。
    await db.prepare(`DELETE FROM suspensions`).run();
    await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + 2);
    expect((await applications()).map((row) => row.account_id)).toStrictEqual([one]);
  });

  test('見てから入れ直すまでのあいだに、止められた人の申請も、入れ直さない（入れ直す文の中の条件が、止める）。止められていない人の申請は、同じ道で、入る', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW);
    await db.prepare(`DELETE FROM applications`).run();
    await stop(ONE.discordId, NOW + 1000);
    expect(await arrive(stale({ id: one, clear: 1 }), 'approval', ONE, { keyed: true, halted: false }, NOW + 1)).toStrictEqual({ accountId: one });
    expect(await applications()).toStrictEqual([]);
    expect(await arrive(stale({ id: two, clear: 1 }), 'approval', TWO, { keyed: true, halted: false }, NOW + 1)).toStrictEqual({ accountId: two });
    expect((await applications()).map((row) => row.account_id)).toStrictEqual([two]);
    // 期限が過ぎたあとは、入る。
    expect(await arrive(stale({ id: one, clear: 1 }), 'approval', ONE, { keyed: true, halted: false }, NOW + 1000)).toStrictEqual({ accountId: one });
    expect(await applications()).toHaveLength(2);
  });

  test('その人の様子を読めなかったら（止めの欄が、1 でない）、止められている、として扱う', async () => {
    for (const clear of [0, 2, null as never]) expect(await arrive(stale({ id: null, clear }), 'open', ONE, { keyed: true, halted: false }, NOW), String(clear)).toBe('suspended');
    expect(await accounts()).toStrictEqual([]);
  });

  test('アカウントのある人の、様子の読みは、1回（文は、1つ。止められていて、申請を入れ直さないとき）', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    await stop(ONE.discordId, null);
    const sent: string[] = [];
    const watched: SharedDb = {
      prepare: (sql) => {
        sent.push(sql);
        return db.prepare(sql);
      },
      batch: (statements) => db.batch(statements),
    };
    expect(await arrive(watched, 'approval', ONE, { keyed: true, halted: false }, NOW)).toStrictEqual({ accountId: one });
    expect(sent).toHaveLength(1);
  });
});

describe('席だけの行（seatOnly。DK-0153）', () => {
  const SEAT = 'acc-seat';
  const seat = (discordId = ONE.discordId, id = SEAT) => db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at, reserved_at) VALUES (?, ?, ?, NULL, ?)`).bind(id, discordId, NOW - 9000, NOW - 9000).run();
  const stop = (discordId: string) => db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, NULL)`).bind(discordId, NOW - 5).run();
  const reserved = async () => (await db.prepare(`SELECT id, reserved_at FROM accounts ORDER BY id`).all<{ id: string; reserved_at: number | null }>()).results.map((row) => [row.id, row.reserved_at]);
  /** 様子を見たあと、作る取引の前に、`work` が入る、共有のデータ。 */
  const between = (work: () => Promise<unknown>): SharedDb => ({
    prepare: (sql) => db.prepare(sql),
    batch: async (statements) => {
      await work();
      return db.batch(statements);
    },
  });

  beforeEach(async () => {
    await db.prepare(`DELETE FROM suspensions`).run();
  });

  test('アカウントの無い人と、席だけの人の答えは、同じ（関所の形 × 鍵 × 止め × サイトを止めているか、の全部）。付くもの（申請・入室の欄）も、同じ', async () => {
    const seen = async (mode: EntranceMode, keyed: boolean, halted: boolean, stopped: boolean, seated: boolean) => {
      await db.prepare(`DELETE FROM accounts`).run();
      await db.prepare(`DELETE FROM suspensions`).run();
      if (seated) await seat();
      if (stopped) await stop(ONE.discordId);
      const got = await arrive(db, mode, ONE, { keyed, halted }, NOW);
      const made = typeof got !== 'string';
      const [row] = await accounts();
      if (seated) expect(await reserved(), `${mode} ${keyed} ${halted} ${stopped}`).toStrictEqual([[SEAT, made ? null : NOW - 9000]]);
      if (made) expect(got.accountId).toBe(row?.id);
      return { answer: made ? 'made' : got, admitted: row?.admitted_at ?? null, applied: (await applications()).map(({ discord_name, applied_at }) => [discord_name, applied_at]) };
    };
    const answers = new Set<string>();
    for (const mode of ENTRANCE_MODES) {
      for (const keyed of [false, true]) {
        for (const halted of [false, true]) {
          for (const stopped of [false, true]) {
            const bare = await seen(mode, keyed, halted, stopped, false);
            expect(await seen(mode, keyed, halted, stopped, true), `${mode} ${keyed} ${halted} ${stopped}`).toStrictEqual(bare);
            answers.add(bare.answer);
          }
        }
      }
    }
    expect([...answers].sort()).toStrictEqual(['key-needed', 'made', 'maintenance', 'suspended']);
  });

  test('はじめてのログインで、アカウントの番号も、作った時刻も、変わらない。2回めからは、鍵が無くても、ログインできる', async () => {
    for (const mode of ENTRANCE_MODES) {
      await db.prepare(`DELETE FROM accounts`).run();
      await seat();
      expect(await accountOf(db, ONE.discordId), mode).toBeNull();
      expect(await arrive(db, mode, ONE, { keyed: true, halted: false }, NOW), mode).toStrictEqual({ accountId: SEAT });
      expect(await accountOf(db, ONE.discordId), mode).toBe(SEAT);
      const after = [await accounts(), await applications(), await reserved()];
      expect((await accounts())[0]?.created_at, mode).toBe(NOW - 9000);
      expect(await arrive(db, mode, ONE, { keyed: false, halted: true }, NOW + 1), mode).toStrictEqual({ accountId: SEAT });
      expect([await accounts(), await applications(), await reserved()], mode).toStrictEqual(after);
    }
  });

  test('`reserved_at` があっても、入室の許可・申請・退会の予約の、どれかがあれば、席だけではない（アカウントのある人として、ログインする）', async () => {
    const more = [
      `UPDATE accounts SET admitted_at = 5`,
      `INSERT INTO applications (account_id, discord_name, applied_at) VALUES ('${SEAT}', 'before', 5)`,
      `INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES ('${SEAT}', 5, 6, NULL)`,
    ];
    for (const sql of more) {
      await db.prepare(`DELETE FROM accounts`).run();
      await seat();
      expect(await arrive(db, 'approval', ONE, { keyed: false, halted: false }, NOW), sql).toBe('key-needed');
      await db.prepare(sql).run();
      const before = JSON.stringify([await accounts(), await applications()]);
      expect(await arrive(db, 'approval', ONE, { keyed: false, halted: false }, NOW), sql).toStrictEqual({ accountId: SEAT });
      for (const mode of ENTRANCE_MODES) expect(await createAccount(db, mode, ONE, true, NOW), `${mode} ${sql}`).toBe(SEAT);
      expect(JSON.stringify([await accounts(), await applications()]), sql).toBe(before);
    }
  });

  test('見てから作るまでのあいだに、席ができても、その席が、本人のアカウントになる。席が消え始めても、新しく作る', async () => {
    for (const mode of ENTRANCE_MODES) {
      await db.prepare(`DELETE FROM accounts`).run();
      expect(await arrive(between(() => seat()), mode, ONE, { keyed: true, halted: false }, NOW), mode).toStrictEqual({ accountId: SEAT });
      expect(await reserved(), mode).toStrictEqual([[SEAT, null]]);
      expect([(await accounts())[0]?.admitted_at, (await applications()).length], mode).toStrictEqual([mode === 'token' ? NOW : null, mode === 'approval' ? 1 : 0]);
      await db.prepare(`DELETE FROM accounts`).run();
      await seat();
      const leaving = () => db.prepare(`UPDATE accounts SET discord_id = ${leftNumber('id')} WHERE id = '${SEAT}'`).run();
      const got = await arrive(between(leaving), mode, ONE, { keyed: true, halted: false }, NOW);
      expect(got, mode).toStrictEqual({ accountId: expect.stringMatching(UUID) });
      expect(got, mode).toStrictEqual({ accountId: await accountOf(db, ONE.discordId) });
      expect(await accounts(), mode).toHaveLength(2);
    }
  });

  test('見てから作るまでのあいだに、止められたら、席だけのまま（投げる。申請も、入室の欄も、付かない）', async () => {
    await seat();
    for (const mode of ENTRANCE_MODES) {
      await db.prepare(`DELETE FROM suspensions`).run();
      await expect(arrive(between(() => stop(ONE.discordId)), mode, ONE, { keyed: true, halted: false }, NOW), mode).rejects.toThrow('the account was not created');
      expect(await reserved(), mode).toStrictEqual([[SEAT, NOW - 9000]]);
      expect([(await accounts())[0]?.admitted_at, await applications()], mode).toStrictEqual([null, []]);
    }
  });

  test('同時に、いくつ来ても、どれも、同じ番号。申請は、1つ。ほかの人の席は、変わらない', async () => {
    await seat();
    await seat(TWO.discordId, 'acc-two');
    const got = await Promise.all(Array.from({ length: 6 }, (_, i) => arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + i)));
    expect(got).toStrictEqual(Array.from({ length: 6 }, () => ({ accountId: SEAT })));
    expect(await applications()).toHaveLength(1);
    expect(await reserved()).toStrictEqual([
      [SEAT, null],
      ['acc-two', NOW - 9000],
    ]);
  });

  test('作る取引の、どの文が落ちても、席だけのまま。やり直せば、できる', async () => {
    for (const mode of ENTRANCE_MODES) {
      await db.prepare(`DELETE FROM accounts`).run();
      await seat();
      let size = 0;
      const breaking = (n: number): SharedDb => ({
        prepare: (sql) => db.prepare(sql),
        batch: (statements) => {
          size = statements.length;
          return db.batch(statements.map((statement, i) => (i === n ? db.prepare(`INSERT INTO accounts (id) VALUES (NULL)`) : statement)));
        },
      });
      for (let n = 0; n === 0 || n < size; n++) {
        await expect(arrive(breaking(n), mode, ONE, { keyed: true, halted: false }, NOW), `${mode} ${n}`).rejects.toThrow();
        expect([await reserved(), await applications(), (await accounts())[0]?.admitted_at], `${mode} ${n}`).toStrictEqual([[[SEAT, NOW - 9000]], [], null]);
      }
      expect(size, mode).toBeGreaterThan(1);
      expect(await arrive(db, mode, ONE, { keyed: true, halted: false }, NOW), mode).toStrictEqual({ accountId: SEAT });
    }
  });

  test('席を作る（reserving）：控えにある番号で、止められていず、行が無いときだけ', async () => {
    await db.prepare(`DELETE FROM invitations`).run();
    const reserve = (discordId: string) => db.batch([reserving(db, discordId, NOW)]);
    await reserve(ONE.discordId);
    expect(await reserved()).toStrictEqual([]);
    await db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, 1), (?, 1)`).bind(ONE.discordId, TWO.discordId).run();
    await stop(TWO.discordId);
    await reserve(TWO.discordId);
    expect(await reserved()).toStrictEqual([]);
    await reserve(ONE.discordId);
    const [row] = await accounts();
    expect(row).toStrictEqual({ id: expect.stringMatching(UUID), discord_id: ONE.discordId, created_at: NOW, admitted_at: null });
    await reserve(ONE.discordId);
    expect(await accounts()).toStrictEqual([row]);
    await arrive(db, 'approval', ONE, { keyed: true, halted: false }, NOW + 1);
    await reserve(ONE.discordId);
    expect(await reserved()).toStrictEqual([[row?.id, null]]);
  });

  test('消し始めた席の `discord_id`：Discord の番号には、ならない（numberIn は、null）', async () => {
    await seat();
    await db.prepare(`UPDATE accounts SET discord_id = ${leftNumber('id')}`).run();
    const [row] = await accounts();
    expect(row?.discord_id).toBe(`seat:${SEAT}`);
    expect(numberIn(row?.discord_id ?? '')).toBeNull();
    expect(numberIn(ONE.discordId)).toBe(ONE.discordId);
    expect(await accountOf(db, ONE.discordId)).toBeNull();
  });
});
