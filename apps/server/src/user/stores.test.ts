import { newDeviceMeta, requestOf, syncResponseSchema } from '@eliterundb/sync';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, expectTypeOf, test } from 'vitest';
import { type Account, readSession, startSession } from '../login/session.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { type UserBindings, userStore, type UserStores } from './stores.ts';

// 利用者ごとの入れ物への道（DK-0070）。入れ物は、試験の実行環境の、本物の Durable Object。

const db: SharedDb = env.DB;
const EPOCH = '2026-01-01';
const NOW = 1_800_000_000_000;

/** ログインを作って、確かめたアカウントを受け取る（アカウントの型は、ログインの確かめのほかでは、作れない）。 */
async function accountOf(id: string): Promise<Account> {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, `d-${id}`, NOW, NOW).run();
  const account = await readSession(db, await startSession(db, id, EPOCH, NOW), EPOCH, NOW);
  if (account === null) throw new Error('unexpected');
  return account;
}

/** 入れ物の、同期の世代の名前（入れ物ごとに、でたらめに作られる。同じ入れ物なら、同じ）。 */
async function epochOf(stub: { sync(body: unknown): Promise<string | null> }): Promise<string> {
  const text = await stub.sync(requestOf(newDeviceMeta('device-1')));
  const answer = syncResponseSchema.parse(JSON.parse(text ?? 'null'));
  if (answer.status !== 'ok') throw new Error('unexpected');
  return answer.epoch;
}

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
});

describe('利用者ごとの入れ物への道（userStore）', () => {
  test('同じアカウントなら、同じ入れ物。違うアカウントなら、別の入れ物', async () => {
    const one = await accountOf('acc-1');
    const two = await accountOf('acc-2');
    const first = await epochOf(userStore(env, one));
    expect(await epochOf(userStore(env, one))).toBe(first);
    expect(await epochOf(userStore(env, two))).not.toBe(first);
    // 同じアカウントの、別のログインからでも、同じ入れ物。
    const again = await readSession(db, await startSession(db, 'acc-1', EPOCH, NOW + 1), EPOCH, NOW + 1);
    if (again === null) throw new Error('unexpected');
    expect(await epochOf(userStore(env, again))).toBe(first);
  });

  test('入れ物の名前は、アカウントの番号（入室の欄・ほかの値は、使わない）', async () => {
    const account = await accountOf('acc-1');
    const asked: unknown[] = [];
    const stub = { sync: async () => null };
    const USER: UserStores = {
      idFromName: (name) => {
        asked.push(name);
        return { made: name };
      },
      get: (id: unknown) => {
        asked.push(id);
        return stub;
      },
    };
    expect(userStore({ USER }, account)).toBe(stub);
    expect(asked).toStrictEqual(['acc-1', { made: 'acc-1' }]);
    // 本物の束でも、アカウントの番号の名前で引いた入れ物と、同じ。
    expect(await epochOf(userStore(env, account))).toBe(await epochOf(env.USER.get(env.USER.idFromName('acc-1'))));
  });

  test('形に合わない本文は、null（入れ物の答えを、そのまま返す）', async () => {
    expect(await userStore(env, await accountOf('acc-1')).sync({ nope: true })).toBeNull();
  });

  test('縛りが無ければ、投げる（確かめられないときは、通さない）', async () => {
    const account = await accountOf('acc-1');
    expect(() => userStore({}, account)).toThrow('user stores are not bound');
    expect(() => userStore(undefined, account)).toThrow('user stores are not bound');
  });

  test('型：受け取るのは、確かめたアカウントだけ。本物の束（Worker に渡される値）を、そのまま渡せる', () => {
    expectTypeOf(env).toExtend<UserBindings>();
    expectTypeOf(userStore).parameter(1).toEqualTypeOf<Account>();
    // @ts-expect-error 番号だけ（文字）は、渡せない。
    expect(() => userStore({}, 'acc-1')).toThrow();
    // @ts-expect-error 確かめた印の無い値は、渡せない。
    expect(() => userStore({}, { id: 'acc-1', admitted: true })).toThrow();
  });
});
