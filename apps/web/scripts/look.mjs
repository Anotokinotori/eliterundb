// 見本の画面を、本物のブラウザで動かして確かめ、いくつかの幅で撮る（DK-0089）。手元だけで使う。
//
//   npm run look -w @eliterundb/web                      3つのブラウザで動きを確かめ、画面を撮る（メモリの空きがあれば、同時に走らせる）
//   npm run look -w @eliterundb/web -- chromium          1つのブラウザだけ
//   npm run look -w @eliterundb/web -- chromium --only タブ
//                                                        名前に「タブ」が入る確かめだけ（撮らない）
//   npm run look -w @eliterundb/web -- --beside <見本の道> <並べる画面の URL>
//                                                        2つを同じ幅で撮り、左右に並べた1枚にする（左が、いま作っているもの）
//
// - 見本の画面を、配る束と同じ組み立て方で別の場所に組み立て、応答のヘッダー（public/_headers）を付けて配る。
//   本番でだけ止まる物（差し込んだスタイル・外への通信など）に、手元で気づくため。
// - 撮ったものは .look/（Git に入らない）。並べる相手には、公開してはいけない絵が写ることがあるので、外に出さない。
// - ブラウザは npx playwright install で入れる。
import { fork } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { freemem } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import * as playwright from 'playwright';
import { build, preview } from 'vite';
import { fonts } from './fonts.ts';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(WEB, '.look');
const SITE = join(OUT, 'site');
const PORT = 4290;
const HOME = `http://localhost:${PORT}/sample/`;
/** 撮る幅（スマホ・タブレット・PC。UI-DEC-0123）と、はみ出しだけを見る幅。 */
const SHOTS = [390, 768, 1440];
const WIDTHS = [320, 360, 390, 720, 768, 1024, 1440, 1920];
/** メモリの空きが、これより少なければ、ブラウザを1つずつ走らせる（3つを同時に走らせると、2.5GB ほど使う）。 */
const ROOM = 3 * 2 ** 30;

const args = process.argv.slice(2);
/** 自分が、`apart` で起こした子か（サーバーは、親が立てている）。 */
const served = args.at(-1) === '--served';
if (served) args.pop();
const onlyAt = args.indexOf('--only');
const only = onlyAt < 0 ? '' : (args.splice(onlyAt, 2)[1] ?? '');

function headers() {
  const all = {};
  let on = false;
  for (const line of readFileSync(join(WEB, 'public/_headers'), 'utf8').split('\n')) {
    if (/^\S/.test(line)) on = line.trim() === '/*';
    const m = on && line.match(/^\s+([\w-]+):\s*(.+?)\s*$/);
    if (m) all[m[1]] = m[2];
  }
  if (!all['Content-Security-Policy']) throw new Error('public/_headers から、Content-Security-Policy が読めません。');
  return all;
}

async function serve() {
  await build({
    root: WEB,
    configFile: false,
    logLevel: 'warn',
    plugins: [react(), tailwindcss(), fonts()],
    build: { outDir: SITE, emptyOutDir: true, assetsInlineLimit: 0, rolldownOptions: { input: join(WEB, 'sample/index.html') } },
  });
  return preview({ root: WEB, configFile: false, appType: 'mpa', logLevel: 'warn', build: { outDir: SITE }, preview: { port: PORT, strictPort: true, headers: headers() } });
}

const failures = [];
let engine = '';
let done = 0;
function same(what, got, want = true) {
  done++;
  if (JSON.stringify(got) === JSON.stringify(want)) return;
  failures.push(`${engine}：${what}（${JSON.stringify(got)}。はずは ${JSON.stringify(want)}）`);
}

/**
 * want になるまで（長くて5秒）待って、そのときの値を返す。幅や字が替わったあとの並べ直しは、測ったあとのコマで起き、WebKit では、1秒を超えることがある。
 * 替わる前から want と同じなら、替わるのを待たずに通る。前と違う want になる順に並べて使う。
 */
async function until(get, want) {
  const end = Date.now() + 5000;
  let got = await get();
  while (JSON.stringify(got) !== JSON.stringify(want) && Date.now() < end) {
    await new Promise((r) => setTimeout(r, 50));
    got = await get();
  }
  return got;
}

/** 画面を開き、中身と書体が出るまで待つ。止められた物・エラーを集める。 */
async function open(browser, { width = 1440, height = 900, url = HOME, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ja-JP', ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.troubles = [];
  page.on('pageerror', (e) => page.troubles.push(e.message));
  page.on('console', (m) => {
    // 見本には、わざと届かない画像が1つある。
    // 別の画面へ移ると、取りかけの書体が止まる。Firefox は、それもエラーとして知らせる（2152398850 は、途中でやめた、の番号）。
    if (m.type() === 'error' && !/404|none\.svg|download failed.*status=2152398850/.test(m.text() + m.location().url)) page.troubles.push(m.text());
  });
  page.on('request', (r) => {
    if (!r.url().startsWith('http://localhost:') && !r.url().startsWith('blob:')) page.troubles.push(`外への通信：${r.url()}`);
  });
  await page.goto(url);
  if (url.startsWith(HOME)) await page.locator('html[data-fonts=ready]').waitFor({ state: 'attached' });
  return page;
}

const still = (page) => page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'));
const focusIn = (page, selector) => page.evaluate((s) => document.activeElement?.closest(s) !== null && document.activeElement !== document.body, selector);
const overflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
const part = (page, name) => page.locator(`[data-part="${name}"]`);
const focused = (page) => page.evaluate(() => document.activeElement?.textContent);
/** 焦点のある物の、読み上げの名前（アイコンだけのボタンも）。 */
const focusedName = (page) => page.evaluate(() => document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent);
/** 画面で折れたとおりの、行ごとの字（読み上げだけの字は除く）。 */
const lines = (at) =>
  at.evaluate((el) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    const rows = [];
    let y;
    for (let text = walk.nextNode(); text; text = walk.nextNode()) {
      if (text.parentElement.closest('.sr-only')) continue;
      for (let i = 0; i < text.length; i++) {
        range.setStart(text, i);
        range.setEnd(text, i + 1);
        const { top } = range.getBoundingClientRect();
        if (y === undefined || Math.abs(top - y) > 4) rows.push('');
        y = top;
        rows[rows.length - 1] += text.data[i];
      }
    }
    return rows;
  });
/** Tab を続けて送り、焦点が、ずっと入れ物（selector）の中にあるかを見る。 */
async function tabStays(page, selector, times = 8) {
  const order = [];
  for (let i = 0; i < times; i++) {
    await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
    // 端では、見えない番人の上を通ってから、反対の端へ折り返す。番人の上に留まったら、中に戻れていない。
    const moved = await page.waitForFunction(() => !document.activeElement?.hasAttribute('data-base-ui-focus-guard'), null, { timeout: 1000 }).then(() => true, () => false);
    order.push(moved && (await focusIn(page, selector)));
  }
  return order.every(Boolean);
}
/** 2枚の画像で、色が違う点の数。 */
async function changed(page, before, after) {
  const blank = await page.context().newPage();
  const count = await blank.evaluate(async (files) => {
    const [a, b] = await Promise.all(files.map(async (data) => {
      const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
      const draw = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
      draw.drawImage(image, 0, 0);
      return draw.getImageData(0, 0, image.width, image.height).data;
    }));
    let n = 0;
    for (let i = 0; i < a.length; i += 4) if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) > 300) n++;
    return n;
  }, [before, after].map((file) => file.toString('base64')));
  await blank.close();
  return count;
}
/** 画面のその範囲に写っている、いちばん暗い色と、いちばん明るい色の、明るさ（WCAG の相対輝度）。byRow なら、横の段ごと。 */
async function shades(page, clip, byRow = false) {
  const troubles = page.troubles.length;
  const file = await page.screenshot({ clip });
  await page.waitForTimeout(50);
  page.troubles.length = troubles; // 撮る道具が差し込むスタイルを、WebKit では、ヘッダーが止める。部品のものではない
  const blank = await page.context().newPage();
  const rows = await blank.evaluate(async ([data, split]) => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), (c) => c.charCodeAt(0))]));
    const draw = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d');
    draw.drawImage(image, 0, 0);
    const { data: dots } = draw.getImageData(0, 0, image.width, image.height);
    const line = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4);
    const all = Array.from({ length: split ? image.height : 1 }, () => [1, 0]);
    for (let i = 0; i < dots.length; i += 4) {
      const light = 0.2126 * line(dots[i]) + 0.7152 * line(dots[i + 1]) + 0.0722 * line(dots[i + 2]);
      const row = all[split ? Math.floor(i / 4 / image.width) : 0];
      [row[0], row[1]] = [Math.min(row[0], light), Math.max(row[1], light)];
    }
    return all;
  }, [file.toString('base64'), byRow]);
  await blank.close();
  return byRow ? rows : rows[0];
}
const openAt = (name) => `${HOME}?open=${name}`;
/** 見本の入れ物が、閉じると知らせた回数。 */
const closes = (page, name = 'closes') => page.evaluate((key) => Number(document.documentElement.dataset[key] ?? 0), name);
/** 画面の中に、知らせを1つ出す。文の真ん中の点を返す。 */
async function showNotice(page, notice = { tone: 'fail', text: '記録を送れませんでした' }) {
  await page.evaluate((n) => window.notify({ ...n, ...(n.action && { action: { label: n.action, onClick: () => { document.documentElement.dataset.done = String(Number(document.documentElement.dataset.done ?? 0) + 1); } } }) }), notice);
  const text = page.locator('[data-notice] p', { hasText: notice.text });
  await text.waitFor();
  await still(page);
  const box = await text.boundingBox();
  return [box.x + 10, box.y + box.height / 2];
}
/** 入れ物の見出しの字を選び取って、外の点で放す。 */
async function dragOut(page, box, x, y, what = '[role=heading], h1, h2') {
  const from = await box.locator(what).first().boundingBox();
  await page.evaluate(() => getSelection().removeAllRanges()); // 選んである字の上で押すと、その字を運ぶ操作になる
  await page.mouse.move(from.x + 4, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(300);
}
/** 指で押せる広さが 44px に足りない物。 */
const tooNarrow = (page, scope) =>
  page.evaluate((within) => {
    const found = [];
    for (const el of document.querySelectorAll(`${within} :is(button, input, select, textarea, a[class])`)) {
      if (el.disabled || (el.matches('a') && getComputedStyle(el).display !== 'inline-flex')) continue; // 文の中のリンクは除く
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const box = (el.matches('input[type=checkbox], input[type=radio]') ? el.closest('label') : el).getBoundingClientRect();
      const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
      const hit = (px, py) => { const at = document.elementFromPoint(px, py); return at && (at === el || el.contains(at) || at.closest('label')?.contains(el)); };
      const need = 21;
      if (![[x - need, y], [x + need, y], [x, y - need], [x, y + need]].every(([a, b]) => hit(a, b))) found.push(`${el.getAttribute('aria-label') ?? el.closest('label')?.textContent ?? el.textContent}：${Math.round(box.width)}×${Math.round(box.height)}`);
    }
    return found;
  }, scope);

/** 見本の、遅れて外れる札（`group` は、その並び）。 */
const lateChips = (page, group) => {
  const chip = (name) => group.getByRole('button', { name: `${name} を外す` });
  return {
    drop: async (name) => {
      await chip(name).focus();
      await page.keyboard.press('Enter');
    },
    /** 外れたあとの、焦点のある所（部品が移すのは、2コマあと。借りた部品が、あとから移し直さないかも見るので、長めに待つ）。 */
    after: async (name) => {
      await chip(name).waitFor({ state: 'detached' });
      return page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => { const at = document.activeElement; r(at === document.body ? 'どこにも無い' : (at.getAttribute('aria-label') ?? at.textContent)); }), 150)));
    },
  };
};
/** 後ろの2つを、順に外して、それぞれのあとの、焦点のある所。 */
const dropTwo = async (page, group) => {
  const { drop, after } = lateChips(page, group);
  await drop('PC+PC');
  const first = await after('PC+PC');
  await drop('Budget');
  return [first, await after('Budget')];
};

const CHECKS = {
  async 'はみ出さない'(browser) {
    const page = await open(browser);
    // 切替は、幅が替わったあとに名前を測り直し、次のコマで並べ直す。前の並びのまま「はみ出さない」と見ないように、少し待ってから見る。
    const settled = async () => {
      await page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 50)));
      return until(() => overflow(page), 0);
    };
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      same(`幅 ${width} で、横にはみ出さない`, await settled(), 0);
    }
    // 字を 2倍 にしたとき（端末やブラウザの字の大きさの設定）。
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      same(`字が2倍でも、幅 ${width} で、横にはみ出さない`, await settled(), 0);
    }
    // 中央の入れ物が、画面より高くなるとき（字が大きく、キーボードが出ているスマホなど）。
    await page.setViewportSize({ width: 320, height: 260 });
    await page.goto(openAt('confirm'));
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
    await page.getByRole('dialog').waitFor();
    await still(page);
    same('中央の入れ物が、低い画面でも収まり、中を送れる', await page.getByRole('dialog').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.top >= 0, r.bottom <= innerHeight, el.scrollHeight > el.clientHeight]; }), [true, true, true]);
    // 出て消える知らせ：狭い幅・大きな字でも、画面の中に収まり、文と押せる物が、欠けない。
    for (const [width, height, size] of [[320, 568, '100%'], [390, 844, '200%'], [1440, 900, '200%']]) {
      await page.setViewportSize({ width, height });
      await page.goto(HOME);
      await page.evaluate((s) => document.documentElement.style.setProperty('font-size', s), size);
      await showNotice(page, { tone: 'fail', text: '記録を送れませんでした。入力したものは、この端末に残っています', action: 'もう一度送る' });
      await showNotice(page, { text: 'https://example.com/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa を消しました', action: '取り消す' });
      same(`知らせが、${width}×${height}・字 ${size} で収まる`, await page.evaluate(() => [...document.querySelectorAll('[data-notice]')].flatMap((plate) => {
        const r = plate.getBoundingClientRect();
        const out = [...plate.querySelectorAll('p, button')].filter((el) => { const b = el.getBoundingClientRect(); return b.left < r.left || b.right > r.right + 0.5 || b.top < r.top || b.bottom > r.bottom + 0.5 || el.scrollWidth > el.clientWidth + 1; });
        return [r.left < 8 && '左に出る', r.right > innerWidth - 8 && '右に出る', r.bottom > innerHeight && '下に出る', ...out.map((el) => `欠ける：${el.textContent}`)].filter(Boolean);
      })), []);
    }
    // 重ねて開く入れ物：画面の中に収まり、中身が横にはみ出さず、頭と足が見えている。
    for (const name of ['prep', 'form', 'detail&layer', 'intro', 'stopped', 'confirm']) {
      for (const [width, height, size] of [[320, 568, '100%'], [390, 844, '200%'], [844, 390, '100%'], [844, 390, '200%'], [1440, 900, '200%']]) {
        await page.setViewportSize({ width, height });
        await page.goto(openAt(name));
        await page.evaluate((s) => document.documentElement.style.setProperty('font-size', s), size);
        await page.getByRole('dialog').last().waitFor();
        await still(page);
        const wrong = await page.evaluate(() => {
          const box = [...document.querySelectorAll('[role=dialog]')].at(-1);
          const r = box.getBoundingClientRect();
          const bars = [...box.querySelectorAll(':scope > header, :scope > footer')].map((el) => el.getBoundingClientRect());
          return [
            (r.left < -0.5 || r.right > innerWidth + 0.5 || r.top < -0.5 || r.bottom > innerHeight + 0.5) && '画面の外に出る',
            box.scrollWidth > box.clientWidth && '中身が横にはみ出す',
            bars.some((b) => b.top < r.top - 1 || b.bottom > r.bottom + 1) && '頭か足が見えない',
            bars.reduce((sum, b) => sum + b.height, 0) > r.height * 0.8 && '頭と足で埋まる',
          ].filter(Boolean);
        });
        same(`入れ物（${name}）が、${width}×${height}・字 ${size} で収まる`, wrong, []);
      }
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '押せる物の名前と、焦点の輪'(browser) {
    const page = await open(browser);
    const tree = await page.locator('body').ariaSnapshot();
    same('名前の無い、押せる物', tree.split('\n').filter((l) => /^\s*- (?:button|link|textbox|checkbox|switch|radio|combobox|group|dialog|tab|tablist|tabpanel)(?:\s*\[|:|$)/.test(l)), []);
    const missing = [];
    let count = 0;
    // WebKit は、既定では、ボタンやリンクに Tab で移らない（Mac の設定）。じかに焦点を移して見る。
    for (const at of await page.$$('main :is(a, button, input, select, textarea):enabled')) {
      await page.keyboard.press('Shift'); // キーボードで使っている、とブラウザに思わせる
      const ring = await at.evaluate((el) => {
        if (!el.isConnected) return null; // 隣のタブに焦点が移って、入れ替わった中身
        el.focus({ focusVisible: true });
        const s = el.matches('[type=radio]') ? getComputedStyle(el.closest('label'), '::after') : getComputedStyle(el); // 切替の輪は、札の面の中に出す
        return `${el.getAttribute('aria-label') ?? el.textContent ?? ''}：${s.outlineStyle} ${s.outlineWidth}`;
      });
      if (ring === null) continue;
      count++;
      if (!ring.endsWith('：solid 2px')) missing.push(ring);
    }
    same('焦点の輪が、2px で出ない物', missing, []);
    same('焦点を見た物の数が 30 より多い', count > 30);
  },

  async 'キーボードだけで、選ぶ・送る'(browser) {
    const page = await open(browser);
    const people = part(page, '切替').getByRole('group', { name: '人数' });
    await people.getByRole('radio', { name: 'Solo' }).focus();
    await page.keyboard.press('ArrowRight');
    same('矢印のキーで、隣が選ばれる', await people.getByRole('radio', { name: 'Co-op' }).isChecked());
    const record = page.getByRole('switch', { name: /録画する/ });
    await record.focus();
    await page.keyboard.press('Space');
    same('スペースで、入り切りが替わる', await record.isChecked(), false);

    const find = page.getByRole('textbox', { name: /探す/ });
    await find.fill('かな');
    const entered = page.getByTestId('entered');
    const composing = (init) => find.evaluate((el, i) => el.dispatchEvent(Object.assign(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...i }))), init);
    await composing({ isComposing: true });
    await composing({ keyCode: 229 });
    same('変換を決める Enter では、送らない', await entered.textContent(), '');
    await find.press('Enter');
    same('ふつうの Enter では、送る', await entered.textContent(), 'かな');
  },

  async 'ボタンの名前を、語の途中で折らない'(browser) {
    const page = await open(browser, { width: 390, height: 844 });
    for (const place of ['tight', 'tight-table']) {
      const lines = await page.getByTestId(place).evaluate((el) => [...el.querySelectorAll('button')].map((b) => { const r = document.createRange(); r.selectNodeContents(b); return new Set([...r.getClientRects()].map((x) => Math.round(x.top))).size; }));
      same(`狭い所（${place}）でも、名前が1行のまま`, lines, [1, 1]);
    }
  },

  async '切替'(browser) {
    const page = await open(browser);
    const place = part(page, '切替');
    const group = (name) => place.getByRole('group', { name, exact: true });
    const pick = (name, option) => group(name).getByRole('radio', { name: option, exact: true });
    const picked = (name) => group(name).evaluate((el) => el.querySelector('input:checked').value);
    const boxes = (name) => group(name).evaluate((el) => [...el.querySelectorAll('label, label > span')].map((n) => { const r = n.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10).join(); }));
    /** 1段ごとの、札の数。 */
    const rows = (name) => group(name).evaluate((el) => Object.values(Object.groupBy([...el.querySelectorAll('label')], (n) => Math.round(n.getBoundingClientRect().top))).map((r) => r.length));
    const ticked = (name) => group(name).evaluate((el) => [...el.querySelectorAll('label')].filter((n) => getComputedStyle(n.lastElementChild, '::before').opacity !== '0').map((n) => n.textContent));
    await place.scrollIntoViewIfNeeded();

    for (const [name, last] of [['人数', 'Co-op'], ['競技', '淵下宮'], ['祈願', '通常'], ['並び', '速い順'], ['炎アビスの配置', 'C']]) {
      const before = await boxes(name);
      await pick(name, last).click();
      await still(page);
      same(`${name}：選び直しても、札も字も動かない`, await boxes(name), before);
      same(`${name}：押した札が選ばれる`, await picked(name), last);
    }
    same('✓ は、選んだ札だけに付く', [await ticked('人数'), await ticked('競技')], [['Co-op'], ['淵下宮']]);
    same('5つ以上の切替と、小さい切替には、✓ を付けない', [await ticked('凸'), await ticked('祈願')], [[], []]);

    // 押すのを受ける所は、斜めの形のとおり。境目の、上の端では左の札が、下の端では右の札が、はみ出している。
    for (const [name, left, right] of [['競技', 'PuA', 'PuI'], ['並び', '新しい順', '速い順']]) {
      const [a, b] = await Promise.all([left, right].map((o) => pick(name, o).locator('..').boundingBox()));
      await page.mouse.click(Math.ceil(b.x + 0.3), Math.ceil(a.y + 1));
      same(`${name}：境目の上の端を押すと、左の札が選ばれる`, await picked(name), left);
      await page.mouse.click(Math.floor(a.x + a.width - 0.3), Math.floor(a.y + a.height - 1));
      same(`${name}：境目の下の端を押すと、右の札が選ばれる`, await picked(name), right);
    }

    // 黒い面は、選んだ札へ滑り、ぴったり重なる。
    const under = () => group('競技').evaluate((el) => {
      const mark = el.querySelector('label').previousElementSibling.firstElementChild;
      const [m, rail, on] = [mark, mark.parentElement, el.querySelector('label:has(:checked)')].map((n) => n.getBoundingClientRect());
      const slant = 12 / 2; // 面の箱は、斜めの分だけ、札より左右に広い
      return [Math.abs(Math.max(m.left + slant, rail.left) - on.left) < 1, Math.abs(Math.min(m.right - slant, rail.right) - on.right) < 1];
    });
    for (const name of ['NPuI', 'PuA', 'PuI', '淵下宮']) {
      const slid = await pick('競技', name).evaluate(async (el) => {
        el.click();
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        return el.closest('fieldset').querySelector('label').previousElementSibling.firstElementChild.getAnimations().length > 0;
      });
      await still(page);
      same(`${name} を選ぶと、黒い面が滑って、札に重なる`, [slid, ...(await under())], [true, true, true]);
    }

    // 焦点の輪：切り抜きや、面の色に隠れず、本当に見えるか。
    // 撮る道具は、画面にスタイルを差し込む。WebKit では、ヘッダーがそれを止めて、エラーになる。部品のものではないので、撮る間の分は数えない。
    const shoot = async (at) => {
      const before = page.troubles.length;
      const file = await at.screenshot();
      await page.waitForTimeout(50);
      page.troubles.length = before;
      return file;
    };
    for (const [name, option] of [['人数', 'Solo'], ['凸', '2凸'], ['炎アビスの配置', 'B'], ['地図', '淵下宮']]) {
      await pick(name, option).click();
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.activeElement?.blur());
      await still(page);
      const before = await shoot(group(name));
      await page.keyboard.press('Shift');
      await pick(name, option).evaluate((el) => el.focus({ focusVisible: true }));
      const seen = await changed(page, before, await shoot(group(name)));
      same(`${name}：焦点の輪が、画面に見える（変わった点 ${seen}）`, seen > 80);
    }

    const field = await place.getByRole('textbox', { name: 'タイム' }).boundingBox();
    const beside = await pick('人数', 'Solo').boundingBox();
    same('入力の欄と、上下がそろう', [Math.round(field.y - beside.y), Math.round(field.height - beside.height)], [0, 0]);

    // 札の面の色は、置いた面で替わる。
    const face = (at) => at.locator('input:not(:checked)').first().evaluate((el) => getComputedStyle(el).backgroundColor.replaceAll(' ', ''));
    const [sheet, tint] = ['rgb(255,255,255)', await page.evaluate(() => { const el = document.body.appendChild(document.createElement('i')); el.style.background = 'var(--color-tint-strong)'; const c = getComputedStyle(el).backgroundColor.replaceAll(' ', ''); el.remove(); return c; })];
    same('地の上では白、白い面の上では灰色、地図の上では薄い灰色', [await face(group('人数')), await face(group('凸')), await face(group('地図'))], [sheet, tint, 'rgb(230,230,231)']);
    await part(page, '重ねる').getByRole('button', { name: '吹き出し' }).click();
    same('吹き出しの中では、灰色', await face(page.getByRole('dialog').getByRole('group')), tint);
    await page.goto(openAt('prep'));
    same('横から出る入れ物の中では、灰色', await face(page.getByRole('dialog').getByRole('group')), tint);

    // 1段に入らないときは、段を分ける。広く戻すと、1段に戻る。となりどうしの期待が、いつも違う順にする（until）。
    await page.goto(HOME);
    const fits = () => place.evaluate((el) => [...el.querySelectorAll('label:has([type=radio])')].filter((n) => { const [a, b] = [n, n.lastElementChild].map((x) => x.getBoundingClientRect()); return b.left < a.left || b.right > a.right || b.top < a.top || b.bottom > a.bottom; }).map((n) => n.textContent));
    const [one, two] = [[[7], [4]], [[4, 3], [2, 2]]]; // 「凸」と「この日の種類」の、段ごとの数
    for (const { width, size, want } of [{ width: 1440, size: '100%', want: one }, { width: 320, size: '100%', want: two }, { width: 390, size: '100%', want: one }, { width: 390, size: '200%', want: two }, { width: 1440, size: '100%', want: one }]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((s) => document.documentElement.style.setProperty('font-size', s), size);
      same(`幅 ${width}・字 ${size}：段の分け方`, await until(async () => [await rows('凸'), await rows('この日の種類')], want), want);
      same(`幅 ${width}・字 ${size}：字が、札からはみ出さない`, await until(fits, []), []);
    }
    same('広く戻すと、✓ も戻る', await until(() => ticked('この日の種類'), ['調整日']), ['調整日']);
    same('止められた物・エラー', page.troubles, []);
  },

  async 'タブ'(browser) {
    const page = await open(browser);
    const kinds = part(page, 'タブ').getByRole('tablist', { name: '条件の種類' });
    const tab = (name) => kinds.getByRole('tab', { name });
    const picked = () => kinds.getByRole('tab', { selected: true }).allTextContents();
    const under = async () => {
      await still(page);
      return kinds.evaluate((el) => {
        const [mark, on] = [el.querySelector('[role=presentation] > *'), el.querySelector('[aria-selected=true]')].map((n) => n.getBoundingClientRect());
        return Math.abs(mark.left - on.left) < 1 && Math.abs(mark.width - on.width) < 1 && Math.abs(mark.bottom - on.bottom) < 2;
      });
    };
    await tab('キャラ').click();
    same('はじめのタブの下に、下線がある', await under());
    await page.keyboard.press('ArrowRight');
    same('矢印のキーで移ると、その場で替わる', [await picked(), await focused(page), await part(page, 'タブ').getByRole('tabpanel', { name: '武器' }).textContent()], [['武器'], '武器', '「weapon」の中身。']);
    same('下線が、選んだタブの下へ動く', await under());
    await page.keyboard.press('End');
    same('End で、終わりのタブ', await picked(), ['タグ']);
    await page.keyboard.press('ArrowRight');
    same('終わりから右へ送ると、はじめに戻る', await picked(), ['キャラ']);
    await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
    same('Tab で、隣のタブではなく、中身へ移る', await focusIn(page, '[role=tabpanel]'));
    // 字が2倍で、1段に入らないとき。
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
    await page.setViewportSize({ width: 390, height: 844 });
    await tab('タグ').click();
    same('2段に折れても、下線は、選んだタブの下にある', [(await tab('タグ').boundingBox()).y > (await tab('キャラ').boundingBox()).y, await under()], [true, true]);
    same('止められた物・エラー', page.troubles, []);
  },

  async '札'(browser) {
    const page = await open(browser);
    const chips = part(page, '札');
    const raiden = chips.getByRole('button', { name: 'Raiden' });
    await raiden.focus();
    const before = await chips.getByRole('button', { name: 'Ayaka' }).boundingBox();
    await page.keyboard.press('Space');
    same('スペースで選べて、読み上げに伝わる', await raiden.getAttribute('aria-pressed'), 'true');
    same('選んでも、ほかの札が動かない', await chips.getByRole('button', { name: 'Ayaka' }).boundingBox(), before);
    await page.keyboard.press('Enter');
    same('Enter で外せる', await raiden.getAttribute('aria-pressed'), 'false');
    const remove = chips.getByRole('button', { name: 'v2 を外す' });
    await remove.focus();
    await page.keyboard.press('Enter');
    await remove.waitFor({ state: 'detached' });
    await page.waitForFunction(() => document.activeElement !== document.body);
    same('外した札にあった焦点は、隣の札に移る', await focused(page), 'タグ: ミドル帯');
    await page.keyboard.press('Enter');
    await page.getByRole('dialog', { name: 'タグを選び直す' }).waitFor();
    same('開く札は、開いていることを伝える', await chips.getByRole('button', { name: 'タグ: ミドル帯' }).getAttribute('aria-expanded'), 'true');

    // 遅れて外れる札。
    await page.goto(HOME);
    const late = chips.getByRole('group', { name: '遅れて外れる条件' });
    const { drop, after } = lateChips(page, late);
    await drop('PC+PC');
    same('遅れて外れた札の焦点は、次が無ければ、前の札に移る', await after('PC+PC'), 'Budgetを外す');
    await drop('Budget');
    same('残った札が、同時に押せなくなったら、並びに移る', await after('Budget'), '遅れて外れる条件');
    await page.reload();
    await drop('低凸');
    await page.evaluate(() => document.activeElement.blur());
    same('待つあいだに焦点が外れていたら、移さない', await after('低凸'), 'どこにも無い');
    await late.evaluate((el) => new MutationObserver((_, seen) => { seen.disconnect(); document.querySelector('[data-part="札"] button').focus(); }).observe(el, { childList: true }));
    await drop('Budget');
    same('外れると同時に、ほかの物が焦点を取ったら、奪わない', await after('Budget'), 'OffMeta');
    await chips.getByRole('button', { name: 'タグ: ミドル帯' }).press('Enter');
    const above = page.getByRole('dialog', { name: 'タグを選び直す' });
    await above.waitFor();
    same('吹き出しの中で外した札の焦点も、隣の札か、並びに移る', await dropTwo(page, above.getByRole('group')), ['Budgetを外す', '吹き出しの中の条件']);
    same('止められた物・エラー', page.troubles, []);
  },

  async '下から出る入れ物と、中央の入れ物'(browser) {
    const page = await open(browser);
    for (const [opener, title, stays] of [['下から出る', '自分の狩り', false], ['中央の知らせ', 'この機能はメンテナンス中です', false], ['中央の確かめ', 'この狩りを消しますか', true]]) {
      const box = page.getByRole('dialog', { name: title });
      const start = async () => {
        await page.getByRole('button', { name: opener }).focus();
        await page.keyboard.press('Enter');
        await box.waitFor();
        await still(page);
      };
      await start();
      same(`${opener}：開くと、焦点が中に移る`, await focusIn(page, '[role=dialog]'));
      same(`${opener}：Tab を続けても、焦点が後ろに出ない`, await tabStays(page, '[role=dialog]'));
      same(`${opener}：後ろの画面は、読み上げから外れる`, await page.getByRole('button', { name: opener }).count(), 0);
      await page.mouse.click(20, 20);
      if (stays) {
        await page.waitForTimeout(300);
        same(`${opener}：後ろを押しても閉じず、焦点が中に残る`, [await box.isVisible(), await focusIn(page, '[role=dialog]')], [true, true]);
        await page.keyboard.press('Escape');
      }
      await box.waitFor({ state: 'detached' });
      same(`${opener}：閉じると、元のボタンに焦点が戻る`, await focused(page), opener);
      await start();
      await page.goBack();
      await box.waitFor({ state: 'detached' });
      same(`${opener}：戻る操作で閉じて、元のボタンに焦点が戻る`, await focused(page), opener);
    }
    await page.goto(openAt('intro'));
    const intro = page.getByRole('dialog', { name: '自分の狩り' });
    await intro.waitFor();
    same('下から出る入れ物の後ろは、ぼかす', await page.locator('[role=presentation][data-open]').last().evaluate((el) => { const s = getComputedStyle(el); return s.backdropFilter || s.webkitBackdropFilter; }), 'blur(1.5px)');
    await page.getByRole('button', { name: 'スキップ' }).click();
    await page.getByRole('dialog').waitFor({ state: 'detached' });
    // 中身を、1つずつ替える形。
    await page.setViewportSize({ width: 844, height: 390 });
    await page.goto(openAt('intro'));
    await intro.waitFor();
    await still(page);
    same('低い画面では、中を送れる', await intro.evaluate((el) => { el.scrollTo(0, 400); return el.scrollTop > 0; }));
    await intro.getByRole('button', { name: '次の案内へ' }).click();
    same('中身が替わると、頭から見せる', await intro.evaluate((el) => [el.querySelector('h3').textContent, el.scrollTop]), ['走って、計る', 0]);
    // 入れ物の中から、別の入れ物を開く。
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(openAt('intro'));
    await intro.waitFor();
    await intro.getByRole('button', { name: 'ルートを決める' }).focus();
    await page.keyboard.press('Enter');
    const route = page.getByRole('dialog', { name: '使うルート' });
    await route.waitFor();
    await still(page);
    same('入れ物の中で外した札の焦点も、隣の札か、並びに移る', await dropTwo(page, route.getByRole('group')), ['Budgetを外す', '入れ物の中の条件']);
    await page.mouse.click(100, 400);
    await route.waitFor({ state: 'detached' });
    same('入れ物の中から開いた入れ物は、後ろを押すと、それだけが閉じて、開いたボタンに焦点が戻る', [await intro.isVisible(), await focused(page), await closes(page)], [true, 'ルートを決める', 0]);
    // 後ろの一覧から続けて選ぶ形でも、入れ物の中から開いたら、同じ（見本は、2つめの案内から、その形）。
    await intro.getByRole('button', { name: '次の案内へ' }).click();
    await intro.getByRole('button', { name: 'ルートを決める' }).focus();
    await page.keyboard.press('Enter');
    await route.waitFor();
    await still(page);
    await page.mouse.click(100, 400);
    same('一覧から選ぶ形の入れ物も、中から開くと、後ろを押せば、それだけが閉じる', [await until(() => route.count(), 0), await intro.isVisible(), await focused(page), await closes(page)], [0, true, 'ルートを決める', 0]);
    await page.goto(openAt('stopped'));
    await page.getByRole('dialog').waitFor();
    same('中央の入れ物の文が、読み上げの説明になる', await page.getByRole('dialog').evaluate((el) => document.getElementById(el.getAttribute('aria-describedby'))?.textContent), 'ほかの機能は、ふだんどおり使えます。');
    same('止められた物・エラー', page.troubles, []);
  },

  async '中の字を選び取って、外で放す'(browser) {
    const page = await open(browser);
    // 放すのは、後ろの幕の上と、入れ物より上に出る知らせの上。
    for (const [name, title] of [['peek', '聖遺物の詳細'], ['peek&layer', '11月15日の狩り'], ['intro', '自分の狩り'], ['stopped', 'この機能はメンテナンス中です']]) {
      await page.goto(openAt(name));
      const box = page.getByRole('dialog', { name: title });
      await box.waitFor();
      await still(page);
      await dragOut(page, box, 60, 300);
      const over = await showNotice(page);
      await dragOut(page, box, ...over);
      await dragOut(page, page.locator('[data-notice]'), 60, 300, 'p');
      same(`${name}：閉じない`, [await box.count(), await closes(page), await closes(page, 'layerCloses')], [1, 0, 0]);
      await page.evaluate(() => document.activeElement.blur()); // 焦点が、どこにも無いとき
      await page.keyboard.press('Escape');
      same(`${name}：そのあと、焦点がどこにも無くても、Esc で閉じる`, await until(() => box.count(), 0), 0);
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '入れ物の中に重ねる面'(browser) {
    const page = await open(browser);
    const list = part(page, '重ねる');
    const layer = page.getByRole('dialog', { name: '11月15日の狩り' });
    const see = page.getByRole('button', { name: '走った狩りを見る' });
    const start = async (opener, under) => {
      await list.getByRole('button', { name: opener }).focus(); // Safari は、押したボタンに焦点を移さない
      await page.keyboard.press('Enter');
      await page.getByRole('dialog', { name: under }).waitFor();
      await see.focus();
      await page.keyboard.press('Enter');
      await layer.waitFor();
      await still(page);
    };
    const drawer = page.getByRole('dialog', { name: '聖遺物の詳細', includeHidden: true });
    await start('面を重ねられる', '聖遺物の詳細');
    same('面を開くと、焦点が面に移る', await layer.evaluate((el) => el === document.activeElement));
    same('Tab を続けても、焦点が面から出ない', await layer.evaluate((el) => { el.dataset.watch = ''; }).then(() => tabStays(page, '[data-watch]')));
    same('下の入れ物の中身は、読み上げから外れる', await see.count(), 0);
    same('下の入れ物の頭は、見えたまま', await page.evaluate(() => { const [under, over] = document.querySelectorAll('[role=dialog]'); return under.querySelector('header').getBoundingClientRect().bottom < over.getBoundingClientRect().top && under.offsetWidth === over.offsetWidth; }));
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    same('Esc で、面だけが閉じて、開いたボタンに焦点が戻る', [await drawer.isVisible(), await focused(page)], [true, '走った狩りを見る']);
    await page.keyboard.press('Enter');
    await layer.waitFor();
    await still(page);
    await page.mouse.click(1400, 100);
    await layer.waitFor({ state: 'detached' });
    same('下の入れ物の見えている所を押すと、面だけが閉じる', await drawer.isVisible());
    await see.click();
    await layer.waitFor();
    await still(page);
    await page.mouse.click(100, 400);
    same('後ろの画面を押すと、2つが、一緒に消え始める', await page.evaluate(async () => {
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return [...document.querySelectorAll('[role=dialog]')].filter((el) => el.hasAttribute('data-open')).length;
    }), 0);
    await drawer.waitFor({ state: 'detached' });
    same('後ろの画面を押すと、面も下の入れ物も閉じて、はじめのボタンに焦点が戻る', [await layer.count(), await focused(page)], [0, '面を重ねられる']);
    await list.getByRole('button', { name: '面を重ねられる' }).focus();
    await page.keyboard.press('Enter');
    await drawer.waitFor();
    await page.waitForTimeout(300);
    same('開き直したときに、面は出ていない', await layer.count(), 0);
    await see.click();
    await layer.waitFor();
    await page.goBack();
    await drawer.waitFor({ state: 'detached' });
    same('戻る操作で、面も下の入れ物も閉じる', [await layer.count(), await focused(page)], [0, '面を重ねられる']);

    // 後ろを押しても閉じない入れ物に、面を重ねたとき。
    await page.goto(openAt('form'));
    const form = page.getByRole('dialog', { name: '祈願を足す', includeHidden: true });
    await form.waitFor();
    await page.getByRole('button', { name: '編成から選ぶ' }).focus();
    await page.keyboard.press('Enter');
    const party = page.getByRole('dialog', { name: '使う編成' });
    await party.waitFor();
    await still(page);
    await page.mouse.click(200, 400);
    await page.waitForTimeout(300);
    same('閉じない入れ物に面を重ねて、後ろを押すと、どちらも閉じず、焦点が面に残る', [await form.isVisible(), await party.isVisible(), await party.evaluate((el) => el.contains(document.activeElement))], [true, true, true]);
    same('そのあと Tab を続けても、焦点が面から出ない', await party.evaluate((el) => { el.dataset.watch = ''; }).then(() => tabStays(page, '[data-watch]')));

    // 閉じると知らせるのは、1回だけ（使う側が、履歴を戻しすぎない）。
    await page.goto(openAt('peek&layer'));
    await layer.waitFor();
    await still(page);
    await page.keyboard.press('Escape');
    await layer.waitFor({ state: 'detached' });
    await page.mouse.click(100, 400);
    await drawer.waitFor({ state: 'detached' });
    same('面を閉じたあとに、後ろを押すと、1回だけ知らせる', await closes(page), 1);
    for (const [name, title, button] of [['peek', '聖遺物の詳細', '閉じる'], ['confirm', 'この狩りを消しますか', '消す']]) {
      await page.goto(openAt(name));
      const box = page.getByRole('dialog', { name: title, includeHidden: true });
      await box.waitFor();
      await still(page);
      same(`${name}：消えていく途中に、「${button}」をもう1度押しても、することは1回だけ`, await box.getByRole('button', { name: button }).evaluate(async (el) => {
        document.documentElement.style.setProperty('--transition-duration-exit', '3s');
        const closed = () => document.documentElement.dataset.closes;
        el.click();
        while (!el.closest('[data-ending-style]')) await new Promise((r) => requestAnimationFrame(r));
        const first = closed();
        el.click();
        return [el.isConnected, first, closed()];
      }), [true, '1', '1']);
    }

    await page.goto(openAt('form'));
    await form.waitFor();
    await still(page);
    await page.evaluate(() => document.documentElement.style.setProperty('--transition-duration-exit', '3s'));
    await form.getByRole('textbox').focus();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.querySelector('[role=dialog][data-ending-style]') !== null);
    const saved = [await closes(page)];
    await page.keyboard.press('Enter');
    same('消えていく途中に、欄の Enter をもう1度押しても、することは1回だけ', [...saved, await closes(page), await form.count()], [1, 1, 1]);

    // 閉じるボタンに焦点があり、名前の札が出ていても、Esc は1回で閉じる。
    for (const [name, box] of [['peek', '聖遺物の詳細'], ['peek&layer', '11月15日の狩り'], ['stopped', 'この機能はメンテナンス中です']]) {
      await page.goto(openAt(name));
      const at = page.getByRole('dialog', { name: box });
      await at.waitFor();
      await still(page);
      await page.keyboard.press('Shift');
      await at.getByRole('button', { name: '閉じる' }).first().evaluate((el) => el.focus({ focusVisible: true }));
      await page.locator('[data-base-ui-portal] [aria-hidden=true]', { hasText: /^閉じる$/ }).last().waitFor();
      await page.keyboard.press('Escape');
      same(`${name}：名前の札が出ていても、Esc は1回で閉じる`, await at.waitFor({ state: 'detached', timeout: 2000 }).then(() => true, () => false));
    }
    await page.goto(HOME);

    // 後ろの一覧から、続けて選べる入れ物（UI-DEC-0128）の中でも、後ろを押したときのことは変わらない。
    const detail = page.getByRole('dialog', { name: /の詳細/ });
    await list.scrollIntoViewIfNeeded();
    await start('Alpha', 'Alpha の詳細');
    const at = async (name) => { const b = await list.locator('button', { hasText: name }).boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); };
    await at('Bravo');
    await layer.waitFor({ state: 'detached' });
    same('面を重ねたまま、後ろの別の候補を押すと、面が閉じて、中身が替わる', await detail.getByRole('heading').first().textContent(), 'Bravo の詳細');
    await see.click();
    await layer.waitFor();
    await still(page);
    await at('候補でないボタン');
    await page.locator('[role=dialog]').first().waitFor({ state: 'detached' }); // 読み上げから外れた、下の入れ物も数える
    same('候補でない所を押すと、面も入れ物も閉じて、その所の操作はしない', [await page.locator('[role=dialog]').count(), await list.getByRole('button', { name: /候補でないボタン/ }).textContent()], [0, '候補でないボタン 0']);
    same('止められた物・エラー', page.troubles, []);
  },

  async '開いたまま、幅が替わる'(browser) {
    const page = await open(browser, { width: 1100, height: 900 });
    const list = part(page, '重ねる');
    await list.getByRole('button', { name: 'Alpha' }).click();
    await page.getByRole('dialog').waitFor();
    await page.setViewportSize({ width: 600, height: 900 });
    await still(page);
    await page.waitForFunction(() => document.querySelector('[role=dialog]').offsetWidth === 600);
    const said = async () => (await page.locator('main').ariaSnapshot()).split('\n').filter((l) => l.trim() && !/^\s*- (?:main|region)\b[^:]*:?$/.test(l));
    same('狭くなると、後ろの画面の中身が、読み上げから外れる', await said(), []);
    same('狭くなっても、Tab で、焦点が後ろに出ない', await tabStays(page, '[role=dialog]', 12));
    await page.setViewportSize({ width: 1100, height: 900 });
    await list.getByRole('button', { name: 'Bravo' }).click();
    same('広く戻ると、また、後ろの一覧から続けて選べる', await page.getByRole('dialog').getByRole('heading').textContent(), 'Bravo の詳細');
    same('止められた物・エラー', page.troubles, []);
  },

  async '横から出る入れ物'(browser) {
    const page = await open(browser);
    const opener = page.getByRole('button', { name: '入力の途中がある' });
    await opener.focus();
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: '祈願を足す' });
    await form.waitFor();
    await still(page);
    same('開くと、焦点が中に移る', await focusIn(page, '[role=dialog]'));
    same('Tab を続けても、焦点が後ろに出ない', await tabStays(page, '[role=dialog]'));
    // 変換を取り消す Esc では、閉じない。Safari は、変換が終わったと知らせてから、キーを知らせる。
    await form.getByRole('textbox').evaluate((el, safari) => {
      el.focus();
      const key = (init) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...init }));
      el.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
      if (safari) {
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
        key({ keyCode: 229 });
      } else {
        key({ isComposing: true });
        el.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
      }
    }, engine === 'webkit');
    await page.waitForTimeout(300);
    same('変換の途中の Esc では、閉じない', await form.isVisible());
    await page.mouse.click(200, 400);
    same('入力の途中の入れ物は、後ろを押しても閉じず、焦点が入力の欄に残る', [await form.isVisible(), await form.getByRole('textbox').evaluate((el) => el === document.activeElement)], [true, true]);
    same('後ろの画面は、読み上げから外れる', await page.getByRole('button', { name: '計測の準備' }).count(), 0);
    await page.keyboard.press('Escape');
    await form.waitFor({ state: 'detached' });
    same('Esc で閉じて、元のボタンに焦点が戻る', await page.evaluate(() => document.activeElement?.textContent), '入力の途中がある');
    same('止められた物・エラー', page.troubles, []);
  },

  async '一覧から続けて選ぶ入れ物'(browser) {
    const page = await open(browser);
    const list = part(page, '重ねる');
    await list.scrollIntoViewIfNeeded();
    await list.getByRole('button', { name: 'Alpha' }).click();
    const detail = page.getByRole('dialog', { name: /の詳細/ });
    await detail.waitFor();
    await still(page);
    await detail.evaluate((el) => el.scrollTo(0, 400));
    await list.getByRole('button', { name: 'Bravo' }).click();
    same('別の候補を押すと、開いたまま替わる。焦点を、入れ物に奪わない', [await detail.getByRole('heading').textContent(), await focusIn(page, '[role=dialog]')], ['Bravo の詳細', false]);
    await page.waitForFunction(() => document.querySelector('[role=dialog]')?.scrollTop === 0);
    const next = detail.getByRole('button', { name: '次の候補' });
    await next.focus();
    await page.keyboard.press('Enter');
    same('中のボタンで中身を替えても、焦点が中に残る', [await detail.getByRole('heading').textContent(), await focusIn(page, '[role=dialog]')], ['Charlie の詳細', true]);
    const other = list.getByRole('button', { name: /候補でないボタン/ });
    // 押し始めだけで動く物（選ぶ欄など）もあるので、押した所に、何も届かないことを見る。
    await other.evaluate((el) => ['pointerdown', 'mousedown', 'click'].forEach((type) => el.addEventListener(type, () => el.setAttribute('data-got', type))));
    await other.click({ force: true });
    await detail.waitFor({ state: 'detached' });
    same('候補でない所を押すと閉じて、その所の操作はしない', [await other.textContent(), await other.getAttribute('data-got')], ['候補でないボタン 0', null]);
    await other.click();
    same('閉じたあとは、ふつうに押せる', await other.textContent(), '候補でないボタン 1');
    // ブラウザが、自分で動かす物（チェック・リンク）も、動かさない。
    await page.evaluate(() => {
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', id: 'behind' });
      box.style.cssText = 'position: fixed; left: 20px; bottom: 20px; width: 40px; height: 40px';
      document.querySelector('#root').append(box);
    });
    await list.getByRole('button', { name: 'Alpha' }).click();
    await detail.waitFor();
    await still(page);
    await page.mouse.click(40, 860);
    await detail.waitFor({ state: 'detached' });
    same('候補でないチェックを押すと、閉じるだけで、入らない', await page.locator('#behind').isChecked(), false);
    await page.locator('#behind').evaluate((el) => el.remove());
    await list.getByRole('button', { name: 'Alpha' }).click();
    await detail.waitFor();
    await still(page);
    // 面を重ねたまま、候補と候補のすき間を押して、2つとも閉じる。そのあと、開き直して、別の候補を押す。
    const card = await list.getByRole('button', { name: 'Alpha' }).boundingBox();
    await detail.getByRole('button', { name: '走った狩りを見る' }).click();
    const layer = page.getByRole('dialog', { name: '11月15日の狩り' });
    await layer.waitFor();
    await still(page);
    await dragOut(page, layer, 100, 700);
    same('面の中の字を選び取って、外で放しても、面が閉じない', await layer.count(), 1);
    await page.mouse.click(card.x + card.width + 6, card.y + 20);
    await until(() => page.getByRole('dialog').count(), 0);
    await list.getByRole('button', { name: 'Alpha' }).click();
    await detail.waitFor();
    await still(page);
    await list.getByRole('button', { name: 'Bravo' }).click();
    await until(() => detail.getByRole('heading').textContent(), 'Bravo の詳細');
    same('面ごと閉じて、開き直しても、もう無い面が、閉じると知らせない', await closes(page, 'layerCloses'), 0);
    await dragOut(page, detail, 100, 700);
    same('中の字を選び取って、外で放しても、閉じない', await detail.count(), 1);
    // 中身の短い画面にする。
    await page.evaluate(() => [...document.querySelector('#root').children].forEach((el) => el.style.setProperty('display', 'none')));
    await page.mouse.click(100, 700);
    same('画面の中身が短くても、その下を押すと閉じる', await until(() => detail.count(), 0), 0);
    await page.evaluate(() => [...document.querySelector('#root').children].forEach((el) => el.style.removeProperty('display')));

    await page.setViewportSize({ width: 390, height: 844 });
    await list.getByRole('button', { name: 'Charlie' }).click();
    await detail.waitFor();
    await still(page);
    same('スマホの幅では、画面の全部を覆う', await detail.evaluate((el) => Math.round(el.getBoundingClientRect().width)), 390);
    same('スマホの幅では、後ろの画面が動かない', await page.evaluate(() => { const at = scrollY; scrollBy(0, 200); return scrollY - at; }) === 0 || (await page.evaluate(() => getComputedStyle(document.documentElement).overflowY + getComputedStyle(document.body).overflowY)).includes('hidden'));
    await next.focus();
    await page.keyboard.press('Enter');
    same('スマホの幅でも、中のボタンで中身を替えて、焦点が中に残る', [await detail.getByRole('heading').textContent(), await focusIn(page, '[role=dialog]')], ['Delta の詳細', true]);
    await detail.getByRole('button', { name: '閉じる' }).click();
    await detail.waitFor({ state: 'detached' });

    // 幅の区切り（720px）の、ちょうどと、1つ下。
    for (const [width, picks] of [[720, 1], [719, 0]]) {
      await page.setViewportSize({ width, height: 900 });
      await list.getByRole('button', { name: 'Alpha' }).click();
      await detail.waitFor();
      await still(page);
      same(`幅 ${width} では、後ろの一覧から、続けて${picks ? '選べる' : '選べない'}`, await list.getByRole('button', { name: 'Bravo' }).count(), picks);
      await page.keyboard.press('Escape');
      await detail.waitFor({ state: 'detached' });
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '出て消える知らせ'(browser) {
    const page = await open(browser);
    const plates = () => page.locator('[data-notice] p').allTextContents();
    const at = page.locator('[data-notice]');
    const undone = () => page.evaluate(() => Number(document.documentElement.dataset.done ?? 0));
    same('知らせの置き場は、何も出ていないときから、画面の外にある', await page.evaluate(() => { const el = document.querySelector('body > section[aria-live=polite]'); return [el !== null, el?.getAttribute('aria-label'), el?.childElementCount]; }), [true, '知らせ', 0]);
    await page.clock.install();
    /** 時計だけを進める。その前に、指したことなどが、部品に届くまで待つ。 */
    const pass = async (ms) => {
      await page.waitForTimeout(100);
      await page.clock.fastForward(ms);
      await page.waitForTimeout(100);
    };
    const staying = () => page.locator('[data-notice]:not([data-leaving])').count();

    // 読む時間。指しているあいだ・焦点があるあいだ・別のタブを見ているあいだは、消えない。
    const opener = part(page, '知らせ').getByRole('button', { name: '済んだこと' });
    await opener.focus();
    await page.keyboard.press('Enter');
    await at.waitFor();
    same('出しても、焦点を奪わない', await focused(page), '済んだこと');
    await pass(3000);
    same('3秒では、消えない', await staying(), 1);
    await pass(2000);
    same('読む時間が過ぎると、消える', await until(() => at.count(), 0), 0);
    const spot = await showNotice(page, { text: 'ルートを複製しました' });
    await pass(3000);
    await page.mouse.move(...spot);
    await pass(60_000);
    await page.mouse.move(5, 5);
    const rest = [];
    for (const ms of [1000, 1500]) {
      await pass(ms);
      rest.push(await staying());
    }
    same('指したあとに離れると、残りの時間で消える（2秒は残る。初めからには、戻らない）', rest, [1, 0]);
    await until(() => at.count(), 0);
    const undo = { text: '狩りを消しました', action: '取り消す' };
    const over = await showNotice(page, undo);
    same('短い知らせは、文と押せる物が、1段に並ぶ', await at.evaluate((el) => { const [t, b] = [el.querySelector('p'), el.querySelector('button')].map((n) => n.getBoundingClientRect()); return t.top < b.bottom && t.bottom > b.top; }));
    await page.mouse.move(...over);
    await pass(60_000);
    same('指しているあいだは、消えない', await staying(), 1);
    await showNotice(page, { tone: 'fail', text: '送れませんでした' });
    await page.evaluate(() => window.notify({ text: 'ルートを複製しました' }));
    same('指しているあいだに来た知らせは、待つ。失敗は、下に並ぶ', await plates(), ['狩りを消しました', '送れませんでした']);
    await page.mouse.move(5, 5);
    same('離れると、待っていた知らせに替わる', await until(plates, ['送れませんでした', 'ルートを複製しました']), ['送れませんでした', 'ルートを複製しました']);
    await pass(60_000);
    same('失敗の知らせだけは、残る', await until(plates, ['送れませんでした']), ['送れませんでした']);
    await showNotice(page, undo);
    await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
    await pass(60_000);
    same('別のタブを見ているあいだは、消えない', await staying(), 2);
    await page.evaluate(() => { delete document.visibilityState; document.dispatchEvent(new Event('visibilitychange')); });

    // キーで移る。
    await opener.focus();
    await page.keyboard.press('F6');
    same('F6 で、新しい知らせの、はじめのボタンに移る', await focused(page), '取り消す');
    await pass(60_000);
    same('焦点があるあいだは、消えない', await staying(), 2);
    await page.keyboard.press('Escape');
    same('Esc で、その知らせだけが閉じて、元の所に戻る', [await until(plates, ['送れませんでした']), await focused(page)], [['送れませんでした'], '済んだこと']);
    await page.keyboard.press('F6');
    await page.keyboard.press('F6');
    same('もう1度 F6 を押すと、元の所に戻る', await focused(page), '済んだこと');
    // Mac の日本語入力では、変換の途中の F6 は、ひらがなに直すキー。
    const find = page.getByRole('textbox', { name: /探す/ });
    await find.focus();
    for (const init of [{ isComposing: true }, { keyCode: 229 }]) await find.evaluate((el, i) => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'F6', bubbles: true, cancelable: true, ...i })), init);
    same('変換の途中の F6 では、移らない', await find.evaluate((el) => el === document.activeElement));
    await opener.focus();
    await page.keyboard.press('F6');
    await page.keyboard.press('Enter');
    same('閉じるボタンで閉じて、元の所に戻る', [await until(() => at.count(), 0), await focused(page)], [0, '済んだこと']);
    // 戻る所が無くても、知らせから出られる。WebKit は、ボタンをマウスで押しても、焦点を移さない。
    await showNotice(page, undo);
    const tab = engine === 'webkit' ? 'Alt+Tab' : 'Tab';
    for (const { name, before, after } of [{ name: 'どこにも焦点が無かった', before: (el) => el.blur(), after: () => {} }, { name: '元の所が、押せなくなった', before: () => {}, after: (el) => { el.disabled = true; } }]) {
      const left = [];
      // Firefox は、画面の端の先で、1度、ブラウザの枠へ移る（そのあいだ、前の物が、焦点を持ったままに見える）。
      for (const keys of [['F6'], [tab, tab, tab], [`Shift+${tab}`]]) {
        await opener.evaluate((el) => { el.disabled = false; el.focus(); });
        await opener.evaluate(before);
        await page.keyboard.press('F6');
        const came = await focused(page);
        await opener.evaluate(after);
        for (const key of keys) await page.keyboard.press(key);
        left.push([came, await at.evaluate((el) => el.contains(document.activeElement))]);
      }
      same(`${name}ときも、F6 と Tab で、知らせから出られる`, left, Array(3).fill(['取り消す', false]));
    }
    await opener.evaluate((el) => { el.disabled = false; });

    // 押せる物は、消えていく途中に、もう1度押しても、1回だけ。
    await showNotice(page, undo);
    await at.getByRole('button', { name: '取り消す' }).evaluate((el) => { document.documentElement.style.setProperty('--transition-duration-exit', '1s'); el.click(); el.click(); });
    await page.waitForFunction(() => document.querySelector('[data-notice][data-leaving]') !== null);
    await at.getByRole('button', { name: '取り消す', includeHidden: true }).evaluate((el) => el.click());
    same('続けて押しても、することは1回だけ', [await undone(), await until(() => at.count(), 0)], [1, 0]);

    // 押したことが、すぐにまた失敗する（つながっていないときの「もう一度」）。消えていくほうと並ぶと、下に出てから、上へ跳ねる。
    await page.evaluate(() => { const send = () => window.notify({ tone: 'fail', key: 'send', text: '記録を送れません', action: { label: 'もう一度送る', onClick: send } }); send(); });
    const where = () => at.evaluateAll((all) => all.map((el) => [el.dataset.seen ?? '新しい', el.offsetTop]));
    const [[, top0]] = await where();
    await at.evaluate((el) => { el.dataset.seen = '前の'; });
    await at.getByRole('button', { name: 'もう一度送る' }).click();
    same('「もう一度」が、すぐにまた失敗したら、新しい知らせが、同じ所で入れ替わる', await where(), [['新しい', top0]]);
    // 消えていく途中の知らせには、キーでも移らない。
    await showNotice(page, undo);
    await opener.focus();
    const moved = [];
    for (const key of ['F6', 'Escape', 'F6', tab, tab]) {
      await page.keyboard.press(key);
      moved.push(await focusedName(page));
    }
    same('消えていく途中の知らせには、F6 でも Tab でも移らない', moved, ['取り消す', '済んだこと', 'もう一度送る', '閉じる', '済んだこと']);
    await page.evaluate(() => document.documentElement.style.removeProperty('--transition-duration-exit'));
    same('消え終わっても、残っている失敗の知らせは、そのまま', await until(plates, ['記録を送れません']), ['記録を送れません']);
    await at.getByRole('button', { name: '閉じる' }).click();
    await until(() => at.count(), 0);

    // 失敗：同じことは並べない。1度に見せるのは2つまで。
    for (const [key, text] of [['a', 'A を送れません'], ['b', 'B を送れません'], ['c', 'C を送れません'], ['a', 'A を、まだ送れません']]) await page.evaluate((n) => window.notify({ tone: 'fail', ...n }), { key, text });
    same('同じことの失敗は、入れ替わる。見せるのは、2つまで', await until(plates, ['B を送れません', 'A を、まだ送れません']), ['B を送れません', 'A を、まだ送れません']);
    await at.first().getByRole('button', { name: '閉じる' }).click();
    same('閉じると、待っていたものが出る', await until(plates, ['C を送れません', 'A を、まだ送れません']), ['C を送れません', 'A を、まだ送れません']);
    await opener.focus();
    for (const key of ['F6', `Shift+${tab}`, 'Escape']) await page.keyboard.press(key);
    same('2つ出ていても、Esc で閉じるのは、焦点のあるほう', [await until(plates, ['A を、まだ送れません']), await focused(page)], [['A を、まだ送れません'], '済んだこと']);
    // 焦点のある知らせが、新しいものに入れ替わる。
    await opener.focus();
    await page.keyboard.press('F6');
    await page.evaluate(() => window.notify({ tone: 'fail', key: 'a', text: 'A は、もう送れません' }));
    await page.locator('[data-notice] p', { hasText: 'もう' }).waitFor();
    same('焦点のある知らせが、入れ替わって消えても、元の所に戻る', await focused(page), '済んだこと');

    // 低い画面（400% に拡大したとき）で、入り切らない。
    await page.setViewportSize({ width: 320, height: 225 });
    await page.goto(HOME);
    for (const key of ['a', 'b']) await page.evaluate((k) => window.notify({ tone: 'fail', key: k, text: '記録を送れませんでした。入力したものは、この端末に残っています', action: { label: 'もう一度送る', onClick() {} } }), key);
    await until(() => at.count(), 2);
    await still(page);
    await page.keyboard.press('F6');
    /** 焦点のある物が、輪まで、知らせの並びの枠の中に見えているか。 */
    const ringSeen = () => page.evaluate(() => {
      const el = document.activeElement;
      const [r, frame, look] = [el.getBoundingClientRect(), document.querySelector('body > section[aria-live=polite]').getBoundingClientRect(), getComputedStyle(el)];
      const ring = Number.parseFloat(look.outlineWidth) + Number.parseFloat(look.outlineOffset);
      return [ring > 0 && r.top - ring >= frame.top && r.bottom + ring <= Math.min(frame.bottom, innerHeight), scrollY];
    });
    const stops = [];
    for (const key of [null, `Shift+${tab}`, `Shift+${tab}`, tab, tab, tab]) {
      if (key) await page.keyboard.press(key);
      stops.push([await focusedName(page), ...(await ringSeen())]);
    }
    same('低い画面でも、F6 と Tab で移った先が、輪まで見えて、後ろの画面は動かない', stops, ['もう一度送る', '閉じる', 'もう一度送る', '閉じる', 'もう一度送る', '閉じる'].map((name) => [name, true, 0]));
    const top = () => page.evaluate(() => document.querySelector('body > section[aria-live=polite]').scrollTop > 0);
    await page.evaluate(() => document.querySelector('body > section[aria-live=polite]').scrollTo(0, 0));
    await page.mouse.move(160, 120);
    await page.mouse.wheel(0, 60);
    same('入り切らない知らせは、その上で回すと、流れる', await until(top, true));
    await at.first().getByRole('button', { name: 'もう一度送る' }).click();
    same('入り切らない知らせも、押せる', await until(() => at.count(), 1), 1);
    same('止められた物・エラー', page.troubles, []);
  },

  async '入れ物の上に出る知らせ'(browser) {
    const page = await open(browser);
    const at = page.locator('[data-notice]');
    const undo = { text: '狩りを消しました', action: '取り消す' };
    const behind = () => page.locator('main').getByRole('button').count();
    for (const [name, title] of [['peek', '聖遺物の詳細'], ['peek&layer', '11月15日の狩り'], ['form', '祈願を足す'], ['intro', '自分の狩り'], ['stopped', 'この機能はメンテナンス中です'], ['confirm', 'この狩りを消しますか']]) {
      await page.goto(openAt(name));
      const box = page.getByRole('dialog', { name: title });
      await box.waitFor();
      await still(page);
      const inBox = () => box.evaluate((el) => el.contains(document.activeElement));
      const last = box.getByRole('button').last();
      await last.focus();
      const home = await focusedName(page);
      const text = await showNotice(page, undo);
      same(`${name}：知らせが、読み上げに残り、後ろの画面は、外れたまま`, [await at.getByRole('button', { name: '取り消す' }).count(), await behind()], [1, 0]);
      const clear = await page.evaluate(() => { const a = document.querySelector('[data-notice]').getBoundingClientRect(); const head = [...document.querySelectorAll('[role=dialog]:not([aria-hidden=true]) > header button')].at(-1).getBoundingClientRect(); return a.bottom <= head.top || a.top >= head.bottom || a.right <= head.left || a.left >= head.right; });
      same(`${name}：入れ物の閉じるボタンに、重ならない`, clear);
      await page.mouse.click(...text);
      same(`${name}：知らせの字を押しても、入れ物は開いたままで、焦点も動かない`, [await box.count(), await focusedName(page)], [1, home]);
      same(`${name}：そのあと Tab を続けても、焦点が入れ物から出ない`, await box.evaluate((el) => { el.dataset.watch = ''; }).then(() => tabStays(page, '[data-watch]')));
      await last.focus();
      await page.keyboard.press('F6');
      const seen = [await focusedName(page)];
      for (let i = 0; i < 2; i++) {
        await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
        seen.push(await focusedName(page));
      }
      same(`${name}：F6 で知らせに移り、端の先の Tab で、元の所に戻る`, seen, ['取り消す', '閉じる', home]);
      await page.keyboard.press('F6');
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Shift+Tab' : 'Shift+Tab');
      same(`${name}：前の端の先でも、元の所に戻る`, await focusedName(page), home);
      await page.keyboard.press('F6');
      await page.keyboard.press('Escape');
      same(`${name}：知らせの中の Esc は、知らせだけを閉じる`, [await until(() => at.count(), 0), await box.count(), await focusedName(page)], [0, 1, home]);
      await showNotice(page, undo);
      await at.getByRole('button', { name: '取り消す' }).click();
      same(`${name}：知らせのボタンを押しても、入れ物は開いたままで、焦点が中にある`, [await until(() => at.count(), 0), await box.count(), await inBox(), await closes(page), await closes(page, 'layerCloses')], [0, 1, true, 0, 0]);
      await page.keyboard.press('Escape');
      same(`${name}：そのあと、Esc で閉じる`, await until(() => box.count(), 0), 0);
    }

    // スマホの幅では、知らせが、入れ物の頭と同じ幅になる。
    await page.setViewportSize({ width: 390, height: 844 });
    for (const name of ['prep', 'form', 'detail&layer']) {
      await page.goto(openAt(name));
      await page.getByRole('dialog').last().waitFor();
      await still(page);
      await showNotice(page, undo);
      same(`${name}：スマホの幅でも、入れ物の頭に、重ならない`, await page.evaluate(() => document.querySelector('[data-notice]').getBoundingClientRect().top >= document.querySelector('[role=dialog] > header').getBoundingClientRect().bottom));
    }
    await page.setViewportSize({ width: 1440, height: 900 });

    // 後ろの一覧から続けて選ぶ入れ物と、吹き出し。
    await page.goto(HOME);
    const list = part(page, '重ねる');
    await list.getByRole('button', { name: 'Alpha' }).click();
    const detail = page.getByRole('dialog', { name: 'Alpha の詳細' });
    await detail.waitFor();
    await still(page);
    await page.mouse.click(...(await showNotice(page, undo)));
    await at.getByRole('button', { name: '取り消す' }).click();
    await until(() => at.count(), 0);
    same('一覧から選ぶ入れ物は、知らせを押しても、閉じない', [await detail.count(), await closes(page)], [1, 0]);
    await page.keyboard.press('Escape');
    await detail.waitFor({ state: 'detached' });
    const opener = list.getByRole('button', { name: '吹き出し' });
    await opener.click();
    const pop = page.getByRole('dialog', { name: '並べ替え' });
    await pop.waitFor();
    await still(page);
    const inPop = () => pop.evaluate((el) => el.contains(document.activeElement));
    const kept = [];
    for (const press of [async () => {}, async () => pop.getByText('並べ替え', { exact: true }).click()]) {
      await press(); // 借りた部品は、開いてから1度でも押したかで、外を押したと見る条件を替える
      const text = await showNotice(page, undo);
      await page.mouse.click(...text);
      await dragOut(page, at, 60, 700, 'p');
      kept.push([await pop.count(), await inPop()]);
      await at.getByRole('button', { name: '取り消す' }).click();
      kept.push([await until(() => at.count(), 0), await pop.count(), await inPop()]);
      for (const key of ['Enter', 'Escape']) {
        await showNotice(page, undo);
        await page.keyboard.press('F6');
        await page.keyboard.press(key);
        kept.push([await until(() => at.count(), 0), await pop.count(), await inPop()]);
      }
    }
    const one = [[1, true], ...Array(3).fill([0, 1, true])];
    same('吹き出しも、知らせを、どう押しても、閉じず、焦点が中に残る', kept, [...one, ...one]);
    await page.mouse.click(5, 500);
    same('そのあと、外を押すと、閉じる', await until(() => pop.count(), 0), 0);

    // 知らせに移っているあいだに、元の入れ物が閉じる。
    await page.goto(openAt('peek&layer'));
    const layer = page.getByRole('dialog', { name: '11月15日の狩り' });
    await layer.waitFor();
    await still(page);
    await layer.getByRole('button').first().focus();
    await showNotice(page, undo);
    await page.keyboard.press('F6');
    await page.evaluate(() => document.querySelectorAll('[role=dialog]')[1].querySelector('header button').click());
    await layer.waitFor({ state: 'detached' });
    await page.keyboard.press('F6');
    same('元の所が、もう無ければ、残っている入れ物に戻る', await focusIn(page, '[role=dialog]'));
    same('止められた物・エラー', page.troubles, []);
  },

  async '画面の中に残る知らせ'(browser) {
    const page = await open(browser);
    const place = part(page, '知らせ');
    const said = () => page.locator('section[aria-live] > .sr-only').allTextContents();
    same('はじめからある知らせは、読み上げに割り込まない', await said(), []);
    await place.getByRole('button', { name: 'あとから出る' }).click();
    same('あとから出た知らせは、読み上げに伝える', await until(said, ['新しい版があります']), ['新しい版があります']);
    for (const next of ['閉じる', '知らせのあとのボタン']) {
      await place.getByRole('button', { name: '閉じる' }).first().focus();
      await page.keyboard.press('Enter');
      // 1つめを閉じると、次の知らせの、はじめのボタンに移る。
      const want = next === '閉じる' ? '読み直す' : next;
      same(`閉じると、焦点が、近くの押せる物（${want}）に移る`, await until(() => focusedName(page), want), want);
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '手順の進み具合'(browser) {
    const page = await open(browser);
    const walk = (label) => page.locator(`[data-steps="${label}"]`);
    const now = (label) => walk(label).locator('[aria-current=step]').evaluate((el) => [el.textContent, el === document.activeElement]);
    const dots = (label) => walk(label).evaluate((el) => [...el.querySelectorAll('li')].map((n) => Math.round(n.getBoundingClientRect().left)));
    for (const label of ['記録の申請', '配置の調整', '取り込み']) {
      if (label === '取り込み') {
        await page.getByRole('button', { name: '入れ物の中の手順' }).click();
        await page.getByRole('dialog').waitFor();
        await still(page);
      }
      const names = await walk(label).locator('li').allTextContents();
      const places = await dots(label);
      const next = async () => { await walk(label).getByRole('button', { name: '次へ' }).focus(); await page.keyboard.press('Enter'); };
      await next();
      same(`${label}：進むと、いまの段階に焦点が移る`, await until(() => now(label), [names[1], true]), [names[1], true]);
      same(`${label}：段階の位置は、動かない`, await dots(label), places);
      await next();
      same(`${label}：3つめまで進む`, await until(() => now(label), [names[2], true]), [names[2], true]);
      const back = walk(label).getByRole('button', { name: `${names[1].slice(2)}に戻る` });
      same(`${label}：前の段階の名前が長くても、戻るボタンが、1つめの丸に触れない`, await back.evaluate((el) => {
        const box = el.closest('[data-steps]');
        const name = el.lastElementChild;
        const was = [...name.childNodes];
        box.style.width = '640px'; // 名前の出る幅（40rem）の、いちばん狭いとき
        name.textContent = '計測したタイムと、使った編成を見直す';
        const clear = el.getBoundingClientRect().right <= box.querySelector('li > :nth-child(2)').getBoundingClientRect().left;
        name.replaceChildren(...was);
        box.style.width = '';
        return clear;
      }));
      await back.focus();
      await page.keyboard.press('Enter');
      same(`${label}：戻る`, await until(() => now(label), [names[1], false]), [names[1], false]);
      same(`${label}：戻るボタンが残っていれば、焦点もそこに残り、読み上げにだけ伝える`, [await focusedName(page), await until(() => page.locator('section[aria-live] > .sr-only').last().textContent(), names[1].slice(2))], [`${names[0].slice(2)}に戻る`, names[1].slice(2)]);
      await page.keyboard.press('Enter');
      same(`${label}：1つめに戻ると、戻るボタンが消えて、いまの段階に焦点が移る`, [await until(() => now(label), [names[0], true]), await walk(label).getByRole('button', { name: /に戻る/ }).count()], [[names[0], true], 0]);
    }
    // 狭い所（地図の上の細い板・スマホ）。
    await page.goto(HOME);
    const thin = walk('配置の調整');
    await thin.getByRole('button', { name: '次へ' }).click();
    for (const { width, want } of [{ width: 262, want: ['調整', 'スケジュール'] }, { width: 328, want: ['調整', 'スケジュール'] }, { width: 400, want: ['調整スケジュール'] }]) {
      await thin.evaluate((el, w) => { el.style.width = `${w}px`; }, width);
      same(`幅 ${width} でも、段階の名前を、語の途中で折らない`, await until(() => lines(thin.locator('li').last().locator('> :last-child')), want), want);
      same(`幅 ${width} でも、戻るボタンが、1つめの丸に触れない`, await thin.evaluate((el) => el.querySelector('button').getBoundingClientRect().right + 8 <= el.querySelector('li > :nth-child(2)').getBoundingClientRect().left));
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '待っているボタン'(browser) {
    const page = await open(browser);
    const place = part(page, 'ボタン');
    const pressed = (key) => page.evaluate((k) => Number(document.documentElement.dataset[k] ?? 0), key);
    const box = (name) => place.getByRole('button', { name, exact: true }).first().evaluate((el) => { const r = el.getBoundingClientRect(); return [r.width, r.height]; });
    const before = await box('記録を送る');
    await place.getByRole('switch', { name: /終わるのを/ }).click();
    for (const name of ['記録を送る', 'もう一度', '黒い面で待つ']) {
      const button = place.getByRole('button', { name, exact: true });
      await button.focus();
      await page.keyboard.press('Enter');
      same(`${name}：待っているあいだは、キーで押しても受けず、焦点が残る`, [await pressed('pressed'), await button.getAttribute('aria-disabled'), await focused(page)], [0, 'true', name]);
      await button.click({ force: true });
      same(`${name}：待っているあいだは、マウスで押しても受けない`, await pressed('pressed'), 0);
    }
    same('待っているあいだも、大きさは変わらない', await box('記録を送る'), before);
    await place.getByRole('switch', { name: /終わるのを/ }).click();
    await place.getByRole('button', { name: '記録を送る' }).click();
    same('終わると、また受ける', await pressed('pressed'), 1);

    const field = place.getByRole('textbox', { name: '送る名前' });
    await field.fill('かな');
    await field.press('Enter');
    await field.press('Enter');
    const send = place.getByRole('button', { name: '送る', exact: true });
    await send.focus();
    await page.keyboard.press('Enter');
    same('送っているあいだは、欄の Enter でも、ボタンでも、もう1度送らず、焦点が残る', [await pressed('sent'), await focused(page), await page.locator('section[aria-live] > .sr-only').last().textContent()], [1, '送る', '送っています']);
    await until(() => send.getAttribute('aria-disabled'), null);
    await page.keyboard.press('Enter');
    same('終わると、また送れる', await pressed('sent'), 2);
    same('止められた物・エラー', page.troubles, []);
  },

  async '表'(browser) {
    const page = await open(browser);
    const named = (name) => part(page, '表').getByRole('table', { name });
    const [runs, rules, thin] = [named('狩りの一覧'), named('分類のちがい'), named('細い所の表')];
    const count = (table) => Promise.all(['columnheader', 'rowheader', 'cell'].map((role) => table.getByRole(role).count()));
    /** 値の横に添える見出しが、見えているか。 */
    const beside = (table) => table.locator('td > span[aria-hidden=true]').first().isVisible();
    /** 1行めの、値の並び：横か、縦か。 */
    const down = (table) => table.locator('tbody tr').first().evaluate((el) => { const [a, b] = [...el.querySelectorAll('td')].map((n) => n.getBoundingClientRect()); return b.top >= a.bottom - 1; });
    const box = runs.locator('..');
    const state = () => box.evaluate((el) => [el.getAttribute('role'), el.tabIndex, el.scrollWidth > el.clientWidth + 1, el.parentElement.hasAttribute('data-start'), el.parentElement.hasAttribute('data-end')]);

    same('広いとき：見出しと値の数', [await count(runs), await count(rules), await count(thin)], [[7, 4, 24], [3, 3, 6], [3, 3, 6]]);
    same('広いとき：表のまま並び、値の横の見出しは出さない', [await beside(rules), await down(rules)], [false, false]);
    same('画面が広くても、置いた所が狭ければ、組み替える', [await beside(thin), await down(thin)], [true, true]);
    same('入るときは、横に送る枠にしない', await until(state, [null, -1, false, false, false]), [null, -1, false, false, false]);

    await page.setViewportSize({ width: 390, height: 844 });
    same('入りきらないときは、名前のある、送れる枠になる', await until(state, ['group', 0, true, false, true]), ['group', 0, true, false, true]);
    same('狭いとき：見出しと値の数（狭い所で出さない列の分だけ減る）', [await count(runs), await count(rules)], [[6, 4, 20], [3, 3, 6]]);
    same('狭いとき：値の横に、見出しが出て、縦に並ぶ', [await beside(rules), await down(rules)], [true, true]);
    same('組み替えても、値の名前に、見出しが混ざらない', await rules.getByRole('cell', { name: '拾わなくてよい', exact: true }).count(), 1);
    if (engine === 'chromium') {
      // ブラウザが、読み上げの道具に渡しているもの。並べ方（display）を替えると、表の意味が外れることがある。
      const session = await page.context().newCDPSession(page);
      const { nodes } = await session.send('Accessibility.getFullAXTree');
      const roles = Object.groupBy(nodes.filter((n) => !n.ignored), (n) => n.role?.value ?? '');
      const all = ['columnheader', 'rowheader'].map((role) => roles[role]?.length ?? 0);
      const ours = page.locator('table[role=table]');
      same(`組み替えた表も、読み上げの道具には、表として渡る（${all.join('・')}）`, [roles.table?.length, ...all], [await ours.count(), await ours.getByRole('columnheader').count(), await ours.getByRole('rowheader').count()]);
    }

    // 横に送る：行の見出しは、左に留まり、下を通る字を隠す。
    const head = runs.getByRole('rowheader').first();
    const kept = () => head.evaluate((el) => { const [r, b] = [el, el.closest('div')].map((n) => n.getBoundingClientRect()); return [Math.abs(r.left - b.left) < 1, el.contains(document.elementFromPoint(r.right - 6, r.top + r.height / 2)), getComputedStyle(el).backgroundColor]; });
    await head.scrollIntoViewIfNeeded();
    await page.keyboard.press('Shift');
    await box.evaluate((el) => el.focus({ focusVisible: true }));
    same('送れる枠の焦点の輪', await box.evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
    for (let i = 0; i < 30 && (await state())[4]; i++) {
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(60);
    }
    same('矢印のキーで、右の端まで送れて、続きの印が、左に移る', await until(state, ['group', 0, true, true, false]), ['group', 0, true, true, false]);
    same('送っても、行の見出しが、左に留まり、白い面で、下を通る字を隠す', await kept(), [true, true, 'rgb(255, 255, 255)']);
    await runs.getByRole('button', { name: '11/15 を直す' }).focus();
    // 移る先が、枠の中には入っていて、留まる列の下に隠れている所で止める。
    await runs.getByRole('link').first().evaluate((el) => { const box = el.closest('[role=group]'); box.scrollLeft += el.getBoundingClientRect().left - box.getBoundingClientRect().left - 4; });
    if (engine === 'webkit') await runs.getByRole('link').first().focus(); // WebKit は、Tab でリンクを飛ばす
    else await page.keyboard.press('Shift+Tab');
    const edit = runs.getByRole('button', { name: '11/15 を直す' });
    same('戻って焦点の移った物が、留まる列の下に隠れない', [await focused(page), await until(() => runs.evaluate((el) => document.activeElement.getBoundingClientRect().left >= el.querySelector('tbody th').getBoundingClientRect().right - 0.5), true)], ['メインルート', true]);
    /** 移る先が、枠の右の端で、少しだけ見えている所で止めてから、進む。 */
    const peep = async () => {
      await edit.evaluate((el) => { const box = el.closest('[role=group]'); box.scrollLeft += el.getBoundingClientRect().left - box.getBoundingClientRect().right + 5; });
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
    };
    await peep();
    same('進んで焦点の移った物が、右の端で切れない', [await focusedName(page), await until(() => edit.evaluate((el) => el.getBoundingClientRect().right <= el.closest('[role=group]').getBoundingClientRect().right + 0.5), true)], ['11/15 を直す', true]);
    await runs.getByRole('link').first().focus();
    await edit.evaluate((el) => { el.style.minWidth = '400px'; });
    await peep();
    // 焦点の輪の分の 4px。WebKit は、送る量の、1px に満たない分を切り捨てるので、5px 近くになる。
    same('見える幅より大きい物は、頭から見せる', [await focusedName(page), await until(() => edit.evaluate((el) => { const gap = el.getBoundingClientRect().left - el.closest('table').querySelector('tbody th').getBoundingClientRect().right; return gap > 3.5 && gap < 5.5; }), true)], ['11/15 を直す', true]);
    await edit.evaluate((el) => { el.style.minWidth = ''; });

    await box.focus();
    await page.setViewportSize({ width: 1440, height: 900 });
    same('幅が広がって、送らなくてよくなっても、焦点が残る', [await until(state, [null, -1, false, false, false]), await box.evaluate((el) => el === document.activeElement)], [[null, -1, false, false, false], true]);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
    const share = () => head.evaluate((el) => el.offsetWidth / el.closest('div').clientWidth <= 0.55);
    same('字が2倍でも、留まる列が、枠を埋めない', [await until(share, true), await until(() => part(page, '切れ目の無い長い語').getByRole('table').first().getByRole('rowheader').evaluate((el) => el.offsetWidth / el.closest('div').clientWidth <= 0.6), true)], [true, true]);
    same('止められた物・エラー', page.troubles, []);
  },

  async '節の頭とタイム'(browser) {
    const page = await open(browser);
    const section = part(page, '節の頭').getByRole('region', { name: 'ホームに載っている記録' });
    same('節の名前と、見出しの段', [await section.getByRole('heading', { level: 2 }).textContent(), await section.getByRole('region', { name: '節の中の節' }).getByRole('heading', { level: 3 }).count()], ['ホームに載っている記録', 1]);
    const lines = () => part(page, '節の頭').evaluate((el) => ['ホームに載っている記録', '線で区切った並び'].map((name) => getComputedStyle([...el.querySelectorAll('h2, h3')].find((h) => h.textContent === name).parentElement).borderBottomWidth));
    same('頭の下の線は、線で区切った並びの上だけ', await lines(), ['0px', '1px']);
    const time = part(page, 'タイム').locator('.text-fig-2xl');
    same('読み上げる文は、見える所に出ない', await time.locator('.sr-only').evaluate((el) => [el.textContent, el.offsetWidth]), ['31分42秒08', 1]);
    same('選び取って写すと、見えている字だけになる', await time.evaluate((el) => { const s = getSelection(); s.selectAllChildren(el); const t = s.toString().trim(); s.removeAllRanges(); return t; }), '31:42.08');
    // 秒より下は、大きい字の6割。ただし、12px より小さくしない。
    const rests = part(page, 'タイム').locator('[aria-hidden=true] > span');
    same('秒より下の、字の大きさ', await rests.evaluateAll((all) => all.map((el) => { const [rest, main] = [el, el.parentElement].map((e) => parseFloat(getComputedStyle(e).fontSize)); return Math.abs(rest - Math.max(main * 0.6, 12)) < 0.1; })), [true, true, true, true, true]);
    // 数えているあいだ、数が替わっても、字の並びが動かない。
    const widths = await page.evaluate(() => ['voice-figure', 'voice-rank font-bold', 'voice-data'].map((voice) => {
      const el = document.querySelector('main').appendChild(Object.assign(document.createElement('span'), { className: `${voice} text-fig-l` }));
      const all = '0123456789'.split('').map((n) => { el.textContent = n.repeat(8); return el.getBoundingClientRect().width; });
      el.remove();
      return Math.max(...all) - Math.min(...all) < 0.5;
    }));
    same('どの数字も、同じ幅', widths, [true, true, true]);
    same('止められた物・エラー', page.troubles, []);
  },

  async '大きな薄い英字'(browser) {
    const page = await open(browser);
    const bars = page.locator('[data-part] h1.sr-only + [aria-hidden=true]');
    for (const [width, size] of [[320, '100%'], [390, '200%'], [768, '100%'], [1440, '100%'], [1920, '100%']]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((s) => document.documentElement.style.setProperty('font-size', s), size);
      const cut = () => bars.evaluateAll((all) => all.filter((el) => { const r = document.createRange(); r.selectNodeContents(el); return r.getBoundingClientRect().right > el.getBoundingClientRect().right + 1; }).map((el) => el.textContent));
      same(`幅 ${width}・字 ${size}：英字の右が、切れない`, await until(cut, []), []);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '100%'));
    /** 大文字の高さのうち、見えている割合と、帯の下の端に届いているか（届いていれば、切れている）。撮った画像で、字のある段を数える。帯の少し下まで写す（切れずに、はみ出していれば、多くなる）。 */
    const shown = async (word) => {
      const bar = bars.filter({ hasText: word });
      await bar.scrollIntoViewIfNeeded();
      const box = await bar.boundingBox();
      const rows = await shades(page, { x: Math.round(box.x) + 24, y: Math.round(box.y), width: Math.round(box.width / 3), height: Math.round(box.height) + 6 }, true);
      const ink = rows.map(([low, high]) => high - low > 0.02);
      const tall = await bar.locator('span').evaluate((el) => Number.parseFloat(getComputedStyle(el).fontSize) * 0.7);
      return [ink.filter(Boolean).length / tall, ink[Math.round(box.height) - 3]];
    };
    for (const [word, share] of [['WISHES', 0.8], ['MY HUNT', 0.8], ['ROUTE', 0.8], ['LEADERBOARD', 1]]) {
      const [got, cut] = await shown(word);
      // 丸い字は、上と下に少しはみ出すので、数 % 多めに出る。
      same(`${word}：${share < 1 ? '下の2割が切れて、8割が見える' : '切れずに、全部が見える'}（${got.toFixed(2)}）`, [Math.abs(got - share) < 0.07, cut], [true, share < 1]);
    }
    const act = part(page, '大きな薄い英字').getByRole('button', { name: 'ホーム' });
    /** 英字と、上に重ねる物の、上下の重なり。 */
    const overlap = () => act.evaluate((el) => { const word = el.closest('[data-part]').querySelectorAll('h1 + [aria-hidden=true]')[1].getBoundingClientRect(); return Math.round(word.bottom - el.getBoundingClientRect().top) > 0; });
    same('広いときは、英字に重ねる', await overlap());
    same('英字の上に重なる物を、押せる', await act.evaluate((el) => { el.scrollIntoView({ block: 'center' }); const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }));
    await page.setViewportSize({ width: 390, height: 844 });
    same('狭いときは、英字の下に、段を分ける', await until(overlap, false), false);
    same('画面の名前は、見出しで伝える', await part(page, '大きな薄い英字').getByRole('heading', { level: 1 }).allTextContents(), ['見本：祈願', '見本：自分の狩り', '見本：ルート', '見本：記録']);
    same('止められた物・エラー', page.troubles, []);
  },

  async 'すりガラスの板'(browser) {
    const page = await open(browser);
    for (const ground of ['dark', 'light']) {
      const board = part(page, 'すりガラスの板').locator(`[data-ground=${ground}]`).getByRole('region', { name: '板' });
      await board.scrollIntoViewIfNeeded();
      await still(page);
      const { x, y, width, height } = await board.boundingBox();
      // 字の無い、左右の余白で、面の色を測る。後ろの色が透けるので、いちばん暗い所と、明るい所で見る。
      const edges = [x + 5, x + width - 13].map((left) => ({ x: Math.round(left), y: Math.round(y + 40), width: 8, height: Math.round(height - 60) }));
      const seen = [...(await shades(page, edges[0])), ...(await shades(page, edges[1]))];
      const [low, high] = [Math.min(...seen), Math.max(...seen)];
      const colors = await board.evaluate((el) => {
        const line = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
        const light = (color) => { const [r, g, b] = color.match(/[\d.]+/g).map(Number); return 0.2126 * line(r / 255) + 0.7152 * line(g / 255) + 0.0722 * line(b / 255); };
        const clear = (n) => { for (let at = n; at !== el; at = at.parentElement) if (getComputedStyle(at).backgroundColor !== 'rgba(0, 0, 0, 0)' || at.matches('button, label')) return false; return true; };
        const texts = [...el.querySelectorAll('*')].filter((n) => !n.closest('.sr-only') && [...n.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()) && clear(n));
        const probe = el.appendChild(document.createElement('i'));
        probe.style.color = 'var(--color-edge)';
        const edge = light(getComputedStyle(probe).color);
        probe.remove();
        return { texts: texts.map((n) => [n.textContent, light(getComputedStyle(n).color)]), edge };
      });
      const against = (light) => Math.min(...[low, high].map((face) => (Math.max(face, light) + 0.05) / (Math.min(face, light) + 0.05)));
      const worst = Math.min(...colors.texts.map(([, light]) => against(light)));
      same(`${ground}：じかに載る字が、4.5:1 以上（${colors.texts.length}つ。いちばん低くて ${worst.toFixed(2)}）`, [colors.texts.length >= 8, colors.texts.filter(([, light]) => against(light) < 4.5)], [true, []]);
      same(`${ground}：形を示す線が、3:1 以上（${against(colors.edge).toFixed(2)}）`, against(colors.edge) >= 3);
      same(`${ground}：後ろが、うっすら透ける（面の明るさ ${low.toFixed(2)}〜${high.toFixed(2)}）`, ground === 'dark' ? high < 0.7 : low > 0.7);
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '閉じるのと同時に、渡す中身が無くなる'(browser) {
    const page = await open(browser);
    const list = part(page, '重ねる');
    await list.scrollIntoViewIfNeeded();
    await list.getByRole('button', { name: 'Alpha' }).click();
    const box = page.locator('[role=dialog]');
    await box.waitFor();
    await still(page);
    const text = await box.textContent();
    await page.evaluate(() => document.documentElement.style.setProperty('--transition-duration-exit', '1s'));
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => document.querySelector('[role=dialog][data-ending-style]') !== null);
    same('消え終わるまで、開いていたときの中身のまま', await box.textContent(), text);
    await box.waitFor({ state: 'detached' });
    await list.getByRole('button', { name: 'Bravo' }).click();
    same('開き直すと、新しい中身が出る', await box.getByRole('heading').first().textContent(), 'Bravo の詳細');
    same('止められた物・エラー', page.troubles, []);
  },

  async '色をまとめて替える設定'(browser) {
    const page = await open(browser, { forcedColors: 'active' });
    if (!(await page.evaluate(() => matchMedia('(forced-colors: active)').matches))) return; // まねられないブラウザ
    const main = part(page, 'ボタン').getByRole('button', { name: '計測開始' }).first();
    same('主のボタンは、後ろの面を出さず、枠で示す', await main.evaluate((el) => [getComputedStyle(el, '::before').display, getComputedStyle(el).borderTopWidth]), ['none', '2px']);
    await page.getByRole('button', { name: '計測の準備' }).click();
    await page.getByRole('dialog').waitFor();
    same('横から出る入れ物に、境目の線がある', await page.getByRole('dialog').evaluate((el) => getComputedStyle(el).borderLeftWidth), '1px');
    for (const name of ['intro', 'stopped', 'peek&layer']) {
      await page.goto(openAt(name));
      await page.getByRole('dialog').last().waitFor();
      same(`入れ物（${name}）に、境目の線がある`, await page.getByRole('dialog').last().evaluate((el) => getComputedStyle(el).borderTopWidth), '1px');
    }
    await page.goto(HOME);
    // 線の色が、地と同じだと見えない。
    const seen = (at, side, pseudo) => at.evaluate((el, [s, p]) => { const c = getComputedStyle(el, p); return [c[`${s}Style`], c[`${s}Width`], c[`${s}Color`] !== getComputedStyle(document.body).backgroundColor]; }, [side, pseudo]);
    same('選んだタブの下線が、線で残る', await seen(part(page, 'タブ').locator('[role=tablist] > [role=presentation] > *').first(), 'borderBottom'), ['solid', '3px', true]);
    same('選んだ札は、枠が太くなる', await seen(part(page, '札').getByRole('button', { name: 'No Mavuika' }), 'outline'), ['solid', '1px', true]);
    const pair = await part(page, '切替').getByRole('group', { name: '祈願' }).evaluate((el) => [...el.querySelectorAll('label')].slice(0, 2).map((n) => [getComputedStyle(n.firstElementChild).backgroundColor, getComputedStyle(n).color, getComputedStyle(n).outlineStyle]));
    same('切替の、選んだ札は、面と字の色が違い、札に枠がある', [pair[0][0] !== pair[1][0], pair[0][1] !== pair[1][1], pair[0][0] !== pair[0][1], pair[1][0] !== pair[1][1], pair[1][2]], [true, true, true, true, 'solid']);
    // 待っているボタン：流れる帯は、背景の絵なので消える。ほかの印が要る。
    const buttons = part(page, 'ボタン');
    const waiting = buttons.getByRole('switch', { name: /終わるのを/ });
    await waiting.click();
    const handles = await buttons.locator('button[aria-disabled=true]').elementHandles();
    const pictures = async () => { const all = []; for (const at of handles) all.push(await at.screenshot()); return all; };
    const on = await pictures();
    await waiting.click();
    const off = await pictures();
    const marks = [];
    for (const [i, picture] of on.entries()) marks.push((await changed(page, off[i], picture)) > 100);
    same('待っているボタンに、印が残る', marks, Array(5).fill(true));
    // 手順：済み・いま・まだ を、丸の面でも見分けられる。
    const dots = await part(page, '手順').getByRole('list', { name: '戻るの無い手順' }).evaluate((el) => [...el.querySelectorAll('li > :nth-child(2)')].map((n) => getComputedStyle(n).backgroundColor));
    same('いまの段階の丸は、塗ったまま残る', dots[0] !== dots[1]);
    await showNotice(page, { tone: 'fail', text: '送れませんでした' });
    same('知らせに、境目の線がある', await seen(page.locator('[data-notice]'), 'borderTop'), ['solid', '1px', true]);
    same('表の、印の付いた行に、線が残る', await seen(part(page, '表').locator('tr[aria-current] > *').first(), 'borderLeft'), ['solid', '4px', true]);
    same('板に、境目の線がある', await seen(part(page, 'すりガラスの板').getByRole('region').first(), 'borderTop'), ['solid', '1px', true]);
    same('直してほしい札は、枠が太くなる', await seen(part(page, '札').getByText('差し戻し').locator('..'), 'borderTop'), ['solid', '2px', true]);
  },

  async '吹き出しと、名前の札'(browser) {
    const page = await open(browser);
    const opener = part(page, '重ねる').getByRole('button', { name: '吹き出し' });
    await opener.click();
    const pop = page.getByRole('dialog', { name: '並べ替え' });
    await pop.waitFor();
    await still(page);
    same('吹き出しは、画面の中に収まる', await pop.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight; }));
    await page.keyboard.press('Escape');
    await pop.waitFor({ state: 'detached' });
    same('Esc で閉じて、元のボタンに焦点が戻る', await page.evaluate(() => document.activeElement?.textContent), '吹き出し');
    await part(page, 'ボタン').getByRole('button', { name: '名前を直す' }).hover();
    await page.getByText('名前を直す', { exact: true }).waitFor();
    same('止められた物・エラー', page.troubles, []);
  },

  async '指で押せる広さ'(browser) {
    if (engine === 'firefox') return; // Firefox は、指の画面をまねられない
    const page = await open(browser, { width: 390, height: 844, hasTouch: true, isMobile: true });
    same('指で押すとき、44px に足りない物', await tooNarrow(page, 'main'), []);
    for (const name of ['intro', 'confirm', 'peek&layer']) {
      await page.goto(openAt(name));
      const box = page.getByRole('dialog').last();
      await box.waitFor();
      await still(page);
      same(`指で押すとき、44px に足りない物（${name}）`, await tooNarrow(page, '[role=dialog]:not([aria-hidden=true])'), []);
    }
    await page.goto(HOME);
    await showNotice(page, { tone: 'fail', text: '送れませんでした', action: 'もう一度' });
    same('指で押すとき、44px に足りない物（知らせ）', await tooNarrow(page, '[data-notice]'), []);
  },

  async '動きを減らす設定'(browser) {
    const page = await open(browser, { reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '計測の準備' }).click();
    await page.getByRole('dialog').waitFor();
    same('動きが、1つも残らない', await page.evaluate(() => document.getAnimations().length), 0);
    for (const name of ['intro', 'confirm', 'peek&layer']) {
      await page.goto(openAt(name));
      await page.getByRole('dialog').last().waitFor();
      same(`動きが、1つも残らない（${name}）`, await page.evaluate(() => document.getAnimations().length), 0);
    }
    await page.goto(HOME);
    await part(page, 'ボタン').getByRole('switch', { name: /終わるのを/ }).click();
    await showNotice(page, { text: '消しました', action: '取り消す' });
    same('知らせも、待っているボタンも、動かない', await page.evaluate(() => document.getAnimations().length), 0);
    same('待っているボタンの帯は、引いたまま見える', await part(page, 'ボタン').getByRole('button', { name: '黒い面で待つ' }).evaluate((el) => { const s = getComputedStyle(el); return [s.backgroundImage.startsWith('linear-gradient'), s.backgroundSize]; }), [true, '100% 3px']);
    await page.locator('[data-notice]').getByRole('button', { name: '取り消す' }).click();
    same('動かなくても、押すと知らせが消える', await until(() => page.locator('[data-notice]').count(), 0), 0);
    same('切替も、動かずに替わる', await page.evaluate(() => [...document.querySelectorAll('*')].filter((el) => getComputedStyle(el).transitionDuration.split(',').some((d) => parseFloat(d) > 0)).length), 0);
  },

  async '画像と、仮の表示'(browser) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    let release = () => {};
    const held = new Promise((r) => (release = r));
    await page.route('**/*.svg?slow', async (route) => { await held; await route.continue(); });
    await page.goto(HOME, { waitUntil: 'commit' });
    const slow = part(page, '画像').getByRole('img', { name: '遅い画像' });
    const height = () => part(page, '画像').evaluate((el) => el.getBoundingClientRect().height);
    await part(page, '画像').getByRole('img', { name: '届かない画像' }).waitFor();
    const before = await height();
    same('届く前は、絵を見せない', await slow.evaluate((el) => getComputedStyle(el).opacity), '0');
    release();
    await page.waitForFunction(() => getComputedStyle(document.querySelector('img[alt="遅い画像"]')).opacity === '1');
    same('届いても、枠の大きさが変わらない', await height(), before);
    await page.getByRole('button', { name: '仮の表示と入れ替える' }).click();
    same('仮の表示から本物に替わっても、高さが変わらない', Math.abs((await height()) - before) < 1);
  },

  async '書体が届かないとき'(browser) {
    // 切れ目の無い長い語は、どこで折れるかが書体で変わるので、数えない。表の行は、数字の書体との混ざり方の端数で、1行に 1px まで変わる。
    const parts = async (page) => page.evaluate(() => [...document.querySelectorAll('[data-part]:not([data-part="切れ目の無い長い語"])')].map((el) => ({ high: Math.round(el.getBoundingClientRect().height), rows: el.querySelectorAll('tbody tr').length })));
    // 数字の幅（英字は、2割ほど広い）。代わりの書体の幅が合っていないと、書体が届いたときに、並びが動く。
    const widths = async (page) => part(page, '字').evaluate((el) => [...el.querySelectorAll('.voice-figure, .voice-data')].filter((n) => /^[\d:,.+-]+$/.test(n.textContent)).map((n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().width; }));
    // かなと漢字の幅。かなを細く組む書体が代わりに出ると、書体が届いたときに、折り返しが変わる。
    const kana = async (page) => page.evaluate(async () => {
      const el = document.querySelector('main').appendChild(document.createElement('b'));
      el.style.cssText = 'position: absolute; white-space: nowrap; font-size: 100px';
      el.textContent = '調整スケジュール、現在の配置';
      await document.fonts.load('700 100px "Zen Kaku Gothic New"', el.textContent).catch(() => {});
      const { width } = el.getBoundingClientRect();
      el.remove();
      return width;
    });
    const ready = await open(browser);
    const loaded = await parts(ready);
    const wide = await widths(ready);
    const full = await kana(ready);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.route('**/*.woff2', (route) => route.abort());
    await page.goto(HOME);
    await page.locator('main').waitFor();
    await page.screenshot({ path: join(OUT, `no-fonts-${engine}.png`), fullPage: true });
    const moved = (await parts(page)).map(({ high }, i) => Math.abs(high - loaded[i].high));
    same(`書体が無くても、どの節の高さも、5px（表は、1行に 1px）より多くは変わらない（${moved.join('・')}）`, moved.every((d, i) => d <= Math.max(5, loaded[i].rows)));
    const slim = await kana(page);
    same(`書体が無くても、かなと漢字の幅が、同じ（${Math.round(full)}・${Math.round(slim)}）`, Math.abs(slim / full - 1) < 0.02);
    const off = (await widths(page)).map((w, i) => Math.round((w / wide[i] - 1) * 100));
    same(`代わりの書体の、数字の幅が、1割より多くは違わない（${off.join('・')}%）`, Math.max(...off.map(Math.abs)) <= 10);
  },
};

async function shoot(browser) {
  for (const width of SHOTS) {
    const height = width < 720 ? 844 : 900;
    const page = await open(browser, { width, height });
    await page.screenshot({ path: join(OUT, `parts-${width}-${engine}.png`), fullPage: true, animations: 'disabled' });
    for (const name of ['prep', 'detail', 'form', 'detail&layer', 'intro', 'stopped', 'confirm']) {
      const sheet = await open(browser, { width, height, url: openAt(name) });
      await sheet.getByRole('dialog').last().waitFor();
      await still(sheet);
      await sheet.screenshot({ path: join(OUT, `${name.replace('&', '-')}-${width}-${engine}.png`) });
      await sheet.context().close();
    }
    await page.context().close();
  }
}

/** 2つの画面を、同じ幅で撮って、左右に並べる。 */
async function beside(browser, ours, theirs) {
  for (const width of SHOTS) {
    const height = width < 720 ? 844 : 900;
    const files = [];
    for (const [name, url] of [['ours', new URL(ours, HOME).href], ['theirs', theirs]]) {
      const page = await open(browser, { width, height, url });
      await page.waitForLoadState('networkidle');
      await still(page).catch(() => {});
      const path = join(OUT, `beside-${width}-${name}.png`);
      await page.screenshot({ path });
      files.push(readFileSync(path).toString('base64'));
      await page.context().close();
    }
    const context = await browser.newContext({ viewport: { width: width * 2 + 24, height } });
    const page = await context.newPage();
    await page.setContent(`<body style="margin:0;display:flex;gap:24px;background:#d33">${files.map((f) => `<img src="data:image/png;base64,${f}" width="${width}">`).join('')}</body>`);
    await page.waitForFunction(() => [...document.images].every((i) => i.complete));
    await page.screenshot({ path: join(OUT, `beside-${width}.png`) });
    await context.close();
  }
}

/** 1つのブラウザで、確かめて、撮る。 */
async function run(name) {
  engine = name;
  const browser = await playwright[name].launch();
  for (const [title, check] of Object.entries(CHECKS).filter(([n]) => n.includes(only))) {
    await check(browser).catch((e) => failures.push(`${engine}：${title}：${String(e.message).split('\n')[0]}`));
    // 開いた画面を残すと、見本の動きが裏で回り続け、メモリも、たまっていく（WebKit で 6GB を越えた）。
    await Promise.all(browser.contexts().map((context) => context.close()));
  }
  if (!only) await shoot(browser);
  await browser.close();
}

/** 1つのブラウザの分を、別のプロセスで走らせて、結果を受け取る。結果を送らずに終わったものは、合わないものとして数える。 */
const apart = (name) =>
  new Promise((resolve) => {
    let result = { done: 0, failures: [`${name}：途中で止まりました`] };
    fork(fileURLToPath(import.meta.url), [name, ...(only ? ['--only', only] : []), '--served'])
      .on('message', (sent) => { result = sent; })
      .on('exit', () => resolve(result));
  });

if (served) {
  process.on('disconnect', () => process.exit(1)); // 親が止められたら、残らない。
  await run(args[0]);
  await new Promise((sent) => process.send({ done, failures }, sent));
  process.exit(0);
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const server = await serve();
try {
  const besideAt = args.indexOf('--beside');
  if (besideAt >= 0) {
    const [ours, theirs] = args.slice(besideAt + 1);
    if (!ours || !theirs) throw new Error('--beside のあとに、見本の道と、並べる画面の URL を書きます。');
    const browser = await playwright.chromium.launch();
    await beside(browser, ours, theirs);
    await browser.close();
  } else {
    const engines = args.length ? args : ['chromium', 'firefox', 'webkit'];
    const results = freemem() < ROOM ? [] : await Promise.all(engines.map(apart));
    for (const name of engines.slice(results.length)) results.push(await apart(name));
    for (const result of results) {
      done += result.done;
      failures.push(...result.failures);
    }
  }
} finally {
  await server.close();
}
console.log(`撮ったもの：${OUT}`);
if (failures.length) {
  console.error(`確かめ ${done} のうち、合わないもの ${failures.length}：\n- ${failures.join('\n- ')}`);
  process.exit(1);
}
if (done) console.log(`確かめ ${done}：全部通りました。`);
