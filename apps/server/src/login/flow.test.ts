import { describe, expect, test } from 'vitest';
import { CLEARED_FLOW_COOKIE, type Flow, FLOW_COOKIE, FLOW_SECONDS, flowCookie, flowOf, randomPart } from './flow.ts';
import { SESSION_COOKIE } from './session.ts';

// Discord とのやりとりの、途中の覚え（DK-0071）。値は、試験のための作り物。

const part = (letter: string) => letter.repeat(43);
const FLOW: Flow = { state: part('s'), verifier: part('v'), proof: part('p') };
const BARE: Flow = { state: part('s'), verifier: part('v'), proof: null };
const pairOf = (flow: Flow) => flowCookie(flow).split(';')[0] ?? '';

describe('でたらめな値（randomPart）', () => {
  test('URL に使える base64 の 43 字。呼ぶたびに、違う', () => {
    const made = Array.from({ length: 64 }, () => randomPart());
    for (const value of made) expect(value).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(new Set(made).size).toBe(made.length);
  });
});

describe('途中の覚えのクッキーの書き方', () => {
  test('名前は、本体専用の頭（__Host-）。ログインのクッキーとは、別の名前', () => {
    expect(FLOW_COOKIE).toBe('__Host-login');
    expect(FLOW_COOKIE).not.toBe(SESSION_COOKIE);
  });

  test('付けるとき：3つの値を、. でつなぐ。10 分で切れる。Path=/・Secure・HttpOnly・SameSite=Lax。Domain は、付けない', () => {
    expect(FLOW_SECONDS).toBe(600);
    expect(flowCookie(FLOW)).toBe(`__Host-login=${part('s')}.${part('v')}.${part('p')}; Max-Age=600; Path=/; Secure; HttpOnly; SameSite=Lax`);
    // 鍵を出していないときは、3つめが、空。
    expect(flowCookie(BARE)).toBe(`__Host-login=${part('s')}.${part('v')}.; Max-Age=600; Path=/; Secure; HttpOnly; SameSite=Lax`);
    expect(flowCookie(FLOW)).not.toMatch(/domain/i);
  });

  test('消すとき：値は空で、Max-Age=0。属性は、付けるときと同じ', () => {
    expect(CLEARED_FLOW_COOKIE).toBe('__Host-login=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax');
  });
});

describe('クッキーから、途中の覚えを読む（flowOf）', () => {
  test('付けた値を、そのまま読める（鍵を出した印が、あっても・無くても）', () => {
    expect(flowOf(pairOf(FLOW))).toStrictEqual(FLOW);
    expect(flowOf(pairOf(BARE))).toStrictEqual(BARE);
    // ほかのクッキーと、一緒でも。
    expect(flowOf(`a=1; ${pairOf(FLOW)}; ${SESSION_COOKIE}=${part('t')}`)).toStrictEqual(FLOW);
    expect(flowOf(`${SESSION_COOKIE}=${part('t')};${pairOf(BARE)}`)).toStrictEqual(BARE);
  });

  test('作ったでたらめな値も、読める', () => {
    const flow: Flow = { state: randomPart(), verifier: randomPart(), proof: randomPart() };
    expect(flowOf(pairOf(flow))).toStrictEqual(flow);
  });

  test('無ければ、null（ヘッダーが無い・空・ほかの名前だけ・消したあとの値）', () => {
    const value = pairOf(FLOW).slice(FLOW_COOKIE.length + 1);
    for (const header of [null, undefined, '', ';', 'other=1', `login=${value}`, `__Host-session=${value}`, `__Secure-login=${value}`, `${FLOW_COOKIE}x=${value}`, CLEARED_FLOW_COOKIE.split(';')[0]]) {
      expect(flowOf(header), String(header)).toBeNull();
    }
  });

  test('形の違う値は、null（数が足りない・多い・長さが違う・使えない字・区切りが違う）', () => {
    const [s, v, p] = [part('s'), part('v'), part('p')];
    const values = [
      '',
      s,
      `${s}.${v}`,
      `${s}.${v}.${p}.${p}`,
      `${s}.${v}.${p}.`,
      `.${v}.${p}`,
      `${s}..${p}`,
      `${s.slice(1)}.${v}.${p}`,
      `${s}x.${v}.${p}`,
      `${s}.${v.slice(1)}.${p}`,
      `${s}.${v}x.${p}`,
      `${s}.${v}.${p.slice(1)}`,
      `${s}.${v}.${p}x`,
      `${s}.${v}.x`,
      `${s.slice(1)}!.${v}.${p}`,
      `${s}.${v.slice(1)}+.${p}`,
      `${s}.${v}.${p.slice(1)}/`,
      `${s}:${v}:${p}`,
      `${s},${v},${p}`,
      `"${s}.${v}.${p}"`,
      `${s}.${v}.${p} x`,
    ];
    for (const value of values) expect(flowOf(`${FLOW_COOKIE}=${value}`), value).toBeNull();
  });

  test('名前の前か後ろに、半角の空白とタブのほかの、空白の字が付いたクッキーは、読まない。途中の覚えのクッキーと並んでいれば、途中の覚えのクッキーを読む', () => {
    const pair = pairOf(FLOW);
    const other = pairOf({ state: part('x'), verifier: part('y'), proof: part('z') }).slice(FLOW_COOKIE.length);
    expect(flowOf(` \t${FLOW_COOKIE}\t ${pair.slice(FLOW_COOKIE.length)}`)).toStrictEqual(FLOW);
    for (const letter of ['\u2000', '\u00a0', '\u3000', '\ufeff']) {
      const code = letter.charCodeAt(0).toString(16);
      for (const name of [`${letter}${FLOW_COOKIE}`, `${FLOW_COOKIE}${letter}`]) {
        expect(flowOf(`${name}${other}`), code).toBeNull();
        for (const header of [`${name}${other}; ${pair}`, `${pair}; ${name}${other}`]) expect(flowOf(header), code).toStrictEqual(FLOW);
      }
    }
  });

  test('同じ名前のクッキーが、2つ以上あれば、null（同じ値でも・片方が、形の違う値でも）', () => {
    const pair = pairOf(FLOW);
    for (const header of [`${pair}; ${pair}`, `${pair}; ${pairOf(BARE)}`, `${FLOW_COOKIE}=x; ${pair}`, `${pair}; ${FLOW_COOKIE}=`]) expect(flowOf(header), header).toBeNull();
  });
});
