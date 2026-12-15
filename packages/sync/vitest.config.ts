import { defineConfig } from 'vitest/config';

// 試験は、Node.js の上で走らせる。この部品は、ブラウザと Workers の両方で使うので、どちらかにしか無い物を使わない（DK-0035）。
export default defineConfig({
  test: { include: ['src/**/*.test.ts'] },
});
