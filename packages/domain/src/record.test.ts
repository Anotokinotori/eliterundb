import { describe, expect, it } from 'vitest';
import { categoryOf, type RecordCondition, type RecordMode, type RecordRules } from './category.ts';
import {
  DEFAULT_PUBLISH_CHOICES,
  PUBLISH_ITEMS,
  RECORD_LIMITS,
  chosenToPublishSchema,
  publishChoicesOf,
  publishChoicesSchema,
  publishableItems,
  recordChange,
  recordContentFromRun,
  recordContentSchema,
  recordCost,
  recordTeam,
  submittedRecordSchema,
  type RecordInput,
} from './record.ts';
import { runSchema, type Run } from './run.ts';
import { costCatalog, run, teamOf, version } from './testing.ts';
import { tsurumiLayoutSchema } from './tsurumi.ts';
import { youtubeRefSchema } from './video.ts';

const none = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
const category = categoryOf('solo', 'npui', none);
if (!category.has) throw new Error('category');
const input: RecordInput = {
  rules: { kind: 'current', category: category.value, tools: null, blessing: false },
  gameVersion: '6.2',
  video: youtubeRefSchema.parse({ id: 'dQw4w9WgXcQ', startMs: 61_000 }),
  description: null,
  choices: DEFAULT_PUBLISH_CHOICES,
  loadExcluded: true,
};
const member = {
  character: 'Mavuika',
  level: 90,
  constellation: 2,
  talents: { normal: 9, skill: 10, burst: 10 },
  weapon: { weapon: 'AThousandBlazingSuns', level: 90, refinement: 1 },
  stats: null,
  artifacts: null,
};
const LAYOUT = tsurumiLayoutSchema.parse('CBCCCBCCCB');
/** 試験の実走に、鶴観の配置を足す。 */
const withLayout = (base: Run, layout: typeof LAYOUT | null = null): Run => runSchema.parse({ ...base, tsurumi: { ...base.tsurumi, layout } });
const made = (...args: Parameters<typeof recordContentFromRun>) => {
  const result = recordContentFromRun(...args);
  if (!result.has) throw new Error(result.why);
  return result.value;
};

describe('実走から、記録の中身を作る', () => {
  const route = version('W', 3, 'W', 4, 'W', 5);

  it('出すと選んだ項目のうち、データがあるものだけが入る', () => {
    const full = withLayout(run(route, 600_000, [[200_000, 5_000], [400_000, 6_000]], { tsurumi: { cycle: 'C', layout: null, entered: true, fullRound: true }, team: [member] }), LAYOUT);
    expect(publishableItems(full, route)).toEqual({ splits: true, route: true, tsurumi: true, artifacts: true });
    const content = made(full, route, input);
    expect(content.timing.kind).toBe('splits');
    expect(content.loadExcludedMs).toBe(589_000);
    expect(content.route).toEqual(full.route);
    expect(content.tsurumi).toEqual({ cycle: 'C', layout: LAYOUT });
    expect(content.measuredBy).toBe('desktop');
    expect(content.team).toEqual(full.team);
    expect(content.date).toBe(full.date);
    expect(content.video).toEqual({ kind: 'youtube', id: 'dQw4w9WgXcQ', startMs: 61_000 });

    const bare = withLayout(run(null, 600_000));
    expect(publishableItems(bare, null)).toEqual({ splits: false, route: false, tsurumi: false, artifacts: false });
    const plain = made(bare, null, input);
    expect(plain).toMatchObject({ timing: { kind: 'total', totalMs: 600_000 }, measuredBy: null, loadExcludedMs: null, route: null, tsurumi: null, team: null });
  });

  it('ルートを出せるのは、実走が使った版を渡していて、その版に、点が1つはあるときだけ（公開ルートにできる版だけ）', () => {
    const routed = run(route, 600_000);
    expect(publishableItems(routed, route).route).toBe(true);
    expect(made(routed, route, input).route).toEqual(routed.route);
    // 版を渡していない・別の版を渡した。
    const other = version('W', 3, 'W', 4, 'W', 5);
    for (const given of [null, other, { ...route, id: other.id }, { ...route, route: other.route }]) {
      expect(publishableItems(routed, given).route, JSON.stringify(given?.id)).toBe(false);
      expect(made(routed, given, input).route).toBeNull();
    }
    // 点の無い版は、公開ルートにできない（`publicRouteOf` が断る）ので、記録にも出さない。
    const empty = version();
    const onEmpty = run(empty, 600_000);
    expect(onEmpty.route).toEqual({ route: empty.route, version: empty.id });
    expect(publishableItems(onEmpty, empty).route).toBe(false);
    expect(made(onEmpty, empty, input).route).toBeNull();
    const one = version('W');
    expect(publishableItems(run(one, 600_000), one).route).toBe(true);
  });

  it('出さないと選んだ項目は、データがあっても入らない', () => {
    const full = withLayout(run(route, 600_000, [[200_000, 5_000], [400_000, 6_000]], { tsurumi: { cycle: 'C', layout: null, entered: true, fullRound: true }, team: [member] }), LAYOUT);
    const content = made(full, route, { ...input, choices: { splits: false, route: false, tsurumi: false, artifacts: false }, loadExcluded: false });
    expect(content.timing).toEqual({ kind: 'total', totalMs: 600_000 });
    expect(content.measuredBy).toBeNull();
    expect(content.loadExcludedMs).toBeNull();
    expect(content.route).toBeNull();
    expect(content.tsurumi).toBeNull();
    // 編成は、キャラ・凸・武器と精錬だけ。
    expect(content.team).toEqual([{ ...member, level: null, talents: { normal: null, skill: null, burst: null }, weapon: { ...member.weapon, level: null } }]);
    // 区間タイムを出さなくても、ロード除外タイムは、出せる。
    expect(made(full, route, { ...input, choices: { ...input.choices, splits: false } }).loadExcludedMs).toBe(589_000);
  });

  it('「聖遺物」の項目に入るのは、レベル・天賦・能力値・武器のレベル・聖遺物。凸と精錬は、いつも出す', () => {
    const plain = { ...member, level: null, talents: { normal: null, skill: null, burst: null }, weapon: { ...member.weapon, level: null } };
    const withTeam = (...team: unknown[]) => run(null, 600_000, undefined, { team });
    expect(publishableItems(withTeam(plain), null).artifacts).toBe(false);
    expect(publishableItems(withTeam({ ...plain, weapon: null }), null).artifacts).toBe(false);
    const builds: unknown[] = [
      { ...plain, level: 90 },
      { ...plain, talents: { normal: 1, skill: null, burst: null } },
      { ...plain, talents: { normal: null, skill: 1, burst: null } },
      { ...plain, talents: { normal: null, skill: null, burst: 1 } },
      { ...plain, weapon: { ...plain.weapon, level: 90 } },
      { ...plain, artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] } },
      { ...plain, stats: { hp: { base10: 1, total10: 1 }, atk: { base10: 1, total10: 1 }, def: { base10: 1, total10: 1 }, elementalMastery10: 0, critRate10: 50, critDamage10: 500, energyRecharge10: 1000, bonuses: [] } },
    ];
    for (const build of builds) {
      const made = withTeam(plain, build);
      expect(publishableItems(made, null).artifacts, JSON.stringify(build)).toBe(true);
      // 出さないと選べば、どれも落ちて、凸と精錬だけが残る。
      const content = recordContentFromRun(made, null, { ...input, choices: { ...input.choices, artifacts: false } });
      expect(content.has && content.value.team, JSON.stringify(build)).toEqual([plain, plain]);
      const shown = recordContentFromRun(made, null, input);
      expect(shown.has && shown.value.team, JSON.stringify(build)).toEqual(made.team);
    }
  });

  it('作った中身は、実走の入れ物を、そのまま持たない。実走を、書き換えない', () => {
    const full = withLayout(run(route, 600_000, [[200_000, 5_000], [400_000, 6_000]], { tsurumi: { cycle: 'C', layout: null, entered: true, fullRound: true }, team: [member] }), LAYOUT);
    const before = JSON.stringify(full);
    for (const artifacts of [true, false]) {
      const content = made(full, route, { ...input, choices: { ...input.choices, artifacts } });
      expect(content.route).not.toBe(full.route);
      expect(content.timing).not.toBe(full.timing);
      expect(content.team).not.toBe(full.team);
      expect(content.team?.[0]).not.toBe(full.team?.[0]);
      expect(content.team?.[0]?.weapon).not.toBe(full.team?.[0]?.weapon);
      expect(content.team?.[0]?.talents).not.toBe(full.team?.[0]?.talents);
    }
    expect(JSON.stringify(full)).toBe(before);
  });

  it('ロード除外タイムは、出せないときは、入らない（作らない）', () => {
    const missed = withLayout(run(route, 600_000, [[200_000, 5_000], [400_000, null]]));
    expect(made(missed, route, input).loadExcludedMs).toBeNull();
    const total = withLayout(run(route, 600_000));
    expect(made(total, route, input).loadExcludedMs).toBeNull();
  });

  it('中断した実走からは、作らない', () => {
    const stopped = withLayout(run(route, 600_000, undefined, { outcome: 'interrupted' }));
    expect(recordContentFromRun(stopped, route, input)).toEqual({ has: false, why: 'not-finished' });
  });

  it('形に合わない入力では、作らない', () => {
    const ok = withLayout(run(null, 600_000));
    expect(recordContentFromRun(ok, null, { ...input, gameVersion: ' ' })).toEqual({ has: false, why: 'invalid' });
  });
});

describe('記録の中身の形', () => {
  const base = made(withLayout(run(null, 600_000, [[200_000, 5_000]])), null, input);

  it('ロード除外タイムは、区切りのロードを引いた値と合い、総タイムを越えない', () => {
    expect(base.loadExcludedMs).toBe(595_000);
    expect(recordContentSchema.safeParse({ ...base, loadExcludedMs: 594_999 }).success).toBe(false);
    expect(recordContentSchema.safeParse({ ...base, loadExcludedMs: null }).success).toBe(true);
    const total = { ...base, timing: { kind: 'total', totalMs: 600_000 }, measuredBy: null };
    expect(recordContentSchema.safeParse({ ...total, loadExcludedMs: 594_999 }).success).toBe(true);
    expect(recordContentSchema.safeParse({ ...total, loadExcludedMs: 600_001 }).success).toBe(false);
    expect(recordContentSchema.safeParse({ ...total, loadExcludedMs: 0 }).success).toBe(false);
  });

  it('ロード除外タイムの確かめは、タイムや値そのものが形に合わないときは、比べない（同じ所を、2回断らない）', () => {
    const paths = (value: unknown) => recordContentSchema.safeParse(value).error?.issues.map((issue) => issue.path.join('.'));
    // 値そのものが、幅の外。
    expect(paths({ ...base, loadExcludedMs: -1 })).toEqual(['loadExcludedMs']);
    expect(paths({ ...base, loadExcludedMs: 1.5 })).toEqual(['loadExcludedMs']);
    // タイムが、形に合わない（総タイムが 0・区切りの順が逆・ロードが次の区切りを越える）。
    expect(paths({ ...base, timing: { kind: 'total', totalMs: 0 }, measuredBy: null, loadExcludedMs: 5 })).toEqual(['timing.totalMs']);
    expect(paths({ ...base, timing: { ...base.timing, splits: [{ at: 600_000, by: 'load', loadMs: 5_000 }] } })).toEqual(['timing.splits.0.at']);
    expect(paths({ ...base, timing: { ...base.timing, splits: [{ at: 599_000, by: 'load', loadMs: 5_000 }] } })).toEqual(['timing.splits.0.loadMs']);
    // 手で打った区切りや、ロードの長さが取れていない区切りがあれば、ロード除外タイムは、出せない。
    expect(paths({ ...base, timing: { ...base.timing, splits: [{ at: 200_000, by: 'manual', loadMs: null }] }, loadExcludedMs: 600_000 })).toEqual(['loadExcludedMs']);
    expect(paths({ ...base, timing: { ...base.timing, splits: [{ at: 200_000, by: 'load', loadMs: null }] }, loadExcludedMs: 600_000 })).toEqual(['loadExcludedMs']);
    // 区切りが 0 個なら、総タイムと同じ。
    expect(paths({ ...base, timing: { ...base.timing, splits: [] }, loadExcludedMs: 600_000 })).toBeUndefined();
    expect(paths({ ...base, timing: { ...base.timing, splits: [] }, loadExcludedMs: 599_999 })).toEqual(['loadExcludedMs']);
  });

  it('持てる幅：ゲームの版は 16 字、リンクは 300 字、説明は 1000 字まで', () => {
    expect(RECORD_LIMITS).toEqual({ gameVersionLength: 16, linkLength: 300, descriptionLength: 1000 });
    expect(recordContentSchema.safeParse({ ...base, gameVersion: 'x'.repeat(16) }).success).toBe(true);
    expect(recordContentSchema.safeParse({ ...base, gameVersion: 'x'.repeat(17) }).success).toBe(false);
    expect(recordContentSchema.safeParse({ ...base, gameVersion: null }).success).toBe(true);
    expect(recordContentSchema.safeParse({ ...base, gameVersion: '6.2\n' }).success).toBe(false);
    const link = (length: number) => ({ kind: 'link', url: `https://example.com/${'a'.repeat(length - 20)}` });
    expect(link(300).url).toHaveLength(300);
    expect(recordContentSchema.safeParse({ ...base, video: link(300) }).success).toBe(true);
    expect(recordContentSchema.safeParse({ ...base, video: link(301) }).success).toBe(false);
  });

  it('出すかどうかの選び方は、4項目のオン・オフ。初めは、全部オン', () => {
    expect(PUBLISH_ITEMS).toEqual(['splits', 'route', 'tsurumi', 'artifacts']);
    expect(Object.keys(DEFAULT_PUBLISH_CHOICES)).toEqual([...PUBLISH_ITEMS]);
    expect(Object.values(DEFAULT_PUBLISH_CHOICES)).toEqual([true, true, true, true]);
    expect(publishChoicesSchema.safeParse(DEFAULT_PUBLISH_CHOICES).success).toBe(true);
    expect(publishChoicesSchema.safeParse({ ...DEFAULT_PUBLISH_CHOICES, description: true }).success).toBe(false);
    expect(publishChoicesSchema.safeParse({ splits: true, route: true, tsurumi: true }).success).toBe(false);
  });

  it('残す形は、選んだことのある項目だけ。書いていない項目は、初めの値として読む', () => {
    for (const chosen of [{ splits: false }, { route: true }, { splits: false, artifacts: false }, { ...DEFAULT_PUBLISH_CHOICES, tsurumi: false }]) {
      expect(chosenToPublishSchema.parse(chosen)).toStrictEqual(chosen);
      expect(publishChoicesOf(chosen)).toStrictEqual({ ...DEFAULT_PUBLISH_CHOICES, ...chosen });
    }
    expect(publishChoicesOf(null)).toStrictEqual(DEFAULT_PUBLISH_CHOICES);
    expect(publishChoicesOf(null)).not.toBe(DEFAULT_PUBLISH_CHOICES);
    // 1つも選んでいない・知らない項目・真偽でない値は、通さない。
    for (const wrong of [{}, { description: true }, { splits: false, description: true }, { splits: null }, { splits: 1 }, null, []]) {
      expect(chosenToPublishSchema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
    }
  });

  it('動画は、YouTube の番号か、https のリンク', () => {
    const link = (url: unknown) => recordContentSchema.safeParse({ ...base, video: { kind: 'link', url } });
    for (const url of [
      'https://www.twitch.tv/videos/123?t=1h',
      'https://example.com',
      'https://example.com/',
      'https://EXAMPLE.com/Path?x=1#top',
      'https://a-b.example.co.jp/v/1',
      'https://www.bilibili.com/video/BV1xx411c7mD',
      // 番号を読めない YouTube の URL（再生リストなど）は、ふつうのリンク。
      'https://www.youtube.com/playlist?list=PL1234567890',
    ]) {
      const result = link(url);
      expect(result.success, url).toBe(true);
      // 通した URL は、ブラウザの読み方でも、同じ場所を指す。
      const parsed = new URL(url);
      expect([parsed.protocol, parsed.username, parsed.password, parsed.port], url).toEqual(['https:', '', '', '']);
      expect(url.toLowerCase().startsWith(`https://${parsed.hostname}`), url).toBe(true);
    }
    for (const url of [
      'http://example.com/a',
      'javascript:alert(1)',
      'https://',
      'https://exa mple.com',
      'https://example.com/a b',
      'https://user@example.com/',
      'https://example.com/"><script>',
      'https://example.com\\@evil.example/',
      // 場所が、点で区切った名前で、最後が英字、ではない。
      'https://localhost/',
      'https://9',
      'https://0x7f.1/',
      'https://127.0.0.1/',
      'https://169.254.169.254/latest',
      'https://[::1]/',
      'https://example.com:443/',
      'https://example.com:99999/',
      'https://xn--/',
      'https://xn--a.com/',
      'https://a.xn--p1ai/',
      'https://example.com./',
      'https://.example.com/',
      'https://-a.example.com/',
      'https://a-.example.com/',
      'https://a..example.com/',
      `https://${'a'.repeat(64)}.com/`,
      'https://example.c/',
      // 番号を読める YouTube の動画は、`youtube` で持つ。
      'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
      'https://youtu.be/dQw4w9WgXcQ',
      null,
      1,
    ]) {
      expect(link(url).success, String(url)).toBe(false);
    }
    // 長さ・形・YouTube の、どれが合わなくても、断るのは1回。
    const bad = link(`https://youtu.be/dQw4w9WgXcQ?${' '.repeat(400)}`);
    expect(bad.success ? [] : bad.error.issues.map((issue) => issue.path.join('.'))).toEqual(['video.url']);
    expect(recordContentSchema.safeParse({ ...base, video: { kind: 'youtube', id: 'short', startMs: null } }).success).toBe(false);
  });

  it('編成を出すときの写しは、もとと別の入れ物', () => {
    const team = [member] as never;
    const copy = recordTeam(team, true);
    expect(copy).toEqual(team);
    expect(copy[0]).not.toBe((team as unknown[])[0]);
  });
});

describe('鶴観の配置・取り方・説明', () => {
  const route = version('W', 3, 'W', 4);
  const base = made(withLayout(run(route, 600_000, [[200_000, 5_000]], { tsurumi: { cycle: 'C', layout: null, entered: true, fullRound: true } }), LAYOUT), route, input);

  it('鶴観の配置は、鶴観に入ったと確かめた実走で、呼び方か配置の、どちらかがあるときだけ出る', () => {
    const entered = { entered: true, fullRound: null };
    const onlyCycle = withLayout(run(null, 600_000, undefined, { tsurumi: { cycle: 'B', layout: null, ...entered } }));
    expect(made(onlyCycle, null, input).tsurumi).toEqual({ cycle: 'B', layout: null });
    const onlyLayout = withLayout(run(null, 600_000, undefined, { tsurumi: { cycle: null, layout: null, ...entered } }), LAYOUT);
    expect(made(onlyLayout, null, input).tsurumi).toEqual({ cycle: null, layout: LAYOUT });
    // 入っていない実走・入ったかを確かめていない実走の配置は、その走りが使った配置ではないので、出せない。
    for (const state of [{ entered: false, fullRound: false }, { entered: false, fullRound: null }, { entered: null, fullRound: null }]) {
      const notUsed = withLayout(run(null, 600_000, undefined, { tsurumi: { cycle: 'C', layout: null, ...state } }), LAYOUT);
      expect(publishableItems(notUsed, null).tsurumi, JSON.stringify(state)).toBe(false);
      expect(made(notUsed, null, input).tsurumi, JSON.stringify(state)).toBeNull();
    }
    // 入ったか・全部回ったかだけでは、出すものが無い。
    const checked = withLayout(run(null, 600_000, undefined, { tsurumi: { cycle: null, layout: null, entered: true, fullRound: true } }));
    expect(publishableItems(checked, null).tsurumi).toBe(false);
    expect(made(checked, null, input).tsurumi).toBeNull();
    expect(recordContentSchema.safeParse({ ...base, tsurumi: { cycle: null, layout: null } }).success).toBe(false);
    expect(recordContentSchema.safeParse({ ...base, tsurumi: { cycle: null, layout: 'CBCCCBCCC' } }).success).toBe(false);
  });

  it('区間タイムの取り方は、区間タイムを出すときだけ', () => {
    expect(recordContentSchema.safeParse({ ...base, measuredBy: null }).success).toBe(true);
    expect(recordContentSchema.safeParse({ ...base, measuredBy: 'entered' }).success).toBe(false);
    const total = { ...base, timing: { kind: 'total', totalMs: 600_000 } };
    expect(recordContentSchema.safeParse(total).success).toBe(false);
    expect(recordContentSchema.safeParse({ ...total, measuredBy: null }).success).toBe(true);
  });

  it('説明は、複数行で書ける', () => {
    expect(recordContentSchema.safeParse({ ...base, description: '1行目\n\n3行目' }).success).toBe(true);
    for (const text of ['', ' ', '\n', 'a\n', '\na', 'a\r\nb', 'a\tb', 'a\u202Eb', 'x'.repeat(1001)]) {
      expect(recordContentSchema.safeParse({ ...base, description: text }).success, JSON.stringify(text)).toBe(false);
    }
    expect(recordContentSchema.safeParse({ ...base, description: 'x'.repeat(1000) }).success).toBe(true);
  });
});

describe('記録の金数と、そこから決まるもの', () => {
  const rules = (mode: RecordMode, ...names: RecordCondition[]): RecordRules => {
    const made = categoryOf(mode, 'npui', { ...none, ...Object.fromEntries(names.map((name) => [name, true])) });
    if (!made.has) throw new Error(made.why);
    return { kind: 'current', category: made.value, tools: null, blessing: null };
  };
  const legacy: RecordRules = { kind: 'legacy', label: 'Cost 16' };
  // ★4 の2人と、恒常の★5 の1人。
  const three = teamOf('F6/F5', 'F6/F5', 'S0/F1');
  const four = teamOf('F6/F5', 'F6/F5', 'S0/F1', 'L2/L1');
  const all = ['low', 'middle', 'high', 'unlimited'];

  it('遊び方は、記録の決まりから取る', () => {
    expect(recordCost({ rules: rules('solo'), team: three }, costCatalog, null)).toEqual({
      team: { character: 1, weapon: 0, exact: true, limitedC6: 0, lowConstellation: true },
      divisions: all,
      fitsCategory: true,
      lowConstellationTag: true,
    });
    // Co-op は、4人。3人しか残っていなければ、全部は分かっていない。
    expect(recordCost({ rules: rules('coop'), team: three }, costCatalog, null)).toEqual({
      team: { character: 1, weapon: 0, exact: false, limitedC6: 0, lowConstellation: null },
      divisions: ['unlimited'],
      fitsCategory: true,
      lowConstellationTag: false,
    });
    expect(recordCost({ rules: rules('coop'), team: four }, costCatalog, null).divisions).toEqual(all);
  });

  it('古い決まりの記録は、遊び方が分からないものとして数える。区分には、いつも合う。札は、付けない', () => {
    expect(recordCost({ rules: legacy, team: three }, costCatalog, null)).toEqual({
      team: { character: 1, weapon: 0, exact: false, limitedC6: 0, lowConstellation: null },
      divisions: ['unlimited'],
      fitsCategory: true,
      lowConstellationTag: false,
    });
    expect(recordCost({ rules: legacy, team: four }, costCatalog, null)).toEqual({
      team: { character: 4, weapon: 1, exact: true, limitedC6: 0, lowConstellation: true },
      divisions: all,
      fitsCategory: true,
      lowConstellationTag: false,
    });
    // 低凸の条件を外れた編成でも、区分には合う（合わせる区分が、無い）。
    expect(recordCost({ rules: legacy, team: teamOf('L3/F1') }, costCatalog, null)).toMatchObject({ fitsCategory: true, lowConstellationTag: false });
  });

  it('「飯あり」の区分に合うか・「低凸」の札は、区分と編成の両方で決まる', () => {
    const high = teamOf('L3/F1');
    const unknown = teamOf('L?/F1');
    expect(recordCost({ rules: rules('solo', 'food'), team: three }, costCatalog, null)).toMatchObject({ fitsCategory: true, lowConstellationTag: true });
    expect(recordCost({ rules: rules('solo', 'food'), team: high }, costCatalog, null)).toMatchObject({ fitsCategory: false, lowConstellationTag: false });
    expect(recordCost({ rules: rules('solo', 'food'), team: unknown }, costCatalog, null)).toMatchObject({ fitsCategory: null, lowConstellationTag: null });
    expect(recordCost({ rules: rules('solo'), team: high }, costCatalog, null)).toMatchObject({ fitsCategory: true, lowConstellationTag: false });
    expect(recordCost({ rules: rules('solo', 'anything'), team: three }, costCatalog, null)).toMatchObject({ fitsCategory: true, lowConstellationTag: false });
  });

  it('編成の無い記録は、上限なしにだけ並ぶ。札は、決まらない', () => {
    expect(recordCost({ rules: rules('solo'), team: null }, costCatalog, null)).toEqual({
      team: { character: 0, weapon: 0, exact: false, limitedC6: 0, lowConstellation: null },
      divisions: ['unlimited'],
      fitsCategory: true,
      lowConstellationTag: null,
    });
    expect(recordCost({ rules: rules('solo', 'food'), team: null }, costCatalog, null).fitsCategory).toBeNull();
  });

  describe('もとの場所で、低凸の区分に入っている記録', () => {
    const low = { low: true };
    it('編成から決まらなければ、低凸として扱う：札が付き、High から上に並び、「飯あり」に合う。数えた金数は、変わらない', () => {
      for (const team of [null, teamOf('L?/F1'), teamOf('L2/L?')]) {
        const without = recordCost({ rules: rules('solo'), team }, costCatalog, null);
        expect(without).toMatchObject({ divisions: ['unlimited'], lowConstellationTag: null });
        expect(recordCost({ rules: rules('solo'), team }, costCatalog, low)).toEqual({ team: { ...without.team, lowConstellation: true }, divisions: ['high', 'unlimited'], fitsCategory: true, lowConstellationTag: true });
      }
      expect(recordCost({ rules: rules('solo', 'food'), team: null }, costCatalog, low)).toMatchObject({ fitsCategory: true, lowConstellationTag: true });
    });

    it('編成から決まるなら、編成のとおり', () => {
      // 分かった分だけで、もう外れている編成も。
      for (const team of [three, teamOf('L3/F1'), teamOf('L3/L?')]) expect(recordCost({ rules: rules('solo'), team }, costCatalog, low)).toEqual(recordCost({ rules: rules('solo'), team }, costCatalog, null));
      expect(recordCost({ rules: rules('solo', 'food'), team: teamOf('L3/F1') }, costCatalog, low).fitsCategory).toBe(false);
    });

    it('「なんでもあり」には、札を付けない。古い決まりは、変わらない。低凸の区分でなければ、無いのと同じ', () => {
      expect(recordCost({ rules: rules('solo', 'anything'), team: null }, costCatalog, low).lowConstellationTag).toBe(false);
      expect(recordCost({ rules: legacy, team: null }, costCatalog, low)).toEqual(recordCost({ rules: legacy, team: null }, costCatalog, null));
      expect(recordCost({ rules: rules('solo'), team: null }, costCatalog, { low: false })).toEqual(recordCost({ rules: rules('solo'), team: null }, costCatalog, null));
    });

    it('低凸の編成は、いちばん重くても、High に入る。Middle には、入らないものがある', () => {
      const heaviest = teamOf('L2/L2', 'L2/L2', 'L0/L2', 'L0/L2');
      expect(recordCost({ rules: rules('solo'), team: heaviest }, costCatalog, null)).toEqual({ team: { character: 8, weapon: 8, exact: true, limitedC6: 0, lowConstellation: true }, divisions: ['high', 'unlimited'], fitsCategory: true, lowConstellationTag: true });
    });
  });
});

describe('じかに申請する記録', () => {
  const base = made(withLayout(run(null, 600_000)), null, input);
  const paths = (value: unknown) => {
    const result = submittedRecordSchema.safeParse(value);
    return result.success ? [] : result.error.issues.map((issue) => issue.path.join('.'));
  };

  it('取り込んだ記録には許す形のうち、じかの申請では断るもの', () => {
    expect(paths(base)).toEqual([]);
    const variants: [unknown, string][] = [
      [{ ...base, rules: { kind: 'legacy', label: '旧コスト 16' } }, 'rules.kind'],
      [{ ...base, rules: { ...input.rules, blessing: null } }, 'rules.blessing'],
      [{ ...base, video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } }, 'video.kind'],
      [{ ...base, date: null }, 'date'],
    ];
    for (const [value, path] of variants) {
      expect(recordContentSchema.safeParse(value).success, path).toBe(true);
      expect(paths(value), path).toEqual([path]);
    }
    // なんでもありは、道具の決まりを選ぶ。
    const anything = categoryOf('solo', 'npui', { ...none, anything: true });
    if (!anything.has) throw new Error('category');
    const free = { ...base, rules: { kind: 'current', category: anything.value, tools: null, blessing: false } };
    expect(recordContentSchema.safeParse(free).success).toBe(true);
    expect(paths(free)).toEqual(['rules.tools']);
    expect(paths({ ...free, rules: { ...free.rules, tools: 'restricted' } })).toEqual([]);
  });

  it('区間タイムを出すなら、取り方が分かっていること', () => {
    const withSplits = made(withLayout(run(null, 600_000, [[200_000, 5_000]])), null, input);
    expect(withSplits.measuredBy).toBe('desktop');
    expect(paths(withSplits)).toEqual([]);
    const unknown = { ...withSplits, measuredBy: null };
    expect(recordContentSchema.safeParse(unknown).success).toBe(true);
    expect(paths(unknown)).toEqual(['measuredBy']);
    // 取り方は、実走の計り方を、そのまま写す。
    for (const source of ['manual', 'video'] as const) {
      const from = run(null, 600_000, [[200_000, 5_000]], source === 'video' ? { source, startedAt: null } : { source });
      expect(made(from, null, input).measuredBy).toBe(source);
    }
  });

  it('実走から作るときも、同じ確かめを通す', () => {
    const legacy = { ...input, rules: { kind: 'legacy', label: '旧コスト 16' } as const };
    expect(recordContentFromRun(withLayout(run(null, 600_000)), null, legacy)).toEqual({ has: false, why: 'invalid' });
  });
});

describe('掲載している中身からの、変わり方', () => {
  const route = version('W', 3, 'W', 4, 'W', 5);
  const full = withLayout(
    run(route, 600_000, [[200_000, 5_000], [400_000, 6_000]], { tsurumi: { cycle: 'C', layout: null, entered: true, fullRound: true }, team: [member] }),
    LAYOUT,
  );
  const all = made(full, route, { ...input, description: '説明' });
  const bare = made(full, route, { ...input, description: '説明', choices: { splits: false, route: false, tsurumi: false, artifacts: false }, loadExcluded: false });

  it('同じなら、同じ', () => {
    expect(recordChange(all, made(full, route, { ...input, description: '説明' }))).toEqual({ kind: 'same' });
  });

  it('項目を引っ込めるだけ・足すだけなら、出す範囲の変更', () => {
    expect(recordChange(all, { ...bare, loadExcludedMs: all.loadExcludedMs })).toEqual({ kind: 'scope', added: [], removed: ['splits', 'route', 'tsurumi', 'artifacts'] });
    expect(recordChange({ ...bare, loadExcludedMs: all.loadExcludedMs }, all)).toEqual({ kind: 'scope', added: ['splits', 'route', 'tsurumi', 'artifacts'], removed: [] });
    // 引っ込めるのと、足すのが、混ざってもよい。
    const mixed = { ...all, route: null, description: null };
    const other = { ...all, tsurumi: null, loadExcludedMs: null };
    expect(recordChange(other, mixed)).toEqual({ kind: 'revision' }); // ロード除外タイムと説明は、足せない
    expect(recordChange({ ...all, tsurumi: null }, { ...all, route: null, description: null })).toEqual({ kind: 'scope', added: ['tsurumi'], removed: ['route', 'description'] });
    expect(recordChange(all, { ...all, loadExcludedMs: null })).toEqual({ kind: 'scope', added: [], removed: ['loadExcluded'] });
  });

  it('そのほかは、直す申請', () => {
    const changes: Partial<typeof all>[] = [
      { timing: { kind: 'total', totalMs: 599_999 } as never, measuredBy: null, loadExcludedMs: null },
      { video: { kind: 'youtube', id: 'aaaaaaaaaaa', startMs: null } as never },
      { video: { ...all.video, startMs: 1 } as never },
      { gameVersion: '6.3' },
      { date: '2026-12-14' as never },
      { rules: { ...input.rules, blessing: true } as never },
      { description: '別の説明' },
      { team: [{ ...member, constellation: 3 }] as never },
      { team: null },
      { tsurumi: { cycle: 'B', layout: LAYOUT } as never },
      { tsurumi: { cycle: 'C', layout: null } as never },
      { route: { ...all.route, version: route.route } as never },
      { team: [{ ...member, level: 80 }] as never },
      { measuredBy: 'manual' },
    ];
    for (const change of changes) {
      const next = recordContentSchema.parse({ ...all, ...change });
      expect(recordChange(all, next), JSON.stringify(change)).toEqual({ kind: 'revision' });
    }
    expect(recordChange({ ...all, loadExcludedMs: null }, all)).toEqual({ kind: 'revision' });
    expect(recordChange({ ...all, description: null }, all)).toEqual({ kind: 'revision' });
    // 編成の人数が違う（前の人は、同じ）。
    const second = { ...member, character: 'Xilonen', weapon: null };
    const two = recordContentSchema.parse({ ...all, team: [member, second] });
    expect(recordChange(all, two)).toEqual({ kind: 'revision' });
    expect(recordChange(two, all)).toEqual({ kind: 'revision' });
    // 区切りの数が違う（前の区切りは、同じ）。
    const fewer = recordContentSchema.parse({ ...all, loadExcludedMs: null, timing: { ...all.timing, splits: [{ at: 200_000, by: 'load', loadMs: 5_000 }] } });
    const more = recordContentSchema.parse({ ...all, loadExcludedMs: null });
    expect(recordChange(fewer, more)).toEqual({ kind: 'revision' });
    expect(recordChange(more, fewer)).toEqual({ kind: 'revision' });
    // 区切りの1つが違う。
    const moved = recordContentSchema.parse({ ...all, timing: { ...all.timing, splits: [{ at: 200_001, by: 'load', loadMs: 5_000 }, { at: 400_000, by: 'load', loadMs: 6_000 }] } });
    expect(recordChange(all, moved)).toEqual({ kind: 'revision' });
  });

  it('項目の入れ替え（引っ込めて、別の中身で出し直す）は、2回に分ければ通るが、1回では直す申請', () => {
    const swapped = recordContentSchema.parse({ ...all, tsurumi: { cycle: 'B', layout: null } });
    expect(recordChange(all, swapped)).toEqual({ kind: 'revision' });
  });
});
