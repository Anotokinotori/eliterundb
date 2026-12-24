/// <reference types="vitest/config" />
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { bundleGuard } from './scripts/bundle-guard.ts';
import { fonts } from './scripts/fonts.ts';

// 手元で動かすポートは、決まった番号にして、塞がっていたらずらさずに止める（DK-0029）。
// - Vite の既定（5173・4173）は、モックv3が使うので避ける（並べて見比べるため。DK-0016）。
// - ブラウザと Node が断る番号（4045・4190・5060・6000・6665〜6669・10080 など）は使わない（DK-0015）。
// - 待ち受けるのは、この PC の中だけ（host は既定の localhost のまま）。
// - 手元のサーバーがファイルとして返すのは、この画面のフォルダと、根の node_modules だけにする（既定は、リポジトリの全部）。
//   根の node_modules には、ほかのワークスペースへのリンクがあり、Vite は、リンクを辿る前の道で、返すかを決める。
//   サーバーのワークスペースと、秘密を置くファイル（wrangler の .dev.vars と、手元の状態）は、返さない。
//   deny を書くと、Vite の既定の一覧が置き換わるので、既定の分も書く（試験が、両方を見る。src/dev-server.test.ts）。
const VITE_DEFAULT_DENY = ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**'];
const DENY = [...VITE_DEFAULT_DENY, '.dev.vars', '.dev.vars.*', '**/.wrangler/**', '**/node_modules/@eliterundb/server/**'];

export default defineConfig({
  plugins: [react(), tailwindcss(), fonts(), bundleGuard()],
  // 別のスレッド（Worker）の束は、別に組み立てられて、上の部品が効かない。束の確かめだけを、こちらにも差し込む。
  worker: { plugins: () => [bundleGuard({ worker: true })] },
  server: { port: 5280, strictPort: true, fs: { strict: true, allow: ['.', '../../node_modules'], deny: DENY } },
  preview: { port: 4280, strictPort: true },
  // 手元のサーバーで、別のスレッド（Worker）が初めて読む部品を、先に束ねておく。あとから見つかると、Vite が束ね直して、
  // 画面を読み直す（画面の状態が消える。DK-0030）。
  optimizeDeps: { include: ['mediabunny'] },
  // 組み立てた束には、部品のライセンスの表示が残らない。束に入った部品の一覧とライセンスの文を、dist/.vite/license.md に書き出す。
  // 利用者にどう見せるかは、載せる道を作るときに決める（DK-0029）。
  // 小さいファイルを、data: の形で CSS や JavaScript に埋め込まない（Vite の既定は 4KB まで埋め込む）。応答のヘッダーが、
  // data: の書体と絵を止める（public/_headers。DK-0034・DK-0087）。
  build: { license: true, assetsInlineLimit: 0 },
  test: { include: ['src/**/*.test.{ts,tsx}', 'scripts/**/*.test.ts'] },
});
