import { conditionChoices, RECORD_CONDITIONS, type RecordRules } from '@eliterundb/domain';
import { CONDITION_NAMES, MODE_NAMES, PICKUP_NAMES } from './labels.ts';

/** 記録が載る一覧の名前（「400EE NPuI · Solo」）。うしろに付ける条件は、本人が選んだ物だけ（遊び方から決まる物は、言わない）。古い決まりは、その呼び名。 */
export function rulesName(rules: RecordRules): string {
  if (rules.kind === 'legacy') return `旧規則 · ${rules.label}`;
  const { mode, pickup, conditions } = rules.category;
  const choices = conditionChoices(mode, conditions);
  const chosen = RECORD_CONDITIONS.filter((condition) => conditions[condition] && choices[condition] === 'free');
  return [`400EE ${PICKUP_NAMES[pickup]}`, MODE_NAMES[mode], ...chosen.map((condition) => CONDITION_NAMES[condition])].join(' · ');
}
