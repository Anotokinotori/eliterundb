// wrangler を通す道具の約束の試験。 node --test "apps/*/scripts/*.test.mjs"（npm run test:tools に入っている）
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXED_ENV, invocation } from './invocation.mjs';

const here = dirname(fileURLToPath(import.meta.url));

await test('設定のファイルを、いつも名指しする', () => {
  for (const args of [['deploy', '--dry-run'], ['dev'], ['deploy', 'dist/index.js', '--no-bundle', '--var', 'COMMIT:x'], []]) {
    const r = invocation(args, {}, '/x/wrangler.jsonc');
    assert.deepEqual(r.args, [...args, '--config', '/x/wrangler.jsonc']);
  }
});

await test('別の設定を名指しする引数は、受けない', () => {
  for (const args of [['deploy', '--config', 'other.jsonc'], ['deploy', '--config=other.jsonc'], ['dev', '-c', 'other.jsonc'], ['dev', '-c=other.jsonc']]) {
    assert.throws(() => invocation(args, {}, '/x/wrangler.jsonc'), /設定のファイル/, args.join(' '));
  }
});

await test('別の場所で動かす引数・環境変数をファイルから足す引数は、受けない（別の書き方でも）', () => {
  for (const args of [['deploy', '--cwd', '/tmp'], ['deploy', '--cwd=/tmp'], ['deploy', '--env-file', 'x.env'], ['deploy', '--env-file=x.env'], ['deploy', '--envFile', 'x.env'], ['deploy', '--env_file=x.env'], ['deploy', '--Config', 'x']]) {
    assert.throws(() => invocation(args, {}, '/x/wrangler.jsonc'), /動かす場所・環境変数のファイル/, args.join(' '));
  }
  // 名前が似ているだけの引数・引数の値は、通す
  for (const args of [['deploy', '--env', 'x'], ['deploy', '-e', 'x'], ['deploy', '--var', 'cwd:1'], ['deploy', '--compatibility-date', '2026-01-01'], ['deploy', 'config'], ['dev', '--configured'], ['deploy', '-']]) {
    assert.deepEqual(invocation(args, {}, '/x/wrangler.jsonc').args, [...args, '--config', '/x/wrangler.jsonc'], args.join(' '));
  }
});

await test('Cloudflare へ余分なものを送らない・手元の調べる口を開かない（今の環境変数が逆を言っていても）', () => {
  const names = ['WRANGLER_SEND_METRICS', 'WRANGLER_SEND_ERROR_REPORTS', 'CLOUDFLARE_CF_FETCH_ENABLED', 'X_LOCAL_EXPLORER', 'X_LOCAL_OBSERVABILITY'];
  assert.deepEqual(Object.keys(FIXED_ENV).sort(), [...names].sort());
  const r = invocation(['dev'], { PATH: '/bin', ...Object.fromEntries(names.map((n) => [n, 'true'])) }, '/x/wrangler.jsonc');
  for (const n of names) assert.equal(r.env[n], 'false', n);
  assert.equal(r.env.PATH, '/bin');
});

await test('通す道具は、決めた引数と環境変数で wrangler を走らせる（決める関数を通している）', () => {
  const text = readFileSync(join(here, 'wrangler.mjs'), 'utf8');
  assert.match(text, /\brun = invocation\(args, process\.env, config\);/);
  assert.match(text, /spawnSync\(process\.execPath, \[bin, \.\.\.run\.args\], \{/);
  assert.match(text, /env: run\.env,/);
  // ほかの走らせ方（引数や環境変数を、ここで組み立て直す形）が残っていない。
  assert.equal(text.match(/spawnSync\(/g).length, 1);
  assert.ok(!/WRANGLER_SEND_METRICS:|'--config'/.test(text));
});

await test('package.json の命令は、wrangler を、通す道具を通して走らせる', () => {
  for (const file of [join(here, '..', 'package.json'), join(here, '..', '..', '..', 'package.json')]) {
    const scripts = JSON.parse(readFileSync(file, 'utf8')).scripts ?? {};
    for (const [name, command] of Object.entries(scripts)) {
      const bare = command.replaceAll('scripts/wrangler.mjs', '');
      assert.ok(!/\bwrangler\b/.test(bare), `${file} の ${name}：${command}`);
    }
  }
});
