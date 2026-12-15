// 記録の区分と、記録の決まり（DK-0044。RANK-DEC-0005・0007@r2・0012、UI-DEC-0110@r2）。
//
// - 区分は、遊び方（Solo／Co-op）・回収の分類（NPuI・PuA・PuI）・5つの条件のオン・オフで決まる。
// - 1つの記録は、いつも1つの区分にだけ属する。順位は、区分が同じ記録だけで作る。
// - 同じ意味の区分を、2通りに書けないようにする（決まった形だけを通す）。
// - コストの部門は、区分に入れない。編成から計算で出す（cost.ts）。
import { z } from 'zod';
import { has, hasNot, type Computed } from './basis.ts';
import { labelSchema } from './text.ts';

export const RECORD_MODES = ['solo', 'coop'] as const;
export const recordModeSchema = z.enum(RECORD_MODES);
export type RecordMode = z.infer<typeof recordModeSchema>;

/** 回収の分類。 */
export const PICKUP_RULES = ['npui', 'pua', 'pui'] as const;
export const pickupRuleSchema = z.enum(PICKUP_RULES);
export type PickupRule = z.infer<typeof pickupRuleSchema>;

/** 条件（オン・オフ）。 */
export const RECORD_CONDITIONS = ['enkanomiya', 'leyline', 'wl8', 'food', 'anything'] as const;
export type RecordCondition = (typeof RECORD_CONDITIONS)[number];

const conditionsSchema = z.strictObject({
  enkanomiya: z.boolean(),
  leyline: z.boolean(),
  wl8: z.boolean(),
  food: z.boolean(),
  anything: z.boolean(),
});
export type RecordConditions = z.infer<typeof conditionsSchema>;

/**
 * 条件ごとの、選び方。
 * - `free`：オンにも、オフにもできる。
 * - `on`：オンに決まっている（選べない）。
 * - `off`：オフに決まっている（選べない）。
 */
export type ConditionChoice = 'free' | 'on' | 'off';

/**
 * いま選んでいる遊び方と条件から、条件ごとの選び方を出す。
 * - Co-op では、`anything` がオンに決まっている。
 * - `anything` がオンなら、`leyline` はオン、`food` はオフに決まる。
 * - `enkanomiya` と `wl8` は、片方がオンなら、もう片方はオフに決まる。Solo の `anything` と `food` も、同じ。
 *
 * 渡すのは、`categoryOf` が作れる選び方（画面の操作だけなら、いつも、そうなる）。両立しない選び方（外から来た値）は、
 * 先に `categoryOf` に通して、断られたら、選び直してもらう。そのまま渡すと、どちらも「オフに決まっている」と答える。
 */
export function conditionChoices(mode: RecordMode, chosen: RecordConditions): Record<RecordCondition, ConditionChoice> {
  const anything = mode === 'coop' || chosen.anything;
  return {
    enkanomiya: chosen.wl8 ? 'off' : 'free',
    wl8: chosen.enkanomiya ? 'off' : 'free',
    anything: mode === 'coop' ? 'on' : chosen.food ? 'off' : 'free',
    leyline: anything ? 'on' : 'free',
    food: anything ? 'off' : 'free',
  };
}

function isSettled(mode: RecordMode, conditions: RecordConditions): boolean {
  const choices = conditionChoices(mode, conditions);
  return RECORD_CONDITIONS.every((condition) => choices[condition] === 'free' || (choices[condition] === 'on') === conditions[condition]);
}

/** 記録の区分。決まった形だけを通す（決まっている条件は、決まっている値で持つ）。 */
export const recordCategorySchema = z
  .strictObject({ mode: recordModeSchema, pickup: pickupRuleSchema, conditions: conditionsSchema })
  .refine((category) => isSettled(category.mode, category.conditions), { path: ['conditions'] });
export type RecordCategory = z.infer<typeof recordCategorySchema>;

/**
 * 選んだ遊び方・回収の分類・条件から、区分を作る。決まっている条件は、決まっている値にする。
 * 同時に選べない条件（淵下宮と WL8。Solo の「なんでもあり」と「飯あり」）を、両方オンにしていたら、作らない。
 */
export function categoryOf(mode: RecordMode, pickup: PickupRule, chosen: RecordConditions): Computed<RecordCategory, 'conflict'> {
  if (chosen.enkanomiya && chosen.wl8) return hasNot('conflict');
  if (mode === 'solo' && chosen.anything && chosen.food) return hasNot('conflict');
  const anything = mode === 'coop' || chosen.anything;
  return has({
    mode,
    pickup,
    conditions: { enkanomiya: chosen.enkanomiya, leyline: anything || chosen.leyline, wl8: chosen.wl8, food: !anything && chosen.food, anything },
  });
}

/** 区分の名前（同じ区分なら、同じ文字。順位を分ける単位）。 */
export function categoryKey(category: RecordCategory): string {
  const on = RECORD_CONDITIONS.filter((condition) => category.conditions[condition]);
  return [category.mode, category.pickup, ...on].join('/');
}

/** 前面の区分か：選べる条件が、全部オフ（Solo は、条件が全部オフ。Co-op は、決まっている条件のほかが、全部オフ）。 */
export function isFrontCategory(category: RecordCategory): boolean {
  const choices = conditionChoices(category.mode, category.conditions);
  return RECORD_CONDITIONS.every((condition) => choices[condition] !== 'free' || !category.conditions[condition]);
}

/** 「なんでもあり」の中の、グリッチ・ツールの決まり。`restricted`：禁止。`unrestricted`：使える。 */
export const toolRuleSchema = z.enum(['restricted', 'unrestricted']);
export type ToolRule = z.infer<typeof toolRuleSchema>;

export const RULES_LIMITS = { legacyLabelLength: 80 } as const;

/**
 * 記録が、どの決まりで走ったものか。
 * - `current`：今、受け付けている決まり。区分を持ち、順位に入る。
 *   - `tools`：「なんでもあり」の中の、グリッチ・ツールの決まり。分からなければ null。「なんでもあり」でない区分では、いつも null。
 *   - `blessing`：幻想シアターの加護を受けていたか。分からなければ null。順位は分けない（札で見分ける）。
 * - `legacy`：今は受け付けていない、古い決まり。区分を持たないので、順位に入らない。`label` は、その決まりの呼び名。
 */
export const recordRulesSchema = z
  .discriminatedUnion('kind', [
    z.strictObject({
      kind: z.literal('current'),
      category: recordCategorySchema,
      tools: toolRuleSchema.nullable(),
      blessing: z.boolean().nullable(),
    }),
    z.strictObject({ kind: z.literal('legacy'), label: labelSchema(RULES_LIMITS.legacyLabelLength) }),
  ])
  // Co-op は、いつも「なんでもあり」（そうなっていない区分は、区分の確かめが断る。ここでは、もう1回は断らない）。
  .refine((rules) => rules.kind !== 'current' || rules.tools === null || rules.category.mode === 'coop' || rules.category.conditions.anything, {
    path: ['tools'],
  });
export type RecordRules = z.infer<typeof recordRulesSchema>;

/** 順位を分ける単位。順位に入らない記録（古い決まり）は null。 */
export function rankingKey(rules: RecordRules): string | null {
  return rules.kind === 'current' ? categoryKey(rules.category) : null;
}
