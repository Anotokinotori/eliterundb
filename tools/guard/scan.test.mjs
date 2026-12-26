// tools/guard/scan.mjs の試験。 node --test "tools/guard/*.test.mjs"
// このファイル自身も確かめの対象なので、見つかる形の文字列は、その場で組み立てる。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdtempSync, mkdirSync, realpathSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, parse } from 'node:path';
import { fileURLToPath } from 'node:url';

const scan = join(dirname(fileURLToPath(import.meta.url)), 'scan.mjs');
const OK_ADDR = ['1234567+someone', 'users.noreply.github.com'].join('@');
const REAL_ADDR = ['taro.yamada', 'real-mail.jp'].join('@');
const WIN_HOME = 'C:' + '\\Users\\' + 'taroy';
const ZERO = '0'.repeat(40);
const emptyConfig = join(mkdtempSync(join(tmpdir(), 'guard-cfg-')), 'gitconfig');
writeFileSync(emptyConfig, '');

// 走らせるマシンによっては、試しの場所より上のフォルダに、本物の一覧がある。どこで走らせても同じ結果になるように、その一覧だけを、
// 呼ぶ道具に、無いものとして見せる（道具の側には、一覧を見なくする口を作らない）。
const outside = [];
for (let dir = realpathSync(tmpdir()); ; dir = dirname(dir)) {
  const file = join(dir, '.local', 'guard', 'private-terms.txt');
  if (existsSync(file)) outside.push(file);
  if (dirname(dir) === dir) break;
}
/** 呼ぶ道具に渡す引数。shown：あるものとして見せる一覧（場所と中身）。試しの場所より上へは、本当に書かないで済む。 */
const lists = (shown = {}) => {
  if (!outside.length && !Object.keys(shown).length) return [];
  const code = `import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const hidden = new Set(${JSON.stringify(outside)});
const shown = new Map(Object.entries(${JSON.stringify(shown)}));
const { existsSync, readFileSync } = fs;
fs.existsSync = (path) => shown.has(path) || (!hidden.has(path) && existsSync(path));
fs.readFileSync = (path, ...rest) => (shown.has(path) ? Buffer.from(shown.get(path)) : readFileSync(path, ...rest));
syncBuiltinESMExports();`;
  return ['--import', `data:text/javascript,${encodeURIComponent(code)}`];
};

function env(extra = {}) {
  return {
    ...process.env,
    CI: '1', // この PC の利用者名は、試験では見ない
    CLAUDE_CODE_REMOTE: '', // クラウドの作業の場所で走らせても、同じ結果にする
    GIT_CONFIG_GLOBAL: emptyConfig,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'dev',
    GIT_AUTHOR_EMAIL: OK_ADDR,
    GIT_COMMITTER_NAME: 'dev',
    GIT_COMMITTER_EMAIL: OK_ADDR,
    ...extra,
  };
}

function repo(at) {
  const dir = at ?? mkdtempSync(join(tmpdir(), 'guard-'));
  mkdirSync(dir, { recursive: true });
  const g = (args, e) => execFileSync('git', args, { cwd: dir, env: env(e), encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const tryGit = (args, e) => spawnSync('git', args, { cwd: dir, env: env(e), encoding: 'utf8' });
  g(['init', '-q', '-b', 'main']);
  const commit = (files, message = 'change', e) => {
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      if (content === null) rmSync(join(dir, path));
      else writeFileSync(join(dir, path), content);
    }
    g(['add', '-A', '-f'], e);
    g(['commit', '-q', '--no-verify', '-m', message], e);
    return g(['rev-parse', 'HEAD']).trim();
  };
  const run = (args, input, e, shown) => spawnSync('node', [...lists(shown), scan, ...args], { cwd: dir, env: env(e), encoding: 'utf8', input });
  /** 送り先（中身の無いリポジトリ）を作って、origin にする。 */
  const remote = () => {
    const url = mkdtempSync(join(tmpdir(), 'guard-remote-'));
    execFileSync('git', ['init', '-q', '--bare', '-b', 'main', url], { env: env() });
    g(['remote', 'add', 'origin', url]);
    return url;
  };
  return { dir, g, tryGit, commit, run, remote };
}

function passes(r) {
  assert.equal(r.status, 0, r.stdout + r.stderr);
}

function fails(r, kind, secret) {
  assert.equal(r.status, 1, r.stdout + r.stderr);
  if (kind) assert.match(r.stderr, kind);
  if (secret) assert.ok(!(r.stdout + r.stderr).includes(secret), '見つけた値を出力してはいけない');
}

/** 1つのファイルに書いた中身が、止まる・通ることを確かめる。 */
function scanOne(content, path = 'a.md') {
  const r = repo();
  r.commit({ [path]: content });
  return r.run(['--all']);
}

test('問題の無い履歴は通る', () => {
  passes(
    scanOne(
      [
        'icon@2x.png',
        'photo@3x.heic',
        'pkg@1.2.3',
        'tool@1.0.0-beta.rc',
        'someone@example.com',
        'git@github.com:owner/repo.git',
        'git@gitlab.com:owner/repo.git',
        'Co-Authored-By: x <noreply@anthropic.com>',
        'C:\\Users\\<you>\\app',
        '/Users/username/app',
        'https://example.org/c/users/42',
        'CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}',
        'CLOUDFLARE_API_' + 'TOKEN=your-api-token-here-0000',
        'const tokenStorageKey = "erd2.session.token.v1";',
        'const passwordMinLength = MIN_PASSWORD_LENGTH_V2;',
        'const csrfToken = base64UrlEncodeBytes16(bytes);',
        'tokenEndpoint: "/api/oauth2/token/refresh2",',
        '"js-tokens": "^4.0.0",',
        'https://www.some-name.workers.dev/ と pictures.<name>.workers.dev と {account}.workers.dev',
      ].join('\n'),
    ),
  );
  passes(scanOne('KEY=', '.env.example'));
});

test('Author が本物のアドレスだと止まり、値は出さない', () => {
  const r = repo();
  r.commit({ 'a.md': 'x' }, 'm', { GIT_AUTHOR_EMAIL: REAL_ADDR });
  fails(r.run(['--all']), /Author のアドレス/, REAL_ADDR);
});

test('Committer が本物のアドレスだと止まる', () => {
  const r = repo();
  r.commit({ 'a.md': 'x' }, 'm', { GIT_COMMITTER_EMAIL: REAL_ADDR });
  fails(r.run(['--all']), /Committer のアドレス/, REAL_ADDR);
});

test('メッセージの中のアドレスで止まる', () => {
  const r = repo();
  r.commit({ 'a.md': 'x' }, `fix\n\nReported-by: ${REAL_ADDR}`);
  fails(r.run(['--all']), /メッセージに メールアドレス/, REAL_ADDR);
});

test('途中のコミットで入れて、あとで消した秘密も見つける', () => {
  const r = repo();
  const token = 'gh' + 'p_' + 'A1b2'.repeat(10);
  const first = r.commit({ 'a.md': 'x' });
  r.commit({ 'conf.txt': `token ${token}` });
  const last = r.commit({ 'conf.txt': null, 'b.md': 'y' });
  fails(r.run(['--all']), /GitHub のトークン/, token);
  fails(r.run(['--range', `${first}..${last}`]), /GitHub のトークン/, token);
});

test('利用者の名前が入るフォルダの場所で止まる（書き換えた形も）', () => {
  const kind = /手元のフォルダの場所/;
  fails(scanOne('see ' + WIN_HOME + '\\Documents\\x.txt'), kind);
  fails(scanOne('cd ' + '/c/' + 'Users/' + 'taroy' + '/proj', 'a.sh'), kind);
  fails(scanOne('open ' + 'file:///c%3A/' + 'Users/' + 'taroy' + '/proj'), kind);
  fails(scanOne('"cwd": "' + 'C:' + '\\\\\\\\Users\\\\\\\\' + 'taroy' + '\\\\\\\\proj"', 'a.json'), kind);
  fails(scanOne('at ' + '\\\\DESKTOP-1\\' + 'Users\\' + 'taroy' + '\\x'), kind);
});

test('アドレスの、すり抜けやすい書き方でも止まる', () => {
  const kind = /メールアドレス/;
  const [local, domain] = REAL_ADDR.split('@');
  fails(scanOne(`contact ${local}＠${domain}`), kind, REAL_ADDR); // 全角
  fails(scanOne(`contact ${local}%40${domain}`), kind, REAL_ADDR);
  fails(scanOne(`contact ${local}&#64;${domain}`), kind, REAL_ADDR);
  const named = scanOne('x', `notes/${REAL_ADDR}.md`); // ファイルの名前
  fails(named, /ファイルの名前（[0-9a-f]{7}）に メールアドレス/, REAL_ADDR);
});

test('英数字の長い連なりでも、すぐ終わる', () => {
  const r = repo();
  r.commit({ 'big.txt': 'a1'.repeat(600_000) });
  const start = Date.now();
  passes(r.run(['--all']));
  assert.ok(Date.now() - start < 20_000, '確かめが遅すぎる');
});

test('秘密を置くファイルと、公開しないフォルダは止まる', () => {
  fails(scanOne('A=1', '.env'), /\.env/);
  fails(scanOne('memo', '.local/note.md'), /\.local/);
  const hidden = scanOne('memo', `.local/${REAL_ADDR}/note.md`);
  fails(hidden, /名前を伏せたファイル/, REAL_ADDR);
  // 大文字と小文字が違っても、同じ。
  for (const [path, kind] of [['.ENV', /\.env/], ['apps/.Env.Local', /\.env/], ['apps/.Dev.Vars', /\.dev\.vars/], ['.LOCAL/note.md', /\.local/], ['ID_RSA', /SSH の鍵/]]) fails(scanOne('A=1', path), kind);
  passes(scanOne('KEY=', 'apps/.ENV.Example'));
});

test('載せた先の場所（workers.dev の、見本でない名前）で止まる。値は出さない', () => {
  const name = 'real-' + 'team';
  for (const address of [`https://www.${name}`, `${name.toUpperCase()}`, `v1-www.${name}`]) fails(scanOne(`see ${address}.workers.dev/x`), /a\.md:1 に 載せた先の場所/, name);
  fails(scanOne(`see https://${name}.Workers.DEV/`), /a\.md:1 に 載せた先の場所/, name);
  passes(scanOne(`${name}.workers.development と、${name}-workers.dev は、別のもの。見本の Example.workers.dev は、よい`));
});

test('秘密らしい値の代入と、秘密鍵で止まる', () => {
  const value = 'Zx9' + 'k2Lm'.repeat(8);
  const kind = /秘密らしい値の代入/;
  fails(scanOne('CLOUDFLARE_API_' + 'TOKEN=' + value, 'deploy.yml'), kind, value);
  fails(scanOne('api_' + 'token = "' + value + '"', 'wrangler.toml'), kind, value);
  fails(scanOne('{ "api' + 'Key": "' + value + '" }', 'conf.json'), kind, value);
  fails(scanOne('pass' + 'word: ' + value, 'conf.yml'), kind, value);
  fails(scanOne('Authorization: ' + 'Bearer ' + value), kind, value);
  fails(scanOne('-----BEGIN ' + 'PRIVATE KEY-----\nabc', 'k.txt'), /秘密鍵/);
  fails(scanOne('key ' + 'AIza' + 'Sy' + 'a1B2'.repeat(8) + 'c'), /Google の API の鍵/);
});

test('公開しないファイルに書いた言葉で止まる（UTF-16 で保存していても）', () => {
  for (const encoding of ['utf8', 'utf16le']) {
    const r = repo();
    mkdirSync(join(r.dir, '.local', 'guard'), { recursive: true });
    const terms = '# 公開しない言葉\nQuietHarbor\n山田\n';
    writeFileSync(join(r.dir, '.local', 'guard', 'private-terms.txt'), encoding === 'utf8' ? terms : Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(terms, 'utf16le')]));
    writeFileSync(join(r.dir, '.gitignore'), '.local/\n');
    r.g(['add', '.gitignore']);
    r.g(['commit', '-q', '--no-verify', '-m', 'ignore']);
    writeFileSync(join(r.dir, 'a.md'), 'made at quietharbor today');
    r.g(['add', 'a.md']);
    r.g(['commit', '-q', '--no-verify', '-m', 'note']);
    fails(r.run(['--all']), /手元だけの言葉/, 'QuietHarbor');
    writeFileSync(join(r.dir, 'b.md'), '担当：' + '山' + '田');
    r.g(['add', 'b.md']);
    fails(r.run(['--staged']), /b\.md:1 に 手元だけの言葉/);
  }
});

test('公開しない言葉の一覧は、上のフォルダのものも読む。手元で見つからないときは、黙って通さない（本文は止め、ほかは知らせる）', () => {
  const outer = mkdtempSync(join(tmpdir(), 'guard-outer-'));
  const inside = repo(join(outer, '.local', 'copy'));
  writeFileSync(join(inside.dir, 'body.md'), 'made at quietharbor today');
  inside.g(['add', 'body.md']);
  const hand = { CI: '' };
  const none = /公開しない言葉の一覧（\.local\/guard\/private-terms\.txt）が、この写しにも、その上のフォルダにもありません/;
  // 一覧が、どこにも無い：本文は、見ずに止める（2）。コミットの前の確かめは、知らせて、続ける。
  const text = inside.run(['--text', 'body.md'], undefined, hand);
  assert.equal(text.status, 2, text.stdout + text.stderr);
  assert.match(text.stderr, none);
  const staged = inside.run(['--staged'], undefined, hand);
  passes(staged);
  assert.match(staged.stderr, none);
  // CI には、いつも無い。知らせない。
  const ci = inside.run(['--text', 'body.md']);
  passes(ci);
  assert.doesNotMatch(ci.stderr, none);
  // 上のフォルダに置いた一覧を読む。
  mkdirSync(join(outer, '.local', 'guard'));
  writeFileSync(join(outer, '.local', 'guard', 'private-terms.txt'), 'QuietHarbor\n');
  for (const args of [['--text', 'body.md'], ['--staged']]) {
    const r = inside.run(args, undefined, hand);
    fails(r, /body\.md:1 に 手元だけの言葉/, 'quietharbor');
    assert.doesNotMatch(r.stderr, none);
  }
  // この写しにも一覧があれば、両方の言葉を見る（手前の空の一覧が、上の一覧を隠さない）。
  mkdirSync(join(inside.dir, '.local', 'guard'), { recursive: true });
  const near = join(inside.dir, '.local', 'guard', 'private-terms.txt');
  writeFileSync(near, '# 注釈だけ\n');
  fails(inside.run(['--text', 'body.md'], undefined, hand), /body\.md:1 に 手元だけの言葉/, 'quietharbor');
  writeFileSync(near, 'NearWord\nQuietHarbor\n');
  writeFileSync(join(inside.dir, 'near.md'), 'a nearword here');
  fails(inside.run(['--text', 'near.md'], undefined, hand), /near\.md:1 に 手元だけの言葉/, 'nearword');
  // いくつの言葉を見たかを、終わりの行に出す。言葉が1つも無い一覧は、知らせて、続ける（書く言葉が無い写しもある）。
  writeFileSync(join(inside.dir, 'plain.md'), 'nothing here');
  const seen = inside.run(['--text', 'plain.md'], undefined, hand);
  passes(seen);
  assert.match(seen.stdout, /（渡された文。一覧の言葉 2 語）/);
  assert.equal(seen.stderr, '');
  for (const file of [near, join(outer, '.local', 'guard', 'private-terms.txt')]) writeFileSync(file, '# 注釈だけ\n\n');
  const empty = inside.run(['--text', 'plain.md'], undefined, hand);
  passes(empty);
  assert.match(empty.stderr, /知らせ：公開しない言葉の一覧（\.local\/guard\/private-terms\.txt）に、言葉が1つもありません/);
  assert.match(empty.stdout, /（渡された文。一覧の言葉 0 語）/);
});

test('公開しない言葉の一覧を、いちばん上のフォルダからも読む', () => {
  const r = repo();
  writeFileSync(join(r.dir, 'body.md'), 'made at quietharbor today');
  const top = join(parse(realpathSync(r.dir)).root, '.local', 'guard', 'private-terms.txt');
  const hand = { CI: '' };
  fails(r.run(['--text', 'body.md'], undefined, hand, { [top]: 'QuietHarbor\n' }), /body\.md:1 に 手元だけの言葉/, 'quietharbor');
  passes(r.run(['--text', 'body.md'], undefined, hand, { [top]: 'OtherWord\n' }));
});

test('クラウドの作業の場所では、公開しない言葉が1つも無ければ、送るのも、本文も、止める', () => {
  const outer = mkdtempSync(join(tmpdir(), 'guard-cloud-'));
  const r = repo(join(outer, 'work', 'copy'));
  const url = r.remote();
  const sha = r.commit({ 'a.md': 'made at quietharbor today' });
  const push = (e) => r.run(['--pre-push', 'origin', url], `refs/heads/main ${sha} refs/heads/main ${ZERO}\n`, e);
  const text = (e) => r.run(['--text', 'a.md'], undefined, e);
  const cloud = { CI: '', CLAUDE_CODE_REMOTE: 'true' };
  const stops = (one, why) => {
    assert.equal(one.status, 2, one.stdout + one.stderr);
    assert.match(one.stderr, why);
  };
  // 一覧が、どこにも無い。ほかの場所では、送るのは、知らせて続ける。コミットの前は、クラウドでも、知らせて続ける。
  const none = /にもありません/;
  stops(push(cloud), none);
  stops(text(cloud), none);
  passes(push({ CI: '' }));
  passes(r.run(['--staged'], undefined, cloud));
  // 一覧はあっても、言葉が1つも無い（環境の設定に、見本の行のまま貼った）。
  mkdirSync(join(outer, '.local', 'guard'), { recursive: true });
  const list = join(outer, '.local', 'guard', 'private-terms.txt');
  writeFileSync(list, '# 注釈だけ\n');
  stops(push(cloud), /言葉が1つもありません/);
  stops(text(cloud), /言葉が1つもありません/);
  passes(push({ CI: '' }));
  // 言葉があれば、その言葉を見る。
  writeFileSync(list, 'QuietHarbor\n');
  fails(push(cloud), /手元だけの言葉/, 'quietharbor');
  writeFileSync(list, 'OtherWord\n');
  passes(push(cloud));
  passes(text(cloud));
  // CI では、いつも見ない。
  writeFileSync(list, '# 注釈だけ\n');
  passes(push({ CLAUDE_CODE_REMOTE: 'true' }));
});

test('画像などに埋め込まれた場所も見つける', () => {
  const path = 'D:' + '\\Users\\' + 'taroy' + '\\shot.png';
  const kind = /手元のフォルダの場所/;
  fails(scanOne(Buffer.concat([Buffer.from([0, 1, 2, 0]), Buffer.from(path, 'latin1'), Buffer.from([0, 0])]), 'a.bin'), kind);
  fails(scanOne(Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from(path, 'utf16le')]), 'b.bin'), kind);
  fails(scanOne(Buffer.concat([Buffer.from([0, 0, 0]), Buffer.from(path, 'utf16le')]), 'c.bin'), kind); // 1バイトずれた位置
  fails(scanOne(Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from(path, 'utf16le').swap16()]), 'd.bin'), kind); // 上位バイトが先
});

test('push の前：送り先にまだ無いコミットだけを見て、悪いものがあれば止める', () => {
  const r = repo();
  const url = r.remote();
  const good = r.commit({ 'a.md': 'x' });
  passes(r.run(['--pre-push', 'origin', url], `refs/heads/main ${good} refs/heads/main ${ZERO}\n`));
  r.g(['push', '-q', '--no-verify', 'origin', 'main']);
  const bad = r.commit({ 'b.md': 'y' }, `note ${REAL_ADDR}`);
  fails(r.run(['--pre-push', 'origin', url], `refs/heads/main ${bad} refs/heads/main ${good}\n`), /メッセージに メールアドレス/, REAL_ADDR);
  passes(r.run(['--pre-push', 'origin', url], `(delete) ${ZERO} refs/heads/old ${good}\n`));
});

test('push の前：手元の控えが送り先とずれていても、送り先の実際を見て止める', () => {
  const r = repo();
  const url = r.remote();
  const good = r.commit({ 'a.md': 'x' });
  r.g(['push', '-q', '--no-verify', 'origin', 'main']);
  const bad = r.commit({ 'b.md': `mail ${REAL_ADDR}` });
  r.g(['update-ref', 'refs/remotes/origin/stale', bad]); // 送り先には無いのに、手元の控えだけが指している
  fails(r.run(['--pre-push', 'origin', url], `refs/heads/main ${bad} refs/heads/main ${good}\n`), /メールアドレス/, REAL_ADDR);
});

test('push の前：送り先の様子を読めないときは、通さない', () => {
  const r = repo();
  const good = r.commit({ 'a.md': 'x' });
  const out = r.run(['--pre-push', 'origin', join(tmpdir(), 'guard-no-such-remote')], `refs/heads/main ${good} refs/heads/main ${ZERO}\n`);
  assert.equal(out.status, 2, out.stdout + out.stderr);
});

test('push の前：置き換えの参照（git replace）で隠した中身も見る', () => {
  const r = repo();
  const url = r.remote();
  const bad = r.commit({ 'a.md': `mail ${REAL_ADDR}` });
  writeFileSync(join(r.dir, 'clean.md'), 'clean');
  const badBlob = r.g(['rev-parse', 'HEAD:a.md']).trim();
  const cleanBlob = r.g(['hash-object', '-w', 'clean.md']).trim();
  r.g(['replace', badBlob, cleanBlob]);
  fails(r.run(['--pre-push', 'origin', url], `refs/heads/main ${bad} refs/heads/main ${ZERO}\n`), /メールアドレス/, REAL_ADDR);
});

test('push の前：参照の名前と、入れ子のタグも見る。名前は出さない', () => {
  const r = repo();
  const url = r.remote();
  const good = r.commit({ 'a.md': 'x' });
  fails(r.run(['--pre-push', 'origin', url], `refs/heads/main ${good} refs/heads/fix/${REAL_ADDR} ${ZERO}\n`), /参照（ブランチ・タグ）の名前に メールアドレス/, REAL_ADDR);
  r.g(['tag', '-a', 'inner', '-m', `by ${REAL_ADDR}`]);
  r.g(['tag', '-a', 'outer', '-m', 'wrap', 'inner']);
  const outer = r.g(['rev-parse', 'outer']).trim();
  fails(r.run(['--pre-push', 'origin', url], `refs/tags/outer ${outer} refs/tags/outer ${ZERO}\n`), /タグ refs\/tags\/outer：メールアドレス/, REAL_ADDR);
  fails(r.run(['--all']), /メールアドレス/, REAL_ADDR);
});

test('入れたフックが、実際の push とコミットを止める。道具の無い取り出しからも出さない', () => {
  const r = repo();
  const url = r.remote();
  mkdirSync(join(r.dir, 'tools', 'guard'), { recursive: true });
  const before = r.commit({ 'a.md': 'x', '.gitignore': '.local/\n' }); // 道具が入る前のコミット
  copyFileSync(scan, join(r.dir, 'tools', 'guard', 'scan.mjs'));
  r.g(['add', '-A']);
  r.g(['commit', '-q', '--no-verify', '-m', 'add guard']);
  const noHooks = r.run(['--doctor'], undefined, { GIT_CONFIG_GLOBAL: writeConfig(`[user]\n\temail = ${OK_ADDR}\n`) });
  fails(noHooks, /フックが入っていない/);
  passes(r.run(['--install']));
  passes(r.run(['--doctor'], undefined, { GIT_CONFIG_GLOBAL: writeConfig(`[user]\n\temail = ${OK_ADDR}\n`) }));
  writeFileSync(join(r.dir, 'ok.md'), 'fine');
  r.g(['add', 'ok.md']);
  assert.equal(r.tryGit(['commit', '-q', '-m', 'fine']).status, 0, '問題の無いコミットは通る');
  assert.equal(r.tryGit(['push', '-q', 'origin', 'main']).status, 0, '問題の無い push は通る');

  writeFileSync(join(r.dir, 'b.md'), `mail ${REAL_ADDR}`);
  r.g(['add', 'b.md']);
  assert.notEqual(r.tryGit(['commit', '-q', '-m', 'bad']).status, 0, 'コミットの前に止まる');
  r.g(['commit', '-q', '--no-verify', '-m', 'bad']);
  const pushed = r.tryGit(['push', '-q', 'origin', 'main']);
  assert.notEqual(pushed.status, 0, 'push の前に止まる');
  assert.ok(!(pushed.stdout + pushed.stderr).includes(REAL_ADDR));
  const remoteMain = execFileSync('git', ['rev-parse', 'main'], { cwd: url, env: env(), encoding: 'utf8' }).trim();
  assert.notEqual(remoteMain, r.g(['rev-parse', 'HEAD']).trim(), '悪いコミットは、送り先に届いていない');

  r.g(['checkout', '-q', before]); // 道具が入る前の取り出し
  assert.ok(!existsSync(join(r.dir, 'tools', 'guard', 'scan.mjs')));
  assert.notEqual(r.tryGit(['push', '-q', 'origin', 'HEAD:refs/heads/old']).status, 0, '道具が無い取り出しからは出さない');
});

function writeConfig(text) {
  const file = join(mkdtempSync(join(tmpdir(), 'guard-cfg-')), 'gitconfig');
  writeFileSync(file, text);
  return file;
}

test('コミットの前：名義が noreply でなければ止める。ステージした中身も見る', () => {
  const r = repo();
  r.commit({ 'a.md': 'x' });
  writeFileSync(join(r.dir, 'b.md'), 'y');
  r.g(['add', 'b.md']);
  passes(r.run(['--staged']));
  fails(r.run(['--staged'], undefined, { GIT_AUTHOR_EMAIL: REAL_ADDR }), /Author のアドレス/, REAL_ADDR);
  writeFileSync(join(r.dir, 'c.md'), `mail ${REAL_ADDR}`);
  r.g(['add', 'c.md']);
  fails(r.run(['--staged']), /c\.md:1 に メールアドレス/, REAL_ADDR);
});

test('Issue・PR の本文を確かめる。渡したファイルの名前も出さない', () => {
  const r = repo();
  r.commit({ 'a.md': 'x' });
  const file = join(r.dir, `${REAL_ADDR}.md`);
  writeFileSync(file, 'see ' + WIN_HOME + '\\x');
  fails(r.run(['--text', file]), /1 つ目のファイル:1 に 手元のフォルダの場所/, REAL_ADDR);
  const missing = r.run(['--text', join(r.dir, `${REAL_ADDR}-none.md`)]);
  assert.equal(missing.status, 2);
  assert.ok(!(missing.stdout + missing.stderr).includes(REAL_ADDR));
});

test('Issue・PR の本文：公開しない作業用のフォルダの中の場所で止まる。フォルダの名前だけなら通る。リポジトリの中の文書では止めない', () => {
  const r = repo();
  r.commit({ 'a.md': 'x' });
  const body = (name, content) => {
    const file = join(r.dir, name);
    writeFileSync(file, content);
    return r.run(['--text', file]);
  };
  const stops = (name, line, content) =>
    fails(body(name, content), new RegExp(`${name.replace('.', '\\.')}:${line} に 公開しない作業用のフォルダの中の場所`));
  stops('b1.md', 2, '下書きは\n`.local/issues/M1-01.md` にある');
  stops('b2.md', 1, 'see .local%2Fnote.md');
  stops('b3.md', 3, '一\n二\n.local\\issues\\x.md');
  stops('b4.md', 1, '[下書き](.local/pr-drafts/body.md)');
  stops('b5.md', 1, '.local/メモ.md を見る');
  stops('b6.md', 1, './.LOCAL/x');
  stops('b9.md', 1, '.local/.hidden');
  stops('b10.md', 1, '.local/./x');
  // Windows の PowerShell が書く形（UTF-16。先頭に印がある形と、上位バイトが先の形）
  stops('b7.md', 2, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('一行目\r\n.local/issues/x.md', 'utf16le')]));
  stops('b8.md', 1, Buffer.from('.local/issues/x.md', 'utf16le').swap16());
  passes(body('ok.md', '公開しない作業用のフォルダ（`.local/`）には置かない。（.local/）と書いても通る。\nsrc/x.local/y と ~/.local/bin は別のもの。\nIt stays in .local/. And .local/… too.\n終わりに .local/'));
  // リポジトリの中の文書は、対象にしない
  writeFileSync(join(r.dir, 'doc.md'), '言い換えのメモは `.local/notes/x.md` に置く');
  r.g(['add', 'doc.md']);
  passes(r.run(['--staged']));
  r.commit({});
  passes(r.run(['--all']));
});

test('確かめられないときは、通さない。失敗の文に、渡した値を出さない', () => {
  const dir = mkdtempSync(join(tmpdir(), 'guard-none-'));
  const out = spawnSync('node', [scan, '--all'], { cwd: dir, env: env({ GIT_CEILING_DIRECTORIES: dirname(dir) }), encoding: 'utf8' });
  assert.equal(out.status, 2, out.stdout + out.stderr);
  const r = repo();
  r.commit({ 'a.md': 'x' });
  const range = r.run(['--range', `${REAL_ADDR}..HEAD`]);
  assert.equal(range.status, 2);
  assert.ok(!(range.stdout + range.stderr).includes(REAL_ADDR));
});
