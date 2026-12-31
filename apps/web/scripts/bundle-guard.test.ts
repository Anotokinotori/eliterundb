import { resolveConfig } from 'vite';
import { expect, test } from 'vitest';
import { type BundleItem, bundleGuard, bundleProblems } from './bundle-guard.ts';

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
  ['試験の作り物（1つだけのもの）', { 'assets/index.js': { type: 'chunk' as const, moduleIds: ['/x/apps/web/src/api/fake.ts'] } }],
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

test('ページが読む CSS の、層の順を見る（はじめに出た順）。ページが読まない CSS は、見ない', () => {
  const sheet = (source: string) => ({ type: 'asset' as const, source });
  const all = sheet('@layer properties{a{}}@layer theme{a{}}@layer base{a{}}@layer components{a{}}@layer utilities{a{}}');
  const part = sheet('@layer components{b{}}');
  const reads = (...names: string[]) => bundleProblems({ ...html(names.map((name) => `<link rel="stylesheet" crossorigin href="/assets/${name}.css">`).join('')), 'assets/all.css': all, 'assets/part.css': part, 'assets/said.css': sheet('@layer theme, base, components, utilities;') });
  expect(reads('all')).toEqual([]);
  expect(reads('all', 'part')).toEqual([]);
  expect(reads('said', 'part', 'all')).toEqual([]);
  expect(reads('part', 'all')).toEqual(['index.html：CSS の層の順が変わっています（components、theme、base、utilities。はずは theme、base、components、utilities）。入口より先に、部品の CSS が読まれています。']);
  // 置き場所が替わって見つからないときは、だまって通さない。
  expect(reads('all', 'gone')).toEqual(['index.html：ページが読む CSS が、組み立てたものの中に見つかりません（/assets/gone.css）。層の順を、確かめられません。']);
});

/** 差し込む部品の、書き出す前の所を、そのまま呼ぶ。止めたら、その文を投げる。 */
function write(plugin: unknown, bundle: Record<string, BundleItem>) {
  const { generateBundle } = plugin as { generateBundle?: unknown };
  const { handler } = generateBundle as { handler: (this: { error: (message: string) => never }, options: unknown, bundle: unknown) => void };
  const error = (message: string): never => {
    throw new Error(message);
  };
  handler.call({ error }, {}, bundle);
}

const plain = { 'assets/a.js': { type: 'chunk' as const, moduleIds: ['/x/apps/web/src/load-detect/worker.ts'] } };
const fake = { 'assets/a.js': { type: 'chunk' as const, moduleIds: ['/x/packages/domain/src/testing.ts'] } };

test('ページの束には、index.html が要る。別のスレッド（Worker）の束には、もともと無い。どちらも、試験の作り物は止める', () => {
  expect(() => write(bundleGuard(), plain)).toThrow('index.html が、まだありません');
  expect(() => write(bundleGuard(), { ...html(''), ...plain })).not.toThrow();
  expect(() => write(bundleGuard(), { ...html(''), ...fake })).toThrow('試験のための作り物が入っています（src/testing.ts）');
  expect(() => write(bundleGuard({ worker: true }), plain)).not.toThrow();
  expect(() => write(bundleGuard({ worker: true }), fake)).toThrow('試験のための作り物が入っています（src/testing.ts）');
});

test('組み立ての設定は、ページの束にも、別のスレッドの束にも、この確かめを差し込んでいる', async () => {
  const web = decodeURIComponent(new URL('../', import.meta.url).pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
  const config = await resolveConfig({ root: web, configFile: `${web}vite.config.ts`, logLevel: 'silent' }, 'build');
  const page = config.plugins.find((p) => p.name === 'erd-bundle-guard');
  const worker = (await config.worker.plugins([])).plugins.find((p) => p.name === 'erd-bundle-guard');
  expect(() => write(page, plain)).toThrow('index.html が、まだありません');
  expect(() => write(worker, plain)).not.toThrow();
  expect(() => write(worker, fake)).toThrow('試験のための作り物が入っています（src/testing.ts）');
});
