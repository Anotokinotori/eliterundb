// 画面ごとの束（DK-0141）。画面を作ったら、その行を、`() => import('./….tsx').then((m) => m.…)` に替える。
import { PAGE_KEYS, type PageKey } from '@eliterundb/domain';
import type { Screens, SheetParts } from '../navigation/site.tsx';

/** まだ作られていない画面。 */
export const place = () => import('./place.tsx').then((m) => m.Place);

const MADE: Partial<Screens> = {
  enter: () => import('./enter/enter.tsx').then((m) => m.Enter),
  account: () => import('./account/account.tsx').then((m) => m.Account),
  adminQueue: () => import('./admin/queue.tsx').then((m) => m.Queue),
};

/** 重ねて開く入れ物の、中身の束（DK-0150）。名前は、住所の表（packages/domain の pages.ts の SHEETS）と同じ。 */
export const SHEET_PARTS: SheetParts = {};

export const SCREENS = Object.fromEntries(PAGE_KEYS.map((page) => [page, MADE[page] ?? place])) as Record<PageKey, Screens[PageKey]>;
