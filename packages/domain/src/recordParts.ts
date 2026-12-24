// 記録の中身の、分け方（DK-0124）。サーバーは、中身を、この4つに分けて置く。
//
// - `core`：いつも出すもの。一覧にも、これを出す。
// - `extras`：あとから引っ込められるもの（任意の4項目と、ロード除外タイム）。
// - `description`：説明。これも、引っ込められる。
// - `link`：ほかの場所の動画の URL。
//
// 同じ値を、2か所に置かない（引っ込めるのは、置いてある1か所を、空にするだけで済む）。`splitContent` で分けて、`joinContent` で戻すと、
// もとの中身と同じになる。
import type { CharacterBuild, Team } from './build.ts';
import type { RouteVersionRef } from './route.ts';
import type { Split } from './run.ts';
import { RECORD_PARTS, type RecordContent, type RecordPart, type RecordTsurumi, type RecordVideo, type SplitsSource } from './record.ts';

/** いつも出す、編成の1人分：キャラ・凸・武器と精錬。 */
export type RecordCoreMember = {
  readonly character: CharacterBuild['character'];
  readonly constellation: CharacterBuild['constellation'];
  readonly weapon: Pick<NonNullable<CharacterBuild['weapon']>, 'weapon' | 'refinement'> | null;
};

/**
 * いつも出すもの。ほかの場所の動画は、あることだけ（URL は、`link`）。
 * だれにでも見せる一覧に、そのまま出る：ここと、中のもの（`rules`・`video`・`team`）に欄を足すと、一覧にも増える。
 */
export type RecordCore = {
  readonly rules: RecordContent['rules'];
  readonly gameVersion: RecordContent['gameVersion'];
  readonly date: RecordContent['date'];
  readonly totalMs: RecordContent['timing']['totalMs'];
  readonly video: Extract<RecordVideo, { kind: 'youtube' }> | { readonly kind: 'link' };
  readonly team: readonly RecordCoreMember[] | null;
};

/** 「聖遺物」を出すときに、編成の1人に足す分（キャラ・凸・武器は、ここに、もう1度は書かない）。 */
export type RecordMemberBuild = Pick<CharacterBuild, 'level' | 'talents' | 'stats' | 'artifacts'> & {
  readonly weaponLevel: NonNullable<CharacterBuild['weapon']>['level'];
};

/** 引っ込められるもの。出していないものは null。 */
export type RecordExtras = {
  /** 区切りと、その取り方。区切りが0個の走りもあるので、出していないことは、null で表す。 */
  readonly splits: { readonly splits: readonly Split[]; readonly measuredBy: SplitsSource | null } | null;
  readonly loadExcludedMs: RecordContent['loadExcludedMs'];
  readonly route: RouteVersionRef | null;
  readonly tsurumi: RecordTsurumi | null;
  /** 編成の並びと、同じ順・同じ数。足す分の無い人は null。だれにも無ければ、全体が null。 */
  readonly build: readonly (RecordMemberBuild | null)[] | null;
};

/** 分けた中身。 */
export type RecordParts = {
  readonly core: RecordCore;
  readonly extras: RecordExtras;
  readonly description: string | null;
  readonly link: string | null;
};

/** 何も出していない、引っ込められるもの。 */
export const NO_EXTRAS: RecordExtras = Object.freeze({ splits: null, loadExcludedMs: null, route: null, tsurumi: null, build: null });

function buildOf(member: CharacterBuild): RecordMemberBuild | null {
  const { level, talents, stats, artifacts } = member;
  const weaponLevel = member.weapon?.level ?? null;
  const none = [level, talents.normal, talents.skill, talents.burst, stats, artifacts, weaponLevel].every((value) => value === null);
  return none ? null : { level, talents, stats, artifacts, weaponLevel };
}

/** 中身を、分ける。中の入れ物は、もとと同じ物を指す（書き換えない）。 */
export function splitContent(content: RecordContent): RecordParts {
  const { rules, gameVersion, date, timing, measuredBy, loadExcludedMs, video, team, route, tsurumi, description } = content;
  const builds = team?.map(buildOf) ?? [];
  return {
    core: {
      rules,
      gameVersion,
      date,
      totalMs: timing.totalMs,
      video: video.kind === 'youtube' ? video : { kind: 'link' },
      team:
        team?.map(({ character, constellation, weapon }) => ({
          character,
          constellation,
          weapon: weapon === null ? null : { weapon: weapon.weapon, refinement: weapon.refinement },
        })) ?? null,
    },
    extras: {
      splits: timing.kind === 'splits' ? { splits: timing.splits, measuredBy } : null,
      loadExcludedMs,
      route,
      tsurumi,
      build: builds.some((build) => build !== null) ? builds : null,
    },
    description,
    link: video.kind === 'link' ? video.url : null,
  };
}

/** いつも出す編成を、編成の形にする（足す分は、どれも、分からない、にする）。金数は、これから出せる（`recordCost`）。 */
export function coreTeam(core: Pick<RecordCore, 'team'>, build: RecordExtras['build'] = null): Team | null {
  return (
    core.team?.map(({ character, constellation, weapon }, seat) => {
      const more = build?.[seat] ?? null;
      return {
        character,
        level: more?.level ?? null,
        constellation,
        talents: more?.talents ?? { normal: null, skill: null, burst: null },
        weapon: weapon === null ? null : { weapon: weapon.weapon, level: more?.weaponLevel ?? null, refinement: weapon.refinement },
        stats: more?.stats ?? null,
        artifacts: more?.artifacts ?? null,
      };
    }) ?? null
  );
}

/** 分けた中身を、戻す。`splitContent` が作った組だけを渡す（ほかの場所の動画なのに `link` が無い組は、投げる）。 */
export function joinContent({ core, extras, description, link }: RecordParts): RecordContent {
  const { splits } = extras;
  if (core.video.kind === 'link' && link === null) throw new Error('the link of the video is missing');
  return {
    rules: core.rules,
    gameVersion: core.gameVersion,
    date: core.date,
    timing: splits === null ? { kind: 'total', totalMs: core.totalMs } : { kind: 'splits', totalMs: core.totalMs, splits: [...splits.splits] },
    measuredBy: splits?.measuredBy ?? null,
    loadExcludedMs: extras.loadExcludedMs,
    video: core.video.kind === 'youtube' ? core.video : { kind: 'link', url: link ?? '' },
    team: coreTeam(core, extras.build),
    route: extras.route,
    tsurumi: extras.tsurumi,
    description,
  };
}

/** 部分ごとの、`extras` の中の名前（説明は、`extras` の外）。 */
export const RECORD_EXTRA_OF = { splits: 'splits', route: 'route', tsurumi: 'tsurumi', artifacts: 'build', loadExcluded: 'loadExcludedMs' } as const satisfies Readonly<Record<Exclude<RecordPart, 'description'>, keyof RecordExtras>>;

/** 選んだ部分を、引っ込める（空にする）。もう空のものは、そのまま。ほかの部分は、変わらない。 */
export function withoutParts(parts: RecordParts, remove: readonly RecordPart[]): RecordParts {
  const extras: { -readonly [Key in keyof RecordExtras]: RecordExtras[Key] } = { ...parts.extras };
  for (const part of remove) if (part !== 'description') extras[RECORD_EXTRA_OF[part]] = null;
  return { ...parts, extras, description: remove.includes('description') ? null : parts.description };
}

/** 引っ込められる部分を、全部、引っ込める。残るのは、`core` と `link`。 */
export function withoutAllParts(parts: RecordParts): RecordParts {
  return { ...parts, extras: NO_EXTRAS, description: null };
}

/** 引っ込められる部分の、どれが出ているか。 */
export function partsShown({ extras, description }: Pick<RecordParts, 'extras' | 'description'>): Record<RecordPart, boolean> {
  const shown = (part: RecordPart): boolean => (part === 'description' ? description : extras[RECORD_EXTRA_OF[part]]) !== null;
  return Object.fromEntries(RECORD_PARTS.map((part) => [part, shown(part)])) as Record<RecordPart, boolean>;
}

/**
 * 一覧と検索に出す、記録の中身：いつも出すものと、引っ込められる部分の、どれが出ているか（中身は、入れない）。
 * 説明と、ほかの場所の動画の URL も、入らない（1件ずつ開いたときだけ渡す）。
 */
export type RecordSummary = RecordCore & { readonly shows: Readonly<Record<RecordPart, boolean>> };

/** 一覧と検索に出す形にする。 */
export function recordSummary(parts: RecordParts): RecordSummary {
  return { ...parts.core, shows: partsShown(parts) };
}
