// 画面の確かめ（look.mjs）が使う、見本のサーバーのポート。2つの写しから、同時に走らせられるように、写しの場所ごとに違う所から、
// 空いている組（続きの2つ）を探す（同じ所から探すと、同じ瞬間に始まった2つが、同じ組を選ぶ）。子のプロセスは、親が選んだ組を使う（LOOK_PORT）。
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';

const isFree = (port) =>
  new Promise((done) => {
    const server = createServer();
    server.once('error', () => done(false));
    server.listen(port, 'localhost', () => server.close(() => done(true)));
  });

let first = Number(process.env.LOOK_PORT);
if (!first) {
  first = 4300 + (createHash('sha256').update(import.meta.url).digest().readUInt16BE() % 400) * 2;
  while (!((await isFree(first)) && (await isFree(first + 1)))) first += 2;
}
process.env.LOOK_PORT = String(first);

/** 部品の見本と、枠の見本。 */
export const PORTS = { sample: first, frame: first + 1 };
