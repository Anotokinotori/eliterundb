// 見本の画面を、本物のブラウザで動かして確かめ、いくつかの幅で撮る（DK-0089）。手元だけで使う。
//
//   npm run look -w @eliterundb/web                      3つのブラウザで動きを確かめ、画面を撮る
//   npm run look -w @eliterundb/web -- chromium          1つのブラウザだけ
//   npm run look -w @eliterundb/web -- --beside <見本の道> <並べる画面の URL>
//                                                        2つを同じ幅で撮り、左右に並べた1枚にする（左が、いま作っているもの）
//
// - 見本の画面を、配る束と同じ組み立て方で別の場所に組み立て、応答のヘッダー（public/_headers）を付けて配る。
//   本番でだけ止まる物（差し込んだスタイル・外への通信など）に、手元で気づくため。
// - 撮ったものは .look/（Git に入らない）。並べる相手には、公開してはいけない絵が写ることがあるので、外に出さない。
// - ブラウザは npx playwright install で入れる。
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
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

const args = process.argv.slice(2);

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

/** 画面を開き、中身と書体が出るまで待つ。止められた物・エラーを集める。 */
async function open(browser, { width = 1440, height = 900, url = HOME, ...options } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, locale: 'ja-JP', ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  page.troubles = [];
  page.on('pageerror', (e) => page.troubles.push(e.message));
  page.on('console', (m) => {
    // 見本には、わざと届かない画像が1つある。
    if (m.type() === 'error' && !/404|none\.svg/.test(m.text() + m.location().url)) page.troubles.push(m.text());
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

const CHECKS = {
  async 'はみ出さない'(browser) {
    const page = await open(browser);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 800 });
      same(`幅 ${width} で、横にはみ出さない`, await overflow(page), 0);
    }
    // 字を 2倍 にしたとき（端末やブラウザの字の大きさの設定）。
    await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
    for (const width of [390, 1440]) {
      await page.setViewportSize({ width, height: 800 });
      same(`字が2倍でも、幅 ${width} で、横にはみ出さない`, await overflow(page), 0);
    }
    same('止められた物・エラー', page.troubles, []);
  },

  async '押せる物の名前と、焦点の輪'(browser) {
    const page = await open(browser);
    const tree = await page.locator('body').ariaSnapshot();
    same('名前の無い、押せる物', tree.split('\n').filter((l) => /^\s*- (?:button|link|textbox|checkbox|switch|radio|combobox|group|dialog)(?:\s*\[|:|$)/.test(l)), []);
    const missing = [];
    let count = 0;
    // WebKit は、既定では、ボタンやリンクに Tab で移らない（Mac の設定）。じかに焦点を移して見る。
    for (const at of await page.locator('main :is(a, button, input, select, textarea):enabled, main a').all()) {
      await page.keyboard.press('Shift'); // キーボードで使っている、とブラウザに思わせる
      const ring = await at.evaluate((el) => {
        el.focus({ focusVisible: true });
        const s = getComputedStyle(el);
        return `${el.getAttribute('aria-label') ?? el.textContent ?? ''}：${s.outlineStyle} ${s.outlineWidth}`;
      });
      count++;
      if (!ring.endsWith('：solid 2px')) missing.push(ring);
    }
    same('焦点の輪が、2px で出ない物', missing, []);
    same('焦点を見た物の数が 30 より多い', count > 30);
  },

  async 'キーボードだけで、選ぶ・送る'(browser) {
    const page = await open(browser);
    const people = part(page, '選ぶ').getByRole('group', { name: '人数' });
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

  async '横から出る入れ物'(browser) {
    const page = await open(browser);
    const opener = page.getByRole('button', { name: '入力の途中がある' });
    await opener.focus();
    await page.keyboard.press('Enter');
    const form = page.getByRole('dialog', { name: '祈願を足す' });
    await form.waitFor();
    await still(page);
    same('開くと、焦点が中に移る', await focusIn(page, '[role=dialog]'));
    const order = [];
    for (let i = 0; i < 6; i++) {
      await page.keyboard.press(engine === 'webkit' ? 'Alt+Tab' : 'Tab');
      await page.waitForTimeout(20); // 押しっぱなしの速さ。間を空けずに送ると、端で折り返す前に、次の Tab が届く（人の手では起きない）
      order.push(await focusIn(page, '[role=dialog]'));
    }
    same('Tab を続けても、焦点が後ろに出ない', order, Array(6).fill(true));
    await page.mouse.click(200, 400);
    same('入力の途中の入れ物は、後ろを押しても閉じない', await form.isVisible());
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
    same('別の候補を押すと、開いたまま替わる', await detail.getByRole('heading').textContent(), 'Bravo の詳細');
    await page.waitForFunction(() => document.querySelector('[role=dialog]')?.scrollTop === 0);
    const next = detail.getByRole('button', { name: '次の候補' });
    await next.focus();
    await page.keyboard.press('Enter');
    same('中のボタンで中身を替えても、焦点が中に残る', [await detail.getByRole('heading').textContent(), await focusIn(page, '[role=dialog]')], ['Charlie の詳細', true]);
    const other = list.getByRole('button', { name: /候補でないボタン/ });
    await other.click({ force: true });
    await detail.waitFor({ state: 'detached' });
    same('候補でない所を押すと閉じて、その所の操作はしない', await other.textContent(), '候補でないボタン 0');
    await other.click();
    same('閉じたあとは、ふつうに押せる', await other.textContent(), '候補でないボタン 1');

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

  async '色をまとめて替える設定'(browser) {
    const page = await open(browser, { forcedColors: 'active' });
    if (!(await page.evaluate(() => matchMedia('(forced-colors: active)').matches))) return; // まねられないブラウザ
    const main = part(page, 'ボタン').getByRole('button', { name: '計測開始' }).first();
    same('主のボタンは、後ろの面を出さず、枠で示す', await main.evaluate((el) => [getComputedStyle(el, '::before').display, getComputedStyle(el).borderTopWidth]), ['none', '2px']);
    await page.getByRole('button', { name: '計測の準備' }).click();
    await page.getByRole('dialog').waitFor();
    same('横から出る入れ物に、境目の線がある', await page.getByRole('dialog').evaluate((el) => getComputedStyle(el).borderLeftWidth), '1px');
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
    const narrow = await page.evaluate(() => {
      const found = [];
      for (const el of document.querySelectorAll('main :is(button, input, select, textarea, a[class])')) {
        if (el.disabled || (el.matches('a') && getComputedStyle(el).display !== 'inline-flex')) continue; // 文の中のリンクは除く
        el.scrollIntoView({ block: 'center' });
        const box = (el.matches('input[type=checkbox], input[type=radio]') ? el.closest('label') : el).getBoundingClientRect();
        const [x, y] = [box.left + box.width / 2, box.top + box.height / 2];
        const hit = (px, py) => { const at = document.elementFromPoint(px, py); return at && (at === el || el.contains(at) || at.closest('label')?.contains(el)); };
        const need = 21;
        if (![[x - need, y], [x + need, y], [x, y - need], [x, y + need]].every(([a, b]) => hit(a, b))) found.push(`${el.getAttribute('aria-label') ?? el.closest('label')?.textContent ?? el.textContent}：${Math.round(box.width)}×${Math.round(box.height)}`);
      }
      return found;
    });
    same('指で押すとき、44px に足りない物', narrow, []);
  },

  async '動きを減らす設定'(browser) {
    const page = await open(browser, { reducedMotion: 'reduce' });
    await page.getByRole('button', { name: '計測の準備' }).click();
    await page.getByRole('dialog').waitFor();
    same('動きが、1つも残らない', await page.evaluate(() => document.getAnimations().length), 0);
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
    const heights = async (page) => page.evaluate(() => [...document.querySelectorAll('[data-part]')].map((el) => Math.round(el.getBoundingClientRect().height)));
    // 数字の幅（英字は、2割ほど広い）。代わりの書体の幅が合っていないと、書体が届いたときに、並びが動く。
    const widths = async (page) => part(page, '字').evaluate((el) => [...el.querySelectorAll('.voice-figure, .voice-data')].filter((n) => /^[\d:,.+-]+$/.test(n.textContent)).map((n) => { const r = document.createRange(); r.selectNodeContents(n); return r.getBoundingClientRect().width; }));
    const ready = await open(browser);
    const loaded = await heights(ready);
    const wide = await widths(ready);
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.route('**/*.woff2', (route) => route.abort());
    await page.goto(HOME);
    await page.locator('main').waitFor();
    await page.screenshot({ path: join(OUT, `no-fonts-${engine}.png`), fullPage: true });
    const moved = (await heights(page)).map((h, i) => Math.abs(h - loaded[i]));
    same(`書体が無くても、どの節の高さも、5px より多くは変わらない（${moved.join('・')}）`, Math.max(...moved) <= 5);
    const off = (await widths(page)).map((w, i) => Math.round((w / wide[i] - 1) * 100));
    same(`代わりの書体の、数字の幅が、1割より多くは違わない（${off.join('・')}%）`, Math.max(...off.map(Math.abs)) <= 10);
  },
};

async function shoot(browser) {
  for (const width of SHOTS) {
    const height = width < 720 ? 844 : 900;
    const page = await open(browser, { width, height });
    await page.screenshot({ path: join(OUT, `parts-${width}-${engine}.png`), fullPage: true, animations: 'disabled' });
    for (const name of ['prep', 'detail', 'form']) {
      const sheet = await open(browser, { width, height, url: `${HOME}?open=${name}` });
      await sheet.getByRole('dialog').waitFor();
      await still(sheet);
      await sheet.screenshot({ path: join(OUT, `${name}-${width}-${engine}.png`) });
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
    for (engine of args.length ? args : ['chromium', 'firefox', 'webkit']) {
      const browser = await playwright[engine].launch();
      for (const [name, check] of Object.entries(CHECKS)) {
        await check(browser).catch((e) => failures.push(`${engine}：${name}：${String(e.message).split('\n')[0]}`));
      }
      await shoot(browser);
      await browser.close();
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
