import { API_FEATURES, type ApiFeature } from '@eliterundb/api-contract';
import { describe, expect, test } from 'vitest';
import type { Bindings } from './api.ts';
import { stopsBy, unsureBy } from './fake-stops.ts';
import { type Halt, HALT_WORDS, haltedAs, haltedBySecret, type Halting, haltsAny, haltSecretOf, mergeStops, type Open, readHalt, servesFrom, siteHalting, type Stops } from './halt.ts';

// 止める切り替え（DK-0065）。期待は、決めた書き方から、ここで別に書き起こす（本体の式を写さない）。

/** 字の番号から、字を作る（見えない字・紛らわしい字を、そのまま書かない）。 */
const ch = (...codes: number[]) => String.fromCodePoint(...codes);
/** 全角の空白。 */
const W = ch(0x3000);

const NONE: Halt = { all: false, site: false, later: false, features: [], readable: true };
const ALL: Halt = { all: true, site: false, later: false, features: [], readable: true };
const SITE: Halt = { all: false, site: true, later: false, features: [], readable: true };
const LATER: Halt = { all: false, site: false, later: true, features: [], readable: true };
const HEALTH: Halt = { all: false, site: false, later: false, features: ['health'], readable: true };
const ALL_SITE: Halt = { all: true, site: true, later: false, features: [], readable: true };
const SITE_HEALTH: Halt = { all: false, site: true, later: false, features: ['health'], readable: true };
/** 読めない値（全部を止める。どこまで止めるつもりだったかは、出さない）。 */
const UNREADABLE: Halt = { all: true, site: false, later: false, features: [], readable: false };

describe('切り替えの値を読む（readHalt）', () => {
  test('値が無い・空・区切りだけは、何も止めない', () => {
    for (const value of [undefined, '', ' ', '  ', '\t', '\n', '\r\n', W, ',', '、', '・', ',,', ` , 、・\n\t${W}`]) {
      expect(readHalt(value), JSON.stringify(value)).toStrictEqual(NONE);
    }
  });

  test('off だけなら、何も止めない（大文字・前後の空白・重なり・余分な区切りも）', () => {
    for (const value of ['off', 'OFF', 'Off', ' off ', '\noff\n', 'off off', 'off,OFF', 'off、', ',off,', '・off・']) {
      expect(readHalt(value), JSON.stringify(value)).toStrictEqual(NONE);
    }
  });

  test('名前1つ：all・site・機能の名前', () => {
    expect(readHalt('all')).toStrictEqual(ALL);
    expect(readHalt('site')).toStrictEqual(SITE);
    expect(readHalt('health')).toStrictEqual(HEALTH);
  });

  test('一覧の機能は、どれも、名前で止められる', () => {
    for (const feature of API_FEATURES) {
      expect(readHalt(feature), feature).toStrictEqual({ all: false, site: false, later: false, features: [feature], readable: true });
    }
  });

  test('区切りは、空白（半角・全角・タブ・改行）・コンマ・読点・中黒。いくつ続いても、混ざっても、よい', () => {
    for (const between of [' ', '  ', '\t', '\n', '\r\n', W, ',', '、', '・', ', ', ' , ', ',,', `、${W}`, ' ・ ', ' \t,、・\n']) {
      expect(readHalt(`all${between}site`), JSON.stringify(between)).toStrictEqual(ALL_SITE);
    }
  });

  test('急いで打った値：前後の改行・空白・余分な区切りは、読み飛ばす', () => {
    for (const value of ['all\n', '\nall', '\r\nall\r\n', ' all ', `${W}all${W}`, 'all,', ',all', 'all、', 'all・', 'all,\n', '\tall\t']) {
      expect(readHalt(value), JSON.stringify(value)).toStrictEqual(ALL);
    }
  });

  test('大文字と小文字は、区別しない', () => {
    for (const value of ['ALL', 'All', 'aLL']) expect(readHalt(value), value).toStrictEqual(ALL);
    for (const value of ['SITE', 'Site']) expect(readHalt(value), value).toStrictEqual(SITE);
    for (const value of ['HEALTH', 'Health']) expect(readHalt(value), value).toStrictEqual(HEALTH);
  });

  test('同じ名前が、何回あってもよい（機能は、1回だけ並ぶ）', () => {
    expect(readHalt('all all ALL')).toStrictEqual(ALL);
    expect(readHalt('site,site')).toStrictEqual(SITE);
    expect(readHalt('health health、HEALTH')).toStrictEqual(HEALTH);
  });

  test('組み合わせ', () => {
    expect(readHalt('all site')).toStrictEqual(ALL_SITE);
    expect(readHalt('site health')).toStrictEqual(SITE_HEALTH);
    expect(readHalt('all health')).toStrictEqual({ all: true, site: false, later: false, features: ['health'], readable: true });
    expect(readHalt('health, site, all')).toStrictEqual({ all: true, site: true, later: false, features: ['health'], readable: true });
  });

  test('later：あとでよいものを休む（DK-0067）。大文字・全角・重なり・ほかの名前と一緒でも、読む', () => {
    for (const value of ['later', 'LATER', 'Later', ' later\n', 'ｌａｔｅｒ', 'ＬＡＴＥＲ', 'later later', '、later・']) expect(readHalt(value), JSON.stringify(value)).toStrictEqual(LATER);
    expect(readHalt('later site')).toStrictEqual({ ...SITE, later: true });
    expect(readHalt('all、later')).toStrictEqual({ ...ALL, later: true });
    expect(readHalt('health・later')).toStrictEqual({ ...HEALTH, later: true });
    expect(readHalt('later health site all')).toStrictEqual({ all: true, site: true, later: true, features: ['health'], readable: true });
    // off と一緒・似た綴りは、読めない値（全部を止める。later は、立てない）。
    for (const value of ['off later', 'later off', 'late', 'laters', 'later-', 'lat er', 'later nope']) expect(readHalt(value), value).toStrictEqual(UNREADABLE);
    // ほかの値では、later は false。
    for (const value of [undefined, '', 'off', 'all', 'site', 'health', 'all site health', 'nope']) expect(readHalt(value).later, String(value)).toBe(false);
  });

  test('機能は、一覧（API_FEATURES）の順に並ぶ（書いた順でない）', () => {
    expect(readHalt([...API_FEATURES].reverse().join(' ')).features).toStrictEqual([...API_FEATURES]);
    expect(readHalt(`${[...API_FEATURES].reverse().join(',')},all`).features).toStrictEqual([...API_FEATURES]);
  });

  test('全角の英字は、半角として読む（大文字も）', () => {
    expect(readHalt('ａｌｌ')).toStrictEqual(ALL);
    expect(readHalt('ＡＬＬ')).toStrictEqual(ALL);
    expect(readHalt('ＳＩＴＥ')).toStrictEqual(SITE);
    expect(readHalt('ｈｅａｌｔｈ')).toStrictEqual(HEALTH);
    expect(readHalt('ｏｆｆ')).toStrictEqual(NONE);
    expect(readHalt('ＯＦＦ')).toStrictEqual(NONE);
    expect(readHalt(`ａｌｌ${W}ｓｉｔｅ`)).toStrictEqual(ALL_SITE);
  });

  test('全角のコンマ・中黒・半角の中黒・全角の空白は、区切りとして読む', () => {
    const cases: [string, number][] = [
      ['全角のコンマ', 0xff0c],
      ['中黒', 0x30fb],
      ['半角の中黒', 0xff65],
      ['全角の空白', 0x3000],
      ['半角の読点', 0xff64],
      ['小さいコンマ', 0xfe50],
      ['小さい読点', 0xfe51],
      ['縦書きのコンマ', 0xfe10],
      ['縦書きの読点', 0xfe11],
    ];
    for (const [name, code] of cases) {
      expect(readHalt(`all${ch(code)}site`), name).toStrictEqual(ALL_SITE);
      expect(readHalt(`site${ch(code)}health`), name).toStrictEqual(SITE_HEALTH);
      // それだけなら、区切りだけの値（何も止めない）。
      expect(readHalt(ch(code)), name).toStrictEqual(NONE);
    }
  });

  test('NFKC で英字になる、ほかの字（丸で囲んだ字・数学用の太字・合字・上付き・長い s）も、英字として読む', () => {
    const cases: [string, string, Halt][] = [
      ['丸で囲んだ小文字の all', ch(0x24d0, 0x24db, 0x24db), ALL],
      ['丸で囲んだ大文字の SITE', ch(0x24c8, 0x24be, 0x24c9, 0x24ba), SITE],
      ['丸で囲んだ Off', ch(0x24c4, 0x24d5, 0x24d5), NONE],
      // 数学用の太字は、小文字にする字が無い（NFKC で整えたあとで、小文字にする）。
      ['数学用の太字の ALL', ch(0x1d400, 0x1d40b, 0x1d40b), ALL],
      ['数学用の太字の OFF', ch(0x1d40e, 0x1d405, 0x1d405), NONE],
      ['合字の ff の off', `o${ch(0xfb00)}`, NONE],
      ['上付きの all', ch(0x1d43, 0x2e1, 0x2e1), ALL],
      ['長い s の site', `${ch(0x17f)}ite`, SITE],
    ];
    for (const [name, value, expected] of cases) expect(readHalt(value), name).toStrictEqual(expected);
  });

  test('NFKC で整えても、英字・区切りにならない字は、知らない名前（全部を止める）', () => {
    const cases: [string, string][] = [
      ['ラテン文字の中点', `site${ch(0xb7)}health`],
      ['句点', 'all。'],
      ['全角のピリオド', `all${ch(0xff0e)}`],
      ['全角の引用符', `${ch(0xff02)}all${ch(0xff02)}`],
      ['アクセント記号（空白と、結合する記号になる）', `all${ch(0xb4)}`],
      ['濁点（空白と、結合する濁点になる）', `off${ch(0x309b)}`],
      ['結合するアクセント', `a${ch(0x301)}ll`],
      ['幅の無い空白', `all${ch(0x200b)}site`],
      ['異体字セレクタ', `off${ch(0xfe0f)}`],
      ['ひらがな', 'おふ'],
      ['漢字', '全部'],
    ];
    for (const [name, value] of cases) expect(readHalt(value), name).toStrictEqual(UNREADABLE);
  });

  test('1字だけで「何も止めない」に読まれる字は、空白・決めた区切りと、NFKC でそれになる字だけ（全部の字を見る）', () => {
    // 止めたつもりで、止まらない書き方を探す。期待は、ここで書き起こす：
    // 空白（JavaScript の \s：タブ・改行の類・空白の類・BOM）、コンマ・読点・中黒、NFKC でコンマ・読点・中黒になる7字。
    const expected = [
      [0x9, 0xd],
      [0x20, 0x20],
      [0x2c, 0x2c],
      [0xa0, 0xa0],
      [0x1680, 0x1680],
      [0x2000, 0x200a],
      [0x2028, 0x2029],
      [0x202f, 0x202f],
      [0x205f, 0x205f],
      [0x3000, 0x3001],
      [0x30fb, 0x30fb],
      [0xfe10, 0xfe11],
      [0xfe50, 0xfe51],
      [0xfeff, 0xfeff],
      [0xff0c, 0xff0c],
      [0xff64, 0xff65],
    ].flatMap(([from = 0, to = 0]) => Array.from({ length: to - from + 1 }, (_, i) => from + i));
    const found: number[] = [];
    for (let code = 0; code <= 0x10ffff; code++) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      const read = readHalt(ch(code));
      if (!read.all && !read.site && read.features.length === 0) found.push(code);
    }
    expect(found.map((code) => code.toString(16))).toStrictEqual(expected.map((code) => code.toString(16)));
  });

  test('知らない名前が1つでもあれば、読めない値（全部を止める）', () => {
    const values = [
      'nope',
      'alll',
      'al',
      'all nope',
      'site,typo',
      'health x',
      // 区切りでない字（セミコロン・点）でつないだもの。
      'all;site',
      'all.',
      // 引用符つき。
      '"all"',
      "'all'",
      '「all」',
      '"off"',
      // 止めない、のつもりの、ほかの書き方。
      'false',
      'no',
      'none',
      '0',
      'on',
      'true',
      '1',
      '""',
      // もとから有る名前。
      'constructor',
      '__proto__',
      'toString',
    ];
    for (const value of values) expect(readHalt(value), JSON.stringify(value)).toStrictEqual(UNREADABLE);
  });

  test('off と、ほかの名前が一緒なら、読めない値', () => {
    for (const value of ['off all', 'all off', 'off site', 'off health', 'off,nope', 'OFF、site', 'off・site', `ｏｆｆ${W}ａｌｌ`]) {
      expect(readHalt(value), value).toStrictEqual(UNREADABLE);
    }
  });

  test('文字でない値は、読めない値', () => {
    const values: unknown[] = [null, 0, 1, Number.NaN, true, false, 1n, [], ['all'], ['off'], {}, { HALT: 'off' }, new String('off'), Symbol('off'), () => 'off'];
    for (const value of values) expect(readHalt(value), String(typeof value)).toStrictEqual(UNREADABLE);
  });

  test('長い値（5 KB）でも、投げずに読む', () => {
    const KB5 = 5 * 1024;
    const cases: [string, Halt][] = [
      ['all '.repeat(KB5 / 4), ALL],
      [' ,、'.repeat(KB5 / 3), NONE],
      ['x'.repeat(KB5), UNREADABLE],
      [`${'health,'.repeat(KB5 / 7)}site`, SITE_HEALTH],
      [`${' '.repeat(KB5)}x${' '.repeat(KB5)}`, UNREADABLE],
      ['ａｌｌ・'.repeat(KB5 / 4), ALL],
    ];
    for (const [value, expected] of cases) {
      expect(value.length).toBeGreaterThanOrEqual(KB5 - 8);
      expect(readHalt(value), `${value.slice(0, 12)}…`).toStrictEqual(expected);
    }
  });

  test('読めない値のとき、もとの値の中の文字は、返した値に出てこない', () => {
    const MARK = 'secret-7c1f';
    const values: [string, unknown][] = [
      ['文字', MARK],
      ['all と', `all ${MARK}`],
      ['site と', `${MARK},site`],
      ['off と', `off ${MARK}`],
      ['配列', [MARK]],
      ['入れ物', { [MARK]: MARK }],
      ['String の箱', new String(MARK)],
    ];
    for (const [name, value] of values) {
      const read = readHalt(value);
      expect(read.readable, name).toBe(false);
      expect(JSON.stringify(read), name).not.toContain(MARK);
      expect(JSON.stringify(read), name).not.toContain('7c1f');
    }
  });

  test('読めた値は、readable が true。読めない値だけが、false', () => {
    for (const value of [undefined, '', 'off', 'all', 'site', 'health', 'all site health']) expect(readHalt(value).readable, String(value)).toBe(true);
    for (const value of ['nope', 'off all', null, 1]) expect(readHalt(value).readable, String(value)).toBe(false);
  });

  test('何も止めない値・読めない値で返す値は、凍っている（書き換えようとすると、投げる。次に読む値も、変わらない）', () => {
    const cases: [string, unknown, Halt][] = [
      ['値が無い', undefined, NONE],
      ['空', '', NONE],
      ['off', 'off', NONE],
      ['知らない名前', 'nope', UNREADABLE],
      ['文字でない', null, UNREADABLE],
    ];
    for (const [name, value, expected] of cases) {
      const read = readHalt(value);
      expect(Object.isFrozen(read), name).toBe(true);
      expect(Object.isFrozen(read.features), name).toBe(true);
      expect(() => {
        (read as { all: boolean }).all = !read.all;
      }, name).toThrow(TypeError);
      expect(() => {
        (read as { readable: boolean }).readable = !read.readable;
      }, name).toThrow(TypeError);
      expect(() => (read.features as ApiFeature[]).push('health'), name).toThrow(TypeError);
      expect(readHalt(value), name).toStrictEqual(expected);
    }
  });

  test('読めた値で返す値を書き換えても、次に読む値は、変わらない', () => {
    for (const value of ['all', 'site', 'health', 'all site health']) {
      const before = readHalt(value);
      const expected = { ...before, features: [...before.features] };
      const read = readHalt(value);
      try {
        Object.assign(read, { all: !read.all, site: !read.site, readable: false });
        (read.features as ApiFeature[]).push('health');
      } catch {
        // 凍っていて、投げても、よい。
      }
      expect(readHalt(value), value).toStrictEqual(expected);
    }
  });
});

describe('Worker に渡された値から読む（haltSecretOf）', () => {
  test('値の入れ物が無い・切り替えが無ければ、何も止めない', () => {
    expect(haltSecretOf(undefined)).toStrictEqual(NONE);
    expect(haltSecretOf({})).toStrictEqual(NONE);
    expect(haltSecretOf({ HALT: undefined })).toStrictEqual(NONE);
    // ほかの値（載せた版の番号など）は、見ない。
    const env: Bindings = { COMMIT: 'all' };
    expect(haltSecretOf(env)).toStrictEqual(NONE);
  });

  test('切り替えがあれば、その値を読む', () => {
    expect(haltSecretOf({ HALT: 'all' })).toStrictEqual(ALL);
    expect(haltSecretOf({ HALT: 'site' })).toStrictEqual(SITE);
    expect(haltSecretOf({ HALT: 'health' })).toStrictEqual(HEALTH);
    expect(haltSecretOf({ HALT: 'off' })).toStrictEqual(NONE);
    expect(haltSecretOf({ HALT: '' })).toStrictEqual(NONE);
    expect(haltSecretOf({ HALT: 'nope' })).toStrictEqual(UNREADABLE);
    expect(haltSecretOf({ HALT: null })).toStrictEqual(UNREADABLE);
    expect(haltSecretOf({ HALT: 1 })).toStrictEqual(UNREADABLE);
  });
});

describe('この道を止めるか（haltedAs）', () => {
  /** 道の名乗り：open 無し・maintenance・always。 */
  const OPENS: readonly (Open | undefined)[] = [undefined, 'maintenance', 'always'];
  // 一覧に無い機能（ほかの機能の名前が書かれていて、この道の機能は書かれていない、を作る）。
  const OTHER = 'other-feature' as ApiFeature;
  type Verdict = 'maintenance' | 'feature-stopped' | 'feature-resting' | null;
  const M = 'maintenance';
  const F = 'feature-stopped';
  const R = 'feature-resting';
  // 切り替えの状態 × この道の機能 → [open 無し, maintenance, always] のときの断り。決めたことから、ここで書き起こす。
  const TABLE: readonly [string, Halt, ApiFeature, readonly [Verdict, Verdict, Verdict]][] = [
    ['何も無い', NONE, 'health', [null, null, null]],
    ['all', ALL, 'health', [M, M, null]],
    ['site', SITE, 'health', [M, null, null]],
    ['機能（この道の）', HEALTH, 'health', [F, F, null]],
    ['機能（ほかの道の）', HEALTH, OTHER, [null, null, null]],
    ['all と機能', { ...ALL, features: ['health'] }, 'health', [M, M, null]],
    ['all と、ほかの機能', { ...ALL, features: ['health'] }, OTHER, [M, M, null]],
    ['site と機能', { ...SITE, features: ['health'] }, 'health', [M, F, null]],
    ['site と、ほかの機能', { ...SITE, features: ['health'] }, OTHER, [M, null, null]],
    ['all と site', { ...ALL, site: true }, 'health', [M, M, null]],
    ['all と site と機能', { all: true, site: true, later: false, features: ['health'], readable: true }, 'health', [M, M, null]],
    ['読めない値', UNREADABLE, 'health', [M, M, null]],
    ['読めない値（ほかの道）', UNREADABLE, OTHER, [M, M, null]],
  ];

  test('切り替えの状態 × 名乗り × 機能が書かれているか、の表', () => {
    const seen = new Set<Verdict>();
    for (const [name, halt, feature, verdicts] of TABLE) {
      OPENS.forEach((open, i) => {
        const declared = open === undefined ? { feature } : { feature, open };
        seen.add(verdicts[i] ?? null);
        expect(haltedAs(mergeStops(halt, []), declared), `${name} / open=${String(open)} / ${feature}`).toBe(verdicts[i]);
      });
    }
    // 表は、3つの答えの全部を含む（片方に偏っていない）。
    expect(seen).toStrictEqual(new Set([null, M, F]));
  });

  test('later：あとでよい、と名乗ったものだけが休む（feature-resting）。open を名乗ったものは、休まない。機能の名前で止めていれば、そちらが先（DK-0067）', () => {
    const L: Halt = { ...NONE, later: true };
    // [名前, 切り替え, 名乗り（機能は health）, 断り]。決めたことから、ここで書き起こす。
    const rows: readonly [string, Halt, { readonly open?: Open; readonly later?: boolean }, Verdict][] = [
      ['later / ふつうの道', L, {}, null],
      ['later / あとでよい道', L, { later: true }, R],
      ['later / later: false と名乗った道', L, { later: false }, null],
      ['later / maintenance の道', L, { open: 'maintenance' }, null],
      ['later / always の道', L, { open: 'always' }, null],
      ['later / maintenance と later（型は止める。open が勝つ）', L, { open: 'maintenance', later: true }, null],
      ['later / always と later（型は止める。open が勝つ）', L, { open: 'always', later: true }, null],
      ['何も無い / あとでよい道', NONE, { later: true }, null],
      ['all / あとでよい道', ALL, { later: true }, M],
      ['site / あとでよい道', SITE, { later: true }, M],
      ['site と later / あとでよい道（site が先）', { ...SITE, later: true }, { later: true }, M],
      ['all と later / あとでよい道（all が先）', { ...ALL, later: true }, { later: true }, M],
      ['site と later / maintenance と later（型は止める）', { ...SITE, later: true }, { open: 'maintenance', later: true }, null],
      ['機能 / あとでよい道', HEALTH, { later: true }, F],
      ['later と機能 / ふつうの道（機能で止まる）', { ...HEALTH, later: true }, {}, F],
      ['later と機能 / あとでよい道（機能の名前が先）', { ...HEALTH, later: true }, { later: true }, F],
      ['later と機能 / maintenance の道（機能で止まる）', { ...HEALTH, later: true }, { open: 'maintenance' }, F],
      ['later と、ほかの機能 / ふつうの道', { ...L, features: [OTHER] }, {}, null],
      ['later と、ほかの機能 / あとでよい道', { ...L, features: [OTHER] }, { later: true }, R],
      ['読めない値 / あとでよい道', UNREADABLE, { later: true }, M],
    ];
    for (const [name, halt, said, expected] of rows) expect(haltedAs(mergeStops(halt, []), { feature: 'health', ...said }), name).toBe(expected);
  });

  test('later が入っていないあいだ、あとでよい道は、ふつうの道と同じ（上の表の、全部の行）', () => {
    for (const [name, halt, feature, verdicts] of TABLE) expect(haltedAs(mergeStops(halt, []), { feature, later: true }), name).toBe(verdicts[0]);
  });

  test('読んだ値から通しても、同じ（later）', () => {
    expect(haltedAs(stopsBy('later'), { feature: 'health', later: true })).toBe(R);
    expect(haltedAs(stopsBy('later health'), { feature: 'health', later: true })).toBe(F);
    expect(haltedAs(stopsBy('later'), { feature: 'health' })).toBeNull();
    expect(haltedAs(stopsBy('LATER, site'), { feature: 'health', later: true })).toBe(M);
    expect(haltedAs(stopsBy('later'), { feature: 'health', open: 'always' })).toBeNull();
    expect(haltedAs(stopsBy('site'), { feature: 'health', later: true })).toBe(M);
    expect(haltedAs(stopsBy('off'), { feature: 'health', later: true })).toBeNull();
  });

  test('読んだ値から通しても、同じ（読む・決めるの、つなぎ目）', () => {
    const cases: [string | undefined, Open | undefined, Verdict][] = [
      [undefined, undefined, null],
      ['off', undefined, null],
      ['all', undefined, M],
      ['all', 'maintenance', M],
      ['all', 'always', null],
      ['site', undefined, M],
      ['site', 'maintenance', null],
      ['health', undefined, F],
      ['health', 'maintenance', F],
      ['health', 'always', null],
      ['site health', 'maintenance', F],
      ['site health', undefined, M],
      ['nope', 'maintenance', M],
      ['nope', 'always', null],
    ];
    for (const [value, open, expected] of cases) {
      const declared = open === undefined ? { feature: 'health' as const } : { feature: 'health' as const, open };
      expect(haltedAs(stopsBy(value), declared), `${String(value)} / ${String(open)}`).toBe(expected);
    }
  });
});

describe('並べた名乗りの、どれかを止めるか（haltsAny）', () => {
  test('どれか1つでも、止まるなら、halted（どの位置でも）。どれも、止まらないなら・並びが空なら、running', () => {
    const list = [{ feature: 'sync' }, { feature: 'login', open: 'maintenance' }, { feature: 'session', open: 'always' }] as const;
    const cases: readonly [halt: unknown, stops: boolean][] = [
      ['sync', true],
      ['login', true],
      ['session', false],
      ['site', true],
      ['all', true],
      ['nope', true],
      ['later', false],
      ['health', false],
      [undefined, false],
    ];
    for (const [HALT, stops] of cases) expect(haltsAny(stopsBy(HALT), list), String(HALT)).toBe(stops ? 'halted' : 'running');
    // `site` で止まらない名乗りだけなら、止まらない。
    expect(haltsAny(stopsBy('site'), list.slice(1))).toBe('running');
    expect(haltsAny(stopsBy('all'), [])).toBe('running');
  });
});

describe('ボタンの分を合わせる（mergeStops。DK-0156）', () => {
  const plain = ({ all, site, later, features, readable }: Halt): Halt => ({ all, site, later, features, readable });

  test('ボタンで止められる機能の名前は、その機能を止める。ほかの名前は、どれも、サイトを止める。`HALT` の分は、残る', () => {
    const cases: readonly (readonly [secret: unknown, names: readonly string[], merged: Halt])[] = [
      [undefined, [], NONE],
      [undefined, ['site'], SITE],
      [undefined, ['records'], { ...NONE, features: ['records'] }],
      // 一覧の順に並ぶ。重なっても、1つ。
      ['sync login', ['records', 'map', 'sync'], { ...NONE, features: API_FEATURES.filter((feature) => ['login', 'sync', 'records', 'map'].includes(feature)) }],
      // ボタンでは止められない機能・知らない名前・空・大文字。
      ...['health', 'session', 'login', 'admin', 'all', 'later', 'off', 'nope', '', 'RECORDS', ' records'].map((name) => [undefined, [name], SITE] as const),
      [undefined, ['records', 'nope'], { ...SITE, features: ['records'] }],
      ['health', ['site'], SITE_HEALTH],
      ['health', [], HEALTH],
      ['later', ['records'], { ...LATER, features: ['records'] }],
      ['all', ['site'], ALL_SITE],
      ['?', ['records'], { ...UNREADABLE, features: ['records'] }],
    ];
    for (const [secret, names, merged] of cases) expect(plain(mergeStops(readHalt(secret), names)), JSON.stringify([secret, names])).toStrictEqual(merged);
  });

  test('合わせても、もとの値は、変わらない', () => {
    const secret = readHalt('later sync');
    const before = structuredClone(secret);
    mergeStops(secret, ['site', 'records']);
    expect(secret).toStrictEqual(before);
    mergeStops(readHalt(undefined), ['site', 'records']);
    expect(readHalt(undefined)).toStrictEqual(NONE);
  });
});

describe('読んだ結果から、答える（分からないときも）', () => {
  /** `HALT` の値・ボタンの名前（null なら、分からない）→ サイト・同期の道・地図。 */
  const TABLE: readonly [secret: unknown, names: readonly string[] | null, site: Halting, sync: Halting, map: boolean | null][] = [
    [undefined, [], 'running', 'running', true],
    [undefined, ['site'], 'halted', 'halted', true],
    [undefined, ['nope'], 'halted', 'halted', true],
    [undefined, ['sync'], 'running', 'halted', true],
    [undefined, ['map'], 'running', 'running', false],
    ['site', [], 'halted', 'halted', true],
    ['all', [], 'halted', 'halted', false],
    ['?', [], 'halted', 'halted', false],
    ['later', [], 'running', 'running', true],
    ['sync', ['map'], 'running', 'halted', false],
    // 分からなくても、`HALT` だけで止まると分かれば、止まっている。
    [undefined, null, 'unknown', 'unknown', null],
    ['later', null, 'unknown', 'unknown', null],
    ['site', null, 'halted', 'halted', null],
    ['sync', null, 'unknown', 'halted', null],
    ['map', null, 'unknown', 'unknown', false],
    ['all', null, 'halted', 'halted', false],
    ['?', null, 'halted', 'halted', false],
  ];

  test('サイト（siteHalting）・並べた道（haltsAny）・配るもの（servesFrom）', () => {
    for (const [secret, names, site, sync, map] of TABLE) {
      const reading = names === null ? unsureBy(secret) : stopsBy(secret, names);
      expect([siteHalting(reading), haltsAny(reading, [{ feature: 'sync' }]), servesFrom(reading, 'map')], JSON.stringify([secret, names])).toStrictEqual([site, sync, map]);
    }
  });

  test('並びが空なら、止まらない。分からなければ、分からない', () => {
    expect([haltsAny(stopsBy('all'), []), haltsAny(unsureBy('all'), [])]).toStrictEqual(['running', 'unknown']);
  });

  test('`HALT` だけで止まるか（haltedBySecret）：渡された値の、`HALT` だけを見る', () => {
    expect(haltedBySecret(undefined, { feature: 'sync' })).toBeNull();
    expect(haltedBySecret({}, { feature: 'sync' })).toBeNull();
    expect(haltedBySecret({ HALT: 'site' }, { feature: 'sync' })).toBe('maintenance');
    expect(haltedBySecret({ HALT: 'site' }, { feature: 'sync', open: 'maintenance' })).toBeNull();
    expect(haltedBySecret({ HALT: 'sync' }, { feature: 'sync' })).toBe('feature-stopped');
    expect(haltedBySecret({ HALT: 'later' }, { feature: 'sync', later: true })).toBe('feature-resting');
    expect(haltedBySecret({ HALT: 1 }, { feature: 'sync' })).toBe('maintenance');
  });

  test('合わせた値の型は、`HALT` だけを読んだ値では、作れない', () => {
    // @ts-expect-error -- 印の無い値。
    const merged: Stops = readHalt(undefined);
    expect(haltedAs(merged, { feature: 'sync' })).toBeNull();
  });
});

describe('切り替えの名前（HALT_WORDS）', () => {
  test('決めた4つ。順も、all・site・later・off（読む側は、この順で取り出す）', () => {
    expect([...HALT_WORDS]).toStrictEqual(['all', 'site', 'later', 'off']);
  });

  test('機能の名前に、使われていない（使うと、機能を止めるつもりで、全部を止める・止めない）', () => {
    const features: readonly string[] = API_FEATURES;
    for (const word of HALT_WORDS) expect(features, word).not.toContain(word);
  });
});
