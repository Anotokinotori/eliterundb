// 置き場所の Worker（apps/pictures・apps/mapdata）の設定に、書いてよいものだけが書いてあるかを確かめる、読むだけの関数（DK-0121・DK-0123）。
//
// この2つは、人の承認なしで載る（.github/workflows/weekly.yml）。静的なファイルだけを配り、プログラム（main）も、ほかのものへの結び付けも、持たない。
// 書いてよい欄を決めておき、知らない欄は、どれも止める。足すときは、決め事と、この一覧を、一緒に直す。
// 部品を読み込まない（部品を入れていない所でも動く）。

/** 書いてよい欄。入れ物の欄は、中に書いてよい欄も決める。 */
const ALLOWED = {
  $schema: null,
  name: null,
  compatibility_date: null,
  workers_dev: null,
  preview_urls: null,
  assets: ['directory', 'html_handling', 'not_found_handling'],
  send_metrics: null,
  dependencies_instrumentation: ['enabled'],
  observability: ['enabled'],
  logpush: null,
  dev: ['ip', 'port'],
};

const isPlain = (value) => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 置き場所の設定1つ（`worker`：フォルダの名前。`text`：wrangler.jsonc の中身）の、問題の文の配列を返す（空なら、問題なし）。 */
export function hostingProblems(worker, text) {
  const file = `apps/${worker}/wrangler.jsonc`;
  let config;
  try {
    // 注釈は、行の頭の // だけ（この2つの設定の書き方。ほかの書き方なら、読めずに止まる）。
    config = JSON.parse(text.replaceAll(/^\s*\/\/.*$/gm, ''));
  } catch {
    return [`${file}：読めません（注釈は、行の頭の // だけで書きます）。`];
  }
  if (!isPlain(config)) return [`${file}：設定の形でありません。`];
  const problems = [];
  for (const [key, value] of Object.entries(config)) {
    if (!Object.hasOwn(ALLOWED, key)) {
      problems.push(`${file}：「${key}」は、書けません（承認なしで載る Worker は、静的なファイルだけを配ります。DK-0121）。`);
      continue;
    }
    const inner = ALLOWED[key];
    if (inner === null) {
      if (typeof value === 'object') problems.push(`${file}：「${key}」に、入れ物は書けません。`);
    } else if (!isPlain(value)) {
      problems.push(`${file}：「${key}」は、入れ物で書きます。`);
    } else {
      for (const [name, one] of Object.entries(value)) if (!inner.includes(name) || typeof one === 'object') problems.push(`${file}：「${key}.${name}」は、書けません（DK-0121）。`);
    }
  }
  if (config.name !== worker) problems.push(`${file}：Worker の名前は、「${worker}」です。`);
  if (config.assets?.directory !== 'dist') problems.push(`${file}：配るのは、道具が作る dist だけです。`);
  return problems;
}
