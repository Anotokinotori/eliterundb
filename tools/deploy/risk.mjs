// 本番へ載せる前に、危ない種類の変更（SEC-DEC-0016 の4種類）を判定する、読むだけの関数（DK-0032）。
//
// 何のためか：オーナーは、コードを読まずに承認する。承認の画面に、AI の説明ではなく、この道具の答えを1行ずつ出す。
// 何を見るか：前に本番へ載せた版と、これから載せる版の、変わったファイルの場所と、部品の一覧（ロックファイル）。中身の良し悪しは見ない。
// 限り：場所で決めるので、決めた場所の外に書かれたものは拾わない（場所の決まりは、下の一覧と DK-0032）。
//       この道具・載せるワークフロー・その中で動く道具を書き換える変更は、場所の決まりで 1 の行になる。
//       ただし、行を出さなくする書き換えは、道具では止まらない（判定を動かすのは、判定される版のワークフローなので。レビューで見る。DK-0032）。

/** 1：本番に出す仕組み。鍵を持つジョブで動くものと、判定と承認の形を決めるもの。終わりが / のものは、その下の全部。 */
export const MECHANISM_PATHS = ['.github/', 'tools/deploy/', 'tools/ci/', 'tools/deps/', '.npmrc', 'apps/server/wrangler.jsonc', 'apps/server/scripts/', 'apps/server/.wrangler/', 'apps/pictures/', 'apps/mapdata/', 'packages/domain/src/neighbor.ts'];
/** 1：どのフォルダにあっても、部品の入れ方を変えるファイルの名前（部品の確かめが止めるものも、ここで行にする）。 */
export const MECHANISM_NAMES = ['.npmrc', 'npm-shrinkwrap.json'];
/** 1：場所の頭で決めるもの。wrangler は、動かした場所（apps/server）の .env・.env.* を、環境変数として読む。 */
export const MECHANISM_PREFIXES = ['apps/server/.env'];
/** 1：どのフォルダにあっても、この名前の段を持つ場所（大文字と小文字は、分けない。Git に入れた部品。部品の確かめが止めるものも、ここで行にする）。 */
export const MECHANISM_SEGMENTS = ['node_modules'];
/** 本番のジョブの名前の頭（判定の1行の頭）。deployed.mjs が、本番へ載せ終えた実行を見分けるのに使うので、変えない。 */
export const PRODUCTION_JOB_PREFIX = '本番へ載せる｜';

/**
 * 3：ログイン・権限・管理者の画面。だれが、何をできるかを決める所は、この場所にだけ書く（足すときは、ここと DK-0032 を一緒に直す）。
 * 画面の側の2つは、まだ無い（作るときの場所）。ほかが、今のリポジトリにあることは、試験が見る。
 * api.ts は、入れない（道を足すたびに、行が出て、見分けられなくなる）。下の `routeTable` で、前からある道の、通す相手や止め方が変わったとき・消した道と
 * 足した道の両方があるとき・読めない書き方の道があるときだけ、拾う。
 * tools/admin/ は、載せる物には入らない。管理者が、サイトに載っている版の、その中身を、サイトのコンソールに貼って使うので、ここに入れる。
 */
export const AUTH_PATHS = [
  'apps/server/src/login/',
  'apps/server/src/account/',
  'apps/server/src/admin/',
  'apps/server/src/recovery/',
  'apps/server/src/entry.ts',
  'apps/server/src/index.ts',
  'apps/server/src/halt.ts',
  'apps/server/src/headers.ts',
  'apps/server/src/shared/db.ts',
  'apps/server/src/user/stores.ts',
  'apps/server/src/user/user-store.ts',
  'packages/api-contract/src/entrance.ts',
  'apps/web/public/_headers',
  'apps/web/src/auth/',
  'apps/web/src/admin/',
  'tools/admin/',
];
/** 3 のうち、管理者が、写して貼る道具か。変わったら、写し直すので、承認の行の例に、先に出す。 */
const isPasted = (path) => /^tools\/admin\/[^/]+\.js$/.test(path);

/** 3：道の表を書いた所。 */
export const ROUTES_FILE = 'apps/server/src/api.ts';
/** 道の名前の、今の書き方：小文字の語だけ。値の入る所（`:id`）や `*` のある道は、ほかの道を覆いうるので、読まない。 */
const ROUTE_PATH = /^(?:\/[a-z]+(?:-[a-z]+)*)+$/;
/** 名乗りの、今の書き方：`名前: '字'` か `名前: true` だけ。定数や展開（`...`）は、字を比べても、何を名乗ったか分からない。 */
const ROUTE_SAID = /^[a-z]+: (?:'[a-z-]+'|true)(?:, [a-z]+: (?:'[a-z-]+'|true))*$/;
const ROUTE_METHODS = 'get|post|put|patch|delete|options|query|all|on|use|route|mount';
/**
 * 道を足しうる所の、数え方：入口を呼ぶ所・行の頭で方法を呼ぶ所・道の字を渡して方法を呼ぶ所（まとめて足す `route`・`use`・`mount` は、
 * 行の途中でも、何を渡しても、数える。中の道が、ほかのファイルで入口を通っていると、試験では止まらない）。
 * 読めた道は、どの数え方にも入る。どれか1つでも、読めた道の数より多ければ、読めない書き方がある。
 */
const ROUTE_MARKS = [
  /\bentry\(/g,
  new RegExp(`^[ \\t]*\\w*\\.(?:${ROUTE_METHODS})\\(`, 'gm'),
  new RegExp(`\\.\\s*(?:(?:${ROUTE_METHODS})\\(\\s*(?:\\[\\s*)?['"\`][/*]|(?:route|use|mount)\\()`, 'g'),
];
/** 注釈：`//` の行と、行の頭から始まる、まとまりの注釈。道と同じ字が書いてあっても、道ではない。 */
const NOTES = /^[ \t]*(?:\/\/.*|\/\*[^]*?\*\/)/gm;
/**
 * 道の表（ROUTES_FILE の中身）から、「方法 道」→ 入口への名乗り（`entry` に渡した `{ … }` の字のまま。機能・通す相手・止め方）。
 * 読むのは、今の書き方（1行に1つ：`.get('/道', entry({ … }), …`）だけ。ほかの書き方の道と、同じ道の2つめ（先に書いたほうが、走る）は、
 * 読まずに、数える（odd）。
 */
export function routeTable(text) {
  const code = (text ?? '').replace(NOTES, '');
  const routes = new Map();
  for (const m of code.matchAll(/^[ \t]*\.(get|post)\('([^']+)', entry\(\{ ([^{}]+) \}\)/gm)) {
    const key = `${m[1].toUpperCase()} ${m[2]}`;
    if (ROUTE_PATH.test(m[2]) && ROUTE_SAID.test(m[3]) && !routes.has(key)) routes.set(key, m[3]);
  }
  return { routes, odd: Math.max(...ROUTE_MARKS.map((mark) => code.match(mark)?.length ?? 0)) - routes.size };
}

/**
 * 道の表の違い。changed：前からある道のうち、名乗りが変わったもの。gone・fresh：消した道と、足した道
 * （両方あれば、名前を替えたのかもしれない。通す相手が一緒に変わっても、changed には出ない）。
 */
export function changedRoutes(base, head) {
  const only = (a, b) => [...a.routes.keys()].filter((key) => !b.routes.has(key)).sort();
  const changed = [...head.routes].filter(([key, said]) => base.routes.has(key) && base.routes.get(key) !== said).map(([key]) => key).sort();
  return { changed, gone: only(base, head), fresh: only(head, base) };
}

/** 4：PC のアプリの、管理者権限で動く部分と、インストーラー（場所は、PC のアプリを作るときに決めて足す。それまでは、アプリの全部）。 */
export const DESKTOP_ADMIN_PATHS = ['apps/desktop/'];

/** 道具そのものの版を決めるファイル（変わったら、部品を上げたのと同じに扱う）。 */
export const TOOLCHAIN_FILES = ['.nvmrc', 'rust-toolchain.toml'];

const under = (path, list) => list.some((p) => (p.endsWith('/') ? path.startsWith(p) : path === p));
/** 1 に当たる場所か。 */
export const isMechanism = (path) =>
  under(path, MECHANISM_PATHS) ||
  MECHANISM_NAMES.includes(path.slice(path.lastIndexOf('/') + 1)) ||
  MECHANISM_PREFIXES.some((p) => path.startsWith(p)) ||
  path.split('/').some((seg) => MECHANISM_SEGMENTS.includes(seg.toLowerCase()));

/** リポジトリの中の物（ワークスペースへのリンク）を表す値の頭。登録所の版とは、重ならない。 */
const LINK = 'link:';

/**
 * package-lock.json の中身から、部品の名前 → 版の集まり。
 * ワークスペースへのリンクは「link:場所」として入れる（登録所の部品が、同じ名前のリポジトリの中の物に入れ替わったことを、版の変わりとして拾うため。
 * 新しく足しただけのリンクは、diffPackages が数えない）。ワークスペースそのものの行（apps/web など）は数えない。
 */
export function npmPackages(text) {
  const out = new Map();
  if (!text) return out;
  const lock = JSON.parse(text);
  for (const [key, e] of Object.entries(lock.packages ?? {})) {
    const at = key.lastIndexOf('node_modules/');
    if (at < 0) continue;
    const placed = key.slice(at + 'node_modules/'.length);
    if (e.link) add(out, placed, `${LINK}${String(e.resolved)}`);
    else add(out, e.name ?? placed, String(e.version));
  }
  return out;
}

/** package-lock.json の中身から、リポジトリの package.json が直に頼る部品の名前（承認の画面の例に、先に出す）。 */
export function npmDirect(text) {
  const out = new Set();
  if (!text) return out;
  for (const [key, e] of Object.entries(JSON.parse(text).packages ?? {})) {
    if (key.includes('node_modules/')) continue;
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) for (const name of Object.keys(e[field] ?? {})) out.add(name);
  }
  return out;
}

/** Cargo.lock の中身から、部品の名前 → 版の集まり。出どころ（source）の無いもの（リポジトリの中のクレート）は数えない。 */
export function cargoPackages(text) {
  const out = new Map();
  if (!text) return out;
  for (const block of text.split(/^\[\[package\]\]\s*$/m).slice(1)) {
    const name = block.match(/^name = "([^"]+)"/m)?.[1];
    const version = block.match(/^version = "([^"]+)"/m)?.[1];
    if (name && version && /^source = /m.test(block)) add(out, name, version);
  }
  return out;
}

/** ワークフローの中身（ファイルごと）から、外の Action の「名前 → 固定した版」。リポジトリの中のもの（./）は、場所の判定が拾う。 */
export function actionPins(texts) {
  const out = new Map();
  for (const text of texts) {
    for (const m of (text ?? '').matchAll(/^\s*(?:-\s*)?uses:\s*["']?([^\s"'#@]+)@([^\s"'#]+)/gm)) {
      if (!m[1].startsWith('.')) add(out, m[1], m[2]);
    }
  }
  return out;
}

function add(map, name, version) {
  if (!map.has(name)) map.set(name, new Set());
  map.get(name).add(version);
}

/**
 * 部品の一覧の違い：足した名前と、版の集まりが変わった名前（消しただけの名前は数えない）。
 * リポジトリの中の物（リンク）だけの名前を、新しく足したのは、数えない（外の部品ではない。中身は、場所の判定が見る）。
 * 同じ名前が、登録所の版とリンクのあいだで入れ替わったのは、版が変わったとして数える。
 */
export function diffPackages(base, head) {
  const added = [];
  const changed = [];
  for (const [name, versions] of head) {
    const before = base.get(name);
    if (!before) {
      if (![...versions].every((v) => v.startsWith(LINK))) added.push(name);
    }
    else if ([...versions].some((v) => !before.has(v)) || [...before].some((v) => !versions.has(v))) changed.push(name);
  }
  return { added: added.sort(), changed: changed.sort() };
}

/**
 * 判定する。
 * input.first：前に載せた版が無い（初めて）。
 * input.paths：変わったファイルの場所（名前を変えたものは、前の場所と後の場所の両方）。
 * input.npm・cargo・actions：{ base, head }（上の関数で作った、名前 → 版の集まり）。
 * input.direct：直に頼る部品の名前（例に、先に出す。無くてもよい）。
 * input.routes：{ base, head }（`routeTable` で読んだ、道の表。無くてもよい）。
 * 返すもの：{ kinds: 当てはまった種類の短い名前, lines: 承認の画面に出す行, title: ジョブの名前に出す1行 }。
 */
export function judge(input) {
  if (input.first) {
    const lines = ['初めて本番に載せる（前に載せた版が無いので、比べていない）'];
    return { kinds: ['初めて'], lines, title: title(['初めて']) };
  }
  const kinds = [];
  const lines = [];
  const paths = [...new Set(input.paths)].sort();

  const mechanism = paths.filter(isMechanism);
  if (mechanism.length) {
    kinds.push('仕組み');
    lines.push(`1 本番に出す仕組みを変えた（${count(mechanism)}）`);
  }

  const parts = [];
  for (const [label, key] of [['npm', 'npm'], ['Cargo', 'cargo'], ['Actions', 'actions']]) {
    const d = diffPackages(input[key]?.base ?? new Map(), input[key]?.head ?? new Map());
    if (d.added.length || d.changed.length) {
      const bits = [];
      if (d.added.length) bits.push(`足した ${d.added.length}`);
      if (d.changed.length) bits.push(`版が変わった ${d.changed.length}`);
      const direct = input.direct ?? new Set();
      const names = [...d.added, ...d.changed];
      parts.push(`${label}：${bits.join('・')}（${sample([...names.filter((n) => direct.has(n)), ...names.filter((n) => !direct.has(n))])}）`);
    }
  }
  const toolchains = paths.filter((p) => TOOLCHAIN_FILES.includes(p));
  if (toolchains.length) parts.push(`道具の版：${toolchains.map(shown).join('・')}`);
  if (parts.length) {
    kinds.push('部品');
    lines.push(`2 外の部品を足した・上げた（${parts.join('｜')}）`);
  }

  const auth = paths.filter((p) => under(p, AUTH_PATHS));
  const access = auth.length ? [count([...auth.filter(isPasted), ...auth.filter((p) => !isPasted(p))])] : [];
  if (input.routes) {
    const { base, head } = input.routes;
    const { changed, gone, fresh } = changedRoutes(base, head);
    const named = (keys) => `${keys.length}（${sample(keys, (key) => key.replace(/\S+$/, (path) => shown(path)))}）`;
    if (changed.length) access.push(`前からある道の、通す相手か止め方を変えた ${named(changed)}`);
    if (gone.length && fresh.length) access.push(`道を消して、別の道を足した。消した ${named(gone)}・足した ${named(fresh)}`);
    // 読めない書き方の道があるか、どちらかの表が丸ごと読めなければ、比べられていないと分かるように、行にする。
    if (base.odd || head.odd || !base.routes.size || !head.routes.size) access.push('道の表に、この道具が読めない所がある');
  }
  if (access.length) {
    kinds.push('ログイン権限');
    lines.push(`3 ログイン・権限・管理者の画面に触れた（${access.join('｜')}）`);
  }

  const desktop = paths.filter((p) => under(p, DESKTOP_ADMIN_PATHS));
  if (desktop.length) {
    kinds.push('PCアプリ');
    lines.push(`4 計測アプリの管理者権限の部分か、インストーラーに触れた（${count(desktop)}）`);
  }
  return { kinds, lines, title: title(kinds) };
}

/**
 * 承認の画面に出す名前。ファイルの場所と部品の名前は、変更を書いた側が決められる字なので、ふつうの字だけの名前のほかは、字を出さない
 * （改行や記号で、行を足したり、出力の形を壊したりさせない）。数は、名前がどうでも数える。
 */
const PLAIN = /^[A-Za-z0-9._/@+-]{1,200}$/;
export const shown = (name) => (PLAIN.test(name) ? name : '（ふつうでない字を含む名前）');

const count = (list) => `${list.length} ファイル。${sample(list)}`;
const sample = (list, name = shown) => list.slice(0, 3).map((one) => name(one)).join('・') + (list.length > 3 ? ` ほか ${list.length - 3}` : '');
const title = (kinds) => (kinds.length ? `${PRODUCTION_JOB_PREFIX}危ない種類の変更 ${kinds.length}：${kinds.join('・')}` : `${PRODUCTION_JOB_PREFIX}危ない種類の変更：なし`);
