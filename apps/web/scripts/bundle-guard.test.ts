import { expect, test } from 'vitest';
import { bundleProblems } from './bundle-guard.ts';

const html = (body: string) => ({ 'index.html': { type: 'asset' as const, source: `<!doctype html><html><head>${body}</head></html>` } });
const css = (source: string) => ({ 'assets/a.css': { type: 'asset' as const, source } });

test('ふつうの束は通す', () => {
  expect(
    bundleProblems({
      ...html('<!-- <style> の話 --><script type="module" src="/assets/index.js"></script><link rel="stylesheet" href="/assets/a.css"><img src=/a.png srcset="/a.png 1x, /b.png 2x" alt="on = 1">'),
      ...css('@font-face{src:url(/assets/a.woff2)format("woff2")}.a{background:url("./b.svg")}'),
      'assets/index.js': { type: 'chunk', moduleIds: ['C:/x/apps/web/src/main.tsx', '/x/node_modules/sample/index.js', '/x/node_modules/some/fakes.ts', 'C:/x/packages/sync/src/testing-notes.ts', '/x/apps/web/src/fakes.css'] },
    }),
  ).toEqual([]);
});

test.each([
  ['見本の画面', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['C:\\x\\apps\\web\\sample\\page.tsx'] } }],
  ['試験の作り物（同期の部品）', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['C:\\x\\packages\\sync\\src\\testing.ts'] } }],
  ['試験の作り物（端末の側）', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['/x/apps/web/src/sync/fakes.ts?v=1'] } }],
  ['試験の作り物（作り物のデータ）', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['/x/apps/mapdata/src/fake-official.ts'] } }],
  ['試験そのもの', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['/x/apps/web/src/App.test.tsx'] } }],
  ['見本の HTML', { 'sample/index.html': { type: 'asset' as const, source: '<html></html>' } }],
  ['data: の埋め込み', css('.a{background:url(data:image/svg+xml;base64,AA)}')],
  ['中に別の引用符を持つ data:', css(`.a{background:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3C/svg%3E")}`)],
  ['外の書体', css("@font-face{src:url('https://example.com/a.woff2')}")],
  ['// の道', css('.a{background:url(//example.com/a.png)}')],
  ['残った @import', css('@import "/b.css";')],
  ['バイトのままの CSS', { 'assets/a.css': { type: 'asset' as const, source: new TextEncoder().encode('.a{background:url(data:,)}') } }],
  ['じかのスタイル', html('<style>.a{}</style>')],
  ['style の属性', html('<div style="color:red"></div>')],
  ['じかのスクリプト', html('<script>go()</script>')],
  ['外のスクリプト', html('<script src="https://example.com/a.js"></script>')],
  ['外のスタイル', html('<link rel="stylesheet" href="//example.com/a.css">')],
  ['引用符の無い外の道', html('<img src=https://example.com/a.png>')],
  ['並べた画像の1つが外', html('<img srcset="/a.png 1x, https://example.com/b.png 2x">')],
  ['on… の属性', html('<body onload="go()">')],
])('止める：%s', (_what, bundle) => {
  expect(bundleProblems(bundle)).toHaveLength(1);
});
