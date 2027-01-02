// API の約束事（DK-0064）。サーバー（apps/server）と、画面（apps/web）が、同じ名前・同じ読み方を使う。
//
// ここにあるのは、通信にも、保存にも触れない、決まった値と、純粋な関数だけ。
export * from './account.ts';
export * from './admin-actions.ts';
export * from './decline.ts';
export * from './device.ts';
export * from './entrance.ts';
export * from './features.ts';
export * from './login.ts';
export * from './notice.ts';
export * from './refusals.ts';
export * from './reply.ts';
