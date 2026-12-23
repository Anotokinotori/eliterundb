import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, expectTypeOf, test } from 'vitest';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { type Account, base64url, CLEARED_COOKIE, cookieOf, endSession, isVerified, readAdminSession, readEpoch, readSession, SESSION_COOKIE, SESSION_MS, sessionCookie, signedIn, startSession, tokenOf } from './session.ts';

// ログインの確かめ（DK-0069）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const EPOCH = '2026-01-01';
const NOW = 1_800_000_000_000;

/** 形の合った、作り物の合言葉（1字を、43 回）。 */
const fake = (letter: string) => letter.repeat(43);

/** 半角の空白とタブのほかの、空白の字：名前を挙げる4つと、JS の trim が落とす、残りの全部と、trim も落とさない、目に見えない字3つ。 */
const NAMED_SPACES = ['\u2000', '\u00a0', '\u3000', '\ufeff'];
const UNSEEN = ['\u0085', '\u200b', '\u2060'];
const OTHER_SPACES = [...new Set([...NAMED_SPACES, ...UNSEEN, ...Array.from({ length: 0x1_0000 }, (_, code) => String.fromCharCode(code)).filter((letter) => letter !== ' ' && letter !== '\t' && letter.trim() === '')])];
/** 目に見えない字を、落ちたときの文に出す形。 */
const shown = (text: string) => JSON.stringify(text).replace(/[^ -~]/g, (letter) => `U+${letter.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** 試験の側で、別に計算した、合言葉のハッシュ。 */
async function hashed(token: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function addAccount(id: string, admittedAt: number | null = null): Promise<void> {
  await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?, ?, ?, ?)`).bind(id, `discord-${id}`, NOW - 1000, admittedAt).run();
}

type Row = { token_hash: string; account_id: string; epoch: string; created_at: number; expires_at: number };
const rows = async () => (await db.prepare(`SELECT token_hash, account_id, epoch, created_at, expires_at FROM sessions ORDER BY created_at, account_id`).all<Row>()).results;

/** 触ると落ちる、共有のデータ（読まないことを見る）。 */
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
  // アカウントを消すと、ログインも消える（外部キー）。
  await db.prepare(`DELETE FROM accounts`).run();
});

describe('バイトの並びを、URL に使える base64 で書く（base64url）', () => {
  test('+ と / を、- と _ にし、= を付けない', () => {
    expect(base64url(new Uint8Array(0))).toBe('');
    expect(base64url(Uint8Array.of(0))).toBe('AA');
    expect(base64url(Uint8Array.of(0, 0))).toBe('AAA');
    expect(base64url(Uint8Array.of(0, 0, 0))).toBe('AAAA');
    expect(base64url(Uint8Array.of(251, 255, 254))).toBe('-__-');
    expect(base64url(new TextEncoder().encode('hello world'))).toBe('aGVsbG8gd29ybGQ');
    // 32 バイトは、3 バイトずつが 10 組（40 字）と、残りの 2 バイト（3 字）。
    expect(base64url(new Uint8Array(32).fill(255))).toBe('_'.repeat(42) + '8');
  });
});

describe('クッキーを、名前で読む（cookieOf）', () => {
  test('その名前の値を、そのまま返す（前後の、半角の空白とタブは、落とす。値の中の = は、残す。空の値は、空）', () => {
    expect(cookieOf('a=1', 'a')).toBe('1');
    expect(cookieOf('a=1; b=2; c=3', 'b')).toBe('2');
    expect(cookieOf(' a = 1 ;b=2', 'a')).toBe('1');
    expect(cookieOf('a=x=y==', 'a')).toBe('x=y==');
    expect(cookieOf('a=; b=2', 'a')).toBe('');
    expect(cookieOf('__Host-a=1', '__Host-a')).toBe('1');
  });

  test('無ければ、null（ヘッダーが無い・ほかの名前だけ・名前の一部が同じだけ・大文字と小文字が違う・= が無い）', () => {
    for (const header of [null, undefined, '', ';', 'b=1', 'aa=1', 'xa=1', 'A=1', 'a', 'a;b=1', '=1']) expect(cookieOf(header, 'a'), String(header)).toBeNull();
  });

  test('名前の前後から落とすのは、半角の空白とタブだけ。ほかの空白の字が付いた名前は、別の名前', () => {
    for (const header of ['a=1', ' a=1', 'a =1', '\ta=1', 'a\t=1', ' \t a \t =1', 'b=2;\t a=1']) expect(cookieOf(header, 'a'), shown(header)).toBe('1');
    expect(OTHER_SPACES.length).toBeGreaterThan(NAMED_SPACES.length + UNSEEN.length);
    for (const letter of OTHER_SPACES) {
      for (const name of [`${letter}a`, `a${letter}`, ` ${letter}a`, `${letter} a`, `a ${letter}`, `a${letter} `, `${letter}a${letter}`]) {
        expect(cookieOf(`${name}=1`, 'a'), shown(name)).toBeNull();
        // 決めた名前のものと並んでいれば、どちらが先でも、決めた名前のものを読む。
        for (const header of [`${name}=1; a=2`, `a=2; ${name}=1`, `${name}=1; a=2; ${name}=3`]) expect(cookieOf(header, 'a'), shown(header)).toBe('2');
      }
    }
  });

  test('値の前後から落とすのも、半角の空白とタブだけ。ほかの空白の字は、値の一部として残す', () => {
    expect(cookieOf('a= \t1\t ', 'a')).toBe('1');
    for (const letter of OTHER_SPACES) expect(cookieOf(`a= ${letter}1${letter} `, 'a'), shown(letter)).toBe(`${letter}1${letter}`);
  });

  test('長い空白の並びがあっても、字の数に見合う手間で読む', () => {
    const wide = ' '.repeat(200_000);
    expect(cookieOf(`x${wide}y=1; a=${wide}2${wide}3${wide}`, 'a')).toBe(`2${wide}3`);
  }, 2000);

  test('同じ名前が、2つ以上あれば、null（同じ値でも・片方が空でも）', () => {
    for (const header of ['a=1; a=1', 'a=1; a=2', 'a=1; b=2; a=3', 'a=; a=1', 'a=1;a=']) expect(cookieOf(header, 'a'), header).toBeNull();
  });
});

describe('クッキーから、合言葉を読む（tokenOf）', () => {
  const T = fake('a');

  test('ログインのクッキーが、1つあって、形が合えば、その値', () => {
    const headers = [`${SESSION_COOKIE}=${T}`, `other=1; ${SESSION_COOKIE}=${T}`, `${SESSION_COOKIE}=${T}; other=1`, `a=1;${SESSION_COOKIE}=${T};b=2`, `  ${SESSION_COOKIE} = ${T}  ; x=y`, `flag; ${SESSION_COOKIE}=${T}`];
    for (const header of headers) expect(tokenOf(header), header).toBe(T);
    // 使える字の全部（英数字・`-`・`_`）。
    const all = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    for (let at = 0; at < all.length; at += 43) {
      const token = all.slice(at, at + 43).padEnd(43, 'A');
      expect(tokenOf(`${SESSION_COOKIE}=${token}`), token).toBe(token);
    }
  });

  test('ヘッダーが無い・空・ほかのクッキーだけなら、null', () => {
    for (const header of [null, undefined, '', ';', 'other=1', `session=${T}`, `other=${T}`]) expect(tokenOf(header), String(header)).toBeNull();
  });

  test('名前が、1字でも違えば、読まない（大文字と小文字も、見る）', () => {
    const names = ['session', '__Secure-session', '__host-session', '__HOST-SESSION', `x${SESSION_COOKIE}`, `${SESSION_COOKIE}2`, `${SESSION_COOKIE}s`, '__Host-sessio', '__Host_session', `"${SESSION_COOKIE}"`];
    for (const name of names) expect(tokenOf(`${name}=${T}`), name).toBeNull();
  });

  test('名前の前か後ろに、ほかの空白の字が付いたクッキーは、読まない。ログインのクッキーと並んでいれば、ログインのクッキーを読む', () => {
    const U = fake('b');
    for (const letter of OTHER_SPACES) {
      for (const name of [`${letter}${SESSION_COOKIE}`, `${SESSION_COOKIE}${letter}`]) {
        expect(tokenOf(`${name}=${U}`), shown(name)).toBeNull();
        for (const header of [`${name}=${U}; ${SESSION_COOKIE}=${T}`, `${SESSION_COOKIE}=${T}; ${name}=${U}`]) expect(tokenOf(header), shown(header)).toBe(T);
      }
    }
  });

  test('値の形が違えば、null（長さ・使えない字・引用符・空）', () => {
    const values = ['', 'a', T.slice(1), `${T}a`, `${T}=`, `"${T}"`, `${T.slice(1)}+`, `${T.slice(1)}/`, `${T.slice(1)}.`, `${T.slice(1)}%`, `${T.slice(2)}=a`, `${T.slice(1)} a`, `${T.slice(1)}あ`, `${T.slice(1)}\n`, ...OTHER_SPACES.flatMap((letter) => [`${letter}${T}`, `${T}${letter}`])];
    for (const value of values) expect(tokenOf(`${SESSION_COOKIE}=${value}`), JSON.stringify(value)).toBeNull();
  });

  test('同じ名前のクッキーが、2つ以上あれば、null（同じ値でも・片方の形が違っても・どの順でも）', () => {
    const U = fake('b');
    const headers = [
      `${SESSION_COOKIE}=${T}; ${SESSION_COOKIE}=${T}`,
      `${SESSION_COOKIE}=${T}; ${SESSION_COOKIE}=${U}`,
      `${SESSION_COOKIE}=${T}; x=1; ${SESSION_COOKIE}=${U}`,
      `${SESSION_COOKIE}=bad; ${SESSION_COOKIE}=${T}`,
      `${SESSION_COOKIE}=${T}; ${SESSION_COOKIE}=bad`,
      `${SESSION_COOKIE}=; ${SESSION_COOKIE}=${T}`,
      `${SESSION_COOKIE}=${T}; ${SESSION_COOKIE}=`,
      `${SESSION_COOKIE}=${T};${SESSION_COOKIE}=${U};${SESSION_COOKIE}=${T}`,
    ];
    for (const header of headers) expect(tokenOf(header), header).toBeNull();
  });
});

describe('ログインの代を読む（readEpoch）', () => {
  test('日付の形（と、12 字までの続き）なら、読める。前後の空白は、落とす。全角は、もとの字として読む', () => {
    const ready: readonly [string, string][] = [
      ['2026-12-19', '2026-12-19'],
      ['2026-12-19-2', '2026-12-19-2'],
      ['2026-12-19T12:34', '2026-12-19T12:34'],
      ['2026-12-19.b', '2026-12-19.b'],
      ['2026-12-19abcdefghijkl', '2026-12-19abcdefghijkl'],
      ['  2026-12-19\n', '2026-12-19'],
      ['２０２６－１２－１９', '2026-12-19'],
      ['2026-12-19\u3000', '2026-12-19'],
      ['0000-00-00', '0000-00-00'],
    ];
    for (const [value, epoch] of ready) expect(readEpoch({ SESSION_EPOCH: value }), JSON.stringify(value)).toStrictEqual({ state: 'ready', epoch });
  });

  test('無ければ、missing。どちらも、代は null', () => {
    expect(readEpoch(undefined)).toStrictEqual({ state: 'missing', epoch: null });
    expect(readEpoch({})).toStrictEqual({ state: 'missing', epoch: null });
    expect(readEpoch({ SESSION_EPOCH: undefined })).toStrictEqual({ state: 'missing', epoch: null });
  });

  test('決めた書き方でなければ、unreadable（空・日付でない・続きが長い・間に空白・使えない字・文字でない値）', () => {
    const bad: readonly unknown[] = [
      '',
      ' ',
      'off',
      '1',
      'a',
      '2026-12-1',
      '2026-1-19',
      '026-12-19',
      '2026/12/19',
      '20261219',
      '2026-12-19abcdefghijklm',
      '2026-12-19 2',
      '2026-12-19_2',
      '2026-12-19/2',
      '2026-12-19+2',
      '2026-12-19あ',
      'x2026-12-19',
      '"2026-12-19"',
      '2026-12-19\n2026-12-20',
      // 長音・マイナスの記号は、NFKC でも、`-` にならない。
      '2026ー12ー19',
      '2026−12−19',
      null,
      0,
      20261219,
      true,
      {},
      ['2026-12-19'],
    ];
    for (const value of bad) expect(readEpoch({ SESSION_EPOCH: value }), JSON.stringify(value)).toStrictEqual({ state: 'unreadable', epoch: null });
  });
});

describe('クッキーの書き方', () => {
  test('付けるとき：本体専用（__Host-・Secure・Path=/・Domain 無し）・ページから読めない・同じサイトからだけ・90 日', () => {
    expect(SESSION_COOKIE).toBe('__Host-session');
    expect(SESSION_MS).toBe(90 * 24 * 60 * 60 * 1000);
    expect(sessionCookie(fake('a'))).toBe(`__Host-session=${fake('a')}; Max-Age=7776000; Path=/; Secure; HttpOnly; SameSite=Strict`);
    // 残りの長さを渡せば、その秒数（切り捨て。もう切れていれば、0）。
    expect(sessionCookie(fake('a'), 61_999)).toBe(`__Host-session=${fake('a')}; Max-Age=61; Path=/; Secure; HttpOnly; SameSite=Strict`);
    expect(sessionCookie(fake('a'), 999)).toContain('; Max-Age=0; ');
    expect(sessionCookie(fake('a'), -5000)).toContain('; Max-Age=0; ');
  });

  test('消すとき：同じ名前・同じ決まりで、値を空にして、すぐ切らす', () => {
    expect(CLEARED_COOKIE).toBe('__Host-session=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Strict');
  });

  test('付けたクッキーを、ブラウザが送り返す形（名前=値）から、同じ合言葉が読める', () => {
    const pair = sessionCookie(fake('c')).split(';')[0] ?? '';
    expect(tokenOf(pair)).toBe(fake('c'));
    expect(tokenOf(CLEARED_COOKIE.split(';')[0] ?? '')).toBeNull();
  });
});

describe('ログインを作る・確かめる・消す', () => {
  test('作る：合言葉は、43 字で、毎回違う。共有のデータには、ハッシュ・アカウント・代・作った時刻・切れる時刻だけ', async () => {
    await addAccount('acc-1');
    const first = await startSession(db, 'acc-1', EPOCH, NOW);
    const second = await startSession(db, 'acc-1', EPOCH, NOW + 1);
    expect(first).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(second).not.toBe(first);
    expect(await rows()).toStrictEqual([
      { token_hash: await hashed(first), account_id: 'acc-1', epoch: EPOCH, created_at: NOW, expires_at: NOW + SESSION_MS },
      { token_hash: await hashed(second), account_id: 'acc-1', epoch: EPOCH, created_at: NOW + 1, expires_at: NOW + 1 + SESSION_MS },
    ]);
    // 合言葉そのものは、どの表にも、無い。
    expect(JSON.stringify(await rows())).not.toContain(first);
    expect(JSON.stringify((await db.prepare(`SELECT * FROM accounts`).all()).results)).not.toContain(first);
  });

  test('合言葉は、でたらめ（100 個作って、重ならない。同じ字ばかりでも、ない）', async () => {
    await addAccount('acc-1');
    const tokens = new Set<string>();
    for (let i = 0; i < 100; i++) tokens.add(await startSession(db, 'acc-1', EPOCH, NOW + i));
    expect(tokens.size).toBe(100);
    for (const token of tokens) expect(new Set(token).size, token).toBeGreaterThan(8);
  });

  test('確かめる：合えば、アカウントの番号と、入室を許可されているか', async () => {
    await addAccount('acc-1');
    await addAccount('acc-2', NOW - 5);
    const one = await startSession(db, 'acc-1', EPOCH, NOW);
    const two = await startSession(db, 'acc-2', EPOCH, NOW);
    expect(await readSession(db, one, EPOCH, NOW)).toEqual({ id: 'acc-1', admitted: false, suspended: false, withdrawing: null });
    expect(await readSession(db, two, EPOCH, NOW)).toEqual({ id: 'acc-2', admitted: true, suspended: false, withdrawing: null });
    // 入室の許可は、確かめるたびに、今の値を読む（許可・取り消しが、すぐ効く）。
    await db.prepare(`UPDATE accounts SET admitted_at = ? WHERE id = ?`).bind(NOW, 'acc-1').run();
    await db.prepare(`UPDATE accounts SET admitted_at = NULL WHERE id = ?`).bind('acc-2').run();
    expect(await readSession(db, one, EPOCH, NOW)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    expect(await readSession(db, two, EPOCH, NOW)).toEqual({ id: 'acc-2', admitted: false, suspended: false, withdrawing: null });
  });

  test('確かめる：知らない合言葉・ハッシュそのものを出したときは、null', async () => {
    await addAccount('acc-1');
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    expect(await readSession(db, fake('z'), EPOCH, NOW)).toBeNull();
    // 共有のデータを読めた人が、ハッシュを、合言葉として出しても、通らない。
    expect(await readSession(db, await hashed(token), EPOCH, NOW)).toBeNull();
    expect(await readSession(db, token, EPOCH, NOW)).not.toBeNull();
  });

  test('確かめる：切れる時刻の、手前まで通る。その時刻からは、null', async () => {
    await addAccount('acc-1');
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    expect(await readSession(db, token, EPOCH, NOW + SESSION_MS - 1)).not.toBeNull();
    expect(await readSession(db, token, EPOCH, NOW + SESSION_MS)).toBeNull();
    expect(await readSession(db, token, EPOCH, NOW + SESSION_MS + 1)).toBeNull();
    // 使っても、延びない。
    expect((await rows())[0]?.expires_at).toBe(NOW + SESSION_MS);
  });

  test('確かめる：作ったときの代と、今の代が違えば、null（代を変えると、全員分が切れる。戻すと、また通る）', async () => {
    await addAccount('acc-1');
    await addAccount('acc-2', NOW);
    const before = [await startSession(db, 'acc-1', EPOCH, NOW), await startSession(db, 'acc-2', EPOCH, NOW)];
    for (const token of before) {
      expect(await readSession(db, token, '2026-01-02', NOW)).toBeNull();
      expect(await readSession(db, token, `${EPOCH}-2`, NOW)).toBeNull();
      expect(await readSession(db, token, '', NOW)).toBeNull();
    }
    // 新しい代で作ったログインは、通る。共有のデータは、代を変えただけでは、書き換わらない。
    const after = await startSession(db, 'acc-1', '2026-01-02', NOW);
    expect(await readSession(db, after, '2026-01-02', NOW)).toEqual({ id: 'acc-1', admitted: false, suspended: false, withdrawing: null });
    expect(await readSession(db, after, EPOCH, NOW)).toBeNull();
    expect((await rows()).map((row) => row.epoch)).toStrictEqual([EPOCH, '2026-01-02', EPOCH]);
    for (const token of before) expect(await readSession(db, token, EPOCH, NOW)).not.toBeNull();
  });

  test('消す：そのログインだけが、消える。知らない合言葉では、何も消えない', async () => {
    await addAccount('acc-1');
    await addAccount('acc-2');
    const mine = await startSession(db, 'acc-1', EPOCH, NOW);
    const other = await startSession(db, 'acc-1', EPOCH, NOW + 1);
    const theirs = await startSession(db, 'acc-2', EPOCH, NOW + 2);
    await endSession(db, fake('z'));
    expect(await rows()).toHaveLength(3);
    await endSession(db, mine);
    expect(await readSession(db, mine, EPOCH, NOW + 3)).toBeNull();
    expect(await readSession(db, other, EPOCH, NOW + 3)).toEqual({ id: 'acc-1', admitted: false, suspended: false, withdrawing: null });
    expect(await readSession(db, theirs, EPOCH, NOW + 3)).toEqual({ id: 'acc-2', admitted: false, suspended: false, withdrawing: null });
    expect((await rows()).map((row) => row.token_hash)).toStrictEqual([await hashed(other), await hashed(theirs)]);
    // もう一度消しても、何も起きない。
    await endSession(db, mine);
    expect(await rows()).toHaveLength(2);
  });

  test('作るときに、そのアカウントの、切れたログインだけを、掃除する（切れていないもの・ほかのアカウントのものは、残す）', async () => {
    await addAccount('acc-1');
    await addAccount('acc-2');
    const old = await startSession(db, 'acc-1', EPOCH, NOW);
    const live = await startSession(db, 'acc-1', EPOCH, NOW + 10);
    const theirs = await startSession(db, 'acc-2', EPOCH, NOW);
    // `old` と `theirs` が、ちょうど切れる時刻に、acc-1 が、ログインする。
    const fresh = await startSession(db, 'acc-1', EPOCH, NOW + SESSION_MS);
    expect((await rows()).map((row) => row.token_hash).sort()).toStrictEqual([await hashed(live), await hashed(theirs), await hashed(fresh)].sort());
    expect(await readSession(db, old, EPOCH, NOW)).toBeNull();
  });

  test('アカウントの無い番号では、作れない（投げる）。掃除も、戻る', async () => {
    await addAccount('acc-1');
    await startSession(db, 'acc-1', EPOCH, NOW);
    await expect(startSession(db, 'acc-nope', EPOCH, NOW)).rejects.toThrow();
    expect(await rows()).toHaveLength(1);
    // 取引は、1つ：あとの文（入れる）が落ちれば、先の文（掃除）も、戻る。
    const twice: SharedDb = {
      prepare: (sql) => db.prepare(sql.startsWith('INSERT INTO sessions') ? `INSERT INTO sessions (token_hash, account_id, epoch, created_at, expires_at) VALUES (NULL, ?2, ?3, ?4, ?5 + length(?1))` : sql),
      batch: (statements) => db.batch(statements),
    };
    await expect(startSession(twice, 'acc-1', EPOCH, NOW + SESSION_MS)).rejects.toThrow();
    expect(await rows()).toHaveLength(1);
  });

  test('アカウントを消すと、そのログインも消える（ほかのアカウントのものは、残る）', async () => {
    await addAccount('acc-1');
    await addAccount('acc-2');
    const gone = await startSession(db, 'acc-1', EPOCH, NOW);
    const kept = await startSession(db, 'acc-2', EPOCH, NOW);
    await db.prepare(`DELETE FROM accounts WHERE id = ?`).bind('acc-1').run();
    expect(await readSession(db, gone, EPOCH, NOW)).toBeNull();
    expect(await readSession(db, kept, EPOCH, NOW)).toEqual({ id: 'acc-2', admitted: false, suspended: false, withdrawing: null });
    expect((await rows()).map((row) => row.account_id)).toStrictEqual(['acc-2']);
  });
});

describe('確かめたアカウントの値（Account）', () => {
  /** ログインを作って、確かめたアカウントを受け取る。 */
  async function verifiedOf(id: string): Promise<Account> {
    await addAccount(id, NOW);
    const account = await readSession(db, await startSession(db, id, EPOCH, NOW), EPOCH, NOW);
    if (account === null) throw new Error('unexpected');
    return account;
  }

  test('ログインの確かめが作った値そのものだけが、確かめた値（isVerified）。型だけを名乗らせた値・写した値・元にした値・クラスをたどって作り直した値は、違う', async () => {
    const account = await verifiedOf('acc-1');
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて写した値を、わざと作る。
    const copied = { ...account };
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて、番号を替えた値を、わざと作る。
    const swapped = { ...account, id: 'acc-2' };
    expect(isVerified(account)).toBe(true);
    const token = await startSession(db, 'acc-1', EPOCH, NOW + 1);
    expect(isVerified(await signedIn({ DB: db, SESSION_EPOCH: EPOCH }, `${SESSION_COOKIE}=${token}`, NOW + 1))).toBe(true);
    const others: readonly (readonly [string, unknown])[] = [
      ['null', null],
      ['undefined', undefined],
      ['文字', 'acc-1'],
      ['数', 42],
      ['真偽', true],
      ['関数', () => account],
      ['空の入れ物', {}],
      ['並び', [account]],
      ['番号と欄だけの値', { id: 'acc-1', admitted: true, suspended: false, withdrawing: null }],
      ['型だけを名乗らせた値', { id: 'acc-1', admitted: true, suspended: false, withdrawing: null } as Account],
      ['広げて写した値', copied],
      ['広げて、番号を替えた値', swapped],
      ['写し', structuredClone(account)],
      ['JSON を通した値', JSON.parse(JSON.stringify(account))],
      ['作られた値を、もとにした値', Object.create(account)],
      ['作られた値を、もとにして、番号を替えた値', Object.create(account, { id: { value: 'acc-2', enumerable: true } })],
      ['同じクラスを名乗るが、作る所を通っていない値', Object.assign(Object.create(Object.getPrototypeOf(account) as object), { id: 'acc-2', admitted: true, suspended: false, withdrawing: null })],
      ['作られた値から、クラスをたどって、作り直した値', new (account.constructor as new (id: string, admitted: boolean) => Account)('acc-2', true)],
      ['作られた値から、クラスをたどって、同じ番号で、作り直した値', new (account.constructor as new (id: string, admitted: boolean) => Account)('acc-1', true)],
      ['包んだ値', new Proxy(account, {})],
    ];
    for (const [name, other] of others) expect(isVerified(other), name).toBe(false);
  });

  test('作られた値は、書き換えられない（代入・Object.assign は、投げる）。持つのは、番号と、入室の欄と、止めの欄と、退会の予約だけ（印は、写しにも、JSON にも、出ない）', async () => {
    const account = await verifiedOf('acc-1');
    expect(Object.isFrozen(account)).toBe(true);
    expect(() => Object.assign(account, { id: 'acc-2' })).toThrow(TypeError);
    expect(() => Object.assign(account, { admitted: false, suspended: false, withdrawing: null })).toThrow(TypeError);
    expect(() => Object.assign(account, { extra: 1 })).toThrow(TypeError);
    expect(() => {
      (account as { id: string }).id = 'acc-2';
    }).toThrow(TypeError);
    expect(account).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    expect(Object.keys(account)).toStrictEqual(['id', 'admitted', 'suspended', 'withdrawing']);
    expect(Object.getOwnPropertySymbols(account)).toStrictEqual([]);
    expect(structuredClone(account)).toStrictEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    expect(JSON.stringify(account)).toBe('{"id":"acc-1","admitted":true,"suspended":false,"withdrawing":null}');
  });

  test('型：番号と欄だけの値・広げて写した値（番号を替えても、替えなくても）は、アカウントとして渡せない。欄には、代入できない', async () => {
    const account = await verifiedOf('acc-1');
    const take = (given: Account) => given.id;
    expect(take(account)).toBe('acc-1');
    // @ts-expect-error 番号と欄だけの値は、渡せない。
    expect(take({ id: 'acc-2', admitted: true, suspended: false, withdrawing: null })).toBe('acc-2');
    // @ts-expect-error 型の上の印と、同じ名前の欄を足した値も、渡せない。
    expect(take({ id: 'acc-2', admitted: true, verified: true })).toBe('acc-2');
    // @ts-expect-error 値から、クラスをたどって作る書き方は、型を名乗らせないと、書けない。
    expect(() => new account.constructor('acc-2', true)).not.toThrow();
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて、番号を替えた値を、わざと作る。
    const swapped = { ...account, id: 'acc-2' };
    // @ts-expect-error 広げて、番号を替えた値は、渡せない（要求から取った番号に、すり替えられない）。
    expect(take(swapped)).toBe('acc-2');
    // oxlint-disable-next-line typescript/no-misused-spread -- 広げて写した値を、わざと作る。
    const copied = { ...account };
    // @ts-expect-error 広げて写しただけの値も、渡せない。
    expect(take(copied)).toBe('acc-1');
    expect(() => {
      // @ts-expect-error 番号には、代入できない。
      account.id = 'acc-2';
    }).toThrow(TypeError);
    expect(() => {
      // @ts-expect-error 入室の欄には、代入できない。
      account.admitted = false;
    }).toThrow(TypeError);
    expectTypeOf<Account['id']>().toEqualTypeOf<string>();
    expectTypeOf<Account['admitted']>().toEqualTypeOf<boolean>();
    expectTypeOf(isVerified).guards.toEqualTypeOf<Account>();
  });
});

describe('要求の主（signedIn）', () => {
  const cookieOf = (token: string) => `${SESSION_COOKIE}=${token}`;

  test('ログインしていれば、そのアカウント', async () => {
    await addAccount('acc-1', NOW);
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    expect(await signedIn({ DB: db, SESSION_EPOCH: EPOCH }, cookieOf(token), NOW)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    expect(await signedIn({ DB: db, SESSION_EPOCH: EPOCH }, `x=1; ${cookieOf(token)}`, NOW + SESSION_MS - 1)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    // 切れた・代が違う・知らない合言葉は、null。
    expect(await signedIn({ DB: db, SESSION_EPOCH: EPOCH }, cookieOf(token), NOW + SESSION_MS)).toBeNull();
    expect(await signedIn({ DB: db, SESSION_EPOCH: '2026-01-02' }, cookieOf(token), NOW)).toBeNull();
    expect(await signedIn({ DB: db, SESSION_EPOCH: EPOCH }, cookieOf(fake('z')), NOW)).toBeNull();
  });

  test('クッキーが無い・形が違う・2つあるときは、共有のデータを読まずに、null', async () => {
    const T = fake('a');
    for (const cookie of [null, undefined, '', 'other=1', cookieOf('short'), `${cookieOf(T)}; ${cookieOf(T)}`]) {
      expect(await signedIn({ DB: untouchable, SESSION_EPOCH: EPOCH }, cookie, NOW), String(cookie)).toBeNull();
      expect(await signedIn({ SESSION_EPOCH: EPOCH }, cookie, NOW), String(cookie)).toBeNull();
    }
  });

  test('代が、無い・読めないときは、形の合ったクッキーがあっても、共有のデータを読まずに、null（だれも、ログインしていない扱い）', async () => {
    await addAccount('acc-1');
    const token = await startSession(db, 'acc-1', EPOCH, NOW);
    for (const epoch of [undefined, '', 'nope', '2026-12-1', 0, null]) {
      expect(await signedIn({ DB: untouchable, SESSION_EPOCH: epoch }, cookieOf(token), NOW), String(epoch)).toBeNull();
    }
    expect(await signedIn({ DB: untouchable }, cookieOf(token), NOW)).toBeNull();
    expect(await signedIn(undefined, cookieOf(token), NOW)).toBeNull();
  });

  test('確かめられないとき（共有のデータの縛りが無い・読めない）は、投げる（null にしない）', async () => {
    const cookie = cookieOf(fake('a'));
    await expect(signedIn({ SESSION_EPOCH: EPOCH }, cookie, NOW)).rejects.toThrow('shared data is not bound');
    await expect(signedIn({ DB: untouchable, SESSION_EPOCH: EPOCH }, cookie, NOW)).rejects.toThrow('must not be used');
  });
});

describe('退会の予約を、ログインの確かめと同じ読みで、読む（DK-0082）', () => {
  test('予約があれば、選んだ時刻と、消す時刻。無ければ、null。ほかの人の予約は、出ない。期限を過ぎていても・消し始めていても、行があるあいだは、出る', async () => {
    await addAccount('acc-1', NOW);
    await addAccount('acc-2', NOW);
    const [one, two] = [await startSession(db, 'acc-1', EPOCH, NOW), await startSession(db, 'acc-2', EPOCH, NOW)];
    for (const [dueAt, erasingAt] of [
      [NOW + 1, null],
      [NOW - 1, null],
      [NOW - 1, NOW - 1],
    ] as const) {
      await db.prepare(`DELETE FROM withdrawals`).run();
      await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES ('acc-1', ?, ?, ?)`).bind(NOW - 5, dueAt, erasingAt).run();
      const expected = { id: 'acc-1', admitted: true, suspended: false, withdrawing: { requestedAt: NOW - 5, dueAt } };
      const seen = await readSession(db, one, EPOCH, NOW);
      expect(seen).toEqual(expected);
      expect(Object.isFrozen(seen?.withdrawing)).toBe(true);
      // 管理の道のための読みでも、同じ。
      expect((await readAdminSession(db, one, EPOCH, NOW))?.account).toEqual(expected);
      expect((await readSession(db, two, EPOCH, NOW))?.withdrawing).toBeNull();
    }
  });
});

describe('利用を止められているかを、ログインの確かめと同じ読みで、読む（DK-0074）', () => {
  const ONE = '600000000000000001';
  const TWO = '600000000000000002';
  const tokens = { one: '', two: '' };
  /** その番号の止めを、置く（前の行は、消す）。`endsAt` が null なら、期限が無い。 */
  const stop = async (discordId: string, endsAt: number | null) => {
    await db.prepare(`DELETE FROM suspensions WHERE discord_id = ?`).bind(discordId).run();
    await db.prepare(`INSERT INTO suspensions (discord_id, suspended_at, ends_at) VALUES (?, ?, ?)`).bind(discordId, NOW - 5, endsAt).run();
  };

  beforeEach(async () => {
    await db.prepare(`DELETE FROM suspensions`).run();
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-1', ?, ?, ?), ('acc-2', ?, ?, NULL)`).bind(ONE, NOW, NOW, TWO, NOW).run();
    tokens.one = await startSession(db, 'acc-1', EPOCH, NOW);
    tokens.two = await startSession(db, 'acc-2', EPOCH, NOW);
  });

  test('止めが無ければ、false。期限の無い止め・期限が、今より先の止めは、true。期限が、今ちょうど・過ぎた止めは、false', async () => {
    expect(await readSession(db, tokens.one, EPOCH, NOW)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    const cases: readonly [number | null, boolean][] = [
      [null, true],
      [NOW + 1, true],
      [NOW + SESSION_MS * 10, true],
      [NOW, false],
      [NOW - 1, false],
      [0, false],
    ];
    for (const [endsAt, suspended] of cases) {
      await stop(ONE, endsAt);
      expect(await readSession(db, tokens.one, EPOCH, NOW), String(endsAt)).toEqual({ id: 'acc-1', admitted: true, suspended, withdrawing: null });
      // 管理の道のための読みでも、同じ（アカウントの値は、同じ形）。
      expect((await readAdminSession(db, tokens.one, EPOCH, NOW))?.account, String(endsAt)).toEqual({ id: 'acc-1', admitted: true, suspended, withdrawing: null });
    }
  });

  test('止めは、その Discord の番号の人にだけ、効く（ほかの人・アカウントの無い番号の止めは、効かない）。入室の欄は、変わらない', async () => {
    await stop(TWO, null);
    await stop('600000000000000009', null);
    expect(await readSession(db, tokens.one, EPOCH, NOW)).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
    expect(await readSession(db, tokens.two, EPOCH, NOW)).toEqual({ id: 'acc-2', admitted: false, suspended: true, withdrawing: null });
    expect((await readAdminSession(db, tokens.two, EPOCH, NOW))?.account).toEqual({ id: 'acc-2', admitted: false, suspended: true, withdrawing: null });
    expect((await readAdminSession(db, tokens.one, EPOCH, NOW))?.account).toEqual({ id: 'acc-1', admitted: true, suspended: false, withdrawing: null });
  });

  test('止めの期限は、確かめに渡した時刻で見る（同じ止めが、時刻が進むと、効かなくなる）。止められていても、ログインは、確かめられる（切れない）', async () => {
    await stop(ONE, NOW + 1000);
    expect((await readSession(db, tokens.one, EPOCH, NOW + 999))?.suspended).toBe(true);
    expect((await readSession(db, tokens.one, EPOCH, NOW + 1000))?.suspended).toBe(false);
    expect(isVerified(await readSession(db, tokens.one, EPOCH, NOW + 999))).toBe(true);
  });

  test('止めの欄が、0 と読めなかった行は、止められている、として扱う（確かめられないときは、通さない）', async () => {
    /** 読みに、決めた行を返す、共有のデータ。 */
    const answering = (suspended: unknown): SharedDb => {
      const statement: SharedStatement = {
        bind: () => statement,
        first: <T>() => Promise.resolve({ id: 'acc-1', admitted_at: NOW, suspended, discord_id: ONE, session: 'hash', challenge: null, challenge_expires_at: null, checked_until: null } as T),
        all: () => Promise.reject(new Error('must not be used')),
        run: () => Promise.reject(new Error('must not be used')),
      };
      return { prepare: () => statement, batch: () => Promise.reject(new Error('must not be used')) };
    };
    for (const [suspended, expected] of [
      [0, false],
      [1, true],
      [2, true],
      [null, true],
      [undefined, true],
      ['0', true],
      [false, true],
    ] as const) {
      expect((await readSession(answering(suspended), tokens.one, EPOCH, NOW))?.suspended, String(suspended)).toBe(expected);
      expect((await readAdminSession(answering(suspended), tokens.one, EPOCH, NOW))?.account.suspended, String(suspended)).toBe(expected);
    }
  });

  test('共有のデータへ送る文は、1つのまま（止めを読むための、別の読みは、しない）', async () => {
    await stop(ONE, null);
    const sent: string[] = [];
    const watched: SharedDb = {
      prepare: (sql) => {
        sent.push(sql);
        return db.prepare(sql);
      },
      batch: (statements) => db.batch(statements),
    };
    expect((await readSession(watched, tokens.one, EPOCH, NOW))?.suspended).toBe(true);
    expect((await readAdminSession(watched, tokens.one, EPOCH, NOW))?.account.suspended).toBe(true);
    expect(sent).toHaveLength(2);
  });
});
