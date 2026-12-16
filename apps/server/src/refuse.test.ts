import { REFUSALS, isRefusalCode, readReply } from '@eliterundb/api-contract';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { refusal, reportFailure } from './refuse.ts';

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

  test('画面の読み方で読むと、failed は offline、ほかは、その名前の refused（止めている、の 503 も）', async () => {
    for (const code of Object.keys(REFUSALS)) {
      if (!isRefusalCode(code)) throw new Error(code);
      expect(await readReply(refusal(code)), code).toStrictEqual(code === 'failed' ? { type: 'offline' } : { type: 'refused', code });
    }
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
