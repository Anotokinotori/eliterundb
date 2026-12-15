// 聖遺物のスコア（DK-0042）。
//
// - 数えるのは、サブの効果だけ：会心率×2 ＋ 会心ダメージ ＋ 選んだ効果。メインの効果は、数えない。
// - 選んだ効果は、時計のメインの効果で決まる。時計が無いか、当てはまらなければ、会心だけ。
// - 値は、10倍の整数で持つ（45.0 は 450）。0.1 の位より下は、四捨五入する。
import { hasNot, has, type Computed } from './basis.ts';
import type { ArtifactLoadout, ArtifactPiece } from './build.ts';
import type { ArtifactSlot, StatKey } from './game.ts';

/** スコアに足す、選んだ効果。 */
export const SCORE_BASES = ['atkPercent', 'hpPercent', 'defPercent', 'energyRecharge', 'elementalMastery'] as const;
export type ScoreBasis = (typeof SCORE_BASES)[number];

/** 評価。上から順。 */
export const SCORE_GRADES = ['SS', 'S', 'A', 'B'] as const;
export type ScoreGrade = (typeof SCORE_GRADES)[number];

/** 評価の区切り（スコアの10倍）。その値以上で、その評価。どれにも届かなければ B。 */
export const SCORE_THRESHOLDS: Readonly<Record<ArtifactSlot | 'total', Readonly<Record<'SS' | 'S' | 'A', number>>>> = {
  flower: { SS: 500, S: 450, A: 400 },
  plume: { SS: 500, S: 450, A: 400 },
  sands: { SS: 450, S: 400, A: 350 },
  goblet: { SS: 450, S: 400, A: 370 },
  circlet: { SS: 400, S: 350, A: 300 },
  total: { SS: 2200, S: 2000, A: 1800 },
};

/** 時計のメインの効果から、選んだ効果を決める。時計が無いか、当てはまらなければ null（会心だけ）。 */
export function scoreBasisOf(pieces: readonly ArtifactPiece[]): ScoreBasis | null {
  const sands = pieces.find((piece) => piece.slot === 'sands');
  if (sands === undefined) return null;
  return SCORE_BASES.find((basis) => basis === sands.main.stat) ?? null;
}

/** 聖遺物1つのスコア（10倍の整数）。 */
export function artifactScore10(piece: ArtifactPiece, basis: ScoreBasis | null): number {
  const sub = (stat: StatKey) => piece.subs.find((entry) => entry.stat === stat)?.value10 ?? 0;
  // 元素熟知は 0.25 倍なので、4倍した数で足してから、4で割る（半端は、切り上げる側へ丸める）。
  const chosen = basis === null ? 0 : basis === 'elementalMastery' ? sub(basis) : sub(basis) * 4;
  const quarters = (sub('critRate') * 2 + sub('critDamage')) * 4 + chosen;
  return Math.floor((quarters + 2) / 4);
}

/** スコアの評価。`of` は、部位か、5つの合計（`total`）。 */
export function scoreGrade(of: ArtifactSlot | 'total', score10: number): ScoreGrade {
  const thresholds = SCORE_THRESHOLDS[of];
  if (score10 >= thresholds.SS) return 'SS';
  if (score10 >= thresholds.S) return 'S';
  if (score10 >= thresholds.A) return 'A';
  return 'B';
}

/** 着けている聖遺物のスコア。 */
export interface LoadoutScore {
  /** 選んだ効果。null は、会心だけ。 */
  readonly basis: ScoreBasis | null;
  /** 着けている聖遺物ごとの、スコアと評価（渡した並びの順）。 */
  readonly pieces: readonly { readonly slot: ArtifactSlot; readonly score10: number; readonly grade: ScoreGrade }[];
  /** 合計（1つずつのスコアを足したもの）と、その評価。 */
  readonly total10: number;
  readonly grade: ScoreGrade;
}

/**
 * 着けている聖遺物のスコアと評価。
 * - 1つずつ分かっていないとき（分からない・セットごとの数だけ）は、出さない（`not-itemized`）。
 * - 何も着けていないときは、出さない（`nothing-equipped`）。
 * - 5つそろっていなくても、着けている分で出す。
 */
export function loadoutScore(loadout: ArtifactLoadout | null): Computed<LoadoutScore, 'not-itemized' | 'nothing-equipped'> {
  if (loadout === null || loadout.kind !== 'pieces') return hasNot('not-itemized');
  if (loadout.pieces.length === 0) return hasNot('nothing-equipped');
  const basis = scoreBasisOf(loadout.pieces);
  const pieces = loadout.pieces.map((piece) => {
    const score10 = artifactScore10(piece, basis);
    return { slot: piece.slot, score10, grade: scoreGrade(piece.slot, score10) };
  });
  const total10 = pieces.reduce((sum, piece) => sum + piece.score10, 0);
  return has({ basis, pieces, total10, grade: scoreGrade('total', total10) });
}
