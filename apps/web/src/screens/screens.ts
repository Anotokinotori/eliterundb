// 画面ごとの束（DK-0141）。画面を作ったら、その行を、`() => import('./….tsx').then((m) => m.…)` に替える。
import { PAGE_KEYS, type PageKey } from '@eliterundb/domain';
import type { Screens, SheetParts, Shells } from '../navigation/site.tsx';

/** まだ作られていない画面。 */
export const place = () => import('./place.tsx').then((m) => m.Place);

const MADE: Partial<Screens> = {
  enter: () => import('./enter/enter.tsx').then((m) => m.Enter),
  account: () => import('./account/account.tsx').then((m) => m.Account),
  huntRoutes: () => import('./routes/own.tsx').then((m) => m.OwnRoutes),
  huntRouteNew: () => import('./routes/edit.tsx').then((m) => m.EditRoute),
  huntRouteEdit: () => import('./routes/edit.tsx').then((m) => m.EditRoute),
  adminQueue: () => import('./admin/queue.tsx').then((m) => m.Queue),
  adminRecords: () => import('./admin/record-desk.tsx').then((m) => m.Records),
  adminOps: () => import('./admin/ops.tsx').then((m) => m.Ops),
};

/**
 * 画面が替わっても残る、外側（地図と板。DK-0200）の束。名前は、住所の表の `shell` と同じ。外側が同じ画面を、はじめて作るときに、
 * `workspace/workspace.tsx` の `Workspace` を使う1つを書いて、ここに1行足す。
 */
export const SHELLS: Shells = {
  ownRoutes: () => import('./routes/place.tsx').then((m) => m.OwnRoutesPlace),
};

/** 重ねて開く入れ物の、中身の束（DK-0150）。名前は、住所の表（packages/domain の pages.ts の SHEETS）と同じ。 */
export const SHEET_PARTS: SheetParts = {};

export const SCREENS = Object.fromEntries(PAGE_KEYS.map((page) => [page, MADE[page] ?? place])) as Record<PageKey, Screens[PageKey]>;
