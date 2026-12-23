import type { KeyboardEvent } from 'react';
import { isComposing } from './keys.ts';

/** 品の、置かれた所。 */
export type Place = { left: number; top: number; width: number };

/** 段の上端の、ずれとみなさない幅（px）。 */
const SAME = 1;
const middle = ({ left, width }: Place) => left + width / 2;

/**
 * 矢印・Home・End で、次に移る品（DK-0111）。何も無ければ undefined。
 * 列の数を持たず、いま置かれている所から決める：幅が変わっても、まとまりの境目でも、短い段でも、見えているとおりに動く。
 * - 上下は、隣の段の、左右がいちばん近い品。左右は、並びの前後（段の端では、次の段に続く）。1列の並びでは、左右は動かない。
 */
export function nextAt(event: KeyboardEvent, at: number, places: readonly Place[], oneColumn = false): number | undefined {
  const here = places[at];
  if (!here || isComposing(event)) return undefined;
  const { key } = event;
  const within = (i: number) => (i >= 0 && i < places.length ? i : undefined);
  if (key === 'Home') return 0;
  if (key === 'End') return places.length - 1;
  if (key === 'ArrowLeft') return oneColumn ? undefined : within(at - 1);
  if (key === 'ArrowRight') return oneColumn ? undefined : within(at + 1);
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return undefined;
  const step = key === 'ArrowUp' ? -1 : 1;
  let best: number | undefined;
  let row: number | undefined;
  for (let i = at + step; ; i += step) {
    const place = places[i];
    if (!place) return best;
    if (Math.abs(place.top - here.top) <= SAME) continue;
    row ??= place.top;
    if (Math.abs(place.top - row) > SAME) return best;
    const far = (n: number) => Math.abs(middle(places[n] ?? here) - middle(here));
    if (best === undefined || far(i) < far(best)) best = i;
  }
}
