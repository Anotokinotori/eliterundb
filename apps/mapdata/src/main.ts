// 地図のデータの置き場所に載せるもの（dist）を作る命令（DK-0114）。
//
//   node src/main.ts --site <サイトの出どころ> [--first] [--republish] [--again <部品>] [--out <作る所>] [--work <取った画像を置く所>]
//
// - `--first`：置き場所に、まだ何も載せていないとき（一覧が無い）だけ付ける。
// - `--republish`：中身が同じでも、載せ直す。前の回に、載せたものが、置き場所でそろわなかったとき、もう1度載せて、見るために付ける。
//   取り直しは、しない。前の版と比べる確かめは、ふだんどおり。置き場所にあるものが、一覧と違えば（無ければ）、その名前を言って、済まない。
// - `--again`：載せてある部品が、おかしいとき（ほかの絵が載っている・一覧にあるのに、無い）と、公式の大きな変わりを、確かめが止めたが、
//   人が公式の地図を見て、合っていると分かったときに、その部品を、公式から取り直す。前のものと比べる確かめは、しない。いくつでも付けられる。
//   部品の名前：`tiles-<地図>`・`floors-<地図>`・`warps-<地図>`（地図は、公式の番号）・`enemies`。
// - `--out`：作る所。省けば、dist。手元で確かめるときは、このリポジトリの外を指す（公式の絵を、写しの中に置かない）。
// - `--work`：公式から取った画像を、置いておく所。省けば、OS の一時の場所。途中で落ちたら、続きから。載せ終えて、次に、載せ直すものが無いと
//   分かったときに、道具が消す。
// - 出すのは、数と、部品の名前だけ（サイトの住所は、出さない。載せる先の名前は、記録に残さない。DK-0032）。
// - GitHub Actions の中では、次の段が読む値も書く：`state`（stopped・same・changed。載せるのは、changed のときだけ）と、数を3つ。
//   数の `…_mark` は、中身の印（数が同じでも、中身が替わったことが分かる）。知らせるかは、tools/deploy/weekly.mjs が決める。
//   `failed`：作れなくて、前のままにした部品。`waiting`：人が片付けるまで、毎回数えるもの（公式から消えた地図・公式の区分が外れた敵の種類）。
//   `news`：その回だけのこと（公式に増えた地図と、敵の種類について、はじめて分かったこと。kinds.ts）。
// - 終了コード：0＝最後まで済んだ（前のままの部品があっても）。1＝済まなかった（載せない。全部が、前の版のまま）。
import { neighborOriginOf } from '@eliterundb/domain';
import { appendFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { make } from './make.ts';
import { markOf, oneLine } from './print.ts';

const here = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));
const say = (line: string): void => console.log(oneLine(line));
/** 見出しと、その下の行。 */
const sayAll = (title: string, lines: readonly string[]): void => [title, ...lines.map((line) => `- ${line}`)].forEach(say);

try {
  const { values } = parseArgs({
    options: { site: { type: 'string' }, first: { type: 'boolean', default: false }, republish: { type: 'boolean', default: false }, again: { type: 'string', multiple: true, default: [] }, out: { type: 'string', default: here('dist') }, work: { type: 'string', default: join(tmpdir(), 'eliterundb-mapdata') } },
  });
  if (values.site === undefined) throw new Error('--site に、サイトの出どころを書きます。');
  const store = neighborOriginOf(new URL(values.site).hostname, 'mapdata');
  if (store === null) throw new Error('置き場所の住所が、分かりません（サイトの住所の形が違うか、置き場所のアカウントの名前が、まだ決まっていない）。');
  const { state, made, added, gone, failed, dropped, told } = await make({
    site: values.site,
    store,
    first: values.first,
    again: values.again,
    republish: values.republish,
    out: resolve(values.out),
    work: resolve(values.work),
    headers: readFileSync(here('_headers'), 'utf8'),
    config: readFileSync(here('wrangler.jsonc'), 'utf8'),
    get: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    say,
  });
  say({ stopped: '地図の配信を止めているので、何もしていません。', same: '載せ直すものは、ありません。', changed: `載せ直すものが、出来ました（中身が変わった部品：${made.join('・') || 'なし'}）。` }[state]);
  if (added.length > 0) say(`公式に増えたので、足した地図：${added.join('・')}`);
  if (gone.length > 0) say(`公式から消えた地図（前のまま、残してあります）：${gone.join('・')}`);
  if (dropped.length > 0) say(`公式の区分が外れた敵の種類（前の区分のまま、扱っています）：${dropped.join('・')}`);
  if (told.length > 0) sayAll(`敵の種類について、はじめて分かったこと（${told.length}）：`, told);
  if (failed.length > 0) sayAll(`作れなくて、前のままにした部品（${failed.length}。次の回で、また作ります）：`, failed);
  const waiting = [...gone.map((map) => `地図 ${map}`), ...dropped.map((kind) => `種類 ${kind}`)];
  // 訳（「：」の後ろ）には、週ごとに変わる数が入るので、印は、部品の名前だけから作る。
  const parts = failed.map((line) => line.replace(/：.*$/s, ''));
  const output = { state, failed: failed.length, failed_mark: markOf(parts), waiting: waiting.length, waiting_mark: markOf(waiting), news: added.length + told.length };
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, Object.entries(output).map(([name, value]) => `${name}=${value}\n`).join(''));
} catch (error) {
  console.error(oneLine(error instanceof Error ? error.message : '済みませんでした。'));
  process.exitCode = 1;
}
