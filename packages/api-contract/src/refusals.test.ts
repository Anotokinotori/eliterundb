import { expect, test } from 'vitest';
import { REFUSALS, isRefusalCode, refusalBody } from './refusals.ts';

// 断りの名前と状態の番号は、サーバーと画面の約束事（DK-0064）。

test('断りの名前と、状態の番号の表は、決めたとおり（変えるときは、読む側と DK-0064 も一緒に）', () => {
  expect(REFUSALS).toStrictEqual({
    'bad-request': 400,
    'signed-out': 401,
    'cross-origin': 403,
    'not-admitted': 403,
    suspended: 403,
    withdrawing: 403,
    'other-account': 403,
    'not-admin': 403,
    'passkey-needed': 403,
    unlinked: 403,
    'sync-held': 403,
    'not-found': 404,
    'too-large': 413,
    busy: 429,
    failed: 500,
    maintenance: 503,
    'feature-stopped': 503,
    'feature-resting': 503,
  });
});

test('状態の番号は、どれも 400〜599（断りは、うまくいった答えに見えない）', () => {
  for (const [code, status] of Object.entries(REFUSALS)) {
    expect(Number.isInteger(status), code).toBe(true);
    expect(status, code).toBeGreaterThanOrEqual(400);
    expect(status, code).toBeLessThanOrEqual(599);
  }
});

test('表の名前は、断りの名前', () => {
  for (const code of Object.keys(REFUSALS)) expect(isRefusalCode(code), code).toBe(true);
});

test('知らない名前は、断りの名前でない（大文字・空白・空も）', () => {
  for (const value of ['unknown', 'rate-limited', 'Bad-Request', 'BAD-REQUEST', ' bad-request', 'bad-request ', 'bad_request', '']) {
    expect(isRefusalCode(value), JSON.stringify(value)).toBe(false);
  }
});

test('文字でない値は、表の名前に読めても、断りの名前でない', () => {
  const values: unknown[] = [
    400,
    null,
    undefined,
    true,
    {},
    // 名前1つの配列・名前を返す toString を持つもの・String の箱は、表を引くときに、名前に変わる。
    ['bad-request'],
    { toString: () => 'failed' },
    new String('not-found'),
    Symbol('failed'),
  ];
  for (const value of values) expect(isRefusalCode(value), String(value)).toBe(false);
});

test('もとから有る名前（toString・__proto__ など）は、断りの名前でない', () => {
  for (const value of ['toString', '__proto__', 'constructor', 'hasOwnProperty', 'valueOf', 'isPrototypeOf']) {
    expect(isRefusalCode(value), value).toBe(false);
  }
});

test('断りの本文は、名前1つだけ', () => {
  for (const code of Object.keys(REFUSALS)) {
    if (!isRefusalCode(code)) throw new Error(code);
    expect(refusalBody(code)).toStrictEqual({ error: code });
    expect(JSON.stringify(refusalBody(code))).toBe(`{"error":"${code}"}`);
  }
});
