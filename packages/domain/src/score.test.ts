// 聖遺物のスコアの計算（DK-0042）。
import { describe, expect, it } from 'vitest';
import { artifactLoadoutSchema, artifactPieceSchema, type ArtifactPiece } from './build.ts';
import { ARTIFACT_SLOTS, MAIN_STATS, type ArtifactSlot } from './game.ts';
import { SCORE_BASES, SCORE_GRADES, SCORE_THRESHOLDS, artifactScore10, loadoutScore, scoreBasisOf, scoreGrade } from './score.ts';

type Sub = readonly [stat: string, value10: number];

/** 部位・メインの効果・サブの効果から、聖遺物を作る。 */
function piece(slot: ArtifactSlot, main: string, ...subs: Sub[]): ArtifactPiece {
  return artifactPieceSchema.parse({
    set: 'set-a',
    slot,
    rarity: 5,
    level: 20,
    main: { stat: main, value10: 466 },
    subs: subs.map(([stat, value10]) => ({ stat, value10 })),
  });
}

// 会心率 10.0・会心ダメージ 20.0・攻撃力% 5.0・元素熟知 80。
const sample = piece('flower', 'hp', ['critRate', 100], ['critDamage', 200], ['atkPercent', 50], ['elementalMastery', 800]);

describe('聖遺物1つのスコア', () => {
  it('会心率×2 ＋ 会心ダメージ ＋ 選んだ効果', () => {
    expect(artifactScore10(sample, 'atkPercent')).toBe(450);
    expect(artifactScore10(sample, 'elementalMastery')).toBe(600);
    expect(artifactScore10(sample, null)).toBe(400);
    // 持っていない効果を選んだら、会心だけ。
    expect(artifactScore10(sample, 'hpPercent')).toBe(400);
    expect(artifactScore10(sample, 'defPercent')).toBe(400);
    expect(artifactScore10(sample, 'energyRecharge')).toBe(400);
  });

  it('選んだ効果は、そのまま足す。元素熟知だけ、0.25 倍', () => {
    for (const basis of SCORE_BASES) {
      const only = piece('flower', 'hp', [basis, 400]);
      expect(artifactScore10(only, basis), basis).toBe(basis === 'elementalMastery' ? 100 : 400);
      expect(artifactScore10(only, null), basis).toBe(0);
    }
  });

  it('メインの効果は、数えない', () => {
    expect(artifactScore10(piece('circlet', 'critRate', ['critDamage', 200]), null)).toBe(200);
    expect(artifactScore10(piece('sands', 'atkPercent'), 'atkPercent')).toBe(0);
  });

  it('0.1 の位より下は、四捨五入する（半端は、上へ）', () => {
    // 元素熟知 19・21・23 の 0.25 倍は、4.75・5.25・5.75。
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 190]), 'elementalMastery')).toBe(48);
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 210]), 'elementalMastery')).toBe(53);
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 230]), 'elementalMastery')).toBe(58);
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 160]), 'elementalMastery')).toBe(40);
    // 半端より下は、下へ。上は、上へ（18.7・18.9・19.1・19.3 の 0.25 倍は、4.675・4.725・4.775・4.825）。
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 187]), 'elementalMastery')).toBe(47);
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 189]), 'elementalMastery')).toBe(47);
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 191]), 'elementalMastery')).toBe(48);
    expect(artifactScore10(piece('flower', 'hp', ['elementalMastery', 193]), 'elementalMastery')).toBe(48);
    // 会心は、端数が出ない。
    expect(artifactScore10(piece('flower', 'hp', ['critRate', 39], ['critDamage', 78]), null)).toBe(156);
  });
});

describe('選んだ効果', () => {
  it('時計のメインの効果で決まる。時計が無いか、当てはまらなければ、会心だけ', () => {
    for (const main of MAIN_STATS.sands) {
      const basis = scoreBasisOf([piece('flower', 'hp'), piece('sands', main)]);
      expect(basis, main).toBe(main);
    }
    expect(scoreBasisOf([piece('flower', 'hp'), piece('goblet', 'atkPercent'), piece('circlet', 'hpPercent')])).toBeNull();
    expect(scoreBasisOf([])).toBeNull();
    expect([...SCORE_BASES].sort()).toEqual([...MAIN_STATS.sands].sort());
  });
});

describe('評価', () => {
  it('区切りの値（値そのもの）', () => {
    expect(SCORE_THRESHOLDS).toEqual({
      flower: { SS: 500, S: 450, A: 400 },
      plume: { SS: 500, S: 450, A: 400 },
      sands: { SS: 450, S: 400, A: 350 },
      goblet: { SS: 450, S: 400, A: 370 },
      circlet: { SS: 400, S: 350, A: 300 },
      total: { SS: 2200, S: 2000, A: 1800 },
    });
    expect(SCORE_GRADES).toEqual(['SS', 'S', 'A', 'B']);
  });

  it('区切りちょうどで、その評価。1つ下は、下の評価', () => {
    for (const of of [...ARTIFACT_SLOTS, 'total'] as const) {
      const { SS, S, A } = SCORE_THRESHOLDS[of];
      expect(scoreGrade(of, SS), of).toBe('SS');
      expect(scoreGrade(of, SS + 1000), of).toBe('SS');
      expect(scoreGrade(of, SS - 1), of).toBe('S');
      expect(scoreGrade(of, S), of).toBe('S');
      expect(scoreGrade(of, S - 1), of).toBe('A');
      expect(scoreGrade(of, A), of).toBe('A');
      expect(scoreGrade(of, A - 1), of).toBe('B');
      expect(scoreGrade(of, 0), of).toBe('B');
    }
  });
});

describe('着けている聖遺物のスコア', () => {
  const crit = (slot: ArtifactSlot, main: string, rate: number, damage: number, attack: number) =>
    piece(slot, main, ...([['critRate', rate], ['critDamage', damage], ['atkPercent', attack]] as Sub[]).filter(([, value10]) => value10 > 0));
  const five = [
    crit('flower', 'hp', 105, 210, 99), // 21.0 + 21.0 + 9.9 = 51.9
    crit('plume', 'atk', 70, 280, 47), // 14.0 + 28.0 + 4.7 = 46.7
    crit('sands', 'atkPercent', 101, 202, 0), // 20.2 + 20.2 = 40.4
    crit('goblet', 'pyroDamage', 66, 140, 99), // 13.2 + 14.0 + 9.9 = 37.1
    crit('circlet', 'critRate', 0, 280, 58), // 28.0 + 5.8 = 33.8
  ];

  it('1つずつのスコアと評価、合計と評価', () => {
    const score = loadoutScore(artifactLoadoutSchema.parse({ kind: 'pieces', pieces: five }));
    expect(score).toEqual({
      has: true,
      value: {
        basis: 'atkPercent',
        pieces: [
          { slot: 'flower', score10: 519, grade: 'SS' },
          { slot: 'plume', score10: 467, grade: 'S' },
          { slot: 'sands', score10: 404, grade: 'S' },
          { slot: 'goblet', score10: 371, grade: 'A' },
          { slot: 'circlet', score10: 338, grade: 'A' },
        ],
        total10: 2099,
        grade: 'S',
      },
    });
  });

  it('時計が変わると、選んだ効果が変わる', () => {
    const withMastery = five.map((entry) => (entry.slot === 'sands' ? piece('sands', 'elementalMastery', ['critRate', 101], ['critDamage', 202]) : entry));
    const score = loadoutScore({ kind: 'pieces', pieces: withMastery });
    expect(score.has && score.value.basis).toBe('elementalMastery');
    // 攻撃力% を数えなくなるので、その分（9.9 + 4.7 + 9.9 + 5.8）だけ下がる。
    expect(score.has && score.value.total10).toBe(2099 - 99 - 47 - 99 - 58);
  });

  it('5つそろっていなくても、着けている分で出す。時計が無ければ、会心だけ', () => {
    const score = loadoutScore({ kind: 'pieces', pieces: [five[0] as ArtifactPiece, five[4] as ArtifactPiece] });
    expect(score).toEqual({
      has: true,
      value: {
        basis: null,
        pieces: [
          { slot: 'flower', score10: 420, grade: 'A' },
          { slot: 'circlet', score10: 280, grade: 'B' },
        ],
        total10: 700,
        grade: 'B',
      },
    });
  });

  it('1つずつ分かっていないとき・何も着けていないときは、出さない', () => {
    expect(loadoutScore(null)).toEqual({ has: false, why: 'not-itemized' });
    expect(loadoutScore(artifactLoadoutSchema.parse({ kind: 'sets', sets: [{ set: 'set-a', count: 4 }] }))).toEqual({
      has: false,
      why: 'not-itemized',
    });
    expect(loadoutScore({ kind: 'pieces', pieces: [] })).toEqual({ has: false, why: 'nothing-equipped' });
  });
});
