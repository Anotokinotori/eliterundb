import { env as workerEnv } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { NOTICES, noticesOf } from './notices.ts';
import { shared, type SharedDb, type SharedStatement } from './shared/db.ts';

// 全体への知らせを読む所（DK-0157）。出す・消すは、admin/site.test.ts。配る道は、api-site.test.ts。

const db: SharedDb = workerEnv.DB;

beforeAll(async () => {
  await shared.check({ DB: db });
});
beforeEach(async () => {
  await db.prepare(`DELETE FROM site_notices`).run();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** 知らせを読む文だけが、`answer` のとおりに答える縛り。 */
const noticesBy = (answer: Promise<unknown>): { readonly DB: SharedDb } => ({
  DB: { prepare: (sql) => (sql === NOTICES ? ({ all: () => answer } as unknown as SharedStatement) : db.prepare(sql)), batch: (statements) => db.batch(statements) },
});

describe('今の知らせ（noticesOf）', () => {
  test('種類の決めた順（事故・終わる予定）。無ければ、空', async () => {
    expect(await noticesOf({ DB: db })).toStrictEqual([]);
    await db.prepare(`INSERT INTO site_notices (kind, text, set_at) VALUES ('closing', 'c', 1), ('accident', 'a', 2)`).run();
    expect(await noticesOf({ DB: db })).toStrictEqual([
      { kind: 'accident', text: 'a', at: 2 },
      { kind: 'closing', text: 'c', at: 1 },
    ]);
  });

  test('落ちれば・縛りが無ければ、null。記録に1行ずつ（文は、出さない）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(await noticesOf(noticesBy(Promise.reject(new Error('the text of a notice'))))).toBeNull();
    expect(await noticesOf(undefined)).toBeNull();
    expect(error.mock.calls.map((line) => line[0])).toStrictEqual(['stops failed', 'stops failed']);
    expect(JSON.stringify(error.mock.calls)).not.toContain('the text of a notice');
  });

  test('返らなければ、2秒で null', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.useFakeTimers();
    let read: unknown = 'waiting';
    void noticesOf(noticesBy(new Promise<never>(() => undefined))).then((notices) => (read = notices));
    await vi.advanceTimersByTimeAsync(1_999);
    expect(read).toBe('waiting');
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toBeNull();
  });
});
