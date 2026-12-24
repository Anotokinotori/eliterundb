import type { Catalog, CharacterKey, CostDivision, Element } from '@eliterundb/domain';
import type { CSSProperties } from 'react';

/** 色の面を、何から取るか。element：その人の元素（既定）。plain：色を付けない。階級：公開記録のランキングだけ。 */
export type Tone = 'element' | 'plain' | CostDivision;

// 値は、規格（theme.css）が持つ。
const HUES: Readonly<Record<Element | CostDivision, string>> = {
  pyro: 'var(--color-pyro)',
  hydro: 'var(--color-hydro)',
  anemo: 'var(--color-anemo)',
  electro: 'var(--color-electro)',
  dendro: 'var(--color-dendro)',
  cryo: 'var(--color-cryo)',
  geo: 'var(--color-geo)',
  unlimited: 'var(--color-tier-unlimited)',
  high: 'var(--color-tier-high)',
  middle: 'var(--color-tier-middle)',
  low: 'var(--color-tier-low)',
};

/** 部品の --hue を決める style。 */
export const hue = (value: string) => ({ '--hue': value }) as CSSProperties;

export const elementHue = (element: Element | null | undefined) => (element ? HUES[element] : 'var(--color-no-element)');

export function toneHue(tone: Tone, catalog: Catalog, of: CharacterKey | null): string {
  if (tone === 'plain') return 'var(--color-wash)';
  return tone === 'element' ? elementHue(of && catalog.character(of)?.element) : HUES[tone];
}
