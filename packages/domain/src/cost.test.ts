import { describe, expect, it } from 'vitest';
import { teamSchema, type Team } from './build.ts';
import { categoryOf, type RecordCondition, type RecordMode } from './category.ts';
import { COOP_TEAM_SIZE, costDivisions, hasLowConstellationTag, lightestDivision, teamCost, teamFitsCategory, type CostCatalog, type CostClass } from './cost.ts';

// 名前の頭で、分けを決める表（L：限定の★5、S：恒常の★5、F：そのほか、X：表に無い）。
const classOf = (key: string): CostClass | null => (key.startsWith('L') ? 'limited5' : key.startsWith('S') ? 'standard5' : key.startsWith('F') ? 'other' : null);
const catalog: CostCatalog = { character: classOf, weapon: classOf };

/** `L2/L1`：限定の★5 の2凸が、限定の★5 の精錬1 を持つ。`?` は、分からない。武器の `-` は、武器を残していない。 */
function team(...marks: string[]): Team {
  return teamSchema.parse(
    marks.map((mark, index) => {
      const [character = '', weapon = ''] = mark.split('/');
      const value = (text: string) => (text.endsWith('?') ? null : Number(text.slice(1)));
      return {
        character: `${character[0]}-char-${index}`,
        level: null,
        constellation: value(character),
        talents: { normal: null, skill: null, burst: null },
        weapon: weapon === '-' ? null : { weapon: `${weapon[0]}-weapon-${index}`, level: null, refinement: value(weapon) },
        stats: null,
        artifacts: null,
      };
    }),
  );
}
const cost = (...marks: string[]) => teamCost(team(...marks), 'solo', catalog);
const coop = (...marks: string[]) => teamCost(team(...marks), 'coop', catalog);

describe('金数', () => {
  it('限定の★5 のキャラは凸＋1、恒常の★5 は1、そのほかは0。武器は、限定の★5 が精錬の数、恒常の★5 が1', () => {
    expect(cost('L0/L1', 'S6/S5', 'F6/F5')).toEqual({ character: 2, weapon: 2, exact: true, limitedC6: 0, lowConstellation: true });
    expect(cost('L6/L5', 'L2/L2')).toEqual({ character: 10, weapon: 7, exact: true, limitedC6: 1, lowConstellation: false });
  });

  it('分からない所は、0 と数えず、「少なくとも」にする', () => {
    expect(cost('L?/L1')).toEqual({ character: 1, weapon: 1, exact: false, limitedC6: 0, lowConstellation: null });
    expect(cost('L0/L?')).toMatchObject({ weapon: 1, exact: false });
    expect(cost('L0/-')).toMatchObject({ weapon: 0, exact: false });
    expect(cost('X0/F1')).toMatchObject({ character: 0, exact: false });
    expect(cost('F0/X1')).toMatchObject({ weapon: 0, exact: false });
    // 恒常の★5 と、そのほかは、凸・精錬が分からなくても、数えられる。
    expect(cost('S?/S?', 'F?/F?')).toEqual({ character: 1, weapon: 1, exact: true, limitedC6: 0, lowConstellation: true });
  });

  it('低凸：限定の★5 のキャラは、どれも2凸まで・合わせて4凸まで。限定の★5 の武器は、精錬2まで', () => {
    expect(cost('L2/L2', 'L2/L2').lowConstellation).toBe(true);
    expect(cost('L3/F1').lowConstellation).toBe(false);
    expect(cost('L2/F1', 'L2/F1', 'L1/F1').lowConstellation).toBe(false);
    expect(cost('L0/L3').lowConstellation).toBe(false);
    // 分かった分だけで外れていれば、分からない所があっても、偽。
    expect(cost('L3/F1', 'L?/F1').lowConstellation).toBe(false);
    expect(cost('L2/F1', 'L?/F1').lowConstellation).toBeNull();
  });
});

describe('編成が無い・Co-op で4人に足りない', () => {
  it('編成が無ければ、何も分からない編成として数える（0 と決めない）', () => {
    for (const mode of ['solo', 'coop'] as const) {
      const none = teamCost(null, mode, catalog);
      expect(none).toEqual({ character: 0, weapon: 0, exact: false, limitedC6: 0, lowConstellation: null });
      expect(costDivisions(none)).toEqual(['unlimited']);
    }
  });

  it('Co-op は、いつも4人。足りなければ、残りの人は、分からない', () => {
    expect(COOP_TEAM_SIZE).toBe(4);
    // ★4 の2人と、恒常の★5 の1人。Solo なら、全部分かっている。
    const three = ['F6/F5', 'F6/F5', 'S0/F1'];
    expect(cost(...three)).toEqual({ character: 1, weapon: 0, exact: true, limitedC6: 0, lowConstellation: true });
    expect(costDivisions(cost(...three))).toEqual(['low', 'middle', 'high', 'unlimited']);
    // Co-op では、4人めが分からない（限定の★5 の6凸かもしれない）。
    expect(coop(...three)).toEqual({ character: 1, weapon: 0, exact: false, limitedC6: 0, lowConstellation: null });
    expect(costDivisions(coop(...three))).toEqual(['unlimited']);
    for (const size of [1, 2, 3]) expect(coop(...three.slice(0, size)).exact, String(size)).toBe(false);
    // 4人そろっていれば、Solo と同じ数え方。
    const four = [...three, 'L2/L1'];
    expect(coop(...four)).toEqual(cost(...four));
    expect(coop(...four)).toEqual({ character: 4, weapon: 1, exact: true, limitedC6: 0, lowConstellation: true });
    // 足りなくても、分かった分だけで外れていれば、低凸は、偽。
    expect(coop('L3/F1').lowConstellation).toBe(false);
  });
});

describe('区分と、編成', () => {
  const category = (mode: RecordMode, ...names: RecordCondition[]) => {
    const conditions = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false, ...Object.fromEntries(names.map((name) => [name, true])) };
    const made = categoryOf(mode, 'npui', conditions);
    if (!made.has) throw new Error(made.why);
    return made.value;
  };
  const low = cost('L2/L2', 'F6/F5');
  const high = cost('L3/F1');
  const unknown = cost('L?/F1');

  it('「飯あり」の区分に入れるのは、低凸の、凸と精錬の条件を満たす編成だけ。ほかの区分は、編成を問わない', () => {
    expect([low, high, unknown].map((team) => teamFitsCategory(category('solo', 'food'), team))).toEqual([true, false, null]);
    expect([low, high, unknown].map((team) => teamFitsCategory(category('solo', 'food', 'wl8', 'leyline'), team))).toEqual([true, false, null]);
    for (const other of [category('solo'), category('solo', 'leyline'), category('solo', 'anything'), category('coop'), category('solo', 'enkanomiya')]) {
      expect([low, high, unknown].map((team) => teamFitsCategory(other, team))).toEqual([true, true, true]);
    }
  });

  it('「低凸」の札は、「なんでもあり」でない区分で、条件を満たす編成に付く', () => {
    for (const plain of [category('solo'), category('solo', 'food'), category('solo', 'wl8', 'leyline'), category('solo', 'enkanomiya')]) {
      expect([low, high, unknown].map((team) => hasLowConstellationTag(plain, team))).toEqual([true, false, null]);
    }
    // 「なんでもあり」（Co-op を含む）には、条件を満たしていても、分からなくても、付けない。
    for (const anything of [category('solo', 'anything'), category('coop'), category('coop', 'wl8')]) {
      expect([low, high, unknown].map((team) => hasLowConstellationTag(anything, team))).toEqual([false, false, false]);
    }
  });
});

describe('コストの部門', () => {
  it('軽い編成は、上の部門にも並ぶ。上限ちょうどは、入る', () => {
    expect(costDivisions(cost('L3/S1'))).toEqual(['low', 'middle', 'high', 'unlimited']);
    expect(costDivisions(cost('L4/S1'))).toEqual(['middle', 'high', 'unlimited']);
    expect(costDivisions(cost('L3/L2'))).toEqual(['middle', 'high', 'unlimited']);
    expect(costDivisions(cost('L5/L4', 'S0/F1', 'S0/F1'))).toEqual(['middle', 'high', 'unlimited']);
    // キャラだけが、Middle の上限を1つ越える（武器は、上限の中）。
    expect(cost('L5/L4', 'L2/F1')).toMatchObject({ character: 9, weapon: 4 });
    expect(costDivisions(cost('L5/L4', 'L2/F1'))).toEqual(['high', 'unlimited']);
    expect(costDivisions(cost('L5/L5', 'S0/F1', 'S0/F1'))).toEqual(['high', 'unlimited']);
    expect(lightestDivision(cost('L5/L5'))).toBe('high');
  });

  it('限定の★5 の6凸は、Low と Middle に入らない。High は、キャラの上限で、2人は入らない', () => {
    expect(costDivisions(cost('L6/F1'))).toEqual(['high', 'unlimited']);
    expect(costDivisions(cost('L6/F1', 'L5/F1'))).toEqual(['high', 'unlimited']);
    expect(costDivisions(cost('L6/F1', 'L6/F1'))).toEqual(['unlimited']);
    expect(costDivisions(cost('L5/L4', 'L3/L4'))).toEqual(['high', 'unlimited']);
    expect(costDivisions(cost('L5/L5', 'L3/L4'))).toEqual(['unlimited']);
  });

  it('全部は分かっていない編成は、上限なしにだけ並ぶ', () => {
    expect(costDivisions(cost('L?/F1'))).toEqual(['unlimited']);
    expect(lightestDivision(cost('F0/-'))).toBe('unlimited');
  });
});

describe('金数と部門の、いつも成り立つこと', () => {
  // 決まった種から作る乱数（何度走らせても、同じ並び）。
  function seeded(seed: number) {
    let state = seed >>> 0;
    return (bound: number) => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return Math.floor((state / 0x1_0000_0000) * bound);
    };
  }
  const ORDER = ['low', 'middle', 'high', 'unlimited'] as const;
  const kinds = ['L', 'S', 'F'] as const;
  function randomMarks(next: (bound: number) => number, unknowns: boolean) {
    const size = 1 + next(4);
    return Array.from({ length: size }, () => {
      const character = `${kinds[next(3)] ?? 'F'}${unknowns && next(8) === 0 ? '?' : next(7)}`;
      const weapon = unknowns && next(10) === 0 ? '-' : `${kinds[next(3)] ?? 'F'}${unknowns && next(8) === 0 ? '?' : 1 + next(5)}`;
      return `${character}/${weapon}`;
    });
  }

  it('並ぶ部門は、いつも、ある部門から上の全部（軽い部門に並べば、上の部門にも並ぶ）', () => {
    const next = seeded(20261215);
    for (let round = 0; round < 3000; round += 1) {
      const marks = randomMarks(next, true);
      const divisions = costDivisions(cost(...marks));
      expect(divisions, marks.join(' ')).toEqual(ORDER.slice(ORDER.length - divisions.length));
      expect(divisions.at(-1)).toBe('unlimited');
      expect(lightestDivision(cost(...marks))).toBe(divisions[0]);
    }
  });

  it('凸や精錬を1つ上げても、軽い部門が増えることは無い。金数は、減らない', () => {
    const next = seeded(7);
    for (let round = 0; round < 3000; round += 1) {
      const marks = randomMarks(next, false);
      const index = next(marks.length);
      const [character = '', weapon = ''] = (marks[index] ?? '').split('/');
      const raised = [...marks];
      if (next(2) === 0) {
        if (Number(character.slice(1)) >= 6) continue;
        raised[index] = `${character[0]}${Number(character.slice(1)) + 1}/${weapon}`;
      } else {
        if (Number(weapon.slice(1)) >= 5) continue;
        raised[index] = `${character}/${weapon[0]}${Number(weapon.slice(1)) + 1}`;
      }
      const before = cost(...marks);
      const after = cost(...raised);
      expect(after.character).toBeGreaterThanOrEqual(before.character);
      expect(after.weapon).toBeGreaterThanOrEqual(before.weapon);
      expect(costDivisions(after).length, `${marks.join(' ')} → ${raised.join(' ')}`).toBeLessThanOrEqual(costDivisions(before).length);
      if (before.lowConstellation === false) expect(after.lowConstellation).toBe(false);
    }
  });

  it('分からない所を、どの値で埋めても、金数は「少なくとも」の数を下回らず、低凸の答えは食い違わない', () => {
    const next = seeded(99);
    for (let round = 0; round < 3000; round += 1) {
      const marks = randomMarks(next, true).map((mark) => mark.replace('/-', '/F?'));
      const partial = cost(...marks);
      // 分からない所（?）を、ありうる値で埋める。
      const filled = cost(...marks.map((mark) => mark.replace(/^(.)\?/, (_, kind: string) => `${kind}${next(7)}`).replace(/\/(.)\?/, (_, kind: string) => `/${kind}${1 + next(5)}`)));
      expect(filled.exact).toBe(true);
      expect(filled.character).toBeGreaterThanOrEqual(partial.character);
      expect(filled.weapon).toBeGreaterThanOrEqual(partial.weapon);
      expect(filled.limitedC6).toBeGreaterThanOrEqual(partial.limitedC6);
      if (partial.lowConstellation !== null) expect(filled.lowConstellation, marks.join(' ')).toBe(partial.lowConstellation);
      if (partial.exact) expect(filled).toEqual(partial);
      // 全部は分かっていない編成が並ぶ部門は、埋めたあとに並ぶ部門を、越えない。
      expect(costDivisions(filled).length).toBeGreaterThanOrEqual(costDivisions(partial).length);
    }
  });
});
