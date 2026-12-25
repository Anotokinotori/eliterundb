// npm の部品の入れ方を確かめる、読むだけの関数（DK-0018）。
//
// 何のためか：CI は、ロックファイル（package-lock.json）に書いてある場所とハッシュのとおりに部品を入れる（npm ci）。
// ロックファイルの場所の書き換え（別の部品・登録所の外を指す）と、入れるときに動くスクリプトを持つ部品が、
// 気づかれないまま入ることを、入れる前に止める。ほかの OS の形の部品がロックファイルから欠けて、CI でだけ組み立てが止まることも、手元で止める。
// 限り：部品の中身そのものは見ない（登録所の部品が乗っ取られた場合は、公開から日の経った版だけを選ぶことで減らす。DK-0018）。

/** 部品を取ってよい登録所。 */
export const REGISTRY = 'https://registry.npmjs.org/';

/**
 * 入れるときに動くスクリプトを持つが、通してよい部品（名前 → 確かめたこと）。
 * 足すときは、スクリプトの中身と、それが要るかを確かめ、PR に理由を書く。
 */
export const INSTALL_SCRIPTS_OK = new Map([
  [
    'fsevents',
    'macOS でだけ入る（この PC の Windows と、CI の Linux では入らない）。Vite が、ファイルの変更を見張るのに任意で使う。スクリプトは node-gyp での組み立て直し。macOS で入れることになったら、スクリプトが要るかを、そのときに確かめる。',
  ],
  // 下の2つは、サーバーの骨組み（DK-0031）で足した。名前で通す（版までは縛らない。DK-0018）。
  // どちらも、束を作る・手元で動かすときに、同じ部品の中身を動かすので、入れるときのスクリプトを通しても、信じる相手は増えない。
  // CI は、どのスクリプトも動かさない。手元では、各 OS の形の部品を省いて入れない（省くと、スクリプトが、自分で取りに行く）。
  [
    'esbuild',
    'wrangler と、Cloudflare の Vitest の部品が、Worker の束を作るのに使う。スクリプト（install.js）は、OS の形の部品（@esbuild/<OS>。ロックファイルに任意の部品として載る）があるかを確かめ、無ければ npm か登録所から取ってくる（どちらのときも、esbuild の package.json にあるハッシュで照らす）。最後に、その実行ファイルを動かして、版を見る。Windows のほかでは、本体の入口を、その実行ファイルへのリンクに置き換える（速くするため）。環境変数 ESBUILD_BINARY_PATH があると、本体の入口を、その場所を指すように書き換える。スクリプトを動かさずに入れても、本体は、実行するときに OS の形の部品を探して使う（Windows で、Worker の束を作れることを確かめた。DK-0018）。',
  ],
  [
    'workerd',
    'wrangler と、Cloudflare の Vitest の部品が、手元で Worker を動かす実行環境。スクリプト（install.js）は、esbuild と同じ形で、OS の形の部品（@cloudflare/workerd-<OS>）を確かめ、無ければ npm と登録所から取ってくる（登録所からのときは、ハッシュで照らさない）。スクリプトを動かさずに入れても、本体は、実行するときに OS の形の部品を探して使う（Windows で、手元で動かす・試験が動くことを確かめた。DK-0018）。',
  ],
]);

/** 依存の版の書き方：版をそのまま（範囲・タグ・URL・Git の書き方は使わない）。 */
const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const SHA512 = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
/** 部品の名前（範囲つきも）。場所の組み立てに使うので、道の区切りや「..」になる形を通さない。 */
const PACKAGE_NAME = /^(?:@[A-Za-z0-9][A-Za-z0-9._~-]*\/)?[A-Za-z0-9][A-Za-z0-9._~-]*$/;
/** 根の .npmrc に書いてよい行（どれも、入れる場所を変えない）。`yes` は、npx が、入れていない部品を尋ねずに取るのを、断る向きだけ。 */
export const NPMRC_OK = ['save-exact=true', 'save-exact=false', 'engine-strict=true', 'engine-strict=false', 'yes=false'];
/** ワークスペースの場所（根の package.json の workspaces で読める形）。 */
const WORKSPACE_PATH = /^(?:apps|packages)\/(?!\.+$)[A-Za-z0-9._-]+$/;
/**
 * ワークスペースの名前の頭。ワークスペースは、この範囲の名前だけにし、登録所の部品は、この範囲の名前にしない。
 * 登録所の部品の名前の場所（node_modules/<名前>）に、リポジトリの中の物を置く・その逆をする、という入れ替えを、名前で止める。
 */
export const WORKSPACE_SCOPE = '@eliterundb/';
/**
 * 置かないロックファイル。npm は、根にこれがあると、package-lock.json より先に使う
 * （この道具が確かめた package-lock.json のとおりには、入らなくなる）。
 */
export const SHADOW_LOCKFILES = ['npm-shrinkwrap.json'];
/**
 * Git に入れない場所：この名前の段を持つ場所（大文字と小文字は、分けない）。
 * 部品は、ロックファイルのとおりに入れた物だけを使う。Git に入れた物は、ロックファイルの確かめを通らない。
 */
export const UNTRACKED_SEGMENTS = ['node_modules'];

/** paths：Git に入っているファイルの場所（/ 区切り）。返すもの：問題の文の一覧。 */
export function trackedProblems(paths) {
  const bad = paths.filter((p) => p.split('/').some((seg) => UNTRACKED_SEGMENTS.includes(seg.toLowerCase()))).sort();
  if (!bad.length) return [];
  const shown = bad.slice(0, 3).map((p) => (/^[A-Za-z0-9._/@+-]{1,200}$/.test(p) ? p : '（ふつうでない字を含む場所）')).join('・');
  return [`${shown}${bad.length > 3 ? ` ほか ${bad.length - 3}` : ''}：node_modules の下の物は、Git に入れません（${bad.length} ファイル）。部品は、ロックファイルのとおりに入れた物だけを使います（DK-0018）。`];
}
const DEP_FIELDS = ['dependencies', 'devDependencies', 'optionalDependencies'];

/** ロックファイルの鍵（node_modules/a/node_modules/@s/b）から、置かれた名前（@s/b）を取る。 */
export function nameFromKey(key) {
  const i = key.lastIndexOf('node_modules/');
  return i === -1 ? null : key.slice(i + 'node_modules/'.length);
}

/** 登録所の、その名前と版の部品の場所。 */
export function tarballUrl(name, version) {
  const base = name.startsWith('@') ? name.split('/')[1] : name;
  return `${REGISTRY}${name}/-/${base}-${version}.tgz`;
}

/** 部品を探す1つ上の場所（node_modules/a/node_modules/b → node_modules/a、node_modules/a と apps/web → 根）。 */
function parentKey(key) {
  const i = key.lastIndexOf('/node_modules/');
  return i === -1 ? '' : key.slice(0, i);
}

/** key に置かれた部品から name を探したときに見つかる、ロックファイルの鍵（Node と同じく、近い node_modules から上へ）。 */
export function resolveFrom(packages, key, name) {
  for (let base = key; ; base = parentKey(base)) {
    const candidate = base === '' ? `node_modules/${name}` : `${base}/node_modules/${name}`;
    if (Object.hasOwn(packages, candidate)) return candidate;
    if (base === '') return null;
  }
}

/**
 * 「親の部品の中に入って届く」という印（inBundle）の付いた行を、通してよいか。通せないときは、訳の文を返す。
 *
 * 通すのは、npm が、どこにも取りに行かない形だけ：場所とハッシュが無く、すぐ上の親の行の bundleDependencies に、その名前がある。
 * このとき、中身は親の束（tgz）に入っていて、親の行の場所とハッシュが、そのまま、この部品の分も照らす。
 * 印の付いた行に場所があると、npm は、そこから、ハッシュが無くても取る。親の行に名前が無いと、登録所へ取りに行く（どちらも npm 11.6.0。DK-0018）。
 */
function bundledProblem(packages, key, e) {
  const extra = ['resolved', 'integrity', 'name'].filter((f) => e[f] !== undefined);
  if (e.inBundle !== true) return `印の値（${JSON.stringify(e.inBundle)}）が読めません`;
  if (extra.length) return `${extra.join('・')} が書いてあります（親の中身とは別の所から入る）`;
  if (typeof e.version !== 'string' || !EXACT.test(e.version)) return `版（${e.version}）が読めません`;
  const parent = packages[parentKey(key)];
  if (parentKey(key) === '' || !parentKey(key).includes('node_modules/') || !parent) return '入れ子の部品ではありません（中に入れて届ける親がいない）';
  if (parent.inBundle !== undefined || parent.link) return '親の行が、登録所から取る部品ではありません';
  if (!Array.isArray(parent.bundleDependencies) || !parent.bundleDependencies.includes(nameFromKey(key))) return '親の行の bundleDependencies に、名前がありません（npm が、登録所へ取りに行く）';
  return null;
}

/**
 * ロックファイルと package.json を確かめる。問題の文の配列を返す（空なら問題なし）。
 * manifests は [{ path, json }]（根と、全部のワークスペースの package.json）。
 */
export function checkLock(lock, manifests) {
  const problems = [];
  const stats = { packages: 0, installScripts: [], bundled: [] };
  if (lock?.lockfileVersion !== 3) problems.push(`package-lock.json の形（lockfileVersion）が 3 ではありません（${lock?.lockfileVersion}）。`);
  const entries = Object.entries(lock?.packages ?? {});
  if (entries.length === 0) problems.push('package-lock.json に、部品の一覧（packages）がありません。');

  const workspaceNames = new Set(manifests.slice(1).map((m) => m.json?.name).filter(Boolean));
  for (const m of manifests.slice(1)) {
    const name = m.json?.name;
    if (typeof name !== 'string' || !name.startsWith(WORKSPACE_SCOPE) || !PACKAGE_NAME.test(name)) {
      problems.push(`${m.path}：ワークスペースの名前（${name}）は、${WORKSPACE_SCOPE} で始めます（登録所の部品の名前の場所に、リポジトリの中の物を置けないようにする。DK-0018）。`);
    }
  }
  /** 置かれた名前と、本当の名前が違う部品（別名）。鍵 → 本当の名前。 */
  const aliases = new Map();

  for (const [key, e] of entries) {
    if (key === '') continue; // 根
    if (!key.startsWith('node_modules/') && !key.includes('/node_modules/')) {
      // ワークスペースそのものの行（apps/web など）。場所だけ見る。
      if (!WORKSPACE_PATH.test(key)) problems.push(`「${key}」：ワークスペースの場所が、apps/ か packages/ の下の1段ではありません。`);
      if (e.resolved !== undefined) problems.push(`「${key}」：ワークスペースの行に、取ってくる場所（resolved）があります。`);
      continue;
    }
    const placed = nameFromKey(key);
    if (e.link) {
      // ワークスペースへのリンク。リンクの先が、リポジトリの中のワークスペースであること。
      if (!WORKSPACE_PATH.test(e.resolved ?? '')) problems.push(`「${key}」：リンクの先（${e.resolved}）が、apps/ か packages/ の下のワークスペースではありません。`);
      else if (!workspaceNames.has(placed)) problems.push(`「${key}」：リンクの名前が、ワークスペースの package.json の名前にありません。`);
      continue;
    }
    stats.packages++;
    const name = e.name ?? placed;
    if (!PACKAGE_NAME.test(placed) || typeof name !== 'string' || !PACKAGE_NAME.test(name)) {
      problems.push(`「${key}」：部品の名前（${name}）が読めません。`);
      continue;
    }
    if (name !== placed) aliases.set(key, name);
    if (name.startsWith(WORKSPACE_SCOPE) || placed.startsWith(WORKSPACE_SCOPE)) {
      problems.push(`「${key}」：${WORKSPACE_SCOPE} の名前は、ワークスペースのためのものです。登録所の部品を、この名前では入れません（DK-0018）。`);
    }
    if (e.optional && e.peer) {
      problems.push(
        `「${key}」：任意（optional）と peer の両方の印が付いています。npm 11.6.0 では、この印の部品が、次の npm install で、ロックファイルと node_modules から消えた（ほかの OS の形の部品が消えると、CI で組み立てが止まる）。ワークスペースに置いた部品に、根の部品が peer で頼る形をやめて、ロックファイルを作り直します（DK-0018）。`,
      );
    }
    if (e.hasInstallScript) {
      stats.installScripts.push(name);
      if (!INSTALL_SCRIPTS_OK.has(name)) {
        problems.push(`「${key}」（${name}@${e.version}）：入れるときに動くスクリプトを持っています。要るかを確かめ、要るなら tools/deps/lockfile.mjs の INSTALL_SCRIPTS_OK に理由と一緒に足します（DK-0018）。`);
      }
    }
    if (e.inBundle !== undefined) {
      const problem = bundledProblem(lock.packages, key, e);
      if (problem) problems.push(`「${key}」：親の部品の中に入って届く印（inBundle）が付いていますが、${problem}（DK-0018）。`);
      else stats.bundled.push(key);
      continue;
    }
    if (typeof e.version !== 'string' || !EXACT.test(e.version)) {
      problems.push(`「${key}」：版（${e.version}）が読めません。`);
      continue;
    }
    const want = tarballUrl(name, e.version);
    if (e.resolved !== want) problems.push(`「${key}」：取ってくる場所が、登録所のその部品の場所ではありません（あるはず：${want}／いま：${e.resolved}）。`);
    if (!SHA512.test(e.integrity ?? '')) problems.push(`「${key}」：sha512 のハッシュ（integrity）がありません。`);
  }

  // 頼る部品が、ロックファイルに欠けていないこと。任意の部品（各 OS の形など）が欠けると、その OS（CI の Linux など）で動かない。
  // 別名（置かれた名前と、本当の名前が違う部品）は、頼る側が、その本当の名前を「npm:名前@版」の形で指しているときだけ通す。
  const packages = lock?.packages ?? {};
  const aliasUsed = new Set();
  for (const [key, e] of entries) {
    const top = key === '' || !key.includes('node_modules/'); // 根とワークスペースは、devDependencies も入る
    const fields = top ? DEP_FIELDS : ['dependencies', 'optionalDependencies'];
    for (const field of fields) {
      for (const [dep, spec] of Object.entries(e[field] ?? {})) {
        const found = resolveFrom(packages, key, dep);
        if (!found) {
          problems.push(`「${key || '根'}」の ${field}「${dep}」が、ロックファイルにありません（欠けたまま入れると、その部品が要る OS で動かない）。ロックファイルを作り直します（DK-0018）。`);
          continue;
        }
        const real = aliases.get(found);
        const asked = typeof spec === 'string' && spec.startsWith('npm:') ? spec.slice(4, spec.lastIndexOf('@')) : null;
        if ((real ?? null) !== asked) {
          problems.push(`「${key || '根'}」の ${field}「${dep}」（${spec}）と、置かれた部品「${found}」の本当の名前（${real ?? dep}）が合いません（別名は、頼る側が「npm:名前@版」で指す名前と、同じであること）。`);
        } else if (real) {
          aliasUsed.add(found);
        }
      }
    }
  }
  for (const [key, real] of aliases) {
    if (!aliasUsed.has(key)) problems.push(`「${key}」：別名の部品（本当の名前は ${real}）ですが、その別名で頼っている所がありません。`);
  }

  for (const { path, json } of manifests) {
    for (const field of DEP_FIELDS) {
      for (const [dep, spec] of Object.entries(json?.[field] ?? {})) {
        if (workspaceNames.has(dep)) continue; // ワークスペースどうしは、版の範囲で指してよい（中身はリポジトリの中）
        if (typeof spec !== 'string' || !EXACT.test(spec)) {
          problems.push(`${path} の ${field}「${dep}」：版を、範囲ではなく、そのまま書きます（いま：${spec}。DK-0018）。`);
        }
      }
    }
  }
  return { problems, stats };
}

/**
 * .npmrc の中身を確かめる。書いてよい行（NPMRC_OK。= の前後の空白1つは、あってよい）と、注釈と、空の行のほかは止める。
 * 登録所や、取ってくる場所の読み替えを書くと、ロックファイルに書いた場所とは別の所から入るため。
 * 行は、npm と同じく、CR だけでも区切る（LF だけで区切ると、CR のあとに書いた設定を読み落とす）。
 */
export function checkNpmrc(path, text) {
  const problems = [];

  text.split(/\r\n|\r|\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === '' || line.startsWith('#') || line.startsWith(';')) return;
    if (!NPMRC_OK.includes(line.replace(/ ?= ?/, '='))) {
      problems.push(`${path} の ${i + 1} 行め：この行は、書けるものの一覧にありません（書けるのは ${NPMRC_OK.join('・')}）。入れる場所を変えない設定だと確かめてから、tools/deps/lockfile.mjs の NPMRC_OK に足します（DK-0018）：${line}`);
    }
  });
  return problems;
}

/**
 * 根の package.json の workspaces を、ワークスペースの場所の一覧にする。
 * 読める書き方は「apps/*」の形（1段の * だけ）と、場所そのもの。listDirs(dir) は、dir の中のフォルダの名前を返す（無ければ空）。
 */
export function expandWorkspaces(patterns, listDirs, hasManifest) {
  const problems = [];
  const dirs = [];
  for (const p of patterns ?? []) {
    const star = p.match(/^([A-Za-z0-9._-]+)\/\*$/);
    if (star) {
      for (const d of listDirs(star[1]).sort()) if (hasManifest(`${star[1]}/${d}`)) dirs.push(`${star[1]}/${d}`);
    } else if (WORKSPACE_PATH.test(p)) {
      if (hasManifest(p)) dirs.push(p);
      else problems.push(`workspaces の「${p}」に、package.json がありません。`);
    } else {
      problems.push(`workspaces の「${p}」は、この道具が読めない書き方です（「apps/*」の形か、apps/ か packages/ の下の場所で書きます）。`);
    }
  }
  for (const d of dirs) if (!WORKSPACE_PATH.test(d)) problems.push(`ワークスペース「${d}」は、apps/ か packages/ の下に置きます（DK-0001）。`);
  return { dirs, problems };
}
