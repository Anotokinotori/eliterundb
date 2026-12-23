// 手持ちのキャラと聖遺物（DK-0041）。
//
// - 取ってきた出どころごとに、別々の項目で持つ。項目どうしを、書くときに合わせない。
//   - 手持ちのキャラ（キャラごとに1つ）：聖遺物のほかの状態。
//   - キャラの装備（キャラごとに1つ）：そのキャラが着けている聖遺物。
//   - スキャンの結果（1つ）：そのときの、残す聖遺物の全部と、装備先。
//   - 手で入れた聖遺物（1つずつ）：着けていないもの。
// - どの項目も、いつ見た状態か（`observedAt`）を持つ。いまの状態は、読むときに、あとで見た方を選んで出す。
//   あとのスキャンが、取り込んだ装備と、読み取りの細かさの差しか無ければ、取り込んだ値を出す。
// - 聖遺物を、項目をまたいで同じ個体だと決めない。比べるのは、値だけ。
import { z } from 'zod';
import {
  artifactLoadoutSchema,
  artifactPieceSchema,
  characterStateSchema,
  type ArtifactLoadout,
  type ArtifactPiece,
  type CharacterBuild,
  type CharacterStats,
  type StatValue,
} from './build.ts';
import { ARTIFACT_MAX_LEVEL, characterKeySchema, displayStep10, type CharacterKey } from './game.ts';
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
 * - `observedAt`：いつ見た状態か（取り込みで読んだ時刻か、本人が入れた時刻）。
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

const maxLevelByRarity = new Map<number, number>(Object.entries(ARTIFACT_MAX_LEVEL).map(([rarity, max]) => [Number(rarity), max]));

/**
 * 残す聖遺物か：★5 を上限まで強化したものか、キャラが着けているもの。
 * レア度か強化のレベルが、幅の外のものは、聖遺物の確かめが断っている（同じ所を、2回断らない）。
 */
function isKept(piece: ArtifactPiece, equipped: boolean): boolean {
  const judged = maxLevelByRarity.has(piece.rarity) && Number.isInteger(piece.level) && piece.level >= 0 && piece.level <= ARTIFACT_MAX_LEVEL[5];
  return !judged || equipped || (piece.rarity === 5 && piece.level === ARTIFACT_MAX_LEVEL[5]);
}

/** スキャンの結果に残す数の上限。 */
export const ARTIFACT_SCAN_LIMIT = 3000;

/**
 * スキャンで読んだ聖遺物の1つ。残すのは、★5 を上限まで強化したものと、キャラが着けているものだけ。
 * - `equippedBy`：着けているキャラ。着けていなければ null。
 */
export const scannedArtifactSchema = z
  .strictObject({ piece: artifactPieceSchema, equippedBy: characterKeySchema.nullable() })
  .refine((entry) => isKept(entry.piece, entry.equippedBy !== null), { path: ['piece'] });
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
  .refine((entry) => isKept(entry.piece, false), { path: ['piece'] });
export type EnteredArtifact = z.infer<typeof enteredArtifactSchema>;

/**
 * 取り込んだ項目が、いま持っている項目を置き換えるか。
 * あとで見た状態だけが、置き換える。古い取り込みが、あとから届いても、置き換えない。同じ時刻なら、いまの項目を残す。
 * 本人が手で入れた変更には、使わない。
 * いま持っている項目の時刻が、先に進みすぎていないか（`isAheadOf`）は、呼ぶ側が見る。
 */
export function replacesObservation(
  incoming: { readonly observedAt: EpochMs },
  existing: { readonly observedAt: EpochMs } | null,
): boolean {
  return existing === null || incoming.observedAt > existing.observedAt;
}

/** 見た時刻が、いまの時刻より先でも、そのまま使う幅（端末の時計は、少し進んでいることがある）。 */
export const OBSERVED_AHEAD_MS = 10 * 60_000;

/**
 * 見た時刻が、いまの時刻より、決めた幅を越えて先か（時計が進んだ端末で見たもの）。
 * そのまま持つと、その時刻が来るまで、あとの取り込みが、どれも古く見えて、置き換えられない。
 */
export function isAheadOf(observedAt: number, now: number): boolean {
  return observedAt > now + OBSERVED_AHEAD_MS;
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

function nearValue(a: StatValue, b: StatValue): boolean {
  return a.stat === b.stat && Math.abs(a.value10 - b.value10) <= displayStep10(a.stat);
}

/**
 * 2つの聖遺物が、読み取りの細かさの差のほかは、同じ値か。
 * - セット・部位・レア度・強化のレベル・効果の種類は、同じでなければならない。
 * - 効果の値は、どれも、画面の1目盛りまでの差なら、同じと見る。サブの効果の並びの順は、問わない。
 * 同じキャラが着けている、同じ部位の2つを比べるためのもの。同じ個体かは、言わない。
 * 着けていない聖遺物や、別のキャラの聖遺物を、値が近いだけで、1つにまとめるのには、使わない。
 */
export function sameArtifactReading(a: ArtifactPiece, b: ArtifactPiece): boolean {
  return (
    a.set === b.set &&
    a.slot === b.slot &&
    a.rarity === b.rarity &&
    a.level === b.level &&
    nearValue(a.main, b.main) &&
    a.subs.length === b.subs.length &&
    a.subs.every((sub) => b.subs.some((other) => nearValue(sub, other)))
  );
}

/** 2組の聖遺物（どちらも、部位ごとに1つまで）が、読み取りの細かさの差のほかは、同じ値か。並びの順は、問わない。 */
function sameLoadoutReading(a: readonly ArtifactPiece[], b: readonly ArtifactPiece[]): boolean {
  return a.length === b.length && a.every((piece) => b.some((other) => sameArtifactReading(piece, other)));
}

/** いま着けている聖遺物と、それが、どのキャラの装備の値か（スキャンの値か、分からなければ null）。 */
function resolveEquipped(
  character: CharacterKey,
  equipment: CharacterEquipment | null,
  scan: ArtifactScan | null,
): { readonly artifacts: ArtifactLoadout | null; readonly from: CharacterEquipment | null } {
  const own = equipment !== null && equipment.character === character ? equipment : null;
  if (own !== null && (scan === null || scan.observedAt <= own.observedAt)) return { artifacts: copyLoadout(own.artifacts), from: own };
  if (scan === null) return { artifacts: null, from: null };
  const worn = scan.pieces.filter((entry) => entry.equippedBy === character).map((entry) => entry.piece);
  // スキャンの方が、あと。取り込んだ装備と、読み取りの細かさの差しか無ければ、取り込んだ値を出す。
  if (own !== null && own.origin === 'imported' && own.artifacts.kind === 'pieces' && sameLoadoutReading(own.artifacts.pieces, worn)) {
    return { artifacts: copyLoadout(own.artifacts), from: own };
  }
  return { artifacts: { kind: 'pieces', pieces: worn.map(copyPiece) }, from: null };
}

/**
 * そのキャラが着けている聖遺物の、分かっている中で、いちばんあとに見た状態。キャラの装備と、スキャンの結果の、あとで見た方。
 * - スキャンは、そのときの全部のキャラの装備を言う。スキャンに、そのキャラの聖遺物が無ければ、何も着けていない。
 * - 同じ時刻なら、キャラの装備を使う。
 * - スキャンの方があとでも、取り込んだキャラの装備（1つずつ分かっているもの）と、読み取りの細かさの差しか無ければ
 *   （`sameArtifactReading`）、取り込んだ値を出す。手で入れた装備には、当てない。
 * - どちらも無ければ、分からない（null）。
 * - 別のキャラの装備を渡しても、使わない。
 * 過去のある時（実走の時など）の状態では、ない。返すのは、新しい値（渡した値を、そのまま返さない）。
 */
export function equippedNow(
  character: CharacterKey,
  equipment: CharacterEquipment | null,
  scan: ArtifactScan | null,
): ArtifactLoadout | null {
  return resolveEquipped(character, equipment, scan).artifacts;
}

/**
 * そのキャラの、分かっている中で、いちばんあとに見た状態（聖遺物を含む）。
 * - 聖遺物は、`equippedNow` のとおり。
 * - 能力値を出すのは、出す聖遺物が、キャラの装備の値で、その装備と手持ちのキャラが、同じ取り込みのもの
 *   （どちらも取り込んだままで、同じ時刻）のときだけ。それ以外は、null。
 * 過去のある時（実走の時など）の状態では、ない。返すのは、新しい値（渡した値を、そのまま返さない）。
 */
export function buildNow(owned: OwnedCharacter, equipment: CharacterEquipment | null, scan: ArtifactScan | null): CharacterBuild {
  const { artifacts, from } = resolveEquipped(owned.character, equipment, scan);
  const sameImport = from !== null && owned.origin === 'imported' && from.origin === 'imported' && from.observedAt === owned.observedAt;
  return {
    character: owned.character,
    level: owned.level,
    constellation: owned.constellation,
    talents: { ...owned.talents },
    weapon: owned.weapon === null ? null : { ...owned.weapon },
    stats: owned.stats !== null && sameImport ? copyStats(owned.stats) : null,
    artifacts,
  };
}
