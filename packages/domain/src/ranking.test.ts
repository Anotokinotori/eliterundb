import { describe, expect, it } from 'vitest';
import { catalogOf, type CatalogEntry } from './catalog.ts';
import { categoryOf, type PickupRule, type RecordCategory, type RecordConditions, type RecordMode } from './category.ts';
import { COST_DIVISIONS, type CostCatalog, type CostDivision } from './cost.ts';
import type { CharacterKey, WeaponKey } from './game.ts';
import { type CostTable, costsOf, costTableOf, entrantsOf, type ListedRecord, numbered, onePerRunner, rankingOf, type RecordList, type RecordListPage, recordListOf, type SoloCategory, topOf } from './ranking.ts';
import type { RecordCoreMember } from './recordParts.ts';

// 公開の記録の、順位の計算（DK-0145）。

const COSTS: CostTable = { characters: { limited5: ['L'], standard5: ['S'], other: ['O'] }, weapons: { limited5: ['l'], standard5: ['s'], other: ['o'] } };
const OFF: RecordConditions = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
function category(mode: RecordMode = 'solo', pickup: PickupRule = 'npui', conditions: Partial<RecordConditions> = {}): RecordCategory {
  const made = categoryOf(mode, pickup, { ...OFF, ...conditions });
  if (!made.has) throw new Error(made.why);
  return made.value;
}
const FRONT = category() as SoloCategory;
const member = (character: string, constellation: number | null = 0, weapon: string | null = 'o', refinement: number | null = 1) =>
  ({ character, constellation, weapon: weapon === null ? null : { weapon, refinement } }) as unknown as RecordCoreMember;
/** 部門ごとの、いちばん軽い部門がそこになる編成。 */
const TEAMS: Readonly<Record<CostDivision, readonly RecordCoreMember[]>> = {
  low: [member('S')],
  middle: [member('L', 5)],
  high: [member('L', 6)],
  unlimited: [member('L', 6), member('L', 6)],
};

type Like = { readonly ms?: number; readonly date?: string | null; readonly at?: number; readonly who?: readonly string[]; readonly team?: readonly RecordCoreMember[] | null; readonly category?: RecordCategory | null; readonly low?: boolean };
/** 一覧の1件。`category` が null なら、古い決まり。`low` を渡すと、ほかの場所から読んだ記録（渡した値は、そこで低凸の区分か）。 */
const record = (id: string, { ms = 600_000, date = '2026-12-01', at = 1, who = ['r1'], team = TEAMS.low, category: of = FRONT, low }: Like = {}): ListedRecord => ({
  id,
  runners: who.map((one) => ({ id: one, name: { ja: one, romaji: one } })),
  publishedAt: at,
  loadExcludedMs: null,
  source: low === undefined ? null : { site: 'src', id: 'abcd1234', low, mavuika: false },
  summary: {
    rules: of === null ? { kind: 'legacy', label: '古い決まり' } : { kind: 'current', category: of, tools: null, blessing: null },
    gameVersion: null,
    date: date as ListedRecord['summary']['date'],
    totalMs: ms as ListedRecord['summary']['totalMs'],
    video: { kind: 'link' },
    team,
    shows: { splits: false, route: false, tsurumi: false, artifacts: false, loadExcluded: false, description: false },
  },
});
/** 書き換えると投げる、一覧。 */
function listOf(...records: readonly ListedRecord[]): RecordList {
  const list = recordListOf([{ records, costs: COSTS, after: null, next: null }]);
  if (list === null) throw new Error('no list');
  return frozen(list);
}
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) for (const one of Object.values(Object.freeze(value))) frozen(one);
  return value;
}
const places = (list: RecordList, division: CostDivision = 'unlimited', of: RecordCategory = FRONT) => rankingOf(list, of, division).map((one) => `${one.rank} ${one.record.id}`);

describe('金数の表', () => {
  const entry = (kind: 'character' | 'weapon', key: string, cost: string) => ({ kind, key, cost, rarity: 5 }) as unknown as CatalogEntry;
  const catalog = catalogOf([entry('character', '1', 'limited5'), entry('character', '2', 'standard5'), entry('character', '3', 'other'), entry('weapon', '1', 'standard5'), { kind: 'artifactSet', key: '1' } as unknown as CatalogEntry], [entry('character', '2', 'limited5')]);

  it('送れる形にして、JSON を通しても、どの名前でも、同じ分けが引ける。無い名前は null', () => {
    const table = costTableOf(catalog);
    expect(table).toStrictEqual({ characters: { limited5: ['1', '2'], standard5: [], other: ['3'] }, weapons: { limited5: [], standard5: ['1'], other: [] } });
    const back: CostCatalog = costsOf(JSON.parse(JSON.stringify(table)) as CostTable);
    for (const key of ['1', '2', '3', '4', 'constructor', '__proto__']) {
      expect(back.character(key as CharacterKey), key).toBe(catalog.costs.character(key as CharacterKey));
      expect(back.weapon(key as WeaponKey), key).toBe(catalog.costs.weapon(key as WeaponKey));
    }
  });
});

describe('ページをそろえる', () => {
  const page = (id: string, after: string | null, next: string | null, costs: CostTable | null = after === null ? COSTS : null): RecordListPage => ({ records: [record(id)], costs, after, next });
  const [a, b, c, d] = [page('a', null, 'x'), page('b', 'x', 'y'), page('c', 'y', 'z'), page('d', 'z', null)] as const;

  it('はじめから最後まで、続きの順にそろったときだけ、1つの一覧になる', () => {
    expect(recordListOf([a, b, c, d])?.records.map((one) => one.id)).toStrictEqual(['a', 'b', 'c', 'd']);
    expect(recordListOf([{ records: [], costs: COSTS, after: null, next: null }])?.records).toStrictEqual([]);
    const whole = page('w', null, null);
    const broken: Record<string, readonly RecordListPage[]> = {
      無い: [],
      まだ続きがある: [a, b, c],
      はじめが無い: [b, c, d],
      途中が抜けている: [a, c, d],
      '1つ前が抜けている': [a, b, d],
      重なっている: [a, b, b, c, d],
      はじめが2つある: [a, a, b, c, d],
      入れ替わっている: [a, c, b, d],
      ほかの一覧の続き: [a, page('b', 'x2', 'y'), c, d],
      終わったあとに続きがある: [whole, page('b', 'x', null)],
      終わったあとに頭がある: [whole, whole],
      はじめでない頭: [page('a', 'w', 'x', COSTS), b, c, d],
      金数の表が無い: [page('a', null, 'x', null), b, c, d],
    };
    for (const [name, pages] of Object.entries(broken)) expect(recordListOf(pages), name).toBeNull();
  });
});

describe('順位', () => {
  it('同じタイムは、同じ順位（1・2・2・4）。並べる順は、タイム → 走った日（無いものは後ろ） → 掲載した時刻 → 番号', () => {
    const list = listOf(
      record('slow', { ms: 700_000 }),
      record('undated', { ms: 650_000, date: null, at: 0 }),
      record('z', { ms: 650_000, date: '2026-12-02', at: 3 }),
      record('b', { ms: 650_000, date: '2026-12-02', at: 4 }),
      record('a', { ms: 650_000, date: '2026-12-02', at: 4 }),
      record('early', { ms: 650_000, date: '2026-11-30', at: 9 }),
      record('fast', { ms: 599_999 }),
    );
    expect(places(list)).toStrictEqual(['1 fast', '2 early', '2 z', '2 a', '2 b', '2 undated', '7 slow']);
    expect(places(listOf(record('a', { ms: 1 }), record('b', { ms: 2 }), record('c', { ms: 2 }), record('d', { ms: 3 })))).toStrictEqual(['1 a', '2 b', '2 c', '4 d']);
    expect(places(listOf())).toStrictEqual([]);
  });

  it('軽い編成は、上の部門にも並ぶ。順位は、部門ごとに付く', () => {
    const list = listOf(...COST_DIVISIONS.map((division, n) => record(division, { ms: 1_000 - n, team: TEAMS[division] })));
    expect(COST_DIVISIONS.map((division) => places(list, division))).toStrictEqual([['1 low'], ['1 middle', '2 low'], ['1 high', '2 middle', '3 low'], ['1 unlimited', '2 high', '3 middle', '4 low']]);
  });

  it('金数の全部は分からない記録は、上限なしにだけ並ぶ（編成が無い・表に無いキャラ・凸や精錬や武器が分からない）', () => {
    const unknown = { 編成が無い: null, 表に無いキャラ: [member('?')], 表に無い武器: [member('O', 0, '?')], 凸: [member('L', null)], 精錬: [member('O', 0, 'l', null)], 武器: [member('O', 0, null)] };
    for (const [name, team] of Object.entries(unknown)) expect(COST_DIVISIONS.filter((division) => places(listOf(record('a', { team })), division).length > 0), name).toStrictEqual(['unlimited']);
  });

  it('編成の無い記録も、もとの場所で低凸の区分に入っていれば、High と上限なしに並ぶ。TOP では、High', () => {
    const list = listOf(record('low', { team: null, low: true }), record('other', { team: null, low: false }));
    expect(COST_DIVISIONS.map((division) => places(list, division))).toStrictEqual([[], [], ['1 low'], ['1 low', '1 other']]);
    expect(entrantsOf(list, FRONT, 'high').map(({ cost }) => cost.lowConstellationTag)).toStrictEqual([true]);
    expect(topOf(list, FRONT)).toMatchObject({ low: null, middle: null, high: { record: { id: 'low' } }, unlimited: { record: { id: 'other' } } });
  });

  it('区分が、ちょうど同じ記録だけ。古い決まりの記録は、どこにも並ばない', () => {
    const all = [category(), category('solo', 'pua'), category('solo', 'npui', { leyline: true }), category('solo', 'npui', { leyline: true, wl8: true }), category('solo', 'npui', { anything: true }), category('coop')];
    const list = listOf(record('old', { ms: 1, category: null }), ...all.map((of, n) => record(String(n), { category: of })));
    for (const [n, of] of all.entries()) expect(places(list, 'unlimited', of)).toStrictEqual([`1 ${n}`]);
    expect(places(list, 'unlimited', category('solo', 'pui'))).toStrictEqual([]);
  });

  it('Co-op で、4人に足りない編成は、上限なしにだけ', () => {
    const of = category('coop');
    const list = listOf(record('one', { category: of }), record('four', { category: of, team: [0, 1, 2, 3].map(() => member('S')) }));
    expect([places(list, 'low', of), places(list, 'unlimited', of)]).toStrictEqual([['1 four'], ['1 four', '1 one']]);
  });

  it('同じ人の記録も、全部に付く。1人（Co-op は、1組）に1つだけにするのは、数字を付ける前の、別の計算', () => {
    const list = listOf(record('a1', { ms: 1 }), record('a2', { ms: 2 }), record('b1', { ms: 3, who: ['r2'] }), record('ab', { ms: 4, who: ['r1', 'r2'] }), record('ba', { ms: 5, who: ['r2', 'r1'] }), record('b2', { ms: 6, who: ['r2'] }));
    expect(places(list)).toStrictEqual(['1 a1', '2 a2', '3 b1', '4 ab', '5 ba', '6 b2']);
    expect(numbered(onePerRunner(entrantsOf(list, FRONT, 'unlimited'))).map((one) => `${one.rank} ${one.record.id}`)).toStrictEqual(['1 a1', '2 b1', '3 ab']);
  });
});

describe('TOP', () => {
  const ids = (list: RecordList, of: SoloCategory = FRONT) => Object.fromEntries(Object.entries(topOf(list, of)).map(([division, one]) => [division, one?.record.id ?? null]));

  it('記録は、いちばん軽い部門に、1度だけ。無い部門は null。部門の一覧の1位とは、違うことがある', () => {
    const list = listOf(record('light', { ms: 1 }), record('light2', { ms: 2 }), record('heavy', { ms: 3, team: TEAMS.high }));
    expect(ids(list)).toStrictEqual({ low: 'light', middle: null, high: 'heavy', unlimited: null });
    expect(places(list, 'high')[0]).toBe('1 light');
  });

  it('同じタイムなら、並べる順の先頭。金数の全部は分からない記録は、上限なし', () => {
    const list = listOf(record('b', { at: 2 }), record('a', { at: 1 }), record('?', { team: null }));
    expect(ids(list)).toStrictEqual({ low: 'a', middle: null, high: null, unlimited: '?' });
  });

  it('選んだ区分の記録だけ', () => {
    const other = category('solo', 'pua') as SoloCategory;
    const list = listOf(record('a', { ms: 1, category: other }), record('b'), record('old', { ms: 0, category: null }));
    expect([ids(list), ids(list, other), ids(listOf())].map((top) => top['low'])).toStrictEqual(['b', 'a', null]);
  });
});

describe('でたらめな一覧（種を固定）', () => {
  function seeded(seed: number) {
    let state = seed;
    return (below: number) => {
      state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((state / 4_294_967_296) * below);
    };
  }
  it('順位は、自分より速い記録の数 + 1。受け取った並びの順によらない。TOP は、上の部門に出ない', () => {
    for (let seed = 1; seed <= 60; seed++) {
      const roll = seeded(seed);
      const teams = [...Object.values(TEAMS), null];
      const records = Array.from({ length: 30 }, (_, n) =>
        record(`r${n}`, { ms: 600_000 + roll(8), date: roll(4) === 0 ? null : `2026-12-0${1 + roll(3)}`, at: roll(5), who: [`p${roll(6)}`], team: teams[roll(teams.length)] ?? null, category: roll(5) === 0 ? null : category('solo', roll(2) === 0 ? 'npui' : 'pua') }),
      );
      const list = listOf(...records);
      const shuffled = listOf(...records.map((one) => [roll(1_000), one] as const).sort(([a], [b]) => a - b).map(([, one]) => one));
      for (const division of COST_DIVISIONS) {
        const ranked = rankingOf(list, FRONT, division);
        for (const { rank, record: one } of ranked) expect(rank).toBe(ranked.filter((other) => other.record.summary.totalMs < one.summary.totalMs).length + 1);
        expect(places(shuffled, division)).toStrictEqual(places(list, division));
      }
      const tops = Object.entries(topOf(list, FRONT));
      for (const [division, top] of tops) {
        const lightest = rankingOf(list, FRONT, division as CostDivision).filter(({ cost }) => cost.divisions[0] === division);
        expect(top?.record).toBe(lightest[0]?.record);
      }
      const shown = tops.flatMap(([, top]) => (top === null ? [] : [top.record.id]));
      expect(new Set(shown).size).toBe(shown.length);
    }
  });
});
