// 手持ちのキャラと聖遺物（DK-0041）。
//
// - 取ってきた出どころごとに、別々の項目で持つ。項目どうしを、書くときに合わせない。
//   - 手持ちのキャラ（キャラごとに1つ）：聖遺物のほかの状態。
//   - キャラの装備（キャラごとに1つ）：そのキャラが着けている聖遺物。
//   - スキャンの結果（1つ）：そのときの、残す聖遺物の全部と、装備先。
//   - 手で入れた聖遺物（1つずつ）：着けていないもの。
// - どの項目も、いつの状態か（`observedAt`）を持つ。いまの状態は、読むときに、新しい方を選んで出す。
// - 聖遺物を、項目をまたいで同じ個体だと決めない。
import { z } from 'zod';
import {
  artifactLoadoutSchema,
  artifactPieceSchema,
  characterStateSchema,
  type ArtifactLoadout,
  type ArtifactPiece,
  type CharacterBuild,
  type CharacterStats,
} from './build.ts';
import { ARTIFACT_MAX_LEVEL, characterKeySchema, type CharacterKey } from './game.ts';
import { enteredArtifactIdSchema } from './id.ts';
import { epochMsSchema, type EpochMs } from './time.ts';

/**
 * 項目の値が、どこから来たか。
 * - `imported`：ゲームから取り込んだ。
 * - `entered`：本人が手で入れた（取り込んだ値を、手で直したものを含む）。
 */
export const originSchema = z.enum(['imported', 'entered']);
export type Origin = z.infer<typeof originSchema>;

/**
 * 手持ちのキャラ。キャラごとに1つ（`character` で見分ける）。
 * - `observedAt`：いつの状態か（取り込んだ時刻か、本人が入れた時刻）。
 * - 能力値を持つのは、取り込んだままのものだけ。
 */
export const ownedCharacterSchema = characterStateSchema
  .extend({ observedAt: epochMsSchema, origin: originSchema })
  .refine((owned) => owned.stats === null || owned.origin === 'imported', { path: ['stats'] });
export type OwnedCharacter = z.infer<typeof ownedCharacterSchema>;

/**
 * キャラの装備：そのキャラが着けている聖遺物。キャラごとに1つ（`character` で見分ける）。
 * 分からないときは、この項目を作らない。
 */
export const characterEquipmentSchema = z.strictObject({
  character: characterKeySchema,
  artifacts: artifactLoadoutSchema,
  observedAt: epochMsSchema,
  origin: originSchema,
});
export type CharacterEquipment = z.infer<typeof characterEquipmentSchema>;

/** ★5 を、上限まで強化してあるか。 */
function isFullyRaised(piece: ArtifactPiece): boolean {
  return piece.rarity === 5 && piece.level === ARTIFACT_MAX_LEVEL[5];
}

/** スキャンの結果に残す数の上限。 */
export const ARTIFACT_SCAN_LIMIT = 3000;

/**
 * スキャンで読んだ聖遺物の1つ。残すのは、★5 を上限まで強化したものと、キャラが着けているものだけ。
 * - `equippedBy`：着けているキャラ。着けていなければ null。
 */
export const scannedArtifactSchema = z
  .strictObject({ piece: artifactPieceSchema, equippedBy: characterKeySchema.nullable() })
  .refine((entry) => entry.equippedBy !== null || isFullyRaised(entry.piece), { path: ['piece'] });
export type ScannedArtifact = z.infer<typeof scannedArtifactSchema>;

/**
 * スキャンの結果。1つだけ持ち、丸ごと置き換える。
 * - 1人のキャラが、同じ部位に2つ着けていることはない。
 */
export const artifactScanSchema = z
  .strictObject({
    observedAt: epochMsSchema,
    pieces: z.array(scannedArtifactSchema).max(ARTIFACT_SCAN_LIMIT),
  })
  .refine(
    (scan) => {
      const worn = scan.pieces.filter((entry) => entry.equippedBy !== null).map((entry) => `${entry.equippedBy}/${entry.piece.slot}`);
      return new Set(worn).size === worn.length;
    },
    { path: ['pieces'] },
  );
export type ArtifactScan = z.infer<typeof artifactScanSchema>;

/**
 * 手で入れた聖遺物。着けていないもの（着けているものは、キャラの装備に入れる）。
 * 残すのは、★5 を上限まで強化したものだけ。
 */
export const enteredArtifactSchema = z
  .strictObject({ id: enteredArtifactIdSchema, piece: artifactPieceSchema, observedAt: epochMsSchema })
  .refine((entry) => isFullyRaised(entry.piece), { path: ['piece'] });
export type EnteredArtifact = z.infer<typeof enteredArtifactSchema>;

/**
 * 取り込んだ項目が、いま持っている項目を置き換えるか。
 * 新しい状態だけが、置き換える。古い取り込みが、あとから届いても、置き換えない。同じ時刻なら、いまの項目を残す。
 */
export function replacesObservation(
  incoming: { readonly observedAt: EpochMs },
  existing: { readonly observedAt: EpochMs } | null,
): boolean {
  return existing === null || incoming.observedAt > existing.observedAt;
}

function copyPiece(piece: ArtifactPiece): ArtifactPiece {
  return { ...piece, main: { ...piece.main }, subs: piece.subs.map((sub) => ({ ...sub })) };
}

function copyLoadout(loadout: ArtifactLoadout): ArtifactLoadout {
  return loadout.kind === 'pieces'
    ? { kind: 'pieces', pieces: loadout.pieces.map(copyPiece) }
    : { kind: 'sets', sets: loadout.sets.map((entry) => ({ ...entry })) };
}

function copyStats(stats: CharacterStats): CharacterStats {
  return {
    ...stats,
    hp: { ...stats.hp },
    atk: { ...stats.atk },
    def: { ...stats.def },
    bonuses: stats.bonuses.map((bonus) => ({ ...bonus })),
  };
}

function samePiece(a: ArtifactPiece, b: ArtifactPiece): boolean {
  return (
    a.set === b.set &&
    a.slot === b.slot &&
    a.rarity === b.rarity &&
    a.level === b.level &&
    a.main.stat === b.main.stat &&
    a.main.value10 === b.main.value10 &&
    a.subs.length === b.subs.length &&
    a.subs.every((sub) => b.subs.some((other) => other.stat === sub.stat && other.value10 === sub.value10))
  );
}

/** 2つの装備が、値として同じか（1つずつ分かっているものどうしだけ。並びの順は、問わない）。同じ個体かは、言わない。 */
function sameArtifacts(a: ArtifactLoadout | null, b: ArtifactLoadout | null): boolean {
  if (a === null || b === null || a.kind !== 'pieces' || b.kind !== 'pieces') return false;
  return a.pieces.length === b.pieces.length && a.pieces.every((piece) => b.pieces.some((other) => samePiece(piece, other)));
}

/**
 * そのキャラが、いま着けている聖遺物。キャラの装備と、スキャンの結果の、新しい方。
 * - スキャンは、そのときの全部のキャラの装備を言う。スキャンに、そのキャラの聖遺物が無ければ、何も着けていない。
 * - 同じ時刻なら、キャラの装備を使う。
 * - どちらも無ければ、分からない（null）。
 * - 別のキャラの装備を渡しても、使わない。
 * 返すのは、新しい値（渡した値を、そのまま返さない）。
 */
export function equippedNow(
  character: CharacterKey,
  equipment: CharacterEquipment | null,
  scan: ArtifactScan | null,
): ArtifactLoadout | null {
  const own = equipment !== null && equipment.character === character ? equipment : null;
  if (own !== null && (scan === null || scan.observedAt <= own.observedAt)) return copyLoadout(own.artifacts);
  if (scan === null) return null;
  const worn = scan.pieces.filter((entry) => entry.equippedBy === character);
  return { kind: 'pieces', pieces: worn.map((entry) => copyPiece(entry.piece)) };
}

/**
 * そのキャラの、いまの状態（聖遺物を含む）。
 * - 聖遺物は、`equippedNow` のとおり。
 * - 能力値を出すのは、手持ちのキャラと、キャラの装備が、同じ取り込みのもの（どちらも取り込んだままで、同じ時刻）で、
 *   いま着けている聖遺物が、その取り込みの聖遺物と、値として同じときだけ。それ以外は、null。
 * 返すのは、新しい値（渡した値を、そのまま返さない）。
 */
export function buildNow(owned: OwnedCharacter, equipment: CharacterEquipment | null, scan: ArtifactScan | null): CharacterBuild {
  const own = equipment !== null && equipment.character === owned.character ? equipment : null;
  const artifacts = equippedNow(owned.character, own, scan);
  const sameImport =
    own !== null && owned.origin === 'imported' && own.origin === 'imported' && own.observedAt === owned.observedAt;
  const stats = owned.stats !== null && sameImport && sameArtifacts(artifacts, own.artifacts) ? copyStats(owned.stats) : null;
  return {
    character: owned.character,
    level: owned.level,
    constellation: owned.constellation,
    talents: { ...owned.talents },
    weapon: owned.weapon === null ? null : { ...owned.weapon },
    stats,
    artifacts,
  };
}
