import { cloudflareTest } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// 試験は、Workers の実行環境（workerd）の中で、wrangler.jsonc のとおりの Worker を動かす（DK-0016・DK-0031）。
// Cloudflare のアカウントには触らない（手元の実行環境だけ）。試験は Worker の入口を直に呼ぶので、静的なファイル
// （画面を組み立てたもの）は通らず、無くても動く。
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: './wrangler.jsonc' } })],
  test: { include: ['src/**/*.test.ts'] },
});
