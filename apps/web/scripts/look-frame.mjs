// 枠と移動（src/frame/・src/navigation/・src/app/）の、本物のブラウザでの確かめ（DK-0089・DK-0137〜）。look.mjs が、ほかの確かめと一緒に走らせる。
//
// 組み立てるのは sample/frame/（枠と入口の組み立ては本物、中身と API の答えは作り物）。サイトと同じく、どの道でも、同じ HTML を返す。
import { join } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { build, preview } from 'vite';
import { fonts } from './fonts.ts';
import { accountChecks } from './look-account.mjs';
import { adminChecks } from './look-admin.mjs';
import { catalogChecks } from './look-catalog.mjs';
import { enterChecks } from './look-enter.mjs';
import { firstChecks } from './look-firsts.mjs';
import { firstGoto } from './look-goto.ts';
import { moveChecks } from './look-moves.mjs';
import { PORTS } from './look-port.mjs';
import { recordChecks } from './look-records.mjs';
import { requestChecks } from './look-requests.mjs';
import { routeEditChecks } from './look-route-edit.mjs';
import { routesChecks } from './look-routes.mjs';
import { sheetChecks } from './look-sheets.mjs';
import { stopChecks } from './look-stops.mjs';
import { workChecks } from './look-work.mjs';

export const FRAME = `http://localhost:${PORTS.frame}`;

/** 組み立てて、配る。 */
export async function serveFrame({ web, out, headers }) {
  const outDir = join(out, 'frame');
  await build({
    root: join(web, 'sample/frame'),
    configFile: false,
    logLevel: 'warn',
    publicDir: false,
    plugins: [react(), tailwindcss(), fonts()],
    build: { outDir, emptyOutDir: true, assetsInlineLimit: 0 },
  });
  return preview({ root: web, configFile: false, appType: 'spa', logLevel: 'warn', build: { outDir }, preview: { port: PORTS.frame, strictPort: true, headers } });
}

/** サイトの今（止めている物・ログイン）の問い合わせ。 */
const ASKS = /\/api\/(?:health|session)$/;
const json = (status, body, headers = {}) => ({ status, contentType: 'application/json', headers, body: JSON.stringify(body) });
export const NOBODY = json(401, { error: 'signed-out' });
export const SOMEONE = json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null });
/** 管理者（管理の画面は、ほかの人には、無い道と同じに見える。look-admin.mjs）。 */
export const CHIEF = json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null, admin: true });
/** 止めている物の答え。`stopped`（ボタンの分も合わせたもの）は、`halt` と同じ。notices：全体への知らせ。 */
export const healthy = (halt = {}, notices = []) => {
  const stopped = { all: false, site: false, features: [], ...halt };
  return json(200, { status: 'ok', commit: null, login: true, halt: { ...stopped, later: false, readable: true }, stopped, notices });
};

/** 作り物の API。返すもの：答えの入れ物（途中でも替えられる：サイトの今〔`health`・`session`〕は `serve` で。ほかは、`api['records/name'] = …`。`null` なら、届かない）。 */
async function fakeApi(context) {
  const api = { asked: [], health: healthy(), session: NOBODY, 'session/sign-out': json(200, {}), 'login/discord': json(200, { url: 'https://discord.com/oauth2/authorize?x=1', keyed: false }) };
  await context.route('**/api/**', async (route) => {
    const name = new URL(route.request().url()).pathname.slice('/api/'.length);
    api.asked.push(name);
    const answer = name in api ? api[name] : json(404, { error: 'not-found' });
    await (answer === null ? route.abort() : route.fulfill(answer)).catch(() => {});
  });
  return api;
}

export function frameChecks({ same, until, still, flushed, overflow, shownOf, focusedName, engine, PATIENCE }) {
  /**
   * タブを開く。look：画面の仕掛け（sample/frame/screens.tsx）。waitUntil：どこまで待って返すか。束を止めたままにする確かめでは、`commit` にする
   * （止めた束を待つあいだは、WebKit が、読み終わりを知らせないことがある。そのまま待つと、束を放す所まで、進まない）。
   * 次の住所へ移る・読み込み直す（`goto`・`reload`）のは、読んでいる途中の束が届き終わってから（`loaded`）：途中で離れると、WebKit は、届かなかったと知らせ、
   * Firefox は、移るほうを取りやめることがある。途中で離れることを見るなら、hurry を付ける。押して、よそへ出かける所も、先に `loaded` を待つ。
   * 押すのは、画面の中身が読み終わってから（見えない字・仮の面で、場所を取っているあいだは、待つ）：読み終わると、下がずれる。押しているあいだにずれると、
   * 下ろした所と離した所の物が違うので、押したことにならない（まれに、合わなくなる）。読み終わらないあいだのことを見るなら、その前に `early` を呼ぶ。
   */
  async function open(browser, path = '/', { width = 1280, height = 800, look, api: set, before, waitUntil = 'load', hurry = false, ...options } = {}) {
    const context = await browser.newContext({ viewport: { width, height }, locale: 'ja-JP', ...options });
    const api = Object.assign(await fakeApi(context), set);
    if (look) await context.addInitScript((given) => { globalThis.look = given; }, look);
    const page = await context.newPage();
    page.setDefaultTimeout(PATIENCE);
    page.api = api;
    // 答えを待っている、サイトの今（止めている物・ログイン）の問い合わせ。
    page.asking = new Set();
    // 読んでいる途中の束。
    const reading = new Set();
    page.on('request', (one) => {
      if (one.isNavigationRequest()) for (const all of [page.asking, reading]) all.clear();
      else if (ASKS.test(one.url())) page.asking.add(one);
      else if (/\/assets\/[^/]+\.js$/.test(one.url())) reading.add(one);
    });
    for (const over of ['requestfinished', 'requestfailed']) page.on(over, (one) => { for (const all of [page.asking, reading]) all.delete(one); });
    page.troubles = [];
    /** 次の住所へ移り始めてから、替わるまで。離れるページが、読み始めたばかりの束を取りやめて、「届かなかった」と言うことがある。それは、数えない。 */
    let leaving = false;
    page.on('framenavigated', (frame) => { if (frame === page.mainFrame()) leaving = false; });
    // 届かないこと・断られたことは、ブラウザが、いつもコンソールに出す（WebKit は、別の画面へ移って止まった通信も）。
    const trouble = (text) => { if (!(leaving && text.startsWith('Unreached')) && !/Failed to load resource|download failed|due to access control checks/.test(text)) page.troubles.push(text); };
    page.on('pageerror', (e) => trouble(e.message));
    page.on('console', (m) => { if (m.type() === 'error') trouble(m.text()); });
    const landing = page.locator('main:has(.invisible, [aria-busy=true])').first();
    await page.addLocatorHandler(landing, () => {}); // 押す前に見つかると、無くなるまで待つ
    /** ここからは、待たずに押す。 */
    page.early = () => page.removeLocatorHandler(landing);
    if (before) await before(page, context);
    await firstGoto(page, `${FRAME}${path}`, waitUntil);
    /** 束を読み終わるまで待つ。描いたあとに、次の束を読み始めることがある（開いたばかりの画面も、描いてから読む）ので、描き終わるのも待って、見直す。 */
    page.loaded = async () => {
      for (let i = 0; i < 5; i++) {
        await until(() => reading.size, 0);
        await flushed(page).catch(() => {}); // 自分で読み込み直した
        if (reading.size === 0) return;
      }
    };
    for (const name of hurry ? [] : ['goto', 'reload']) {
      const go = page[name].bind(page);
      page[name] = async (...all) => { await page.loaded(); leaving = true; return go(...all); };
    }
    return page;
  }
  /** いまの、道・題・見えている見出し。3つが食い違わないかを、1度に見る。 */
  const at = (page) => page.evaluate(() => [location.pathname + location.search, document.title, [...document.querySelectorAll(document.querySelector('[data-cover]') ? '[data-cover] h1' : 'main h1')].find((el) => el.checkVisibility())?.textContent ?? null]).catch(() => null); // 読み込み直している途中
  const record = (n) => `/records/r${String(n).padStart(11, '0')}`;
  const HOME = ['/', 'EliteRunDB', 'ホーム'];
  const recordAt = (n) => [record(n), `記録 ${n} - 記録の詳細 - EliteRunDB`, `記録 ${n} の詳細`];
  const y = (page) => page.evaluate(() => Math.round(window.scrollY));
  const steps = (page) => page.evaluate(() => history.length);
  const stuck = (page) => page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--stuck').trim());
  /** ヘッダーの、画面の中に見えている高さ。 */
  const headShown = (page) => page.evaluate(() => { const r = document.querySelector('header').getBoundingClientRect(); return Math.max(0, Math.round(Math.min(r.bottom, innerHeight) - Math.max(r.top, 0))); });
  const mainFocused = (page) => page.evaluate(() => document.activeElement === document.querySelector('main'));
  const link = (page, name) => page.getByRole('link', { name, exact: true });
  const back = (page) => page.getByRole('main').page().locator('a', { hasText: /戻る$/ });
  const menu = (page) => page.getByRole('button', { name: '総合メニュー' });
  const sheet = (page) => page.getByRole('dialog', { name: '総合メニュー' });
  /** 総合メニューが閉じ終わって、借りた部品が焦点を動かし終わるまで待つ（消えた、そのあとに動かす）。 */
  const closed = async (page) => {
    await sheet(page).waitFor({ state: 'detached' });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  const crumbs = (page) => page.getByRole('navigation', { name: '現在地' });
  const ready = (page) => page.locator('[data-rows]').waitFor();
  /** 送って、その位置が覚えられるまで待つ（送った知らせは、次のコマに届く）。 */
  const scrollTo = async (page, top) => {
    await page.evaluate((to) => window.scrollTo(0, to), top);
    await until(() => y(page), top);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  /** ここから後の、ページごとの読み込みの数（住所を書き替えただけのものは、数えない）。 */
  const loadsOf = (page) => {
    let count = 0;
    page.on('request', (request) => { if (request.isNavigationRequest()) count++; });
    return () => count;
  };
  /**
   * ログインを押して、出かけ終わるまで。返すもの：出かけた先への要求。
   * 外へは、出さない（Playwright の WebKit は、よそのサイトとの行き来で、確かめごと落ちる）。中身の無い答えを返すので、画面は替わらない
   * （取りやめると、次に開く住所とぶつかって、確かめごと落ちることがある）。
   */
  const depart = async (page, button) => {
    await page.loaded();
    let over = () => {};
    const answered = new Promise((done) => { over = done; });
    await page.context().route('https://discord.com/**', (route) => route.fulfill({ status: 204 }).finally(over));
    // 押せないまま待ったときは、出かける要求より先に、押すほうが時間切れになる：何を待っていたかが、誤りの文に残る。
    const [request] = await Promise.all([page.waitForRequest('https://discord.com/**'), button.click({ timeout: 20_000 })]);
    await answered; // それまでは、出かけかけたまま：次に開く住所と、ぶつかる
    await page.waitForTimeout(300); // 出かけるのをやめたことの知らせ方は、ブラウザごとに違う
    return request;
  };
  /**
   * 答えや束を、止めておく。返すもの：放す関数。届く前の画面を見る所は、いつも、これで止めて、見終わってから放す
   * （決めた時間だけおくらせると、遅い機械では、見る前に届いて、待っている印が、もう無い）。
   */
  const hold = async (page, what) => {
    let let_go = () => {};
    const held = new Promise((r) => { let_go = r; });
    await page.route(what, async (route) => { await held; await route.fallback().catch(() => {}); });
    return let_go;
  };
  /** 端末の保存を、ページの中の `letOpen()` を呼ぶまで、開けなくする（ほかのタブが閉じない、など）。 */
  const shutStore = (context) =>
    context.addInitScript(() => {
      const open = Reflect.get(IDBFactory.prototype, 'open');
      const may = new Promise((yes) => { globalThis.letOpen = yes; });
      IDBFactory.prototype.open = function (...args) {
        const late = new EventTarget();
        void may.then(() => {
          const real = open.apply(this, args);
          for (const name of ['result', 'error', 'transaction']) Object.defineProperty(late, name, { get: () => real[name] });
          for (const kind of ['success', 'error', 'blocked', 'upgradeneeded']) real.addEventListener(kind, (event) => late[`on${kind}`]?.(event));
        });
        return late;
      };
    });
  /** サイトの今の問い合わせに答え切って、描き終わるまで待つ。答えが届いても、画面が替わらないはずの所で使う（替わるなら、替わった姿を待つ）。 */
  const answered = async (page) => {
    await until(() => page.asking.size, 0);
    await flushed(page);
  };
  /** 作り物のサーバーの、サイトの今の答えを、next に替える。先に、もう届いている問い合わせに答え切る（前の問い合わせに、新しい答えが返らないように）。 */
  const serve = async (page, next) => {
    await answered(page);
    Object.assign(page.api, next);
  };
  /**
   * サイトの今が替わったことにして、聞き直させる（少したって、画面に戻ったときと同じ道）。聞いている途中には、もう1つは送らないので、ここでも、答え切ってから。
   * 返るのは、聞き始めたとき。答えが届くのは、`answered` で待つ。
   */
  const askAgain = async (page, next = {}) => {
    await serve(page, next);
    const sent = page.waitForRequest((one) => ASKS.test(one.url()));
    await page.evaluate(() => {
      globalThis.realNow ??= Date.now.bind(Date);
      globalThis.shift = (globalThis.shift ?? 0) + 120_000;
      Date.now = () => globalThis.realNow() + globalThis.shift;
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await sent;
  };
  /** 押すまぎわに、並びがずれる：target の所を覚えておき、target が動いた（無くなった）その瞬間に、同じ所を指で押す。返すもの：当たった操作の名前を待つ関数。 */
  const slip = async (target) => {
    await target.evaluate((el) => {
      el.scrollIntoView({ block: 'center' });
      const { left, top, width, height } = el.getBoundingClientRect();
      globalThis.slipped = new Promise((done) => {
        const watch = new MutationObserver(() => {
          if (el.isConnected && Math.abs(el.getBoundingClientRect().top - top) < 2) return;
          watch.disconnect();
          const [clientX, clientY] = [left + width / 2, top + height / 2];
          const hit = document.elementFromPoint(clientX, clientY)?.closest('button');
          hit?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX, clientY }));
          done(hit?.getAttribute('aria-label')?.replace(/（.*）/, '') ?? 'ボタンでない所');
        });
        watch.observe(document, { subtree: true, childList: true });
        setTimeout(() => done('ずれなかった'), 20_000);
      });
    });
    return () => target.page().evaluate(() => globalThis.slipped);
  };
  const quiet = (page, what) => same(`${what}：止められた物も、エラーも無い`, page.troubles, []);
  /** 載せ直しで、前の版の束が消えた：載せた先は、無い道に、最初の HTML を返す（控えの決まりは、束と同じ）。 */
  const vanished = (route) => route.fulfill({ status: 200, contentType: 'text/html', headers: { 'cache-control': 'public, max-age=0, must-revalidate' }, body: '<!doctype html>' });
  /** 載せ直しで、新しい版が載ったことにする：最初の HTML の、束の名前が違う。開く HTML は、そのまま。 */
  const renew = async (page) => {
    const html = await (await page.request.get(`${FRAME}/`)).text();
    await page.context().route(`${FRAME}/`, (route) => (route.request().isNavigationRequest() ? route.fallback() : route.fulfill({ contentType: 'text/html', body: html.replace(/index-[\w-]+\.js/, 'index-newer.js') })));
  };
  /**
   * 束が届かず、読み込み直した、そのあとのページになるまで待つ（読み込み直し始めたページに、「読み込めませんでした」が、一瞬出ることがある）。
   * act：読み込み直しになる操作。開いただけで読み込み直すなら、要らない。
   */
  const reloaded = async (page, act) => {
    if (act) {
      await page.evaluate(() => { globalThis.before = true; });
      await act();
    }
    await page.waitForFunction(() => performance.getEntriesByType('navigation')[0]?.type === 'reload' && !globalThis.before);
  };
  /**
   * 画面が描けるまで待つ。題は、束より先に付き、`/` の題は、配る HTML の題と同じなので、題だけでは分からない。描く前の中身の所は、空か「読み込み中」
   * （まだ作っていない画面にも、置き場所の1枚は、ある）。
   */
  const arrived = (page) => until(() => page.evaluate(() => { const box = document.querySelector('main')?.lastElementChild; return box?.childElementCount > 0 && !box.textContent.includes('読み込み中'); }).catch(() => null), true); // 読み込み直しているあいだは、聞けない

  const checks = {
    async '枠：移る・戻る・進む・読み込み直す'(browser) {
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width, height: 800 });
        await ready(page);
        same(`${width}：はじめの画面`, await until(() => at(page), HOME), HOME);
        same(`${width}：開いただけでは、焦点を動かさない`, await page.evaluate(() => document.activeElement === document.body));
        await scrollTo(page, 1500);
        await link(page, '記録 45').click();
        same(`${width}：移ると、道・題・中身が一緒に替わる`, await until(() => at(page), recordAt(45)), recordAt(45));
        same(`${width}：移った先は、いちばん上から`, await y(page), 0);
        same(`${width}：焦点は、中身の面`, await mainFocused(page));
        same(`${width}：中身の面の、読み上げの名前`, await page.locator('main').getAttribute('aria-label'), '記録 45 - 記録の詳細');
        same(`${width}：パンくずの、いまの所`, await crumbs(page).locator('[aria-current=page]').textContent(), '記録 45');

        await scrollTo(page, 700);
        await page.goBack();
        same(`${width}：ブラウザの戻る`, await until(() => at(page), HOME), HOME);
        same(`${width}：見ていた所に戻る`, await until(() => y(page), 1500), 1500);
        same(`${width}：押したリンクに、焦点が戻る`, await until(() => focusedName(page), '記録 45'), '記録 45');
        await page.goForward();
        same(`${width}：進む`, await until(() => at(page), recordAt(45)), recordAt(45));
        same(`${width}：進んだ先も、見ていた所`, await until(() => y(page), 700), 700);
        await page.reload();
        same(`${width}：読み込み直しても、同じ画面`, await until(() => at(page), recordAt(45)), recordAt(45));
        same(`${width}：読み込み直しても、見ていた所`, await until(() => y(page), 700), 700);

        const before = await steps(page);
        await scrollTo(page, 0);
        await back(page).click();
        same(`${width}：「← 戻る」は、来た所へ`, await until(() => at(page), HOME), HOME);
        same(`${width}：「← 戻る」でも、見ていた所`, await until(() => y(page), 1500), 1500);
        same(`${width}：「← 戻る」は、履歴を足さない`, await steps(page), before);
        await page.goForward();
        same(`${width}：「← 戻る」のあとも、進める`, await until(() => at(page), recordAt(45)), recordAt(45));
        if (engine() !== 'webkit') { // Playwright の WebKit は、よそのサイトとの行き来で、確かめごと落ちる
          await page.route('https://out.test/**', (route) => route.fulfill({ contentType: 'text/html', body: '<!doctype html><meta charset="utf-8">外' }));
          await scrollTo(page, 900);
          await page.waitForTimeout(400);
          await page.evaluate(() => { location.href = 'https://out.test/'; });
          await page.waitForURL('https://out.test/');
          await page.goBack();
          same(`${width}：よそのサイトから戻っても、見ていた所`, [await until(() => at(page), recordAt(45)), await until(() => y(page), 900)], [recordAt(45), 900]);
        }
        quiet(page, `移る ${width}`);
        await page.context().close();
      }
    },

    async '枠：直接開く・来た所の名前'(browser) {
      const page = await open(browser, record(7));
      await until(() => at(page), recordAt(7));
      const before = await steps(page);
      same('直接開いたとき、「← 戻る」に、名前は付かない', (await back(page).textContent()).trim(), '戻る');
      await back(page).click();
      same('直接開いたとき、「← 戻る」は、上の階層へ', await until(() => at(page), HOME), HOME);
      same('そのとき、履歴を足さない（置き換える）', await steps(page), before);
      await link(page, '記録 3').click();
      await until(() => at(page), recordAt(3));
      await link(page, '次の記録').click();
      same('同じ種類の画面へ移っても、中身も題も替わる', await until(() => at(page), recordAt(4)), recordAt(4));
      same('番号が別の物なら、画面を作り直す（前の物の途中を、持ち越さない）', await page.locator('[data-first]').textContent(), record(4).split('/').at(-1));
      await link(page, 'キャラを見る').click();
      const chars = ['/characters', 'キャラ - EliteRunDB', 'キャラ'];
      same('ほかの領域へ', await until(() => at(page), chars), chars);
      same('ほかの領域から来たら、「← 戻る」に、来た所の名前', (await back(page).textContent()).trim(), '記録の詳細へ戻る');
      await back(page).click();
      same('来た所へ戻る', await until(() => at(page), recordAt(4)), recordAt(4));
      await page.getByRole('button', { name: '終わる' }).click();
      same('リンクでない所からも、移れる', await until(() => at(page), HOME), HOME);
      quiet(page, '直接開く');

      // 限定公開の鍵は、住所の `#` にある。
      const keyed = await open(browser, `${record(7)}#k=secret`);
      await until(() => at(keyed), recordAt(7));
      await link(keyed, 'キャラを見る').click();
      await back(keyed).waitFor();
      await until(() => at(keyed), ['/characters', 'キャラ - EliteRunDB', 'キャラ']);
      same('来た所の住所に、鍵を残さない', await keyed.evaluate(() => JSON.stringify(history.state).includes('secret') || document.documentElement.outerHTML.includes('secret')), false);
      await back(keyed).click();
      await until(() => at(keyed), recordAt(7));
      await link(keyed, '鍵のある記録').click();
      await until(() => at(keyed), recordAt(8));
      await keyed.goBack();
      await until(() => at(keyed), recordAt(7));
      same('鍵のある住所へのリンクにも、焦点が戻る', await until(() => focusedName(keyed), '鍵のある記録'), '鍵のある記録');
      const kept = (page, name) => page.evaluate((key) => [key in sessionStorage, JSON.stringify(sessionStorage).includes('secret')], name);
      same('押したリンクの覚えに、鍵を残さない', await kept(keyed, 'erd:spots'), [true, false]);
      // 束が届かずに、読み込み直したとき。
      const lost = await open(browser, `${record(7)}#k=secret`, {
        before: async (p) => {
          await renew(p);
          await p.route('**/assets/device-side-*.js', vanished);
        },
      });
      await reloaded(lost);
      await lost.getByText('読み込めませんでした').first().waitFor();
      same('読み込み直した印に、鍵を残さない。住所には、残る', [await lost.evaluate(() => location.hash), ...(await kept(lost, 'erd:reloaded'))], ['#k=secret', true, false]);
    },

    async '枠：続けて押す'(browser) {
      const page = await open(browser);
      await ready(page);
      await link(page, '記録 1').click();
      await until(() => at(page), recordAt(1));
      await link(page, '次の記録').click();
      await until(() => at(page), recordAt(2));
      await back(page).evaluate((a) => { a.click(); a.click(); a.click(); });
      same('「← 戻る」を続けて押しても、1つだけ戻る', await until(() => at(page), recordAt(1)), recordAt(1));
      await page.waitForTimeout(600);
      same('そのまま、動かない', await at(page), recordAt(1));

      const before = await steps(page);
      await link(page, '次の記録').evaluate((a) => { a.click(); a.click(); });
      await until(() => at(page), recordAt(2));
      same('同じリンクを2回押しても、履歴は1つ', (await steps(page)) - before, 0); // 進む分（1つ）が、置き換わるので、数は同じ
      await page.goBack();
      same('1回で、戻れる', await until(() => at(page), recordAt(1)), recordAt(1));

      await page.evaluate(() => { history.back(); history.forward(); history.back(); });
      same('戻る・進むを続けても、住所と中身が合う', await until(() => at(page), HOME), HOME);

      // 束を待つ、短いあいだに、別へ移る：見ていない画面は、履歴に残さない。
      const quick = await open(browser, '/hunt/history');
      const runs = ['/hunt/history', '狩り履歴 - EliteRunDB', '狩り履歴'];
      await until(() => at(quick), runs);
      await quick.route('**/assets/late-*.js', () => {});
      await quick.evaluate(() => { for (const name of ['バッグ', 'キャラ']) document.querySelector(`header a[aria-label="${name}"]`).click(); });
      await until(() => at(quick), ['/characters', 'キャラ - EliteRunDB', 'キャラ']);
      same('待つあいだに、別へ移ったら、「← 戻る」は、見ていた所の名前', (await back(quick).textContent()).trim(), '狩り履歴へ戻る');
      await back(quick).click();
      same('そこへ、戻る', await until(() => at(quick), runs), runs);
      await quick.context().close();

      // 分けた束が遅いあいだに、別へ移る。
      const let_go = await hold(page, '**/assets/late-*.js');
      await link(page, 'バッグ').click();
      await until(() => page.evaluate(() => location.pathname), '/bag');
      same('束を待つあいだ、はじめは、題も中身も、前の画面のまま', (await at(page)).slice(1), HOME.slice(1));
      const waiting = ['/bag', 'バッグ - EliteRunDB', null];
      same('長くかかれば、枠と題を先に替えて、待っている印を出す', await until(() => at(page), waiting), waiting);
      await page.getByRole('main').getByText('読み込み中').waitFor();
      await link(page, '祈願').click();
      const wishes = ['/wishes', '祈願 - EliteRunDB', null];
      same('待たずに、別へ移れる', await until(() => at(page), wishes), wishes);
      let_go();
      await page.waitForTimeout(400);
      same('あとから束が届いても、戻されない', await at(page), wishes);
      await page.goBack();
      await page.locator('[data-late]').waitFor();
      same('束が届いた画面に、戻れる', (await at(page)).slice(0, 2), ['/bag', 'バッグ - EliteRunDB']);
      quiet(page, '続けて押す');
    },

    async '枠：中身が遅れて届くとき'(browser) {
      const page = await open(browser, '/', { look: { slow: true } });
      const arrive = async () => { await page.getByText('まだ').waitFor(); await page.evaluate(() => globalThis.arrive()); await ready(page); };
      await arrive();
      await scrollTo(page, 1500);
      await link(page, '記録 45').click();
      await until(() => at(page), recordAt(45));
      await page.goBack();
      await page.getByText('まだ').waitFor();
      same('届くまでは、焦点を、中身の面に置く', await until(() => mainFocused(page), true));
      await page.waitForTimeout(900);
      await arrive();
      same('届いたら、見ていた所へ', await until(() => y(page), 1500), 1500);
      same('届いたら、押したリンクへ', await until(() => focusedName(page), '記録 45'), '記録 45');
      await link(page, '記録 45').click();
      await until(() => at(page), recordAt(45));
      await page.goBack();
      await page.getByText('まだ').waitFor();
      await page.keyboard.press('Shift');
      const kept = await y(page);
      await arrive();
      await page.waitForTimeout(200);
      same('待つあいだに、自分で触ったら、動かさない', [await y(page), kept < 1500], [kept, true]);
      quiet(page, '遅い中身');

      // 見た目（CSS）が、束より遅れて届く。WebKit は、CSS を待たずに、束を走らせる（ほかの2つは、待つ）。
      let send = () => {};
      const bare = await open(browser, '/', { waitUntil: 'commit', before: async (p) => { send = await hold(p, '**/assets/*.css'); } });
      await bare.waitForTimeout(1000);
      same('見た目が届くまで、何も描かない', await bare.evaluate(() => document.getElementById('root')?.childElementCount), 0);
      send();
      same('見た目が届いたら、いつもどおり', await until(() => at(bare).catch(() => null), HOME), HOME);
      quiet(bare, '遅い見た目');
      const plain = await open(browser, '/', { before: (p) => p.route('**/assets/*.css', (route) => route.abort()) });
      await plain.getByRole('link', { name: '読み込み直す' }).waitFor();
      same('見た目が届かなくても、何も無い画面にはしない', true);
    },

    async '枠：選んだ物だけが替わる画面'(browser) {
      const page = await open(browser, '/guide');
      const named = (item) => [item ? `/guide/${item}` : '/guide', `${item ? 'ガイドの項目' : 'ガイド'} - EliteRunDB`, 'ガイド'];
      await until(() => at(page), named(null));
      await page.getByRole('button', { name: '数える 0' }).click();
      await scrollTo(page, 600);
      const before = await steps(page);
      await link(page, 'item-20').click();
      same('選ぶと、住所と題が替わる', await until(() => at(page), named('item-20')), named('item-20'));
      same('流した所は、そのまま', await y(page), 600);
      same('焦点は、押したリンクのまま', await focusedName(page), engine() === 'webkit' ? await focusedName(page) : 'item-20');
      same('画面は、作り直さない', await page.getByRole('button', { name: '数える 1' }).count(), 1);
      await link(page, 'item-21').click();
      await until(() => at(page), named('item-21'));
      same('別の物に替えるときは、履歴を足さない', (await steps(page)) - before, 1);
      await page.goBack();
      same('戻ると、選ぶ前', await until(() => at(page), named(null)), named(null));
      same('そのときも、流した所は、そのまま', await until(() => y(page), 600), 600);
      await scrollTo(page, 0);
      await page.goForward();
      await until(() => at(page), named('item-21'));
      same('進むと、選んでいたときに見ていた所', await until(() => y(page), 600), 600);
      await scrollTo(page, 800);
      await until(() => headShown(page), 0);
      await scrollTo(page, 700);
      await until(() => headShown(page), 56);
      await link(page, 'item-22').click();
      await until(() => at(page), named('item-22'));
      await still(page);
      same('出ているヘッダーは、別の物を選んでも、隠れない', [await headShown(page), await stuck(page), await y(page)], [56, '56px', 700]);
      quiet(page, '選んだ物');
    },

    async '枠：枠の全部のリンク'(browser) {
      const page = await open(browser, '/', { api: { session: CHIEF } });
      await ready(page);
      const hrefs = (where) => page.locator(where).evaluateAll((all) => all.map((a) => a.getAttribute('href')));
      await menu(page).click();
      await sheet(page).waitFor();
      await sheet(page).getByRole('link', { name: 'アカウント・設定' }).waitFor();
      const links = new Set(await hrefs('header a, footer a, [role=dialog] a'));
      await page.keyboard.press('Escape');
      for (const at of ['/hunt', '/admin/queue', record(1), '/hunt/history']) {
        await page.goto(FRAME + at);
        await page.locator('main h1, [role=dialog], main').first().waitFor();
        await until(() => page.title().then((title) => title !== 'EliteRunDB'), true);
        await arrived(page);
        for (const href of await hrefs('header a, nav a')) links.add(href);
        // Ctrl・Shift・中ボタンは、ブラウザに任せる。
        const taken = await page.evaluate(() => {
          const wrong = [];
          for (const a of document.querySelectorAll('a[href^="/"]')) {
            for (const how of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { button: 1 }]) {
              const heard = (e) => { if (e.defaultPrevented) wrong.push(a.textContent); e.preventDefault(); };
              window.addEventListener('click', heard, { once: true });
              a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, ...how }));
              window.removeEventListener('click', heard);
            }
          }
          return wrong;
        });
        same(`${at}：別のタブで開く押し方を、横取りしない`, taken, []);
      }
      same('枠のリンクの数', links.size >= 21, true); // 管理の頭は、作った画面だけを出す（いまは1つ）
      for (const href of links) {
        await page.goto(FRAME + href);
        same(`${href}：直接開いても、同じ住所`, await until(() => page.evaluate(() => location.pathname), href), href);
        const title = await until(() => page.title().then((t) => (href === '/' ? t === 'EliteRunDB' : t.endsWith(' - EliteRunDB') && !/見つかりません|読み込み中/.test(t))), true);
        same(`${href}：題が付く`, title);
        await arrived(page); // 束が届く前に、次を開くと、WebKit は、届かなかったことにする
      }
      quiet(page, '枠のリンク');

      await page.goto(`${FRAME}/`);
      await ready(page);
      const opened = page.context().waitForEvent('page');
      await link(page, '記録 2').click({ modifiers: ['ControlOrMeta'] });
      const tab = await opened;
      same('Ctrl を押しながらで、別のタブに開く', await until(() => at(tab), recordAt(2)), recordAt(2));
      same('元のタブは、動かない', await at(page), HOME);
      same('新しいタブの「← 戻る」は、上の階層へ', await back(tab).getAttribute('href'), '/');
    },

    async '枠：名前の札は、下の物を押すのを、じゃましない'(browser) {
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width, height: 800 });
        await ready(page);
        await link(page, '記録 2').click();
        await until(() => at(page), recordAt(2));
        await still(page);
        const tip = page.getByText('総合メニュー', { exact: true });
        const middle = async (one) => { const r = await one.boundingBox(); return [r.x + r.width / 2, r.y + r.height / 2]; };
        await page.mouse.move(...(await middle(menu(page))));
        await tip.waitFor();
        await still(page);
        const [under, name] = [await back(page).boundingBox(), await tip.boundingBox()];
        same(`${width}：メニューの名前の札は、「← 戻る」に重なる`, name.x < under.x + under.width && under.x < name.x + name.width && name.y < under.y + under.height && under.y < name.y + name.height);
        if (width === 1280) { // 札の左の端の下には、押せる物が無い
          await page.mouse.move(name.x + 6, name.y + name.height / 2, { steps: 8 });
          await page.waitForTimeout(600);
          same(`${width}：そのほかの所では、札の上へ動かしても、札は残る`, await tip.count(), 1);
        }
        // 人と同じに、動かして、すぐ押す。
        await page.mouse.move(...(await middle(back(page))), { steps: 8 });
        await page.mouse.down();
        await page.mouse.up();
        same(`${width}：札に隠れた「← 戻る」を押すと、戻る`, await until(() => at(page), HOME), HOME);
        same(`${width}：札は、もう無い`, await until(() => tip.count(), 0), 0);
        quiet(page, `名前の札 ${width}`);
        await page.context().close();
      }
    },

    async '枠：ヘッダーの出入り'(browser) {
      for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 844, height: 390 }]) {
        const name = `${size.width}×${size.height}`;
        const page = await open(browser, '/', size);
        await ready(page);
        same(`${name}：いちばん上では、見えている`, [await headShown(page), await stuck(page)], [56, '0px']);
        await scrollTo(page, 900);
        same(`${name}：下へ送ると、隠れる`, [await until(() => headShown(page), 0), await stuck(page)], [0, '0px']);
        await scrollTo(page, 894);
        same(`${name}：少しだけ戻しても、出ない`, [await headShown(page), await stuck(page)], [0, '0px']);
        await scrollTo(page, 860);
        same(`${name}：上へ戻すと、出る`, [await until(() => headShown(page), 56), await stuck(page)], [56, '56px']);
        await scrollTo(page, 865);
        same(`${name}：少しだけ送っても、隠れない`, [await headShown(page), await stuck(page)], [56, '56px']);
        await scrollTo(page, 1200);
        same(`${name}：また送ると、隠れる`, [await until(() => headShown(page), 0), await stuck(page)], [0, '0px']);

        // 隠れているときに、キーで、中の物へ移る。
        await link(page, '記録 0').evaluate((el) => el.focus({ preventScroll: true }));
        await scrollTo(page, 1300);
        await until(() => headShown(page), 0);
        if (engine() === 'webkit') await page.locator('header a').last().evaluate((el) => el.focus()); // WebKit は、Tab でリンクを飛ばす
        else await page.keyboard.press('Shift+Tab');
        same(`${name}：キーで、隠れたヘッダーの中へ移れる`, await focusedName(page), 'キャラ');
        await until(() => headShown(page), 56);
        await still(page);
        same(`${name}：移ったら、すぐ全部見える`, await until(() => shownOf(page), 1), 1);

        await scrollTo(page, 1400);
        await until(() => headShown(page), 0);
        await page.locator('header a').last().evaluate((el) => { el.blur(); el.focus({ preventScroll: true }); });
        same(`${name}：ページが動かなくても、焦点が来たら出る`, [await until(() => headShown(page), 56), await y(page)], [56, 1400]);
        // 隠れているあいだに、上にある物を、送って見せる（ヘッダーが、出てくる）。
        await scrollTo(page, 1500);
        await until(() => headShown(page), 0);
        await link(page, '記録 30').evaluate((el) => { el.focus({ preventScroll: true }); el.scrollIntoView({ block: 'nearest' }); });
        await until(() => headShown(page), 56);
        await still(page);
        same(`${name}：隠れているあいだに上へ送って見せても、出てきたヘッダーに隠れない`, await until(() => shownOf(page), 1), 1);

        // 隠れているあいだに、別の画面へ移る。
        await scrollTo(page, 1500);
        await until(() => headShown(page), 0);
        await link(page, '記録 45').click();
        await until(() => at(page), recordAt(45));
        same(`${name}：移った先では、見えている`, [await until(() => headShown(page), 56), await stuck(page)], [56, '0px']);
        // 焦点を移したときに、ヘッダーの下に隠れない。
        await scrollTo(page, 1200);
        await scrollTo(page, 1100);
        await until(() => stuck(page), '56px');
        await link(page, '次の記録').evaluate((el) => el.focus());
        await until(() => headShown(page), 56);
        same(`${name}：上へ送って見せる先が、ヘッダーに隠れない`, await until(() => shownOf(page), 1), 1);
        quiet(page, `ヘッダー ${name}`);
        await page.context().close();
      }
      const work = await open(browser, '/tsurumi', { width: 1280, height: 700 });
      await work.locator('[data-kept]').waitFor();
      same('作業の場所：ページは流れず、ヘッダーは、いつも出ている', await work.evaluate(() => [document.documentElement.scrollHeight - innerHeight, getComputedStyle(document.documentElement).getPropertyValue('--stuck')]), [0, '56px']);
      await work.locator('[data-pane]').evaluate((el) => el.scrollTo(0, 800));
      await work.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
      await work.locator('[data-pane] a').nth(20).click();
      await until(() => at(work), ['/wishes', '祈願 - EliteRunDB', null]);
      await arrived(work); // 待っているあいだに戻ると、前の画面が、そのまま出る（位置を戻す所を、通らない）
      same('ほかへ移ると、留めるのをやめる', await until(() => stuck(work), '0px'), '0px');
      await work.goBack();
      same('中だけが流れる所も、見ていた所に戻る', await until(() => work.locator('[data-pane]').evaluate((el) => el.scrollTop).catch(() => -1), 800), 800);
      const low = await open(browser, '/tsurumi', { width: 568, height: 320 });
      await low.locator('[data-kept]').waitFor();
      same('作業の場所：低い画面では、ページが流れる', await low.evaluate(() => document.documentElement.scrollHeight), 480);
      quiet(work, '作業の場所');
    },

    async '枠：下が欠ける知らせは、上の枠に掛からない'(browser) {
      for (const [width, height] of [[320, 225], [390, 240], [844, 160]]) {
        const page = await open(browser, '/', { width, height });
        await ready(page);
        for (const key of ['a', 'b']) await page.evaluate((k) => window.notify({ tone: 'fail', key: k, text: '記録を送れませんでした。入力したものは、この端末に残っています', action: { label: 'もう一度送る', onClick() {} } }), key);
        const list = page.locator('body > section[aria-live=polite]');
        const now = () => list.evaluate((el) => [el.querySelectorAll('[data-notice]').length, getComputedStyle(el).pointerEvents]);
        same(`${width}×${height}：下が欠けて、並びを流せる`, await until(now, [2, 'auto']), [2, 'auto']);
        // 押せる物ごとに、真ん中の縦の線を、1px ずつ見る。入口は、枠の高さいっぱいまで押せる。点は、端数の無い所に置く（端数は、丸めるブラウザがある）。
        const heads = await page.locator('header a, header button').evaluateAll((all) => all.map((el) => {
          const r = el.getBoundingClientRect();
          const top = Math.ceil(r.top);
          return Array.from({ length: Math.ceil(r.bottom) - top }, (_, i) => top + i).every((at) => el.contains(document.elementFromPoint(r.left + r.width / 2, at)));
        }));
        same(`${width}×${height}：それでも、上の枠の、総合メニュー・サイト名・5つの入口は、端まで押せる`, heads, Array(7).fill(true));
        quiet(page, `${width}×${height}`);
        await page.context().close();
      }
    },

    async '枠：総合メニュー'(browser) {
      const page = await open(browser, record(1), { api: { session: SOMEONE } });
      await until(() => at(page), recordAt(1));
      await menu(page).click();
      await sheet(page).waitFor();
      await still(page);
      same('閉じるボタンは、開くボタンと同じ所', await page.evaluate(() => { const [a, b] = ['総合メニュー', '閉じる'].map((n) => document.querySelector(`button[aria-label="${n}"]`).getBoundingClientRect()); return [Math.abs(a.left - b.left) < 1, Math.abs(a.top - b.top) < 1, a.width === b.width]; }), [true, true, true]);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'hidden' });
      same('Esc で閉じると、焦点は、開いたボタンへ', await until(() => focusedName(page), '総合メニュー'), '総合メニュー');
      await menu(page).click();
      await sheet(page).waitFor();
      await still(page);
      await page.mouse.click(1200, 600);
      await sheet(page).waitFor({ state: 'hidden' });
      same('外を押しても、閉じる', await at(page), recordAt(1));

      await menu(page).click();
      await sheet(page).getByRole('link', { name: 'キャラ', exact: true }).click();
      const chars = ['/characters', 'キャラ - EliteRunDB', 'キャラ'];
      same('行き先を押すと、移る', await until(() => at(page), chars), chars);
      await closed(page);
      same('移ったあとの焦点は、中身の面', await mainFocused(page));
      await menu(page).click();
      await still(page);
      same('いまの所に、印が付く', await page.evaluate(() => [...document.querySelectorAll('[role=dialog] [aria-current]')].map((a) => a.textContent)), ['キャラ']);
      await sheet(page).getByRole('link', { name: 'キャラ', exact: true }).click();
      await sheet(page).waitFor({ state: 'hidden' });
      same('いまの所を押すと、閉じるだけ。焦点は、開いたボタンへ', [await at(page), await until(() => focusedName(page), '総合メニュー')], [chars, '総合メニュー']);
      await menu(page).click();
      await sheet(page).waitFor();
      await page.goBack();
      await closed(page);
      same('開いたまま、ブラウザで戻ると、閉じるだけ。焦点は、開いたボタンへ', [await until(() => at(page), chars), await until(() => focusedName(page), '総合メニュー')], [chars, '総合メニュー']);
      await page.goBack();
      same('もう1度戻ると、前の画面。住所と中身が合う', await until(() => at(page), recordAt(1)), recordAt(1));
      same('そのときの焦点は、中身の面', await until(() => mainFocused(page), true));

      // 中に押せる物のある画面へ（面の中の、はじめの押せる物に、焦点を取られない）。
      for (const [name, path] of [['狩り履歴', '/hunt/history'], ['自分の狩り', '/hunt']]) {
        await menu(page).click();
        await sheet(page).getByRole('link', { name, exact: true }).click();
        await until(() => page.evaluate(() => location.pathname), path);
        await closed(page);
        same(`${name}へ移って、メニューが閉じ終わっても、焦点は、中身の面`, [await page.locator('main a').count() > 0, await mainFocused(page)], [true, true]);
      }
      for (const when of ['', '遅い端末：']) {
        // 遅い端末のまね：止めた分を、もとの所へ戻す動きが、0.3 秒あとに届く。
        if (when) await page.evaluate(() => { const go = history.go.bind(history); history.go = (n) => void setTimeout(() => go(n), 300); });
        for (const [how, here, path] of [['goBack', '/hunt', '/hunt/history'], ['goForward', '/hunt/history', '/hunt']]) {
          await menu(page).click();
          await still(page);
          await page[how]();
          await closed(page);
          if (when) await page.waitForTimeout(1500); // 行きすぎるなら、もう行きすぎている
          same(`${when}開いたまま ${how} では、閉じるだけ`, await until(() => page.evaluate(() => location.pathname), here), here);
          await page[how]();
          same(`${when}もう1度の ${how} で、移る`, await until(() => page.evaluate(() => location.pathname), path), path);
          same(`${when}そのとき（${how}）の焦点は、中身の面`, await until(() => mainFocused(page), true));
        }
      }
      // 外側が同じ画面どうしでも、外側の束が、まだ無いあいだは、ほかの画面と同じ。
      await page.goto(`${FRAME}/tsurumi/goal`);
      await page.getByRole('button', { name: '甲', exact: true }).waitFor();
      await crumbs(page).getByRole('link', { name: '鶴観調整プランナー' }).click();
      await until(() => page.evaluate(() => location.pathname), '/tsurumi');
      same('外側の束の無い、外側が同じ画面へ移っても、焦点は、中身の面', await until(() => mainFocused(page), true));
      // 番号が無くてもよい画面の、1つから一覧へ：同じ場所なので、いまの所を押したのと同じ。
      await page.goto(`${FRAME}/guide/abc`);
      await until(() => page.evaluate(() => document.title.includes('ガイド')), true);
      await menu(page).click();
      await sheet(page).getByRole('link', { name: 'ガイド', exact: true }).click();
      await until(() => page.evaluate(() => location.pathname), '/guide');
      await closed(page);
      same('メニューから、同じ画面の一覧へ移っても、焦点は、開いたボタンへ', await until(() => focusedName(page), '総合メニュー'), '総合メニュー');
      await page.goto(`${FRAME}/`);
      await ready(page);
      await link(page, '記録 5').click();
      await until(() => at(page), recordAt(5));
      await menu(page).click();
      await still(page);
      await page.goBack();
      await closed(page);
      await page.goBack();
      same('メニューを閉じたあとに戻ると、焦点は、押したリンクへ', await until(() => focusedName(page), '記録 5'), '記録 5');
      quiet(page, 'メニュー');

      await menu(page).click();
      await still(page);
      same('下の行の字の、左の端が、上の入口とそろう', await page.evaluate(() => { const left = (el) => { const r = document.createRange(); r.selectNodeContents(el); return Math.round(r.getBoundingClientRect().left); }; const [tiles, more] = document.querySelectorAll('[role=dialog] nav'); return [...document.querySelectorAll('[role=dialog] nav + div > *')].map(left).concat(left(more.querySelector('a'))).every((x) => x === Math.round(tiles.querySelector('a').getBoundingClientRect().left)); }));

      const forced = await open(browser, '/bag', { forcedColors: 'active' });
      if (await forced.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
        // 枠線は、どれにも出るので、面と字の色で見る。[いまの所か, 選んだ物の色か]
        const marks = (css) => forced.evaluate((css) => {
          const look = (el) => { const c = getComputedStyle(el); return `${c.backgroundColor} ${c.color}`; };
          const chosen = document.body.appendChild(document.createElement('i'));
          chosen.style.cssText = 'forced-color-adjust: none; background-color: Highlight; color: HighlightText';
          const all = [...document.querySelectorAll(css)].map((el) => [el.ariaCurrent !== null, look(el) === look(chosen)]);
          chosen.remove();
          return all;
        }, css);
        const submit = 'header a[href="/submit"]';
        await forced.locator(submit).waitFor();
        same('色をまとめて替える設定で、ほかの所にいるときの、記録の申請', await marks(submit), [[false, false]]);
        await menu(forced).click();
        await still(forced);
        same('色をまとめて替える設定でも、いまの所だけが、ほかの入口と見分けられる', await marks('[role=dialog] nav:first-of-type > *'), ['ホーム', '自分の狩り', 'ルート', '祈願', 'バッグ', 'キャラ', '鶴観調整', 'ガイド'].map((name) => [name === 'バッグ', name === 'バッグ']));
        await forced.keyboard.press('Escape');
        await closed(forced);
        await forced.locator(submit).click();
        same('色をまとめて替える設定でも、記録の申請にいることが、面で分かる', await until(() => marks(submit), [[true, true]]), [[true, true]]);
      }

      for (const size of [{ width: 320, height: 225 }, { width: 844, height: 390 }, { width: 390, height: 844 }]) {
        const small = await open(browser, '/', { ...size, api: { session: SOMEONE } });
        await menu(small).click();
        const last = sheet(small).getByRole('button', { name: 'ログアウト' });
        await last.scrollIntoViewIfNeeded();
        await still(small);
        same(`${size.width}×${size.height}：メニューの、最後の物まで見える`, await last.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + 20, r.top + r.height / 2)); }));
        same(`${size.width}×${size.height}：メニューの中が、横にはみ出さない`, await sheet(small).evaluate((el) => el.scrollWidth - el.clientWidth), 0);
        await small.context().close();
      }
    },

    async '枠：止めた戻るのあとに押す'(browser) {
      // メニューを閉じるだけにした戻るの、もとの所へ戻す分が、まだ届いていないうちに押す。履歴が、出ている画面とずれたまま足すと、
      // 見ていた画面が履歴から消え、次の戻るで、住所だけが替わる。
      const chars = ['/characters', 'キャラ - EliteRunDB', 'キャラ'];
      const matched = (page) => until(async () => { const now = await at(page); const n = /^\/records\/r0*(\d+)$/.exec(now?.[0] ?? '')?.[1]; return JSON.stringify(now) === JSON.stringify(n ? recordAt(Number(n)) : HOME); }, true);
      for (const { form, late, steps } of [
        { form: '戻す分が遅い端末で、すぐにリンク', late: 300, steps: [[0, 'back'], [100, 'キャラ']] },
        { form: '戻す分が遅い端末で、「← 戻る」、リンク', late: 300, steps: [[0, 'back'], [100, '戻る'], [100, 'キャラ']] },
        { form: '同じ瞬間に2度戻って、リンク', late: 0, steps: [[0, 'back'], [0, 'back'], [200, 'キャラ']] },
        { form: '同じ瞬間に2度戻って、「← 戻る」、リンク', late: 0, steps: [[0, 'back'], [0, 'back'], [200, '戻る'], [300, 'キャラ']] },
        { form: '同じ瞬間に2度進んで、リンク', late: 0, steps: [[0, 'forward'], [0, 'forward'], [200, 'キャラ']] },
      ]) {
        const page = await open(browser, '/', { api: { session: SOMEONE } });
        await ready(page);
        await link(page, '記録 5').click();
        for (const n of [5, 6]) {
          await until(() => at(page), recordAt(n));
          await link(page, '次の記録').click();
        }
        await until(() => at(page), recordAt(7));
        await page.goBack();
        await until(() => at(page), recordAt(6)); // 前にも、後ろにも、1つより多くある
        await menu(page).click();
        await still(page);
        await page.evaluate(async ([late, steps]) => {
          const go = history.go.bind(history);
          if (late) history.go = (n) => void setTimeout(() => go(n), late);
          for (const [wait, what] of steps) {
            if (wait) await new Promise((done) => setTimeout(done, wait));
            if (what === 'back' || what === 'forward') history[what]();
            else if (what === '戻る') [...document.querySelectorAll('a')].find((a) => a.textContent.endsWith('戻る'))?.click(); // 2度めが通って、ホームまで戻るブラウザでは、無い
            else document.querySelector('header a[href="/characters"]').click();
          }
        }, [late, steps]);
        await until(() => at(page), chars);
        await page.waitForTimeout(2500); // あとから動く物があるなら、もう動いている
        same(`${form}：さいごに押した所に、居る`, await at(page), chars);
        for (const n of [1, 2]) {
          await page.goBack();
          same(`${form}：そのあと${n}つ戻っても、住所と中身が合う`, await matched(page), true);
        }
        quiet(page, form);
        await page.context().close();
      }
    },

    async '枠：ログインの今'(browser) {
      const page = await open(browser, '/', { api: { session: null } });
      await menu(page).click();
      await sheet(page).getByText('つながりません').waitFor();
      await serve(page, { session: NOBODY });
      await sheet(page).getByRole('button', { name: 'もう一度' }).click();
      await sheet(page).getByRole('button', { name: 'ログイン' }).waitFor();
      same('届かないときは、ログアウトしたことにしない（聞き直せる）', true);

      // ほかのタブで、ログインした。
      const other = await page.context().newPage();
      await serve(page, { session: SOMEONE });
      await firstGoto(other, `${FRAME}/?login=signed-in`);
      await other.getByText('ログインしました').waitFor();
      same('ログインの結果は、住所から消える', await other.evaluate(() => location.href), `${FRAME}/`);
      await sheet(page).getByRole('link', { name: 'アカウント・設定' }).waitFor();
      same('ほかのタブのログインが、伝わる', true);
      await serve(page, { session: NOBODY });
      await sheet(page).getByRole('button', { name: 'ログアウト' }).click();
      await page.getByText('ログアウトしました').waitFor();
      await menu(other).click();
      await sheet(other).getByRole('button', { name: 'ログイン' }).waitFor();
      same('ほかのタブのログアウトが、伝わる', true);
      await other.close();

      // 出かけて、戻る。
      await page.goto(`${FRAME}${record(9)}`);
      await until(() => at(page), recordAt(9));
      await menu(page).click();
      same('ログインは、サーバーの言った所へ出かける', (await depart(page, sheet(page).getByRole('button', { name: 'ログイン' }))).url(), 'https://discord.com/oauth2/authorize?x=1');
      await serve(page, { session: SOMEONE });
      await page.goto(`${FRAME}/?login=signed-in`);
      same('ログインして戻ると、開いていた画面', await until(() => at(page), recordAt(9)), recordAt(9));
      await serve(page, { session: NOBODY });
      for (const [result, words] of [['suspended', 'このアカウントでは、利用できません。'], ['cancelled', 'ログインをやめました。']]) {
        await page.goto(`${FRAME}/?login=${result}`);
        await page.getByText(words).waitFor();
        await ready(page); // 束が届く前に離れると、WebKit が、届かなかったと知らせる
        same(`${result}：訳を知らせる`, true);
      }
      await page.goto(`${FRAME}/?login=signed-in`);
      await ready(page);
      await page.waitForTimeout(400);
      same('作られた結果の住所では、ログインしたと言わない', await page.getByText('ログインしました').count(), 0);
      await page.goto(`${FRAME}/?login=nonsense`);
      await ready(page);
      same('知らない結果も、住所から消える', await page.evaluate(() => location.href), `${FRAME}/`);

      page.api['login/discord'] = json(503, { error: 'feature-stopped' });
      await menu(page).click();
      const box = page.getByRole('dialog', { name: 'ログインはメンテナンス中です' });
      await sheet(page).getByRole('button', { name: 'ログイン' }).click();
      const inBox = () => box.evaluate((el) => el.contains(document.activeElement));
      await until(inBox, true);
      await page.waitForTimeout(400);
      same('ログインを止めているときは、メニューの上の、中央に知らせる。焦点は、その中のまま', [await box.count(), await until(inBox, true)], [1, true]);
      await page.keyboard.press('Escape');
      await box.waitFor({ state: 'detached' });
      same('閉じると、メニューの、押したボタンへ', [await until(() => focusedName(page), 'ログイン'), await sheet(page).count()], ['ログイン', 1]);
      quiet(page, 'ログイン');
    },

    async '枠：止めているとき・混んでいるとき'(browser) {
      const halted = ['メンテナンス中です - EliteRunDB', 'メンテナンス中です'];
      const page = await open(browser, record(1), { api: { health: healthy({ site: true }) } });
      same('止めているあいだは、どの画面も、差し替わる', await until(async () => (await at(page)).slice(1), halted), halted);
      same('そのとき、ヘッダーもメニューも、使えない', await page.getByRole('banner').count(), 0);
      await page.goto(`${FRAME}/terms`);
      const terms = ['/terms', '利用規約 - EliteRunDB', null];
      same('規約は、いつでも読める', await until(() => at(page), terms), terms);
      await serve(page, { session: CHIEF });
      await page.goto(`${FRAME}/admin/queue`);
      const queue = '管理者の確認待ち - EliteRunDB';
      same('管理者の画面は、開ける', await until(async () => (await at(page))[1], queue), queue);
      await serve(page, { health: healthy({ all: true }) });
      await page.reload();
      same('全部を止めると、管理者の画面も、差し替わる', await until(async () => (await at(page)).slice(1), halted), halted);
      await serve(page, { health: json(429, {}, { 'retry-after': '20000' }) });
      await page.goto(`${FRAME}/`);
      await page.getByText('アクセスが集中しています').waitFor();
      same('混んでいるとき：画面は、そのまま使える', await until(() => at(page), HOME), HOME);
      await serve(page, { health: null });
      await page.reload();
      same('止めているかが分からないときは、止めない', await until(() => at(page), HOME), HOME);
      quiet(page, '止めているとき');
    },

    async '枠：無い道・新しい版'(browser) {
      const missing = (path) => [path, 'ページが見つかりません - EliteRunDB', 'ページが見つかりません'];
      const page = await open(browser, '/nothing');
      const loads = loadsOf(page);
      same('無い道', await until(() => at(page), missing('/nothing')), missing('/nothing'));
      same('いまの版のままなら、読み込み直さない', loads(), 0);
      await link(page, 'ホームへ').click();
      same('枠は残り、ほかへ移れる', await until(() => at(page), HOME), HOME);

      // 新しい版が、載ったあと：最初の HTML の、束の名前が違う。
      const html = await (await page.request.get(`${FRAME}/`)).text();
      await page.context().route(`${FRAME}/`, (route) => (route.request().isNavigationRequest() ? route.continue() : route.fulfill({ contentType: 'text/html', body: html.replace(/index-[\w-]+\.js/, 'index-newer.js') })));
      const tried = loadsOf(page);
      await page.goto(`${FRAME}/future/page`);
      same('知らない道は、新しい版があれば、1度だけ、読み込み直す', await until(() => at(page), missing('/future/page')), missing('/future/page'));
      await page.waitForTimeout(500);
      same('知らない道の読み込み直しは、1度だけ', await until(tried, 2), 2);
      await page.getByText('サイトが新しくなりました').waitFor();
      same('新しい版があると分かったら、帯で勧める', true);
      quiet(page, '無い道');

      // 開いたままのタブに、間を空けて戻ってきたとき。
      const old = await open(browser, '/', { before: (p) => p.clock.install() });
      await ready(old);
      await old.context().route(`${FRAME}/`, (route) => route.fulfill({ contentType: 'text/html', body: html.replace(/index-[\w-]+\.js/, 'index-newer.js') }));
      const come = () => old.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await come();
      await old.waitForTimeout(300);
      same('すぐ戻ってきたときは、見に行かない', await old.getByText('サイトが新しくなりました').count(), 0);
      await old.clock.fastForward('31:00');
      await come();
      await old.getByText('サイトが新しくなりました').waitFor();
      same('間を空けて戻ってきたら、新しい版を見に行き、帯で勧める（かってには、読み込み直さない）', await at(old), HOME);
    },

    async '枠：束が届かない・描けない'(browser) {
      const page = await open(browser);
      await ready(page);
      const loads = loadsOf(page);
      await renew(page);
      await page.route('**/assets/late-*.js', vanished);
      await reloaded(page, () => link(page, 'バッグ').click());
      const failed = ['/bag', 'バッグ - EliteRunDB', '読み込めませんでした'];
      same('束が消えていたら、読み込み直して、だめなら、そう出す', await until(() => at(page), failed), failed);
      same('届かない束の読み込み直しは、1度だけ', loads(), 1);
      same('枠は、残っている', await headShown(page), 56);
      await reloaded(page, () => page.getByRole('button', { name: 'もう一度' }).click());
      same('「もう一度」を押したら、もう1度、ページごと読み込み直す', loads(), 2);
      same('まだ届かなければ、また、そう出す', await until(() => at(page), failed), failed);
      await page.unroute('**/assets/late-*.js', vanished);
      await page.getByRole('button', { name: 'もう一度' }).click();
      await page.locator('[data-late]').waitFor();
      same('「もう一度」で、描ける', (await at(page)).slice(0, 2), failed.slice(0, 2));

      // 「もう一度」は、消える前に、隠れる。隠れた物が、まだ焦点を持っているうちに、次のこまが来ることがある（Chromium で、20 回に1回ほど）。
      const quick = await open(browser, '/bag', { before: async (p) => { await renew(p); await p.route('**/assets/late-*.js', (route) => route.abort()); } });
      await reloaded(quick);
      await until(() => at(quick), failed);
      await quick.route('**/assets/late-*.js', async (route) => { await new Promise((f) => setTimeout(f, 500)); await route.continue(); });
      await quick.evaluate(() => {
        const later = globalThis.requestAnimationFrame;
        let left = 20;
        globalThis.requestAnimationFrame = (f) => {
          if (document.activeElement?.textContent !== 'もう一度' || left-- <= 0) return later(f);
          queueMicrotask(() => f(performance.now()));
          return 0;
        };
      });
      await quick.getByRole('button', { name: 'もう一度' }).click();
      await quick.locator('[data-late]').waitFor();
      same('押した「もう一度」が消えたら、焦点は、中身の面', await until(() => mainFocused(quick), true));

      // 電波が無い：読み込み直さない（ブラウザの「つながらない」画面に、替わってしまう）。
      const off = await open(browser);
      await ready(off);
      const again = loadsOf(off);
      await off.context().setOffline(true);
      await link(off, 'バッグ').click();
      same('電波が無いとき', await until(() => at(off), failed), failed);
      await off.getByRole('button', { name: 'もう一度' }).click();
      await off.waitForTimeout(500); // 読み込み直すなら、もう読み込み直している
      same('電波が無いあいだは、読み込み直さない', [await until(() => at(off), failed), again()], [failed, 0]);
      await link(off, 'キャラ').click();
      const chars = ['/characters', 'キャラ - EliteRunDB', 'キャラ'];
      same('届いている画面へは、移れる', await until(() => at(off), chars), chars);
      await off.context().setOffline(false);
      await link(off, 'バッグ').click();
      const retry = off.getByRole('button', { name: 'もう一度' });
      await off.locator('[data-late]').or(retry).waitFor();
      if (await retry.count()) await retry.click();
      await off.locator('[data-late]').waitFor();
      same('つながったあとは、描ける', true);

      const bad = await open(browser, '/', { look: { broken: true } });
      await ready(bad);
      await link(bad, 'キャラ').click();
      const wrong = ['/characters', 'キャラ - EliteRunDB', '表示できませんでした'];
      same('描けないとき：枠は残り、そう出す', await until(() => at(bad), wrong), wrong);
      same('落ちた訳が、コンソールに残る', bad.troubles.some((t) => /描けない|^Error/.test(t)));
      await bad.evaluate(() => { globalThis.look.broken = false; });
      await bad.getByRole('button', { name: 'もう一度' }).click();
      await bad.locator('[data-fine]').waitFor();
      same('「もう一度」で、描ける', await at(bad), chars);
      await bad.evaluate(() => { globalThis.look.broken = true; });
      await link(bad, 'バッグ').click();
      await bad.locator('[data-late]').waitFor(); // 待っているあいだに戻ると、前の画面は、描き直されずに、そのまま出る
      await bad.goBack();
      await until(() => at(bad), wrong);
      await link(bad, 'ホームへ').click();
      same('ほかの画面へは、移れる', await until(() => at(bad), HOME), HOME);
      same('束が届かない：ほかのエラーは無い', page.troubles.filter((t) => !/module script|Unreached|MIME|^Error$/.test(t)), []);
    },

    // 版は同じで、1度だけ届かない（電波が、一瞬とぎれた）。
    async '枠：束が、1度だけ届かない'(browser) {
      // 住所を、じかに開く（リンクを指すと、先に1度読むので、そこで届かなかった分は、画面に出ない）。
      let loads = () => 0;
      const page = await open(browser, '/bag', { before: async (p) => { loads = loadsOf(p); await p.route('**/assets/late-*.js', (route) => route.abort(), { times: 1 }); } });
      await page.locator('[data-late]').waitFor();
      same('何も押さなくても、読み込み直さずに、描ける', [(await at(page)).slice(0, 2), loads()], [['/bag', 'バッグ - EliteRunDB'], 1]);
      // 見た目の束だけが、1度届かない：見た目の無い画面を出さない。
      let asks = 0;
      const bare = await open(browser, '/account', { look: { own: true }, before: (p) => p.route('**/assets/account-*.css', (route) => (++asks === 1 ? route.abort() : route.fallback())) });
      await arrived(bare);
      same('見た目だけが届かなくても、見た目のある画面が出る', [await bare.evaluate(() => [...document.styleSheets].some((one) => one.href?.includes('/assets/account-'))), await bare.title(), asks], [true, 'アカウント - EliteRunDB', 2]);
      // 頼み直しでは直らない形：しばらくして、1度だけ、読み込み直す。`by` は、その束を読む側。そちらが届くまでの頼みは、先読みで、落ちても、読むときに頼み直す。
      for (const { what, path, look, file, by, lose, turns } of [
        { what: '画面の束が読む、その先の束', path: '/account', look: { own: true }, file: 'name-fields', by: 'account', lose: (route) => route.abort(), turns: engine() === 'webkit' ? 1 : 0 }, // WebKit は、もう取りに行かない
        { what: '載せ替えの途中に、HTML が返った束', path: '/account', look: { own: true }, file: 'account', lose: vanished, turns: engine() === 'webkit' ? 1 : 0 }, // WebKit は、覚えた HTML を使い続ける
        { what: '途中で切れて、読めない束', path: '/bag', file: 'late', lose: (route) => route.fulfill({ contentType: 'text/javascript', body: 'export const A = {' }), turns: 1 },
      ]) {
        let opens = () => 0;
        let read = by === undefined;
        let over = 0;
        const lost = new Set();
        const named = (one, name) => new URL(one.url()).pathname.startsWith(`/assets/${name}-`) && one.url().endsWith('.js');
        const broken = await open(browser, path, { look, before: async (p) => {
          opens = loadsOf(p);
          p.on('requestfinished', (one) => { read ||= named(one, by); });
          // 読み始めてから 0.3 秒と、その前の先読みを、落とす。どれを落とすかは、頼んだときに決める（答えるのは、ずっとあとになることがある）。
          p.on('request', (one) => {
            if (!named(one, file)) return;
            const first = opens() === 1;
            if (read && first) over ||= Date.now() + 300;
            if (over === 0 ? first : Date.now() < over) lost.add(one);
          });
          await p.route(`**/assets/${file}-*.js`, (route) => (lost.has(route.request()) ? lose(route) : route.fallback()));
        } });
        await arrived(broken);
        same(`${what}が、読み始めの 0.3 秒だけ届かない：何も押さなくても、描ける。読み込み直した数`, [await broken.getByRole('button', { name: 'もう一度' }).count(), opens() - 1], [0, turns]);
      }
    },

    // 出かけ始めると、Firefox と Safari は、読みかけの束を取りやめる。届かなかったと見て読み込み直すと、出かけるのを、止めてしまう。
    async '枠：束を読む途中で、よそへ出かける'(browser) {
      /**
       * times：続けて押す数。押すたびに、頼み直した束も、取りやめになる。
       * deaf：届かない合図。Safari は、よそのサイトへのリンクと、iPhone・iPad では `beforeunload` を出さず、よそのサイトへの「戻る」では、`navigate` も出さない。
       * Playwright の WebKit は、よそのサイトとの行き来で、確かめごと落ちるので、合図だけを止めて、まねる。
       */
      for (const { how, times = 1, back = false, deaf = [] } of [
        { how: 'リンク' },
        { how: 'ブラウザの戻る', back: true },
        { how: '移る知らせだけが来る、リンク', deaf: ['beforeunload'] },
        { how: '合図の来ないまま、リンクを続けて3度', times: 3, deaf: ['beforeunload', 'navigate'] },
      ]) {
        const page = await open(browser, '/', {
          before: async (p) => {
            await p.addInitScript((types) => { for (const type of types) (type === 'navigate' ? window.navigation : window)?.addEventListener(type, (event) => event.stopImmediatePropagation(), true); }, deaf);
            await p.route('**/away', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<title>よそ</title>' }));
            await p.route('**/assets/late-*.js', () => {}); // 束は、届かないまま
            await firstGoto(p, `${FRAME}/away`);
          },
        });
        await ready(page);
        const let_go = await hold(page, '**/away');
        await link(page, 'バッグ').click();
        await until(() => at(page), ['/bag', 'バッグ - EliteRunDB', null]);
        // 出かける要求の数は、数えない（Chromium は、続けて押した同じリンクを、まとめることがある）。
        let reloads = 0;
        page.on('request', (request) => { if (request.isNavigationRequest() && !request.url().endsWith('/away')) reloads++; });
        // 押すのは、先に全部、頼んでおく（Chromium では、出かけている途中のページに、台本から頼むと、着くまで返らない）。
        await page.evaluate(([b, n]) => {
          const leave = () => (b ? history.go(-2) : Object.assign(document.body.appendChild(document.createElement('a')), { href: '/away' }).click());
          for (let i = 0; i < n; i++) setTimeout(leave, i * 400);
        }, [back, times]);
        await page.waitForTimeout(1300 + times * 400); // 読み込み直すなら、もう始めている
        let_go();
        same(`${how}：行き先に着く`, await until(() => page.title().catch(() => null), 'よそ'), 'よそ');
        same(`${how}：読み込み直さない`, reloads, 0);
        if (deaf.length < 2 || engine() !== 'webkit') quiet(page, `${how}で出かける`); // 行き先を待つあいだ、「読み込めませんでした」も出さない。同じサイトの中へ出かける WebKit は、新しい要求も断るので、合図が無ければ、つながらないと見る
      }

      // 「もう一度」を押したあと、サイトを見に行くあいだに出かける。Chromium は、見に行った答えを、取りやめない：届いても、読み込み直さない。
      const page = await open(browser, '/', { before: async (p) => {
        await p.route('**/away', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: '<title>よそ</title>' }));
        await p.route('**/assets/late-*.js', (route) => route.abort());
      } });
      await ready(page);
      const site = (route) => (route.request().isNavigationRequest() ? route.fallback() : route.abort());
      await page.route(`${FRAME}/`, site);
      await link(page, 'バッグ').click();
      const again = page.getByRole('button', { name: 'もう一度' });
      await again.waitFor();
      await page.unroute(`${FRAME}/`, site);
      const [answer, arrive] = [await hold(page, `${FRAME}/`), await hold(page, '**/away')];
      const looks = page.waitForRequest(`${FRAME}/`);
      const loads = loadsOf(page);
      await again.click();
      await looks;
      await page.evaluate(() => void setTimeout(() => Object.assign(document.body.appendChild(document.createElement('a')), { href: '/away' }).click()));
      await page.waitForTimeout(300);
      answer();
      await page.waitForTimeout(700); // 読み込み直すなら、もう始めている
      arrive();
      same('「もう一度」のあと、サイトを見に行くあいだに出かける：行き先に着く。読み込み直さない', [await until(() => page.title().catch(() => null), 'よそ'), loads()], ['よそ', 1]);
    },

    async '枠：端末の側の束が届かない・枠が描けない'(browser) {
      // 開いたとき：枠は、端末の側を待たない。
      let let_go = () => {};
      const page = await open(browser, '/', { waitUntil: 'commit', before: async (p) => { let_go = await hold(p, '**/assets/device-side-*.js'); } });
      await page.getByRole('main').getByText('読み込み中').waitFor();
      same('端末の側を待つあいだも、枠は出ている', [await headShown(page), await page.title()], [56, 'EliteRunDB']);
      let_go();
      await ready(page);
      quiet(page, '端末の側');

      const bad = await open(browser, '/', { before: async (p) => { await renew(p); await p.route('**/assets/device-side-*.js', (route) => route.abort()); } });
      const failed = ['/', 'EliteRunDB', '読み込めませんでした'];
      await reloaded(bad);
      same('端末の側が届かなければ、そう出す（待ち続けない）', await until(() => at(bad), failed), failed);
      same('そのときも、枠は出ている', await headShown(bad), 56);
      await bad.unroute('**/assets/device-side-*.js');
      await bad.getByRole('button', { name: 'もう一度' }).click();
      await ready(bad);
      same('「もう一度」で、描ける', await until(() => at(bad), HOME), HOME);

      const fallen = await open(browser, '/', { before: (p) => p.addInitScript(() => Object.defineProperty(Document.prototype, 'title', { set() { throw new Error('枠が落ちた'); } })) });
      await fallen.getByRole('heading', { name: '表示できませんでした' }).waitFor();
      same('枠が描けなくても、何も無い画面にはしない', await fallen.getByRole('link', { name: '読み込み直す' }).count(), 1);
    },

    async '枠：端末の保存が使えなくなったとき'(browser) {
      const page = await open(browser);
      await ready(page);
      await until(() => page.evaluate(async () => (await indexedDB.databases()).length > 0), true);
      await page.evaluate(async () => {
        for (const { name, version } of await indexedDB.databases()) await new Promise((r) => { const ask = indexedDB.open(name, version + 100); ask.onsuccess = () => { ask.result.close(); r(); }; ask.onerror = ask.onblocked = r; });
      });
      await page.getByText('サイトが新しくなりました。このタブで書いたことは、もう保存されません。').first().waitFor();
      same('このタブの保存が使えなくなったら、知らせる', await page.getByRole('button', { name: '読み込み直す' }).count() > 0);
      // 開き直しても、保存のほうが新しい（前の版に戻したサイトなど）：開けない訳を、「保存できない」と取り違えない。
      await page.reload();
      await ready(page);
      await page.getByText('サイトが新しくなりました。このタブで書いたことは、もう保存されません。').first().waitFor();
      await page.waitForTimeout(500);
      same('保存のほうが新しいときも、そう知らせる', await page.getByText('この端末にデータを保存できません。').count(), 0);
      quiet(page, '保存');

      const wiped = await open(browser);
      await ready(wiped);
      await until(() => wiped.evaluate(async () => (await indexedDB.databases()).length > 0), true);
      await link(wiped, '記録 1').focus();
      await wiped.evaluate(async () => {
        for (const { name } of await indexedDB.databases()) await new Promise((r) => { const ask = indexedDB.deleteDatabase(name); ask.onsuccess = ask.onerror = ask.onblocked = r; });
      });
      const erased = ['/', 'EliteRunDB', 'この端末のデータを消しました'];
      same('ほかのタブで、この端末のデータを消したら、中身を外して、そう出す', [await until(() => at(wiped), erased), await wiped.locator('[data-rows]').count()], [erased, 0]);
      same('そのとき、枠は残り、焦点は、中身の面。同じ知らせを、重ねない', [await headShown(wiped), await mainFocused(wiped), await wiped.getByText('この端末のデータを消しました').count()], [56, true, 1]);
      await link(wiped, 'キャラ').click();
      await until(() => wiped.evaluate(() => location.pathname), '/characters');
      same('ほかの画面へ移っても、中身は出さない', [await until(async () => (await at(wiped))?.[2], erased[2]), await wiped.locator('[data-fine]').count()], [erased[2], 0]);
      await wiped.getByRole('main').getByRole('button', { name: '読み込み直す' }).click();
      await wiped.locator('[data-fine]').waitFor();
      same('読み込み直すと、使える', (await at(wiped))[2], 'キャラ');
      quiet(wiped, '消したあと');

      const none = await open(browser, '/', { before: (p) => p.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('使えない', 'InvalidStateError'); }; }) });
      await none.getByText('この端末にデータを保存できません。').first().waitFor();
      await ready(none);
      same('保存を開けなくても、画面は出る', await at(none), HOME);
    },

    async '枠：キーだけで使う・はみ出さない'(browser) {
      const page = await open(browser);
      await ready(page);
      const order = ['本文へ', '総合メニュー', 'EliteRunDB ホーム', '記録申請', 'ルート', '祈願', 'バッグ', 'キャラ', '記録 0'];
      const names = [];
      for (let i = 0; i < order.length; i++) {
        if (engine() === 'webkit') await page.locator('a, button').nth(i).focus(); // WebKit は、Tab でリンクを飛ばす
        else await page.keyboard.press('Tab');
        names.push(await focusedName(page));
        if (i === 0) same('本文への近道は、焦点が来たら見える', await until(async () => (await shownOf(page)) >= 1, true));
      }
      same('キーで回る順', names, order);
      await page.locator('body').evaluate(() => document.activeElement.blur());
      await page.evaluate(() => document.querySelector('a[href="#main"]').focus());
      const before = await steps(page);
      await page.keyboard.press('Enter');
      same('本文への近道：中身へ移り、住所も履歴も替えない', [await mainFocused(page), await page.evaluate(() => location.href), await steps(page)], [true, `${FRAME}/`, before]);

      for (const path of ['/', record(1), '/hunt/history', '/hunt', '/hunt/routes/7b1c2d3e4f50/edit', '/nothing', '/admin/queue', '/tsurumi/current']) {
        const all = await open(browser, path, path.startsWith('/admin') ? { api: { session: CHIEF } } : {});
        await arrived(all);
        for (const width of [320, 360, 390, 720, 768, 1024, 1440, 1920]) {
          await all.setViewportSize({ width, height: 800 });
          same(`${path} ${width}：はみ出さない`, await until(() => overflow(all), 0), 0);
        }
        // 字だけを2倍にする設定。
        await all.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        for (const width of [390, 1280]) {
          await all.setViewportSize({ width, height: 800 });
          same(`${path} ${width}：字が2倍でも、はみ出さない`, await until(() => overflow(all), 0), 0);
          const hidden = await all.locator('header').first().evaluate((el) => [...el.querySelectorAll('a, button')].filter((a) => { const r = a.getBoundingClientRect(); return r.left < -0.5 || r.right > innerWidth + 0.5 || !a.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }).map((a) => a.textContent)).catch(() => []);
          same(`${path} ${width}：字が2倍でも、ヘッダーの中が、重ならない`, hidden, []);
        }
        await all.context().close();
      }
    },
  };

  async function shoot(browser, out) {
    for (const width of [390, 768, 1440]) {
      for (const [name, path] of [['home', '/'], ['record', record(1)], ['hunt', '/hunt/history'], ['work', '/tsurumi'], ['missing', '/nothing'], ['admin', '/admin/queue']]) {
        const page = await open(browser, path, { width, height: width < 720 ? 844 : 900, ...(name === 'admin' && { api: { session: CHIEF } }) });
        await page.waitForLoadState('networkidle');
        await still(page);
        await page.screenshot({ path: join(out, `frame-${name}-${width}-${engine()}.png`) });
        if (name === 'home') {
          await menu(page).click();
          await sheet(page).waitFor();
          await still(page);
          await page.screenshot({ path: join(out, `frame-menu-${width}-${engine()}.png`) });
        }
        await page.context().close();
      }
    }
  }
  Object.assign(checks, sheetChecks({ FRAME, open, hold, serve, askAgain, answered, vanished, renew, reloaded, same, until, still, link, menu, sheet, back, steps, y, scrollTo, loadsOf, quiet, mainFocused, focusedName, healthy, engine, CHIEF }));
  Object.assign(checks, workChecks({ open, same, until, menu, sheet, closed, overflow, engine }));
  Object.assign(checks, routesChecks({ open, same, until, still, menu, sheet, overflow, engine, SOMEONE }));
  Object.assign(checks, routeEditChecks({ open, same, until, overflow }));
  Object.assign(checks, moveChecks({ FRAME, open, same, until, still, flushed, link, menu, sheet, back, y, scrollTo, ready, quiet, mainFocused, focusedName, shownOf, overflow, healthy, record, engine, CHIEF }));
  Object.assign(checks, firstChecks({ FRAME, open, serve, depart, same, until, still, link, menu, sheet, back, steps, y, scrollTo, quiet, mainFocused, focusedName, overflow, healthy, engine, NOBODY, SOMEONE, json }));
  Object.assign(checks, stopChecks({ FRAME, open, hold, serve, askAgain, answered, same, until, still, at, link, menu, sheet, steps, y, scrollTo, ready, quiet, focusedName, overflow, healthy, record, HOME, json, NOBODY, SOMEONE }));
  Object.assign(checks, enterChecks({ FRAME, open, hold, serve, askAgain, depart, vanished, renew, reloaded, loadsOf, same, until, still, at, link, menu, sheet, y, scrollTo, ready, quiet, overflow, healthy, record, json, NOBODY, engine, shutStore }));
  Object.assign(checks, accountChecks({ FRAME, open, hold, serve, askAgain, slip, same, until, still, link, menu, sheet, quiet, overflow, shownOf, healthy, json, NOBODY, engine, shutStore }));
  const admin = adminChecks({ FRAME, open, hold, serve, askAgain, slip, answered, same, until, still, at, link, quiet, overflow, healthy, json, NOBODY, engine, renew });
  Object.assign(checks, admin.checks, requestChecks({ FRAME, admin, askAgain, same, until, still, quiet, overflow, json }), catalogChecks({ admin, same, until, still, quiet, overflow, json }), recordChecks({ admin, same, until, still, quiet, overflow, y, json }));
  return { open, checks, shoot };
}
