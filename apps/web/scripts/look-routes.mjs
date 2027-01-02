// 自分のルートの一覧と、1つを見る画面（src/screens/routes/。DK-0217〜DK-0220）の確かめ。look-frame.mjs が、ほかの確かめと一緒に走らせる。
//
// 画面・枠・移動・端末の保存は本物（見本の旗 look.routes）。地図の絵だけが、作り物。
import { calm, drawn, inside, look, PHONE } from './look-map.mjs';

const LIST = '/hunt/routes';
const NARROW = { width: 390, height: 844 };
const TOUCH = { hasTouch: true, isMobile: true };

/** ページの中に置く、データを作る口（window.data）。番号は、n から決まる。 */
function tools() {
  const uuid = (n, k) => `${String(n).padStart(8, '0')}-${String(k).padStart(4, '0')}-4000-8000-000000000000`;
  const at = (x, y, map = '1', floor = null) => ({ map, floor, x, y });
  const warp = (name, ...where) => ({ kind: 'warp', warp: 'w', at: at(...where), name });
  const enemy = (plannedCount, name, ...where) => ({ kind: 'enemyGroup', at: at(...where), name, plannedCount });
  const via = (...where) => ({ kind: 'via', at: at(...where) });
  const DAY = 86_400_000;
  const START = new Date(new Date().setHours(14, 20, 0, 0) - DAY).getTime(); // きのう
  /** 区間 count 個。1つに、ワープと、敵地点 per 個（どれも5体）。 */
  const legs = (count, per = 2) => Array.from({ length: count }, (_, i) => [warp(`所${i + 1}`, (i % 10) * 200, Math.floor(i / 10) * 200), ...Array.from({ length: per }, (_, k) => enemy(5, null, (i % 10) * 200 + 40 + k * 30, Math.floor(i / 10) * 200 + 40))]).flat();
  const raw = async (table, rows) => {
    const asked = (one) => new Promise((yes, no) => { one.onsuccess = () => yes(one.result); one.onerror = () => no(one.error); });
    const db = await asked(indexedDB.open('eliterundb'));
    const all = db.transaction(table, 'readwrite');
    for (const row of rows) all.objectStore(table).put(row);
    await new Promise((yes) => { all.oncomplete = yes; });
    db.close();
  };
  const r = () => window.records;
  let ran = 0;
  window.data = {
    uuid, warp, enemy, via, legs, raw, START, DAY,
    own: (n) => uuid(n, 1).replaceAll('-', '').slice(0, 12),
    /** ルートと、今の版。n が大きいほど、前に作った。 */
    async make(n, name, stops, { version = 2, when = START - n * DAY } = {}) {
      await r().put('routeVersion', { id: uuid(n, version), route: uuid(n, 1), parent: null, createdAt: when, stops });
      await r().put('route', { id: uuid(n, 1), name, currentVersion: uuid(n, version), createdAt: when });
    },
    run: (n, totalMs, version = 2) => r().put('run', { id: uuid(n, 1000 + ++ran), date: '2026-10-01', startedAt: null, route: { route: uuid(n, 1), version: uuid(n, version) }, outcome: 'finished', source: 'entered', timing: { kind: 'total', totalMs }, kills: null, tsurumi: { cycle: null, layout: null, entered: null, fullRound: null }, team: null }),
    /** 負けた直しかけの行（draftOf(n, k, …) のもの）。 */
    lostOf: (n, k, nth, stops, at) => ({ kind: 'routeDraft', id: uuid(n, 2000 + k), value: { stops }, why: 'lost', at, whole: false, n: nth }),
    /** 指で押す（すぐ）。キーで押したのと違い、何度めかの数が付く。 */
    tap: (el) => { if (!el) throw new Error('押す物が、まだ無い'); el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })); },
    /** css の物が出たら、その場で act（出たばかりのときの押しを、機械の速さによらずに見る）。出なければ、30 秒で、そう言って落ちる（待ち続けると、節が終わらない）。 */
    whenThere: (css, act) => new Promise((yes, no) => {
      const late = setTimeout(() => { watch.disconnect(); no(new Error(`出なかった：${css}`)); }, 30_000);
      const see = () => { const el = document.querySelector(css); if (el) { watch.disconnect(); clearTimeout(late); act(el); yes(); } return el; };
      const watch = new MutationObserver(see);
      if (!see()) watch.observe(document.body, { subtree: true, childList: true });
    }),
    /** 読む口 what を、window.free() まで、答えさせない（あとから届く行を、機械の速さによらずに作る）。 */
    hold: (what) => {
      const [at, gate] = [r(), new Promise((yes) => { window.free = yes; })];
      const real = at[what].bind(at);
      at[what] = async (...all) => { await gate; return real(...all); };
    },
    draftOf: (n, k, stops, when = START) => ({ id: uuid(n, 2000 + k), origin: 'own', base: n ? { route: uuid(n, 1), version: uuid(n, 2) } : null, name: null, createdAt: when, stops }),
  };
}

/** ルートの画面の確かめで使う、道具のまとまり（直す画面の look-route-edit.mjs も使う）。 */
export function routeTools({ open, until }) {
  /** 開いて、データを書き、地図が止まるまで待つ。 */
  const start = async (browser, fill, { path = LIST, look: flags, before, ...options } = {}) => {
    const page = await open(browser, path, { width: 1280, height: 800, look: { routes: true, ...flags }, before: async (page, context) => { await context.addInitScript(tools); await before?.(page, context); }, ...options });
    await ready(page);
    if (fill) await page.evaluate(fill);
    await calm(page);
    await settled(page);
    return page;
  };
  const ready = async (page) => {
    await page.waitForFunction(() => window.records && window.data && window.sampleMap?.stage.shown().state === 'ready');
    await calm(page);
    await settled(page);
  };
  const again = async (page) => { await page.reload(); await ready(page); };
  const panel = (page) => page.locator('section[aria-labelledby]').first();
  const pane = (page) => page.locator('[data-pane]').first();
  const title = (page) => page.locator('section[aria-labelledby] h2').first();
  /** 中身が替わったすぐあとは、押しを受けない（ui/fresh.ts の FRESH）。続けて押す前に、置く。 */
  const settled = (page) => page.waitForTimeout(560);
  const shows = async (page, name) => { await until(() => title(page).textContent().catch(() => null), name); await calm(page); await settled(page); };
  const link = (page, name) => panel(page).getByRole('link', { name, exact: typeof name === 'string' });
  const press = (page, name) => page.getByRole('button', { name, exact: typeof name === 'string' });
  /** 一覧の行の、読み上げの名前。 */
  const plain = (text) => text.replace(/\d+月\d+日 \d+:\d\d/g, '時刻');
  const rows = (page) => pane(page).evaluate((el) => [...el.querySelectorAll('li > a')].map((a) => a.textContent)).then((all) => all.map(plain)).catch(() => null);
  const row = (page, name) => pane(page).getByRole('link', { name });
  const legRow = (page, n) => pane(page).getByRole('button', { name: new RegExp(`^区間${n}(：|予定)`) });
  const lineOf = (page) => inside(page, ({ route }) => route.shown().stops.length);
  const pickOf = (page) => inside(page, ({ work }) => work.shown().pick);
  const pressed = (page) => pane(page).evaluate((el) => [...el.querySelectorAll('[aria-pressed=true]')].map((one) => one.getAttribute('aria-label') ?? one.textContent));
  const pathOf = (page) => page.evaluate(() => location.pathname + location.search);
  const focused = (page) => page.evaluate(() => { const at = document.activeElement; return at.getAttribute('aria-label') ?? at.textContent; });
  /** 出ている知らせに、その文があるか。 */
  const told = (page, text) => until(async () => (await page.locator('[data-notice]').getByText(text).count()) > 0, true);
  const go = async (page, name) => { await row(page, name).first().waitFor(); await settled(page); await row(page, name).click(); await shows(page, name); };
  const hitOf = (at) => at.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); });
  return { start, ready, again, panel, pane, title, settled, shows, link, press, plain, rows, row, legRow, lineOf, pickOf, pressed, pathOf, focused, told, go, hitOf };
}

export function routesChecks({ open, same, until, still, menu, sheet, overflow, engine, SOMEONE }) {
  const { start, ready, again, panel, pane, title, settled, shows, link, press, plain, rows, row, legRow, lineOf, pickOf, pressed, pathOf, focused, told, go, hitOf } = routeTools({ open, until });
  const FEW = async () => {
    const { make, run, legs, draftOf } = window.data;
    await make(1, 'メインルート', legs(14, 3));
    await make(2, '別の回り方', legs(3));
    await make(3, '雪の山を先にして、砂漠の北を最後に回す、長い名前のルート', legs(2));
    await run(1, 1_902_100); await run(1, 1_950_000); await run(2, 3_700_000);
    await window.records.put('routeDraft', draftOf(1, 1, legs(13, 3)));
  };
  /** 同期の、ログインが切れた答え。 */
  const OUT = { ...SOMEONE, status: 401, body: JSON.stringify({ error: 'signed-out' }) };
  const LINES = ['メインルート14区間 予定 210体 · 直しかけ自己ベスト 31:4231分42秒', '別の回り方3区間 予定 30体自己ベスト 1:01:401時間1分40秒', '雪の山を先にして、砂漠の北を最後に回す、長い名前のルート2区間 予定 20体'];

  return {
    async '自分のルート：1つも無いとき'(browser) {
      for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 664, ...TOUCH }]) {
        const page = await start(browser, null, size);
        const name = `${size.width}`;
        same(`${name}：題と案内`, [await title(page).textContent(), (await pane(page).textContent()).startsWith('まだルートがありません')], ['自分のルート', true]);
        const ways = [link(page, '地図で作る'), link(page, '公開ルートから選ぶ')];
        same(`${name}：始め方が2つ。どちらも、送らずに押せる`, await Promise.all(ways.map(async (way) => [await way.getAttribute('href'), await hitOf(way), (await way.boundingBox()).height >= 44])), [['/hunt/routes/new', true, true], ['/routes', true, true]]);
        same(`${name}：地図は、そのまま`, await inside(page, ({ stage }) => stage.shown().state), 'ready');
        // 「選ぶ」は、文字だけの操作にしない（DK-0217）。
        same(`${name}：2つめも、枠のある、同じ高さ`, await ways[1].evaluate((el) => parseFloat(getComputedStyle(el).borderTopWidth) > 0 && Math.abs(el.offsetHeight - el.previousElementSibling.offsetHeight) <= 2));
        await page.evaluate(() => window.data.make(1, 'はじめのルート', window.data.legs(1)));
        same(`${name}：1つできると、一覧に替わる`, [await until(async () => (await rows(page))?.length, 1), await link(page, '新しく作る').count(), await link(page, '地図で作る').count()], [1, 1, 0]);
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      // 同期を選んであって、まだ受け取り終えていない。
      const late = async (route) => { await new Promise((yes) => setTimeout(yes, 700)); await route.abort().catch(() => {}); };
      const waiting = await start(browser, () => window.data.raw('link', [{ name: 'link', account: 'a1', phase: 'on' }]), { api: { session: SOMEONE }, before: (page) => page.route('**/api/sync**', late) });
      await again(waiting);
      same('まだ届いていないだけなら、「無い」と言わない', await until(() => pane(waiting).textContent(), 'ルートを、まだ受け取れていませんつながると、ここに出ます。'), 'ルートを、まだ受け取れていませんつながると、ここに出ます。');
      same('その間も、新しく作れる', [await link(waiting, '新しく作る').count(), await link(waiting, '地図で作る').count()], [1, 0]);
      await waiting.goto(waiting.url().replace(/routes.*/, 'routes/123412341234'));
      await ready(waiting);
      same('番号のルートも、「無い」と言い切らない', await until(() => pane(waiting).textContent(), 'このルートは、まだこの端末に届いていません'), 'このルートは、まだこの端末に届いていません');
      // 保存したが、つながらないまま。
      await waiting.evaluate(() => window.data.make(1, 'はじめのルート', window.data.legs(1)));
      let free;
      const gate = new Promise((yes) => { free = yes; });
      const held = async (route) => { await gate; await route.abort().catch(() => {}); };
      await waiting.route('**/api/sync**', held);
      await waiting.goto(waiting.url().replace(/routes.*/, 'routes/000000010001'));
      await ready(waiting);
      const told = waiting.evaluate(() => window.data.whenThere('[data-notes]', () => window.data.tap(document.querySelector('ol[aria-label=行程] > li > button'))));
      free();
      await told;
      await waiting.unroute('**/api/sync**', held);
      await settled(waiting);
      same('「まだ届いていません」が出て、行程が下がった直後は、区間の押しを受けない', await pickOf(waiting), { kind: 'whole' });
      same('つながらないあいだは、ほかの端末に、まだ届いていないと言う', await until(() => pane(waiting).locator('[data-notes]').textContent().catch(() => null), 'ほかの端末には、まだ届いていません'), 'ほかの端末には、まだ届いていません');
      // やり直すたびに、消えて出ると、下の操作が動く。やり直しを、1度またぐ。
      await waiting.evaluate(() => {
        window.gone = 0;
        new MutationObserver(() => { if (document.querySelector('[data-notes]') === null) window.gone++; }).observe(document.body, { childList: true, subtree: true });
      });
      await waiting.waitForRequest('**/api/sync**', { timeout: 60_000 });
      await waiting.waitForTimeout(1500);
      same('やり直すあいだも、その知らせは、消えない', await waiting.evaluate(() => window.gone), 0);
      await waiting.unroute('**/api/sync**', late);
      // いくつか届いたが、残りがある。
      await waiting.evaluate(async () => { for (let n = 2; n < 15; n++) await window.data.make(n, `ルート${n}`, window.data.legs(1)); });
      await link(waiting, 'ルートの一覧').click();
      await shows(waiting, '自分のルート');
      const REST = '残りのルートは、まだ受け取れていません。つながると、ここに出ます。';
      same('1つでも届いたら、残りがまだだと言う', [(await rows(waiting)).length, await until(() => waiting.getByText(REST).count(), 1)], [14, 1]);
      await waiting.getByLabel('名前で探す').fill('無い名前');
      const SO_FAR = 'いま届いている中に、「無い名前」に合うルートは、ありません';
      same('その間に探して、合う物が無ければ、届いた分の中で、と言う', await until(() => waiting.getByText(SO_FAR, { exact: true }).count(), 1), 1);
      await waiting.context().close();
      const out = await start(browser, () => window.data.raw('link', [{ name: 'link', account: 'a1', phase: 'on' }]), { api: { session: SOMEONE, sync: OUT } });
      await again(out);
      const LOGIN = 'ルートを、まだ受け取れていませんログインすると、ここに出ます。';
      same('ログインが切れて止まっているなら、そう言う', await until(() => pane(out).textContent(), LOGIN), LOGIN);
      await out.context().close();
      // 端末の保存を、開けない。
      const shut = await open(browser, LIST, { look: { routes: true }, before: (_, context) => context.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('開けない', 'InvalidStateError'); }; }) });
      const SHUT = 'ルートを読めませんでした。ページを読み込み直してください';
      same('端末の保存を読めないときは、「無い」と言わない', [(await until(() => pane(shut).textContent().catch(() => null), SHUT)), await link(shut, '地図で作る').count()], [SHUT, 0]);
      await shut.goto(shut.url().replace(/routes.*/, 'routes/000000010001'));
      same('1つの画面も', await until(() => pane(shut).textContent().catch(() => null), SHUT), SHUT);
      await shut.context().close();
    },

    async '自分のルート：一覧'(browser) {
      const page = await start(browser, FEW);
      same('行：名前・区間・予定・直しかけ・自己ベスト（あるときだけ）', await until(() => rows(page), LINES), LINES);
      same('主な操作と、控えめな操作', [await link(page, '新しく作る').getAttribute('href'), await link(page, '公開ルートを探す').getAttribute('href')], ['/hunt/routes/new', '/routes']);
      same('探す欄は、少ないあいだは無い', await page.getByLabel('名前で探す').count(), 0);
      await page.evaluate(async () => {
        const { draftOf, legs, uuid, START, DAY } = window.data;
        await window.records.put('routeDraft', draftOf(0, 9, legs(3)));
        await window.records.put('route', { id: uuid(7, 1), name: '届いていないルート', currentVersion: uuid(7, 2), createdAt: START - 20 * DAY });
      });
      const MORE = ['新しいルート（書きかけ）3区間 予定 30体 · 時刻', ...LINES, '届いていないルート中身が、まだ届いていません'];
      same('もとの無い書きかけは、頭に。中身の届いていないルートも、名前は出る', await until(() => rows(page), MORE), MORE);
      await settled(page);
      await row(page, /書きかけ/).click();
      same('書きかけは、その下書きの番号で開く', await until(() => pathOf(page), `/hunt/routes/new?draft=${'00000000200940008000000000000000'.slice(0, 12)}`), '/hunt/routes/new?draft=000000002009');
      await page.goBack();
      await shows(page, '自分のルート');

      // たくさん。
      await page.evaluate(async () => { const { make, run, legs } = window.data; const all = legs(40, 4); for (let n = 10; n < 107; n++) { await make(n, `ルート${n}`, all); await run(n, 2_000_000 + n); } });
      await until(async () => (await rows(page))?.length, 102);
      await settled(page);
      const find = page.getByLabel('名前で探す');
      await find.fill('ルート5');
      same('名前で絞る', [await until(async () => (await rows(page))?.length, 10), await pane(page).getByRole('status').textContent()], [10, '10件']);
      await settled(page); // 行が上がってきた
      await row(page, 'ルート57').click();
      await shows(page, 'ルート57');
      await page.goBack();
      await shows(page, '自分のルート');
      same('開いて戻っても、絞ったまま', [await find.inputValue(), await until(async () => (await rows(page))?.length, 10)], ['ルート5', 10]);
      await find.fill('無い名前');
      same('合う物が無い', await until(() => pane(page).textContent(), '「無い名前」に合うルートは、ありません0件'), '「無い名前」に合うルートは、ありません0件');
      await find.fill('');
      await until(async () => (await rows(page))?.length, 102);
      // 指したまま、探す字で行が消えても、ほかの所で消されても、線は残らない。
      await row(page, 'メインルート').hover();
      await until(() => lineOf(page), 56);
      await find.fill('ルート5');
      await until(async () => (await rows(page))?.length, 10);
      await title(page).hover();
      same('指していた行が、探す字で消えると、線も消える', await until(() => lineOf(page), 0), 0);
      await find.fill('');
      await until(async () => (await rows(page))?.length, 102);
      await row(page, 'ルート60').scrollIntoViewIfNeeded();
      const flow = await pane(page).evaluate((el) => Math.round(el.scrollTop));
      const seen = await look(page);
      await go(page, 'ルート60');
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      same('戻ると、流していた所と、押した行へ', [await until(async () => Math.abs((await pane(page).evaluate((el) => el.scrollTop)) - flow) < 2, true), (await until(async () => (await focused(page)).startsWith('ルート60'), true))], [true, true]);
      same('線は消え、地図は、見ていた所のまま', [await lineOf(page), seen.map], [0, (await look(page)).map]);
      // 1行だけにする（ほかに行があると、消えた所に上がってきた行の、下見が出る）。
      await find.fill('ルート57');
      await row(page, 'ルート57').hover();
      await until(() => lineOf(page), 200);
      await page.evaluate(() => window.records.remove('route', window.data.uuid(57, 1)));
      same('指していた行が、ほかの所で消されても、線が消える', [await until(() => pane(page).getByRole('status').textContent(), '0件'), await until(() => lineOf(page), 0)], ['0件', 0]);
      await find.fill('ルート5');
      await page.evaluate(async () => { for (let n = 10; n < 107; n++) await window.records.remove('route', window.data.uuid(n, 1)); });
      same('探しているあいだに、欄の要らない数まで減っても、打った字は残る', [await until(() => pane(page).getByRole('status').textContent(), '0件'), await find.inputValue()], ['0件', 'ルート5']);
      // 読めないのに、探した結果のようには言わない。
      await link(page, '新しく作る').click();
      await until(() => pathOf(page), '/hunt/routes/new');
      await page.evaluate(() => { const at = window.records; const real = at.list.bind(at); at.list = () => Promise.reject(new Error('読めない')); window.mend = () => { at.list = real; }; });
      await page.goBack();
      const BAD = 'ルートを読めませんでした。ページを読み込み直してください';
      same('読めないときは、「合うルートは、ありません」とも「0件」とも言わない', await until(() => pane(page).textContent().catch(() => null), BAD), BAD);
      await page.evaluate(() => window.mend());
      await again(page);
      await find.fill('ルート5');
      await find.fill('');
      same('消すと、欄が無くなり、残りが並ぶ', [await until(() => find.count(), 0), (await rows(page))?.length], [0, 5]);
      // 焦点のある行が、ほかの所で消された。
      await row(page, '届いていないルート').focus();
      await page.evaluate(() => window.records.remove('route', window.data.uuid(7, 1)));
      same('焦点のある行が消えたら、焦点は、題へ', [await until(async () => (await rows(page))?.length, 4), await until(() => focused(page), '自分のルート')], [4, '自分のルート']);
      same('一覧：エラーが無い', page.troubles, []);
    },

    async '自分のルート：一覧の下見'(browser) {
      const page = await start(browser, FEW);
      const before = await look(page);
      await row(page, /^メイン/).hover();
      same('指すと、そのルートの線だけ。地図は動かない', [await until(() => lineOf(page), 56), await look(page)], [56, before]);
      await row(page, /^別の/).hover();
      same('次の行へ移ると、替わる', await until(() => lineOf(page), 9), 9);
      await title(page).hover();
      same('離れると、消える', await until(() => lineOf(page), 0), 0);
      await link(page, '新しく作る').focus();
      await page.keyboard.press('Shift+Tab');
      same('キーの焦点でも、出る', [(await focused(page)).startsWith('雪の山'), await until(() => lineOf(page), 6)], [true, 6]);
      const out = page.locator('[data-out]');
      same('見えているあいだは、何も言わない', await out.count(), 0);
      await inside(page, ({ stage }) => stage.go({ spot: { x: 5000, y: 8000 }, zoom: -1 }));
      await calm(page);
      same('見えていなければ、そう言う', await until(() => out.count(), 1), 1);
      await row(page, /^メイン/).hover();
      await row(page, /^メイン/).click();
      await shows(page, 'メインルート');
      same('下見のまま押しても、全部の線と、選び', [await lineOf(page), await pickOf(page), await out.count()], [56, { kind: 'whole' }, 0]);
      await page.goBack();
      await shows(page, '自分のルート');
      same('戻ったときは、焦点の行の下見だけ', [0, 56].includes(await lineOf(page)));
      const phone = await start(browser, FEW, PHONE);
      await row(phone, /^メイン/).dispatchEvent('pointerover', { pointerType: 'touch', bubbles: true });
      await drawn(phone);
      same('指では、下見は出ない', await lineOf(phone), 0);
      same('一覧の下見：エラーが無い', [...page.troubles, ...phone.troubles], []);
    },

    async '自分のルート：1つを見る'(browser) {
      const page = await start(browser, async () => {
        const { make, run, warp, enemy, via } = window.data;
        await make(1, 'メインルート', [warp('北の入口', 0, 0), enemy(12, null, 60, 40), via(90, 60), enemy(9, '橋の下', 120, 40), warp(null, 300, 0), enemy(8, null, 360, 40), warp('深い所', 0, 0, '2'), enemy(7, null, 40, 40, '2', 'b1')]);
        await run(1, 1_902_100); await run(1, 1_950_000);
      });
      const quiet = async () => [await pickOf(page), await pathOf(page)];
      const WHOLE = [{ kind: 'whole' }, '/hunt/routes/000000010001'];
      await row(page, 'メインルート').first().waitFor();
      await settled(page);
      await page.evaluate(() => {
        const { tap, whenThere } = window.data;
        const both = Promise.all([whenThere('[data-pane] ol[aria-label=行程] button', tap), whenThere('a[href$="/edit"]', tap)]);
        tap(document.querySelector('[data-pane] li > a'));
        return both;
      });
      await shows(page, 'メインルート');
      same('一覧の行を、続けて2度押した、2度めは、出たばかりの区間にも、編集にも、当たらない', await quiet(), WHOLE);
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      const at = await row(page, 'メインルート').boundingBox();
      await page.mouse.dblclick(at.x + 60, at.y + at.height / 2);
      await shows(page, 'メインルート');
      same('マウスで2度押しても', await quiet(), WHOLE);
      const head = () => page.locator('[data-pane]').first().evaluate((el) => [...el.previousElementSibling.querySelectorAll('p')].map((p) => p.textContent));
      same('題の下の数：区間・予定・通る地図と階・走った記録', await until(async () => (await head()).length, 2) && (await head()), ['3区間 予定 36体 · 見本の地図1・見本の地図2 · 3つの階', 'この形で完走 2回 · 最速 31:4231分42秒']);
      const all = () => pane(page).evaluate((el) => [...el.querySelectorAll('ol[aria-label=行程] > li')].map((li) => li.textContent));
      same('行程：区間1つが1行', await all(), ['1区間1：北の入口予定21体敵地点ごとに 12 · 9', '2区間2予定8体', '3区間3：深い所予定7体見本の地図2']);
      same('ブラウザの題と、パンくず', [(await page.title()).startsWith('メインルート'), await page.getByRole('navigation', { name: '現在地' }).getByText('メインルート').count()], [true, 1]);
      same('主な操作は、編集だけ', await panel(page).evaluate((el) => [...el.lastElementChild.querySelectorAll(':scope > :last-child a')].map((a) => a.textContent)).catch(() => null), ['編集']);

      await legRow(page, 1).click();
      await calm(page);
      same('区間を押すと、地図の、その区間が強まり、中の敵地点が開く', [await inside(page, ({ route }) => route.shown().range), await pane(page).getByRole('list', { name: '区間1の中' }).evaluate((el) => [...el.children].map((li) => li.textContent))], [{ first: 0, last: 0 }, ['1敵地点112', '2橋の下9']]);
      await pane(page).getByRole('button', { name: /橋の下/ }).click();
      await calm(page);
      same('地点を押すと、その地点が選ばれる', await pickOf(page), { kind: 'stop', at: 3 });
      await pane(page).getByRole('button', { name: /橋の下/ }).click();
      same('もう1度押すと、その区間へ', await until(() => pickOf(page), { kind: 'legs', first: 0, last: 0 }), { kind: 'legs', first: 0, last: 0 });
      await legRow(page, 3).click({ modifiers: ['Shift'] });
      await calm(page);
      same('Shift で、範囲。続けて選んだときは、中を開かない', [await pickOf(page), (await pressed(page)).length, await pane(page).getByRole('list').count()], [{ kind: 'legs', first: 0, last: 2 }, 3, 1]);
      await legRow(page, 3).click();
      await calm(page);
      same('地図をまたぐ区間は、その地図に替わる', (await look(page)).map, '2');
      same('1つを見る：エラーが無い', page.troubles, []);
      await page.context().close();

      // 地図の上で選ぶと、行が見える所へ来る。点が多くても、同じ。
      for (const [what, count, per] of [['点200', 40, 4], ['点2,000', 400, 4]]) {
        const many = await start(browser, `window.data.make(1, '多いルート', window.data.legs(${count}, ${per}))`);
        await go(many, '多いルート');
        const spot = (count - 10) * 5 + 2; // 後ろから10番めの区間の、2つめの敵地点
        await inside(many, ({ work }, at) => work.choose({ kind: 'stop', at }, 'map'), spot);
        await calm(many);
        const chosen = pane(many).locator('[aria-pressed=true]').last();
        same(`${what}：選んだ地点の行が、見えている`, await until(() => chosen.evaluate((el) => { const [a, b] = [el.getBoundingClientRect(), el.closest('[data-pane]').getBoundingClientRect()]; return a.top >= b.top - 1 && a.bottom <= b.bottom + 1; }).catch(() => false), true), true);
        same(`${what}：その区間だけが開く`, await pane(many).getByRole('list', { name: `区間${count - 9}の中` }).count(), 1);
        same(`${what}：横に、はみ出さない`, await pane(many).evaluate((el) => el.scrollWidth - el.clientWidth), 0);
        await many.context().close();
      }
    },

    async '自分のルート：中身の無い形'(browser) {
      const page = await start(browser, async () => {
        const { make, uuid, enemy, draftOf, legs, START, DAY } = window.data;
        await make(1, '空のルート', []);
        await make(2, 'ワープ無し', [enemy(12, null, 0, 0), enemy(9, null, 40, 80)]);
        for (const [n, name] of [[3, '届いていない'], [4, '直しかけだけ']]) await window.records.put('route', { id: uuid(n, 1), name, currentVersion: uuid(n, 2), createdAt: START - n * DAY });
        await window.records.put('routeDraft', draftOf(4, 1, legs(2)));
        await make(5, '1点だけ', [enemy(3, null, 0, 0)]);
      });
      const edits = (at) => panel(at).getByRole('link', { name: /編集/ }).evaluateAll((all) => all.map((a) => [a.textContent, a.getAttribute('href').replace(/.*routes\//, '')]));
      const back = async () => { await link(page, 'ルートの一覧').click(); await shows(page, '自分のルート'); };
      await go(page, '空のルート');
      same('点0：行程が無いと言い、編集はできる', [await pane(page).textContent(), await edits(page)], ['まだ、行程がありません', [['編集', '000000010001/edit']]]);
      await back();
      await go(page, 'ワープ無し');
      same('ワープが無くても、区間1として読める', await pane(page).textContent(), '1区間1予定21体敵地点ごとに 12 · 9');
      await back();
      await go(page, '1点だけ');
      same('1点だけ', [await pane(page).textContent(), await lineOf(page)], ['1区間1予定3体', 1]);
      await back();
      await go(page, '届いていない');
      same('今の中身が届いていない：そう言い、編集は出さない。複製も出さない', [await pane(page).textContent(), await edits(page)], ['行程が、まだこの端末に届いていません', []]);
      await press(page, 'このルートの操作').click();
      same('名前を変える・消す、はできる', await page.getByRole('dialog').getByRole('button').evaluateAll((all) => all.map((b) => b.textContent)), ['名前を変える', '消す']);
      // 開いているあいだに、中身が届く：「消す」が下がって、「複製する」が、同じ所に出る。
      await settled(page);
      await page.evaluate(() => {
        const { make, legs, tap, whenThere, START, DAY } = window.data;
        const come = whenThere('[role=dialog] button + button + button[aria-describedby]', (drop) => { tap(drop.previousElementSibling); tap(drop); });
        void make(3, '届いていない', legs(1), { when: START - 3 * DAY });
        return come;
      });
      await settled(page);
      same('中身が届いた直後は、複製も、消すも、受けない', [await pathOf(page), await page.evaluate(async () => (await window.records.list('route')).length), await edits(page)], ['/hunt/routes/000000030001', 5, [['編集', '000000030001/edit']]]);
      await page.keyboard.press('Escape');
      await back();
      await go(page, '直しかけだけ');
      same('直しかけがあれば、続きからは、直せる', await edits(page), [['続きから編集', '000000040001/edit?draft=000000042001']]);
      await page.goto(page.url().replace(/routes.*/, 'routes/123412341234'));
      await ready(page);
      same('無い番号', [await until(() => pane(page).textContent(), 'このルートは、この端末にありません'), await link(page, 'ルートの一覧').count(), await press(page, 'このルートの操作').count()], ['このルートは、この端末にありません', 1, 0]);
      same('中身の無い形：エラーが無い', page.troubles, []);
    },

    async '自分のルート：見ているあいだに替わる'(browser) {
      const page = await start(browser, FEW);
      await go(page, 'メインルート');
      await legRow(page, 2).click();
      await inside(page, ({ route }) => { window.keptStops = route.shown().stops; });
      const other = await page.context().newPage();
      await other.goto(`${new URL(page.url()).origin}${LIST}`);
      await ready(other);
      await other.evaluate(() => window.records.put('route', { id: window.data.uuid(1, 1), name: '新しい名前', currentVersion: window.data.uuid(1, 2), createdAt: window.data.START - window.data.DAY }));
      same('名前が替わると、題と、ブラウザの題も', [await until(() => title(page).textContent(), '新しい名前'), await until(async () => (await page.title()).startsWith('新しい名前'), true)], ['新しい名前', true]);
      same('選びは、そのまま。線の形も、計算し直さない', [await pickOf(page), await inside(page, ({ route }) => route.shown().stops === window.keptStops)], [{ kind: 'legs', first: 1, last: 1 }, true]);
      await other.evaluate(() => window.data.make(1, '新しい名前', window.data.legs(1), { version: 3, when: window.data.START }));
      const count = () => pane(page).getByRole('list', { name: '行程', exact: true }).evaluate((el) => el.children.length).catch(() => 0);
      same('保存し直されると、行程も線も替わる。無くなった区間の選びは、外れる', [await until(count, 1), await until(() => lineOf(page), 3), await until(async () => (await pickOf(page)).kind, 'whole')], [1, 3, 'whole']);
      same('前の形で走った記録は、そう言う', await until(() => panel(page).getByText('前の形での自己ベスト').count(), 1), 1);
      // 走った記録が届くと、題の下に1行増えて、行程が下がる。
      await until(() => lineOf(page), 3);
      await settled(page);
      const arrives = (then) => page.evaluate(async (then) => {
        const legs = () => document.querySelectorAll('ol[aria-label=行程] > li > button');
        const said = () => document.body.textContent.match(/この形で完走 ?(\d+)回/)?.[1];
        const before = said();
        if (then === 'hold') legs()[0].dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        const come = new Promise((yes) => {
          const watch = new MutationObserver(() => { if (said() !== before) { watch.disconnect(); if (then === 'now') window.data.tap(legs()[0]); yes(); } });
          watch.observe(document.body, { subtree: true, childList: true, characterData: true });
        });
        void window.data.run(1, 1e6, 3);
        await come;
        if (then === 'hold') { await new Promise((yes) => { setTimeout(yes, 800); }); window.data.tap(legs()[0]); }
      }, then);
      await arrives('now');
      await settled(page);
      same('走った記録が届いた直後は、区間の押しを受けない', await pickOf(page), { kind: 'whole' });
      await arrives('hold');
      await settled(page);
      same('触れてから届いたら、長く置いていても、受けない', await pickOf(page), { kind: 'whole' });
      await press(page, 'このルートの操作').focus();
      await page.evaluate(() => window.data.hold('putAside'));
      await other.evaluate(() => window.records.remove('route', window.data.uuid(1, 1)));
      await until(() => title(page).textContent(), 'ルート');
      await settled(page);
      // ごみ箱を読むのが遅いと、「元に戻す」は、あとから、行程のあった所に出る。その場で押しても、受けない。
      await page.evaluate(() => { const { tap, whenThere } = window.data; const come = whenThere('[data-pane] [role=status] button', tap); window.free(); return come; });
      same('消されたら、そう言って、とどまる', [await until(() => pane(page).textContent(), '「新しい名前」は、消してあります元に戻す'), await pathOf(page)], ['「新しい名前」は、消してあります元に戻す', '/hunt/routes/000000010001']);
      same('焦点は、無くならない', await until(() => page.evaluate(() => document.activeElement !== document.body), true), true);
      await settled(page);
      await press(page, '元に戻す').click();
      same('その場で戻せる。焦点も残る', [await until(() => title(page).textContent(), '新しい名前'), await until(count, 1), await until(() => page.evaluate(() => document.activeElement !== document.body), true)], ['新しい名前', 1, true]);
      same('見ているあいだに替わる：エラーが無い', page.troubles, []);
    },

    async '自分のルート：名前を変える・複製・消す'(browser) {
      const page = await start(browser, FEW);
      const more = press(page, 'このルートの操作');
      const field = page.getByRole('textbox', { name: 'ルートの名前' });
      await go(page, '別の回り方');
      await more.click();
      await press(page, '名前を変える').click();
      await settled(page);
      same('名前が入っていて、選んである', [await field.inputValue(), await until(() => field.evaluate((el) => document.activeElement === el && el.selectionEnd - el.selectionStart), 5)], ['別の回り方', 5]);
      await field.fill('  ');
      await field.press('Enter');
      same('空は、直す所を言う', [await until(() => page.getByText('名前を入れてください').count(), 1), await title(page).textContent()], [1, '別の回り方']);
      await field.fill('あ'.repeat(81));
      await field.press('Enter');
      same('長すぎ', await until(() => page.getByText('80文字までにしてください').count(), 1), 1);
      await field.fill('メインルート');
      same('同じ名前は、知らせるだけ', await until(() => page.getByText('同じ名前のルートが、ほかにもあります').count(), 1), 1);
      await field.press('Enter');
      same('止めずに、変える。焦点は「…」へ', [await until(() => title(page).textContent(), 'メインルート'), await until(() => focused(page), 'このルートの操作')], ['メインルート', 'このルートの操作']);

      await settled(page);
      await more.click();
      const tall = () => page.getByRole('dialog').evaluate((el) => el.offsetHeight);
      const before = await tall();
      await press(page, '名前を変える').click();
      same('中を入れ替えても、吹き出しの大きさは、変わらない。前の操作は、選べない', [await tall(), await press(page, '消す').count()], [before, 0]);
      await settled(page);
      const quit = await press(page, 'やめる').boundingBox();
      await page.mouse.dblclick(quit.x + quit.width / 2, quit.y + quit.height / 2);
      await settled(page);
      same('「やめる」を、続けて2度押しても、「消す」に当たらない', [await title(page).textContent(), await press(page, '消す').count()], ['メインルート', 1]);
      await press(page, '名前を変える').click();
      await settled(page);
      await page.evaluate(() => {
        const { tap, whenThere } = window.data;
        tap([...document.querySelectorAll('[role=dialog] button')].find((one) => one.textContent === 'やめる'));
        return whenThere('[role=dialog] div:not([data-away]) > button[aria-describedby]', (drop) => { for (const one of drop.parentElement.querySelectorAll('button')) tap(one); });
      });
      await settled(page);
      same('出たばかりの、複製・消す・名前を変える、は、受けない', [await title(page).textContent(), await field.count(), await page.evaluate(async () => (await window.records.list('route')).length)], ['メインルート', 0, 3]);
      await press(page, '名前を変える').click();
      await settled(page);
      await press(page, 'やめる').click();
      same('やめると、焦点は、「名前を変える」へ戻る', [await until(() => focused(page), '名前を変える'), await field.count()], ['名前を変える', 0]);
      await settled(page);
      // 欄を開いているあいだに、ほかで名前が替わった。
      const named = (name) => page.evaluate(async (name) => { const at = await window.records.get('route', window.data.uuid(2, 1)); await window.records.put('route', { ...at, name }); }, name);
      await press(page, '名前を変える').click();
      await settled(page);
      await named('ほかで替えた名前');
      await until(() => title(page).textContent(), 'ほかで替えた名前');
      same('開いた欄の字は、そのまま', await field.inputValue(), 'メインルート');
      await press(page, '変える').click();
      await until(() => page.getByRole('dialog').count(), 0);
      same('直さずに「変える」を押しても、ほかで替わった名前を、戻さない', await title(page).textContent(), 'ほかで替えた名前');
      await named('メインルート');
      await until(() => title(page).textContent(), 'メインルート');
      await more.click();
      await settled(page);
      await press(page, '複製する').click();
      same('複製すると、新しいほうへ移る', [await until(() => title(page).textContent(), 'メインルートのコピー'), (await pathOf(page)) !== '/hunt/routes/000000020001', await told(page, '「メインルートのコピー」を作りました')], ['メインルートのコピー', true, true]);
      await page.goBack();
      same('戻ると、もとのルート', await until(() => pathOf(page), '/hunt/routes/000000020001'), '/hunt/routes/000000020001');
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      same('一覧に、1つ増える', (await rows(page)).length, 4);

      const entry = () => page.evaluate(() => JSON.stringify(history.state));
      const list = await entry();
      await row(page, /^雪の山/).click();
      await until(async () => (await title(page).textContent()).startsWith('雪の山'), true);
      // 履歴を戻るのが遅い機械でも、消したあとの姿が、あいだに見えない。
      await page.evaluate(() => { for (const name of ['back', 'go']) { const act = history[name].bind(history); history[name] = (...all) => void setTimeout(() => act(...all), 300); } window.flashed = false; new MutationObserver(() => { window.flashed ||= document.body.textContent.includes('消してあります'); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
      await more.click();
      await press(page, '消す').click();
      await shows(page, '自分のルート');
      same('消すと、履歴の前の一覧へ戻る。「消してあります」は、ちらつかない', [await until(async () => (await rows(page)).length, 3), await pathOf(page), (await entry()) === list, await page.evaluate(() => window.flashed)], [3, LIST, true, false]);
      const { x, y } = await row(page, /^メイン/).first().boundingBox();
      await page.mouse.move(x + 40, y + 20);
      await page.mouse.down({ clickCount: 2 });
      await page.mouse.up({ clickCount: 2 });
      await page.waitForTimeout(400);
      same('続けて2度押した、2度めが、行に当たっても、開かない', await pathOf(page), LIST);
      await menu(page).click();
      await sheet(page).getByRole('link', { name: 'ホーム', exact: true }).first().click();
      await until(() => pathOf(page), '/');
      await press(page, '元に戻す').click();
      same('ほかの画面へ移ったあとでも、戻せる', await told(page, 'を戻しました'), true);
      await page.goto(`${new URL(page.url()).origin}/hunt/routes/000000030001`);
      await ready(page);
      same('戻っている', (await until(async () => (await title(page).textContent()).startsWith('雪の山'), true)), true);
      await more.click();
      await press(page, '消す').click();
      await shows(page, '自分のルート');
      await page.goBack().catch(() => {});
      same('じかに開いて消したときは、消した物の住所を、履歴に残さない', (await pathOf(page)).includes('000000030001'), false);
      same('名前を変える・複製・消す：エラーが無い', page.troubles, []);
      await page.context().close();

      // 端末の保存が遅いあいだに、ほかへ移る／書けない。
      const slow = await start(browser, FEW);
      const act = async (name, what) => { await go(slow, name); await press(slow, 'このルートの操作').click(); await press(slow, what).click(); };
      const late = (what) => slow.evaluate((what) => { const at = window.records; const real = at[what].bind(at); at[what] = async (...all) => { await new Promise((yes) => { window.pass = yes; }); delete at[what]; return real(...all); }; }, what);
      const pass = () => slow.evaluate(() => window.pass());
      await late('together');
      await act('別の回り方', '複製する');
      await slow.evaluate(() => history.back());
      await shows(slow, '自分のルート');
      await pass();
      same('複製を待つあいだに戻ったら、あとから移らない', [await until(async () => (await rows(slow)).length, 4), await told(slow, '「別の回り方のコピー」を作りました'), await pathOf(slow)], [4, true, LIST]);
      await late('remove');
      await act('別の回り方のコピー', '消す');
      await slow.evaluate(() => history.back());
      await shows(slow, '自分のルート');
      await go(slow, 'メインルート');
      await pass();
      same('消すのを待つあいだに、ほかのルートへ移ったら、一覧へ引き戻さない', [await told(slow, '「別の回り方のコピー」を消しました'), await pathOf(slow), await title(slow).textContent()], [true, '/hunt/routes/000000010001', 'メインルート']);
      await slow.goBack();
      await shows(slow, '自分のルート');
      await slow.evaluate(() => { window.records.remove = async () => { delete window.records.remove; throw new Error('書けない'); }; });
      await act('別の回り方', '消す');
      same('消せなければ、そう言って、とどまる', [await told(slow, '消せませんでした。もう一度、押してください。'), await pathOf(slow)], [true, '/hunt/routes/000000020001']);
      await slow.evaluate(() => window.records.remove('route', window.data.uuid(2, 1)));
      same('そのあとで、ほかの所で消されれば、分かる', await until(async () => (await pane(slow).textContent()).startsWith('「別の回り方」は、消してあります'), true), true);
      same('遅い・書けない：エラーが無い', slow.troubles, []);
    },

    async '自分のルート：直しかけと、入らなかった変更'(browser) {
      const page = await start(browser, async () => {
        const { make, legs, draftOf, raw, uuid, START } = window.data;
        await make(1, 'メインルート', legs(3));
        await window.records.put('routeDraft', draftOf(1, 1, legs(4)));
        await window.records.put('routeDraft', draftOf(1, 2, legs(5), START - 3_600_000));
        const lost = (k, stops, at) => ({ kind: 'routeDraft', id: uuid(1, 2001), value: { stops }, why: 'lost', at, whole: false });
        await raw('stash', [lost(1, legs(6), START - 60_000), lost(2, legs(7), START - 120_000), { kind: 'route', id: uuid(1, 1), value: { name: '負けた名前' }, why: 'lost', at: START - 1000, whole: false }]);
        await raw('notices', [1, 2].map(() => ({ kind: 'route', id: uuid(1, 1), what: 'conflict', at: START - 1000 })));
      });
      await again(page);
      await go(page, 'メインルート');
      const notes = () => pane(page).locator('[data-notes] > li > p').allTextContents().then((all) => all.map(plain));
      const WANT = ['別の直しかけ 時刻', '入らなかった変更 時刻', 'ほかに 1つ', 'この端末で変えた名前は、ほかの端末の変更と重なって、入りませんでした。アカウントの「戻す」で、入れ替えられます。'];
      same('そばの行', await until(notes, WANT), WANT);
      same('新しい直しかけは、題の下に。主な操作は、その続き', [await panel(page).getByText(/^直しかけ \d+月\d+日 14:20捨てる$/).count(), await link(page, '続きから編集').getAttribute('href'), await link(page, 'いまの形から編集').getAttribute('href')], [1, '/hunt/routes/000000010001/edit?draft=000000012001', '/hunt/routes/000000010001/edit']);
      same('捨てられるのは、直しかけだけ。入らなかった変更を、取り消せない形で消す操作は、無い', await pane(page).locator('[data-notes]').getByRole('button').evaluateAll((all) => all.map((one) => one.textContent)), ['捨てる', '戻す', '見る', '閉じる']);
      const drafts = () => page.evaluate(async () => (await window.records.list('routeDraft')).length);
      await settled(page);
      // 「見る」を続けて押した、2度め：出たばかりの「戻す」が、同じ所に来る。
      await page.evaluate(() => {
        const { tap, whenThere } = window.data;
        tap(document.querySelector('[aria-label="入らなかった変更を、全部見る"]'));
        return whenThere('[data-notes]:not(:has([aria-label="入らなかった変更を、全部見る"]))', (list) => { for (const one of list.querySelectorAll('[aria-label$="直しかけに戻す"]')) tap(one); });
      });
      await settled(page);
      same('残りも、見られる。続けて押した分は、受けない', [await until(async () => (await notes()).length, 4), await drafts()], [4, 2]);
      await again(page);
      await until(async () => (await notes()).length, 4);
      await press(page, '入らなかった変更を、全部見る').focus();
      await page.keyboard.press('Enter');
      same('キーで見ると、焦点は、並びへ', [await until(async () => (await notes()).length, 4), await until(() => page.evaluate(() => document.activeElement.hasAttribute('data-notes')), true)], [4, true]);
      await page.keyboard.press('Enter');
      await settled(page);
      same('続けて Enter を押しても、何も起きない', [(await notes()).length, await drafts()], [4, 2]);
      // 書けない。
      const second = press(page, /^入らなかった変更（.*14:19）を、直しかけに戻す/);
      await page.evaluate(() => { window.records.together = async () => { delete window.records.together; throw new Error('書けない'); }; });
      await second.click();
      same('戻せなければ、そう言って、残す', [await told(page, '戻せませんでした。もう一度、押してください。'), (await notes()).length, await drafts()], [true, 4, 2]);
      // 書き終わる前に、ほかの行と、もう1度。
      await page.evaluate(() => window.data.hold('together'));
      await second.click();
      await press(page, /^入らなかった変更（.*14:18）を、直しかけに戻す/).click();
      await second.click({ force: true });
      await page.evaluate(() => { delete window.records.together; window.free(); });
      same('戻すと、新しい直しかけになる。いまの行程は、替わらない', [await until(() => link(page, '続きから編集').getAttribute('href').then((href) => !href.endsWith('000000012001')), true), await pane(page).getByRole('list', { name: '行程', exact: true }).evaluate((el) => el.children.length)], [true, 3]);
      await settled(page);
      same('続けて押しても、できるのは1つ。前の失敗の知らせは、下がる', [await drafts(), await until(() => page.locator('[data-notice]:not([data-leaving])').getByText('戻せませんでした').count(), 0)], [3, 0]);
      await press(page, '入らなかった変更の知らせを閉じる').click();
      same('知らせは、閉じると消える', await until(async () => (await notes()).some((text) => text.includes('ほかの端末')), false), false);
      await again(page);
      const LEFT = ['別の直しかけ 時刻', '別の直しかけ 時刻', '入らなかった変更 時刻'];
      same('開き直しても、出ない', await until(notes, LEFT), LEFT);

      // 見ているあいだに、負けた分が届く：行程が下がり、押そうとした所に、ほかの操作が来る。
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      await page.evaluate(() => { window.data.hold('putAside'); return window.data.raw('stash', [window.data.lostOf(1, 1, 50, window.data.legs(8), window.data.START)]); });
      await go(page, 'メインルート');
      const count = await drafts();
      same('まだ届いていない', (await notes()).length, 2);
      await page.evaluate(() => {
        const { tap, whenThere } = window.data;
        const come = whenThere('[aria-label="入らなかった変更を、全部見る"]', () => { for (const one of document.querySelectorAll('[data-pane] :is([aria-label$="直しかけに戻す"], ol[aria-label=行程] button)')) tap(one); });
        window.free();
        return come;
      });
      await settled(page);
      same('届いた直後は、戻す操作も、行程の区間も、受けない', [(await notes()).length, await drafts(), await pickOf(page)], [4, count, { kind: 'whole' }]);
      await legRow(page, 2).click();
      same('落ち着けば、押せる', await until(async () => (await pickOf(page)).first ?? null, 1), 1);
      same('直しかけと、入らなかった変更：エラーが無い', page.troubles, []);

      // 両方が負けた。
      await page.evaluate(async () => {
        const { raw, uuid, START } = window.data;
        await raw('stash', [{ n: 60, kind: 'route', id: uuid(1, 1), value: { name: '負けた名前', currentVersion: uuid(1, 7) }, why: 'lost', at: START, whole: false }]);
        await raw('notices', [{ n: 60, kind: 'route', id: uuid(1, 1), what: 'conflict', at: START }]);
      });
      await again(page);
      same('保存した内容と名前の、両方が入らなければ、両方を言う', await until(async () => (await notes()).some((text) => text.startsWith('この端末で保存した内容と、変えた名前は、')), true), true);
      await page.context().close();
    },

    async '自分のルート：一覧の頭の、入らなかった変更と、消されていたルート'(browser) {
      const page = await start(browser, () => window.data.raw('trash', [{ n: 1, kind: 'routeDraft', id: window.data.uuid(0, 2001), value: window.data.draftOf(0, 1, window.data.legs(2)), why: 'gone', at: window.data.START }]));
      await again(page);
      const notes = () => pane(page).locator('[data-notes] > li > p').allTextContents().then((all) => all.map(plain));
      same('ルートが1つも無くても、入らなかった変更があれば、「まだルートがありません」と言わない', [await until(notes, ['入らなかった変更 時刻']), (await pane(page).textContent()).includes('まだルートがありません'), await link(page, '新しく作る').count()], [['入らなかった変更 時刻'], false, 1]);
      await settled(page);
      await press(page, /直しかけに戻す$/).focus();
      await page.keyboard.press('Enter');
      same('戻すと、書きかけになる。並びごと消えたら、焦点は、題へ', [await until(async () => (await rows(page))?.[0], '新しいルート（書きかけ）2区間 予定 20体 · 時刻'), await until(() => focused(page), '自分のルート')], ['新しいルート（書きかけ）2区間 予定 20体 · 時刻', '自分のルート']);

      // つながらずに保存したルートが、ほかの端末で消されていた。
      const beat = () => page.evaluate(async () => {
        const { make, legs, raw, uuid, START } = window.data;
        for (const [n, name] of [[2, '乙のルート'], [3, '丙のルート']]) { await make(n, name, legs(1)); await window.records.remove('route', uuid(n, 1)); }
        const rows = (await window.records.trash()).filter(({ kind }) => kind === 'route');
        await raw('trash', rows.map((row) => ({ ...row, why: 'gone' })));
        await raw('notices', [...rows.map(({ id }) => id), uuid(8, 1)].map((id, i) => ({ n: 10 + i, kind: 'route', id, what: 'gone', at: START })));
      });
      await page.evaluate(() => window.data.make(1, 'メインルート', window.data.legs(1)));
      await settled(page);
      await go(page, 'メインルート');
      await beat();
      await again(page); // じかに書いた分は、開き直さないと、読まれない
      // 一覧を開いたあとで、同期が、消されていたと知らせる。
      await page.evaluate(() => {
        const at = window.records;
        const real = at.notices.bind(at);
        let isLate = true;
        at.notices = async () => { const all = await real(); return isLate ? [] : all; };
        window.free = () => { isLate = false; void at.discard('notices', 12); }; // ごみ箱に無い1件を消して、読み直させる
      });
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      same('まだ届いていない', [(await rows(page)).length, await pane(page).locator('[data-notes]').count()], [2, 0]);
      // 届いたら、その場で、出た物と、下がった行を、全部押す。
      await page.evaluate(() => {
        const { tap, whenThere } = window.data;
        const come = whenThere('[data-pane] [data-notes]', () => { for (const one of document.querySelectorAll('[data-pane] [data-notes] button, [data-pane] li > a')) tap(one); });
        window.free();
        return come;
      });
      await settled(page);
      const GONE = ['乙のルート', '丙のルート'].map((name) => `${name}は、ほかの端末で消してありました。元に戻すと、この端末で変えた分も戻ります。`);
      same('一覧から消えたルートを、名前で言う。届いた直後は、どの操作も受けない', [await until(async () => (await notes()).toSorted(), GONE.toSorted()), (await rows(page)).length, await pathOf(page)], [GONE.toSorted(), 2, LIST]);
      await again(page);
      await press(page, '「乙のルート」を元に戻す').click();
      same('元に戻せる', [await told(page, '「乙のルート」を戻しました'), await until(async () => (await rows(page)).some((text) => text.startsWith('乙のルート')), true), await until(notes, GONE.slice(1))], [true, true, GONE.slice(1)]);
      await settled(page);
      await page.evaluate(() => { const at = window.records; at.discard = async () => { delete at.discard; throw new Error('書けない'); }; });
      await press(page, '「丙のルート」が消された知らせを閉じる').click();
      same('閉じられなかったら、そう言って、残す', [await told(page, '閉じられませんでした。もう一度、押してください。'), await notes()], [true, GONE.slice(1)]);
      await press(page, '「丙のルート」が消された知らせを閉じる').click();
      await until(() => pane(page).locator('[data-notes]').count(), 0);
      await again(page);
      same('閉じると、開き直しても、出ない。ごみ箱には、残る', [(await rows(page)).length, await pane(page).locator('[data-notes]').count(), await page.evaluate(async () => (await window.records.trash()).filter(({ kind }) => kind === 'route').map(({ value }) => value.name))], [3, 0, ['丙のルート']]);
      same('一覧の頭：エラーが無い', page.troubles, []);

      // 消されていたルートか、入らなかった変更だけが残った端末：読むのが遅くても、「まだルートがありません」は、一度も出ない。
      for (const { what, read, says, fill } of [
        { what: '消されていたルート', read: 'notices', says: '乙のルートは、ほかの端末で消してありました', fill: async () => {
          const { make, legs, raw, uuid, START } = window.data;
          await make(2, '乙のルート', legs(1));
          await window.records.remove('route', uuid(2, 1));
          await raw('trash', (await window.records.trash()).filter(({ kind }) => kind === 'route').map((row) => ({ ...row, why: 'gone' })));
          await raw('notices', [{ n: 10, kind: 'route', id: uuid(2, 1), what: 'gone', at: START }]);
        } },
        { what: '入らなかった変更', read: 'putAside', says: '入らなかった変更', fill: () => window.data.raw('trash', [{ n: 1, kind: 'routeDraft', id: window.data.uuid(0, 2001), value: window.data.draftOf(0, 1, window.data.legs(2)), why: 'gone', at: window.data.START }]) },
      ]) {
        const only = await start(browser, fill);
        await only.addInitScript((read) => {
          let at;
          Object.defineProperty(window, 'records', { configurable: true, get: () => at, set: (real) => {
            const now = real[read].bind(real);
            real[read] = async (...all) => { await new Promise((yes) => { setTimeout(yes, 300); }); return now(...all); };
            at = real;
          } });
          window.saidBare = false;
          new MutationObserver(() => { window.saidBare ||= document.body?.textContent.includes('まだルートがありません'); }).observe(document, { subtree: true, childList: true, characterData: true });
        }, read);
        await again(only);
        await pane(only).locator('[data-notes] > li').waitFor();
        await settled(only);
        same(`${what}だけのときも、「まだルートがありません」は、出ない`, [(await pane(only).textContent()).includes(says), await only.evaluate(() => window.saidBare), only.troubles], [true, false, []]);
        await only.context().close();
      }
    },

    async '自分のルート：一覧に、続けて届く'(browser) {
      const page = await start(browser, FEW, { width: 390, height: 664, ...TOUCH });
      const point = async (name) => { const { x, y } = await row(page, name).boundingBox(); return [x + 40, y + 16]; };
      await page.evaluate(() => {
        let n = 50;
        window.coming = setInterval(() => { const k = n++; void window.data.make(k, `届いた${k}`, window.data.legs(1), { when: window.data.START - k * window.data.DAY }); }, 200);
      });
      await until(async () => (await rows(page)).length > 8, true);
      await page.touchscreen.tap(...await point('別の回り方'));
      await shows(page, '別の回り方');
      same('下に行が届き続けていても、動いていない行は、1度で開く', await title(page).textContent(), '別の回り方');
      await page.evaluate(() => clearInterval(window.coming));
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      // 板の中を送っただけでは、動いたとみない。
      await row(page, '届いた53').evaluate((el) => { el.scrollIntoView({ block: 'center' }); });
      await page.evaluate(() => new Promise((yes) => requestAnimationFrame(() => requestAnimationFrame(yes))));
      await page.touchscreen.tap(...await point('届いた53'));
      await shows(page, '届いた53');
      same('送ってすぐでも、行は開く', await title(page).textContent(), '届いた53');
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      await page.setViewportSize({ width: 844, height: 390 }); // ここでは、ページも送れる
      const grip = page.getByRole('group', { name: /板の広さ/ });
      await grip.waitFor({ state: 'detached' }); // 板が、左に移った
      await row(page, '届いた53').evaluate((el) => { el.scrollIntoView({ block: 'center' }); });
      await settled(page);
      await page.evaluate(() => new Promise((yes) => { scrollTo(0, scrollY > 40 ? 0 : 900); requestAnimationFrame(() => requestAnimationFrame(yes)); }));
      const [x, y] = await point('届いた53');
      const isThere = await row(page, '届いた53').evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y]);
      await page.touchscreen.tap(x, y);
      await shows(page, '届いた53');
      same('ページを送ってすぐでも、行は開く', [isThere, await title(page).textContent()], [true, '届いた53']);
      await page.setViewportSize({ width: 390, height: 664 });
      await grip.waitFor();
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      // 板の外（全体への知らせの帯など）が増えて、板ごと下がった瞬間。
      const pushed = await row(page, '別の回り方').evaluate((el) => {
        const was = el.getBoundingClientRect().top;
        const bar = Object.assign(document.createElement('div'), { id: 'bar' });
        bar.style.height = '60px';
        document.body.prepend(bar);
        window.data.tap(el);
        return Math.round(el.getBoundingClientRect().top - was);
      });
      await settled(page);
      same('板の外が増えて、板ごと下がった直後は、受けない', [pushed, await title(page).textContent()], [60, '自分のルート']);
      await page.evaluate(() => document.querySelector('#bar').remove());
      await settled(page);
      // 板の広さを替えたあと、滑り終わって落ち着いたら、1度めから受ける。
      for (const [how, from] of [['引っ張って縮める', 'いっぱい'], ['引っ張って広げる', '半分'], ['ボタンで広げる', '半分']]) {
        if ((await page.getByRole('group', { name: `板の広さ：${from}`, exact: true }).count()) === 0) {
          await press(page, from === '半分' ? '板をたたむ' : '板を広げる').click();
          await still(page);
          await settled(page);
        }
        if (how === 'ボタンで広げる') await press(page, '板を広げる').click();
        else {
          const { x, y, width } = await grip.boundingBox();
          await page.mouse.move(x + width / 2, y + 14);
          await page.mouse.down();
          await page.mouse.move(x + width / 2, y + 14 + (from === 'いっぱい' ? 180 : -180), { steps: 8 });
          await page.mouse.up();
        }
        await still(page);
        await settled(page);
        const here = await page.evaluate(() => {
          for (const one of document.querySelectorAll('[data-pane] li > a')) {
            const { left, top, height } = one.getBoundingClientRect();
            const spot = [left + 60, top + height / 2];
            if (document.elementFromPoint(...spot)?.closest('a') === one) return spot;
          }
          return null;
        });
        await page.touchscreen.tap(...here);
        same(`板を、${how}：落ち着いたら、行は、1度で開く`, await until(async () => (await pathOf(page)) !== LIST, true), true);
        await link(page, 'ルートの一覧').click();
        await shows(page, '自分のルート');
      }
      // 送ってあるときに、上に届いた：ブラウザが送りを合わせるので、画面の上の行は、動かない。
      await row(page, '届いた53').evaluate((el) => { el.scrollIntoView({ block: 'center' }); });
      await settled(page);
      same('上に届いても、画面の上で動いていない行は、1度で開く', await page.evaluate(async () => {
        const { tap, whenThere, make, legs, START, DAY } = window.data;
        const one = [...document.querySelectorAll('[data-pane] li > a')].find((el) => el.textContent.includes('届いた53'));
        const placeOf = () => Math.round(one.getBoundingClientRect().top);
        const before = placeOf();
        let moved = null;
        const come = whenThere('[data-pane] li > a[href$="000000890001"]', () => requestAnimationFrame(() => { moved = placeOf() - before; if (moved === 0) tap(one); }));
        void make(89, '先に届いた', legs(1), { when: START + DAY / 2 });
        await come;
        await new Promise((yes) => { requestAnimationFrame(() => requestAnimationFrame(yes)); });
        return moved;
      }), 0);
      await shows(page, '届いた53');
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      await pane(page).evaluate((el) => { el.scrollTop = 0; });
      await settled(page);
      // 指を置いたまま、行が動いて、長くたってから、別の行で離した。
      await page.evaluate(async () => {
        const [one, two] = document.querySelectorAll('[data-pane] li > a');
        one.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
        await new Promise((yes) => { setTimeout(yes, 700); });
        window.data.tap(two);
      });
      await settled(page);
      same('置いた指の下に、別の行が来ても、開かない', await pathOf(page), LIST);
      // 上に届くと、行が下がる。下がった行も、いま出た行も、受けない。
      await page.evaluate(() => {
        const { tap, whenThere, make, legs, START, DAY } = window.data;
        const come = whenThere('[data-pane] li > a[href$="000000900001"]', () => { for (const one of document.querySelectorAll('[data-pane] li > a')) tap(one); });
        void make(90, '新しく届いた', legs(1), { when: START + DAY });
        return come;
      });
      await settled(page);
      same('上に届いた直後は、どの行も受けない', [(await rows(page))[0].startsWith('新しく届いた'), await pathOf(page)], [true, LIST]);
      // キーは、場所によらない。
      await row(page, '別の回り方').focus();
      const come = page.evaluate(() => {
        const { whenThere, make, legs, START, DAY } = window.data;
        const there = whenThere('[data-pane] li > a[href$="000000910001"]', () => {});
        void make(91, 'また届いた', legs(1), { when: START + 2 * DAY });
        return there;
      });
      await come;
      await page.keyboard.press('Enter');
      await shows(page, '別の回り方');
      same('届いた直後でも、Enter なら開く', await title(page).textContent(), '別の回り方');
      // 並びの部品を描き直さずに、中にだけ出た操作（大きさも変わらない）。出てすぐは受けず、落ち着けば、1度めから受ける。
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      same('中にだけ出た操作も、出てすぐだけ、受けない', await page.evaluate(async () => {
        const got = [];
        for (const wait of [0, 700]) {
          const one = Object.assign(document.createElement('button'), { onclick: () => got.push(wait) });
          one.style.cssText = 'position:absolute';
          document.querySelector('[data-pane] li').append(one);
          await new Promise((yes) => { setTimeout(yes, wait); });
          window.data.tap(one);
          one.remove();
        }
        return got;
      }), [700]);
      same('続けて届く：エラーが無い', page.troubles, []);
      await page.context().close();
    },

    async '自分のルート：地図の名前が、あとから届く'(browser) {
      for (const size of [{ width: 1280, height: 800 }, { width: 390, height: 664, ...TOUCH }]) {
        // 7つの地図を通る。名前の束が届くまでは「7つの地図」で、届くと、名前の並びになって、1行増える。
        let free;
        const gate = new Promise((yes) => { free = yes; });
        // はじめて開くときから、止めておく（1度でも読ませると、WebKit は、覚えている束を、止める道を通さずに使う）。
        const page = await open(browser, LIST, { ...size, look: { routes: true }, before: async (one, context) => {
          await context.addInitScript(tools);
          await one.route('**/assets/map-side-*.js', async (route) => { await gate; await route.continue().catch(() => {}); });
        } });
        await page.waitForFunction(() => window.records && window.data);
        await page.evaluate(async () => {
          const { make, warp, enemy } = window.data;
          await make(1, '回る', Array.from({ length: 14 }, (_, i) => [warp(`所${i}`, i * 50, 100, String((i % 7) + 1)), enemy(5, null, i * 50 + 20, 120, String((i % 7) + 1))]).flat());
        });
        await row(page, '回る').waitFor();
        await settled(page);
        await row(page, '回る').click();
        const first = 'ol[aria-label=行程] > li > button';
        await page.locator(first).first().waitFor();
        await settled(page);
        same(`${size.width}：地図の名前が届くまでは、数だけ`, (await panel(page).textContent()).includes('7つの地図'));
        const pressed = page.evaluate((css) => new Promise((yes, no) => {
          const top = () => document.querySelector(css).getBoundingClientRect().top;
          const was = top();
          const late = setTimeout(() => { watch.disconnect(); no(new Error('行程が、下がらなかった')); }, 30_000);
          const watch = new MutationObserver(() => {
            if (Math.abs(top() - was) < 5) return;
            watch.disconnect();
            clearTimeout(late);
            window.data.tap(document.querySelector(css));
            yes(Math.round(top() - was));
          });
          watch.observe(document.body, { subtree: true, childList: true, characterData: true });
        }), first);
        free();
        const by = await pressed;
        await ready(page);
        same(`${size.width}：地図の名前が届いて、行程が下がった（${by}px）直後は、区間の押しを受けない`, [by > 5, await pickOf(page)], [true, { kind: 'whole' }]);
        await legRow(page, 1).click();
        same(`${size.width}：0.5 秒たてば、1度で選べる`, (await pickOf(page)).kind !== 'whole');
        same(`${size.width}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
    },

    async '自分のルート：長い名前'(browser) {
      const WORDS = '雪の山を先にして砂漠の北を最後に回し、さらに海の底まで行って帰ってくる、週末の夜に走るための、いちばん長い道のりのルートの、二番めの形と、三番めの形を合わせた、もの';
      for (const [width, height, most] of [[1280, 800, 3], [844, 390, 1], [390, 664, 2], [375, 553, 1], [360, 640, 2], [320, 640, 2]]) {
        const page = await start(browser, FEW, { width, height, ...(width < 1000 && TOUCH) });
        await go(page, 'メインルート');
        const more = press(page, 'このルートの操作');
        for (const count of [20, 40, 80]) {
          const name = WORDS.slice(0, count);
          const what = `${width}×${height}・${name.length}字`;
          await page.evaluate((name) => window.records.put('route', { id: window.data.uuid(1, 1), name, currentVersion: window.data.uuid(1, 2), createdAt: window.data.START }), name);
          await until(() => title(page).textContent(), name);
          await settled(page);
          // 横に倒した電話では、名前が短くても、ページを送った先に、主な操作がある。
          await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
          await still(page);
          const seen = await panel(page).evaluate((el) => {
            const [flow, box] = [el.querySelector('[data-pane]').getBoundingClientRect(), el.getBoundingClientRect()];
            const shown = (one) => { const r = one.getBoundingClientRect(); return r.top >= 0 && r.bottom <= Math.min(innerHeight, box.bottom) + 0.5 && one.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 4)); };
            return [Math.min(flow.bottom, innerHeight) - Math.max(flow.top, 0) >= 46, [...el.querySelectorAll('a[href*="/edit"]')].filter((one) => one.closest('[data-pane]') === null).map((one) => [one.textContent, shown(one)])];
          });
          same(`${what}：行程が見えて、主な操作が、全部、押せる`, seen, [true, [['続きから編集', true], ['いまの形から編集', true]]]);
          // 字のさいごの行の、まん中が、枠の外にあるか（高さだけでは、切れていなくても、少し違うブラウザがある）。
          const isCut = await title(page).evaluate(({ firstElementChild: one }) => {
            const range = document.createRange();
            range.selectNodeContents(one);
            const last = [...range.getClientRects()].reduce((a, b) => (b.top > a.top ? b : a));
            return (last.top + last.bottom) / 2 > one.getBoundingClientRect().bottom;
          });
          await more.click();
          same(`${what}：切れていれば、「…」の中で、全部読める`, await page.getByRole('dialog').getByText(name, { exact: true }).count(), isCut ? 1 : 0);
          const tall = await title(page).evaluate((el) => Math.round(el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight)));
          same(`${what}：題の行の数`, count < 80 ? tall <= most : [tall, isCut], count < 80 ? true : [most, true]);
          same(`${what}：「…」の中の操作が、画面に収まる`, await press(page, '消す').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }));
          await page.keyboard.press('Escape');
          await until(() => page.getByRole('dialog').count(), 0);
        }
        await page.evaluate(() => window.records.put('route', { id: window.data.uuid(1, 1), name: 'W'.repeat(80), currentVersion: window.data.uuid(1, 2), createdAt: window.data.START }));
        await until(() => title(page).textContent(), 'W'.repeat(80));
        await settled(page);
        same(`${width}×${height}・切れ目の無い名前：横にはみ出さない`, [await overflow(page), await page.evaluate(() => [...document.querySelectorAll('nav li')].filter((el) => el.getBoundingClientRect().right > innerWidth + 1).length)], [0, 0]);
        same(`${width}×${height}・長い名前：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
    },

    async '自分のルート：低い板・字2倍・狭い画面'(browser) {
      const sizes = [[390, 664, 16], [375, 553, 16], [360, 640, 16], [844, 390, 16], [320, 640, 16], [390, 844, 32], [1280, 800, 32]];
      for (const [width, height, size] of sizes) {
        // 字の大きさは、はじめから（開いたまま大きくすると、電話のまねをした Chromium が、広がった幅のまま残る）。
        const before = (_, context) => context.addInitScript((px) => { const grow = () => document.documentElement?.style.setProperty('font-size', `${px}px`); grow(); addEventListener('DOMContentLoaded', grow); }, size);
        const page = await start(browser, FEW, { width, height, before, ...(width < 1000 && TOUCH) });
        const name = `${width}×${height}・字${size}px`;
        const fits = async () => [await overflow(page), await panel(page).evaluate((el) => el.scrollWidth - el.clientWidth), await pane(page).evaluate((el) => el.scrollWidth - el.clientWidth)];
        same(`${name}：一覧が、横に、はみ出さない`, await fits(), [0, 0, 0]);
        await go(page, 'メインルート');
        same(`${name}：見る画面が、横に、はみ出さない`, await fits(), [0, 0, 0]);
        if (size === 16 && width < 400) same(`${name}：主な操作が、送らずに、全部見えて、押せる`, [await hitOf(link(page, '続きから編集')), await link(page, '続きから編集').evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight)], [true, true]);
        for (const to of (await page.locator('[data-open]').count()) ? ['half', 'full'] : ['side']) {
          if (to === 'full') { await panel(page).getByRole('button', { name: /広げる/ }).click(); await still(page); }
          await legRow(page, 2).scrollIntoViewIfNeeded();
          await legRow(page, 2).click();
          same(`${name}・${to}：行程が、押せる`, await until(async () => (await pickOf(page)).first ?? null, 1), 1);
          await legRow(page, 1).click();
          await until(async () => (await pickOf(page)).first ?? null, 0);
        }
        if (width < 1000) same(`${name}：押せる物は、指で押せる広さ`, await pane(page).evaluate((el) => [...el.querySelectorAll('button, a')].filter((one) => one.checkVisibility() && Math.max(one.getBoundingClientRect().height, parseFloat(getComputedStyle(one, '::after').height) || 0) < 43.5).map((one) => one.textContent)), []);
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      const forced = await start(browser, FEW, { ...NARROW, forcedColors: 'active', reducedMotion: 'reduce' });
      await go(forced, 'メインルート');
      await legRow(forced, 1).click();
      if (engine() !== 'webkit') same('色をまとめて替える設定でも、選んだ行が分かる', await legRow(forced, 1).evaluate((el) => getComputedStyle(el).outlineStyle), 'solid');
      await forced.context().close();
    },

    async '自分のルート：地図が止まっても、速く移っても'(browser) {
      const page = await start(browser, FEW);
      for (let i = 0; i < 3; i++) {
        await row(page, /^メイン/).click();
        await page.goBack();
        await row(page, /^別の/).click();
        await link(page, 'ルートの一覧').click();
      }
      await row(page, /^別の/).click();
      await shows(page, '別の回り方');
      same('速く行き来しても、さいごに押したルートの線', [await until(() => lineOf(page), 9), await pathOf(page)], [9, '/hunt/routes/000000020001']);
      await inside(page, ({ maps }) => maps.tell('stopped'));
      await drawn(page);
      await settled(page);
      await legRow(page, 3).click();
      same('地図が止まっていても、行程は読めて、選べる', [await until(async () => (await pickOf(page)).first, 2), await pane(page).getByRole('list', { name: '区間3の中' }).count()], [2, 1]);
      await link(page, 'ルートの一覧').click();
      await shows(page, '自分のルート');
      same('一覧も、使える', (await rows(page)).length, 3);
      same('地図が止まっても、速く移っても：エラーが無い', page.troubles, []);
    },
  };
}
