import { describe, expect, expectTypeOf, it } from 'vitest';
import type { ArtifactSetCount } from './build.ts';
import { categoryOf, type RecordConditions, type RecordMode, type RecordRules } from './category.ts';
import type { ArtifactSetKey, CharacterKey } from './game.ts';
import type { RouteVersionId } from './id.ts';
import type { FloorId, MapId, WarpPointId } from './map.ts';
import { type CostTable, type ListedRecord, type RecordList, recordListOf } from './ranking.ts';
import type { RecordCoreMember } from './recordParts.ts';
import { jst } from './testing.ts';
import {
  characterTrend, ENOUGH_PEOPLE, HALF_LIFE_DAYS, isUsual, pairTrend, PLACE_RADIUS, placeTrend, RECENT_WEIGHT, recordListForAi, type ListedParts, type PartsListPage, type PartsList,
  partsListOf, type RouteMarks, setTrend, teamTrend, type Trend, type TrendForAi, tsurumiTrend, type Uses, warpTrend, weaponTrend,
} from './trend.ts';
import { TSURUMI_SPOTS, type TsurumiLayout } from './tsurumi.ts';

// 使われている割合の計算（DK-0170）。割合は、手で計算した値と比べる。

const NOW = jst('2026-12-26T12:00:00');
const COSTS: CostTable = { characters: { limited5: [], standard5: [], other: [] }, weapons: { limited5: [], standard5: [], other: [] } };
/** `days` 日前の、走った日。 */
const ago = (days: number): string => new Date(Date.UTC(2026, 11, 26 - days)).toISOString().slice(0, 10);
const NONE: RecordConditions = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
function rules(conditions: Partial<RecordConditions> = {}, mode: RecordMode = 'solo'): RecordRules {
  const category = categoryOf(mode, 'npui', { ...NONE, ...conditions });
  if (!category.has) throw new Error(category.why);
  return { kind: 'current', category: category.value, tools: null, blessing: null };
}
const LEGACY: RecordRules = { kind: 'legacy', label: '古い決まり' };

type Like = { readonly days?: number | null; readonly who?: string | readonly string[]; readonly rules?: RecordRules; readonly source?: boolean; readonly use?: Partial<Omit<ListedParts, 'id'>> };
/** 編成の書き方：`A B/w1`（キャラと、武器。武器の無いものは、分からない）。`null` は、編成が分からない。 */
type Run = readonly [team: string | null, like?: Like];

let made = 0;
/** 書き換えると投げる、一覧と、集計に使う分。 */
function given(runs: readonly Run[], routes: readonly RouteMarks[] = []): { readonly list: RecordList; readonly parts: PartsList } {
  const parts: ListedParts[] = [];
  const records = runs.map(([team, { days = 0, who = `runner-${(made += 1)}`, rules: of = rules(), source = false, use } = {}], n): ListedRecord => {
    const id = `record-${n}`;
    if (use !== undefined) parts.push({ id, sets: null, tsurumi: null, route: null, ...use });
    const members = team?.split(' ').map((one) => one.split('/')).map(([character, weapon]) => ({ character, constellation: 0, weapon: weapon === undefined ? null : { weapon, refinement: 1 } }));
    return {
      id,
      runners: [who].flat().map((one) => ({ id: one, name: { ja: one, romaji: one } })),
      publishedAt: n,
      loadExcludedMs: null,
      source: source ? { site: 'src', id: 'abcd1234', low: false, mavuika: false } : null,
      summary: {
        rules: of, gameVersion: null, date: (days === null ? null : ago(days)) as ListedRecord['summary']['date'], totalMs: 600_000 as ListedRecord['summary']['totalMs'], video: { kind: 'link' },
        team: (members ?? null) as readonly RecordCoreMember[] | null, shows: { splits: false, route: false, tsurumi: false, artifacts: false, loadExcluded: false, description: false },
      },
    };
  });
  return joined(records, parts, routes);
}
function joined(records: readonly ListedRecord[], parts: readonly ListedParts[], routes: readonly RouteMarks[]) {
  const [list, all] = [recordListOf([{ records, costs: COSTS, after: null, next: null }]), partsListOf([{ records: parts, routes, after: null, next: null }])];
  if (list === null || all === null) throw new Error('not whole');
  return { list: frozen(list), parts: frozen(all) };
}
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) for (const one of Object.values(Object.freeze(value))) frozen(one);
  return value;
}
const listOf = (...runs: readonly Run[]): RecordList => given(runs).list;

/** 答えを、`名前 割合 人数` の並びにする。 */
const lines = <What>(trend: Trend<Uses<What>>, name: (what: What) => string = String): string[] | 'few' => (trend.has ? trend.value.uses.map(({ what, share, people }) => `${name(what)} ${share} ${people}`) : trend.why);
const characters = (list: RecordList) => lines(characterTrend(list, NOW));

it('決めた数', () => {
  expect([Object.values(HALF_LIFE_DAYS), RECENT_WEIGHT, ENOUGH_PEOPLE, PLACE_RADIUS]).toStrictEqual([Array.from({ length: 8 }, () => 84), 0.25, 3, 25]);
});

describe('重みと、人', () => {
  it('何回走っても、1人は1人ぶん', () => {
    const many = Array.from({ length: 30 }, (_, n) => ['A', { who: 'x', days: n % 3 }] as const);
    expect(characters(listOf(...many, ['B', { who: 'y' }], ['B', { who: 'z' }]))).toStrictEqual(['B 0.666667 2', 'A 0.333333 1']);
  });

  it('84 日前の記録は、半分の重み。人の重みは、いちばん新しい記録の重み', () => {
    // A：2 ÷ 2.5、B：0.5 ÷ 2.5。
    expect(characters(listOf(['A'], ['A'], ['B', { days: 84 }]))).toStrictEqual(['A 0.8 2', 'B 0.2 1']);
    // x の中では、A が 1 ÷ 1.75、B が 0.5 ÷ 1.75、C が 0.25 ÷ 1.75。x の重みは 1。
    expect(characters(listOf(['A', { who: 'x' }], ['B', { who: 'x', days: 84 }], ['C', { who: 'x', days: 168 }], ['D'], ['D']))).toStrictEqual(['D 0.666667 2', 'A 0.190476 1', 'B 0.095238 1', 'C 0.047619 1']);
  });

  it('走るのをやめた人の分は、だんだん減る', () => {
    const shares = [0, 84, 168, 840].map((days) => characterTrend(listOf(['A', { days }], ['B'], ['B'], ['B']), NOW)).map((trend) => (trend.has ? trend.value.uses.find(({ what }) => String(what) === 'A')?.share : null));
    expect(shares).toStrictEqual([0.25, 0.142857, 0.076923, 0.000325]);
  });

  it('走った日の無い記録は、数えない（その人の、ほかの記録は数える）。先の日付は、今日と同じ', () => {
    const list = listOf(['A', { days: null, who: 'x' }], ['B', { who: 'x' }], ['A', { days: null }], ['B'], ['C', { days: -40 }]);
    expect(characters(list)).toStrictEqual(['B 0.666667 2', 'C 0.333333 1']);
    expect(characterTrend(list, NOW)).toMatchObject({ value: { people: 3 } });
  });

  it('日付は、日本時間の朝5時で変わる', () => {
    // 12-26 の分が2つと、12-27 の分が1つ。27 日になるまでは、どれも、今日と同じ重み。なったあとは、26 日の分が、1日前（0.991782）。
    const list = listOf(['A'], ['A'], ['B', { days: -1 }]);
    expect(lines(characterTrend(list, jst('2026-12-27T04:59:59.999')))).toStrictEqual(['A 0.666667 2', 'B 0.333333 1']);
    expect(lines(characterTrend(list, jst('2026-12-27T05:00:00')))).toStrictEqual(['A 0.66483 2', 'B 0.33517 1']);
  });

  it('168 日より新しい記録のある人が、3人いなければ、まだ足りない', () => {
    expect(characters(listOf(['A'], ['A', { days: 168 }]))).toBe('few');
    expect(characters(listOf(['A'], ['A'], ['A', { days: 169 }]))).toBe('few');
    expect(characters(listOf(['A'], ['A'], ['A', { days: 168 }]))).toStrictEqual(['A 1 3']);
    expect(characters(listOf(['A', { who: 'x' }], ['B', { who: 'x' }], ['A', { who: 'y' }]))).toBe('few');
    expect(characters(listOf())).toBe('few');
    // 何十年も前の記録しか無い人は、並びにも入らない。
    expect(characterTrend(listOf(['A'], ['A'], ['A'], ['B', { days: 9_000 }]), NOW)).toStrictEqual({ has: true, value: { people: 3, uses: [{ what: 'A', share: 1, people: 3 }] } });
    // 見るのは、いちばん新しい記録。古い記録が、いくつあっても、足りるようにはならない。
    expect(characters(listOf(['A'], ['A'], ...Array.from({ length: 10 }, () => ['A', { who: 'x', days: 200 }] as const)))).toBe('few');
  });

  it('人の数は、このごろ（168 日より新しい記録で）走っている人・使った人。昔の人は、割合には、軽く入る', () => {
    const old = Array.from({ length: 100 }, () => ['A', { days: 1_095 }] as const);
    expect(characterTrend(listOf(...old, ['B'], ['B'], ['B']), NOW)).toStrictEqual({ has: true, value: { people: 3, uses: [{ what: 'B', share: 0.996046, people: 3 }, { what: 'A', share: 0.003954, people: 0 }] } });
    // いまも走っている人が、昔だけ使った物も、同じ。168 日は入り、169 日は入らない。
    const x = { who: 'x' };
    expect(characters(listOf(['A', x], ['B', { ...x, days: 168 }], ['C', { ...x, days: 169 }], ['A'], ['A']))).toStrictEqual(['A 0.889194 3', 'B 0.055632 1', 'C 0.055175 0']);
  });

  it('1人の中で、ほかの記録に比べて軽すぎる記録（全体の 0 になるもの）は、並びに入らない', () => {
    const { list, parts } = given([using('new', { who: 'x' }), using('new', { who: 'x' }), using('new', { who: 'x' }), using('old', { who: 'x', days: 2_520 }), using('new'), using('new')], [route('old', ['2:1'], [0, 0]), route('new', ['2:2'], [500, 0])]);
    expect(lines(warpTrend(list, parts, NOW, TEYVAT))).toStrictEqual(['2 1 3']);
    expect(lines(placeTrend(list, parts, NOW, TEYVAT), ({ x, y }) => `${x},${y}`)).toStrictEqual(['500,0 1 3']);
  });

  it('2人の記録は、2人それぞれの1件。片方がほかでも走っていれば、その人の中で分け合う', () => {
    const coop = { rules: rules({}, 'coop') };
    const list = listOf(['A', { who: ['x', 'y'], ...coop }], ['B', { who: 'y', ...coop }], ['B', coop], ['B', coop]);
    // A：x の 1 と、y の 1/2。B：y の 1/2 と、ほかの2人の 1 ずつ。
    expect(lines(characterTrend(list, NOW, () => true))).toStrictEqual(['B 0.625 3', 'A 0.375 2']);
  });

  it('同じ割合なら、使った人の多いほうが先。それも同じなら、名前の順', () => {
    expect(characters(listOf(['C B', { who: 'x' }], ['A B'], ['A C']))).toStrictEqual(['A 0.666667 2', 'B 0.666667 2', 'C 0.666667 2']);
    // A と B は、どちらも 1/2。A は2人が半分ずつ、B は1人が全部（と、半分の1人ずつ）。
    expect(characters(listOf(['A', { who: 'x' }], ['C', { who: 'x' }], ['A', { who: 'y' }], ['C', { who: 'y' }], ['B'], ['D']))).toStrictEqual(['A 0.25 2', 'C 0.25 2', 'B 0.25 1', 'D 0.25 1']);
  });
});

describe('編成の側', () => {
  it('編成の分からない記録・いつもの決まりでない記録は、数えない。選ぶものを渡せば、替えられる', () => {
    const others = [LEGACY, rules({ enkanomiya: true }), rules({ wl8: true }), rules({ anything: true }), rules({}, 'coop')];
    const list = listOf(['A'], ['A', { rules: rules({ food: true }) }], ['A', { rules: rules({ leyline: true }) }], [null], ...others.map((of) => ['B', { rules: of }] as const));
    expect(characterTrend(list, NOW)).toStrictEqual({ has: true, value: { people: 3, uses: [{ what: 'A', share: 1, people: 3 }] } });
    expect(others.map(isUsual)).toStrictEqual(others.map(() => false));
    expect(lines(characterTrend(list, NOW, (of) => !isUsual(of)))).toStrictEqual(['B 1 5']);
    for (const trend of [teamTrend(list, NOW), pairTrend(list, NOW)]) expect(trend).toMatchObject({ value: { people: 3 } });
  });

  it('編成は、席の順によらず、同じキャラの組。2人組は、同じ編成に入ったもの', () => {
    const list = listOf(['B A'], ['A B'], ['A B C'], ['A']);
    expect(lines(teamTrend(list, NOW), (team) => team.join('+'))).toStrictEqual(['A+B 0.5 2', 'A 0.25 1', 'A+B+C 0.25 1']);
    expect(lines(pairTrend(list, NOW), (pair) => pair.join('+'))).toStrictEqual(['A+B 0.75 3', 'A+C 0.25 1', 'B+C 0.25 1']);
  });

  it('武器は、そのキャラを使い、武器の分かっている記録のある人の中の割合', () => {
    const list = listOf(['A/v B/w'], ['A/v'], ['A/w'], ['A'], ['B/x'], ['A/w', { rules: LEGACY }]);
    expect(weaponTrend(list, NOW, 'A' as CharacterKey)).toStrictEqual({ has: true, value: { people: 3, uses: [{ what: 'v', share: 0.666667, people: 2 }, { what: 'w', share: 0.333333, people: 1 }] } });
    expect(weaponTrend(list, NOW, 'B' as CharacterKey)).toStrictEqual({ has: false, why: 'few' });
    expect(weaponTrend(list, NOW, 'Z' as CharacterKey)).toStrictEqual({ has: false, why: 'few' });
  });

  it('聖遺物は、効いているセットの組（4つか、2つ。並べる順は、見ない）。もとは、そのキャラの分を出している人', () => {
    const counts = (...marks: readonly string[]) => marks.map((mark) => ({ set: mark.slice(1) as ArtifactSetKey, count: Number(mark[0]) })) as ArtifactSetCount[];
    const wearing = (...sets: (ArtifactSetCount[] | null)[]): Like => ({ use: { sets } });
    const { list, parts } = given([
      ['A', wearing(counts('5s'))],
      ['B A', wearing(counts('4z'), counts('1t', '4s'))],
      ['A', wearing(counts('2t', '2s', '1u'))],
      ['A', wearing(counts('3s', '2t'))],
      ['A', wearing(counts('1s', '1t'))],
      ['A', wearing([])],
      ['A B', wearing(null, counts('4z'))],
      ['A', { use: { sets: null } }],
      ['A'],
      ['A', { ...wearing(counts('4u')), rules: LEGACY }],
    ]);
    const trend = setTrend(list, parts, NOW, 'A' as CharacterKey);
    expect(trend).toMatchObject({ value: { people: 6 } });
    expect(lines(trend, (sets) => sets.map(({ set, count }) => `${count}${set}`).join('+') || '-')).toStrictEqual(['- 0.333333 2', '2s+2t 0.333333 2', '4s 0.333333 2']);
    expect(setTrend(list, parts, NOW, 'B' as CharacterKey)).toStrictEqual({ has: false, why: 'few' });
  });
});

const [TEYVAT, ENKA] = ['2', '7'] as unknown as readonly [MapId, MapId];
/** ルートの版。ワープは `地図:番号`、敵群は `[x, y]`・`[x, y, 階]`・`[x, y, 階, 地図]`。 */
const route = (id: string, warps: readonly string[], ...groups: readonly (readonly [x: number, y: number, floor?: string | null, map?: MapId])[]): RouteMarks => ({
  id: id as RouteVersionId,
  warps: warps.map((mark) => mark.split(':') as unknown as [MapId, WarpPointId]),
  groups: groups.map(([x, y, floor = null, map = TEYVAT]) => [map, floor as FloorId | null, x, y] as const),
});
const using = (id: string, like: Like = {}): Run => [null, { ...like, use: { route: id as RouteVersionId } }];

describe('地図の側', () => {
  it('ワープ：その地図を通るルートのある人の中の割合。決まりは問わない。同じワープを2回通っても、1回', () => {
    const { list, parts } = given(
      [using('r1'), using('r2'), using('r3', { rules: LEGACY }), using('r4'), using('hidden'), ['A']],
      [route('r1', ['2:10', '2:11', '2:10']), route('r2', ['2:10', '7:70']), route('r3', ['7:70'], [5, 5]), route('r4', ['7:70'])],
    );
    expect(warpTrend(list, parts, NOW, TEYVAT)).toStrictEqual({ has: true, value: { people: 3, uses: [{ what: '10', share: 0.666667, people: 2 }, { what: '11', share: 0.333333, people: 1 }] } });
    expect(lines(warpTrend(list, parts, NOW, ENKA))).toStrictEqual(['70 1 3']);
    expect(lines(warpTrend(list, parts, NOW, '9' as MapId))).toBe('few');
  });

  it('敵群：近い点は、同じ場所。階か地図が違えば、別。1人が近くに2つ置いても、1回', () => {
    const { list, parts } = given(
      [using('r1', { who: 'x' }), using('r1', { who: 'x', days: 84 }), using('r2'), using('r3')],
      [route('r1', [], [100, 100], [104, 100], [900, 900]), route('r2', [], [110, 100], [100, 100, '372'], [100, 100, null, ENKA]), route('r3', [], [106, 100])],
    );
    const at = (x: number, y: number, floor: string | null = null) => ({ map: TEYVAT, floor, x, y });
    expect(placeTrend(list, parts, NOW, TEYVAT)).toStrictEqual({
      has: true,
      value: { people: 3, uses: [{ what: at(105, 100), share: 1, people: 3 }, { what: at(100, 100, '372'), share: 0.333333, people: 1 }, { what: at(900, 900), share: 0.333333, people: 1 }] },
    });
    expect(lines(placeTrend(list, parts, NOW, ENKA))).toBe('few');
  });

  it('敵群の近さ：25 までは同じ場所。26 は、別の場所', () => {
    const { list, parts } = given([using('r1'), using('r2'), using('r3')], [route('r1', [], [0, 0]), route('r2', [], [25, 0]), route('r3', [], [51, 0])]);
    expect(lines(placeTrend(list, parts, NOW, TEYVAT), ({ x }) => String(x))).toStrictEqual(['13 0.666667 2', '51 0.333333 1']);
  });

  it('同じ人が、ルートを直したあとは、前の版の場所が、だんだん減る', () => {
    const { list, parts } = given([using('old', { who: 'x', days: 84 }), using('new', { who: 'x' }), using('new'), using('new')], [route('old', ['2:1'], [0, 0]), route('new', ['2:2'], [500, 0])]);
    // x の中では、new が 1 ÷ 1.5、old が 0.5 ÷ 1.5。
    expect(lines(placeTrend(list, parts, NOW, TEYVAT), ({ x }) => String(x))).toStrictEqual(['500 0.888889 3', '0 0.111111 1']);
    expect(lines(warpTrend(list, parts, NOW, TEYVAT))).toStrictEqual(['2 0.888889 3', '1 0.111111 1']);
  });
});

describe('鶴観', () => {
  const layouts = (...all: readonly (string | null)[]) => given(all.map((layout) => [null, { use: { tsurumi: layout as TsurumiLayout | null } }]));
  const answered = ({ list, parts }: ReturnType<typeof given>) => {
    const trend = tsurumiTrend(list, parts, NOW);
    if (!trend.has) throw new Error(trend.why);
    return trend.value;
  };
  const spotsOf = ({ spots }: ReturnType<typeof answered>) => TSURUMI_SPOTS.map((spot) => spots[spot].most ?? '-').join('');

  it('配置の全部：いちばん使われているもの。地点ごとの種類を並べたものとは、違うことがある', () => {
    // 地点 A〜E は B の4人、F〜J は A の3人が、いちばん多い。地点ごとに並べた BBBBBAAAAA は、だれも使っていない。
    const camps = answered(layouts('AAAAAAAAAA', 'AAAAAAAAAA', 'AAAAAAAAAA', 'BBBBBCCCCC', 'BBBBBCCCCC', 'BBBBBBBBBB', 'BBBBBBBBBB'));
    expect(camps.layout).toStrictEqual({ most: 'AAAAAAAAAA', uses: [{ what: 'AAAAAAAAAA', share: 0.428571, people: 3 }, { what: 'BBBBBBBBBB', share: 0.285714, people: 2 }, { what: 'BBBBBCCCCC', share: 0.285714, people: 2 }] });
    expect(spotsOf(camps)).toBe('BBBBBAAAAA');
  });

  const used = (layout: string, like: Like = {}): Run => [null, { ...like, use: { tsurumi: layout as TsurumiLayout } }];
  it('使った人が1人だけのもの・並んでいるものは、いちばんとしない', () => {
    // どの配置も1人ずつ。いちばん新しい1人が、少しだけ重い。その1人が、前にも何度も使っていても、同じ。
    for (const before of [[], [30, 200, 400]]) {
      const alone = answered(given([...before.map((days) => used('AAAAAAAAAA', { days, who: 'p' })), used('AAAAAAAAAA', { who: 'p' }), used('BBBBBAAAAA', { days: 1 }), used('CCCCCAAAAA', { days: 2 })]));
      expect(alone.layout.uses.map(({ what, people }) => `${what} ${people}`)).toStrictEqual(['AAAAAAAAAA 1', 'BBBBBAAAAA 1', 'CCCCCAAAAA 1']);
      expect([alone.layout.most, spotsOf(alone)]).toStrictEqual([null, '-----AAAAA']);
    }
    // 2人の記録1件は、2人。
    const pair = answered(given([used('AAAAAAAAAA', { who: ['p', 'q'] }), used('BBBBBAAAAA', { days: 1 }), used('CCCCCAAAAA', { days: 2 })]));
    expect([pair.layout.most, spotsOf(pair)]).toStrictEqual(['AAAAAAAAAA', 'AAAAAAAAAA']);
    const even = answered(layouts('AAAAAAAAAA', 'AAAAAAAAAA', 'BBBBBBBBBB', 'BBBBBBBBBB'));
    expect([even.layout.most, spotsOf(even)]).toStrictEqual([null, '----------']);
  });

  it('いちばん使われているものは、割合で決める：前の記録で使った人の分も、軽くなったまま入る', () => {
    // 15 人が前に A、3 人が今日 B。168 日を過ぎた日にも、いちばんは替わらない（人の数だけが、このごろの人になる）。
    for (const [days, people] of [[168, 18], [169, 3]] as const) {
      const old = answered(given([...Array.from({ length: 15 }, () => used('AAAAAAAAAA', { days })), ...Array.from({ length: 3 }, () => used('BBBBBBBBBB'))]));
      expect(old.people).toBe(people);
      expect([old.layout.most, spotsOf(old)]).toStrictEqual(['AAAAAAAAAA', 'AAAAAAAAAA']);
      expect(old.layout.uses.map((use) => use.people)).toStrictEqual([people - 3, 3]);
    }
    // もっと前なら、今日の 3 人が、いちばん。
    const faded = answered(given([...Array.from({ length: 15 }, () => used('AAAAAAAAAA', { days: 252 })), ...Array.from({ length: 3 }, () => used('BBBBBBBBBB'))]));
    expect([faded.layout.most, spotsOf(faded)]).toStrictEqual(['BBBBBBBBBB', 'BBBBBBBBBB']);
  });

  it('地点ごとに、いちばん使われている種類。配置を出していない人は、数えない', () => {
    const { list, parts } = layouts('AAAAAAAAAA', 'ABAAAAAAAA', 'BBAAAAAAAC', 'CBAAAAAAAB', null);
    const value = answered({ list, parts });
    expect(value.people).toBe(4);
    expect(spotsOf(value)).toBe('ABAAAAAAAA');
    expect(value.spots.A.uses).toStrictEqual([{ what: 'A', share: 0.5, people: 2 }, { what: 'B', share: 0.25, people: 1 }, { what: 'C', share: 0.25, people: 1 }]);
    expect(tsurumiTrend(layouts('AAAAAAAAAA', 'AAAAAAAAAA').list, parts, NOW).has).toBe(false);
  });
});

describe('ページをそろえる', () => {
  const page = (id: string, after: string | null, next: string | null): PartsListPage => ({ records: [{ id, sets: null, tsurumi: null, route: null }], routes: [route('same', []), route(`of-${id}`, [])], after, next });
  it('はじめから最後まで、続きの順にそろったときだけ、1つになる。同じ版は、1つ', () => {
    const [a, b, c] = [page('a', null, 'x'), page('b', 'x', 'y'), page('c', 'y', null)] as const;
    const parts = partsListOf([a, b, c]);
    expect([[...(parts?.records.keys() ?? [])], [...(parts?.routes.keys() ?? [])]]).toStrictEqual([['a', 'b', 'c'], ['same', 'of-a', 'of-b', 'of-c']]);
    for (const pages of [[], [a], [b, c], [a, c], [a, b], [b, a, c], [a, b, c, c]]) expect(partsListOf(pages)).toBeNull();
  });
});

describe('AI に渡す分', () => {
  it('ほかの場所から読んだ記録（出どころのあるもの）を除く。編成やルートが、あとから足されていても', () => {
    const { list, parts } = given([['A'], ['A'], ['A'], ['B', { source: true, use: { route: 'r1' as RouteVersionId } }], ['B', { source: true }]], [route('r1', ['2:10'])]);
    const safe = recordListForAi(list);
    expect(characters(list)).toStrictEqual(['A 0.6 3', 'B 0.4 2']);
    expect(characters(safe)).toStrictEqual(['A 1 3']);
    expect(lines(warpTrend(safe, parts, NOW, TEYVAT))).toBe('few');
    expect(list.records).toHaveLength(5);
  });

  it('型：除いた一覧から計算した答えだけが、渡せる', () => {
    const { list, parts } = given([['A']]);
    const safe = recordListForAi(list);
    expectTypeOf(characterTrend(safe, NOW)).toExtend<TrendForAi<Uses<CharacterKey>>>();
    expectTypeOf(characterTrend(list, NOW)).not.toExtend<TrendForAi<Uses<CharacterKey>>>();
    expectTypeOf(placeTrend(safe, parts, NOW, TEYVAT)).toExtend<TrendForAi<unknown>>();
    expectTypeOf(placeTrend(list, parts, NOW, TEYVAT)).not.toExtend<TrendForAi<unknown>>();
    // 自分で組み立てた答えは、合わない。
    expectTypeOf({ has: true, value: 1 } as const).not.toExtend<TrendForAi<number>>();
  });
});

describe('でたらめな一覧', () => {
  function random(seed: number): () => number {
    let state = seed;
    return () => (state = (state * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648;
  }
  it('記録とルートを、どの順で渡しても、同じ答え。割合は、式をそのまま書いた計算と同じ', () => {
    let answered = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const next = random(seed);
      const pick = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)] as T;
      const routes = Array.from({ length: 6 }, (_, n) => route(`r${n}`, [`2:${Math.floor(next() * 4)}`], ...Array.from({ length: 5 }, () => [Math.floor(next() * 120), Math.floor(next() * 60), pick([null, null, '372'])] as const)));
      const runs = Array.from({ length: 5 + Math.floor(next() * 40) }, (): Run => {
        const team = ['A', 'B', 'C', 'D', 'E'].filter(() => next() < 0.5).slice(0, 4).map((key) => (next() < 0.8 ? `${key}/${pick(['v', 'w'])}` : key)).join(' ');
        const layout = Array.from({ length: 10 }, () => pick(['A', 'B', 'C'])).join('') as TsurumiLayout;
        return [team === '' ? null : team, { days: pick([null, 0, 3, 50, 84, 200, 400]), who: pick(['p', 'q', 'r', 's', 't', 'u']), use: { route: pick(routes).id, tsurumi: layout, sets: (team === '' ? null : team.split(' ').map(() => [{ set: pick(['s', 't']) as ArtifactSetKey, count: pick([1, 2, 4]) }])) } }];
      });
      const { list, parts } = given(runs, routes);
      const answers = (of: RecordList, parts: PartsList) => [characterTrend(of, NOW), teamTrend(of, NOW), pairTrend(of, NOW), weaponTrend(of, NOW, 'A' as CharacterKey), setTrend(of, parts, NOW, 'A' as CharacterKey), warpTrend(of, parts, NOW, TEYVAT), placeTrend(of, parts, NOW, TEYVAT), tsurumiTrend(of, parts, NOW)];
      const mixed = <T>(all: Iterable<T>): T[] => [...all].map((one) => [next(), one] as const).sort(([a], [b]) => a - b).map(([, one]) => one);
      const other = joined(mixed(list.records), mixed(parts.records.values()), mixed(parts.routes.values()));
      expect(answers(other.list, other.parts), String(seed)).toStrictEqual(answers(list, parts));

      const trend = characterTrend(list, NOW);
      if (!trend.has) continue;
      answered++;
      const weight = ({ summary }: ListedRecord) => 2 ** (-(Date.UTC(2026, 11, 26) - Date.parse(summary.date ?? '')) / 86_400_000 / 84);
      const counted = list.records.filter(({ summary }) => summary.date !== null && summary.team !== null);
      const people = [...new Set(counted.map(({ runners }) => runners[0]?.id))].map((one) => counted.filter(({ runners }) => runners[0]?.id === one));
      const sum = (values: readonly number[]) => values.reduce((all, value) => all + value, 0);
      const latest = (own: readonly ListedRecord[]) => Math.max(...own.map(weight));
      const lately = (record: ListedRecord) => weight(record) >= 0.25;
      expect(trend.value.people).toBe(people.filter((own) => own.some(lately)).length);
      for (const { what, share, people: users } of trend.value.uses) {
        const using = ({ summary }: ListedRecord) => summary.team?.some(({ character }) => character === what) === true;
        const used = (own: readonly ListedRecord[]) => sum(own.filter(using).map(weight)) / sum(own.map(weight));
        expect(share).toBeCloseTo(sum(people.map((own) => latest(own) * used(own))) / sum(people.map(latest)), 5);
        expect(users).toBe(people.filter((own) => own.some((record) => lately(record) && using(record))).length);
      }
    }
    expect(answered).toBeGreaterThan(20);
  });
});
