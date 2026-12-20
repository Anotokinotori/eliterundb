import { REFUSALS, isRefusalCode, readReply } from '@eliterundb/api-contract';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { failure, failureOf, refusal, reportFailure, sealed } from './refuse.ts';

// 断りの答えと、落ちた所の記録（DK-0064）。

afterEach(() => {
  vi.restoreAllMocks();
});

describe('断りの答え（refusal）', () => {
  test('状態の番号は約束事の表のとおり。本文は、名前だけの JSON', async () => {
    for (const [code, status] of Object.entries(REFUSALS)) {
      if (!isRefusalCode(code)) throw new Error(code);
      const res = refusal(code);
      expect(res.status, code).toBe(status);
      expect(res.headers.get('content-type'), code).toMatch(/^application\/json(;|$)/);
      expect(await res.text(), code).toBe(`{"error":"${code}"}`);
    }
  });

  test('画面の読み方で読むと、failed は offline、busy は busy（待ち時間なし）、ほかは、その名前の refused（止めている、の 503 も）', async () => {
    for (const code of Object.keys(REFUSALS)) {
      if (!isRefusalCode(code)) throw new Error(code);
      const expected = code === 'failed' ? { type: 'offline' } : code === 'busy' ? { type: 'busy', retryAfterMs: null } : { type: 'refused', code };
      expect(await readReply(refusal(code)), code).toStrictEqual(expected);
    }
  });
});

// 共有のデータ（D1）の、その日の枠が尽きたときの、誤りの文（Cloudflare の文書にある文。DK-0068）。
const READ_LIMIT = "Your account has exceeded D1's free tier daily row read limit.";
const WRITE_LIMIT = "Your account has exceeded D1's free tier daily row write limit.";

describe('落ちたときの断り（failureOf・failure）', () => {
  test('共有のデータの、その日の枠が尽きた誤りは、busy。前に、D1 の印が付いていても・もと（cause）に入っていても', () => {
    const busy: readonly unknown[] = [
      new Error(READ_LIMIT),
      new Error(WRITE_LIMIT),
      new Error(`D1_ERROR: ${READ_LIMIT}`),
      new Error(`D1_ERROR: ${WRITE_LIMIT}: SQLITE_ERROR`),
      new Error(READ_LIMIT.toUpperCase()),
      // 語の並びが違っても、3つの語（exceeded・daily・limit）があれば、拾う。
      new Error('D1 daily limit exceeded'),
      new Error('D1_ERROR: failed', { cause: new Error(READ_LIMIT) }),
      new Error('outer', { cause: new Error('middle', { cause: new Error(WRITE_LIMIT) }) }),
      new TypeError(READ_LIMIT),
    ];
    for (const error of busy) expect(failureOf(error), String(error)).toBe('busy');
  });

  test('ほかの誤りは、failed（語が、1つでも欠ける・Error でない値・もとが、4 段より深い・もとが、Error でない）', () => {
    const deep = new Error('1', { cause: new Error('2', { cause: new Error('3', { cause: new Error('4', { cause: new Error(READ_LIMIT) }) }) }) });
    const failed: readonly unknown[] = [
      new Error('D1_ERROR: no such table: accounts: SQLITE_ERROR'),
      new Error('shared data is not bound'),
      new Error(''),
      new Error('exceeded daily'),
      new Error('daily limit'),
      new Error('exceeded limit'),
      new Error('D1_ERROR: failed', { cause: READ_LIMIT }),
      new Error('D1_ERROR: failed', { cause: { message: READ_LIMIT } }),
      deep,
      READ_LIMIT,
      { message: READ_LIMIT },
      null,
      undefined,
      429,
    ];
    for (const error of failed) expect(failureOf(error), String(error)).toBe('failed');
    // 4 段めまでは、見る。
    expect(failureOf(new Error('1', { cause: new Error('2', { cause: new Error('3', { cause: new Error(READ_LIMIT) }) }) }))).toBe('busy');
  });

  test('もとが、自分を指していても、止まる', () => {
    const loop = new Error('loop');
    loop.cause = loop;
    expect(failureOf(loop)).toBe('failed');
  });

  test('決まった文の例外に替える（sealed）：落ちた訳の読みは、もとと同じ。もとの、メッセージ・種類の名前・もと（cause）は、運ばない', () => {
    const SECRET = 'ここの文字は、運ばない';
    const failed: readonly unknown[] = [new Error(SECRET), new TypeError(`exceeded daily ${SECRET}`), new Error('outer', { cause: SECRET }), SECRET, { message: READ_LIMIT }, null, undefined];
    for (const error of failed) {
      const made = sealed(error);
      expect(made, String(error)).toBeInstanceOf(Error);
      expect({ name: made.name, message: made.message, cause: made.cause, own: Object.keys(made) }, String(error)).toStrictEqual({ name: 'Error', message: 'failed', cause: undefined, own: [] });
      expect(failureOf(made), String(error)).toBe('failed');
    }
    const busy: readonly unknown[] = [new Error(READ_LIMIT), new TypeError(`${WRITE_LIMIT} ${SECRET}`), new Error(SECRET, { cause: new Error(WRITE_LIMIT) })];
    for (const error of busy) {
      const made = sealed(error);
      expect({ name: made.name, message: made.message, cause: made.cause, own: Object.keys(made) }, String(error)).toStrictEqual({ name: 'Error', message: 'exceeded daily limit', cause: undefined, own: [] });
      expect(failureOf(made), String(error)).toBe('busy');
    }
    // 替えた例外は、もとの例外そのものではない（もとを、書き換えない）。
    const original = new Error(SECRET);
    expect(sealed(original)).not.toBe(original);
    expect(original.message).toBe(SECRET);
  });

  test('failed の答え：状態 500・名前だけの本文。待ち時間は、付けない。中身は、出さない', async () => {
    const res = failure(new Error('secret detail'), Date.UTC(2026, 0, 1, 12));
    expect(res.status).toBe(500);
    expect(res.headers.get('retry-after')).toBeNull();
    expect(await res.text()).toBe('{"error":"failed"}');
    expect(failure('text').status).toBe(500);
  });

  test('busy の答え：状態 429・名前だけの本文・枠が戻る時刻（UTC の 0 時）の 60 秒あとまでの待ち時間（秒）', async () => {
    const at = (h: number, m = 0, s = 0, ms = 0) => Date.UTC(2026, 11, 19, h, m, s, ms);
    const cases: readonly [number, string][] = [
      [at(0), String(24 * 3600 + 60)],
      [at(0, 0, 0, 1), String(24 * 3600 + 60)],
      [at(0, 0, 1), String(24 * 3600 - 1 + 60)],
      [at(12), String(12 * 3600 + 60)],
      [at(23, 59, 59), '61'],
      [at(23, 59, 59, 999), '61'],
      [at(23, 59, 59, 1), '61'],
    ];
    for (const [now, seconds] of cases) {
      const res = failure(new Error(READ_LIMIT), now);
      expect(res.status, String(now)).toBe(429);
      expect(res.headers.get('retry-after'), String(now)).toBe(seconds);
      expect(await res.text(), String(now)).toBe('{"error":"busy"}');
    }
    // 画面の読み方で読むと、busy と、その待ち時間。
    expect(await readReply(failure(new Error(WRITE_LIMIT), at(12)))).toStrictEqual({ type: 'busy', retryAfterMs: (12 * 3600 + 60) * 1000 });
    // 時刻を渡さなければ、今の時刻から。
    const seconds = Number(failure(new Error(READ_LIMIT)).headers.get('retry-after'));
    expect(seconds).toBeGreaterThan(60);
    expect(seconds).toBeLessThanOrEqual(24 * 3600 + 60);
  });
});

describe('落ちた所の記録（reportFailure）', () => {
  // 出すのは、位置（ファイル:行:桁）だけ。関数の名前も、「at」も、出さない。
  const FRAME = /^[^\s()]+:\d+:\d+$/;
  const spy = () => vi.spyOn(console, 'error').mockImplementation(() => undefined);

  test('例外の種類の名前と、位置だけを出す。メッセージは出さない', () => {
    const error = spy();
    reportFailure(new TypeError('利用者の値 secret-123'));
    expect(error).toHaveBeenCalledTimes(1);
    const [head, name, ...frames] = error.mock.calls[0] ?? [];
    expect(head).toBe('api failed');
    expect(name).toBe('TypeError');
    expect(frames.length).toBeGreaterThan(0);
    for (const frame of frames) expect(frame).toMatch(FRAME);
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret-123');
  });

  test('頭の語は、渡したもの（渡さなければ、api failed）。投げられた値が、例外でないときも、同じ', () => {
    const error = spy();
    reportFailure(new TypeError('利用者の値 secret-123'), 'user store failed');
    reportFailure('文字', 'user store failed');
    reportFailure('文字');
    expect(error.mock.calls.map((call) => call.slice(0, 2))).toStrictEqual([
      ['user store failed', 'TypeError'],
      ['user store failed', 'string'],
      ['api failed', 'string'],
    ]);
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret-123');
  });

  test('位置は、8つまで。位置の行の形でない行は、出さない', () => {
    const error = spy();
    const failure = new Error('x');
    const frames = Array.from({ length: 12 }, (_, i) => `    at f${i} (index.js:${i + 1}:${i + 2})`);
    const positions = Array.from({ length: 12 }, (_, i) => `index.js:${i + 1}:${i + 2}`);
    // 字下げの無い行・位置のあとに続きのある行・位置の無い行・位置の中に空白や括弧のある行は、拾わない。
    const skipped = ['at m (index.js:1:2)', '    at m (index.js:1:2) secret', '    at new Promise (<anonymous>)', '    at native', '    at f (eval at g (index.js:1:2), <anonymous>:3:4)', '    at a b:1:2', '    at async a b:1:2', '    at async async index.js:1:2', '    at await index.js:1:2', '    at x (a b.js:1:2)', '    at f(x):1:2', '    was at index.js:1:2', 'x    at f (index.js:1:2)'];
    failure.stack = ['Error: x', ...skipped, ...frames].join('\n');
    reportFailure(failure);
    expect(error.mock.calls[0]).toStrictEqual(['api failed', 'Error', ...positions.slice(0, 8)]);
  });

  test('関数の名前は、出さない（実行中に決まる文字が、入りうる）。位置だけを取り出す', () => {
    const error = spy();
    const failure = new Error('x');
    failure.stack = [
      'Error: x',
      '    at Object.handler [as alice_secret] (index.js:23681:11)',
      '    at async alice_secret (file:///srv/index.js:3:4)',
      '    at new alice_secret (index.js:5:6)',
      '    at alice secret (index.js:7:8)',
      '    at index.js:9:10',
      // 待っていた、名前の無い関数（道や、部品の関数は、ふつう、この形）。
      '    at async file:///srv/index.js:11:12',
      '    at async index.js:13:14',
    ].join('\n');
    reportFailure(failure);
    expect(error.mock.calls[0]).toStrictEqual(['api failed', 'Error', 'index.js:23681:11', 'file:///srv/index.js:3:4', 'index.js:5:6', 'index.js:7:8', 'index.js:9:10', 'file:///srv/index.js:11:12', 'index.js:13:14']);
    expect(JSON.stringify(error.mock.calls)).not.toContain('alice');
    // 本物の例外でも：値から作った名前で呼んだ関数の名前が、出ない。
    error.mockClear();
    const table: Record<string, () => never> = {};
    table['alice_secret'] = () => {
      throw new Error('y');
    };
    try {
      table['alice_secret']?.();
    } catch (thrown) {
      reportFailure(thrown);
    }
    expect(error.mock.calls[0]?.slice(0, 2)).toStrictEqual(['api failed', 'Error']);
    expect((error.mock.calls[0] ?? []).length).toBeGreaterThan(2);
    expect(JSON.stringify(error.mock.calls)).not.toContain('alice');
  });

  test('待っていた、名前の無い関数の位置も、出る（本物の例外で。落ちた道を、辿れる）', async () => {
    const error = spy();
    const later = async (): Promise<never> => {
      await Promise.resolve();
      throw new Error('z');
    };
    let raw = '';
    try {
      await (async () => {
        await later();
      })();
    } catch (thrown) {
      raw = thrown instanceof Error && typeof thrown.stack === 'string' ? thrown.stack : '';
      reportFailure(thrown);
    }
    // 実行環境が、待っていた、名前の無い関数を、「at async 位置」と書くこと（書かなくなったら、ここで分かる）。
    const waited = raw
      .split('\n')
      .slice(0, 9)
      .filter((line) => /^\s+at async [^\s()]+:\d+:\d+$/.test(line))
      .map((line) => line.replace(/^\s+at async /, ''));
    expect(waited.length).toBeGreaterThan(0);
    for (const position of waited) expect(error.mock.calls[0]).toContain(position);
  });

  test('位置の行が無い例外・stack が文字でない例外は、名前だけ', () => {
    const error = spy();
    const bare = new RangeError('x');
    bare.stack = 'RangeError: x';
    reportFailure(bare);
    const noStack = new Error('y');
    Object.defineProperty(noStack, 'stack', { value: undefined });
    reportFailure(noStack);
    expect(error.mock.calls).toStrictEqual([
      ['api failed', 'RangeError'],
      ['api failed', 'Error'],
    ]);
  });

  /**
   * V8 のもとの書き方で、stack を作る。試験の実行環境は、ソースの位置に直すために、stack の書き方を変えている
   * （メッセージが空でも、頭が「Error: 」になる。V8 のもとの書き方では「Error」）。stack は、初めて読んだときに書かれる。
   */
  function natively<E extends Error>(make: () => E): E {
    const holder = Error as { prepareStackTrace?: unknown };
    const saved = holder.prepareStackTrace;
    holder.prepareStackTrace = undefined;
    try {
      const error = make();
      // ここで読んで、書かせる。
      if (typeof error.stack !== 'string') throw new Error('stack が無い');
      return error;
    } finally {
      holder.prepareStackTrace = saved;
    }
  }
  const asWritten = <E extends Error>(make: () => E): E => make();
  const WRITERS = [
    ['試験の実行環境の書き方', asWritten],
    ['V8 のもとの書き方', natively],
  ] as const;

  /** 出したものが、種類の名前と、位置の行（1行以上・8行まで）だけで、`hidden` を含まないこと。 */
  function expectNameAndFrames(calls: unknown[][], name: string, hidden: string, label: string) {
    expect(calls.length, label).toBe(1);
    const [head, shown, ...frames] = calls[0] ?? [];
    expect([head, shown], label).toStrictEqual(['api failed', name]);
    expect(frames.length, label).toBeGreaterThan(0);
    expect(frames.length, label).toBeLessThanOrEqual(8);
    for (const frame of frames) expect(frame, label).toMatch(FRAME);
    expect(JSON.stringify(calls), label).not.toContain(hidden);
  }

  test('メッセージの中の、位置の行に似た行は、出さない（字下げの有無・何行も・最後の行・1行だけ・前後の改行）', () => {
    const error = spy();
    const messages = [
      'a\n    at 秘密 (x.js:1:2)',
      'a\nat 秘密 (x.js:1:2)',
      'a\n    at 秘密:1:2\n    at 秘密2 (y.js:3:4)\nb',
      '    at 秘密:1:2',
      '\n    at 秘密:1:2',
      '    at 秘密:1:2\n',
      'a\n\n    at 秘密:1:2\n\n',
      'Error: a\n    at 秘密:1:2',
    ];
    for (const [writer, write] of WRITERS) {
      for (const message of messages) {
        error.mockClear();
        reportFailure(write(() => new Error(message)));
        expectNameAndFrames(error.mock.calls, 'Error', '秘密', `${writer} ${JSON.stringify(message)}`);
      }
    }
  });

  test('メッセージが空でも、本物の位置の行は出る（頭が、種類の名前だけでも、「種類の名前: 」でも）', () => {
    const error = spy();
    for (const [writer, write] of WRITERS) {
      for (const make of [() => new Error(), () => new Error(''), () => new TypeError()]) {
        error.mockClear();
        const failure = write(make);
        reportFailure(failure);
        expectNameAndFrames(error.mock.calls, failure.name, '\u0000', `${writer}・${failure.name}`);
      }
    }
    // メッセージと同じ文字が、あとの行にもある stack でも、頭は、はじめに出てきた所で切る。
    error.mockClear();
    const twice = new Error('a');
    Object.defineProperty(twice, 'stack', { value: 'Error: a\n    at key: a (x.js:1:2)', configurable: true });
    reportFailure(twice);
    expect(error.mock.calls).toStrictEqual([['api failed', 'Error', 'x.js:1:2']]);
    // 頭を、自分で書いて、2つの書き方を留める。
    for (const head of ['Error', 'Error: ', 'My_Error$2: ']) {
      error.mockClear();
      const written = new Error('');
      Object.defineProperty(written, 'stack', { value: `${head}\n    at f (a.js:1:2)`, configurable: true });
      reportFailure(written);
      expect(error.mock.calls, head).toStrictEqual([['api failed', 'Error', 'a.js:1:2']]);
    }
  });

  test('種類の名前を、あとから付けた例外でも、種類の名前と位置が出る', () => {
    class Custom extends Error {
      constructor(message: string) {
        super(message);
        this.name = 'Custom';
      }
    }
    const error = spy();
    for (const [writer, write] of WRITERS) {
      error.mockClear();
      reportFailure(write(() => new Custom('m 秘密')));
      expectNameAndFrames(error.mock.calls, 'Custom', '秘密', `${writer} class`);
      error.mockClear();
      reportFailure(write(() => Object.assign(new Error('m 秘密'), { name: 'Renamed' })));
      expectNameAndFrames(error.mock.calls, 'Renamed', '秘密', `${writer} renamed`);
    }
    error.mockClear();
    for (const [writer, write] of WRITERS) {
      error.mockClear();
      reportFailure(write(() => new Custom('')));
      expectNameAndFrames(error.mock.calls, 'Custom', '\u0000', `${writer}・メッセージが空`);
    }
  });

  test('stack の頭が、決まった形でなければ、位置を出さない（メッセージを書き換えた・stack を自分で書いた・文字でない・無い）', () => {
    const error = spy();
    const rewritten = (message: string) => {
      const failure = new Error('abc');
      // stack を書かせてから、メッセージを書き換える（書かせる前なら、stack は、書き換えたメッセージで書かれる）。
      if (typeof failure.stack !== 'string') throw new Error('stack が無い');
      failure.message = message;
      return failure;
    };
    const handWritten = (message: string, stack: unknown) => {
      const failure = new Error(message);
      Object.defineProperty(failure, 'stack', { value: stack, configurable: true });
      return failure;
    };
    const removed = new Error('x');
    delete (removed as { stack?: string }).stack;
    const cases: [string, Error][] = [
      ['ほかの文に書き換えた', rewritten('xyz')],
      ['前の一部に書き換えた（1行のメッセージ）', rewritten('ab')],
      ['長く書き換えた', rewritten('abcd')],
      ['空に書き換えた', rewritten('')],
      ['自分で書いた頭', handWritten('x', 'custom header\n    at f (a.js:1:2)')],
      ['頭が「: メッセージ」で始まる', handWritten('x', ': x\n    at f (a.js:1:2)')],
      ['「: メッセージ」が、2行め', handWritten('x', 'Custom\n    at f (a.js:1:2)\nfoo: x\n    at g (b.js:3:4)')],
      ['メッセージのあとに、続きがある', handWritten('x', 'Error: x tail\n    at f (a.js:1:2)')],
      ['メッセージが空で、頭が名前でない', handWritten('', 'not a name!\n    at f (a.js:1:2)')],
      ['メッセージが空で、頭が「名前:」（あとの空白が無い）', handWritten('', 'Error:\n    at f (a.js:1:2)')],
      ['メッセージが空で、頭の名前のあとに、文がある', handWritten('', 'Error: x\n    at f (a.js:1:2)')],
      ['メッセージが空で、頭が「: 」だけ', handWritten('', ': \n    at f (a.js:1:2)')],
      ['メッセージが空で、頭が「名前: : 」', handWritten('', 'Error: : \n    at f (a.js:1:2)')],
      ['数', handWritten('x', 42)],
      ['stack に見える文字を返すもの', handWritten('x', { toString: () => 'Error: x\n    at f (a.js:1:2)' })],
      ['undefined', handWritten('x', undefined)],
      ['消した', removed],
    ];
    for (const [label, failure] of cases) {
      error.mockClear();
      reportFailure(failure);
      expect(error.mock.calls, label).toStrictEqual([['api failed', 'Error']]);
    }
  });

  test('種類の名前が、名前らしくなければ（空・空白・改行・長すぎる・数字で始まる）、Error と出す', () => {
    const error = spy();
    const named = (name: string) => Object.assign(new Error('m'), { name });
    const odd = ['', ' ', 'Bad Name', 'A\nB', 'Error\n    at 秘密:1:2', `A${'a'.repeat(64)}`, '1Error', 'Error!', ' Error', 'Error ', '名前'];
    for (const name of odd) {
      error.mockClear();
      reportFailure(named(name));
      expect(error.mock.calls[0]?.[1], JSON.stringify(name)).toBe('Error');
      expect(JSON.stringify(error.mock.calls), JSON.stringify(name)).not.toContain('秘密');
    }
    for (const name of ['X', 'TypeError', 'My_Error$2', '$ZodError', '_Error', `A${'a'.repeat(63)}`]) {
      error.mockClear();
      reportFailure(named(name));
      expect(error.mock.calls[0]?.[1], name).toBe(name);
    }
  });

  test('その日の枠が尽きた誤りは、種類の名前のあとに、決まった語（daily-limit）を出す。メッセージは、出さない。ほかの誤りには、出さない', () => {
    const error = spy();
    reportFailure(new Error(`D1_ERROR: ${READ_LIMIT}`));
    reportFailure(new Error('D1_ERROR: no such table: accounts'));
    const [first = [], second = []] = error.mock.calls;
    expect(first.slice(0, 3)).toStrictEqual(['api failed', 'Error', 'daily-limit']);
    for (const frame of first.slice(3)) expect(frame).toMatch(FRAME);
    expect(first.length).toBeGreaterThan(3);
    expect(second.slice(0, 2)).toStrictEqual(['api failed', 'Error']);
    for (const frame of second.slice(2)) expect(frame).toMatch(FRAME);
    expect(JSON.stringify(error.mock.calls)).not.toMatch(/exceeded|account|table/);
  });

  test('Error でない値は、型の名前だけ（値は出さない）', () => {
    const error = spy();
    for (const value of ['secret-string', { message: 'secret-object' }, null, undefined, 42]) reportFailure(value);
    expect(error.mock.calls).toStrictEqual([
      ['api failed', 'string'],
      ['api failed', 'object'],
      ['api failed', 'object'],
      ['api failed', 'undefined'],
      ['api failed', 'number'],
    ]);
  });
});
