// 自分の狩りの4つの切り替え・画面を移る動き・右下の2つ（DK-0156〜DK-0158）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 見本の画面は sample/frame/screens.tsx。AI 相談の入口は、look.ai を渡したときだけ出る。
import { firstGoto } from './look-goto.ts';

const ROUTE = '7b1c2d3e-4f50-4abc-8abc-0123456789ab';
const RUN = {
  id: '9b2e4a8c-1d3f-4b6a-8c7d-2e5f6a7b8c9d',
  date: '2026-12-15',
  startedAt: null,
  route: { route: ROUTE, version: '7c9e6679-7425-40de-944b-e07fc1f90ae7' },
  outcome: 'interrupted',
  source: 'entered',
  timing: { kind: 'total', totalMs: 100_000 },
  kills: null,
  tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
  team: null,
};

export function moveChecks({ FRAME, open, same, until, still, flushed, link, menu, sheet, back, y, scrollTo, ready, quiet, mainFocused, focusedName, shownOf, overflow, healthy, record, engine }) {
  const ways = (page) => page.getByRole('navigation', { name: '自分の狩り' });
  const WAYS = ['ホーム', '狩り履歴', 'ルート', '動画比較'];
  const pill = (page) => page.getByRole('link', { name: /^AI相談（/ });
  const fixed = (page) => page.getByRole('link', { name: /^(自分の狩り|狩りを始める)$/ });
  /** 物の、画面の中の場所（端数は切る）。 */
  const boxOf = (at) => at.evaluate((el) => { const r = el.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) }; });
  const hits = (a, b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;
  /** その物の真ん中に、いま指が届くか。 */
  const reached = (at) => at.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
  const came = (page) => page.locator('[data-came]').textContent().catch(() => null);

  return {
    async '枠・自分の狩り：4つの切り替え'(browser) {
      const PLACES = [['ホーム', '/hunt'], ['狩り履歴', '/hunt/history'], ['ルート', '/hunt/routes'], ['動画比較', '/hunt/compare']];
      for (const [width, height] of [[1920, 900], [1440, 900], [1024, 768], [768, 900], [390, 844], [320, 640], [844, 390]]) {
        const page = await open(browser, '/hunt', { width, height, look: { ai: 'on' } });
        await ways(page).waitFor();
        const nav = ways(page);
        const wide = width >= 768;
        const placed = () => Promise.all([nav, ...WAYS.map((name) => nav.getByRole('link', { name, exact: true }))].map(boxOf));
        const first = await until(async () => { const a = JSON.stringify(await placed()); await still(page); return a === JSON.stringify(await placed()); }, true) && (await placed());
        same(`${width}：4つとも、押せる広さで、画面の中にある`, first.slice(1).map((b) => b.height >= 44 && b.width >= 44 && b.left >= 0 && b.right <= width), [true, true, true, true]);
        same(`${width}：4つの幅は同じ`, new Set(first.slice(1).map((b) => b.width)).size <= 2, true); // 端数で 1px 違うことがある
        if (width === 1440) same('1440：右の端は、広い列の端（モックと同じ）', first.at(-1).right, 1400);
        if (!wide) same(`${width}：狭いときは、横いっぱい`, [first[0].left, width - first[0].right], [16, 16]);
        same(`${width}：アイコンは、広いときだけ`, await nav.locator('svg').evaluateAll((all) => all.filter((el) => el.checkVisibility()).length), wide ? 4 : 0);
        for (const [name, path] of [...PLACES.slice(1), PLACES[0], PLACES[2]]) {
          await nav.getByRole('link', { name, exact: true }).click();
          await until(() => page.evaluate(() => location.pathname), path);
          same(`${width} ${name}：いまの所だけに印`, await until(() => nav.locator('[aria-current]').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('aria-current')])), [[name, 'page']]), [[name, 'page']]);
          await still(page);
          same(`${width} ${name}：4つの位置は、動かない`, await until(placed, first), first);
          // 選んだ印の面が、いまの所の、ちょうど後ろにある。
          const mark = await nav.evaluate((el) => { const css = getComputedStyle(el, '::before'); const r = el.getBoundingClientRect(); const [x, dy] = css.translate.split(' ').map((v) => Number.parseFloat(v)); return { left: r.left + (css.translate.includes('%') ? (Number.parseFloat(css.width) * x) / 100 : x), top: r.top + (dy || 0), width: Number.parseFloat(css.width) }; });
          const now = await boxOf(nav.locator('[aria-current]'));
          same(`${width} ${name}：選んだ印の面が、その名前の後ろにある`, Math.abs(mark.left - now.left) <= 1 && Math.abs(mark.top - now.top) <= 1 && Math.abs(mark.width - now.width) <= 1, true);
          same(`${width} ${name}：横にはみ出さない`, await overflow(page), 0);
        }
        // 作業の場所：頭を除いた残りが、中身に渡る。
        const room = await page.locator('main').evaluate((el) => [el.lastElementChild.getBoundingClientRect().height, el.getBoundingClientRect().bottom, document.documentElement.scrollHeight]);
        same(`${width}：作業の場所に、中身の高さが残る`, room[0] >= 200, true);
        same(`${width}：作業の場所は、画面の高さに収まる（低い画面では、480px まで）`, room[2], Math.max(height, 480));
        quiet(page, `4つの切り替え ${width}`);
        await page.context().close();
      }

      const page = await open(browser, '/hunt/history', { width: 1440, height: 800 });
      await ways(page).waitFor();
      const line = () => page.locator('main h1 + [aria-hidden=true]').evaluate((el) => [getComputedStyle(el).borderBottomWidth, el.parentElement.getBoundingClientRect().left === el.closest('main').lastElementChild.getBoundingClientRect().left]);
      same('隠す物が無い画面では、英字の切れ目に線。頭と中身の左の端は、そろう', await line(), ['1px', true]);
      await ways(page).getByRole('link', { name: 'ルート' }).click();
      same('作業の場所では、線を引かない', (await until(async () => (await line())[0], '0px')), '0px');
      await ways(page).evaluate((el) => { globalThis.kept = el; });
      await link(page, 'ホーム').last().click();
      await link(page, 'カレンダーへ').click();
      same('カレンダーは、ホームの下', await until(() => ways(page).locator('[aria-current]').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('aria-current')])), [['ホーム', 'true']]), [['ホーム', 'true']]);
      same('領域の頭は、作り直していない', await ways(page).evaluate((el) => el === globalThis.kept));
      await page.goto(`${FRAME}/hunt/routes/7b1c2d3e4f50/edit`);
      same('編集は、ルートの下', await until(() => ways(page).locator('[aria-current]').evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('aria-current')])), [['ルート', 'true']]), [['ルート', 'true']]);

      // 字だけを2倍にする設定。
      for (const width of [320, 390, 1280]) {
        const big = await open(browser, '/hunt/history', { width: width + 1, height: 800 });
        await ways(big).waitFor();
        await big.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await big.setViewportSize({ width, height: 800 });
        const cut = () => ways(big).getByRole('link').evaluateAll((all) => all.filter((a) => a.scrollWidth > a.clientWidth || a.getBoundingClientRect().right > innerWidth).map((a) => a.textContent));
        same(`${width} 字が2倍：4つとも、名前が切れずに出る`, [await until(cut, []), await until(() => overflow(big), 0)], [[], 0]);
        await still(big);
        const at = await boxOf(ways(big).locator('[aria-current]'));
        same(`${width} 字が2倍：印の面の上の字が読める所にある`, await ways(big).evaluate((el, now) => { const css = getComputedStyle(el, '::before'); const w = Number.parseFloat(css.width); return Math.abs(w - now.width) <= 1 && Math.abs(Number.parseFloat(css.height) - now.height) <= 1; }, at));
        await big.context().close();
      }
      const forced = await open(browser, '/hunt/history', { forcedColors: 'active' });
      await ways(forced).waitFor();
      if (await forced.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
        const looks = await ways(forced).getByRole('link').evaluateAll((all) => all.map((a) => { const css = getComputedStyle(a); return css.backgroundColor; }));
        same('色をまとめて替える設定でも、選んだ所が分かる', [looks[1] !== looks[0], looks[0] === looks[2]], [true, true]);
      }
      await forced.context().close();
      await page.context().close();
    },

    async '枠・自分の狩り：スクロールバーが場所を取るとき'(browser) {
      if (engine() !== 'chromium') return; // 確かめの Firefox と WebKit では、バーが場所を取らない
      const bars = await browser.browserType().launch({ ignoreDefaultArgs: ['--hide-scrollbars'] });
      const page = await open(bars, '/hunt/history', { width: 1280, height: 200, look: { ai: 'on' } });
      await ways(page).waitFor();
      const places = async () => (await Promise.all([...WAYS.map((name) => ways(page).getByRole('link', { name, exact: true })), menu(page), page.locator('header a').last()].map(boxOf))).map((b) => b.left);
      const bar = () => page.evaluate(() => innerWidth - document.documentElement.clientWidth);
      await until(async () => (await bar()) > 0, true);
      const first = await places();
      await page.locator('[data-came]').waitFor(); // 中身が届いてからの高さで見る
      await page.setViewportSize({ width: 1280, height: 1600 });
      same('バーの出る高さと、出ない高さの、両方を見ている', [(await bar()) > 0, await page.evaluate(() => document.documentElement.scrollHeight > innerHeight)], [false, false]);
      same('バーが消えても、枠の物は、横に動かない', await until(places, first), first);
      await ways(page).getByRole('link', { name: 'ルート', exact: true }).click();
      await until(() => page.evaluate(() => location.pathname), '/hunt/routes');
      same('作業の場所でも、同じ所', await until(places, first), first);
      const low = (await boxOf(pill(page))).left;
      await page.goto(FRAME);
      await ready(page);
      same('右下の物も、同じ所', [(await bar()) > 0, await until(async () => (await boxOf(pill(page))).left, low)], [true, low]);
      await page.goBack();
      await ways(page).waitFor();
      same('横いっぱいの中身は、端まで', await page.locator('main').evaluate((el) => el.lastElementChild.getBoundingClientRect().right), 1280);

      // 送りが止まっているあいだに、窓の幅が替わる。くらべるのは、はじめから、その幅で開いたとき。
      const fresh = await open(bars, '/hunt/history', { width: 1200, height: 200, look: { ai: 'on' } });
      const all = async (tab) => [...(await Promise.all([...WAYS.map((name) => ways(tab).getByRole('link', { name, exact: true })), menu(tab), pill(tab)].map(boxOf))).map((b) => b.left), await tab.evaluate(() => innerWidth - document.documentElement.clientWidth > 0)];
      await ways(fresh).waitFor();
      await until(async () => (await all(fresh)).at(-1), true);
      await still(fresh);
      const want = await all(fresh);
      await page.setViewportSize({ width: 1280, height: 200 });
      for (const what of ['総合メニュー', '入れ物']) {
        if (what === '入れ物') await page.goto(`${FRAME}/hunt/history?sheet=intro`);
        else await menu(page).click();
        await page.getByRole('dialog').waitFor();
        await still(page);
        await page.setViewportSize({ width: 1200, height: 200 });
        await page.waitForTimeout(200);
        await page.keyboard.press('Escape');
        await page.getByRole('dialog').waitFor({ state: 'detached' });
        same(`${what}を開いたまま窓の幅を替えても、閉じれば、その幅の所にある`, await until(() => all(page), want), want);
        await page.setViewportSize({ width: 1280, height: 200 });
      }
      quiet(page, 'スクロールバー');
      await bars.close();
    },

    async '枠・着く：前の画面との関係で、動きを選ぶ'(browser) {
      /** 動かした物を、全部書き留める。 */
      const spy = (p) => p.addInitScript(() => {
        globalThis.moved = [];
        const animate = Reflect.get(Element.prototype, 'animate');
        Element.prototype.animate = function (frames, options) {
          globalThis.moved.push([this.parentElement?.tagName ?? null, JSON.stringify(frames), Math.round(options.duration)]);
          return Reflect.apply(animate, this, [frames, options]);
        };
        document.addEventListener('animationstart', (event) => { if (/settle/.test(event.animationName) && Number.parseFloat(getComputedStyle(event.target).animationDuration) > 0) globalThis.moved.push(['英字', event.target.textContent]); }, true);
      });
      const sorted = (all) => all.sort((a, b) => (String(a) < String(b) ? -1 : 1));
      const took = (page) => page.evaluate(() => globalThis.moved.splice(0));
      const FADE = (ms) => [['MAIN', '{"opacity":[0,1]}', ms]];
      for (const reducedMotion of ['no-preference', 'reduce']) {
        const less = reducedMotion === 'reduce';
        const page = await open(browser, '/', { before: spy, reducedMotion, look: { ai: 'off' } });
        await ready(page);
        const is = async (what, want) => same(`${what}${less ? '（動きを減らす設定）' : ''}`, await until(async () => { const got = await page.evaluate(() => globalThis.moved); return JSON.stringify(got) === JSON.stringify(want); }, true) && (await took(page)), want);
        same('はじめの画面は、動かさない', await took(page), []);
        const ms = (n) => (less ? 0 : n);
        const word = less ? [] : [['英字', 'MY HUNT']];
        await fixed(page).click();
        await ways(page).waitFor();
        const called = sorted([...FADE(ms(360)), ...word]);
        await until(() => page.evaluate(() => globalThis.moved.length), called.length);
        await page.waitForTimeout(100); // ほかに動く物があるなら、もう動き始めている
        same(`固定のボタンから：着いた先の英字が受ける${less ? '（動きを減らす設定）' : ''}`, [await came(page), sorted(await took(page))], ['called', called]);
        await ways(page).evaluate((el) => { globalThis.kept = el; });
        await link(page, '狩り履歴').click();
        await until(() => came(page), 'within');
        await is('同じ領域の中：中身だけが、短く替わる', FADE(ms(200)));
        same('領域の頭は、そのまま残る', await ways(page).evaluate((el) => el === globalThis.kept));
        await link(page, '条件だけ').click();
        await until(() => page.evaluate(() => location.search), '?x=1');
        await is('条件だけが替わったときは、動かさない', []);
        same('着き方は、替わらない', await came(page), 'within');
        await page.goBack();
        await until(() => page.evaluate(() => location.pathname), '/hunt');
        await until(() => came(page), 'back');
        await page.waitForTimeout(100);
        await is('戻ったときは、動かさない', []);
        await page.goForward();
        await until(() => page.evaluate(() => location.pathname), '/hunt/history');
        await page.waitForTimeout(100);
        await is('進んだときも、動かさない', []);
        await menu(page).click();
        await sheet(page).waitFor();
        await took(page);
        await sheet(page).getByRole('link', { name: 'キャラ', exact: true }).click();
        await page.locator('[data-fine]').waitFor();
        await is('ほかの領域へ：短く切り替わる', FADE(ms(360)));
        await menu(page).click();
        await sheet(page).getByRole('link', { name: '自分の狩り', exact: true }).click();
        await until(() => came(page), 'other');
        await page.waitForTimeout(100);
        await is('固定のボタンでない所から来たら、英字は動かない', FADE(ms(360)));
        await still(page);
        const color = await page.locator('main h1 + [aria-hidden=true] > span').evaluate((el) => getComputedStyle(el).color);
        same('英字は、いつもの薄さ', /0?\.1\)|10%/.test(color) || color, true);
        quiet(page, `着く ${reducedMotion}`);
        await page.context().close();
      }
    },

    async '枠・着く：動いている途中でも、押せて、戻れる'(browser) {
      const page = await open(browser, '/', { width: 390, height: 800, look: { ai: 'off' } });
      await ready(page);
      // 動きを、とても長くして、途中の形を見る。
      await page.evaluate(() => { for (const name of ['exit', 'move', 'enter']) document.documentElement.style.setProperty(`--transition-duration-${name}`, '20000ms'); });
      const body = () => page.locator('main').evaluate((el) => { const at = el.lastElementChild; return [Number(getComputedStyle(at).opacity), at.getAnimations().length]; });
      await scrollTo(page, 1500);
      await link(page, '記録 45').click();
      await until(async () => (await body())[1], 1);
      same('動いている途中', [(await body())[0] < 1, (await body())[1], await y(page), await mainFocused(page)], [true, 1, 0, true]);
      await link(page, '次の記録').click();
      await until(() => page.locator('main h1').textContent(), '記録 46 の詳細');
      same('途中でも、次へ移れて、前の動きは残らない', [(await body())[1], await page.locator('main h1').count()], [1, 1]);
      await page.goBack();
      await until(() => page.locator('main h1').textContent(), '記録 45 の詳細');
      same('途中で戻ると、その場で、終わりの形', await until(body, [1, 0]), [1, 0]);
      await page.goBack();
      await ready(page);
      same('戻った先は、見ていた所。押したリンクに、焦点', [await until(() => y(page), 1500), await until(() => focusedName(page), '記録 45'), await body()], [1500, '記録 45', [1, 0]]);
      // 続けて何度も押す。
      await scrollTo(page, 0);
      await fixed(page).click();
      await ways(page).waitFor();
      for (const name of ['狩り履歴', 'ルート', '動画比較', 'ホーム', '狩り履歴']) await ways(page).getByRole('link', { name, exact: true }).click();
      await until(() => page.evaluate(() => location.pathname), '/hunt/history');
      await until(() => came(page), 'within');
      same('続けて押しても、動いているのは、いまの中身だけ', (await body())[1], 1);
      same('英字は、もう受けていない', await page.locator('main h1 + [aria-hidden=true] > span').evaluate((el) => el.getAnimations().length), 0);
      await page.context().close();

      // 遅く届く画面・描けない画面。
      const late = await open(browser, '/', { before: (p) => p.route('**/assets/late-*.js', async (route) => { await new Promise((r) => setTimeout(r, 1200)); await route.continue().catch(() => {}); }) });
      await ready(late);
      await link(late, 'バッグ').click();
      await late.locator('[data-late]').waitFor();
      await still(late);
      same('遅く届いた画面も、終わりには、ふつうに見える', await late.locator('main').evaluate((el) => [getComputedStyle(el.lastElementChild).opacity, el.lastElementChild.getAnimations().length]), ['1', 0]);
      await late.context().close();
      const broken = await open(browser, '/', { look: { broken: true, ai: 'on' } });
      await ready(broken);
      await link(broken, 'キャラ').click();
      await broken.getByRole('button', { name: 'もう一度' }).waitFor();
      await still(broken);
      same('描けない画面でも、文が見えて、右下の入口は残る', [await reached(broken.getByRole('button', { name: 'もう一度' })), await reached(pill(broken))], [true, true]);
      await broken.context().close();
    },

    async '枠・着く：開き直しと戻るを、くり返す'(browser) {
      if (engine() !== 'webkit') return; // 注意が出るのは、WebKit だけ
      // 大きさの見張りの中で、測りに行ったり、ほかの物の大きさを替えたりすると、まれに注意が出る（steady.ts・size.ts）。間をずらして、くり返す。
      const page = await open(browser, '/', { width: 719, height: 700, hurry: true });
      let turn = 0;
      const pause = () => page.waitForTimeout((turn++ * 67) % 211);
      const press = (path) => page.evaluate((to) => [...document.querySelectorAll('a[href]')].find((a) => a.getAttribute('href') === to && a.checkVisibility())?.click(), path).catch(() => {}); // 読み込みの途中
      for (let round = 0; round < 14; round++) {
        await page.goto(FRAME).catch(() => {});
        await pause();
        await page.evaluate(() => scrollTo(0, 1500)).catch(() => {});
        await pause();
        await press(record(40));
        await pause();
        await press('/privacy');
        await pause();
        await page.reload({ waitUntil: 'commit' }).catch(() => {});
        await pause();
        for (let i = 0; i < 2; i++) { await page.evaluate(() => history.back()).catch(() => {}); await pause(); }
        await page.reload({ waitUntil: 'commit' }).catch(() => {});
        await pause();
      }
      same('大きさの見張りが、ぶつからない', page.troubles.filter((text) => text.includes('ResizeObserver')), []);
      await page.context().close();
    },

    async '枠・着く：試し'(browser) {
      const { appendFileSync } = await import('node:fs');
      const file = process.env.TRY_LOG;
      const log = (text) => appendFileSync(file, `${Date.now() % 1e7} ${text}\n`);
      const page = await open(browser, '/', { width: 719, height: 700, hurry: true });
      page.on('framenavigated', (f) => log(`  着いた ${f.url()}`));
      page.on('request', (r) => { if (r.isNavigationRequest()) log(`  頼み ${r.url()}`); });
      page.on('requestfailed', (r) => log(`  取りやめ ${r.url().split('/').at(-1)}`));
      page.on('console', (m) => { if (/Unreached|束が/.test(m.text())) log(`  画面：${m.text().slice(0, 60)}`); });
      let turn = 0;
      const pause = () => page.waitForTimeout((turn++ * 67) % 211);
      const press = (path) => page.evaluate((to) => [...document.querySelectorAll('a[href]')].find((a) => a.getAttribute('href') === to && a.checkVisibility())?.click(), path).catch(() => {});
      const end = Date.now() + 45_000;
      let round = 0;
      for (; Date.now() < end; round++) {
        log(`周 ${round} goto`);
        await page.goto(FRAME).catch((e) => log(`  goto だめ ${e.message.slice(0, 80)}`));
        await pause();
        await page.evaluate(() => scrollTo(0, 1500)).catch(() => {});
        await pause();
        log('press 記録');
        await press(record(40));
        await pause();
        log('press 方針');
        await press('/privacy');
        await pause();
        log('reload 1');
        await page.reload({ waitUntil: 'commit' }).catch((e) => log(`  reload だめ ${e.message.slice(0, 80)}`));
        await pause();
        for (let i = 0; i < 2; i++) { log(`back ${i}`); await page.evaluate((guard) => (guard && !navigation.canGoBack ? undefined : history.back()), process.env.TRY_GUARD === '1').catch((e) => log(`  back だめ ${e.message.slice(0, 80)}`)); await pause(); }
        log('reload 2');
        await page.reload({ waitUntil: 'commit' }).catch((e) => log(`  reload だめ ${e.message.slice(0, 80)}`));
        await pause();
      }
      log(`終わり ${round} 周`);
      same('試し', round > 0, true);
      await page.context().close();
    },

    async '枠・着く：開き直しと戻るを、くり返す'(browser) {
      if (engine() !== 'webkit') return; // 注意が出るのは、WebKit だけ
      // 大きさの見張りの中で、測りに行ったり、ほかの物の大きさを替えたりすると、まれに注意が出る（steady.ts・size.ts）。間をずらして、くり返す。
      const page = await open(browser, '/', { width: 719, height: 700, hurry: true });
      let turn = 0;
      const pause = () => page.waitForTimeout((turn++ * 67) % 211);
      const press = (path) => page.evaluate((to) => [...document.querySelectorAll('a[href]')].find((a) => a.getAttribute('href') === to && a.checkVisibility())?.click(), path).catch(() => {}); // 読み込みの途中
      for (let round = 0; round < 14; round++) {
        await page.goto(FRAME).catch(() => {});
        await pause();
        await page.evaluate(() => scrollTo(0, 1500)).catch(() => {});
        await pause();
        await press(record(40));
        await pause();
        await press('/privacy');
        await pause();
        await page.reload({ waitUntil: 'commit' }).catch(() => {});
        await pause();
        for (let i = 0; i < 2; i++) { await page.evaluate(() => history.back()).catch(() => {}); await pause(); }
        await page.reload({ waitUntil: 'commit' }).catch(() => {});
        await pause();
      }
      same('大きさの見張りが、ぶつからない', page.troubles.filter((text) => text.includes('ResizeObserver')), []);
      await page.context().close();
    },

    async '枠・右下：AI相談の入口'(browser) {
      const none = await open(browser, '/hunt');
      await ways(none).waitFor();
      same('行き先の画面が無いあいだは、出さない', await pill(none).count(), 0);
      await none.context().close();

      for (const [ai, name, to] of [['off', 'AI相談（未接続）', '/ai/setup'], ['on', 'AI相談（接続中）', '/ai']]) {
        const page = await open(browser, '/hunt', { look: { ai } });
        await pill(page).waitFor();
        same(`${ai}：名前と行き先`, [await pill(page).getAttribute('aria-label'), await pill(page).getAttribute('href')], [name, to]);
        same(`${ai}：接続は、丸の形で分かる`, await pill(page).locator('span').evaluate((el) => { const css = getComputedStyle(el); return Number.parseFloat(css.borderTopWidth) * 2 >= el.offsetWidth; }), ai === 'on');
        for (const path of ['/', record(1), '/bag', '/hunt/routes', '/tsurumi', '/terms', '/nothing']) {
          await page.goto(`${FRAME}${path}`);
          await pill(page).waitFor();
          same(`${ai} ${path}：右下に1つだけ`, [await pill(page).count(), await reached(pill(page))], [1, true]);
        }
        for (const path of ['/ai', '/ai/setup', '/admin/queue', '/about']) {
          await page.goto(`${FRAME}${path}`);
          await page.locator('main').waitFor();
          await page.waitForTimeout(150);
          same(`${ai} ${path}：出さない`, await pill(page).count(), 0);
        }
        quiet(page, `AI相談の入口 ${ai}`);
        await page.context().close();
      }
      const halted = await open(browser, '/hunt', { look: { ai: 'on' }, api: { health: healthy({ site: true }) } });
      await halted.getByText('メンテナンス中').first().waitFor();
      same('止めているあいだは、出さない', await pill(halted).count(), 0);
      await halted.context().close();
    },

    async '枠・右下：公開記録のホームの、固定のボタン'(browser) {
      /** 文の移り変わりを、全部書き留める。 */
      const watch = (_, context) => context.addInitScript(() => {
        globalThis.words = [];
        const look = () => {
          const at = document.querySelector('a[data-calls] > span:nth-child(2)');
          if (at && globalThis.words.at(-1) !== at.textContent) globalThis.words.push(at.textContent);
        };
        new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true });
      });
      const page = await open(browser, '/', { before: watch });
      const START = '狩りを始める';
      const MINE = '自分の狩り';
      const words = async (tab) => (await tab.evaluate(() => globalThis.words)).filter(Boolean);
      same('実走を残したことが無い人には、始めることを言う', [await until(() => words(page), [START]), await fixed(page).getAttribute('href')], [[START], '/hunt']);
      const other = await page.context().newPage();
      await firstGoto(other, FRAME);
      await until(() => words(other), [START]);
      await page.waitForFunction(() => globalThis.records);
      await page.evaluate((run) => globalThis.records.put('run', run), RUN);
      same('1走を残すと、その場で替わる（中断でも）', await until(() => words(page), [START, MINE]), [START, MINE]);
      same('ほかのタブでも、替わる', await until(() => words(other), [START, MINE]), [START, MINE]);
      await other.close();
      await page.evaluate((id) => globalThis.records.remove('run', id), RUN.id);
      await page.reload();
      same('消したあとに開いても、始めたことのある人のまま。はじめに、別の言葉を出さない', await until(() => words(page), [MINE]), [MINE]);
      await fixed(page).click();
      await ways(page).waitFor();
      same('押すと、自分の狩りへ。ボタンは、残らない', [await page.evaluate(() => location.pathname), await fixed(page).count()], ['/hunt', 0]);
      quiet(page, '固定のボタン');
      await page.context().close();

      const shut = await open(browser, '/', { before: async (p, context) => { await watch(p, context); await p.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('使えない', 'InvalidStateError'); }; }); } });
      same('端末の保存が読めなければ、始めたことのある人とみる', await until(() => words(shut), [MINE]), [MINE]);
      await shut.context().close();

      // 開いているあいだに、読めなくなる。ほかのタブが書くと、読み直しに行く。
      const later = await open(browser, '/', { before: async (p, context) => {
        await watch(p, context);
        // Dexie は、開いたときの `transaction` を使いつづけるので、先に差し替えておく。
        await context.addInitScript(() => {
          const { value: transaction } = Object.getOwnPropertyDescriptor(IDBDatabase.prototype, 'transaction');
          IDBDatabase.prototype.transaction = function (...asked) {
            globalThis.reads = (globalThis.reads ?? 0) + 1;
            if (globalThis.broken) throw new DOMException('使えない', 'UnknownError');
            return transaction.apply(this, asked);
          };
        });
      } });
      await until(() => words(later), [START]);
      const far = await later.context().newPage();
      await firstGoto(far, FRAME);
      await far.waitForFunction(() => globalThis.records);
      await later.evaluate(() => Object.assign(globalThis, { reads: 0, broken: true }) && null);
      const reads = () => later.evaluate(() => globalThis.reads);
      await far.evaluate((run) => globalThis.records.put('run', run), RUN);
      same('あとで読めなくなったら、前の文のまま', [await until(async () => (await reads()) > 0, true), await words(later)], [true, [START]]);
      await later.evaluate(() => { globalThis.broken = false; });
      await far.evaluate((id) => globalThis.records.remove('run', id), RUN.id);
      same('また読めるようになれば、替わる', await until(() => words(later), [START, MINE]), [START, MINE]);
      // 残した印は、もう付いていて、書き替わらない。読み直させるために、別の印を足す。
      const mark = async (name) => {
        await later.evaluate(() => { globalThis.reads = 0; });
        await far.evaluate((at) => globalThis.records.markOnce(at), name);
        await until(async () => (await reads()) > 0, true);
        await later.waitForTimeout(500); // ほかに読む所があるなら、もう読んでいる
        return reads();
      };
      const again = await mark('look.here');
      await fixed(later).click();
      await ways(later).waitFor();
      await later.waitForTimeout(200);
      const rest = await mark('look.left'); // 初回発見の印（app/firsts.ts）は、どの画面でも、読み直す
      same('ほかのタブが印を足すと、読み直す。離れたあとは、ボタンの分は、読みに行かない', [again > rest, rest > 0], [true, true]);
      await later.context().close();

      const none = await open(browser, '/', { before: async (p, context) => { await watch(p, context); await p.addInitScript(() => { for (const name of ['indexedDB', 'webkitIndexedDB']) Object.defineProperty(globalThis, name, { value: undefined, configurable: true }); }); } });
      same('保存の仕組みが無いブラウザでも、文が出る', await until(() => words(none), [MINE]), [MINE]);
      await none.context().close();
    },

    async '枠・右下：下の端の操作が、入れ替わる・2つある'(browser) {
      const page = await open(browser, '/wishes/plan', { width: 390, height: 700, look: { ai: 'on' } });
      const lift = () => page.evaluate(() => document.documentElement.style.getPropertyValue('--lift'));
      same('はじめの高さ', await until(lift, '72px'), '72px');
      // 描く1コマごとに、いまの高さを書き留める。
      await page.evaluate(() => {
        globalThis.lifts = [];
        const look = () => { const now = document.documentElement.style.getPropertyValue('--lift'); if (globalThis.lifts.at(-1) !== now) globalThis.lifts.push(now); requestAnimationFrame(look); };
        look();
      });
      for (const [bars, want] of [['120', '120px'], ['72', '72px'], ['72と120', '120px'], ['72', '72px'], ['72と120', '120px'], ['120', '120px']]) {
        await page.getByRole('button', { name: `下の操作を ${bars} に`, exact: true }).click();
        await page.waitForTimeout(120);
        same(`${bars}：いちばん高い面に合わせる`, await until(lift, want), want);
      }
      same('入れ替えのあいだも、1コマも抜けない', await page.evaluate(() => globalThis.lifts), ['72px', '120px', '72px', '120px', '72px', '120px']);
      await page.getByRole('button', { name: '下の操作をしまう' }).click();
      same('全部無くなれば、下りる', await until(lift, ''), '');
      await page.getByRole('button', { name: '下の操作を 120と72 に', exact: true }).click();
      same('低い面が、あとから付いても、いちばん高い面に合わせる', await until(lift, '120px'), '120px');
      quiet(page, '下の端の操作の入れ替え');
      await page.context().close();
    },

    async '枠・端末の保存を読む口：読む関数が替わる'(browser) {
      const page = await open(browser, '/tsurumi/goal');
      const drawn = async () => (await page.evaluate(() => globalThis.drawn ?? [])).filter((now, i, all) => now !== all[i - 1]);
      const show = (name) => page.getByRole('button', { name, exact: true }).click();
      const seen = ['甲：まだ', '甲：甲の前'];
      same('読めるまでは、まだ', await until(drawn, seen), seen);
      for (const name of ['乙', '甲']) {
        await show(name);
        seen.push(`${name}：まだ`, `${name}：${name}の前`);
        same(`${name}に替えると、前の関数の値を出さず、読めてから替わる`, await until(drawn, seen), seen);
      }
      const count = () => page.evaluate(() => globalThis.drawn.length);
      const other = async (n) => { await page.evaluate((i) => globalThis.records.markOnce(`look.other-${i}`), n); await page.waitForTimeout(300); await flushed(page); };
      await other(1); // React は、値が替わったあとの1度だけは、同じ値でも、描いてから捨てる
      const before = await count();
      await other(2);
      same('読み直しても、同じ値なら、描き直さない', await count(), before);
      await page.evaluate(() => globalThis.records.markOnce('look.swap'));
      seen.push('甲：甲の後');
      same('値が変われば、替わる', await until(drawn, seen), seen);
      await show('読めない');
      seen.push('読めない：まだ', '読めない：だめ');
      same('はじめから読めない関数なら、読めないときの値', await until(drawn, seen), seen);
      quiet(page, '読む関数が替わる');
      await page.context().close();
    },

    async '枠・右下：重ならない'(browser) {
      for (const [width, height, size] of [[1440, 900], [768, 900], [390, 844], [320, 640], [844, 390], [390, 844, '200%'], [320, 640, '200%'], [1280, 800, '200%']]) {
        const at = `${width}×${height}${size ? ' 字が2倍' : ''}`;
        const page = await open(browser, '/', { width: width + 1, height, look: { ai: 'on' } });
        await ready(page);
        if (size) await page.evaluate((s) => { document.documentElement.style.fontSize = s; }, size);
        await page.setViewportSize({ width, height });
        await until(() => fixed(page).count(), 1);
        const pair = async () => [await boxOf(pill(page)), await boxOf(fixed(page))];
        const apart = async () => { const [one, two] = await pair(); return [hits(one, two), [one, two].map((r) => r.left >= 0 && r.right <= width && r.bottom <= height)]; };
        same(`${at}：2つは、重ならず、画面の中にある`, await until(apart, [false, [true, true]]), [false, [true, true]]);
        const [a, b] = await pair();
        same(`${at}：押せる広さ`, [a.height >= 44, b.height >= 44, await reached(pill(page)), await reached(fixed(page))], [true, true, true, true]);
        same(`${at}：横の、何も無い所は、後ろの物を押せる`, await page.evaluate(() => { const r = document.querySelector('a[data-calls]').getBoundingClientRect(); return document.elementFromPoint(4, r.top + r.height / 2)?.closest('main, footer') !== null; }));
        const stacked = width >= 720 && height >= 480 && !size;
        if (!size) same(`${at}：${stacked ? '上下に、右の端をそろえて' : '横に、同じ高さで'}`, stacked ? [a.right === b.right, a.bottom < b.top] : [a.right < b.left, a.top === b.top && a.bottom === b.bottom], [true, true]);
        same(`${at}：文が、切れていない`, await page.locator('a[data-calls]').evaluate((el) => [...el.children].filter((c) => c.checkVisibility()).every((c) => c.getBoundingClientRect().right <= el.getBoundingClientRect().right + 0.5)));

        // いちばん下まで送ると、中身の終わりも、下の表示も、隠れない。
        const over = () => page.evaluate(() => {
          window.scrollTo(0, 1e6); // 右下の物の大きさが決まると、ページが伸びる。そのつど、下まで送る
          const dock = [...document.querySelectorAll('a[data-calls], a[aria-label^="AI相談（"]')].map((el) => el.getBoundingClientRect());
          const texts = [];
          const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            if (!node.data.trim() || node.parentElement.closest('a[data-calls], a[aria-label^="AI相談（"], .sr-only')) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            for (const r of range.getClientRects()) if (dock.some((d) => r.left < d.right && d.left < r.right && r.top < d.bottom && d.top < r.bottom)) texts.push(node.data);
          }
          const last = document.querySelector('[data-rows]').lastElementChild.getBoundingClientRect();
          return [texts, dock.some((d) => d.top < last.bottom)];
        });
        same(`${at}：いちばん下で、下の表示の文にも、中身にも、重ならない`, await until(over, [[], false]), [[], false]);

        // キーで、下へ順に移る。
        if (engine() !== 'webkit') {
          await page.evaluate(() => window.scrollTo(0, 0));
          await link(page, '記録 0').focus();
          const hidden = [];
          for (let i = 1; i < 30; i++) {
            await page.keyboard.press('Tab');
            const seen = await until(async () => (await shownOf(page)) > 0.5, true); // Firefox は、少しでも枠に入っている物を、送らない
            if (!seen) hidden.push(await focusedName(page));
          }
          same(`${at}：キーで移った先が、右下の物に隠れない`, hidden, []);
          await link(page, '記録 79').focus();
          const names = [];
          for (let i = 0; i < 3; i++) { await page.keyboard.press('Tab'); names.push(await focusedName(page)); }
          same(`${at}：中身のあとに、見える順で回る`, [names[0], /狩り/.test(names[1]), names[2]], ['AI相談（接続中）', true, '利用規約']);
        }
        await page.context().close();
      }

      // 下の端に、いつも出ている操作のある画面。
      for (const width of [1280, 390]) {
        const page = await open(browser, '/wishes/plan', { width, height: 700, look: { ai: 'on' } });
        const bar = page.locator('[data-bar]');
        await bar.waitFor();
        same(`${width}：下の端の操作の、上に上がる`, await until(async () => (await boxOf(pill(page))).bottom < (await boxOf(bar)).top, true));
        await page.evaluate(() => window.scrollTo(0, 1e6));
        const field = page.getByLabel('欄 11');
        const clear = async () => [hits(await boxOf(field), await boxOf(pill(page))), hits(await boxOf(field), await boxOf(bar)), await reached(field)];
        same(`${width}：いちばん下の欄が、どちらにも隠れない`, await until(clear, [false, false, true]), [false, false, true]);
        same(`${width}：下の表示も、隠れない`, hits(await boxOf(link(page, 'コード署名の方針')), await boxOf(bar)), false);
        const middle = page.getByLabel('欄 6');
        await middle.evaluate((el) => { window.scrollTo(0, 0); el.scrollIntoView({ block: 'end' }); });
        same(`${width}：送って見せた欄は、右下の物の上に出る`, [(await boxOf(middle)).bottom <= (await boxOf(pill(page))).top, await reached(middle)], [true, true]);
        const low = await boxOf(pill(page));
        await page.getByRole('button', { name: '下の操作をしまう' }).click();
        same(`${width}：下の端の操作が無くなれば、下りる`, [await until(async () => (await boxOf(pill(page))).bottom > low.bottom, true), await bar.count()], [true, 0]);
        await page.getByRole('button', { name: '下の操作を出す' }).click();
        same(`${width}：あとから出ても、その上に上がる`, await until(async () => (await bar.count()) === 1 && (await boxOf(pill(page))).bottom < (await boxOf(bar)).top, true));
        await back(page).click();
        await until(() => page.evaluate(() => location.pathname), '/wishes');
        same(`${width}：離れたら、もとの高さ`, await until(async () => (await boxOf(pill(page))).bottom > low.bottom, true));
        await page.context().close();
      }

      // 右下に何も無くても、下の表示は、下の端の操作に隠れない。
      for (const width of [1280, 390]) {
        const page = await open(browser, '/wishes/plan', { width, height: 700 });
        await page.locator('[data-bar]').waitFor();
        const hidden = async () => {
          await page.evaluate(() => window.scrollTo(0, 1e6)); // 操作の大きさが決まると、ページが伸びる。そのつど、下まで送る
          return hits(await boxOf(link(page, 'コード署名の方針')), await boxOf(page.locator('[data-bar]')));
        };
        same(`${width}：右下に何も無いとき、下の表示が、隠れない`, [await pill(page).count(), await until(hidden, false)], [0, false]);
        await page.context().close();
      }

      // 重ねて出る物の、下になる。
      const below = await open(browser, '/?sheet=intro', { width: 390, height: 800, look: { ai: 'on' } });
      await below.getByRole('dialog', { name: 'はじめに' }).waitFor();
      await still(below);
      const spots = () => below.evaluate(() => [...document.querySelectorAll('a[data-calls], a[aria-label^="AI相談（"]')].map((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }));
      same('下から出る入れ物の、下になる', await until(spots, [false, false]), [false, false]);
      await below.keyboard.press('Escape');
      same('閉じたら、また押せる', await until(spots, [true, true]), [true, true]);
      await menu(below).click();
      await sheet(below).waitFor();
      same('総合メニューの、下になる', await until(spots, [false, false]), [false, false]);
      await below.context().close();
      const told = await open(browser, '/?login=cancelled', { width: 390, height: 640, look: { ai: 'on' } });
      const notice = told.getByText('ログインをやめました。');
      await notice.waitFor();
      await still(told);
      same('知らせと、重ならない', hits(await boxOf(notice), await boxOf(pill(told))), false);
      await told.context().close();
    },
  };
}
