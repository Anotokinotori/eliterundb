import { expect, test } from 'vitest';
import { isLoginResult, LOGIN_RESULT_PARAM, LOGIN_RESULTS, LOGIN_RETURN_PATH, loginReturn } from './login.ts';

// Discord でのログインの、戻りの結果（DK-0071）。サーバーが付け、画面が読む。

test('結果の名前は、決めたとおり（足す・変えるときは、読む側と DK-0071 も一緒に）', () => {
  expect(LOGIN_RESULTS).toStrictEqual(['signed-in', 'key-needed', 'cancelled', 'expired', 'maintenance', 'suspended', 'busy', 'failed']);
  expect(new Set(LOGIN_RESULTS).size).toBe(LOGIN_RESULTS.length);
});

test('結果の名前は、アドレスに、そのまま書ける字だけ（小文字と -）', () => {
  for (const result of LOGIN_RESULTS) expect(result).toMatch(/^[a-z]+(?:-[a-z]+)*$/);
});

test('画面へ移す先は、画面の最初の道に、結果の名前を1つ付けたもの', () => {
  expect(LOGIN_RETURN_PATH).toBe('/');
  expect(LOGIN_RESULT_PARAM).toBe('login');
  for (const result of LOGIN_RESULTS) expect(loginReturn(result)).toBe(`/?login=${result}`);
});

test('表の名前は、結果の名前。知らない名前・書き方の違う名前・文字でない値は、違う', () => {
  for (const result of LOGIN_RESULTS) expect(isLoginResult(result), result).toBe(true);
  for (const value of ['', 'ok', 'Signed-In', ' signed-in', 'signed-in ', 'signed_in', 'toString', 'length', '0', null, undefined, 0, true, ['signed-in'], { 0: 'signed-in' }]) {
    expect(isLoginResult(value), JSON.stringify(value)).toBe(false);
  }
});
