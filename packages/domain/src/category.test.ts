import { describe, expect, it } from 'vitest';
import { PICKUP_RULES, RECORD_CONDITIONS, RECORD_MODES, RULES_LIMITS, categoryKey, categoryOf, conditionChoices, isFrontCategory, rankingKey, recordCategorySchema, recordRulesSchema, type RecordConditions, type RecordMode } from './category.ts';

const none: RecordConditions = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
const on = (...names: (keyof RecordConditions)[]): RecordConditions => ({ ...none, ...Object.fromEntries(names.map((name) => [name, true])) });
const made = (mode: RecordMode, chosen: RecordConditions) => {
  const result = categoryOf(mode, 'npui', chosen);
  if (!result.has) throw new Error(result.why);
  return recordCategorySchema.parse(result.value);
};
/** 5つの条件の、全部の組み合わせ（32 通り）。 */
const all: RecordConditions[] = Array.from({ length: 32 }, (_, bits) => Object.fromEntries(RECORD_CONDITIONS.map((name, index) => [name, (bits & (1 << index)) !== 0])) as RecordConditions);

describe('区分', () => {
  it('遊び方は2つ、回収の分類は3つ、条件は5つ。ほかの値は、断る', () => {
    expect(RECORD_MODES).toEqual(['solo', 'coop']);
    expect(PICKUP_RULES).toEqual(['npui', 'pua', 'pui']);
    expect(RECORD_CONDITIONS).toEqual(['enkanomiya', 'leyline', 'wl8', 'food', 'anything']);
    const front = made('solo', none);
    for (const mode of RECORD_MODES) for (const pickup of PICKUP_RULES) expect(recordCategorySchema.safeParse({ ...made(mode, none), pickup }).success).toBe(true);
    for (const value of ['duo', 'multi', 'Solo', '', null]) expect(recordCategorySchema.safeParse({ ...front, mode: value }).success, String(value)).toBe(false);
    for (const value of ['any', 'pu', 'NPuI', '', null]) expect(recordCategorySchema.safeParse({ ...front, pickup: value }).success, String(value)).toBe(false);
  });

  it('Solo の前面は、条件が全部オフ。Co-op は、もともと「なんでもあり」（地脈は「あり」）', () => {
    expect(categoryKey(made('solo', none))).toBe('solo/npui');
    expect(categoryKey(made('coop', none))).toBe('coop/npui/leyline/anything');
    expect(isFrontCategory(made('solo', none))).toBe(true);
    expect(isFrontCategory(made('coop', none))).toBe(true);
    expect(isFrontCategory(made('solo', on('wl8')))).toBe(false);
    expect(isFrontCategory(made('solo', on('anything')))).toBe(false);
    expect(isFrontCategory(made('coop', on('enkanomiya')))).toBe(false);
  });

  it('「なんでもあり」は、地脈が「あり」に決まり、「飯あり」は付かない', () => {
    expect(categoryKey(made('solo', on('anything')))).toBe('solo/npui/leyline/anything');
    expect(categoryKey(made('solo', on('anything', 'leyline')))).toBe('solo/npui/leyline/anything');
    expect(categoryKey(made('coop', on('food', 'wl8')))).toBe('coop/npui/leyline/wl8/anything');
    expect(categoryOf('solo', 'pua', on('anything', 'food'))).toEqual({ has: false, why: 'conflict' });
    expect(categoryOf('solo', 'pua', on('enkanomiya', 'wl8'))).toEqual({ has: false, why: 'conflict' });
    expect(categoryOf('coop', 'pua', on('enkanomiya', 'wl8'))).toEqual({ has: false, why: 'conflict' });
    // Co-op では、「なんでもあり」も「飯あり」も、選ぶものではない（決まっている）。両方オンで届いても、断らずに、決まった形にする。
    expect(categoryKey(made('coop', on('anything', 'food')))).toBe('coop/npui/leyline/anything');
  });

  it('選び方：決まっている条件は、選べない', () => {
    expect(conditionChoices('solo', none)).toEqual({ enkanomiya: 'free', leyline: 'free', wl8: 'free', food: 'free', anything: 'free' });
    expect(conditionChoices('coop', none)).toEqual({ enkanomiya: 'free', leyline: 'on', wl8: 'free', food: 'off', anything: 'on' });
    expect(conditionChoices('solo', on('anything'))).toMatchObject({ leyline: 'on', food: 'off', anything: 'free' });
    expect(conditionChoices('solo', on('food'))).toMatchObject({ anything: 'off', food: 'free' });
    expect(conditionChoices('solo', on('enkanomiya'))).toMatchObject({ wl8: 'off', enkanomiya: 'free' });
    expect(conditionChoices('solo', on('wl8'))).toMatchObject({ enkanomiya: 'off', wl8: 'free' });
  });

  it('形の確かめが通すのは、作った区分と同じ形だけ（同じ意味の区分を、2通りに書けない）', () => {
    for (const mode of RECORD_MODES) {
      const keys = new Set<string>();
      for (const chosen of all) {
        const result = categoryOf(mode, 'pui', chosen);
        if (result.has) {
          expect(recordCategorySchema.safeParse(result.value).success).toBe(true);
          // 作った区分から、もう一度作っても、同じ。
          expect(categoryOf(mode, 'pui', result.value.conditions)).toEqual(result);
          keys.add(categoryKey(result.value));
        }
        const raw = recordCategorySchema.safeParse({ mode, pickup: 'pui', conditions: chosen });
        // そのまま通るのは、作っても形が変わらないものだけ。
        expect(raw.success, JSON.stringify(chosen)).toBe(result.has && RECORD_CONDITIONS.every((name) => result.value.conditions[name] === chosen[name]));
      }
      // Solo：淵下宮・WL8・どちらも無しの3通り × （条件なし・地脈・飯・地脈と飯・なんでもあり）の5通り。Co-op：3通り。
      expect(keys.size).toBe(mode === 'solo' ? 15 : 3);
    }
  });
});

describe('記録の決まり', () => {
  const front = made('solo', none);
  const anything = made('solo', on('anything'));

  it('今の決まりの記録は、区分の単位で順位に入る。古い決まりの記録は、入らない', () => {
    const current = recordRulesSchema.parse({ kind: 'current', category: front, tools: null, blessing: null });
    expect(rankingKey(current)).toBe('solo/npui');
    const legacy = recordRulesSchema.parse({ kind: 'legacy', label: 'Cost 16' });
    expect(rankingKey(legacy)).toBeNull();
    // 古い決まりの記録に、区分は付けられない。
    expect(recordRulesSchema.safeParse({ kind: 'legacy', label: 'Cost 16', category: front }).success).toBe(false);
    expect(recordRulesSchema.safeParse({ kind: 'legacy', label: ' ' }).success).toBe(false);
    // 呼び名は、80 字まで。
    expect(RULES_LIMITS).toEqual({ legacyLabelLength: 80 });
    expect(recordRulesSchema.safeParse({ kind: 'legacy', label: 'x'.repeat(80) }).success).toBe(true);
    expect(recordRulesSchema.safeParse({ kind: 'legacy', label: 'x'.repeat(81) }).success).toBe(false);
  });

  it('グリッチ・ツールの決まりは、「なんでもあり」の区分にだけ付く', () => {
    expect(recordRulesSchema.safeParse({ kind: 'current', category: anything, tools: 'restricted', blessing: true }).success).toBe(true);
    expect(recordRulesSchema.safeParse({ kind: 'current', category: anything, tools: null, blessing: false }).success).toBe(true);
    expect(recordRulesSchema.safeParse({ kind: 'current', category: made('coop', none), tools: 'unrestricted', blessing: null }).success).toBe(true);
    const refused = recordRulesSchema.safeParse({ kind: 'current', category: front, tools: 'restricted', blessing: null });
    expect(refused.success).toBe(false);
    expect(refused.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['tools']);
    // 「なんでもあり」でない区分は、ほかの条件がオンでも、道具の決まりを付けない。
    for (const names of [['leyline'], ['wl8'], ['enkanomiya'], ['food'], ['leyline', 'wl8', 'food']] as const) {
      const plain = recordRulesSchema.safeParse({ kind: 'current', category: made('solo', on(...names)), tools: 'unrestricted', blessing: null });
      expect(plain.error?.issues.map((issue) => issue.path.join('.')), names.join('+')).toEqual(['tools']);
    }
  });

  it('同じ所を、2回断らない', () => {
    const badCategory = recordRulesSchema.safeParse({ kind: 'current', category: { ...front, conditions: on('enkanomiya', 'wl8') }, tools: null, blessing: null });
    expect(badCategory.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['category.conditions']);
    const badMode = recordRulesSchema.safeParse({ kind: 'current', category: { ...front, mode: 'duo' }, tools: 'restricted', blessing: null });
    expect(badMode.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['category.mode']);
    // Co-op の区分が、決まった形でない（`anything` がオフ）。道具の決まりが付いていても、断るのは、区分の1か所。
    const coop = made('coop', none);
    const badCoop = recordRulesSchema.safeParse({ kind: 'current', category: { ...coop, conditions: { ...coop.conditions, anything: false } }, tools: 'restricted', blessing: null });
    expect(badCoop.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['category.conditions']);
    const badCondition = recordRulesSchema.safeParse({ kind: 'current', category: { ...front, conditions: { ...none, anything: 'yes' } }, tools: 'restricted', blessing: null });
    expect(badCondition.error?.issues.map((issue) => issue.path.join('.'))).toEqual(['category.conditions.anything']);
  });
});
