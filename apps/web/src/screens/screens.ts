// 画面ごとの束（DK-0137）。画面を作ったら、その行を、`() => import('./….tsx').then((m) => m.…)` に替える。
import { PAGE_KEYS, type PageKey } from '@eliterundb/domain';
import type { Screens } from '../navigation/site.tsx';

const place = () => import('./place.tsx').then((m) => m.Place);

const MADE: Partial<Screens> = {};

export const SCREENS = Object.fromEntries(PAGE_KEYS.map((page) => [page, MADE[page] ?? place])) as Record<PageKey, Screens[PageKey]>;
