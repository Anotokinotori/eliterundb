#!/usr/bin/env node
// wrangler を、このリポジトリの Worker の設定（wrangler.jsonc）で走らせる（DK-0031）。
//
//   node scripts/wrangler.mjs [--worker=<名前>] <wrangler の命令と引数>
//
// package.json の dev・build から使う。手で走らせるときも、これを通す。
// - `--worker` は、いちばん前に書く。省けば、本体（server）。画像の置き場所は、pictures（DK-0103）。設定は、apps/<名前>/ の下のもの。
// - 設定のファイルを、いつも名指しする。名指しが無いと、wrangler は deploy の前に枠組みを探す処理を走らせ、その処理は、
//   設定の send_metrics を見ずに、使い方の情報を Cloudflare へ送る（wrangler 4.169.1 で確かめた。4.171.0 も、その所のコードは同じ）。
// - 使い方の情報を送らない（WRANGLER_SEND_METRICS）。設定の send_metrics と同じ向きで、設定を見ない処理の分も止める。
// - wrangler が落ちたときの、出力とエラーの中身を、Cloudflare へ送らない（WRANGLER_SEND_ERROR_REPORTS）。
// - 手元で動かすときに、調べる口（/cdn-cgi/local/explorer/ の下）を開かない（X_LOCAL_EXPLORER・X_LOCAL_OBSERVABILITY）。
// - 手元で動かすときに、要求の場所の情報（request.cf）を Cloudflare から取ってこない（CLOUDFLARE_CF_FETCH_ENABLED）。
//   Worker は、決まった仮の値を受け取る。
// - dev は、設定のポートが塞がっていたら、始めずに止める。wrangler は、塞がっていても「Ready」と出す（4.169.1 では、
//   実行環境が落ちては立ち上がるのを繰り返した。4.171.0 では、2つめの実行環境も、同じポートで待ち受けた。どちらも Windows で見た）。
// - 走らせる wrangler は、リポジトリの根の node_modules に入れた物だけ（ロックファイルのとおりに入れた所）。
//   名前で探さない。そこに無ければ、走らせずに止まる。
// Cloudflare のアカウントに触る命令（deploy・login など）も、そのまま通る。止める役は、ここには持たせていない。
// 引数と環境変数を決めるのは、同じフォルダの invocation.mjs（試験が、上の約束を守る）。
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { invocation, wranglerHome } from './invocation.mjs';

/** このリポジトリの Worker（apps/ の下のフォルダの名前）。 */
const WORKERS = ['server', 'pictures', 'mapdata'];

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const named = /^--worker=(.*)$/.exec(process.argv[2] ?? '');
const worker = named ? named[1] : 'server';
if (!WORKERS.includes(worker)) {
  console.error(`--worker に書けるのは、${WORKERS.join('・')} だけです。`);
  process.exit(2);
}
const app = join(root, 'apps', worker);
const config = join(app, 'wrangler.jsonc');
const home = wranglerHome(root);
const bin = join(home, 'bin', 'wrangler.js');
if (!existsSync(join(home, 'package.json')) || !existsSync(bin)) {
  console.error('wrangler が、リポジトリの根の node_modules に入っていません。部品を入れてから（npm ci）、やり直してください。');
  process.exit(1);
}
const args = process.argv.slice(named ? 3 : 2);
let run;
try {
  run = invocation(args, process.env, config);
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(2);
}

if (args[0] === 'dev') {
  // 場所を名指しして読み込む（名前では探さない）。
  const { unstable_readConfig } = createRequire(import.meta.url)(home);
  const port = unstable_readConfig({ config }, { hideWarnings: true }).dev.port;
  if (!port) {
    console.error(`${config} の dev.port が書かれていません。手元で動かすポートは、決まった番号にします（DK-0029）。`);
    process.exit(1);
  }
  // localhost は、この PC では IPv4 と IPv6 の両方を指し、実行環境は両方で待ち受ける。どちらかが塞がっていたら止める。
  for (const host of ['127.0.0.1', '::1']) {
    const problem = await tryListen(port, host);
    if (problem) {
      console.error(`ポート ${port}（${host}）が使えません（${problem}）。使っているものを止めてから、やり直してください。`);
      process.exit(1);
    }
  }
}

const r = spawnSync(process.execPath, [bin, ...run.args], {
  cwd: app,
  stdio: 'inherit',
  env: run.env,
});
if (r.error) {
  console.error(`wrangler を走らせられませんでした（${r.error.message}）。`);
  process.exit(1);
}
process.exit(r.status ?? 1);

/** そのアドレスとポートで待ち受けられるかを試す。使えないときは、その理由を返す（IPv6 の無い PC の ::1 は、問題にしない）。 */
function tryListen(port, host) {
  return new Promise((resolve) => {
    const s = createServer();
    s.once('error', (e) => resolve(e.code === 'EADDRNOTAVAIL' || e.code === 'EAFNOSUPPORT' ? null : (e.code ?? e.message)));
    s.listen({ port, host, exclusive: true }, () => s.close(() => resolve(null)));
  });
}
