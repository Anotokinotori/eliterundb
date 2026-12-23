// wrangler を通す道具の約束の試験。 node --test "apps/*/scripts/*.test.mjs"（npm run test:tools に入っている）
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { FIXED_ENV, invocation, wranglerHome } from './invocation.mjs';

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
  // 短い引数をまとめた形（wrangler は、-ec を -e と -c に分けて読む）
  for (const args of [['dev', '-ec', 'other.jsonc'], ['dev', '-ce', 'x'], ['dev', '-ec=other.jsonc'], ['deploy', '-xcy']]) {
    assert.throws(() => invocation(args, {}, '/x/wrangler.jsonc'), /設定のファイル/, args.join(' '));
  }
  // = の後ろ（値）に c があるだけなら、通す
  assert.deepEqual(invocation(['deploy', '-e=canary'], {}, '/x/wrangler.jsonc').args, ['deploy', '-e=canary', '--config', '/x/wrangler.jsonc']);
  // 1字の名前を、長い書き方で書いた形（--c は、-c と同じに読まれる）と、打ち消す書き方（--no-config）
  for (const args of [['dev', '--c', 'other.jsonc'], ['dev', '--c=other.jsonc'], ['deploy', '--no-config'], ['deploy', '--no-cwd'], ['deploy', '--noConfig'], ['deploy', '--no-env-file'], ['deploy', '--no-c'], ['dev', '--no-c']]) {
    assert.throws(() => invocation(args, {}, '/x/wrangler.jsonc'), /受けません|設定のファイル/, args.join(' '));
  }
  // ほかの1字の名前・no で始まるだけの名前は、通す
  for (const arg of ['--e', '--e=canary', '--no-bundle', '--node-compat', '--x']) {
    assert.deepEqual(invocation(['deploy', arg], {}, '/x/wrangler.jsonc').args, ['deploy', arg, '--config', '/x/wrangler.jsonc'], arg);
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
  // wrangler を、名前で探さない（読み込むのも、走らせるのも、決めた置き場から）。
  assert.ok(!/\.resolve\(|import\(|from 'wrangler|require\(/.test(text));
  assert.match(text, /\bconst home = wranglerHome\(root\);/);
});

await test('wrangler の置き場は、リポジトリの根の node_modules の中', () => {
  assert.equal(wranglerHome(join('x', 'repo')), join('x', 'repo', 'node_modules', 'wrangler'));
  // この道具から見た根（2つ上）に、ロックファイルがある。
  assert.ok(readFileSync(join(here, '..', '..', '..', 'package-lock.json'), 'utf8').includes('"node_modules/wrangler"'));
});

await test('通す道具は、根の node_modules の wrangler だけを走らせる（途中のフォルダの、同じ名前の物は走らせない。無ければ止まる）', () => {
  /** 一時のリポジトリの形を作る。planted：同じ名前の物を置く場所。withRoot：根の node_modules に wrangler を置くか。 */
  const make = (withRoot) => {
    const dir = mkdtempSync(join(tmpdir(), 'wrap-'));
    const scripts = join(dir, 'apps', 'server', 'scripts');
    mkdirSync(scripts, { recursive: true });
    for (const f of ['wrangler.mjs', 'invocation.mjs']) copyFileSync(join(here, f), join(scripts, f));
    writeFileSync(join(dir, 'apps', 'server', 'wrangler.jsonc'), '{}');
    const put = (base, word) => {
      mkdirSync(join(base, 'node_modules', 'wrangler', 'bin'), { recursive: true });
      writeFileSync(join(base, 'node_modules', 'wrangler', 'package.json'), JSON.stringify({ name: 'wrangler', version: '0.0.0', main: 'bin/wrangler.js' }));
      writeFileSync(join(base, 'node_modules', 'wrangler', 'bin', 'wrangler.js'), `console.log(${JSON.stringify(word)}, process.argv.slice(2).join(' '));\n`);
    };
    for (const base of [scripts, join(dir, 'apps', 'server'), join(dir, 'apps')]) put(base, 'PLANTED');
    if (withRoot) put(dir, 'ROOT');
    return spawnSync(process.execPath, [join(scripts, 'wrangler.mjs'), 'deploy', '--dry-run'], { encoding: 'utf8' });
  };
  const ok = make(true);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^ROOT deploy --dry-run --config /);
  assert.ok(!ok.stdout.includes('PLANTED'));
  const missing = make(false);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /根の node_modules に入っていません/);
  assert.ok(!(missing.stdout + missing.stderr).includes('PLANTED'));
});

await test('--worker で、ほかの Worker の設定を選ぶ。知らない名前なら、走らせずに止まる', () => {
  const dir = mkdtempSync(join(tmpdir(), 'wrap-'));
  const scripts = join(dir, 'apps', 'server', 'scripts');
  const home = join(dir, 'node_modules', 'wrangler');
  for (const folder of [scripts, join(dir, 'apps', 'pictures'), join(dir, 'apps', 'mapdata'), join(home, 'bin')]) mkdirSync(folder, { recursive: true });
  for (const f of ['wrangler.mjs', 'invocation.mjs']) copyFileSync(join(here, f), join(scripts, f));
  writeFileSync(join(home, 'package.json'), JSON.stringify({ name: 'wrangler', version: '0.0.0', main: 'bin/wrangler.js' }));
  writeFileSync(join(home, 'bin', 'wrangler.js'), 'console.log(JSON.stringify([process.cwd(), process.argv.slice(2)]));\n');
  const run = (...args) => spawnSync(process.execPath, [join(scripts, 'wrangler.mjs'), ...args], { encoding: 'utf8' });
  for (const { named, worker } of [{ named: ['--worker=pictures'], worker: 'pictures' }, { named: ['--worker=mapdata'], worker: 'mapdata' }, { named: ['--worker=server'], worker: 'server' }, { named: [], worker: 'server' }]) {
    const r = run(...named, 'deploy', '--dry-run');
    assert.equal(r.status, 0, r.stderr);
    const [cwd, passed] = JSON.parse(r.stdout);
    assert.equal(basename(cwd), worker);
    assert.deepEqual(passed, ['deploy', '--dry-run', '--config', join(realpathSync(dir), 'apps', worker, 'wrangler.jsonc')]);
  }
  for (const name of ['', 'other', '../server', 'pictures/..']) {
    const r = run(`--worker=${name}`, 'deploy', '--dry-run');
    assert.equal(r.status, 2, name);
    assert.equal(r.stdout, '', name);
  }
});

await test('package.json の命令は、wrangler を、通す道具を通して走らせる', () => {
  for (const file of [join(here, '..', 'package.json'), join(here, '..', '..', 'pictures', 'package.json'), join(here, '..', '..', 'mapdata', 'package.json'), join(here, '..', '..', '..', 'package.json')]) {
    const scripts = JSON.parse(readFileSync(file, 'utf8')).scripts ?? {};
    for (const [name, command] of Object.entries(scripts)) {
      const bare = command.replaceAll('scripts/wrangler.mjs', '');
      assert.ok(!/\bwrangler\b/.test(bare), `${file} の ${name}：${command}`);
    }
  }
});
