// 組み立てたものを、書き出す前に確かめる（DK-0086・DK-0089）。vite.config.ts が使い、見つけたら組み立てを止める。
//
// - 見本の画面（sample/）のファイルが、配る束に入っていない。
// - 応答のヘッダー（public/_headers の Content-Security-Policy。DK-0034）が止める形が、CSS と HTML に無い：
//   サイトの外の道・data: の埋め込み・HTML の中にじかに書いたスタイルとスクリプト。止まるのは載せた先でだけなので、ここで気づく。
// 限り：JavaScript が、動いてから作る物は見ない。
import type { Plugin } from 'vite';

/** 書き出す前の1つ分。ここで見る所だけ。 */
export type BundleItem = { type: 'chunk'; moduleIds: string[] } | { type: 'asset'; source: string | Uint8Array };

/** 道が、サイトの中か（/ で始まる道か、相対の道。// と、http: や data: などは外）。 */
const inside = (href: string) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(href.trim());
const text = (source: string | Uint8Array) => (typeof source === 'string' ? source : new TextDecoder().decode(source));

function cssProblems(css: string) {
  const problems: string[] = [];
  for (const m of css.matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/g)) {
    const href = m[2] ?? '';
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
  for (const m of html.matchAll(/\s(?:src|href)\s*=\s*(["'])(.*?)\1/gi)) {
    const href = m[2] ?? '';
    if (!inside(href)) problems.push(`HTML が、サイトの外を指しています（${href.slice(0, 60)}）。`);
  }
  return problems;
}

/** bundle：書き出す前の一覧（名前 → 中身）。返すもの：問題の文の一覧。 */
export function bundleProblems(bundle: Record<string, BundleItem>) {
  const problems: string[] = [];
  for (const [name, item] of Object.entries(bundle)) {
    if (item.type === 'chunk') {
      const sample = item.moduleIds.find((id) => /[\\/]apps[\\/]web[\\/]sample[\\/]/.test(id));
      if (sample) problems.push(`${name}：見本の画面のファイルが入っています（${sample.split(/[\\/]/).slice(-2).join('/')}）。`);
    } else if (name.endsWith('.css')) {
      problems.push(...cssProblems(text(item.source)).map((p) => `${name}：${p}`));
    } else if (name.endsWith('.html')) {
      if (name !== 'index.html') problems.push(`${name}：配る HTML は、index.html だけです。`);
      problems.push(...htmlProblems(text(item.source)).map((p) => `${name}：${p}`));
    }
  }
  return problems;
}

/** Vite に差し込む部品。 */
export function bundleGuard(): Plugin {
  return {
    name: 'erd-bundle-guard',
    apply: 'build',
    enforce: 'post',
    generateBundle: {
      order: 'post',
      handler(_options, bundle) {
        if (!bundle['index.html']) this.error('組み立てたものの確かめ（scripts/bundle-guard.ts）：index.html が、まだありません（確かめる順番が違う）。');
        const problems = bundleProblems(bundle);
        if (problems.length) this.error(`組み立てたものの確かめ（scripts/bundle-guard.ts）：\n- ${problems.join('\n- ')}`);
      },
    },
  };
}
