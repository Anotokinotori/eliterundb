// 見本の画面を、本物のブラウザで動かして確かめ、いくつかの幅で撮る（DK-0089）。手元だけで使う。
//
//   npm run look -w @eliterundb/web                      3つのブラウザで動きを確かめ、画面を撮る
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
const openAt = (name) => `${HOME}?open=${name}`;
/** 見本の入れ物が、閉じると知らせた回数。 */
const closes = (page, name = 'closes') => page.evaluate((key) => Number(document.documentElement.dataset[key] ?? 0), name);
/** 入れ物の見出しの字を選び取って、外の点で放す。 */
async function dragOut(page, box, x, y) {
  const from = await box.getByRole('heading').first().boundingBox();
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
      el.scrollIntoView({ block: 'center' });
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
    same('広く戻すと、✓ も戻る', await ticked('この日の種類'), ['調整日']);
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
    // 放すのは、後ろの幕の上と、入れ物より上に出る物（知らせなど）の上。
    for (const [name, title] of [['peek', '聖遺物の詳細'], ['peek&layer', '11月15日の狩り'], ['intro', '自分の狩り'], ['stopped', 'この機能はメンテナンス中です']]) {
      await page.goto(openAt(name));
      const box = page.getByRole('dialog', { name: title });
      await box.waitFor();
      await still(page);
      await page.evaluate(() => {
        const over = document.createElement('div');
        over.style.cssText = 'position: fixed; left: 0; top: 0; width: 120px; height: 120px; z-index: 2147483647';
        document.body.append(over);
      });
      await dragOut(page, box, 60, 300);
      await dragOut(page, box, 60, 60);
      same(`${name}：閉じない`, [await box.count(), await closes(page), await closes(page, 'layerCloses')], [1, 0, 0]);
      await page.keyboard.press('Escape');
      same(`${name}：そのあと、Esc で閉じる`, await until(() => box.count(), 0), 0);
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
    await page.goto(openAt('peek'));
    await drawer.waitFor();
    await still(page);
    same('消えていく途中に、閉じるボタンをもう1度押しても、知らせない', await drawer.getByRole('button', { name: '閉じる' }).evaluate(async (el) => {
      document.documentElement.style.setProperty('--transition-duration-exit', '3s');
      const closed = () => document.documentElement.dataset.closes;
      el.click();
      while (!el.closest('[data-ending-style]')) await new Promise((r) => requestAnimationFrame(r));
      const first = closed();
      el.click();
      return [el.isConnected, first, closed()];
    }), [true, '1', '1']);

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
      for (const [name, check] of Object.entries(CHECKS).filter(([n]) => n.includes(only))) {
        await check(browser).catch((e) => failures.push(`${engine}：${name}：${String(e.message).split('\n')[0]}`));
      }
      if (!only) await shoot(browser);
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
