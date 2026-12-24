// 画像の置き場所に載せるもの（dist）を作る命令（DK-0105）。
//
//   node src/main.ts --site <サイトの出どころ> [--first] [--republish] [--again <絵の名前>] [--out <作る所>]
//
// - `--first`：置き場所に、まだ何も載せていないとき（一覧が無い）だけ付ける。
// - `--republish`：中身が同じでも、載せ直す。前の回に、載せたものが、置き場所でそろわなかったとき、もう1度載せて、見るために付ける。
//   取り直しは、しない。置き場所にあるものが、一覧と違えば（無ければ）、その名前を言って、済まない。
// - `--again`：載せてある絵が、おかしいとき（代わりの絵が載っている・一覧にあるのに、無い）に、取得元から取り直す。いくつでも付けられる。
//   取り直せなければ、その絵は落ちる（画面には、絵の無い形で出る。次の回で、また取る）。
// - `--out`：作る所。省けば、dist。手元で確かめるときは、このリポジトリの外を指す（公式の絵を、写しの中に置かない）。
// - 出すのは、数と、絵の名前だけ（サイトの住所は、出さない。載せる先の名前は、記録に残さない。DK-0032）。
// - GitHub Actions の中では、次の段が読む値も書く：`state`（stopped・same・changed。載せるのは、changed のときだけ）と、`failed`・`failed_mark`
//   （絵が無いままになった名前の数と、その中身の印。取得元に無いものと、取れなかったもの）。知らせるかは、tools/deploy/weekly.mjs が決める。
// - 終了コード：0＝最後まで済んだ（取れなかった絵があっても）。1＝済まなかった（載せない。前の版のまま）。
import { appendFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { neighborOriginOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { make } from './make.ts';
import { markOf, oneLine } from './print.ts';
import { shrink } from './shrink.ts';

const here = (path: string): string => fileURLToPath(new URL(`../${path}`, import.meta.url));
const say = (line: string): void => console.log(oneLine(line));

try {
  const { values } = parseArgs({ options: { site: { type: 'string' }, first: { type: 'boolean', default: false }, republish: { type: 'boolean', default: false }, again: { type: 'string', multiple: true, default: [] }, out: { type: 'string', default: here('dist') } } });
  if (values.site === undefined) throw new Error('--site に、サイトの出どころを書きます。');
  const store = neighborOriginOf(new URL(values.site).hostname, 'pictures');
  if (store === null) throw new Error('置き場所の住所が、分かりません（サイトの住所の形が違うか、置き場所のアカウントの名前が、まだ決まっていない）。');
  const { state, made, dropped, absent, failed } = await make({
    site: values.site,
    store,
    first: values.first,
    base: CATALOG_BASE.map(({ icon }) => icon),
    again: values.again,
    republish: values.republish,
    out: resolve(values.out),
    headers: readFileSync(here('_headers'), 'utf8'),
    config: readFileSync(here('wrangler.jsonc'), 'utf8'),
    shrink,
    get: (url, init) => fetch(url, init),
    sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
    say,
  });
  say({ stopped: '画像の配信を止めているので、何もしていません。', same: '載せ直すものは、ありません。', changed: `載せ直すものが、出来ました（作った画像 ${made}・落とした画像 ${dropped}）。` }[state]);
  if (absent.length > 0) say(`取得元に、無い絵（${absent.length}）：${absent.join('・')}`);
  if (failed.length > 0) say(`取れなかった絵（${failed.length}。次の回で、また取ります）：${failed.join('・')}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `state=${state}\nfailed=${absent.length + failed.length}\nfailed_mark=${markOf([...absent, ...failed])}\n`);
} catch (error) {
  console.error(oneLine(error instanceof Error ? error.message : '済みませんでした。'));
  process.exitCode = 1;
}
