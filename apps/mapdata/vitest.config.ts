import { defineConfig } from 'vitest/config';

// 作る流れの試験（make.test.ts）は、画像を、本物の部品で何度も直すので、混んだ PC では、1本に数秒かかる。
export default defineConfig({ test: { include: ['src/**/*.test.ts'], testTimeout: 60_000 } });
