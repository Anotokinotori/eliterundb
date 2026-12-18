import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// 試験は、Workers の実行環境（workerd）の中で、wrangler.jsonc のとおりの Worker を動かす（DK-0016・DK-0031）。
// Cloudflare のアカウントには触らない（手元の実行環境だけ）。試験は Worker の入口を直に呼ぶので、静的なファイル
// （画面を組み立てたもの）は通らず、無くても動く。
// この部品は、wrangler.jsonc の隣の、手元の秘密のファイル（`.dev.vars`。無ければ `.env`）の値も、実行環境の縛りに足す。
// 手元の値で、試験の結果が変わらないように、試験は、道に渡す縛りを、自分で作る（実行環境の縛りを、丸ごと渡さない。DK-0016）。
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: { include: ['src/**/*.test.ts'] },
});
