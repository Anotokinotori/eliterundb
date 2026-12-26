// 公開する記録の中身（DK-0046。REC-DEC-0004・0005・0006・0007、RANK-DEC-0006、DATA-DEC-0016・0020・0035、UI-DEC-0105、
// MEAS-DEC-0008、AI-DEC-0012）。
//
// - 申請で送る中身と、掲載する中身は、同じ形。直す申請も、同じ形の、新しい中身。
// - 記録は、実走を指さない。実走から、出すと決めたものだけを写して持つ（自分の履歴と、公開の記録は、別々に消せる）。
// - 任意の4項目（区間タイム・ルート・鶴観の配置・聖遺物）は、出すと決めて、その実走にデータがあるときだけ入る。
//   データが無いものを、今の値で埋めない。出さないと決めたものは、サーバーへ送らない。
// - 金数・コストの部門・「低凸」の札は、記録に持たない。中身から、計算で出す（`recordCost`。DK-0044）。
// - 記録の番号・走者・出どころ（source.ts）・掲載の状態・版の履歴（入れ物）は、ここに無い。サーバーの、記録の作業が持つ。
// - サーバーに置くときの分け方と、一覧に出す形は、recordParts.ts。
import { z } from 'zod';
import { has, hasNot, type Computed } from './basis.ts';
import { teamSchema, type Team } from './build.ts';
import { recordRulesSchema, type RecordRules } from './category.ts';
import { loadExcludedMs } from './compute.ts';
import { costDivisions, hasLowConstellationTag, teamCost, teamFitsCategory, type CostCatalog, type CostDivision, type TeamCost } from './cost.ts';
import { routeVersionRefSchema, type RouteVersion } from './route.ts';
import { RUN_LIMITS, runTimingSchema, type Run } from './run.ts';
import type { RecordSource } from './source.ts';
import { labelSchema, noteSchema } from './text.ts';
import { durationMsSchema, runDateSchema } from './time.ts';
import { tsurumiLayoutSchema } from './tsurumi.ts';
import { youtubeIdOf, youtubeRefSchema, type YoutubeRef } from './video.ts';

/** 入れられる大きさの上限。壊れた値や、大きすぎる値を止めるための幅で、製品の決まりではない。 */
export const RECORD_LIMITS = { gameVersionLength: 16, linkLength: 300, descriptionLength: 1000 } as const;

// 場所は、点で区切った名前で、最後が英字だけのもの（数字だけの場所・ポート・利用者名・`xn--` で始まる名前は、通さない）。
const LINK = /^https:\/\/(?:(?!xn--)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?:[/?#][a-z0-9\-._~:/?#@!$&()*+,;=%]*)?$/i;

/** ほかの場所の動画の URL として、通す形か。長さ・形・YouTube の動画でないこと、を、1か所で見る（断るのは、1回）。 */
function isVideoLink(url: string): boolean {
  return url.length <= RECORD_LIMITS.linkLength && LINK.test(url) && youtubeIdOf(url) === null;
}

/**
 * 記録の動画。
 * - `youtube`：YouTube の動画。じかの申請は、いつも、これ。
 * - `link`：そのほかの場所の動画（取り込んだ記録）。https の URL だけ。番号を読める YouTube の動画は、`youtube` で持つ
 *   （同じ動画の書き方を、1通りにする）。
 */
export const recordVideoSchema = z.discriminatedUnion('kind', [
  youtubeRefSchema.extend({ kind: z.literal('youtube') }),
  z.strictObject({ kind: z.literal('link'), url: z.string().refine(isVideoLink) }),
]);
export type RecordVideo = z.infer<typeof recordVideoSchema>;

/**
 * 記録に出す、鶴観の配置。
 * - `cycle`：その日の呼び方（走者の言葉）。
 * - `layout`：地点ごとの配置。
 * どちらかは、ある（どちらも無ければ、項目ごと出さない）。
 */
export const recordTsurumiSchema = z
  .strictObject({
    cycle: labelSchema(RUN_LIMITS.cycleLength).nullable(),
    layout: tsurumiLayoutSchema.nullable(),
  })
  .refine((tsurumi) => tsurumi.cycle !== null || tsurumi.layout !== null);
export type RecordTsurumi = z.infer<typeof recordTsurumiSchema>;

/** 区間タイムの取り方。手で入れた総タイムには、区間タイムが無い。 */
export const splitsSourceSchema = z.enum(['desktop', 'manual', 'video']);
export type SplitsSource = z.infer<typeof splitsSourceSchema>;

/**
 * 記録の中身。
 * - `rules`：どの決まりで走ったか（DK-0044）。
 * - `gameVersion`：ゲームの版。添えるだけ（順位は、分けない）。分からなければ null。
 * - `date`：走った日。分からなければ null。
 * - `timing`：タイム（ロード込み）。区間タイムを出すときだけ、区切りつき。
 * - `measuredBy`：区間タイムの取り方。区間タイムを出すときだけ。分からなければ null。
 * - `loadExcludedMs`：ロード除外タイム（参考の値）。出さない・出せないときは null。
 * - `video`：動画。
 * - `team`：編成。分からなければ null。「聖遺物」を出さないときは、キャラ・凸・武器と精錬だけ。
 * - `route`：使ったルートの版。公開ルートの版を、番号で指す（DK-0047）。出さないときは null。
 * - `tsurumi`：その走りが使った、鶴観の配置。出さないときと、鶴観に入っていない走りは null。
 * - `description`：本人が書く説明。無ければ null。
 */
export const recordContentSchema = z
  .strictObject({
    rules: recordRulesSchema,
    gameVersion: labelSchema(RECORD_LIMITS.gameVersionLength).nullable(),
    date: runDateSchema.nullable(),
    timing: runTimingSchema,
    measuredBy: splitsSourceSchema.nullable(),
    loadExcludedMs: durationMsSchema.nullable(),
    video: recordVideoSchema,
    team: teamSchema.nullable(),
    route: routeVersionRefSchema.nullable(),
    tsurumi: recordTsurumiSchema.nullable(),
    description: noteSchema(RECORD_LIMITS.descriptionLength).nullable(),
  })
  // 区間タイムの取り方は、区間タイムを出すときだけ。
  .refine((content) => content.measuredBy === null || content.timing.kind === 'splits', { path: ['measuredBy'] })
  // ロード除外タイムは、1ミリ秒以上で、総タイムを越えない。区切りを出すなら、区切りのロードを引いた値と、合う。
  .refine(
    ({ timing, loadExcludedMs: excluded }) => {
      // タイムか、値そのものが、形に合わないときは、その場所で断っている。ここでは、比べない。
      if (excluded === null || !durationMsSchema.safeParse(excluded).success || !runTimingSchema.safeParse(timing).success) return true;
      if (excluded < 1 || excluded > timing.totalMs) return false;
      if (timing.kind !== 'splits') return true;
      let loads = 0;
      for (const split of timing.splits) {
        if (split.by !== 'load' || split.loadMs === null) return false;
        loads += split.loadMs;
      }
      return timing.totalMs - loads === excluded;
    },
    { path: ['loadExcludedMs'] },
  );
export type RecordContent = z.infer<typeof recordContentSchema>;

/**
 * 本人が、じかに申請する記録の中身。記録の中身の形に、次を足す。取り込んだ記録には、求めない。
 * - 今の決まりで走っている（古い決まりではない）。加護の有無を選んでいる。「なんでもあり」なら、道具の決まりを選んでいる。
 * - 動画は、YouTube。
 * - 走った日が分かっている。
 * - 区間タイムを出すなら、その取り方が分かっている。
 */
export const submittedRecordSchema = recordContentSchema.superRefine((content, context) => {
  const issue = (...path: string[]) => context.addIssue({ code: 'custom', path, message: 'needed for a direct submission' });
  if (content.rules.kind !== 'current') issue('rules', 'kind');
  else {
    if (content.rules.blessing === null) issue('rules', 'blessing');
    if (content.rules.category.conditions.anything && content.rules.tools === null) issue('rules', 'tools');
  }
  if (content.video.kind !== 'youtube') issue('video', 'kind');
  if (content.date === null) issue('date');
  if (content.timing.kind === 'splits' && content.measuredBy === null) issue('measuredBy');
});

/** 任意で出す4項目。 */
export const PUBLISH_ITEMS = ['splits', 'route', 'tsurumi', 'artifacts'] as const;
export type PublishItem = (typeof PUBLISH_ITEMS)[number];

/** 項目ごとの、出すかどうか。 */
export const publishChoicesSchema = z.strictObject({
  splits: z.boolean(),
  route: z.boolean(),
  tsurumi: z.boolean(),
  artifacts: z.boolean(),
});
export type PublishChoices = z.infer<typeof publishChoicesSchema>;

/** 「申請で最初から出すもの」の、初めの値：全部オン（データがあるときだけ効く）。 */
export const DEFAULT_PUBLISH_CHOICES: PublishChoices = { splits: true, route: true, tsurumi: true, artifacts: true };

/**
 * 「申請で最初から出すもの」のうち、本人が選んだことのある項目だけ（1人に1つ。同期の1件。DK-0178）。
 * 項目は、省ける：書いていない項目は「まだ選んでいない」で、読むときに、初めの値で埋める（`publishChoicesOf`）。
 * 1つも選んでいないなら、この1件は無い（空の形は、通さない）。
 */
export const chosenToPublishSchema = publishChoicesSchema.partial().refine((chosen) => Object.keys(chosen).length > 0, { message: 'nothing chosen' });
export type ChosenToPublish = z.infer<typeof chosenToPublishSchema>;

/** 選んだ項目と、初めの値を合わせた、4項目の全部。`null` は、まだ何も選んでいない。 */
export function publishChoicesOf(chosen: ChosenToPublish | null): PublishChoices {
  const all = { ...DEFAULT_PUBLISH_CHOICES };
  for (const item of PUBLISH_ITEMS) all[item] = chosen?.[item] ?? all[item];
  return all;
}

/**
 * 記録に出す編成。
 * 「聖遺物」を出さないとき（`withBuild` が偽）は、キャラ・凸・武器と精錬だけを残す（レベル・天賦・能力値・武器のレベル・
 * 聖遺物は、出さない）。返すのは、いつも、もとと別の入れ物。
 */
export function recordTeam(team: Team, withBuild: boolean): Team {
  if (withBuild) return teamSchema.parse(JSON.parse(JSON.stringify(team)));
  return team.map((member) => ({
    character: member.character,
    level: null,
    constellation: member.constellation,
    talents: { normal: null, skill: null, burst: null },
    weapon: member.weapon === null ? null : { weapon: member.weapon.weapon, level: null, refinement: member.weapon.refinement },
    stats: null,
    artifacts: null,
  }));
}

/** 「聖遺物」の項目の中身（出さないときに落とすもの）が、編成に入っているか。 */
function hasBuild(team: Team | null): boolean {
  return team !== null && !same(team, recordTeam(team, false));
}

/**
 * その実走に、項目ごとの、出せるデータがあるか。無い項目は、画面で、薄くして選べなくする。
 * - `splits`：区切りつきで計っている。
 * - `route`：ルートを使っていて、その版に、点が1つはある（`version` は、実走が使ったルートの版。点の無い版は、公開ルートにできない）。
 * - `tsurumi`：鶴観に入ったと、本人が確かめていて、その日の呼び方か、配置が、残っている
 *   （入っていない日・確かめていない日の配置は、その走りが使った配置ではないので、出せない）。
 * - `artifacts`：編成のだれかに、聖遺物か、レベル・天賦・能力値・武器のレベルが残っている。
 */
export function publishableItems(run: Run, version: RouteVersion | null): Record<PublishItem, boolean> {
  return {
    splits: run.timing.kind === 'splits',
    route:
      run.route !== null &&
      version !== null &&
      version.id === run.route.version &&
      version.route === run.route.route &&
      version.stops.length > 0,
    tsurumi: run.tsurumi.entered === true && (run.tsurumi.cycle !== null || run.tsurumi.layout !== null),
    artifacts: hasBuild(run.team),
  };
}

/** 実走のほかに、本人が申請で入れるもの。 */
export interface RecordInput {
  readonly rules: RecordRules;
  readonly gameVersion: string | null;
  readonly video: YoutubeRef;
  readonly description: string | null;
  readonly choices: PublishChoices;
  /** ロード除外タイムを出すか。 */
  readonly loadExcluded: boolean;
}

/**
 * 実走から、記録の中身（申請の、初めの値）を作る。
 * - 完走した実走だけ（`not-finished`）。
 * - 出すと選んだ項目のうち、その実走にデータがあるものだけを入れる。
 * - ロード除外タイムは、出すと選んで、出せるときだけ入れる（`version` は、実走が使ったルートの版。ルート無しは null）。
 * - 作った中身が、じかに申請する記録の確かめを通らなければ、返さない（`invalid`）。
 */
export function recordContentFromRun(
  run: Run,
  version: RouteVersion | null,
  input: RecordInput,
): Computed<RecordContent, 'not-finished' | 'invalid'> {
  if (run.outcome !== 'finished') return hasNot('not-finished');
  const able = publishableItems(run, version);
  const withSplits = input.choices.splits && able.splits;
  const excluded = input.loadExcluded ? loadExcludedMs(run, version) : null;
  const content = submittedRecordSchema.safeParse({
    rules: input.rules,
    gameVersion: input.gameVersion,
    date: run.date,
    timing: withSplits ? run.timing : { kind: 'total', totalMs: run.timing.totalMs },
    measuredBy: withSplits ? run.source : null,
    loadExcludedMs: excluded !== null && excluded.has ? excluded.value : null,
    video: { kind: 'youtube', ...input.video },
    team: run.team === null ? null : recordTeam(run.team, input.choices.artifacts),
    route: input.choices.route && able.route ? run.route : null,
    tsurumi: input.choices.tsurumi && able.tsurumi ? { cycle: run.tsurumi.cycle, layout: run.tsurumi.layout } : null,
    description: input.description,
  });
  return content.success ? has(content.data) : hasNot('invalid');
}

/**
 * 記録の中身から、計算で出すもの（記録には、持たない）。
 * - `team`：編成の金数。
 * - `divisions`：並ぶ、コストの部門。
 * - `fitsCategory`：編成が、区分に合うか。決まらなければ null。古い決まりの記録は、区分を持たないので、真。
 * - `lowConstellationTag`：「低凸」の札を付けるか。決まらなければ null。古い決まりの記録には、付けない。
 */
export interface RecordCost {
  readonly team: TeamCost;
  readonly divisions: readonly CostDivision[];
  readonly fitsCategory: boolean | null;
  readonly lowConstellationTag: boolean | null;
}

/**
 * 記録の金数と、そこから決まるもの。記録から金数を出す所は、どこも、ここを通す（遊び方の取り方を、1か所にする）。
 * 遊び方は、記録の決まりの区分から取る。古い決まりの記録は、遊び方が分からないものとして数える。
 * `source` は、記録の出どころ（無ければ null）：編成からは低凸かが決まらない記録で、もとの場所の低凸の区分に入っていれば、低凸として扱う。
 * 低凸の編成の金数は、いちばん多くても、キャラ 8・武器 8 なので、部門は `high` から上に並ぶ。`team`（数えた金数）は、変えない。
 */
export function recordCost(content: Pick<RecordContent, 'rules' | 'team'>, catalog: CostCatalog, source: Pick<RecordSource, 'low'> | null): RecordCost {
  const category = content.rules.kind === 'current' ? content.rules.category : null;
  const counted = teamCost(content.team, category === null ? null : category.mode, catalog);
  const isLow = category !== null && counted.lowConstellation === null && source?.low === true;
  const team = isLow ? { ...counted, lowConstellation: true } : counted;
  return {
    team,
    divisions: isLow ? ['high', 'unlimited'] : costDivisions(team),
    fitsCategory: category === null ? true : teamFitsCategory(category, team),
    lowConstellationTag: category === null ? false : hasLowConstellationTag(category, team),
  };
}

/** 記録の中身のうち、あとから引っ込められる部分：任意の4項目と、ロード除外タイム・説明。 */
export const RECORD_PARTS = [...PUBLISH_ITEMS, 'loadExcluded', 'description'] as const;
export type RecordPart = (typeof RECORD_PARTS)[number];

/**
 * 掲載している中身から、新しい中身への、変わり方。
 * - `same`：同じ。
 * - `scope`：出す範囲だけが変わった。`removed` は、引っ込めた部分。`added` は、足した項目（任意の4項目だけ）。
 *   引っ込めるのは、すぐ効く。足すのは、プログラムの確かめだけで、承認は要らない。
 * - `revision`：そのほか（タイム・動画・決まり・編成・日付・説明の書き換え、出していた項目の中身の書き換え、
 *   ロード除外タイムや説明を足す）。直す申請になる。編成を消すのも、動画の位置だけを直すのも、こちら。
 *
 * 比べるのは、渡された2つの中身だけ。足した項目が、その走りの当時のデータかどうかは、見ない
 * （引っ込めてから、別の中身で足すと、2回とも `scope` になる。どう扱うかは、サーバーの、記録の作業で決める）。
 */
export type RecordChange =
  | { readonly kind: 'same' }
  | { readonly kind: 'scope'; readonly added: readonly PublishItem[]; readonly removed: readonly RecordPart[] }
  | { readonly kind: 'revision' };

export function recordChange(before: RecordContent, after: RecordContent): RecordChange {
  // いつも出す部分。編成は、「聖遺物」を出さないときの形で比べる。
  const core = (content: RecordContent) => ({
    rules: content.rules,
    gameVersion: content.gameVersion,
    date: content.date,
    totalMs: content.timing.totalMs,
    video: content.video,
    team: content.team === null ? null : recordTeam(content.team, false),
  });
  if (!same(core(before), core(after))) return { kind: 'revision' };

  const splitsOf = (content: RecordContent) =>
    content.timing.kind === 'splits' ? { splits: content.timing.splits, measuredBy: content.measuredBy } : null;
  const buildOf = (content: RecordContent) => (hasBuild(content.team) ? content.team : null);
  const items: Record<PublishItem, readonly [was: unknown, now: unknown]> = {
    splits: [splitsOf(before), splitsOf(after)],
    route: [before.route, after.route],
    tsurumi: [before.tsurumi, after.tsurumi],
    artifacts: [buildOf(before), buildOf(after)],
  };
  // 足せない部分（引っ込めることは、できる）。
  const extras: Record<Exclude<RecordPart, PublishItem>, readonly [was: unknown, now: unknown]> = {
    loadExcluded: [before.loadExcludedMs, after.loadExcludedMs],
    description: [before.description, after.description],
  };
  const added: PublishItem[] = [];
  const removed: RecordPart[] = [];
  for (const item of PUBLISH_ITEMS) {
    const how = partChange(...items[item]);
    if (how === 'rewritten') return { kind: 'revision' };
    if (how === 'added') added.push(item);
    if (how === 'removed') removed.push(item);
  }
  for (const part of ['loadExcluded', 'description'] as const) {
    const how = partChange(...extras[part]);
    if (how === 'rewritten' || how === 'added') return { kind: 'revision' };
    if (how === 'removed') removed.push(part);
  }
  return added.length === 0 && removed.length === 0 ? { kind: 'same' } : { kind: 'scope', added, removed };
}

/** 部分の、変わり方。無いことは、null で表す。 */
function partChange(was: unknown, now: unknown): 'same' | 'added' | 'removed' | 'rewritten' {
  if (same(was, now)) return 'same';
  if (now === null) return 'removed';
  return was === null ? 'added' : 'rewritten';
}

/**
 * 値として同じか（並びは順番どおり、入れ物は名前ごとに比べる）。
 * 比べるのは、同じ形の確かめを通った値どうし（同じ場所に、並びと入れ物が、入れ替わって入ることは無い）。
 */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  return keysA.length === keysB.length && keysA.every((key) => key in b && same((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}
