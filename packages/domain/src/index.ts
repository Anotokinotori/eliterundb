// 共通のデータの約束事（DK-0035〜DK-0051・DK-0099・DK-0100・DK-0110〜DK-0112・DK-0170・DK-0207〜DK-0209）。画面・サーバー・AIとの接続（MCP）が、同じ形・同じ計算を使う。
//
// 外から来たデータ（端末からサーバーへ・サーバーから端末へ・AIの下書き・取り込んだファイル）は、ここの `…Schema` の `parse` を
// 通してから使う。通ったものだけが、ここの型になる。
export * from './format.ts';
export * from './id.ts';
export * from './time.ts';
export * from './basis.ts';
export * from './map.ts';
export * from './mapData.ts';
export * from './enemyKinds.ts';
export * from './route.ts';
export * from './routeEdit.ts';
export * from './routeHistory.ts';
export * from './routeTies.ts';
export * from './game.ts';
export * from './build.ts';
export * from './roster.ts';
export * from './score.ts';
export * from './wish.ts';
export * from './tsurumi.ts';
export * from './run.ts';
export * from './compute.ts';
export * from './best.ts';
export * from './category.ts';
export * from './cost.ts';
export * from './catalog.ts';
export * from './catalogVersion.ts';
export * from './neighbor.ts';
export * from './pictures.ts';
export * from './gameName.ts';
export * from './video.ts';
export * from './source.ts';
export * from './record.ts';
export * from './recordParts.ts';
export * from './ranking.ts';
export * from './trend.ts';
export * from './publicRoute.ts';
export * from './reference.ts';
export * from './name.ts';
export { labelSchema } from './text.ts';
export * from './firstTimes.ts';
export * from './forAi.ts';
export * from './address.ts';
export * from './pages.ts';
