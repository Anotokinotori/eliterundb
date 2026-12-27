// 組み立てたものを、書き出す前に確かめる（DK-0086・DK-0089）。vite.config.ts が使い、見つけたら組み立てを止める。
//
// - 見本の画面（sample/）と、試験のための作り物（`testing.ts`・`fakes.ts`・`fake-….ts`・`….test.ts`）が、配る束に入っていない。
// - 応答のヘッダー（public/_headers の Content-Security-Policy。DK-0034）が止める形が、CSS と HTML に無い：
//   サイトの外の道・data: の埋め込み・HTML の中にじかに書いたスタイルとスクリプト。止まるのは載せた先でだけなので、ここで気づく。
// - ページが読む CSS の、層の順が、design/index.css の決めた順のまま（束の分け方が変わると、部品の CSS が先に来て、見た目の全部が崩れる）。
// - 別のスレッド（Worker）の束は、Vite が、ページの束とは別に組み立てる。vite.config.ts の `worker.plugins` にも差し込んで、同じに見る。
// 限り：JavaScript が、動いてから作る物は見ない。
import type { Plugin } from 'vite';

/** 書き出す前の1つ分。ここで見る所だけ。 */
export type BundleItem = { type: 'chunk'; moduleIds: string[] } | { type: 'asset'; source: string | Uint8Array };

/** 配る束に、入ってはいけないファイル。リポジトリの中のものだけを見る（外の部品の、同じ名前のファイルは、見ない）。 */
const KEPT_OUT: readonly (readonly [RegExp, string])[] = [
  [/[\\/]apps[\\/]web[\\/]sample[\\/]/, '見本の画面のファイル'],
  [/^(?!.*[\\/]node_modules[\\/]).*[\\/](?:testing|fakes?|fake-[^\\/]+|[^\\/]+\.test)\.tsx?$/, '試験のための作り物'],
];

/** CSS の層の順（design/index.css の頭）。強さは、はじめに出た順で決まる。 */
const LAYERS = ['theme', 'base', 'components', 'utilities'];

/** 道が、サイトの中か（/ で始まる道か、相対の道。// と、http: や data: などは外）。 */
const inside = (href: string) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim());
const text = (source: string | Uint8Array) => (typeof source === 'string' ? source : new TextDecoder().decode(source));

function cssProblems(css: string) {
  const problems: string[] = [];
  // 見るのは頭だけ。終わりの引用符とかっこまでを読もうとすると、中に別の引用符を持つ data: を、見落とす。
  for (const m of css.matchAll(/url\(\s*["']?\s*([^"')\s]*)/gi)) {
    const href = m[1] ?? '';
    if (!inside(href)) problems.push(`CSS が、サイトの外か、埋め込みを指しています（${href.slice(0, 60)}）。`);
  }
  if (/@import\b/.test(css)) problems.push('CSS に @import が残っています。');
  return problems;
}

function htmlProblems(source: string) {
  const problems: string[] = [];
  const html = source.replace(/<!--[\s\S]*?-->/g, '');
  if (/<style\b/i.test(html) || /\sstyle\s*=/i.test(html)) problems.push('HTML の中に、じかに書いたスタイルがあります。');
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (!/\ssrc\s*=/i.test(m[1] ?? '') || (m[2] ?? '').trim() !== '') problems.push('HTML の中に、じかに書いたスクリプトがあります。');
  }
  if (/<[^>]*\son[a-z]+\s*=/i.test(html)) problems.push('HTML の中に、じかに書いたスクリプト（on… の属性）があります。');
  for (const m of html.matchAll(/\s(src|href|srcset|poster|action)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi)) {
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    const outside = (/^srcset$/i.test(m[1] ?? '') ? value.split(',') : [value]).find((href) => !inside(href));
    if (outside !== undefined) problems.push(`HTML が、サイトの外を指しています（${outside.trim().slice(0, 60)}）。`);
  }
  return problems;
}

function layerProblems(html: string, bundle: Record<string, BundleItem>) {
  const read: string[] = [];
  for (const [link] of html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/gi)) {
    const href = /\bhref="([^"]*)"/i.exec(link)?.[1] ?? '';
    if (!inside(href)) continue; // htmlProblems が言う
    const item = bundle[href.replace(/^\//, '')];
    if (item?.type !== 'asset') return [`ページが読む CSS が、組み立てたものの中に見つかりません（${href}）。層の順を、確かめられません。`];
    read.push(text(item.source));
  }
  const names = [...read.join('\n').matchAll(/@layer\s+([^{;]+)/g)].flatMap((m) => (m[1] ?? '').split(',').map((name) => name.trim()));
  const met = [...new Set(names)].filter((name) => LAYERS.includes(name));
  const right = LAYERS.filter((name) => met.includes(name));
  return met.join() === right.join() ? [] : [`CSS の層の順が変わっています（${met.join('、')}。はずは ${right.join('、')}）。入口より先に、部品の CSS が読まれています。`];
}

/** bundle：書き出す前の一覧（名前 → 中身）。返すもの：問題の文の一覧。 */
export function bundleProblems(bundle: Record<string, BundleItem>) {
  const problems: string[] = [];
  for (const [name, item] of Object.entries(bundle)) {
    if (item.type === 'chunk') {
      for (const [kept, what] of KEPT_OUT) {
        const found = item.moduleIds.find((id) => kept.test(id.replace(/\?.*$/, '')));
        if (found) problems.push(`${name}：${what}が入っています（${found.split(/[\\/]/).slice(-2).join('/')}）。`);
      }
    } else if (name.endsWith('.css')) {
      problems.push(...cssProblems(text(item.source)).map((p) => `${name}：${p}`));
    } else if (name.endsWith('.html')) {
      if (name !== 'index.html') problems.push(`${name}：配る HTML は、index.html だけです。`);
      problems.push(...[...htmlProblems(text(item.source)), ...layerProblems(text(item.source), bundle)].map((p) => `${name}：${p}`));
    }
  }
  return problems;
}

/** Vite に差し込む部品。worker：別のスレッド（Worker）の束の側に差し込むとき（HTML は、もともと無い）。 */
export function bundleGuard({ worker = false } = {}): Plugin {
  return {
    name: 'erd-bundle-guard',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        if (!worker && !bundle['index.html']) this.error('組み立てたものの確かめ（scripts/bundle-guard.ts）：index.html が、まだありません（確かめる順番が違う）。');
        const problems = bundleProblems(bundle);
        if (problems.length) this.error(`組み立てたものの確かめ（scripts/bundle-guard.ts）：\n- ${problems.join('\n- ')}`);
      },
    },
  };
}
