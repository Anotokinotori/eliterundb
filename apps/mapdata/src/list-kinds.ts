// 公式の区分が付いていない、敵の種類を並べる命令（DK-0117）。追加の分類の案を、直すとき（リリースのあとも、頼まれたときだけ）に、使う。
//
//   npm run kinds --workspace=@eliterundb/mapdata
//
// 出すのは：まだ調べていない種類・調べて残した種類（番号・名前・印の数・地図・絵の場所）と、案と公式の今が合わない種類（名前が変わった・
// 公式が、違う区分を付けた・公式から消えた）。公式の地図のデータだけを読む（20 に届かない要求。何も書かない・どこにも送らない）。
import { ENEMY_PROPOSALS } from '@eliterundb/domain/enemyProposals';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { listKinds } from './kinds.ts';
import { openOfficial } from './official.ts';
import { oneLine } from './print.ts';

try {
  const official = openOfficial({ get: (url, init) => fetch(url, init), sleep: (ms) => new Promise((done) => setTimeout(done, ms)), work: join(tmpdir(), 'eliterundb-mapdata') });
  for (const line of await listKinds(official, ENEMY_PROPOSALS)) console.log(oneLine(line));
} catch (error) {
  console.error(oneLine(error instanceof Error ? error.message : '済みませんでした。'));
  process.exitCode = 1;
}
