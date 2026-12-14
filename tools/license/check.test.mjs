// tools/license の試験。 node --test "tools/license/*.test.mjs"
// 境目を破った入力は、どれも、試験の中で一時の場所に作る（リポジトリに、境目を破った本物のコードを置かない）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkCargo, checkManifest, checkRustSource, kindOf, lexRust, licenseProblem, mitAreas, upAfterName } from './boundary.mjs';

const tool = join(dirname(fileURLToPath(import.meta.url)), 'check.mjs');
const AREAS = ['apps/desktop/', 'crates/', 'packages/ui/'];
const MIT = 'MIT License\n\nPermission is hereby granted, free of charge, to any person obtaining a copy\nof this software ...\n';

// ---- ライセンスの式 -------------------------------------------------------

test('ライセンスの式：一覧のライセンスだけで満たせるものを通す', () => {
  for (const ok of ['MIT', 'MIT OR Apache-2.0', 'MIT/Apache-2.0', 'mit or apache-2.0', 'GPL-3.0-only OR MIT', '(MIT OR Apache-2.0) AND Unicode-3.0', 'Apache-2.0 WITH LLVM-exception', 'Apache-2.0+']) {
    assert.equal(licenseProblem(ok), null, ok);
  }
});

test('ライセンスの式：満たせないもの・書かれていないもの・読めないものを止める', () => {
  for (const ng of ['GPL-3.0-only', 'MIT AND GPL-3.0-only', 'CC0-1.0', 'Apache-2.0 WITH Classpath-exception-2.0', 'LicenseRef-Proprietary', null, '', 'MIT OR', '(MIT', 'MIT Apache-2.0']) {
    assert.notEqual(licenseProblem(ng), null, String(ng));
  }
});

// ---- MIT の場所とファイルの種類 -------------------------------------------

test('MIT の場所：packages/ の下は、MIT の LICENSE を置いたフォルダだけ', () => {
  const files = { 'packages/ui/LICENSE': MIT, 'packages/data/LICENSE': 'All rights reserved.', 'packages/LICENSE': MIT, 'packages/types/index.ts': '' };
  const { areas, problems } = mitAreas(Object.keys(files), (f) => files[f]);
  assert.deepEqual(areas, ['apps/desktop/', 'crates/', 'packages/ui/']);
  assert.equal(problems.length, 2); // MIT でない LICENSE と、packages/ の頭の LICENSE
});

test('MIT の場所：packages/ の下の、名前が決まりと違うライセンスの文は止める', () => {
  const files = {
    'packages/ui/license': MIT,
    'packages/hud/LICENCE': MIT,
    'packages/ov/LICENSE.MIT': MIT,
    'packages/gpl/COPYING': 'GNU GENERAL PUBLIC LICENSE',
    'packages/types/license.ts': 'export {};', // コード。ライセンスの文ではない
    'packages/ok/LICENSE-MIT': MIT,
  };
  const { areas, problems } = mitAreas(Object.keys(files), (f) => files[f]);
  assert.deepEqual(areas, ['apps/desktop/', 'crates/', 'packages/ok/']);
  assert.equal(problems.length, 4, problems.join('\n'));
  assert.ok(!problems.some((p) => p.includes('license.ts')));
});

test('ファイルの種類：読めない種類は unknown', () => {
  assert.equal(kindOf('crates/a/src/lib.rs'), 'rust');
  assert.equal(kindOf('crates/a/Cargo.toml'), 'manifest');
  assert.equal(kindOf('crates/a/tests/golden/x.txt'), 'data');
  assert.equal(kindOf('crates/a/LICENSE'), 'data');
  for (const f of ['apps/desktop/src/main.ts', 'apps/desktop/tauri.conf.json', 'packages/ui/package.json', 'crates/a/icon.png', 'crates/a/build.sh']) {
    assert.equal(kindOf(f), 'unknown', f);
  }
});

// ---- Rust のソース --------------------------------------------------------

test('Rust の字句：注釈を外し、文字列を取り出す', () => {
  const src = [
    '// include_str!("../../../../x")',
    '/* 外 /* 入れ子 */ include!("../../../../y.rs") */',
    `let q = '"'; let l: &'static str = "a\\\\b";`,
    'let r = r#"say "hi""#;',
    `let b = b'\\''; let s = "x\\u{41}\\x42";`,
  ].join('\n');
  const { strings, error } = lexRust(src);
  assert.equal(error, null);
  assert.deepEqual(
    strings.map((s) => s.value),
    ['a\\b', 'say "hi"', 'xAB'],
  );
});

test('Rust の字句：前が名前の字でも、" は文字列を開く（2018 までの版の書き方）', () => {
  const { strings, error } = lexRust('eat!(x" "); include!("../a.rs"); eat!(abr"q\\""); let r = r#"raw"#;');
  assert.equal(error, null);
  assert.deepEqual(
    strings.map((s) => s.value),
    [' ', '../a.rs', 'q"', 'raw'],
  );
});

const rust = (src, file = 'crates/a/src/lib.rs') => checkRustSource(file, src, 'crates/a', AREAS);

test('Rust：MIT の場所の中を取り込むのは通す', () => {
  assert.deepEqual(rust('const A: &str = include_str!("golden/a.txt");', 'crates/a/tests/golden.rs'), []);
  assert.deepEqual(rust('const A: &[u8] = include_bytes!(concat!(env!("CARGO_MANIFEST_DIR"), "/tests/a.bin"));'), []);
  assert.deepEqual(rust('#[path = "win.rs"] mod w;'), []);
  // MIT の場所どうし（crates/ → apps/desktop/・LICENSE を置いた packages/ui/）
  assert.deepEqual(rust('include!("../../../apps/desktop/src/x.rs");'), []);
  assert.deepEqual(rust('include!("../../../packages/ui/x.rs");'), []);
  // 注釈の中・.. を含まない文字列は見ない
  assert.deepEqual(rust('// include_str!("../../../../apps/server/x")\nlet s = "........"; let c = \'"\';'), []);
});

test('Rust：MIT の場所の外を取り込むのを止める', () => {
  const cases = [
    'const A: &str = include_str!("../../../apps/server/secret.txt");',
    'const A: &str = std::include_str! [ "../../../apps/web/x.txt" ];',
    'include!(concat!(env!("CARGO_MANIFEST_DIR"), "/../../apps/server/x.rs"));',
    '#[path = "../../../apps/server/x.rs"] mod x;',
    '#[cfg_attr(windows, path = "../../../packages/shared/x.rs")] mod y;',
    '#[derive(Embed)] #[folder = "../../../apps/web/dist"] struct Assets;',
    'include!("/abs/x.rs");',
    // 2018 までの版の書き方で、字句の読みをずらそうとする形
    'macro_rules! eat { ($($t:tt)*) => {} }\neat!(x" ");\ninclude!("../../../apps/server/secret.rs");\neat!(x" ");\nconst _Q: char = \'"\';',
  ];
  for (const src of cases) assert.ok(rust(src).length > 0, src);
});

test('Rust：読めない形の場所は止める', () => {
  for (const src of ['include!(concat!(env!("OUT_DIR"), "/gen.rs"));', 'include_str!(path_of!());', '#[path = concat!("a", ".rs")] mod z;', 'let s = "unterminated;']) {
    assert.ok(rust(src).length > 0, src);
  }
});

test('場所：.. が名前の後ろに出てくる形を見分ける', () => {
  for (const v of ['a/../b', '$X/../y', '{}/../share', '~/../x', '@ROOT@/../../x', 'MANIFEST\\..\\x', '../a/../b', '/abs/../x']) assert.equal(upAfterName(v), true, v);
  for (const v of ['../../a/b', './../a', '..', 'a/b', '..a/b', 'a..b/c', '']) assert.equal(upAfterName(v), false, v);
});

test('Rust：かっこの中の #[path] と、#![path] を止める', () => {
  const desk = (src) => checkRustSource('apps/desktop/src/lib.rs', src, 'apps/desktop', AREAS, new Set(['apps/desktop/src/lib.rs', 'crates/x.rs', 'apps/desktop/src/x.rs']));
  const cases = [
    // rustc は apps/desktop/src/sub/ から読むので、実際の先は apps/crates/x.rs（ライセンスの無い場所）になる
    'mod sub { #[path = "../../../crates/x.rs"] pub mod x; }',
    'mod sub { #[path = "x.rs"] mod x; }',
    'pub(crate) mod /* 注釈 */ sub /* 長い注釈 */ { #[cfg_attr(unix, path = "x.rs")] mod u; }',
    'macro_rules! m { () => { #[path = "x.rs"] mod x; } }',
    // マクロで、インラインのモジュールを作る形（#[path] は、マクロを呼ぶ ( … ) や [ … ] の中にある）
    'macro_rules! wrap { ($name:ident, $($t:tt)*) => { pub mod $name { $($t)* } } }\nwrap!(sub, #[path = "../../../crates/x.rs"] pub mod x;);',
    'wrap![sub, #[path = "x.rs"] mod x;];',
    '#![path = "x.rs"]\nmod x;',
    'mod sub { #![path = "x.rs"] mod x; }',
  ];
  for (const src of cases) assert.ok(desk(src).length > 0, src);
  // いちばん外の mod に付けた #[path] は、今までどおり
  assert.deepEqual(desk('#[cfg(windows)]\n#[path = "x.rs"]\nmod imp;\nfn f() { let s = S { path: 1 }; }'), []);
});

test('Rust：取り込みの形でない include の名前と、変数らしい書き方の場所を止める', () => {
  const cases = [
    'use std::include_str as grab;\nconst S: &str = grab!("a.txt");',
    'macro_rules! call { ($m:ident, $($t:tt)*) => { $m!($($t)*) } }\nconst S: &str = call!(include_str, concat!(env!("CARGO_MANIFEST_DIR"), "/.", "./.", "./apps/server/secret.txt"));',
    'const B: &[u8] = pick!(include_bytes);',
    'const S: &str = embed::embed!("$CARGO_MANIFEST_DIR/../../apps/server/secret.txt");',
    '#[derive(Embed)] #[folder = "${DIR}/../x"] struct Assets;',
    'let p = "%ROOT%\\\\..\\\\x";',
    'let p = "~/../x";',
    // 変数らしい記号が無くても、名前の後ろに .. が来る形は止める（マクロが名前を置き換える目印）
    'let p = "MANIFEST/../../apps/server/x";',
    'let p = "@ROOT@/../../x";',
    'const S: &str = include_str!("data/../x.txt");',
    '#[path = "os/../x.rs"] mod x;',
    // 点の後ろに名前を渡す形（マクロの入力の中では、メソッドの呼び出しに見える形を作れる）
    'macro_rules! call { (. $m:ident ($($t:tt)*)) => { $m!($($t)*) } }\npub const S: &str = call!(. include_str (concat!("..", "/", "..", "/", "..", "/apps/server/secret.txt")));',
  ];
  for (const src of cases) assert.ok(rust(src).length > 0, src);
  // 似た名前・場所でない文字列・.. の無い場所は止めない
  assert.deepEqual(rust('let include_dir = 1; let s = format!("{}..{}", a, b); let home = "~/x"; let v = "$X/y";'), []);
});

test('Rust：コードとして取り込む先は、この道具が読んだ .rs だけ', () => {
  for (const src of ['include!("notes.md");', '#[path = "inner.txt"] mod inner;', '#[cfg_attr(unix, path = "unix")] mod os;']) assert.ok(rust(src).length > 0, src);
  // データとして取り込む（include_str!・include_bytes!）のは、.rs でなくてよい
  assert.deepEqual(rust('const D: &str = include_str!("notes.md"); const B: &[u8] = include_bytes!("a.bin");'), []);
  // 読んだファイルの一覧を渡すと、一覧に無い取り込み先を止める
  const withKnown = (src, known) => checkRustSource('crates/a/src/lib.rs', src, 'crates/a', AREAS, new Set(known));
  assert.deepEqual(withKnown('#[path = "win.rs"] mod w; include!("gen.rs");', ['crates/a/src/win.rs', 'crates/a/src/gen.rs']), []);
  assert.equal(withKnown('#[path = "win.rs"] mod w; include!("gen.rs");', ['crates/a/src/lib.rs']).length, 2);
});

// ---- Cargo.toml -----------------------------------------------------------

test('Cargo.toml：.. で MIT の場所の外を指す値を止める（readme などは通す）', () => {
  const ok = ['[package]', 'readme = "../../README.md"', 'license-file = "../../LICENSE-MIT"', '[dependencies]', 'b = { path = "../b" }', 'c = { path = "../../apps/desktop/c" }'].join('\n');
  assert.deepEqual(checkManifest('crates/a/Cargo.toml', ok, AREAS), []);
  const ng = ['[dependencies]', 'b = { path = "../../apps/server/b" } # 注釈', '[package.metadata.x]', 'files = [', '  "assets/a.png",', '  "../../packages/shared/b.png",', ']'].join('\n');
  assert.equal(checkManifest('crates/a/Cargo.toml', ng, AREAS).length, 2);
  // 変数らしい書き方と .. が一緒に出る値は、どこから見た場所か分からないので止める
  assert.equal(checkManifest('crates/a/Cargo.toml', '[package.metadata.x]\nroot = "${CARGO_MANIFEST_DIR}/../x"', AREAS).length, 1);
});

// ---- 部品のつながり（cargo metadata の形を作って渡す） --------------------

test('部品のつながり：ライセンスの無い場所の crate・一覧で満たせない外の部品を止める', () => {
  const root = resolve(tmpdir(), 'license-fake-root');
  const at = (...p) => join(root, ...p);
  const local = (name, dir, deps = [], license = 'MIT', src = join(dir, 'src', 'lib.rs')) => ({
    id: `path+file:///${name}`,
    name,
    version: '0.1.0',
    source: null,
    license,
    manifest_path: at(dir, 'Cargo.toml'),
    targets: [{ name, kind: ['lib'], src_path: at(src) }],
    deps,
  });
  const ext = (name, license) => ({ id: `registry+${name}`, name, version: '1.0.0', source: 'registry+https://example.invalid', license, manifest_path: '/x', targets: [], deps: [] });
  const pkgs = [
    local('a', 'crates/a', ['b', 'c', 'd', 'e', 'f']),
    local('b', 'apps/server/b'), // ライセンスの無い場所
    ext('c', 'GPL-3.0-only'),
    ext('d', 'MIT OR Apache-2.0'),
    ext('e', null),
    local('f', 'crates/f', [], 'Apache-2.0', 'apps/server/f.rs'), // MIT でない宣言・外にあるソース
    local('s', 'apps/server/s', ['g']), // MIT の場所からたどれないので見ない
    ext('g', 'GPL-3.0-only'),
  ];
  const id = (name) => pkgs.find((p) => p.name === name).id;
  const meta = {
    packages: pkgs.map(({ deps, ...p }) => p),
    workspace_members: ['a', 'b', 'f', 's'].map(id),
    resolve: { nodes: pkgs.map((p) => ({ id: p.id, deps: p.deps.map((d) => ({ name: d, pkg: id(d), dep_kinds: [{ kind: 'dev', target: null }] })) })) },
  };
  const { problems, crates, external } = checkCargo(meta, root, ['apps/desktop/', 'crates/'], ['crates/a/Cargo.toml', 'crates/f/Cargo.toml', 'crates/lost/Cargo.toml']);
  const has = (re) => assert.ok(problems.some((p) => re.test(p)), `${re}\n${problems.join('\n')}`);
  has(/a → b：.*ライセンスの無い場所（apps\/server\/b）/);
  has(/a → c：外の部品 c 1\.0\.0/);
  has(/a → e：外の部品 e 1\.0\.0 のライセンスが SPDX の式で書かれていません/);
  has(/crates\/f\/Cargo\.toml：MIT の場所の crate は license = "MIT"/);
  has(/crates\/f\/Cargo\.toml：lib の f のソースが、MIT の場所の外/);
  has(/crates\/lost\/Cargo\.toml：根の Cargo\.toml のワークスペースに入っていない/);
  assert.ok(!problems.some((p) => /外の部品 [dg] /.test(p)), problems.join('\n'));
  assert.equal(problems.length, 6, problems.join('\n'));
  assert.deepEqual([crates, external], [3, 3]);
});

// ---- 命令として動かす（一時のリポジトリ） ---------------------------------

const emptyConfig = join(mkdtempSync(join(tmpdir(), 'license-cfg-')), 'gitconfig');
writeFileSync(emptyConfig, '');
const env = (extra = {}) => ({ ...process.env, GIT_CONFIG_GLOBAL: emptyConfig, GIT_CONFIG_NOSYSTEM: '1', ...extra });

function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'license-'));
  execFileSync('git', ['init', '-q'], { cwd: dir, env: env() });
  for (const [p, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, p)), { recursive: true });
    writeFileSync(join(dir, p), content);
  }
  return dir;
}
const run = (dir, args = [], extra) => spawnSync(process.execPath, [tool, ...args], { cwd: dir, env: env(extra), encoding: 'utf8' });
const hasCargo = spawnSync(process.env.CARGO || 'cargo', ['--version'], { cwd: tmpdir() }).status === 0;

const workspace = (members, extra = {}) => ({
  'Cargo.toml': `[workspace]\nresolver = "3"\nmembers = [${members.map((m) => `"${m}"`).join(', ')}]\n`,
  ...extra,
});
const crate = (dir, name, deps = '') => ({
  [`${dir}/Cargo.toml`]: `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2024"\nlicense = "MIT"\n\n[dependencies]\n${deps}`,
  [`${dir}/src/lib.rs`]: '//! 試験用\n',
});

test('命令：Rust も MIT の場所も無いリポジトリは通る（無いフォルダで落ちない）', () => {
  const r = run(repo({ 'README.md': '# x\n', 'apps/web/src/main.ts': 'export {};\n' }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('命令：MIT の場所に、読めない種類のコードがあれば止める', () => {
  for (const files of [{ 'apps/desktop/src/main.ts': 'import x from "../../web/src/x";\n' }, { 'packages/ui/LICENSE': MIT, 'packages/ui/index.js': 'export {};\n' }]) {
    const r = run(repo(files));
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /読めない種類/);
  }
  // LICENSE の無い packages/ の下は、MIT の場所ではないので見ない
  const r = run(repo({ 'packages/ui/index.js': 'export {};\n' }));
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('命令：MIT の場所の Rust が、外を取り込めば止める（cargo が無くても見える分）', () => {
  const r = run(repo({ ...crate('crates/a', 'a'), 'crates/a/src/lib.rs': 'pub const X: &str = include_str!("../../../apps/server/x.txt");\n', 'apps/server/x.txt': 'x\n' }), [], {
    CARGO: join(tmpdir(), 'no-such-cargo'),
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /include_str! が、MIT の場所の外/);
});

test('命令：MIT の場所の、サブモジュール・リンク・MIT でないライセンスの文を止める', () => {
  const noCargo = { CARGO: join(tmpdir(), 'no-such-cargo') };

  // サブモジュール（作業フォルダに中身が無くても、Git の一覧にある）
  const sub = repo({ 'crates/a/src/lib.rs': '//! a\n' });
  execFileSync('git', ['update-index', '--add', '--cacheinfo', `160000,${'a'.repeat(40)},crates/vendor`], { cwd: sub, env: env() });
  let r = run(sub, [], noCargo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /crates\/vendor：サブモジュール/);

  // Git の一覧にあるシンボリックリンクの項目（リンクを作る権限が無い所でも試せる形）。MIT の場所の中と、MIT の場所を含むフォルダ。
  for (const [path, files] of [
    ['crates/a/src/link.rs', { 'crates/a/src/lib.rs': '//! a\n' }],
    ['apps', { 'README.md': '# x\n' }],
  ]) {
    const dir = repo(files);
    execFileSync('git', ['update-index', '--add', '--cacheinfo', `120000,${'b'.repeat(40)},${path}`], { cwd: dir, env: env() });
    r = run(dir, [], noCargo);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, new RegExp(`${path.replace(/[/.]/g, '\\$&')}：リンク`));
  }

  // フォルダへのリンク（Windows ではジャンクション、ほかではシンボリックリンク）。中身は、ライセンスの無い場所にある。
  const dirLink = repo({ 'crates/a/src/lib.rs': '//! a\nmod srv;\n', 'apps/server/src/mod.rs': 'pub const S: u8 = 1;\n' });
  symlinkSync(join(dirLink, 'apps/server/src'), join(dirLink, 'crates/a/src/srv'), 'junction');
  r = run(dirLink, [], noCargo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /crates\/a\/src\/srv.*リンク/);

  // MIT の場所を含むフォルダ（apps/）そのものがリンク
  const parentLink = repo({ 'elsewhere/desktop/src/main.rs': 'fn main() {}\n' });
  symlinkSync(join(parentLink, 'elsewhere'), join(parentLink, 'apps'), 'junction');
  r = run(parentLink, [], noCargo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /リンク/);

  // ファイルへのリンク（作る権限が無い所では、ここだけ飛ばす）
  const fileLink = repo({ 'crates/a/src/lib.rs': '//! a\nmod server;\n', 'apps/server/secret.rs': 'pub const S: u8 = 1;\n' });
  let made = true;
  try {
    symlinkSync('../../../apps/server/secret.rs', join(fileLink, 'crates/a/src/server.rs'), 'file');
  } catch {
    made = false;
  }
  if (made) {
    r = run(fileLink, [], noCargo);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stderr, /crates\/a\/src\/server\.rs：リンク/);
  }

  // 中に別の Git のリポジトリがあるフォルダ（Git は、中のファイルを一覧に出さない）
  const nested = repo({ 'crates/a/src/lib.rs': '//! a\n', 'crates/vend/src/lib.rs': 'include!("../../../apps/server/x.rs");\n' });
  const inner = { cwd: join(nested, 'crates/vend'), env: env() };
  execFileSync('git', ['init', '-q'], inner);
  execFileSync('git', ['add', '-A'], inner);
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'x'], inner);
  r = run(nested, [], noCargo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /crates\/vend\/?：中に別の Git のリポジトリ/);

  // MIT の場所に置いた、MIT でないライセンスの文
  r = run(repo({ 'crates/a/src/lib.rs': '//! a\n', 'crates/a/LICENSE-GPL': 'GNU GENERAL PUBLIC LICENSE\n' }), [], noCargo);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /LICENSE-GPL：.*MIT の文ではありません/);
  r = run(repo({ 'crates/a/src/lib.rs': '//! a\n', 'crates/a/LICENSE-MIT': MIT }), [], noCargo);
  assert.equal(r.status, 0, r.stdout + r.stderr);
});

test('命令：.rs でないファイルを、コードとして取り込めば止める', () => {
  const r = run(repo({ 'crates/a/src/lib.rs': '//! a\n#[path = "inner.txt"]\nmod inner;\n', 'crates/a/src/inner.txt': 'include!("../../../apps/server/secret.rs");\n', 'apps/server/secret.rs': 'pub const S: u8 = 1;\n' }), [], {
    CARGO: join(tmpdir(), 'no-such-cargo'),
  });
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stderr, /#\[path\] が、\.rs でないファイル/);

  // Git から外したファイル（この道具は読まない）を、コードとして取り込む形も止める
  const ignored = run(repo({ '.gitignore': 'gen.rs\n', 'crates/a/src/lib.rs': '//! a\ninclude!("gen.rs");\n', 'crates/a/src/gen.rs': 'pub const G: u8 = 1;\n' }), [], { CARGO: join(tmpdir(), 'no-such-cargo') });
  assert.equal(ignored.status, 1, ignored.stdout + ignored.stderr);
  assert.match(ignored.stderr, /この道具の読んだファイルにありません/);
});

test('命令：cargo が無いとき、--require-cargo なら止め、無ければ書いて通す', () => {
  const dir = repo({ ...workspace(['crates/a']), ...crate('crates/a', 'a') });
  const missing = { CARGO: join(tmpdir(), 'no-such-cargo') };
  const soft = run(dir, [], missing);
  assert.equal(soft.status, 0, soft.stdout + soft.stderr);
  assert.match(soft.stdout, /cargo が無いので/);
  const strict = run(dir, ['--require-cargo'], missing);
  assert.equal(strict.status, 2, strict.stdout + strict.stderr);
});

test('命令（cargo）：つながりを確かめ、ライセンスの無い場所の crate への依存を止める', { skip: !hasCargo && 'cargo がありません' }, () => {
  const lock = (dir) => execFileSync(process.env.CARGO || 'cargo', ['generate-lockfile', '--offline'], { cwd: dir, env: env(), stdio: 'pipe' });

  const good = repo({ ...workspace(['crates/a', 'crates/b']), ...crate('crates/a', 'a', 'b = { path = "../b" }\n'), ...crate('crates/b', 'b') });
  lock(good);
  const ok = run(good, ['--require-cargo']);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /Rust の部品 2 個（外の部品 0 個）/);

  const bad = repo({ ...workspace(['crates/a', 'apps/server/b']), ...crate('crates/a', 'a', 'b = { path = "../../apps/server/b" }\n'), ...crate('apps/server/b', 'b') });
  lock(bad);
  const ng = run(bad, ['--require-cargo']);
  assert.equal(ng.status, 1, ng.stdout + ng.stderr);
  assert.match(ng.stderr, /a → b：MIT の場所の crate が、ライセンスの無い場所（apps\/server\/b）/);

  // 既定で無効な機能（feature）の裏にある依存も、たどる（--all-features）。
  // 場所は根の Cargo.toml に書いてあり、crate の Cargo.toml には .. が出ないので、cargo の結果でしか見えない。
  const hidden = repo({
    'Cargo.toml': '[workspace]\nresolver = "3"\nmembers = ["crates/a", "apps/server/b"]\n\n[workspace.dependencies]\nb = { path = "apps/server/b" }\n',
    ...crate('crates/a', 'a', 'b = { workspace = true, optional = true }\n\n[features]\nsrv = ["dep:b"]\n'),
    ...crate('apps/server/b', 'b'),
  });
  lock(hidden);
  const h = run(hidden, ['--require-cargo']);
  assert.equal(h.status, 1, h.stdout + h.stderr);
  assert.match(h.stderr, /a → b：MIT の場所の crate が、ライセンスの無い場所（apps\/server\/b）/);

  // ロックファイルが合わないときは、書き換えずに止める（--locked）
  const stale = repo({ ...workspace(['crates/a']), ...crate('crates/a', 'a') });
  const r = run(stale, ['--require-cargo']);
  assert.equal(r.status, 2, r.stdout + r.stderr);
});
