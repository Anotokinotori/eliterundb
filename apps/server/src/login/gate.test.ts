import { describe, expect, test } from 'vitest';
import { gateState, opensGate, sameBytes } from './gate.ts';

// 入口の鍵（DK-0070）。鍵は、試験のための作り物（英字と `-` だけ）。

const KEY = 'entrance-key-for-the-tests';
const LONG = 'k'.repeat(128);
const SHORT = 'k'.repeat(24);

describe('入口の鍵の様子（gateState）', () => {
  test('決めた書き方（24〜128 字の、英数字・-・_）なら、ready。前後の空白は、落とす', () => {
    for (const value of [KEY, SHORT, LONG, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz', '0123456789-_0123456789-_', ` ${KEY}\n`, `\t${KEY}  `]) {
      expect(gateState({ GATE_KEY: value }), JSON.stringify(value)).toBe('ready');
    }
  });

  test('無ければ、missing', () => {
    expect(gateState(undefined)).toBe('missing');
    expect(gateState({})).toBe('missing');
    expect(gateState({ GATE_KEY: undefined })).toBe('missing');
  });

  test('決めた書き方でなければ、unreadable（短い・長い・空・間に空白・使えない字・文字でない値）', () => {
    const bad: readonly unknown[] = ['', ' ', 'k'.repeat(23), 'k'.repeat(129), `${KEY} ${KEY}`, `${KEY}!`, `${KEY}=`, `${KEY}+`, `${KEY}/`, `${KEY}.`, `${KEY}#`, `"${KEY}"`, `${KEY}あ`, `${KEY}\n${KEY}`, null, 0, true, {}, [KEY]];
    for (const value of bad) expect(gateState({ GATE_KEY: value }), JSON.stringify(value)).toBe('unreadable');
  });
});

describe('バイトの並びを比べる（sameBytes）', () => {
  const bytes = (length: number, fill = 7) => new Uint8Array(length).fill(fill);

  test('長さも、中身も、同じときだけ、同じ', () => {
    expect(sameBytes(bytes(32), bytes(32))).toBe(true);
    expect(sameBytes(bytes(0), bytes(0))).toBe(true);
    expect(sameBytes(Uint8Array.of(0, 255, 16), Uint8Array.of(0, 255, 16))).toBe(true);
  });

  test('どの桁が、1つ違っても、違う（頭も、末尾も。1ビットだけでも）', () => {
    for (let at = 0; at < 32; at++) {
      for (const bit of [1, 128]) {
        const other = bytes(32);
        other[at] = 7 ^ bit;
        expect(sameBytes(bytes(32), other), `${at} ${bit}`).toBe(false);
        expect(sameBytes(other, bytes(32)), `${at} ${bit}`).toBe(false);
      }
    }
  });

  test('長さが違えば、違う（片方が、もう片方の頭と同じでも。足りない桁が、0 や 255 でも）', () => {
    for (const fill of [0, 7, 255]) {
      expect(sameBytes(bytes(32, fill), bytes(31, fill)), String(fill)).toBe(false);
      expect(sameBytes(bytes(31, fill), bytes(32, fill)), String(fill)).toBe(false);
      expect(sameBytes(bytes(32, fill), bytes(0)), String(fill)).toBe(false);
      expect(sameBytes(bytes(0), bytes(32, fill)), String(fill)).toBe(false);
      expect(sameBytes(bytes(288, fill), bytes(32, fill)), String(fill)).toBe(false);
    }
  });
});

describe('出された値が、入口の鍵と合うか（opensGate）', () => {
  test('同じ値だけが、合う', async () => {
    for (const key of [KEY, SHORT, LONG]) {
      expect(await opensGate({ GATE_KEY: key }, key), key).toBe(true);
      // 載せた先の値の、前後の空白は、落として比べる。
      expect(await opensGate({ GATE_KEY: ` ${key}\n` }, key), key).toBe(true);
    }
  });

  test('1字でも違えば、合わない（頭・途中・末尾・長さ・大文字と小文字）', async () => {
    const wrong = [
      `x${KEY.slice(1)}`,
      `${KEY.slice(0, 10)}x${KEY.slice(11)}`,
      `${KEY.slice(0, -1)}x`,
      KEY.slice(0, -1),
      `${KEY}s`,
      KEY.toUpperCase(),
      `${KEY}${KEY}`,
      SHORT,
      // 出された値の空白は、落とさない（画面が、鍵だけを送る）。
      ` ${KEY}`,
      `${KEY} `,
      `${KEY}\n`,
    ];
    for (const presented of wrong) expect(await opensGate({ GATE_KEY: KEY }, presented), JSON.stringify(presented)).toBe(false);
  });

  test('比べるのは、ハッシュの、全部の桁（頭の1バイト・末尾の1バイトが、同じだけの値は、合わない）', async () => {
    const digest = async (text: string) => new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
    const mine = await digest(KEY);
    // 形の合う値を、順に作って、ハッシュの頭・末尾が、鍵のハッシュと同じものを、1つずつ探す（256 に 1 つほど、ある）。
    const near = { head: '', tail: '' };
    for (let i = 0; near.head === '' || near.tail === ''; i++) {
      if (i > 100_000) throw new Error('not found');
      const candidate = `another-key-for-the-tests-${i}`;
      const theirs = await digest(candidate);
      if (near.head === '' && theirs[0] === mine[0]) near.head = candidate;
      if (near.tail === '' && theirs[31] === mine[31]) near.tail = candidate;
    }
    expect(await opensGate({ GATE_KEY: KEY }, near.head)).toBe(false);
    expect(await opensGate({ GATE_KEY: KEY }, near.tail)).toBe(false);
    // 見つけた値も、鍵として置けば、自分とは、合う（形は、合っている）。
    expect(await opensGate({ GATE_KEY: near.head }, near.head)).toBe(true);
  });

  test('文字でない値・空・形の違う値は、合わない', async () => {
    for (const presented of [undefined, null, '', 0, true, {}, [KEY], { toString: () => KEY }, 'short', `${KEY}!`]) {
      expect(await opensGate({ GATE_KEY: KEY }, presented), String(presented)).toBe(false);
    }
  });

  test('鍵が、無い・読めないときは、何を出しても、合わない（同じ値を出しても）', async () => {
    const envs: readonly ({ GATE_KEY?: unknown } | undefined)[] = [undefined, {}, { GATE_KEY: undefined }, { GATE_KEY: '' }, { GATE_KEY: 'short' }, { GATE_KEY: 'k'.repeat(23) }, { GATE_KEY: 'k'.repeat(129) }, { GATE_KEY: `${KEY}!` }, { GATE_KEY: null }, { GATE_KEY: 0 }];
    for (const env of envs) {
      const own = env?.GATE_KEY;
      for (const presented of [own, KEY, '', 'short', 'k'.repeat(23), 'k'.repeat(129), `${KEY}!`, 'undefined', 'null', '0']) {
        expect(await opensGate(env, presented), `${JSON.stringify(env)} ${String(presented)}`).toBe(false);
      }
    }
  });
});
