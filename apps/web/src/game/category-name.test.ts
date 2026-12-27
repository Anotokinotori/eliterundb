import { categoryOf, RECORD_CONDITIONS, type RecordCondition, type RecordMode, type RecordRules } from '@eliterundb/domain';
import { expect, test } from 'vitest';
import { rulesName } from './category-name.ts';

const rules = (mode: RecordMode, ...on: RecordCondition[]): RecordRules => {
  const made = categoryOf(mode, 'npui', Object.fromEntries(RECORD_CONDITIONS.map((one) => [one, on.includes(one)])) as Record<RecordCondition, boolean>);
  if (!made.has) throw new Error(made.why);
  return { kind: 'current', category: made.value, tools: null, blessing: null };
};

test('一覧の名前：選んだ条件だけを付け、遊び方や、ほかの条件から決まる物は、言わない', () => {
  expect(rulesName(rules('solo'))).toBe('400EE NPuI · Solo');
  expect(rulesName(rules('solo', 'leyline', 'wl8'))).toBe('400EE NPuI · Solo · 地脈あり · WL8');
  expect(rulesName(rules('solo', 'anything'))).toBe('400EE NPuI · Solo · なんでもあり');
  expect(rulesName(rules('coop'))).toBe('400EE NPuI · Co-op');
  expect(rulesName(rules('coop', 'enkanomiya'))).toBe('400EE NPuI · Co-op · 淵下宮');
  expect(rulesName({ kind: 'legacy', label: '古い決まり' })).toBe('旧規則 · 古い決まり');
});
