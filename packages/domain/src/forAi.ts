// AIに見せる種類と、AIに見せる形（DK-0051。DATA-DEC-0008@r2、AI-DEC-0004@r2・0008・0014、AUTH-DEC-0005）。
//
// - 本人の作業データは、形ごとの関数で、種類ごとの選び（`AiSharing`）のとおりに、出すか、`not-shared` かを決める。
// - 形の中に入っている、ほかの種類の分は、その種類の選びで落とす：実走の中の編成、編成の中の聖遺物と能力値、聖遺物を着けているキャラ。
// - 見せないこと（`not-shared`）と、値が無いこと（null）は、別のものとして出す。
// - AIとの接続は、本人の作業データを、ここの関数を通して出す。選びを見ずに作った値（`has(…)`）は、`ForAi` の型に合わない。
//   道具の答えは、ここの関数の返した値にする。中にほかの種類の分を持つ形（実走など）を、自分で `onlyShared` に渡さない
//   （`ForAi<Run>` のような値は、そうすれば作れてしまい、中の、ほかの種類の分が落ちない）。
// - ここに関数の無い形は、AIに見せない。形や欄を足すときは、どの種類に入るかを決めて、ここへ足す。
// - 渡すのは、形の確かめを通った値（DK-0035）。返した値は、もとの値と中身を分け合うので、書き換えない。
import { z } from 'zod';
import { has, hasNot, type Computed } from './basis.ts';
import type { AgainstBest, RouteStanding } from './best.ts';
import type { ArtifactLoadout, CharacterBuild, CharacterStats } from './build.ts';
import type { CharacterKey } from './game.ts';
import type { ReferenceSegment } from './reference.ts';
import type { ArtifactScan, CharacterEquipment, EnteredArtifact, OwnedCharacter, ScannedArtifact } from './roster.ts';
import type { Route, RouteDraft, RouteVersion } from './route.ts';
import type { Run } from './run.ts';
import type { WishPool } from './wish.ts';

/**
 * AIに見せる種類。
 * - `runs`：実走の履歴。
 * - `routes`：ルート（ルート・版・下書き・参考区間）。
 * - `characters`：キャラと武器（手持ちのキャラ）。
 * - `artifacts`：聖遺物（キャラの装備・スキャンの結果・手で入れた聖遺物）。
 * - `wishes`：祈願履歴。
 * - `plans`：予定。
 */
export const AI_KINDS = ['runs', 'routes', 'characters', 'artifacts', 'wishes', 'plans'] as const;
export const aiKindSchema = z.enum(AI_KINDS);
export type AiKind = z.infer<typeof aiKindSchema>;

/**
 * 本人の選び：種類ごとに、見せるか。どの種類も、必ず持つ。選びは、人ごとに1つ（接続先ごとには、分けない）。
 * 種類を足すと、前の選びは、この形を通らなくなる（足した種類を、黙って見せることも、黙って外すことも、しない）。
 */
export const aiSharingSchema = z.strictObject({
  runs: z.boolean(),
  routes: z.boolean(),
  characters: z.boolean(),
  artifacts: z.boolean(),
  wishes: z.boolean(),
  plans: z.boolean(),
} satisfies Record<AiKind, z.ZodBoolean>);
export type AiSharing = z.infer<typeof aiSharingSchema>;

/**
 * まだ選んだことの無い人の、最初の選び：全部を見せる。本人が、外したいものを外す。
 * もう選びのある人（2つ目の接続先をつなぐ人）の同意の画面は、いまの選びから始める（ここへは、戻さない）。
 */
export const ALL_SHARED: AiSharing = { runs: true, routes: true, characters: true, artifacts: true, wishes: true, plans: true };

declare const shownToAi: unique symbol;

/**
 * AIに見せる値。本人が見せると選んでいない種類のものは、`not-shared`。
 * この型の値は、このファイルの関数で作る。選びを見ずに作った `has(…)` は、型が合わない
 * （すでにある値を広げて、中身を替える書き方までは、型では止まらない。しない）。
 */
export type ForAi<Value> = Computed<Value, 'not-shared'> & { readonly [shownToAi]: true };

/** 1つ以上の種類。 */
type Kinds = readonly [AiKind, ...AiKind[]];

const NOT_SHARED = Object.freeze(hasNot('not-shared'));

/**
 * 挙げた種類を、全部見せると選んでいるときだけ、値を出す。
 * 計算で出した値は、その計算に使った種類を、全部挙げて、これを通す。
 * 値の中に、本人の作業データの形（実走・キャラの状態・聖遺物など）を、そのまま入れない。その形には、挙げていない種類の分が
 * 入っている。入れるなら、その答えの見せる形と関数を、このファイルに足す（`routeStandingForAi` のように）。
 */
export function onlyShared<Value>(kinds: Kinds, sharing: AiSharing, value: Value): ForAi<Value> {
  return (kinds.every((kind) => sharing[kind]) ? has(value) : NOT_SHARED) as ForAi<Value>;
}

/** 中に、ほかの種類の分を持たない形。種類を見せると選んでいれば、そのまま出す。 */
function whole<Value>(kind: AiKind): (value: Value, sharing: AiSharing) => ForAi<Value> {
  return (value, sharing) => onlyShared([kind], sharing, value);
}

/** ルート（見出し）。 */
export const routeForAi = whole<Route>('routes');
/** ルートの版。 */
export const routeVersionForAi = whole<RouteVersion>('routes');
/** ルートの下書き。 */
export const routeDraftForAi = whole<RouteDraft>('routes');
/** 参考区間。 */
export const referenceSegmentForAi = whole<ReferenceSegment>('routes');
/** 手で入れた聖遺物（着けていないもの）。 */
export const enteredArtifactForAi = whole<EnteredArtifact>('artifacts');

// ここから下の形は、欄を1つずつ選んで写す。もとの形の、いちばん上に欄を足すと、ここで型が合わなくなるので、どの種類に入るかを
// 決めてから足す（見せる形の型を、もとの形から作ってある）。そのまま写している欄（区切り・天賦など）の中に足した分は、止まらない。

/**
 * キャラ1人の状態の、AIに見せる形。
 * - `stats`：能力値は、聖遺物の分を含んだ値なので、「聖遺物」を外した人のものは、見せない。
 * - `artifacts`：着けている聖遺物。「聖遺物」を外した人のものは、見せない。
 */
export interface CharacterBuildForAi extends Omit<CharacterBuild, 'stats' | 'artifacts'> {
  readonly stats: ForAi<CharacterStats | null>;
  readonly artifacts: ForAi<ArtifactLoadout | null>;
}

/** 能力値。聖遺物の分を含んだ値なので、「聖遺物」の側のものとして扱う。 */
function statsForAi(stats: CharacterStats | null, sharing: AiSharing): ForAi<CharacterStats | null> {
  return onlyShared(['artifacts'], sharing, stats);
}

/** キャラ1人の状態から、「聖遺物」の側の分を、選びのとおりに出す（「キャラと武器」を見せるかは、呼ぶ側が見る）。 */
function buildShown(build: CharacterBuild, sharing: AiSharing): CharacterBuildForAi {
  return {
    character: build.character,
    level: build.level,
    constellation: build.constellation,
    talents: build.talents,
    weapon: build.weapon,
    stats: statsForAi(build.stats, sharing),
    artifacts: onlyShared(['artifacts'], sharing, build.artifacts),
  };
}

/** キャラ1人の、いまの状態（`buildNow` の答えなど）。「キャラと武器」を外した人のものは、丸ごと見せない。 */
export function characterBuildForAi(build: CharacterBuild, sharing: AiSharing): ForAi<CharacterBuildForAi> {
  return onlyShared(['characters'], sharing, buildShown(build, sharing));
}

/** 手持ちのキャラの、AIに見せる形。能力値は、`CharacterBuildForAi` と同じ。 */
export interface OwnedCharacterForAi extends Omit<OwnedCharacter, 'stats'> {
  readonly stats: ForAi<CharacterStats | null>;
}

/** 手持ちのキャラ。 */
export function ownedCharacterForAi(owned: OwnedCharacter, sharing: AiSharing): ForAi<OwnedCharacterForAi> {
  return onlyShared(['characters'], sharing, {
    character: owned.character,
    level: owned.level,
    constellation: owned.constellation,
    talents: owned.talents,
    weapon: owned.weapon,
    stats: statsForAi(owned.stats, sharing),
    observedAt: owned.observedAt,
    origin: owned.origin,
  });
}

/** キャラの装備の、AIに見せる形。着けているキャラは、「キャラと武器」を外した人のものは、見せない。 */
export interface CharacterEquipmentForAi extends Omit<CharacterEquipment, 'character'> {
  readonly character: ForAi<CharacterKey>;
}

/** キャラの装備。 */
export function characterEquipmentForAi(equipment: CharacterEquipment, sharing: AiSharing): ForAi<CharacterEquipmentForAi> {
  return onlyShared(['artifacts'], sharing, {
    character: onlyShared(['characters'], sharing, equipment.character),
    artifacts: equipment.artifacts,
    observedAt: equipment.observedAt,
    origin: equipment.origin,
  });
}

/**
 * スキャンの結果の、AIに見せる形。
 * `equippedBy`：着けていなければ null。着けているキャラは、「キャラと武器」を外した人のものは、見せない
 * （着けているかどうかは、聖遺物の側のことなので、出る）。
 */
export interface ArtifactScanForAi extends Omit<ArtifactScan, 'pieces'> {
  readonly pieces: readonly (Omit<ScannedArtifact, 'equippedBy'> & { readonly equippedBy: ForAi<CharacterKey> | null })[];
}

/** スキャンの結果。 */
export function artifactScanForAi(scan: ArtifactScan, sharing: AiSharing): ForAi<ArtifactScanForAi> {
  return onlyShared(['artifacts'], sharing, {
    observedAt: scan.observedAt,
    pieces: scan.pieces.map(({ piece, equippedBy }) => ({
      piece,
      equippedBy: equippedBy === null ? null : onlyShared(['characters'], sharing, equippedBy),
    })),
  });
}

/**
 * 実走の、AIに見せる形。
 * - `team`：編成。「キャラと武器」を外した人のものは、丸ごと見せない。残していない実走は、null。
 * - `route`：使ったルートと版の ID は、そのまま出る。「ルート」を外した人の、公開していない版の中身は、読めない。
 *   公開した版は、公開ルートとして、同じ ID で読める（DK-0047。公開データは、種類の選びに関係しない）。
 */
export interface RunForAi extends Omit<Run, 'team'> {
  readonly team: ForAi<readonly CharacterBuildForAi[] | null>;
}

/** 実走から、編成を、選びのとおりに出す（「実走の履歴」を見せるかは、呼ぶ側が見る）。 */
function runShown(run: Run, sharing: AiSharing): RunForAi {
  return {
    id: run.id,
    date: run.date,
    startedAt: run.startedAt,
    route: run.route,
    outcome: run.outcome,
    source: run.source,
    timing: run.timing,
    kills: run.kills,
    tsurumi: run.tsurumi,
    team: onlyShared(['characters'], sharing, run.team === null ? null : run.team.map((member) => buildShown(member, sharing))),
  };
}

/** 実走（`personalBest` の答えも、これを通す）。 */
export function runForAi(run: Run, sharing: AiSharing): ForAi<RunForAi> {
  return onlyShared(['runs'], sharing, runShown(run, sharing));
}

/** ルートのまとめ（`routeStanding` の答え）の、AIに見せる形。中の実走は、`RunForAi` と同じ落とし方。 */
export interface RouteStandingForAi extends Omit<RouteStanding, 'best' | 'last'> {
  readonly best: RunForAi;
  readonly last: RunForAi;
}

/** ルートのまとめ。 */
export function routeStandingForAi(standing: RouteStanding, sharing: AiSharing): ForAi<RouteStandingForAi> {
  return onlyShared(['runs'], sharing, {
    best: runShown(standing.best, sharing),
    last: runShown(standing.last, sharing),
    recent: standing.recent,
    all: standing.all,
  });
}

/** 当時の自己ベストとの比べ（`againstBestAtTheTime` の答え）の、AIに見せる形。中の実走は、`RunForAi` と同じ落とし方。 */
export type AgainstBestForAi =
  | Extract<AgainstBest, { readonly kind: 'first' }>
  | (Omit<Extract<AgainstBest, { readonly kind: 'compared' }>, 'best'> & { readonly best: RunForAi });

/** 当時の自己ベストとの比べ。 */
export function againstBestForAi(against: AgainstBest, sharing: AiSharing): ForAi<AgainstBestForAi> {
  const shown: AgainstBestForAi =
    against.kind === 'first'
      ? { kind: 'first' }
      : { kind: 'compared', best: runShown(against.best, sharing), differenceMs: against.differenceMs };
  return onlyShared(['runs'], sharing, shown);
}

/**
 * 祈願履歴の、AIに見せる形。ゲームのアカウントの番号は、どの選びでも、入れない。
 * 番号を持つ形（`WishPool`）を、そのまま渡すと、型の確かめで止まる。
 */
export type WishPoolForAi = Omit<WishPool, 'uid'> & { readonly uid?: never };

/** 祈願履歴。ゲームのアカウントの番号を、落とす。 */
export function wishPoolForAi(pool: WishPool, sharing: AiSharing): ForAi<WishPoolForAi> {
  return onlyShared(['wishes'], sharing, {
    pool: pool.pool,
    server: pool.server,
    entries: pool.entries.map((entry) => ({ ...entry, item: { ...entry.item } })),
    end: pool.end === null ? null : { ...pool.end },
    coveredFrom: pool.coveredFrom,
    importedAt: pool.importedAt,
  });
}
