import { expect, test } from 'vitest';
import { bundleProblems } from './bundle-guard.ts';

const html = (body: string) => ({ 'index.html': { type: 'asset' as const, source: `<!doctype html><html><head>${body}</head></html>` } });
const css = (source: string) => ({ 'assets/a.css': { type: 'asset' as const, source } });

test('ふつうの束は通す', () => {
  expect(
    bundleProblems({
      ...html('<!-- <style> の話 --><script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/a.css">'),
      ...css('@font-face{src:url(/assets/a.woff2)format("woff2")}.a{background:url("./b.svg")}'),
      'assets/index.js': { type: 'chunk', moduleIds: ['C:/x/apps/web/src/main.tsx', '/x/node_modules/sample/index.js'] },
    }),
  ).toEqual([]);
});

test.each([
  ['見本の画面', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['C:\\x\\apps\\web\\sample\\page.tsx'] } }],
  ['見本の HTML', { 'sample/index.html': { type: 'asset' as const, source: '<html></html>' } }],
  ['data: の埋め込み', css('.a{background:url(data:image/svg+xml;base64,AA)}')],
  ['外の書体', css("@font-face{src:url('https://example.com/a.woff2')}")],
  ['// の道', css('.a{background:url(//example.com/a.png)}')],
  ['残った @import', css('@import "/b.css";')],
  ['バイトのままの CSS', { 'assets/a.css': { type: 'asset' as const, source: new TextEncoder().encode('.a{background:url(data:,)}') } }],
  ['じかのスタイル', html('<style>.a{}</style>')],
  ['style の属性', html('<div style="color:red"></div>')],
  ['じかのスクリプト', html('<script>go()</script>')],
  ['外のスクリプト', html('<script src="https://example.com/a.js"></script>')],
  ['外のスタイル', html('<link rel="stylesheet" href="//example.com/a.css">')],
])('止める：%s', (_what, bundle) => {
  expect(bundleProblems(bundle)).toHaveLength(1);
});
