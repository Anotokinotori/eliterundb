// アカウントの画面（DK-0178・DK-0179）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物（見本の旗 look.own）。サーバーの答えだけが、作り物。
import { SYNC_KINDS } from '@eliterundb/sync';
import { CANCEL, Cloud, ERASE, KEEP, LINK, LIST, refusedWith, SYNC, UNLINK, WITHDRAW } from '../src/sync/fakes.ts';
import { firstGoto } from './look-goto.ts';

export function accountChecks({ FRAME, open, hold, serve, askAgain, slip, same, until, still, link, menu, sheet, quiet: noTrouble, overflow, shownOf, healthy, json, NOBODY, engine, shutStore }) {
  /** 見本の応答のヘッダーは、どの環境でも同じ行だけなので、環境ごとに決める、ゲームの画像の置き場所を、読めない。編成が、頭文字で出る。 */
  const quiet = (page, what) => noTrouble({ troubles: page.troubles.filter((text) => !text.includes('localhost:8281')) }, what);
  const NAME = { ja: 'かなで', romaji: 'Kanade' };
  const WHO = (more = {}) => json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null, name: NAME, admin: false, ...more });
  const STOPPED = json(503, { error: 'feature-stopped' });

  // ---- 作り物の、一覧と、自分の記録 ----
  const TEAM = ['10000106', '10000104', '10000107', '10000103'];
  const COSTS = { characters: { limited5: TEAM, standard5: [], other: [] }, weapons: { limited5: [], standard5: [], other: [] } };
  const SHOWS = { splits: false, route: false, tsurumi: false, artifacts: false, loadExcluded: false, description: false };
  const OFF = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
  const rules = (on = {}, mode = 'solo') => ({ kind: 'current', category: { mode, pickup: 'npui', conditions: { ...OFF, ...(mode === 'coop' && { leyline: true, anything: true }), ...on } }, tools: null, blessing: null });
  const run = (id, totalMs, { who = [id], source = null, loadExcludedMs = null, team = TEAM, of = rules() } = {}) => ({
    id, publishedAt: 1, loadExcludedMs, source, runners: who.map((one) => ({ id: one, name: one === 'me' ? NAME : { ja: one, romaji: one } })),
    summary: { rules: of, gameVersion: null, date: '2026-12-01', totalMs, video: { kind: 'link' }, team: team && team.map((character) => ({ character, constellation: 0, weapon: null })), shows: SHOWS },
  });
  const whole = (...records) => json(200, { records, costs: COSTS, after: null, next: null });
  const mine = ({ id, source, summary }, state = {}) => ({ id, revision: 1, publishedAt: 1, changedAt: 1, hidden: false, dropped: null, source, summary, ...state });
  const own = (...records) => json(200, { runner: { id: 'me', name: NAME }, records, requests: [], notices: [] });
  const DROPPED = { dropped: { at: 1, dueAt: 2, erasing: false } };
  const MINE = run('mine', 1_966_210, { who: ['me'], loadExcludedMs: 1_843_400 });
  const OTHERS = [run('a', 1_512_000), run('b', 1_602_330), run('c', 1_602_330)];

  const HOLD = 'ホームに載っている記録';
  /** 開く。関所のある形で、入っている人（ふだんの使い方）。 */
  const account = (browser, { session = WHO(), href = '/account', look, api, ...options } = {}) =>
    open(browser, href, { ...options, look: { own: true, mode: 'approval', ...look }, api: { session, 'records/own': own(mine(MINE)), 'records/shown': whole(...OTHERS, MINE), pictures: json(200, { pictures: true, map: true }), ...api } });
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  /** 自分の記録が届くまでの、仮の面。 */
  const waiting = (page) => page.locator('main [aria-busy=true]');
  const field = (page, name) => page.getByRole('textbox', { name, exact: true });
  const heading = (page) => page.getByRole('main').getByRole('heading', { level: 2 }).first();
  /** 主役の、見出しから下を、読み上げと同じに読む（見せるだけの字は、除く）。 */
  const read = (page) => page.evaluate(() => {
    const box = document.querySelector('main h2')?.parentElement?.parentElement;
    if (!box) return null;
    const copy = box.cloneNode(true);
    for (const el of copy.querySelectorAll('[aria-hidden="true"]')) el.remove();
    for (const el of copy.querySelectorAll('[role="img"]')) el.replaceWith(`[${el.getAttribute('aria-label')}]`);
    return copy.textContent.replace(/\s+/g, ' ');
  }).catch(() => null);
  const ALL_FOUR = '[Mavuika・Chasca・Citlali・Xilonen]';
  const line = (rank, name = 'Kanade', where = '400EE NPuI · Solo') => `${HOLD}${where}${rank}${ALL_FOUR}32分46秒21ロードを除くと(30分43秒40)${name}`;
  const SAMPLE = (name) => `見本[ホームでの見え方：1位 ${name}]`;
  /** いまから、読み上げに伝えた文のうち、word の入ったものを、集める。 */
  const hearing = async (page, word = '読めません') => {
    await page.evaluate(() => {
      window.heard = [];
      new MutationObserver((all) => window.heard.push(...all.flatMap(({ addedNodes }) => [...addedNodes].map((one) => one.textContent)))).observe(document.querySelector('section[aria-live]'), { childList: true });
    });
    return () => page.evaluate((of) => window.heard.filter((text) => text.includes(of)), word);
  };
  const askedFor = (page, name) => page.api.asked.filter((one) => one === name).length;
  /** 要求の本文と、だれのつもりかを、集める。 */
  const bodies = (page, name) => { const all = []; page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/${name}`) all.push({ body: r.postDataJSON(), account: r.headers()['x-account'] ?? null }); }); return all; };
  /** ほかのタブで、ログインか名前が替わったことにする。 */
  const ring = async (page, session) => { await serve(page, { session }); await page.evaluate(() => { const bell = new BroadcastChannel('erd:session'); bell.postMessage('changed'); bell.close(); }); };
  /** この種類の物が、端末の保存に入るまで待つ。画面には、書き終わる前に出るので、待たずに読み込み直すと、無かったことになる。 */
  const kept = (page, kind) => until(() => page.evaluate(async (want) => {
    const asked = (one) => new Promise((yes, no) => { one.onsuccess = () => yes(one.result); one.onerror = () => no(one.error); });
    const [{ name }] = await indexedDB.databases();
    const saves = await asked(indexedDB.open(name));
    try { return (await asked(saves.transaction('items').objectStore('items').getAllKeys())).some(([one]) => one === want); } finally { saves.close(); }
  }, kind).catch(() => false), true);
  const focused = (page) => page.evaluate(() => { const at = document.activeElement; return at.getAttribute('aria-label') ?? at.labels?.[0]?.textContent ?? at.textContent; });
  const named = (ja, romaji) => json(200, { runner: { id: 'me', name: { ja, romaji } } });
  const edit = async (page, ja, romaji) => { await button(page, '名前を変える').click(); if (ja !== undefined) await field(page, '日本語名').fill(ja); if (romaji !== undefined) await field(page, 'ローマ字').fill(romaji); };
  const texts = async (page) => [await field(page, '日本語名').inputValue(), await field(page, 'ローマ字').inputValue()];
  const cover = (page) => page.locator('[data-cover]');
  const ITEMS = ['区間タイム', 'ルート', '鶴観の配置', '聖遺物'];
  const box = (page, name) => page.getByRole('checkbox', { name, exact: true });
  const checked = (page) => Promise.all(ITEMS.map((name) => box(page, name).isChecked()));

  // ---- 同期 ----
  const UA = {
    pc: { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36' },
    phone: { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', width: 390, height: 780 },
    tablet: { userAgent: 'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/604.1', width: 820 },
  };
  /** 同期のサーバー（src/sync/fakes.ts）。いくつもの入れ物（端末）から、同じ人の写しにつなげる。down：つながらない（道なら、その道だけ）。 */
  const cloudOf = () => Object.assign(new Cloud({ now: () => Date.now() }, SYNC_KINDS), { who: { id: 'a1', admitted: true, suspended: false }, down: false });
  const device = (browser, cloud, options = {}) =>
    account(browser, {
      ...UA.pc,
      ...options,
      before: async (page, context) => {
        await context.route(/\/api\/(sync|withdrawal)/, async (route) => {
          const asked = route.request();
          const path = new URL(asked.url()).pathname;
          const answer = [true, `${asked.method()} ${path}`].includes(cloud.down) ? null : await cloud.fetch(path, { method: asked.method(), headers: asked.headers(), body: asked.postData() ?? undefined }).catch(() => null);
          await (answer === null ? route.abort() : route.fulfill({ status: answer.status, headers: Object.fromEntries(answer.headers), body: await answer.text() })).catch(() => {});
        });
        await context.addInitScript(() => {
          // 時計を進める分（ミリ秒）。said：同期の節が、これまでに見せた1行めの全部。minutes：1分ごとにすること。
          Object.assign(globalThis, { skew: 0, said: [], minutes: [] });
          const now = Date.now;
          Date.now = () => now() + globalThis.skew;
          const every = globalThis.setInterval;
          globalThis.setInterval = (act, ms, ...rest) => { if (ms === 60_000) globalThis.minutes.push(act); return every(act, ms, ...rest); };
          new MutationObserver(() => {
            const says = document.querySelector('[data-says] [role=status]');
            if (says?.checkVisibility({ visibilityProperty: true }) && globalThis.said.at(-1) !== says.textContent) globalThis.said.push(says.textContent);
          }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
        });
        await options.before?.(page, context);
      },
    });
  /** 同期の節の、いまの1行・補足・操作（時刻は「時刻」に替える）。まだ出していなければ、null。 */
  const syncing = (page) => page.evaluate(() => {
    const row = document.querySelector('[data-says]');
    if (!row?.checkVisibility({ visibilityProperty: true })) return null;
    return [...row.querySelectorAll('p, button')].map((el) => el.textContent.replace(/(\d+月\d+日 )?\d+:\d\d/g, '時刻'));
  }).catch(() => null);
  const SAFE = 'データは、この端末に残っています。';
  const alone = (here) => [`${here}のデータは、${here}だけにあります`, 'つなぐと、「かなで」（Kanade）のアカウントに写しが残り、ほかの端末でも使えます。なくしても、同じDiscordで入り直せば戻ります。', here === 'このPC' ? 'バックアップする' : `${here}をつなぐ`];
  const FINE = ['同期しています', '最後に同期：時刻'];
  const CUT = ['このPCは、同期から外れています', SAFE, 'つなぎ直す'];
  const SWITCHED = 'ほかのタブでログインが替わったので、何も変えていません。';
  const PUT_AWAY = ['このPCは、外してあります', `${SAFE}いまからの変更は、ほかの端末に届きません。`, 'もう一度つなぐ'];
  /** つないで、落ち着いた所から始める。 */
  const linked = async (browser, cloud, options) => {
    const page = await device(browser, cloud, options);
    await part(page).getByRole('button', { name: /^(バックアップする|この.*をつなぐ)$/ }).click();
    await until(() => syncing(page), FINE);
    return page;
  };
  /** 同期の節。見出しから探す：getByRole('region') で何度も探すと、Playwright の Firefox（159.0）が、節の中身が替わったときに落ちる。 */
  const part = (page) => page.locator('section', { has: page.locator('h2', { hasText: /^同期$/ }) });
  /** 替わったばかりの操作は、受けない間がある。 */
  const settled = (page) => page.waitForTimeout(600);
  /** サーバーの写しにある、公開の選び。 */
  const choices = (cloud) => cloud.stored('a1')['publishChoices/own'] ?? null;
  const where = (page) => page.evaluate(() => { const at = document.activeElement; return at.dataset.says === '' ? '1行' : at.dataset.here === '' ? 'この端末' : at.dataset.devices === '' ? '一覧' : (at.getAttribute('aria-label') ?? at.textContent); });
  const rows = (page) => part(page).getByRole('listitem').evaluateAll((all) => all.map((el) => el.textContent.replace(/\d+月\d+日 \d+:\d\d/, '時刻')));
  // ---- 戻す ----
  const RESTORE = 'section:has([data-left])';
  /** 端末の保存の名前（できるまで待つ）。Firefox は、1度見えた物を、すぐあとに「無い」と言うことがあるので、見えるまで聞く。 */
  const storeOf = async (page) => {
    let name;
    await until(async () => { name = await page.evaluate(async () => (await indexedDB.databases())[0]?.name); return name !== undefined; }, true);
    return name;
  };
  /** 端末の保存へ、じかに書く・消す（画面には知らせない。見せるには、読み込み直す）。rows：表の名前 → 足す行。gone：消す行の番号。 */
  const stored = async (page, rows, gone = {}) => page.evaluate(async ([name, adding, removing]) => {
    const asked = (one) => new Promise((yes, no) => { one.onsuccess = () => yes(one.result); one.onerror = () => no(one.error); });
    const saves = await asked(indexedDB.open(name));
    try {
      const tables = saves.transaction([...new Set([...Object.keys(adding), ...Object.keys(removing)])], 'readwrite');
      for (const [table, all] of Object.entries(adding)) for (const one of all) tables.objectStore(table).put(one);
      for (const [table, all] of Object.entries(removing)) for (const n of all) tables.objectStore(table).delete(n);
      await new Promise((yes, no) => { tables.oncomplete = yes; tables.onerror = () => no(tables.error); });
    } finally { saves.close(); }
  }, [await storeOf(page), rows, gone]);
  /** 残っている物のある端末で、開く。 */
  const leftOn = async (browser, rows, options) => {
    const page = await account(browser, { ...UA.pc, ...options });
    await stored(page, rows);
    await page.reload();
    await until(() => page.locator(RESTORE).count(), 1);
    return page;
  };
  const uuid = (i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
  const item = (kind, id, value) => ({ kind, id, value, seq: 0, own: {}, dirty: ['*'], known: false, rejected: null, over: false, pass: 0, unsent: 1, ...(value === null && { gone: 1 }) });
  const WAS = Date.parse('2026-12-01T12:00:00+09:00');
  const route = (i, name = `ルート${i}`) => ({ id: uuid(i), name, currentVersion: uuid(900), createdAt: WAS });
  const left = (kind, id, value, more) => ({ kind, id, value, at: Date.now() - 60_000, why: 'here', ...more });
  /** isFull のあいだ、端末に残せない。 */
  const FILLING = { before: (p) => p.addInitScript(() => {
    for (const name of ['put', 'add']) {
      const write = IDBObjectStore.prototype[name];
      IDBObjectStore.prototype[name] = function (...all) { if (globalThis.isFull) throw new DOMException('いっぱい', 'QuotaExceededError'); return write.apply(this, all); };
    }
  }) };
  /** 節の、2つの行（名前と、開かなくても分かること）。まだ出していなければ、null。 */
  const bins = (page) => page.evaluate(() => {
    const all = [...document.querySelectorAll('[data-left]')];
    return all.length === 0 || !all[0].checkVisibility({ visibilityProperty: true }) ? null : all.map((el) => el.querySelector('p').textContent);
  }).catch(() => null);
  const EMPTY = ['この端末のごみ箱 空です', '書き換わる前のもの ありません'];
  /** 中の1件ずつ。 */
  const lines = (page, from) => page.locator(`[data-left=${from}] li p`).evaluateAll((all) => all.map((el) => el.textContent.replace(/\d+月\d+日 \d+:\d\d/g, '時刻')));
  const show = async (page, from) => { await page.getByRole('button', { name: `${from === 'trash' ? 'この端末のごみ箱' : '書き換わる前のもの'}を見る`, exact: true }).click(); return until(async () => (await lines(page, from)).length > 0, true); };
  /** その行の、操作。 */
  const act = (page, from, at = 0) => page.locator(`[data-left=${from}] li`).nth(at).getByRole('button');
  /** 並び（list）の at 番めの行の操作を、続けて2度押す。2度めは、画面が替わった、その瞬間に、同じ所へ。前に押したことが済むまでは、押しても受けないので、押せるようになってから。 */
  const twice = (page, list, at) => page.evaluate(async ([which, n]) => {
    const row = () => document.querySelectorAll(`${which} li`)[n];
    const button = () => row()?.querySelector('button');
    const end = performance.now() + 30_000;
    const passes = async (what, wait) => { while (wait()) { if (performance.now() > end) throw new Error(`待ちきれなかった：${what}`); await new Promise(requestAnimationFrame); } };
    await passes('押せるようになる', () => button().ariaDisabled === 'true');
    const seen = row().textContent;
    button().click();
    await passes('行が替わる', () => row()?.textContent === seen);
    button()?.click();
  }, [list, at]);
  /** 保存にある、その種類の中身。 */
  const values = async (page, kind) => page.evaluate(async ([name, want]) => {
    const asked = (one) => new Promise((yes, no) => { one.onsuccess = () => yes(one.result); one.onerror = () => no(one.error); });
    const saves = await asked(indexedDB.open(name));
    try { return Object.fromEntries((await asked(saves.transaction('items').objectStore('items').getAll())).filter(({ kind: one }) => one === want).map(({ id, value }) => [id, value])); } finally { saves.close(); }
  }, [await storeOf(page), kind]);

  // ---- 離れる・消す ----
  const DAY = 86_400_000;
  /** 消える日：「1月3日（日）」。 */
  const dayOf = (at) => `${new Date(at).getMonth() + 1}月${new Date(at).getDate()}日（${'日月火水木金土'[new Date(at).getDay()]}）`;
  /** 終わりの節の、1行ずつ：名前と文・操作。 */
  const leaves = (page) => page.locator('[data-leave]').evaluateAll((all) => all.map((el) => [el.querySelector('p').textContent, el.querySelector('button')?.textContent ?? null])).catch(() => null);
  const dialog = (page) => page.getByRole('dialog');
  /** 開いている窓の中身：見出しと、中身。 */
  const asks = async (page) => { await dialog(page).waitFor(); return dialog(page).locator('dl > div').evaluateAll((all) => all.map((el) => [...el.children].map((one) => one.textContent).join('：'))); };
  /** 窓の、終わりの操作。 */
  const go = async (page, name) => { await settled(page); await dialog(page).getByRole('button', { name, exact: true }).click(); };
  /** 操作が出た、その瞬間に押す（続けて2度押した、2度めの代わり）。within：探す所。name：見えている字。本物の2度押し（dblclick）とは、
   *  いっしょに使わない：その2度のあいだに、場所の違う1度が挟まり、本物の2度めが「外を押した」になる。 */
  const pounce = (page, within, name) => page.evaluate(([where, word]) => {
    globalThis.pounced = false;
    const see = new MutationObserver(() => {
      const found = [...document.querySelectorAll(where)].flatMap((el) => [...el.querySelectorAll('button')]).find((el) => el.textContent === word);
      if (!found) return;
      see.disconnect();
      found.click();
      globalThis.pounced = true;
    });
    see.observe(document, { subtree: true, childList: true, characterData: true });
  }, [within, name]);
  const pounced = (page) => until(() => page.evaluate(() => globalThis.pounced), true);
  const DROP = 'このPCのデータを消す';
  const COPY = 'サーバーの写しを消す';
  const KEPT = 'サーバーの写しを消すのを取り消す';
  const GONE = 'この端末のデータを消しました';
  /** 消す窓の「残るもの」：写しが、いまあるか分からない・もう消える予定。 */
  const MAYBE = '残るもの：ほかの端末のデータ。サーバーの写しと、公開の記録も、まだあれば、残ります。';
  const WITHDRAWS = '消えるもの：名前・公開の記録とルート・サーバーの写し';
  const allGoes = (day) => `残るもの：ほかの端末のデータ。サーバーの写しと、公開の記録は、${day}に消える予定です。`;
  const toast = (page, text) => until(async () => (await page.locator('[data-notice]').getByText(text, { exact: true }).count()) > 0, true);

  /** 幅と、見え方の設定。large：字が2倍。 */
  const WIDTHS = [
    { what: 'PC', width: 1280 },
    { what: '320px', width: 320, height: 640 },
    { what: '字が2倍', width: 390, large: true },
    { what: '横向きのスマホ', width: 740, height: 360 },
    { what: '動きを減らす', reducedMotion: 'reduce' },
    { what: '色をまとめて替える', forcedColors: 'active' },
  ];
  /** 知らせが出たか（消えていく途中の物は、数えない）。 */
  const failure = (page, text) => until(async () => (await page.locator('[data-notice]:not([data-leaving])').getByText(text).count()) > 0, true);
  /** 出ている、失敗の知らせ。 */
  const fails = (page) => page.locator('[data-notice=fail]:not([data-leaving])').allTextContents();

  return {
    async 'アカウント：同期をつなぐ・外す・2台で使う'(browser) {
      const cloud = cloudOf();
      const pc = await device(browser, cloud);
      same('PC：この端末だけにあること・つなぐ先のアカウント・操作', await until(() => syncing(pc), alone('このPC')), alone('このPC'));
      same('開いただけでは、要求を出さない', cloud.routes(), []);
      await button(pc, 'バックアップする').dblclick();
      same('つないだ。焦点は、その行へ', [await until(() => syncing(pc), FINE), await until(() => where(pc), '1行')], [FINE, '1行']);
      const { body, meant } = cloud.calls.find(({ route }) => route === LINK);
      same('つなぐ先と、手がかりを送る。続けて押しても、1度', [cloud.count(LINK), cloud.count(UNLINK), meant, body.traits], [1, 0, 'a1', { kind: 'pc', system: 'windows', browser: 'chrome' }]);
      same('この端末の手がかりを見せる', await part(pc).getByText('PC · Windows · Chrome').count(), 1);
      await box(pc, 'ルート').click();
      same('替えたものが、サーバーの写しに届く', await until(() => choices(cloud), { route: false }), { route: false });

      const phone = await device(browser, cloud, UA.phone);
      same('スマホの言葉', await until(() => syncing(phone), alone('このスマホ')), alone('このスマホ'));
      same('スマホには、スマホをつなぐ手順を出さない', await button(phone, 'スマホをつなぐ').count(), 0);
      await button(phone, 'このスマホをつなぐ').click();
      same('もう1台に、届く', [await until(() => syncing(phone), FINE), await until(() => box(phone, 'ルート').isChecked(), false)], [FINE, false]);

      same('一覧は、開くまで読まない', cloud.count(LIST), 0);
      await button(pc, 'つないだ端末を見る').click();
      same('ほかの端末だけを見せる', await until(() => rows(pc), ['スマホ · Android · Chrome 時刻 につないだ外す']), ['スマホ · Android · Chrome 時刻 につないだ外す']);
      await part(pc).getByRole('button', { name: /^スマホ · Android · Chrome（.*）を外す$/ }).press('Enter');
      same('ほかの端末を外す。焦点は、一覧へ', [await until(() => part(pc).getByText('ほかにつないだ端末は、ありません').count(), 1), await until(() => where(pc), '一覧'), cloud.linked('a1').length], [1, '一覧', 1]);
      await box(phone, '聖遺物').click();
      const PHONE_CUT = ['このスマホは、同期から外れています', ...CUT.slice(1)];
      same('外された端末は、次に送るときに分かる。勝手には、つなぎ直さない', [await until(() => syncing(phone), PHONE_CUT), choices(cloud), cloud.linked('a1').length], [PHONE_CUT, { route: false }, 1]);
      await settled(phone);
      await button(phone, 'つなぎ直す').click();
      same('つなぎ直せば、外れていたあいだの分も届く', [await until(() => syncing(phone), FINE), await until(() => choices(cloud), { route: false, artifacts: false })], [FINE, { route: false, artifacts: false }]);
      quiet(phone, 'もう1台');

      // 自分で外す。ほかのタブも、同じになる。
      const tab = await pc.context().newPage();
      await firstGoto(tab, `${FRAME}/account`);
      same('ほかのタブも、同期している', (await until(async () => (await syncing(tab))?.[0], FINE[0])), FINE[0]);
      await pc.evaluate(() => { globalThis.said = []; });
      await button(pc, 'この端末を外す').press('Enter');
      same('外した。焦点は、続けて押しても何も起きない所へ', [await until(() => syncing(pc), PUT_AWAY), await until(() => where(pc), 'この端末'), await button(pc, 'この端末を外す').count()], [PUT_AWAY, 'この端末', 0]);
      same('外す途中で、ほかのことを言わない', await pc.evaluate(() => globalThis.said), [FINE[0], PUT_AWAY[0]]);
      same('ほかのタブも、外れる', await until(() => syncing(tab), PUT_AWAY), PUT_AWAY);
      const sent = cloud.count(SYNC);
      await box(pc, '区間タイム').click();
      await pc.waitForTimeout(3000);
      same('外したあとの変更は、送らない', [cloud.count(SYNC), choices(cloud)], [sent, { route: false, artifacts: false }]);
      await pc.reload();
      same('読み込み直しても、外したまま。覚えを読む前に、ほかのことを言わない', [await until(() => syncing(pc), PUT_AWAY), cloud.count(SYNC), await pc.evaluate(() => globalThis.said)], [PUT_AWAY, sent, [PUT_AWAY[0]]]);
      // もう1つのタブでは、つなげなかった。
      cloud.down = true;
      await button(tab, 'もう一度つなぐ').click();
      const lost = await failure(tab, 'つなげませんでした。つながりません。もう一度、押してください。');
      cloud.down = false;
      await button(pc, 'もう一度つなぐ').click();
      const ALL = { route: false, artifacts: false, splits: false };
      same('つなげば、外していたあいだの分も届く', [await until(() => syncing(pc), FINE), await until(() => choices(cloud), ALL)], [FINE, ALL]);
      same('ほかのタブも、つながる', await until(async () => (await syncing(tab))?.[0], FINE[0]), FINE[0]);
      same('そのタブの、つなげなかった知らせは、下がる', [lost, await until(() => fails(tab), [])], [true, []]);
      await tab.close();

      // 開いたままのタブ：画面を開いたら、受け取りに行く。
      await link(pc, 'ホーム').first().click();
      await until(() => syncing(pc), null);
      await box(phone, '鶴観の配置').click();
      await until(() => Object.keys(choices(cloud)).length, 4);
      await pc.evaluate(() => { globalThis.skew = 6 * 60_000; });
      await pc.goBack();
      same('画面を開いたら、ほかの端末の変更を受け取る', await until(() => checked(pc).catch(() => null), [false, false, false, false]), [false, false, false, false]);
      quiet(pc, '2台で使う');

      // 見えたまま、日をまたぐ（いつ走らせても、いまは昼：look.mjs が、時刻帯を選ぶ）。
      same('ブラウザは、この道具と同じ時刻帯で、いまは昼', await pc.evaluate(() => [new Date().getTimezoneOffset(), Math.abs(new Date().getHours() - 12) <= 1]), [new Date().getTimezoneOffset(), true]);
      const whenSynced = () => part(pc).getByText(/^最後に同期：/).textContent();
      const TODAY = /^最後に同期：\d+:\d\d$/;
      const DATED = /^最後に同期：\d+月\d+日 \d+:\d\d$/;
      const before = TODAY.test(await whenSynced());
      await pc.evaluate(() => { globalThis.skew += 26 * 3_600_000; for (const act of globalThis.minutes) act(); });
      same('日が替わったら、最後に同期した時刻に、日付を付ける', [before, await until(async () => DATED.test(await whenSynced()), true)], [true, true]);
    },

    async 'アカウント：同期の様子を言い分ける'(browser) {
      const cloud = cloudOf();
      const page = await linked(browser, cloud);
      const LEFT = 'この端末には保存済み。ほかの端末には、まだです';
      const heard = () => page.evaluate(() => [...document.querySelectorAll('section[aria-live]')].map((el) => el.textContent).join(' '));
      cloud.down = true;
      await box(page, 'ルート').click();
      const FAR = [LEFT, 'つながりません。あと1件。まもなく、もう一度試します。', 'もう一度試す'];
      same('届かない：端末には保存済みで、ほかの端末には、まだ。届いていない数', await until(() => syncing(page), FAR), FAR);
      const gate = cloud.hold(SYNC);
      cloud.down = false;
      await settled(page);
      await button(page, 'もう一度試す').click();
      const TRY = [LEFT, 'もう一度、試しています。あと1件。', 'もう一度試す'];
      same('試し直しているあいだは、押せない', [await until(() => syncing(page), TRY), await button(page, 'もう一度試す').getAttribute('aria-disabled'), (await until(async () => (await heard()).includes('もう一度、試しています'), true))], [TRY, 'true', true]);
      gate.open();
      same('届いたら、もとに戻る。焦点は、その行へ', [await until(() => syncing(page), FINE), await until(() => where(page), '1行'), choices(cloud)], [FINE, '1行', { route: false }]);
      cloud.down = true;
      await box(page, 'ルート').click();
      await until(() => syncing(page), FAR);
      await settled(page);
      await button(page, 'もう一度試す').press('Enter');
      same('また届かなければ、読み上げに、もう一度伝える', await until(async () => (await heard()).includes(LEFT), true));
      cloud.down = false;
      await button(page, 'もう一度試す').click().catch(() => {}); // 自分で試し直して、先に消えることがある
      await until(() => syncing(page), FINE);

      const STUCK = 'いま、同期できていません';
      const RETRY = 'もう一度試す';
      const poke = () => box(page, 'ルート').click();
      const refuse = (code, headers) => () => refusedWith(code, headers);
      /** @type {[string, () => Response, string[]][]} */
      const cases = [
        ['混んでいる', refuse('busy', { 'retry-after': '3600' }), [LEFT, '混んでいます。あと1件。時刻ごろ、もう一度試します。', RETRY]],
        ['進まない', refuse('bad-request'), [LEFT, 'うまく進みません。あと1件。時刻ごろ、もう一度試します。', RETRY]],
        ['ログインが切れた', refuse('signed-out'), [STUCK, `ログインを確かめられませんでした。${SAFE}`, RETRY]],
        ['入室の許可が無い', refuse('not-admitted'), [STUCK, SAFE, RETRY]],
        ['運営が、同期だけを止めている', refuse('sync-held'), ['運営が、同期を止めています', SAFE, RETRY]],
      ];
      for (const [what, answer, want] of cases) {
        cloud.answer(SYNC, answer);
        await poke();
        same(what, await until(() => syncing(page), want), want);
        await settled(page);
        await button(page, RETRY).click();
        same(`${what}：もう一度試せば、すぐ戻る`, await until(() => syncing(page), FINE), FINE);
      }

      cloud.quota = { ...cloud.quota, totalBytes: 1 };
      await box(page, '区間タイム').click(); // 前より大きくなる変更だけが、入らない
      const FULL = ['サーバーの写しが、いっぱいです', '入らなかったもの：公開する項目の選び 1件。場所を取っているもの：公開する項目の選び 1件。使わないものを消すと、送れます。'];
      same('いっぱい：入らなかったものと、場所を取っているもの', await until(() => syncing(page), FULL), FULL);
      cloud.quota = cloudOf().quota;
      await poke();
      same('空けば、戻る', await until(() => syncing(page), FINE), FINE);
      quiet(page, '同期の様子');

      cloud.answer(SYNC, () => Response.json({ status: 'reload' }));
      await poke();
      const OLD = ['この画面が古いので、同期できません', SAFE, '読み込み直す'];
      same('画面が古い', await until(() => syncing(page), OLD), OLD);
      await settled(page);
      await Promise.all([page.waitForEvent('load'), button(page, '読み込み直す').click()]);
      same('読み込み直せば、続きから', await until(() => syncing(page), FINE), FINE);

      // 順番を取り上げられたあと、並び直せず、この画面の同期だけが止まる。
      await page.evaluate(() => {
        const taken = navigator.locks.request('eliterundb:sync', { steal: true }, () => {});
        LockManager.prototype.request = () => Promise.reject(new DOMException('使えない', 'SecurityError'));
        return taken;
      });
      const STILL = ['いま、同期できていません', 'この画面では、同期が止まっています。', '読み込み直す'];
      same('この画面だけ止まったら、同期しているとは言わない', await until(() => syncing(page), STILL), STILL);
      await page.reload();
      await until(() => syncing(page), FINE);

      // 止めている機能・退会の予約・利用の停止は、サイトの今から言う。
      await serve(page, { health: healthy({ features: ['sync'] }) });
      await page.reload();
      await until(() => syncing(page), FINE);
      cloud.answer(SYNC, refuse('feature-stopped'));
      await poke();
      same('止めている', (await until(async () => (await syncing(page))?.[1].startsWith('メンテナンス中です。あと1件。'), true)), true);
      await page.context().close();

      const free = cloudOf();
      const due = Date.now() + 3 * 86_400_000;
      free.person('a1').withdrawing = { requestedAt: Date.now(), dueAt: due };
      const leaving = await device(browser, free, { session: WHO({ withdrawing: { dueAt: due } }), look: { mode: 'open' } });
      const GOING = ['退会の手続き中なので、同期していません', SAFE];
      same('退会の予約がある', [await until(() => syncing(leaving), GOING), await button(leaving, 'つないだ端末を見る').count()], [GOING, 0]);
      same('画面の頭で、消す日と、取り消し。離れる節には、写しと退会の行を出さない', [await leaving.getByText(`${dayOf(due)}に、サーバーのデータを消す予定です。それまでは、取り消せます。`).count(), (await leaves(leaving)).length], [1, 2]);
      await serve(leaving, { session: WHO() });
      await button(leaving, '退会を取り消す').click();
      same('取り消せば、いつもの形', await until(() => syncing(leaving), alone('このPC')), alone('このPC'));
      await ring(leaving, WHO({ suspended: true }));
      same('利用を止められている', await until(() => syncing(leaving), ['このアカウントでは、同期を使えません', SAFE]), ['このアカウントでは、同期を使えません', SAFE]);
      quiet(leaving, 'サイトの今から言う');
      await leaving.context().close();

      // だれでも見られる形で、ログアウトした。
      for (const isOff of [false, true]) {
        const out = await linked(browser, cloudOf(), { look: { mode: 'open' } });
        if (isOff) {
          await settled(out);
          await button(out, 'この端末を外す').click();
          await until(() => syncing(out), PUT_AWAY);
        }
        await button(out, 'ログアウト').click();
        const text = `この端末のデータは、残っています。ログインすると、${isOff ? 'もう一度つなげます' : '続きから同期します'}`;
        same(`${isOff ? '外してから' : 'つないだまま'}ログアウトしても、この端末のデータが残っていることを言う`, await until(() => out.getByText(text, { exact: true }).count(), 1), 1);
        await out.context().close();
      }

      const none = await device(browser, cloudOf(), { before: (p) => p.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('開けない', 'SecurityError'); }; }) });
      same('保存が使えなければ、そう言い、操作を出さない', [await until(() => syncing(none), ['端末の保存を使えないので、同期できません']), await part(none).getByRole('button').count()], [['端末の保存を使えないので、同期できません'], 0]);
      same('戻すの節も', await until(() => none.getByText('端末の保存を使えないので、読めません').count(), 1), 1);
      await none.context().close();
    },

    async 'アカウント：つなげないとき・途中で替わる・答えが来ない'(browser) {
      const cloud = cloudOf();
      const page = await device(browser, cloud);
      await until(() => syncing(page), alone('このPC'));
      const press = () => button(page, 'バックアップする').click();
      // 台数がいっぱい。
      const { devices, traits } = cloud.person('a1');
      for (const [i, one] of [{ kind: 'pc', system: 'mac', browser: 'safari' }, null, { kind: 'tablet', system: 'ipados', browser: null }].entries()) {
        devices.set(`d${i}`, Date.now() + i);
        if (one) traits.set(`d${i}`, one);
      }
      cloud.down = true;
      await press();
      await failure(page, 'つなげませんでした。つながりません。もう一度、押してください。');
      cloud.down = false;
      await press();
      const MANY = ['つないでいる端末が、いっぱいです', '「ほかの端末」で、使っていないものを外すと、つなげます。', 'バックアップする'];
      const THREE = ['PC · Mac · Safari', '種類の分からない端末', 'タブレット · iPadOS'].map((name) => `${name} 時刻 につないだ外す`);
      same('いっぱい：一覧が開く。前の失敗の知らせは、下がる', [await until(() => syncing(page), MANY), await until(() => rows(page), THREE), await until(() => fails(page), [])], [MANY, THREE, []]);
      cloud.down = true;
      await part(page).getByRole('button', { name: /^種類の分からない端末/ }).click();
      same('外せなければ、そう言う。行は、残る', [await failure(page, '外せませんでした。つながりません。もう一度、押してください。'), (await rows(page)).length], [true, 3]);
      cloud.down = false;
      await part(page).getByRole('button', { name: /^種類の分からない端末/ }).click();
      same('1台を外せば、つなげる形に戻る。前の失敗の知らせは、下がる', [await until(() => syncing(page), alone('このPC')), (await until(() => rows(page), [THREE[0], THREE[2]])).length, await until(() => fails(page), [])], [alone('このPC'), 2, []]);
      await settled(page);
      const waited = await hearing(page, 'お待ちください');
      await twice(page, '[data-devices]', 0);
      await settled(page);
      same('続けて2度押しても、上がってきた次の端末は、外れない。待っているとも、言わない', [await rows(page), devices.size, (await waited()).length], [[THREE[2]], 1, 1]);

      // 届かない・混んでいる。
      cloud.down = true;
      await press();
      same('届かない', await failure(page, 'つなげませんでした。つながりません。もう一度、押してください。'), true);
      cloud.down = false;
      cloud.answer(LINK, () => refusedWith('busy', { 'retry-after': '5' }));
      await press();
      same('混んでいる', await failure(page, 'つなげませんでした。いま混んでいます。少し待って、もう一度、押してください。'), true);

      // サーバーには届いて、答えだけが来ない。10秒でやめ、押し直せば、つながる。
      cloud.answer(LINK, () => { devices.set(cloud.calls.at(-1).body.device, Date.now()); return new Promise(() => {}); });
      await press();
      same('答えが来なければ、10秒で、届かなかったとする', [await failure(page, 'つなげませんでした。つながりません。もう一度、押してください。'), await syncing(page)], [true, alone('このPC')]);
      await press();
      same('押し直せば、つながる。一覧の行は、増えない。前の失敗の知らせは、下がる', [await until(() => syncing(page), FINE), devices.size, await until(() => fails(page), [])], [FINE, 2, []]);

      // 写しを消す予約。
      const due = Date.now() + 3 * 86_400_000;
      cloud.person('a1').erasing = { requestedAt: Date.now(), dueAt: due };
      await box(page, 'ルート').click();
      const ERASING = ['サーバーの写しを消す予約があります', `${dayOf(due)}に消える予定です。${SAFE}`, '取り消して、つなぐ'];
      same('写しを消す予約で外れた：その訳と、消える日', await until(() => syncing(page), ERASING), ERASING);
      await settled(page);
      cloud.answer(LINK, () => refusedWith('busy', { 'retry-after': '5' }));
      await button(page, '取り消して、つなぐ').click();
      same('取り消せて、つなぐほうだけができなければ、そう言う。もう無い予約を、言い続けない', [await failure(page, '予約は、取り消しました。つなげませんでした。いま混んでいます。少し待って、もう一度、押してください。'), await until(() => syncing(page), CUT), cloud.count(KEEP), cloud.person('a1').erasing], [true, CUT, 1, null]);
      await settled(page);
      await button(page, 'つなぎ直す').click();
      same('つなぎ直せる', [await until(() => syncing(page), FINE), cloud.count(KEEP), await until(() => choices(cloud), { route: false })], [FINE, 1, { route: false }]);
      await settled(page);
      await button(page, 'この端末を外す').click();
      same('つながったあとは、前の訳を言わない', await until(() => syncing(page), PUT_AWAY), PUT_AWAY);
      await settled(page);
      await button(page, 'もう一度つなぐ').click();
      await until(() => syncing(page), FINE);

      // 写しが消えて、つないだ端末が、1台も無い。その前に、外せなかったと言っていた。
      await settled(page);
      cloud.down = true;
      await button(page, 'この端末を外す').click();
      await failure(page, '外せませんでした。つながりません。もう一度、押してください。');
      cloud.down = false;
      devices.clear();
      await box(page, 'ルート').click();
      const EMPTY = [CUT[0], `${SAFE}いくつもの端末で使っていたときは、最後に使った端末から先に、つないでください。`, CUT[2]];
      same('1台もつながっていない。前の失敗の知らせは、下がる', [await until(() => syncing(page), EMPTY), await until(() => fails(page), [])], [EMPTY, []]);
      cloud.person('a1').erasing = { requestedAt: Date.now(), dueAt: due };
      await settled(page);
      await pounce(page, 'section:has([data-says])', '取り消して、つなぐ');
      await button(page, 'つなぎ直す').click();
      same('つなごうとして、予約が分かる', await until(() => syncing(page), ERASING), ERASING);
      // 続けて押した2度めが、替わったばかりの操作に当たらない。
      const early = await pounced(page);
      await still(page);
      same('替わったばかりの操作は、受けない', [early, cloud.count(KEEP)], [true, 1]);
      await settled(page);
      cloud.answer(LINK, () => Response.json({ linked: false }));
      await button(page, '取り消して、つなぐ').click();
      const FULL = [MANY[0], MANY[1], CUT[2]];
      same('予約を取り消したあと、つなぐほうがいっぱいなら、そう言う', [await until(() => syncing(page), FULL), cloud.person('a1').erasing], [FULL, null]);
      cloud.person('a1').erasing = { requestedAt: Date.now(), dueAt: due };
      await settled(page);
      await button(page, 'つなぎ直す').click();
      await until(() => syncing(page), ERASING);
      cloud.person('a1').erasing = null;
      await settled(page);
      cloud.answer(LINK, () => refusedWith('busy', { 'retry-after': '5' }));
      await button(page, '取り消して、つなぐ').click();
      same('予約が、もう無かったら、取り消したとは言わない', await failure(page, '予約は、もうありませんでした。つなげませんでした。いま混んでいます。少し待って、もう一度、押してください。'), true);
      cloud.person('a1').erasing = { requestedAt: Date.now(), dueAt: due };
      await settled(page);
      await button(page, 'つなぎ直す').click();
      await until(() => syncing(page), ERASING);
      cloud.person('a1').erasing = null;
      quiet(page, 'つなげないとき');

      // つなごうとしたら、ほかのタブで、別の人に替わっていた。
      cloud.who = { id: 'a2', admitted: true, suspended: false };
      await serve(page, { session: WHO({ id: 'a2', name: { ja: 'べつ', romaji: 'Betsu' } }) });
      await settled(page);
      await button(page, '取り消して、つなぐ').click();
      const OTHERS_DATA = ['このPCのデータは、前につないだ別のアカウントのものです', 'そのアカウントで入り直すと、続きから同期します。いまのアカウントで同期するには、先に、このPCのデータを消します。', DROP];
      same('何も変えず、替わったことを言い、いまの人の画面へ', [await failure(page, SWITCHED), await until(() => syncing(page), OTHERS_DATA), cloud.linked('a2')], [true, OTHERS_DATA, []]);
      await settled(page);
      same('替わったことの知らせは、いまの人の画面になっても、読むまで残る', (await fails(page)).map((one) => one.startsWith(SWITCHED)), [true]);
      await button(page, DROP).first().click();
      const OTHERS = ['消えるもの：公開する項目の選び 1件', MAYBE, '戻すには：まだ届いていない 1件は、戻せません。'];
      same('いまのアカウントで使うには、この端末のデータを消す窓を開ける。前のアカウントの写しがあるかは、分からない', await asks(page), OTHERS);
      await go(page, 'やめる');
      same('別のアカウントの物には、つなぐ操作も、外す操作も出さない', [await button(page, 'この端末を外す').count(), await button(page, 'スマホをつなぐ').count()], [0, 0]);
      const heard = askedFor(page, 'session');
      for (let i = 0; i < 4; i++) await button(page, 'つないだ端末を見る').click();
      await page.waitForTimeout(300);
      same('描き直しても、ログインの今を、聞き直し続けない', askedFor(page, 'session'), heard);
      cloud.who = { id: 'a1', admitted: true, suspended: false };
      await ring(page, WHO());
      same('もとの人で入り直せば、もとの形', await until(() => syncing(page), EMPTY), EMPTY);
      await settled(page);
      await button(page, 'つなぎ直す').click();
      same('次に押したら、替わったことの知らせは、下がる', [await until(() => syncing(page), FINE), await until(() => fails(page), [])], [FINE, []]);
      await page.context().close();

      // ほかのタブで、別の人に替わって、その人がつないだ。このタブは、まだ前の人を見せている。
      const shop = cloudOf();
      const first = await device(browser, shop);
      await until(() => syncing(first), alone('このPC'));
      shop.who = { id: 'a2', admitted: true, suspended: false };
      await serve(first, { session: WHO({ id: 'a2' }) });
      const second = await first.context().newPage();
      await firstGoto(second, `${FRAME}/account`);
      await until(() => syncing(second), alone('このPC'));
      await button(second, 'バックアップする').click();
      same('だれの物かを言う前に、ログインの今を聞き直す', [await until(() => syncing(first), FINE), (await first.evaluate(() => globalThis.said)).includes(OTHERS_DATA[0])], [FINE, false]);
      await first.context().close();
    },

    async 'アカウント：ほかの所で済んだら、できなかった知らせを下げる'(browser) {
      /** 押して、届かなかった。その知らせは、残っている。 */
      const failed = async (page, cloud, pressed, what, why = 'つながりません。') => {
        await settled(page);
        cloud.down = true;
        await (typeof pressed === 'string' ? button(page, pressed) : pressed).click();
        await failure(page, `${what}。${why}もう一度、押してください。`);
        await settled(page);
        same(`${what}：済むまでは、残る`, (await fails(page)).length, 1);
        cloud.down = false;
      };
      const cloud = cloudOf();
      const LEAVING = WHO({ withdrawing: { dueAt: Date.now() + 3 * 86_400_000 } });
      const page = await device(browser, cloud, { session: LEAVING, look: { mode: 'open' } });
      await failed(page, cloud, '退会を取り消す', '取り消せませんでした', '');
      await ring(page, WHO());
      same('ほかの所で、退会を取り消した', [await until(() => syncing(page), alone('このPC')), await until(() => fails(page), [])], [alone('このPC'), []]);
      await failed(page, cloud, 'バックアップする', 'つなげませんでした');
      await ring(page, LEAVING);
      same('ほかの所で、退会を申し込んだ：つなぐ操作は、もう無い', [await until(() => button(page, '退会を取り消す').count(), 1), await until(() => fails(page), [])], [1, []]);
      await ring(page, WHO());
      await until(() => syncing(page), alone('このPC'));
      await failed(page, cloud, 'バックアップする', 'つなげませんでした');
      await ring(page, NOBODY);
      same('ほかのタブで、ログアウトした', [await until(() => syncing(page), null), await until(() => fails(page), [])], [null, []]);
      quiet(page, 'ほかの所で済んだ');
      await page.context().close();

      // 外れていたことが、ほかの画面にいるあいだに分かる。
      const shop = cloudOf();
      const away = await linked(browser, shop);
      await failed(away, shop, 'この端末を外す', '外せませんでした');
      await link(away, 'ホーム').first().click();
      await until(() => syncing(away), null);
      same('ほかの画面へ移っても、残る', (await fails(away)).length, 1);
      shop.person('a1').devices.clear();
      await away.evaluate(() => { globalThis.skew += 6 * 60_000; window.dispatchEvent(new Event('online')); });
      same('この端末が、もう外れていた', await until(() => fails(away), []), []);
      await away.goBack();
      same('戻っても、外れていることだけを言う', [await until(async () => (await syncing(away))?.[0], CUT[0]), await fails(away)], [CUT[0], []]);
      quiet(away, 'ほかの画面で外れた');
      await away.context().close();

      // サーバーの一覧を読んだときに、もう済んでいたと分かる。
      const desk = cloudOf();
      const { devices } = desk.person('a1');
      devices.set('d0', Date.now());
      const late = await linked(browser, desk);
      const fold = () => button(late, 'つないだ端末を見る').click();
      const one = late.locator('[data-devices] li button');
      await fold();
      await until(() => one.count(), 1);
      desk.answer(UNLINK, () => { devices.delete('d0'); throw new Error('答えだけが、来ない'); });
      await one.click();
      same('ほかの端末を外せたのに、答えだけが来ない：できなかったと言い、残る', [await failure(late, '外せませんでした。つながりません。もう一度、押してください。'), await one.count()], [true, 1]);
      await fold();
      await fold();
      same('読み直して、もう無ければ、下がる', [await until(() => fails(late), []), await one.count()], [[], 0]);
      devices.set('d1', Date.now());
      await fold();
      await fold();
      await until(() => one.count(), 1);
      desk.who = { id: 'a2', admitted: true, suspended: false };
      await serve(late, { session: WHO({ id: 'a2' }) });
      await settled(late);
      await one.click();
      same('一覧の「外す」を押したら、別の人に替わっていた：何も変えず、そう言う', [await failure(late, SWITCHED), devices.has('d1')], [true, true]);
      desk.who = { id: 'a1', admitted: true, suspended: false };
      await ring(late, WHO());
      await until(() => syncing(late), FINE);
      await fold();
      await until(() => one.count(), 1);
      await settled(late);
      const told = (await fails(late)).length;
      await one.click();
      same('もとの人で入り直して、外せたら、その知らせは、下がる', [told, await until(() => fails(late), []), await until(() => devices.has('d1'), false)], [1, [], false]);
      devices.set('d2', Date.now());
      await fold();
      await fold();
      await until(() => one.count(), 1);
      devices.clear();
      desk.person('a1').erasing = { requestedAt: Date.now(), dueAt: Date.now() + 3 * 86_400_000 };
      await box(late, 'ルート').click();
      await until(async () => (await syncing(late))?.[2], '取り消して、つなぐ');
      same('外れて、読み直した。開いてある一覧も、いまに合う', await until(() => one.count(), 0), 0);
      await failed(late, desk, '取り消して、つなぐ', '取り消せませんでした');
      desk.person('a1').erasing = null;
      await fold();
      await fold();
      same('写しを消す予約を、ほかの端末で取り消した。文と操作も、いまに合う', [await until(() => fails(late), []), await until(async () => (await syncing(late))?.[2], 'つなぎ直す')], [[], 'つなぎ直す']);
      const again = async () => { desk.person('a1').erasing = { requestedAt: Date.now(), dueAt: Date.now() + 3 * DAY }; await settled(late); await button(late, 'つなぎ直す').click(); await until(async () => (await syncing(late))?.[2], '取り消して、つなぐ'); };
      await again();
      await failed(late, desk, '取り消して、つなぐ', '取り消せませんでした');
      const beside = await late.context().newPage();
      await firstGoto(beside, `${FRAME}/account`);
      await until(async () => (await syncing(beside))?.[2], '取り消して、つなぐ');
      await settled(beside);
      await button(beside, '取り消して、つなぐ').click();
      same('ほかのタブで、取り消して、つないだ', [await until(() => syncing(late), FINE), await until(() => fails(late), [])], [FINE, []]);
      await beside.close(); // 開いたままだと、外されたときに、このタブも一覧を読む。数え始めたあとに届くと、1つ多くなる

      // 画面へ戻ったら、見せている物が一覧で決まるときだけ、読み直す。続けて出入りしても、1分に1度。
      const back = () => late.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      const counts = desk.count(LIST);
      await fold(); // たたむ
      await back();
      await still(late);
      same('つながっていて、一覧も閉じているなら、読みに行かない', desk.count(LIST), counts);
      devices.clear();
      desk.person('a1').erasing = { requestedAt: Date.now(), dueAt: Date.now() + 3 * DAY };
      await box(late, 'ルート').click();
      await until(async () => (await syncing(late))?.[2], '取り消して、つなぐ');
      desk.person('a1').erasing = null;
      const seen = desk.count(LIST);
      await back();
      await back();
      same('戻ったら、ほかの端末で取り消したことが分かる。読むのは、1度', [await until(async () => (await syncing(late))?.[2], 'つなぎ直す'), desk.count(LIST)], ['つなぎ直す', seen + 1]);
      await settled(late);
      await button(late, 'つなぎ直す').click();
      await until(() => syncing(late), FINE);

      // 押したら、ログインが切れていた。
      await settled(late);
      desk.who = null;
      await serve(late, { session: NOBODY });
      await button(late, 'この端末を外す').click();
      const LOST = 'ログインが切れていたので、何も変えていません。';
      same('何も変えていないことを言い、入口で覆う', [await failure(late, LOST), await until(() => late.getByRole('heading', { name: 'ログインが切れました' }).count(), 1)], [true, 1]);
      await settled(late);
      same('その知らせは、読むまで残る', (await fails(late)).map((text) => text.startsWith(LOST)), [true]);
      quiet(late, '一覧で分かる・ログインが切れていた');
      await late.context().close();
    },

    async 'アカウント：スマホをつなぐ手順・同期の節の幅'(browser) {
      const cloud = cloudOf();
      const many = cloud.person('a1');
      for (let i = 0; i < 2; i++) many.devices.set(`d${i}`, Date.now());
      many.traits.set('d0', { kind: 'pc', system: 'windows', browser: 'other' });
      for (const { what, large = false, ...options } of WIDTHS) {
        cloud.limit = 9;
        const page = await device(browser, cloud, options);
        if (large) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await until(() => syncing(page), alone('このPC'));
        const guide = button(page, 'スマホをつなぐ');
        await guide.press('Enter');
        await button(page, 'つないだ端末を見る').click();
        await until(async () => (await rows(page)).some((text) => text.includes('そのほかのブラウザ')) || (await part(page).innerText()), true);
        same(`${what}：開いたことが、読み上げで分かる`, await guide.getAttribute('aria-expanded'), 'true');
        const steps = await part(page).locator('ol > li').allTextContents();
        same(`${what}：つないでいないPCには、先にPCをつなぐことを言う。住所は、鍵も番号も無い`, steps, ['先に、このPCをつなぐ', `スマホで、QRコードを読んで開く${new URL(FRAME).host}/account`, 'このPCと同じDiscordでログインする', '「このスマホをつなぐ」を押す']);
        await still(page);
        same(`${what}：横に、はみ出さない`, await until(() => overflow(page), 0), 0);
        const odd = await page.evaluate(() => {
          const shown = [...document.querySelectorAll('main button, main p, main li, main svg[role=img]')].filter((el) => el.checkVisibility());
          return {
            small: shown.filter((el) => el.matches('button') && el.getBoundingClientRect().height < 34).map((el) => el.textContent),
            cut: shown.filter((el) => el.matches('p, button, li') && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent),
            qr: shown.filter((el) => el.matches('svg')).map((el) => [Math.round(el.getBoundingClientRect().width) >= 160, getComputedStyle(el).fill, getComputedStyle(el).backgroundColor]),
          };
        });
        same(`${what}：押せる物は低くならず、字は切れず、QRは、白地に黒`, odd, { small: [], cut: [], qr: [[true, 'rgb(17, 17, 22)', 'rgb(255, 255, 255)']] });
        await guide.press('Enter');
        same(`${what}：たためる`, [await guide.getAttribute('aria-expanded'), await part(page).locator('ol').count()], ['false', 0]);
        quiet(page, `同期の節 ${what}`);
        await page.context().close();
      }
      const tablet = await device(browser, cloudOf(), UA.tablet);
      same('タブレットの言葉', await until(() => syncing(tablet), alone('このタブレット')), alone('このタブレット'));
      await tablet.context().close();

      const page = await device(browser, cloudOf());
      page.api.pictures = json(200, { pictures: true, map: true });
      await page.route('**/api/sync/devices', (route) => route.fulfill(STOPPED));
      await button(page, 'つないだ端末を見る').click();
      same('一覧を、止めている', await until(() => part(page).getByText(/^つないだ端末の一覧は、/).count(), 1), 1);
      await button(page, 'つないだ端末を見る').click();
      await page.unroute('**/api/sync/devices');
      await page.route('**/api/sync/devices', (route) => route.abort());
      await button(page, 'つないだ端末を見る').click();
      same('一覧が、届かない', await until(() => part(page).getByText('つないだ端末を、いま読めません').count(), 1), 1);
      await page.unroute('**/api/sync/devices');
      await part(page).getByRole('button', { name: 'もう一度', exact: true }).click();
      same('読み直せる', await until(() => part(page).getByText('ほかにつないだ端末は、ありません').count(), 1), 1);
      quiet(page, '一覧を読めない');
      await page.context().close();
    },

    async 'アカウント：この端末のデータを消す'(browser) {
      const NEVER = 'このPCのデータ作ったものも、ごみ箱も、全部消えます。ほかに写しが無いので、戻せません。';
      const NONE = 'このPCのデータまだ、何もありません';
      const SAVED = 'このPCのデータ作ったものも、ごみ箱も、全部消えます。サーバーの写しは、消しません。';
      const mineRow = async (page) => (await leaves(page))?.[1];
      const kinds = async (page) => Object.keys(await values(page, 'route')).length;
      // つないだことが無い。
      const page = await device(browser, cloudOf(), { look: { mode: 'open' } });
      same('何も無ければ、操作を出さない', await until(() => mineRow(page), [NONE, null]), [NONE, null]);
      await stored(page, { items: [1, 2].map((i) => item('route', uuid(i), route(i))), trash: [left('route', uuid(3), route(3))] });
      await page.reload();
      same('ほかに写しが無いので、戻せないこと', await until(() => mineRow(page), [NEVER, '消す']), [NEVER, '消す']);
      await button(page, DROP).dblclick();
      const FIRST = ['消えるもの：ルート 2件・ごみ箱 1件', '残るもの：公開の記録だけ', '戻すには：ほかに写しが無いので、戻せません。'];
      same('押す前に、数と、残るもの', await asks(page), FIRST);
      await settled(page);
      same('続けて2度押しても、消えない', [await dialog(page).count(), await kinds(page)], [1, 2]);
      await page.keyboard.press('Escape');
      same('閉じたら、押した所へ、焦点が戻る', [await until(() => dialog(page).count(), 0), await until(() => where(page), DROP), await kinds(page)], [0, DROP, 2]);
      await settled(page);
      await button(page, DROP).click();
      await asks(page);
      await Promise.all([page.waitForEvent('load'), go(page, DROP)]);
      same('消えて、開き直す。1度だけ、言う', [await toast(page, GONE), await until(() => mineRow(page), [NONE, null]), await until(() => syncing(page), alone('このPC'))], [true, [NONE, null], alone('このPC')]);
      await page.reload();
      await until(() => syncing(page), alone('このPC'));
      same('2度めは、言わない', await page.locator('[data-notice]').count(), 0);
      quiet(page, 'つないだことが無い');

      // ログインしていなくても。
      await stored(page, { items: [item('route', uuid(1), route(1))] });
      await serve(page, { session: NOBODY });
      await page.reload();
      await pounce(page, 'dialog, [role=dialog]', DROP);
      await button(page, DROP).click();
      same('ログインしていなくても、消せる。窓が出たすぐあとの押しは、受けない', [(await asks(page))[0], await pounced(page), await dialog(page).getByRole('button', { name: DROP }).getAttribute('aria-disabled')], ['消えるもの：ルート 1件', true, null]);
      let look;
      const looks = new Promise((yes) => (look = yes));
      let open;
      const opens = new Promise((yes) => (open = yes));
      await page.route(`${FRAME}/`, async (one) => { look(); await opens; await one.fallback(); });
      const loads = page.waitForEvent('load');
      await go(page, DROP);
      await looks;
      same('開き直すまでは、待っている印だけ', [await until(() => dialog(page).count(), 0), await page.getByRole('heading', { name: GONE }).count(), await button(page, '読み込み直す').count()], [0, 0, 0]);
      open();
      await loads;
      same('ログインしていなくても、消えた', [await toast(page, GONE), await kinds(page)], [true, 0]);
      await page.context().close();

      // 関所のある形で、自分でログアウトした端末。入口から。窓の束が届かないとき（アカウントの画面を開くと、もう読んであるので、入口だけを開いて見る）。
      const off = await device(browser, cloudOf(), { session: NOBODY, before: (_, context) => context.addInitScript(() => { localStorage.setItem('erd:inside', 'left'); localStorage.setItem('erd:held', '1'); }) });
      const bundle = '**/assets/erase-window-*.js';
      await button(off, 'この端末のデータを消す').waitFor();
      for (const at of [bundle, `${FRAME}/`]) await off.route(at, (one) => one.abort());
      await button(off, 'この端末のデータを消す').click();
      same('窓が届かなければ、そう言う', await failure(off, '読み込めませんでした。電波の届く所で、もう一度、押してください。'), true);
      for (const at of [bundle, `${FRAME}/`]) await off.unroute(at);
      await button(off, 'この端末のデータを消す').click();
      same('届けば、次に押したときに開く。何も無ければ、そう言う', [await until(() => dialog(off).getByText('このPCには、まだ何もありません。').count(), 1), await off.locator('[data-notice]:not([data-leaving])').count()], [1, 0]);
      await off.context().close();

      const shut = await device(browser, cloudOf());
      await until(() => syncing(shut), alone('このPC'));
      await stored(shut, { items: [item('route', uuid(1), route(1))] });
      await button(shut, 'ログアウト').click();
      const small = button(shut, 'この端末のデータを消す');
      await small.waitFor();
      same('入口には、受け取る口を、ふだんは出さない', await button(shut, 'この端末のデータを受け取る').count(), 0);
      await serve(shut, { session: NOBODY });
      await small.click();
      same('入口からも、中身を見て、消せる', (await asks(shut))[0], '消えるもの：ルート 1件');
      await Promise.all([shut.waitForEvent('load'), go(shut, DROP)]);
      same('入口から消した。もう無いので、消す操作は出さない', [await toast(shut, GONE), await until(() => button(shut, 'Discordでログイン').count(), 1), await small.count()], [true, 1, 0]);
      await shut.context().close();

      // つないである。届いていない物があり、ほかのタブが、直している途中。
      const cloud = cloudOf();
      const pc = await linked(browser, cloud);
      await box(pc, 'ルート').click();
      await until(() => choices(cloud), { route: false });
      await until(() => syncing(pc), FINE);
      cloud.down = true;
      await stored(pc, { items: [item('route', uuid(1), route(1))] });
      await pc.reload();
      await until(async () => (await syncing(pc))?.length, 3); // 同期を回すのは、あとから始めたほう。先に始めさせる
      const tab = await pc.context().newPage();
      await firstGoto(tab, `${FRAME}/account`);
      await until(async () => (await syncing(tab))?.length, 3);
      await edit(tab, 'つき', 'Tsuki');
      await edit(pc, 'つき', 'Tsuki');
      same('つないであれば、写しは消さないこと', await until(() => mineRow(pc), [SAVED, '消す']), [SAVED, '消す']);
      await button(pc, DROP).click();
      const PARTLY = ['消えるもの：公開する項目の選び 1件・ルート 1件', '残るもの：サーバーの写し・ほかの端末のデータ・公開の記録', '戻すには：まだ届いていない 1件は、戻せません。ほかは、同じアカウントでもう一度つなぐと、戻ります。'];
      same('届いていない数と、戻し方。直している途中の名前のこと', [await asks(pc), await dialog(pc).getByText('入力の途中の名前は、消えます。').count()], [PARTLY, 1]);
      cloud.down = SYNC; // 自分で試し直して、消す前に届くことがある
      cloud.answer(UNLINK, () => refusedWith('busy'));
      await Promise.all([pc.waitForEvent('load'), go(pc, DROP)]);
      const STAYS = `${GONE}。つないだ端末の一覧には、まだ残っています。「ほかの端末」から外せます。`;
      same('一覧から外せなくても、消す。残っていることを言う', [await toast(pc, STAYS), cloud.linked('a1').length, await until(() => syncing(pc), alone('このPC'))], [true, 1, alone('このPC')]);
      same('ほかのタブは、消えたことを出し、読み込み直せる', await until(() => tab.getByRole('heading', { name: GONE }).count(), 1), 1);
      await tab.close();
      cloud.down = false;
      await button(pc, 'バックアップする').click();
      same('もう一度つなぐと、届いていた分が、戻る', [await until(() => syncing(pc), FINE), await until(() => box(pc, 'ルート').isChecked(), false), await kinds(pc)], [FINE, false, 0]);
      quiet(pc, 'つないである');

      // ほかのタブが、保存を閉じない（前の版の画面など）。
      const old = await pc.context().newPage();
      await firstGoto(old, `${FRAME}/`);
      await old.evaluate(async (name) => { await new Promise((yes) => { const one = indexedDB.open(name); one.onsuccess = () => yes((globalThis.kept = one.result)); }); }, await storeOf(old));
      await settled(pc);
      await button(pc, DROP).click();
      await asks(pc);
      await go(pc, DROP);
      const WAITS = 'ほかのタブが、このデータを使っています。そのタブを閉じると、消し終わります。';
      await until(() => dialog(pc).getByRole('status').textContent(), WAITS);
      const size = pc.viewportSize();
      await pc.setViewportSize({ width: 667, height: 375 });
      await settled(pc);
      same('低い画面でも、訳が見える', await dialog(pc).getByRole('status').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.top + 3, r.bottom - 3].every((y) => el.contains(document.elementFromPoint(r.left + 6, y))); }));
      await pc.setViewportSize(size);
      same('待っているあいだ、訳を言い、閉じられない', [await until(() => dialog(pc).getByRole('status').textContent(), WAITS), await pc.keyboard.press('Escape'), await settled(pc), await dialog(pc).count()], [WAITS, undefined, undefined, 1]);
      await Promise.all([pc.waitForEvent('load'), old.close()]);
      same('閉じたら、終わる。一覧からも、外れている', [await toast(pc, GONE), cloud.linked('a1').length], [true, 1]); // 残る1台は、はじめの、外せなかったほう
      quiet(pc, 'ほかのタブが閉じない');

      // つながらない。
      await stored(pc, { items: [item('route', uuid(1), route(1))] });
      await pc.reload();
      await until(() => mineRow(pc), [NEVER, '消す']);
      await button(pc, 'バックアップする').click();
      await until(() => syncing(pc), FINE);
      cloud.down = true;
      await button(pc, DROP).click();
      await asks(pc);
      const saves = await storeOf(pc);
      await pc.route(`${FRAME}/`, (one) => one.abort());
      await go(pc, DROP);
      same('つながらなければ、開き直さない。消えたことと、読み込み直す操作を出す', [await until(() => pc.getByRole('heading', { name: GONE }).count(), 1), await button(pc, '読み込み直す').count(), await pc.evaluate(async (name) => (await indexedDB.databases()).some((one) => one.name === name), saves)], [1, 1, false]);
      cloud.down = false;
      await pc.unroute(`${FRAME}/`);
      await Promise.all([pc.waitForEvent('load'), button(pc, '読み込み直す').click()]);
      same('一覧に残っていることは、読み込み直したあとに言う', [await toast(pc, STAYS), await until(() => mineRow(pc), [NONE, null])], [true, [NONE, null]]);
      await pc.context().close();

      // 保存を開けない。
      const none = await device(browser, cloudOf(), { before: (p) => p.addInitScript(() => {
        const drop = Reflect.get(IDBFactory.prototype, 'deleteDatabase');
        globalThis.stuck = true;
        IDBFactory.prototype.open = () => { throw new DOMException('開けない', 'SecurityError'); };
        IDBFactory.prototype.deleteDatabase = function (name) { if (globalThis.stuck) throw new DOMException('消せない', 'SecurityError'); return drop.call(this, name); };
      }) });
      await button(none, DROP).click();
      same('保存を読めなければ、数は分からないと言う', await asks(none), ['消えるもの：このPCに保存したものの全部。いまは読めないので、数は分かりません。']);
      await go(none, DROP);
      same('消せなければ、そう言う', [await failure(none, '消せませんでした。ページを読み込み直して、もう一度、押してください。'), await until(() => dialog(none).count(), 0)], [true, 0]);
      await none.evaluate(() => { globalThis.stuck = false; });
      await button(none, DROP).click();
      await asks(none);
      await Promise.all([none.waitForEvent('load'), go(none, DROP)]);
      same('開けない保存でも、消せれば、消す', await toast(none, GONE), true);
      await none.context().close();

      // 一覧から外したあとで、消すほうができない。
      const halfway = cloudOf();
      const half = await linked(browser, halfway, { before: (p) => p.addInitScript(() => {
        const drop = Reflect.get(IDBFactory.prototype, 'deleteDatabase');
        IDBFactory.prototype.deleteDatabase = function (name) { if (!sessionStorage.getItem('drops')) throw new DOMException('消せない', 'UnknownError'); return drop.call(this, name); };
      }) });
      await stored(half, { items: [item('route', uuid(1), route(1))] });
      await half.reload();
      await until(() => Object.keys(halfway.stored('a1')).includes(`route/${uuid(1)}`), true);
      await until(() => syncing(half), FINE);
      await until(() => mineRow(half), [SAVED, '消す']);
      await button(half, DROP).click();
      await asks(half);
      await go(half, DROP);
      const OFF = 'このPCは、外してあります';
      same('同期だけが止まったことを、知らせで言う（保存は、読み込み直すまで閉じているので、節の文では、分からない）', [await failure(half, '消せませんでした。同期だけが、止まっています。ページを読み込み直して、もう一度、押してください。'), await until(() => dialog(half).count(), 0)], [true, 0]);
      await half.evaluate(() => sessionStorage.setItem('drops', '1'));
      await half.reload();
      same('読み込み直すと、データは残っていて、外したまま', [await until(async () => (await syncing(half))?.[0], OFF), await kinds(half)], [OFF, 1]);
      await button(half, DROP).click();
      same('外したあとは、写しがあるか分からない。残っているとは、言い切らない', await asks(half), ['消えるもの：ルート 1件', MAYBE, '戻すには：作ったものは、サーバーの写しが残っていれば、同じアカウントでもう一度つなぐと、戻ります。']);
      await Promise.all([half.waitForEvent('load'), go(half, DROP)]);
      same('もう一度押すと、消える', [await toast(half, GONE), await kinds(half)], [true, 0]);
      await half.context().close();
    },

    async 'アカウント：サーバーの写しを消す・取り消す'(browser) {
      const cloud = cloudOf();
      cloud.person('a1').devices.set('d0', Date.now());
      const page = await linked(browser, cloud);
      const tab = await page.context().newPage();
      await firstGoto(tab, `${FRAME}/account`);
      await until(() => syncing(tab), FINE);
      const copyRow = async (one) => (await leaves(one))?.[2];
      const CAN = ['サーバーの写しどの端末の同期も止まり、7日後に消えます。端末のデータは、残ります。', '消す'];
      const day = dayOf(Date.now() + 7 * DAY);
      const DUE = [`サーバーの写し${day}に消える予定です。それまでは、取り消せます。`, '取り消す'];
      same('開いただけでは、一覧も、写しの道も、呼ばない', [await until(() => copyRow(page), CAN), cloud.count(LIST), cloud.count(ERASE)], [CAN, 0, 0]);
      cloud.down = true;
      await button(page, COPY).click();
      same('一覧を読めなければ、尋ねない', [await failure(page, 'サーバーの写しの今を、読めませんでした。つながりません。もう一度、押してください。'), await dialog(page).count()], [true, 0]);
      cloud.down = false;
      await button(page, COPY).dblclick();
      const SAYS = ['消えるもの：「かなで」（Kanade）のアカウントの、サーバーの写し', '残るもの：それぞれの端末のデータと、公開の記録', 'すぐに：つないだ2台の、同期が止まります。', `いつ：${day}に消える予定です。それまでは、取り消せます。`];
      same('だれの写しか・何台が止まるか・いつ消えるか。前の失敗の知らせは、下がる', [await asks(page), await until(() => fails(page), [])], [SAYS, []]);
      await settled(page);
      same('続けて2度押しても、窓は出たまま', await dialog(page).count(), 1);
      await go(page, 'やめる');
      same('やめたら、焦点は、押した所へ', [await until(() => dialog(page).count(), 0), await until(() => where(page), COPY)], [0, COPY]);
      await settled(page);
      await pounce(page, 'dialog, [role=dialog]', COPY);
      await button(page, COPY).click();
      await asks(page);
      await go(page, 'やめる');
      same('窓が出たすぐあとの押しは、受けない。やめたら、何も起きない', [await pounced(page), await until(() => dialog(page).count(), 0), cloud.count(ERASE)], [true, 0, 0]);

      // 答えだけが、来ない。
      cloud.answer(ERASE, () => { cloud.person('a1').erasing = { requestedAt: Date.now(), dueAt: Date.now() + 7 * DAY }; return new Promise(() => {}); });
      await button(page, COPY).click();
      await asks(page);
      await settled(page);
      await pounce(page, '[data-leave]', '取り消す');
      await dialog(page).getByRole('button', { name: COPY, exact: true }).dblclick();
      await page.keyboard.press('Escape');
      same('待っているあいだは、閉じない', await dialog(page).count(), 1);
      same('答えが来なくても、置けていたことが分かる。送るのは、1度', [await toast(page, `サーバーの写しは、${day}に消える予定です`), await until(() => dialog(page).count(), 0), cloud.count(ERASE), await fails(page)], [true, 0, 1, []]);
      same('行は、消える日と、取り消しに替わる。焦点は、そこに残る。替わったすぐあとの押しは、受けない', [await pounced(page), await until(() => copyRow(page), DUE), await until(() => where(page), KEPT), cloud.count(KEEP)], [true, DUE, KEPT, 0]);
      await box(page, 'ルート').click();
      const ERASING = ['サーバーの写しを消す予約があります', `${day}に消える予定です。${SAFE}`, '取り消して、つなぐ'];
      same('この端末の同期も、止まる。ほかのタブも', [await until(() => syncing(page), ERASING), await until(() => syncing(tab), ERASING), await until(() => copyRow(tab), DUE)], [ERASING, ERASING, DUE]);

      // 取り消す。
      cloud.down = true;
      await settled(page);
      await button(page, KEPT).click();
      same('取り消せなければ、そう言う', await failure(page, '取り消せませんでした。つながりません。もう一度、押してください。'), true);
      cloud.down = false;
      await settled(page);
      await button(page, KEPT).click();
      const STILL = 'サーバーの写しは、消しません。このPCの同期は、止まったままです';
      same('取り消したら、つなぎ直すかを尋ねる', [await toast(page, STILL), await until(() => syncing(page), CUT), await until(() => copyRow(page), CAN), cloud.person('a1').erasing, await until(() => fails(page), [])], [true, CUT, CAN, null, []]);
      await page.locator('[data-notice]').getByRole('button', { name: 'つなぎ直す' }).click();
      same('つなぎ直せば、止まっていたあいだの分も届く。ほかのタブも、つながる', [await until(() => syncing(page), FINE), await until(() => choices(cloud), { route: false }), await until(() => syncing(tab), FINE)], [FINE, { route: false }, FINE]);

      // 押したら、ほかの端末で、先に置いてあった。
      cloud.person('a1').erasing = { requestedAt: Date.now(), dueAt: Date.now() + 2 * DAY };
      await settled(page);
      await button(page, COPY).click();
      const EARLIER = [`サーバーの写し${dayOf(Date.now() + 2 * DAY)}に消える予定です。それまでは、取り消せます。`, '取り消す'];
      same('もう置いてあれば、尋ねずに、いまの日を見せる', [await until(() => copyRow(page), EARLIER), await dialog(page).count()], [EARLIER, 0]);
      cloud.person('a1').erasing = null;
      await settled(page);
      await button(page, KEPT).click();
      same('ほかの所で先に取り消してあれば、消さないと言い切らずに、予約が無かったことを言う', [await toast(page, 'サーバーの写しを消す予約は、もうありませんでした'), await until(() => copyRow(page), CAN), await until(() => syncing(page), FINE)], [true, CAN, FINE]);
      await settled(page);
      await button(page, COPY).click();
      await asks(page);
      cloud.answer(ERASE, () => refusedWith('busy', { 'retry-after': '5' }));
      await go(page, COPY);
      const NOT_SET = 'サーバーの写しを、消せませんでした';
      same('置けなければ、そう言う', [await failure(page, `${NOT_SET}。いま混んでいます。少し待って、もう一度、押してください。`), await until(() => dialog(page).count(), 0), await copyRow(page)], [true, 0, CAN]);
      // 届いたかが分からない：聞き直しても、つながらない・聞き直したら、予約は無かった。
      for (const [text, isDown] of [['消せたか、確かめられませんでした', true], [NOT_SET, false]]) {
        await settled(page);
        await button(page, COPY).click();
        await asks(page);
        cloud.down = isDown;
        if (!isDown) cloud.answer(ERASE, () => Promise.reject(new Error('切れた')));
        await go(page, COPY);
        same(`${text}：${isDown ? 'つながらない' : '聞き直して、予約が無いと分かった'}`, [await failure(page, `${text}。つながりません。もう一度、押してください。`), await until(() => dialog(page).count(), 0), await copyRow(page)], [true, 0, CAN]);
        cloud.down = false;
      }
      await settled(page);
      const late = cloud.hold(LIST);
      await button(page, COPY).click();
      await until(() => late.reached, true);
      await button(page, '退会する').click();
      const [opened] = await asks(page);
      late.open();
      await still(page);
      same('読んでいるあいだに開いた、ほかの窓は、替わらない', [opened, (await asks(page))[0], await dialog(page).count()], [WITHDRAWS, WITHDRAWS, 1]);
      await go(page, 'やめる');
      const gate = cloud.hold(LIST);
      await button(page, COPY).click();
      await until(() => gate.reached, true);
      await link(page, 'ホーム').first().click();
      await until(() => syncing(page), null);
      gate.open();
      await still(page);
      same('読んでいるあいだに、ほかの画面へ移ったら、窓は出ない', await dialog(page).count(), 0);
      quiet(page, '写しを消す');
      // 押したら、別の人に替わっていた。
      await settled(tab);
      cloud.who = { id: 'a2', admitted: true, suspended: false };
      await serve(page, { session: WHO({ id: 'a2' }) });
      await button(tab, COPY).click();
      same('別の人に替わっていた：何も変えず、そう言う', [await failure(tab, SWITCHED), cloud.person('a1').erasing, cloud.person('a2').erasing], [true, null, null]);
      await page.context().close();

      // ほかの人の写しから外れた端末で、いまの人の予約を取り消す：この端末は、その人の物ではないので、つなぎ直すかは尋ねない。
      const mixed = cloudOf();
      const lent = await linked(browser, mixed);
      const { devices } = mixed.person('a1');
      devices.clear();
      devices.set('d0', Date.now());
      await box(lent, 'ルート').click();
      await until(() => syncing(lent), CUT);
      mixed.who = { id: 'a2', admitted: true, suspended: false };
      mixed.person('a2').erasing = { requestedAt: Date.now(), dueAt: Date.now() + 2 * DAY };
      await ring(lent, WHO({ id: 'a2' }));
      await until(async () => (await syncing(lent))?.[2], DROP);
      await button(lent, COPY).click();
      await until(() => copyRow(lent), EARLIER);
      await settled(lent);
      await button(lent, KEPT).click();
      same('ほかの人の端末：取り消したことだけを言う', [await toast(lent, 'サーバーの写しは、消しません'), await lent.locator('[data-notice]').getByRole('button', { name: 'つなぎ直す' }).count(), mixed.person('a2').erasing], [true, 0, null]);
      await lent.context().close();

      // つないだことが無い端末。
      const empty = cloudOf();
      const other = await device(browser, empty);
      await until(() => copyRow(other), CAN);
      await button(other, COPY).click();
      const NOTHING = ['サーバーの写しつないだ端末は、ありません。前に使った端末の写しを消すには、先に、このPCをつないでください。', null];
      same('つないだ端末が無ければ、操作を出さず、消し方を言う。焦点は、画面の中に残る', [await until(() => copyRow(other), NOTHING), await dialog(other).count(), await until(() => other.evaluate(() => document.activeElement !== document.body), true)], [NOTHING, 0, true]);
      quiet(other, 'つないだことが無い');
      await other.context().close();
    },

    async 'アカウント：退会'(browser) {
      const cloud = cloudOf();
      const page = await linked(browser, cloud);
      const tab = await page.context().newPage();
      await firstGoto(tab, `${FRAME}/account`);
      await until(() => syncing(tab), FINE);
      const day = dayOf(Date.now() + 7 * DAY);
      const LEFT = `${day}に、サーバーのデータを消す予定です。それまでにログインし直すと、取り消せます。この端末のデータは、残っています。`;
      const titled = (one, name) => until(() => one.getByRole('heading', { name, exact: true }).count(), 1);
      const press = async () => { await settled(page); await button(page, '退会する').click(); return asks(page); };
      const SAYS = [WITHDRAWS, '残るもの：このPCのデータ。ふたりの記録は、名前だけを外して、相方のために残します。', 'すぐに：公開の記録が見えなくなり、どの端末でもログアウトします。', `いつ：${day}に消える予定です。それまでにログインし直すと、取り消せます。`];
      same('消えるもの・残るもの・いつ・取り消し方', await press(), SAYS);
      await go(page, 'やめる');
      same('やめたら、何も起きない', [await until(() => dialog(page).count(), 0), await until(() => where(page), '退会する'), cloud.count(WITHDRAW)], [0, '退会する', 0]);
      cloud.down = true;
      await box(page, 'ルート').click();
      await until(async () => (await syncing(page))?.length, 3);
      same('届いていない数は、この端末にだけ残ると言う', (await press())[1], '残るもの：このPCのデータ（まだ届いていない 1件は、このPCだけに残ります）。ふたりの記録は、名前だけを外して、相方のために残します。');
      await go(page, '退会する');
      const NOT = '退会の手続きを、できませんでした。つながりません。もう一度、押してください。';
      same('届かず、ログインは切れていないと分かれば、できなかったと言う', [await failure(page, NOT), await until(() => dialog(page).count(), 0), await cover(page).count()], [true, 0, 0]);
      await press();
      const { session } = page.api;
      await serve(page, { session: null });
      await go(page, '退会する');
      const PERHAPS = 'つながりません。退会の手続きは、済んでいるかもしれません。つながったら、もう一度押すか、入り直すと、分かります。';
      same('ログインの今も聞けなければ、できなかったとは言い切らない。まだ中にいる', [await failure(page, PERHAPS), await until(() => dialog(page).count(), 0), await cover(page).count()], [true, 0, 0]);
      cloud.down = false;
      await ring(page, session);
      same('つながって、まだ入っていると分かれば、済んだかもしれないとは、もう言わない', await until(() => fails(page), []), []);
      await press();
      await serve(page, { session: NOBODY });
      await go(page, '退会する');
      same('手続きをした：入口で、いつ消えるかと、取り消し方を言う。切れた、とは言わない', [await titled(page, '退会の手続きをしました'), await page.getByText(LEFT).count(), await page.getByRole('heading', { name: 'ログインが切れました' }).count(), await until(() => fails(page), [])], [1, 1, 0, []]);
      same('ほかのタブも、ログインの入口へ。離れたのを、切れたのと取り違えない', [await until(() => tab.locator('[data-stage]').count(), 1), await tab.evaluate(() => localStorage.getItem('erd:inside'))], [1, 'left']);
      await button(page, 'この端末のデータを消す').click();
      same('そこから開いた、この端末のデータを消す窓も、写しが消える日を言う。つなぐと戻る、とは言わない', await asks(page), ['消えるもの：公開する項目の選び 1件', allGoes(day)]);
      await go(page, 'やめる');
      await askAgain(page, { health: healthy({ features: ['login'] }, [{ kind: 'closing', text: 'サイトを終えます', at: 1 }]) });
      await page.getByText('ログインは、メンテナンス中です').waitFor();
      await button(page, 'この端末のデータを消す').click();
      same('そのあと、サイトを終えるあいだのログインを止めても、写しが消える日を言う', await asks(page), ['消えるもの：公開する項目の選び 1件', allGoes(day)]);
      await go(page, 'やめる');
      await askAgain(page, { health: healthy() });
      quiet(page, '退会');
      // 入り直して、取り消す。
      const { withdrawing } = cloud.person('a1');
      cloud.who = { id: 'a1', admitted: true, suspended: false };
      await ring(page, WHO({ withdrawing: { dueAt: withdrawing.dueAt } }));
      await titled(page, '退会の手続き中です');
      await button(page, 'この端末のデータを消す').click();
      same('入り直した札からも、消せる。写しが消える日を言う', await asks(page), ['消えるもの：公開する項目の選び 1件', allGoes(day)]);
      await go(page, 'やめる');
      await until(() => dialog(page).count(), 0);
      await button(page, 'ログアウト').click();
      const heads = () => page.getByRole('heading').allTextContents();
      same('そこでログアウトすると、はじめての人の札になる。端末のデータを消す操作は、残る', [await until(heads, ['アクセストークン']), await button(page, 'この端末のデータを消す').count(), page.api.asked.filter((name) => name === 'session/sign-out').length], [['アクセストークン'], 1, 1]);
      await ring(page, WHO({ withdrawing: { dueAt: withdrawing.dueAt } }));
      await titled(page, '退会の手続き中です');
      await page.route('**/api/withdrawal/cancel', async (route) => { page.api.session = WHO(); await route.fallback(); });
      await button(page, '退会を取り消す').click();
      same('取り消せば、中へ戻り、同期も続きから', [await until(() => syncing(page), FINE), await until(() => choices(cloud), { route: false }), cloud.person('a1').withdrawing], [FINE, { route: false }, null]);

      // 届いていて、答えだけが、来ない。
      await press();
      await serve(page, { session: NOBODY });
      cloud.answer(WITHDRAW, () => { cloud.who = null; return new Promise(() => {}); });
      await go(page, '退会する');
      const UNSURE = 'ログインが切れました。退会の手続きは、済んでいるかもしれません。入り直すと、分かります。';
      same('何もしていない、とは言わない', [await failure(page, UNSURE), await titled(page, 'ログインが切れました')], [true, 1]);
      await page.context().close();

      // 答えだけが来ず、ログインの今も、聞けない。
      const dark = cloudOf();
      const lost = await linked(browser, dark);
      await settled(lost);
      await button(lost, '退会する').click();
      await asks(lost);
      dark.answer(WITHDRAW, () => { dark.down = true; return new Promise(() => {}); });
      await serve(lost, { session: null });
      await go(lost, '退会する');
      const told = await failure(lost, PERHAPS);
      dark.down = false;
      dark.who = null;
      await ring(lost, NOBODY);
      same('つながって、ログインが切れていたと分かっても、残っている', [told, await titled(lost, 'ログインが切れました'), await failure(lost, PERHAPS), (await fails(lost)).length], [true, 1, true, 1]);
      await ring(lost, WHO({ withdrawing: { dueAt: Date.now() + 7 * DAY } }));
      same('入り直して、退会の手続き中だと分かれば、下がる', [await titled(lost, '退会の手続き中です'), await until(() => fails(lost), [])], [1, []]);
      await lost.context().close();

      // 開いたままのタブで、ログインが切れて、同期が断られて止まったあと、ほかのタブで入り直す。
      const kept = cloudOf();
      const stay = await linked(browser, kept);
      const { who } = kept;
      kept.who = null;
      await serve(stay, { session: NOBODY });
      await box(stay, 'ルート').click();
      const shut = await titled(stay, 'ログインが切れました');
      kept.who = who;
      await ring(stay, WHO());
      same('入り直したら、同期も、待たずに続く', [shut, await until(() => syncing(stay), FINE), await until(() => choices(kept), { route: false })], [1, FINE, { route: false }]);
      await stay.context().close();

      // だれでも見られる形。直している途中の名前がある。
      const free = cloudOf();
      const out = await device(browser, free, { look: { mode: 'open' } });
      await until(() => syncing(out), alone('このPC'));
      await edit(out, 'つき', 'Tsuki');
      await button(out, '退会する').click();
      await asks(out);
      same('直している途中の名前のことを、言う', await dialog(out).getByText('入力の途中の名前は、消えます。').count(), 1);
      await serve(out, { session: NOBODY });
      await go(out, '退会する');
      same('その場で、いつ消えるかを言う。切れた、とは言わない。焦点は、画面の中に残る', [await until(() => out.getByText(`退会の手続きをしました。${LEFT}`).count(), 1), await fails(out), await until(() => out.evaluate(() => document.activeElement !== document.body), true)], [1, [], true]);
      const DUE = `${day}に、サーバーのデータを消す予定です。それまでは、取り消せます。`;
      free.who = { id: 'a1', admitted: true, suspended: false };
      await ring(out, WHO({ withdrawing: { dueAt: free.person('a1').withdrawing.dueAt } }));
      same('入り直すと、画面の頭で、取り消せる', [await until(() => out.getByText(DUE).count(), 1), await button(out, '退会する').count()], [1, 0]);
      await serve(out, { session: WHO() });
      await button(out, '退会を取り消す').dblclick();
      same('取り消した。焦点は、画面の中に残る', [await until(() => out.getByText(DUE).count(), 0), free.count(CANCEL), await until(() => syncing(out), alone('このPC')), await until(() => out.evaluate(() => document.activeElement !== document.body), true)], [0, 1, alone('このPC'), true]);
      // ほかのタブで、ログアウトした。
      await ring(out, NOBODY);
      same('直していなければ、何も言わない', [await until(() => button(out, 'Discordでログイン').count(), 1), await fails(out)], [1, []]);
      await ring(out, WHO());
      await until(() => syncing(out), alone('このPC'));
      await edit(out, 'つき', 'Tsuki');
      await ring(out, NOBODY);
      same('直していた名前が消えたことを、言う', await failure(out, 'ログインが切れたので、入力の途中の名前は、消えました。'), true);
      quiet(out, 'だれでも見られる形');
      await out.context().close();

      const open = await linked(browser, cloudOf(), { look: { mode: 'open' } });
      await stored(open, { items: [item('route', uuid(1), route(1))] });
      await open.reload();
      await until(() => syncing(open), FINE);
      await button(open, '退会する').click();
      await asks(open);
      await serve(open, { session: NOBODY });
      await go(open, '退会する');
      await open.getByText(`退会の手続きをしました。${LEFT}`).waitFor();
      await button(open, DROP).click();
      same('だれでも見られる形でも、消す窓は、写しが消える日を言う', await asks(open), ['消えるもの：ルート 1件', allGoes(day)]);
      await open.context().close();
    },

    async 'アカウント：確かめる窓を出せない・窓のある行が外れる'(browser) {
      const cloud = cloudOf();
      const page = await linked(browser, cloud, { look: { mode: 'open' } });
      const title = async () => (await asks(page)) && dialog(page).getByRole('heading').textContent();
      // だれでも見られる形：ほかのタブで退会の手続きをすると、行が、窓ごと外れる。
      for (const name of ['退会する', COPY]) {
        await settled(page);
        await button(page, name).click();
        const opened = await title();
        await ring(page, WHO({ withdrawing: { dueAt: Date.now() + 7 * DAY } }));
        same(`［${name}］の行が外れたら、窓も消える。焦点は、画面の中に残る`, [opened, await until(() => dialog(page).count(), 0), await until(() => page.evaluate(() => document.activeElement !== document.body), true)], [name, 0, true]);
        await ring(page, WHO());
        await button(page, name).waitFor();
        await still(page);
        same('行が戻っても、窓は、ひとりでに開かない', await dialog(page).count(), 0);
      }
      await button(page, '退会する').click();
      await asks(page);
      await ring(page, WHO({ withdrawing: { dueAt: Date.now() + 7 * DAY } }));
      await until(() => dialog(page).count(), 0);
      await button(page, DROP).click();
      same('行が外れたあとも、端末のデータを消す窓は、開ける。写しが消える日を言う', [await title(), (await asks(page)).at(-1)], [DROP, allGoes(dayOf(Date.now() + 7 * DAY))]);
      await go(page, 'やめる');
      await until(() => dialog(page).count(), 0);
      await ring(page, WHO());
      await button(page, '退会する').waitFor();
      // 窓を開いたまま、画面の持ち主が替わると、窓ごと、画面が入れ替わる。
      for (const [what, session, name] of [['別の人が入った', WHO({ id: 'b2' }), '退会する'], ['ログアウトした', NOBODY, '退会する'], ['ログインしていない所から、入った', WHO(), DROP]]) {
        await settled(page);
        await button(page, name).click();
        const opened = await title();
        await ring(page, session);
        same(`窓を開いているあいだに、ほかのタブで、${what}：焦点は、画面の中に残る`, [opened, await until(() => dialog(page).count(), 0), await until(() => page.evaluate(() => document.activeElement?.tagName), 'MAIN')], [name, 0, 'MAIN']);
      }
      // 窓を開いていなくても、ログインしていない画面の操作は、ほかのタブで入ると、消える。
      for (const name of ['Discordでログイン', DROP]) {
        await ring(page, NOBODY);
        await button(page, 'Discordでログイン').waitFor();
        await button(page, name).focus();
        const at = await page.evaluate(() => document.activeElement?.tagName);
        await ring(page, WHO());
        await button(page, '退会する').waitFor();
        same(`［${name}］にいるあいだに、ほかのタブで入った：焦点は、画面の中に残る`, [at, await until(() => page.evaluate(() => document.activeElement?.tagName), 'MAIN')], ['BUTTON', 'MAIN']);
      }

      // 入っている人の画面で、行だけが外れる：ほかのタブで、退会の手続きをした・利用を止められた。
      for (const [what, session] of [['退会の手続きをした', WHO({ withdrawing: { dueAt: Date.now() + 7 * DAY } })], ['利用を止められた', WHO({ suspended: true })]]) {
        for (const name of ['スマホをつなぐ', 'つないだ端末を見る', COPY, '退会する', null]) {
          if (name === '退会する' && what === '利用を止められた') continue; // 止められても、退会はできる：行が残る
          await settled(page);
          if (name === null) await page.evaluate(() => document.activeElement?.blur());
          else await button(page, name).focus();
          const at = await page.evaluate(() => document.activeElement?.tagName);
          await ring(page, session);
          await button(page, COPY).waitFor({ state: 'detached' });
          const want = name === null ? 'BODY' : 'MAIN';
          await until(() => page.evaluate(() => document.activeElement?.tagName), want);
          await page.waitForTimeout(150);
          same(`${name === null ? '焦点の無い人は、動かさない' : `［${name}］にいる`}：ほかのタブで、${what}`, [at, await page.evaluate(() => document.activeElement?.tagName)], [name === null ? 'BODY' : 'BUTTON', want]);
          await ring(page, WHO());
          await button(page, '退会する').waitFor();
        }
      }

      // 保存を、まだ開けない（ほかのタブが閉じない、など）：消す物の数が分かるまで、消す窓は出せない。ほかの操作は、できる。
      await shutStore(page.context());
      await page.early();
      await page.reload();
      const waits = () => page.locator(`[data-leave] [aria-label="${DROP}"]`).getAttribute('aria-disabled'); // 窓の下にあるときも、見る
      await button(page, DROP).click();
      same('消す窓を、まだ出せなければ、待っていると見せる', [await until(waits, 'true'), await dialog(page).count()], ['true', 0]);
      await button(page, '退会する').click();
      same('そのあとに押した、ほかの操作の窓は、出る', [await title(), await until(waits, null)], ['退会する', null]);
      await go(page, 'やめる');
      await until(() => dialog(page).count(), 0);
      await button(page, DROP).click();
      await until(waits, 'true');
      await button(page, COPY).click();
      await until(waits, null);
      await page.evaluate(() => globalThis.letOpen());
      same('保存を開けたら、いちばんあとに押した物の窓だけが、出る', await title(), COPY);
      quiet(page, 'まだ読めない');
      await page.context().close();

      // 答えを待つあいだに、行が窓ごと外れて、ほかの窓を開いた。
      const far = cloudOf();
      const one = await linked(browser, far, { look: { mode: 'open' } });
      const late = far.hold(ERASE);
      await settled(one);
      await button(one, COPY).click();
      await asks(one);
      await go(one, COPY);
      await until(() => late.reached, true);
      await ring(one, WHO({ withdrawing: { dueAt: Date.now() + 7 * DAY } }));
      await until(() => dialog(one).count(), 0);
      await button(one, DROP).click();
      await asks(one);
      late.open();
      await toast(one, `サーバーの写しは、${dayOf(Date.now() + 7 * DAY)}に消える予定です`);
      await still(one);
      same('答えが届いても、あとから開いた、ほかの窓は、閉じない', await dialog(one).getByRole('heading', { name: DROP }).count(), 1);
      quiet(one, '答えを待つあいだに');
      await one.context().close();
    },

    async 'アカウント：iPhone・iPad での残し方の勧め・残してもらう依頼'(browser) {
      const IPHONE = { ...UA.phone, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1' };
      const IPAD = { width: 820, before: (p) => p.addInitScript(() => Object.defineProperty(Navigator.prototype, 'maxTouchPoints', { get: () => 5 })), userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15' };
      const make = (page, i) => page.evaluate((one) => globalThis.records.put('route', one), route(i));
      const start = async (cloud, { href = '/', ...options } = {}) => {
        const page = await device(browser, cloud, { href, ...options, before: async (p, context) => {
          await context.addInitScript(() => { StorageManager.prototype.persist = async () => { localStorage.setItem('asked', String(Number(localStorage.getItem('asked')) + 1)); return false; }; });
          await options.before?.(p);
        } });
        await page.waitForFunction(() => globalThis.records !== undefined);
        return page;
      };
      const persisted = (page) => page.evaluate(() => Number(localStorage.getItem('asked')));
      const cloud = cloudOf();
      const page = await start(cloud, IPHONE);
      await still(page);
      const before = await persisted(page);
      // 総合メニューを開いているあいだに書いても、上に重ねない。
      await menu(page).click();
      await sheet(page).waitFor();
      await make(page, 1);
      await still(page);
      const over = await dialog(page).count();
      await page.keyboard.press('Escape');
      await dialog(page).getByRole('heading', { name: 'このスマホのデータを残す' }).waitFor();
      same('開いただけでは頼まない。書いたら、1回だけ頼む。ほかの入れ物を閉じてから、勧める', [before, await persisted(page), over], [0, 1, 1]);
      const more = () => dialog(page).getByRole('status').textContent();
      const closed = await more();
      await button(page, 'ホーム画面に追加').click();
      same('ホーム画面に追加する手順と、移らないこと', [closed, await until(more, '共有ボタンから「ホーム画面に追加」を選び、次からは、そこから開きます。ここで作ったものは、移りません。')], ['', '共有ボタンから「ホーム画面に追加」を選び、次からは、そこから開きます。ここで作ったものは、移りません。']);
      same('つなぐ先のアカウントを、先に見せる', await dialog(page).getByText('つなぐと、「かなで」（Kanade）のアカウントに写しが残り、消えても戻せます。').count(), 1);
      cloud.down = true;
      await button(page, 'このスマホをつなぐ').click();
      same('つなげなければ、そう言い、開いたまま', [await failure(page, 'つなげませんでした。つながりません。もう一度、押してください。'), await dialog(page).count()], [true, 1]);
      cloud.down = false;
      await button(page, 'このスマホをつなぐ').click();
      same('その場で、つなげる', [await toast(page, 'このスマホを、つなぎました'), await until(() => dialog(page).count(), 0), cloud.linked('a1').length, await until(() => Object.keys(cloud.stored('a1')).includes(`route/${uuid(1)}`), true)], [true, 0, 1, true]);
      await page.reload();
      await page.waitForFunction(() => globalThis.records !== undefined);
      await make(page, 2);
      await still(page);
      same('2度は、勧めない・頼まない', [await dialog(page).count(), await persisted(page)], [0, 1]);
      quiet(page, 'iPhone');
      await page.context().close();

      const later = await start(cloudOf(), IPHONE);
      const beside = await later.context().newPage();
      await firstGoto(beside, later.url());
      await beside.waitForFunction(() => globalThis.records !== undefined);
      await menu(beside).click();
      await sheet(beside).waitFor();
      await make(beside, 4);
      await still(beside);
      await make(later, 1);
      await button(later, 'あとで').click();
      await until(() => dialog(later).count(), 0);
      await beside.keyboard.press('Escape');
      await until(() => sheet(beside).count(), 0);
      await still(beside);
      same('ほかのタブで出したあとは、待っていたほうでは、出さない', await dialog(beside).count(), 0);
      await beside.close();
      await make(later, 2);
      await still(later);
      const next = await dialog(later).count();
      await later.reload();
      await later.waitForFunction(() => globalThis.records !== undefined);
      await make(later, 3);
      await still(later);
      same('あとでを選んだら、つないでいなくても、もう勧めない', [next, await dialog(later).count()], [0, 0]);
      await later.context().close();

      // 待つあいだに、ほかのタブで、つないだ。
      const joined = await start(cloudOf(), IPHONE);
      await menu(joined).click();
      await sheet(joined).waitFor();
      await make(joined, 1);
      const at = await joined.context().newPage();
      await firstGoto(at, `${FRAME}/account`);
      await part(at).getByRole('button', { name: /^(バックアップする|この.*をつなぐ)$/ }).click();
      await until(() => joined.evaluate(() => globalThis.sync.status().link), 'on');
      await at.close();
      await joined.keyboard.press('Escape');
      await until(() => sheet(joined).count(), 0);
      await still(joined);
      same('待つあいだに、つないだら、勧めない', await dialog(joined).count(), 0);
      await joined.context().close();

      const full = cloudOf();
      full.limit = 0;
      const pad = await start(full, IPAD);
      await make(pad, 1);
      await button(pad, 'このタブレットをつなぐ').click();
      same('iPad（Mac と名乗る）。いっぱいなら、訳を言う所へ', await until(async () => (await syncing(pad))?.[0], 'つないでいる端末が、いっぱいです'), 'つないでいる端末が、いっぱいです');
      await pad.context().close();
      /** @type {[string, object][]} */
      const others = [['Android', UA.phone], ['PC', UA.pc], ['ホーム画面から開いた iPhone', { ...IPHONE, before: (p) => p.addInitScript(() => Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true })) }]];
      for (const [what, options] of others) {
        const other = await start(cloudOf(), options);
        await make(other, 1);
        await until(() => persisted(other), 1);
        await still(other);
        same(`${what}：勧めない。残してもらう依頼は、出す`, [await dialog(other).count(), await persisted(other)], [0, 1]);
        await other.context().close();
      }
      const out = await start(cloudOf(), { ...IPHONE, session: NOBODY, look: { mode: 'open' }, large: true });
      await make(out, 1);
      await dialog(out).getByRole('link', { name: 'このスマホをつなぐ' }).click();
      same('ログインしていなければ、ログインの所へ', [await until(() => button(out, 'Discordでログイン').count(), 1), await until(() => dialog(out).count(), 0)], [1, 0]);
      await out.context().close();
      for (const { what, large = false, ...options } of WIDTHS) {
        const one = await start(cloudOf(), { ...IPHONE, ...options, session: WHO({ name: { ja: 'か'.repeat(12), romaji: 'W'.repeat(16) } }) });
        if (large) await one.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await make(one, 1);
        await button(one, 'ホーム画面に追加').click();
        await still(one);
        same(`${what}：勧めの字は、切れず、操作は、見えている`, await dialog(one).evaluate((el) => {
          const buttons = [...el.querySelectorAll('button')].map((at) => at.getBoundingClientRect());
          return [[...el.querySelectorAll('p, h2, button')].filter((at) => at.checkVisibility() && at.scrollWidth > at.clientWidth + 1).map((at) => at.textContent), buttons.filter(({ bottom, right }) => bottom > innerHeight + 1 || right > innerWidth + 1).length];
        }), [[], 0]);
        await one.context().close();
      }
    },

    async 'アカウント：データをファイルで受け取る'(browser) {
      const CLOSING = healthy({}, [{ kind: 'closing', text: 'サイトを終えます', at: 1 }]);
      const row = (page) => button(page, '受け取る');
      const page = await device(browser, cloudOf(), { api: { health: CLOSING } });
      await until(async () => (await leaves(page))?.length, 4);
      await until(() => page.getByText('まだ、何もありません').count(), 1);
      same('終える知らせがあっても、受け取る物が無ければ、出さない', await row(page).count(), 0);
      await stored(page, { items: [item('route', uuid(1), route(1)), item('route', uuid(2), null)] });
      await page.reload();
      const taken = async (at, name) => {
        const [file] = await Promise.all([at.waitForEvent('download'), button(at, name).click()]);
        const { records, app } = JSON.parse(await (await import('node:fs/promises')).readFile(await file.path(), 'utf8'));
        return [/^eliterundb-\d{4}-\d\d-\d\d\.json$/.test(file.suggestedFilename()), app, records.route.map(({ name: one }) => one)];
      };
      same('この端末のデータの全部が、1つのファイルになる', await taken(page, '受け取る'), [true, 'eliterundb', ['ルート1']]);
      await button(page, 'ログアウト').click();
      same('ログインしていなくても、入口から', await taken(page, 'この端末のデータを受け取る'), [true, 'eliterundb', ['ルート1']]);
      const resting = async (notices) => {
        await serve(page, { health: healthy({ features: ['login'] }, notices), session: NOBODY });
        await page.reload();
        await page.getByText('ログインは、メンテナンス中です').waitFor();
      };
      const ENDS = [{ kind: 'closing', text: 'サイトを終えます', at: 1 }];
      await resting(ENDS);
      same('ログインを止めていても、受け取れる', await taken(page, 'この端末のデータを受け取る'), [true, 'eliterundb', ['ルート1']]);
      const kept = async () => [await button(page, 'この端末のデータを受け取る').count(), await button(page, 'この端末のデータを消す').count()];
      await resting([]);
      same('終える知らせが無ければ、ログインを止めている札に、データへの操作を出さない', await kept(), [0, 0]);
      // ログインの今を、聞けない。自分でログアウトした端末なので、中は使えない。
      const far = async (notices) => {
        await serve(page, { health: healthy({}, notices), session: null });
        await page.reload();
        await page.getByText('電波の届く所で、もう一度、押してください。').waitFor();
      };
      await far(ENDS);
      same('つながらない札でも、受け取れる', await taken(page, 'この端末のデータを受け取る'), [true, 'eliterundb', ['ルート1']]);
      await far([]);
      same('終える知らせが無ければ、つながらない札に、データへの操作を出さない', await until(kept, [0, 0]), [0, 0]); // 答えが届くまでは、前に聞いた知らせのまま
      // 使っている途中で、ログインが切れた。
      await serve(page, { health: healthy({ features: ['login'] }, ENDS), session: WHO() });
      await page.reload();
      await until(async () => (await leaves(page))?.length, 4);
      await ring(page, NOBODY);
      await cover(page).getByText('ログインは、メンテナンス中です').waitFor();
      same('使っていた画面を覆う札には、データへの操作を出さない', await kept(), [0, 0]);
      quiet(page, '受け取る');
      await serve(page, { health: healthy() });
      await ring(page, WHO());
      await page.reload();
      await until(async () => (await leaves(page))?.length, 4);
      same('終える知らせが無ければ、出さない', await until(() => row(page).count(), 0), 0);
      // 保存を、まだ開けないあいだに、続けて押した。
      await button(page, 'ログアウト').click();
      await shutStore(page.context());
      await resting(ENDS);
      const files = [];
      page.on('download', (file) => files.push(file));
      const waited = await hearing(page, 'お待ちください');
      const take = button(page, 'この端末のデータを受け取る');
      await take.click();
      const early = await until(() => take.getAttribute('aria-disabled'), 'true');
      await take.click({ force: true });
      await page.evaluate(() => globalThis.letOpen());
      await until(() => take.getAttribute('aria-disabled'), null);
      await still(page);
      same('入口の字だけの操作も、待っているあいだは、続けて押しても受けない。待っていることは、1度だけ言う', [early, files.length, (await waited()).length], ['true', 1, 1]);
      quiet(page, '続けて押した');
      await page.context().close();
    },

    async 'アカウント：離れる節と、確かめる窓の幅'(browser) {
      const cloud = cloudOf();
      for (let i = 0; i < 2; i++) cloud.person('a1').devices.set(`d${i}`, Date.now());
      for (const { what, large = false, ...options } of WIDTHS) {
        cloud.limit = 99;
        const page = await linked(browser, cloud, { ...options, session: WHO({ name: { ja: 'か'.repeat(12), romaji: 'W'.repeat(16) } }) });
        if (large) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await until(async () => (await leaves(page))?.length, 4);
        await still(page);
        same(`${what}：横に、はみ出さない`, await until(() => overflow(page), 0), 0);
        for (const [name, close] of [[DROP, 'やめる'], [COPY, 'やめる'], ['退会する', 'やめる']]) {
          await settled(page);
          await button(page, name).click();
          await asks(page);
          await still(page);
          same(`${what} ${name}：窓の中の字は、切れない。押せる物は、低くならず、見えている`, await dialog(page).evaluate((el) => {
            const buttons = [...el.querySelectorAll('button')].map((one) => one.getBoundingClientRect());
            return { cut: [...el.querySelectorAll('dt, dd, p, h2, button')].filter((one) => one.checkVisibility() && !one.closest('.sr-only') && one.scrollWidth > one.clientWidth + 1).map((one) => one.textContent), low: buttons.filter(({ height }) => height < 34).length, out: buttons.filter(({ bottom, right }) => bottom > innerHeight + 1 || right > innerWidth + 1).length };
          }), { cut: [], low: 0, out: 0 });
          await go(page, close);
          await until(() => dialog(page).count(), 0);
        }
        quiet(page, `離れる節 ${what}`);
        await page.context().close();
      }
    },

    async 'アカウント：戻す'(browser) {
      const none = await account(browser);
      same('何も無い', [await until(() => bins(none), EMPTY), await none.locator(`${RESTORE} button`).count()], [EMPTY, 0]);
      quiet(none, '戻す物が無い');
      await none.context().close();

      const page = await leftOn(browser, { trash: [1, 2, 3].map((i) => left('route', uuid(i), route(i), { at: Date.now() - (5 - i) * 60_000 })), items: [item('route', uuid(3), route(3))] }, FILLING);
      const TRASH = ['この端末のごみ箱 3件', EMPTY[1]];
      same('開かなくても、件数が分かる', await until(() => bins(page), TRASH), TRASH);
      await show(page, 'trash');
      same('何を・いつ・なぜ。新しい順', await lines(page, 'trash'), ['ルート3 ルート · 時刻 に消した。いまも、残っている', 'ルート2 ルート · 時刻 に消した', 'ルート1 ルート · 時刻 に消した']);
      same('いつ消えるか', await page.getByText('30日たつと、消えます。').count(), 1);
      same('読み上げで、どれを戻すかが分かる', (await act(page, 'trash', 1).getAttribute('aria-label')).replace(/\d+月\d+日 \d+:\d\d/, '時刻'), 'ルート2（ルート · 時刻 に消した）を戻す');
      await page.evaluate(() => { globalThis.isFull = true; });
      await act(page, 'trash', 1).click();
      same('端末に残せなければ、そう言って、行はそのまま', [await failure(page, '戻せませんでした。もう一度、押してください。'), (await lines(page, 'trash')).length], [true, 3]);
      await page.evaluate(() => { globalThis.isFull = false; });
      await twice(page, '[data-left=trash]', 1);
      same('すぐに押し直せる。2度押しても、戻すのは1件', [await failure(page, 'ルート2を戻しました'), await until(async () => (await lines(page, 'trash')).length, 2), Object.keys(await values(page, 'route')).length], [true, 2, 2]);
      await page.waitForTimeout(600);
      same('そのあとも、1件だけ。前の失敗の知らせは、下がっている', [(await lines(page, 'trash')).length, await fails(page)], [2, []]);
      same('焦点は、次の行へ', await until(async () => (await focused(page))?.startsWith('ルート1（'), true), true);
      await page.keyboard.press('Enter');
      await until(async () => (await lines(page, 'trash')).length, 1);
      await page.waitForTimeout(600);
      await act(page, 'trash').press('Enter');
      same('全部戻した。焦点は、その行に残る', [await until(() => bins(page), EMPTY), await until(() => page.evaluate(() => document.activeElement.dataset.left), 'trash')], [EMPTY, 'trash']);
      quiet(page, 'ごみ箱から戻す');
      await page.context().close();

      // 戻すと、書き換わった値が、また退避に残る。
      const over = await leftOn(browser, { items: [item('route', uuid(1), route(1, 'いまの名前'))], stash: [left('route', uuid(1), { name: '前の名前' }, { why: 'lost', whole: false }), left('route', uuid(1), route(1, '最初の名前'), { why: 'replaced', whole: true, at: Date.now() - 120_000 })] });
      const STASH = [EMPTY[0], '書き換わる前のもの 2件（入らなかった変更 1件）'];
      same('入らなかった変更の数を、開かなくても言う', await until(() => bins(over), STASH), STASH);
      await show(over, 'stash');
      same('なぜ残っているか', await lines(over, 'stash'), ['最初の名前 ルート · 時刻 に、ほかの端末で書き換わる前の中身', '前の名前 ルートの一部 · 時刻 に、ほかの端末の変更と重なって、入らなかった']);
      await act(over, 'stash', 1).click();
      const AGAIN = ['いまの名前 ルート · 時刻 に、戻して書き換わる前の中身', '最初の名前 ルート · 時刻 に、ほかの端末で書き換わる前の中身'];
      same('負けた項目だけが戻る。戻す前の値が残る', [await until(() => lines(over, 'stash'), AGAIN), (await values(over, 'route'))[uuid(1)]], [AGAIN, route(1, '前の名前')]);
      await over.waitForTimeout(600);
      await act(over, 'stash', 0).click();
      same('戻したことを、やり直せる', await until(async () => (await values(over, 'route'))[uuid(1)].name, 'いまの名前'), 'いまの名前');
      quiet(over, '退避から戻す');
      await over.context().close();
    },

    async 'アカウント：戻せない訳・ログインの前・本物のぶつかり'(browser) {
      const VERSION = { id: uuid(5), route: uuid(1), parent: null, createdAt: WAS, stops: [] };
      const SCAN = (observedAt) => ({ observedAt, pieces: [] });
      const page = await leftOn(browser, {
        items: [item('artifactScan', 'scan', SCAN(WAS + 9)), item('routeVersion', uuid(5), VERSION), item('route', uuid(2), null)],
        trash: [left('route', uuid(2), route(2)), left('run', uuid(4), { date: 5 }), left('artifactScan', 'scan', SCAN(WAS)), left('routeVersion', uuid(5), { ...VERSION, createdAt: WAS + 1 })],
        stash: [left('route', uuid(2), { name: '前の名前' }, { why: 'lost', whole: false })],
      });
      await until(() => bins(page).then((all) => all?.length), 2);
      await show(page, 'trash');
      await show(page, 'stash');
      const told = await hearing(page, '戻');
      const stuck = async (from, at, says, next) => {
        await page.waitForTimeout(600);
        await twice(page, `[data-left=${from}]`, at);
        const row = page.locator(`[data-left=${from}] li`).nth(at);
        same(says, [await until(() => row.getByText(says).count(), 1), await until(async () => (await told()).includes(says), true), await row.getByRole('button').textContent()], [1, true, next]);
      };
      await stuck('stash', 0, 'もとの1件が消えています。ごみ箱にあれば、先に戻してください。', '戻す');
      await stuck('trash', 0, 'いまのデータと入れ替えられないので、戻せません。', '捨てる');
      await stuck('trash', 1, 'いまのデータのほうが新しいので、戻せません。', '捨てる');
      await stuck('trash', 2, '前の形のデータなので、戻せません。', '捨てる');
      await page.waitForTimeout(600);
      same('続けて押しても、捨てない', (await lines(page, 'trash')).length, 4);
      const before = await values(page, 'routeVersion');
      await act(page, 'trash', 0).click();
      same('戻せない物は、捨てられる。いまのデータは、そのまま', [await until(async () => (await lines(page, 'trash')).length, 3), await values(page, 'routeVersion')], [3, before]);
      await page.waitForTimeout(600);
      await act(page, 'trash', 2).click();
      await failure(page, 'ルート2を戻しました');
      await until(async () => (await lines(page, 'trash')).length, 2); // 行が減って、下の並びが上がるのは、知らせより、あとのことがある
      await page.waitForTimeout(600);
      await act(page, 'stash', 0).click();
      same('先にごみ箱から戻せば、重ねられる', await until(async () => (await values(page, 'route'))[uuid(2)]?.name, '前の名前'), '前の名前');
      await until(async () => (await lines(page, 'stash'))[0]?.endsWith('戻して書き換わる前の中身'), true); // 画面が、読み直した
      // ほかの所で、先に無くなった行。
      const left3 = await lines(page, 'trash');
      await stored(page, {}, { trash: [2, 3] });
      await page.waitForTimeout(600);
      const thrown = page.getByText('捨てました', { exact: true });
      await until(() => thrown.count(), 0); // 前に捨てたときに言ったものが、消えた
      await page.getByRole('button', { name: /を捨てる$/ }).first().click();
      same('ほかの所で先に無くなった行は、捨てたのと同じに言う', [await until(() => thrown.count(), 1), await fails(page)], [1, []]);
      quiet(page, '戻せない物');
      await page.context().close();
      same('残っていたのは、2件', left3.length, 2);

      // ログインしていない人。
      const rows = { trash: [left('route', uuid(1), route(1))] };
      const out = await leftOn(browser, rows, { session: NOBODY, look: { mode: 'open' } });
      await until(() => bins(out).then((all) => all?.length), 2);
      same('ログインしていなくても、入口の下に出る', [await button(out, 'Discordでログイン').count(), await bins(out)], [1, ['この端末のごみ箱 1件', EMPTY[1]]]);
      await show(out, 'trash');
      await stored(out, {}, { trash: [1] });
      await act(out, 'trash').click();
      same('もう無い物は、戻したと言わない', [await until(() => out.getByText('もう、戻してあるか、消えています').count(), 1), await out.getByText('ルート1を戻しました').count(), await values(out, 'route')], [1, 0, {}]);
      await stored(out, { trash: [{ ...rows.trash[0], n: 1 }] });
      await out.waitForTimeout(600);
      await act(out, 'trash').click();
      same('戻せる。戻し終えても、節は残る', [await until(() => bins(out), EMPTY), Object.keys(await values(out, 'route'))], [EMPTY, [uuid(1)]]);
      quiet(out, 'ログインしていない');
      await out.context().close();
      const empty = await account(browser, { session: NOBODY, look: { mode: 'open' } });
      await until(() => button(empty, 'Discordでログイン').count(), 1);
      await empty.waitForTimeout(500);
      same('戻す物が無ければ、ログインの入口だけ', await empty.locator(RESTORE).count(), 0);
      await empty.context().close();

      // 2台で、同じ項目を変えた。先に届いたほうが残り、あとのほうは、その端末の退避に入る。
      const cloud = cloudOf();
      const pc = await linked(browser, cloud);
      const phone = await linked(browser, cloud, UA.phone);
      await pc.route('**/api/sync', (route) => route.abort()); // 1台だけ、つながらない
      await box(pc, 'ルート').click();
      await until(async () => (await values(pc, 'publishChoices')).own?.route, false);
      await box(pc, 'ルート').click();
      await box(phone, 'ルート').click();
      await until(() => choices(cloud)?.route, false);
      await pc.unroute('**/api/sync');
      await until(async () => { await button(pc, 'もう一度試す').click({ timeout: 500 }).catch(() => {}); return syncing(pc); }, FINE);
      const LOST = [EMPTY[0], '書き換わる前のもの 1件（入らなかった変更 1件）'];
      same('先に届いたほうに合い、入らなかった変更が、残る', [await until(() => bins(pc), LOST), await box(pc, 'ルート').isChecked()], [LOST, false]);
      await show(pc, 'stash');
      same('何が入らなかったか', await lines(pc, 'stash'), ['ルート 公開する項目の選び · 時刻 に、ほかの端末の変更と重なって、入らなかった']);
      await act(pc, 'stash').click();
      same('戻せば、もう1台にも届く', [await until(() => box(pc, 'ルート').isChecked(), true), await until(() => choices(cloud)?.route, true)], [true, true]);
      quiet(pc, 'ぶつかった');
    },

    async 'アカウント：押すまぎわに、並びがずれる'(browser) {
      // ほかのタブで戻した分が、いちばん上に足される。
      const page = await leftOn(browser, {
        items: [item('route', uuid(1), route(1, 'いまの名前')), item('route', uuid(3), route(3, '書き換わる名前'))],
        trash: [left('route', uuid(3), route(3))],
        stash: [left('route', uuid(1), { name: '前の名前' }, { why: 'lost', whole: false }), left('run', uuid(4), { date: 5 }, { why: 'restored', whole: true })],
      });
      await until(() => bins(page).then((all) => all?.length), 2);
      await show(page, 'stash');
      await act(page, 'stash').click();
      await until(() => act(page, 'stash').textContent(), '捨てる');
      await settled(page);
      const beside = await page.context().newPage();
      await firstGoto(beside, `${FRAME}/account`);
      await until(() => bins(beside).then((all) => all?.length), 2);
      await show(beside, 'trash');
      await beside.waitForLoadState('networkidle'); // あとから届いた物で並びがずれると、そのすぐあとの押しは、受けない
      await settled(beside);
      const bin = await slip(act(page, 'stash', 1));
      await act(beside, 'trash').click();
      same('「戻す」の所に、上の行の「捨てる」が来た', [await bin(), await until(() => bins(beside).then((all) => all?.[0]), 'この端末のごみ箱 空です')], ['実走の記録を捨てる', 'この端末のごみ箱 空です']);
      await settled(page);
      same('ずれた直後は、捨てない', [(await lines(page, 'stash')).length, await act(page, 'stash', 1).textContent()], [3, '捨てる']);
      await act(page, 'stash', 1).click();
      same('間を置けば、捨てられる', await until(async () => (await lines(page, 'stash')).length, 2), 2);
      quiet(page, '戻すの並び');
      await page.context().close();

      // 画面へ戻って読み直したら、ほかの所で外した端末が、消えている。
      const cloud = cloudOf();
      const { devices } = cloud.person('a1');
      for (const i of [0, 1]) devices.set(`d${i}`, Date.now() + i);
      const pc = await linked(browser, cloud);
      await button(pc, 'つないだ端末を見る').click();
      const off = part(pc).locator('[data-devices] li button');
      await until(() => off.count(), 2);
      await settled(pc);
      await pc.setViewportSize({ width: 1280, height: 1600 }); // 送っていると、縮んだ分だけ戻り、指の下が同じ行のままのことがある
      const list = await slip(off.first());
      devices.delete('d0');
      await pc.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      same('外そうとした所に、次の端末の「外す」が来た', await list(), '種類の分からない端末を外す');
      await settled(pc);
      same('ずれた直後は、外さない', [cloud.count(UNLINK), devices.has('d1'), await off.count()], [0, true, 1]);
      await off.click();
      same('間を置けば、外せる', await until(() => devices.has('d1'), false), false);
      quiet(pc, '端末の並び');
    },

    async 'アカウント：戻す物が多い・長い・幅'(browser) {
      const LONG = '長'.repeat(60);
      const rows = { trash: Array.from({ length: 121 }, (_, i) => left('route', uuid(i + 1), route(i + 1, i === 120 ? LONG : undefined))), stash: [left('route', uuid(1), { name: 'W'.repeat(60) }, { why: 'lost', whole: false })] };
      for (const { what, large = false, ...options } of WIDTHS) {
        const page = await leftOn(browser, rows, options);
        if (large) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await until(() => bins(page).then((all) => all?.length), 2);
        await show(page, 'trash');
        await show(page, 'stash');
        same(`${what}：はじめは20件`, (await lines(page, 'trash')).length, 20);
        await button(page, '残りの101件を見る').press('Enter');
        same(`${what}：100件ずつ足す。焦点は、足した最初の行へ`, [await until(async () => (await lines(page, 'trash')).length, 120), await until(async () => (await focused(page))?.startsWith('ルート101（'), true), await button(page, '残りの1件を見る').count()], [120, true, 1]);
        await act(page, 'trash').click(); // 戻せた知らせが、長い名前でも、はみ出さない
        await until(async () => (await lines(page, 'trash')).length, 120);
        await still(page);
        same(`${what}：横に、はみ出さない`, await until(() => overflow(page), 0), 0);
        same(`${what}：押せる物は低くならず、字は切れない`, await page.evaluate(() => {
          const shown = [...document.querySelectorAll('[data-left] button, [data-left] p, [data-left] li')].filter((el) => el.checkVisibility());
          return [shown.filter((el) => el.matches('button') && el.getBoundingClientRect().height < 34).map((el) => el.textContent), shown.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent)];
        }), [[], []]);
        quiet(page, `戻すの節 ${what}`);
        await page.context().close();
      }
    },

    async 'アカウント：公開の記録に載っている1行'(browser) {
      const page = await account(browser);
      same('順位・編成・タイム・走者を、読み上げでも、そのまま読める', await until(() => read(page), line('4位')), line('4位'));
      same('自分の記録と、一覧を、1度ずつ読む。つないでいない端末では、同期の道は、呼ばない', [askedFor(page, 'records/own'), askedFor(page, 'records/shown'), page.api.asked.filter((name) => name.startsWith('sync'))], [1, 1, []]);
      quiet(page, 'ふつうの1行');
      await page.context().close();

      const coop = run('duo', 1_900_000, { who: ['me', 'Partner'], of: rules({ enkanomiya: true }, 'coop'), source: { site: 'src', id: 'abcd1234', low: false, mavuika: false } });
      const low = run('low', 1_900_000, { who: ['me'], team: null, source: { site: 'src', id: 'abcd1235', low: true, mavuika: false } });
      const old = run('old', 900_000, { who: ['me'], of: { kind: 'legacy', label: '古い決まり' }, team: null });
      const second = run('second', 1_700_000, { who: ['me'] });
      const DUO = `${HOLD}400EE NPuI · Co-op · 淵下宮1位${ALL_FOUR}31分40秒00Kanade / Partnerspeedrun.com`;
      /** @type {[string, object, string][]} */
      const cases = [
        ['同じ一覧に、いくつもあれば、上のほう', { 'records/own': own(mine(MINE), mine(second)), 'records/shown': whole(...OTHERS, MINE, second) }, `${HOLD}400EE NPuI · Solo4位${ALL_FOUR}28分20秒00Kanade`],
        ['ほかの場所から載せた、2人の記録', { 'records/own': own(mine(coop)), 'records/shown': whole(coop) }, DUO],
        ['編成の分からない、低凸の記録', { 'records/own': own(mine(low)), 'records/shown': whole(low) }, `${HOLD}400EE NPuI · Solo1位編成の記録なし31分40秒00Kanade低凸 · speedrun.com`],
        ['古い決まりの記録だけ：順位は、付かない', { 'records/own': own(mine(old)), 'records/shown': whole(...OTHERS, old) }, `${HOLD}旧規則 · 古い決まり順位なし編成の記録なし15分0秒00Kanade`],
        ['記録が無い', { 'records/own': own() }, `まだ載っている記録はありません${SAMPLE('Kanade')}`],
        ['取り下げた記録だけ', { 'records/own': own(mine(MINE, DROPPED)) }, `取り下げたので、載っている記録はありません${SAMPLE('Kanade')}`],
        ['管理者が隠した記録だけ', { 'records/own': own(mine(MINE, { hidden: true })) }, `管理者が隠しているので、載っている記録はありません${SAMPLE('Kanade')}`],
        ['記録の一覧を止めている', { 'records/shown': STOPPED }, `${HOLD}400EE NPuI · Solo順位なし${ALL_FOUR}32分46秒21Kanade順位は、メンテナンス中です`],
        ['自分の記録を見る機能を止めている', { 'records/own': STOPPED }, `ホームに載ると、こう出ます${SAMPLE('Kanade')}自分の記録は、メンテナンス中です`],
      ];
      for (const [what, api, want] of cases) {
        const one = await account(browser, { api });
        same(what, await until(() => read(one), want), want);
        same(`${what}：一覧を読むのは、出ている記録があるときだけ`, askedFor(one, 'records/shown') > 0, want.startsWith(HOLD));
        quiet(one, what);
        await one.context().close();
      }

      // 読めなかったら、その場で、もう一度。
      const far = await account(browser, { api: { 'records/own': null } });
      const LOST = `ホームに載ると、こう出ます${SAMPLE('Kanade')}自分の記録を、いま読めませんもう一度`;
      same('自分の記録が、届かない', await until(() => read(far), LOST), LOST);
      const heard = await hearing(far);
      // 答えを止めておいて、続けて押す。
      const held = [];
      let isHeld = true;
      await far.route('**/api/records/own', async (route) => { if (isHeld) await new Promise((r) => held.push(r)); await route.fallback(); });
      await button(far, 'もう一度').dblclick();
      isHeld = false;
      for (const go of held) go();
      const AGAIN = ['自分の記録を、いま読めません'];
      same('また届かなかったことを、読み上げに伝える', await until(heard, AGAIN), AGAIN);
      same('また届かなければ、知らせは、そのまま。続けて押しても、読むのは1度', [askedFor(far, 'records/own'), await read(far)], [2, LOST]);
      far.api['records/own'] = own(mine(MINE));
      far.api['records/shown'] = null;
      await button(far, 'もう一度').press('Enter');
      const HALF = `${HOLD}400EE NPuI · Solo順位なし${ALL_FOUR}32分46秒21Kanade順位を、いま読めませんもう一度`;
      same('一覧だけが届かない：順位なしで、1行を見せる', await until(() => read(far), HALF), HALF);
      same('読めないものが替わったら、替わったほうを伝える', await until(heard, [...AGAIN, '順位を、いま読めません']), [...AGAIN, '順位を、いま読めません']);
      same('消えたボタンの焦点は、近くの物へ', await until(() => far.evaluate(() => document.activeElement !== document.body), true));
      far.api['records/shown'] = whole(...OTHERS, MINE);
      await button(far, 'もう一度').press('Enter');
      same('読めたら、順位が出る', await until(() => read(far), line('4位')), line('4位'));
      same('読めたときは、読めないと言わない', await heard(), [...AGAIN, '順位を、いま読めません']);
      quiet(far, '読めなかった');

      // 載ったばかりで、一覧に、まだ無い。
      const late = await account(browser, { api: { 'records/shown': whole(...OTHERS) } });
      same('一覧に、まだ無ければ、1度だけ読み直して、順位なしで見せる', [await until(() => read(late), HALF), askedFor(late, 'records/own'), askedFor(late, 'records/shown')], [HALF, 2, 2]);

      // 届くまでの面と、届いた物の、高さの差（字の大きさで割る）。
      for (const [what, options, size] of /** @type {[string, object, number][]} */ ([['PC', { width: 1280 }, 16], ['スマホ', { width: 390, height: 780 }, 16], ['PCで、字が2倍', { width: 1280 }, 32], ['スマホで、字が2倍', { width: 390, height: 780 }, 32], ['細くした窓で、字が1.5倍', { width: 600 }, 24], ['細くした窓で、字が2倍', { width: 600 }, 32]])) {
        const moved = [];
        for (const records of [own(mine(MINE)), own()]) {
          let go = () => {};
          const held = new Promise((done) => (go = () => done(undefined)));
          const one = await account(browser, { ...options, api: { 'records/own': records }, before: (page) => page.route('**/api/records/own', async (route) => { await held; await route.fallback(); }) });
          await one.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, size);
          const tall = () => one.evaluate(() => document.querySelector('main [aria-busy]').getBoundingClientRect().height);
          await until(() => waiting(one).count(), 1);
          const bone = await tall();
          go();
          await until(() => waiting(one).count(), 0);
          moved.push(Math.abs((await tall()) - bone) / size);
          await one.context().close();
        }
        same(`${what}：自分の記録が届いても（あるとき・無いとき）、下の節は、字の高さの4倍より動かない`, moved.map((times) => times <= 4 || times), [true, true]);
      }

      // ログインの答えが、届かない（前に入れた人）。
      const gone = await account(browser);
      await until(() => read(gone), line('4位'));
      await serve(gone, { session: null });
      await gone.reload();
      same('だれか分からない：つながらないことと、もう一度だけ', [await until(() => gone.getByRole('main').getByText('つながりません').count(), 1), await button(gone, 'ログアウト').count(), await box(gone, 'ルート').count()], [1, 0, 0]);
      await serve(gone, { session: WHO() });
      await gone.getByRole('main').getByRole('button', { name: 'もう一度' }).click();
      same('つながれば、いつもの画面', await until(() => read(gone), line('4位')), line('4位'));
    },

    async 'アカウント：名前を直す'(browser) {
      const page = await account(browser);
      const sent = bodies(page, 'records/name');
      await until(() => read(page), line('4位'));
      await button(page, '名前を変える').focus();
      await page.keyboard.press('Enter');
      same('鉛筆で、その場に欄が開き、焦点が移る', [await until(() => focused(page), '日本語名'), await texts(page)], ['日本語名', ['かなで', 'Kanade']]);
      const save = button(page, '保存する');
      same('前と同じ名前は、保存できない。公開の記録の名前も変わることを、言う', [await save.isDisabled(), await page.getByText('公開の記録に出る名前も変わります').count()], [true, 1]);
      await field(page, 'ローマ字').fill('Tsuki');
      same('打っているあいだ、下の1行の名前が変わる', await until(() => read(page), line('4位', 'Tsuki')), line('4位', 'Tsuki'));
      for (const [ja, romaji, text] of [['か'.repeat(13), 'Tsuki', '12文字までにしてください'], ['かなで', 'つき', '半角の英字で入れてください'], ['かなで', 'K'.repeat(17), '16文字までにしてください'], ['かなで', '', null]]) {
        await field(page, '日本語名').fill(ja);
        await field(page, 'ローマ字').fill(romaji);
        const shown = line('4位', romaji === 'Tsuki' ? 'Tsuki' : 'ROMAJI');
        same(`${text ?? '空'}：保存できない。まだ出せる形でない名前は、1行に出さない`, [text === null ? 0 : await until(() => page.getByText(text).count(), 1), await save.isDisabled(), await until(() => read(page), shown)], [text === null ? 0 : 1, true, shown]);
      }
      await button(page, 'やめる').click();
      same('やめれば、もとの名前。焦点は、鉛筆へ', [await until(() => read(page), line('4位')), await until(() => focused(page), '名前を変える'), sent], [line('4位'), '名前を変える', []]);

      // 断られたとき。書いた字は、どれも残る。
      await edit(page, 'つき', 'Tsuki');
      /** @type {[string, object | null, string][]} */
      const refusals = [
        ['届かない', null, 'つながりませんでした。もう一度、押してください。'],
        ['きょうの分が、もう無い', json(200, { refused: 'today' }), '名前を変えられるのは、1日5回までです。'],
        ['記録の機能を止めている', STOPPED, '名前の変更は、メンテナンス中です'],
        ['使えない名前', json(400, { error: 'bad-request' }), 'この名前は、使えません。'],
        ['続けて送りすぎた', json(429, { error: 'busy' }, { 'retry-after': '5' }), 'いまは、変えられませんでした。少し待って、もう一度、押してください。'],
      ];
      /** いま出ている訳と、読み上げに割り込む文の、全部。 */
      const told = async () => [(await Promise.all(refusals.map(async ([what, , text]) => ((await page.getByRole('main').getByText(text).count()) > 0 ? [what] : [])))).flat(), (await page.getByRole('main').getByRole('alert').allTextContents()).filter(Boolean)];
      for (const [what, answer, text] of refusals) {
        const want = [[what], answer === STOPPED ? [] : [text]];
        page.api['records/name'] = answer;
        await save.click();
        same(`${what}：その訳だけを言い、字を残す`, [await until(told, want), await texts(page)], [want, ['つき', 'Tsuki']]);
      }
      for (const [what, answer] of refusals.slice(2, 4)) {
        page.api['records/name'] = answer;
        await save.click();
        await until(async () => (await told())[0], [what]);
        await button(page, 'やめる').click();
        await edit(page, 'つき', 'Tsuki');
        same(`${what}：やめて、また開けば、前の訳は無い`, await told(), [[], []]);
      }
      // 続けて2度押しても、要求は1つ。
      const let_go = await hold(page, '**/api/records/name');
      page.api['records/name'] = named('つき', 'Tsuki');
      sent.length = 0;
      await field(page, 'ローマ字').press('Enter');
      await field(page, 'ローマ字').press('Enter');
      await save.evaluate((el) => el.click());
      let_go();
      same('変わったら、大きな名前も、1行の名前も、すぐ替わる。焦点は、鉛筆へ', [await until(() => read(page), line('4位', 'Tsuki')), await until(() => page.locator('main p.voice-figure').first().textContent(), 'Tsuki'), await until(() => focused(page), '名前を変える')], [line('4位', 'Tsuki'), 'Tsuki', '名前を変える']);
      same('だれのつもりかを書いて、1度だけ送る', sent, [{ body: { name: { ja: 'つき', romaji: 'Tsuki' } }, account: 'a1' }]);
      same('済んだことを、知らせる', await until(async () => (await page.getByText('名前を変えました').count()) > 0, true));
      await menu(page).click();
      same('総合メニューの名前も、替わる', await until(() => sheet(page).getByText('つき').count(), 1), 1);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'detached' });
      quiet(page, '名前を直す');

      // 書きかけは、消える前に尋ねる。変えていなければ、尋ねない。
      await edit(page);
      await link(page, 'ホーム').first().click();
      await page.locator('[data-rows]').waitFor();
      await page.goBack();
      await until(() => read(page), line('4位', 'Tsuki'));
      await edit(page, 'つき', 'Tsukiko');
      await link(page, 'ホーム').first().click();
      await button(page, '入力を続ける').click();
      same('書きかけがあれば、移る前に尋ねる', await texts(page), ['つき', 'Tsukiko']);
      await page.context().close();

      // 答えを待つあいだに、また打つ・ほかへ移る。
      const busy = await account(browser);
      await until(() => read(busy), line('4位'));
      const isAt = (locator) => locator.evaluate((el) => el === document.activeElement);
      /** 保存を頼み、答えを待たせる。返すもの：答えを通す関数。 */
      const asked = async () => {
        const answer = await hold(busy, '**/api/records/name');
        await Promise.all([busy.waitForRequest('**/api/records/name'), button(busy, '保存する').click()]);
        return answer;
      };
      busy.api['records/name'] = named('つき', 'Tsuki');
      await edit(busy, ' かなで ', 'Kanade ');
      same('前や後ろに空きを足しただけでは、保存できない', await button(busy, '保存する').isDisabled(), true);
      await field(busy, '日本語名').fill('つき');
      await field(busy, 'ローマ字').fill('Tsuki');
      const first = await asked();
      await field(busy, 'ローマ字').fill('Tsukiyo');
      first();
      await busy.getByText('名前を変えました').first().waitFor();
      same('待つあいだに打った字は、欄ごと残り、また保存できる', [await texts(busy), await button(busy, '保存する').isEnabled(), await isAt(field(busy, 'ローマ字'))], [['つき', 'Tsukiyo'], true, true]);
      busy.api['records/name'] = named('つき', 'Tsukiyo');
      const second = await asked();
      await box(busy, 'ルート').focus();
      second();
      same('待つあいだに、ほかへ移っていたら、焦点は動かさない', [await until(() => button(busy, '名前を変える').count(), 1), await isAt(box(busy, 'ルート'))], [1, true]);
      quiet(busy, '待つあいだ');
      await busy.context().close();

      // 名前決めで断られて、中へ入った（ほかの端末で決めて、きょうは、もう変えられない）。
      const refused = await account(browser, { session: WHO({ name: null }), api: { 'records/name': json(200, { refused: 'today' }) } });
      await button(refused, 'はじめる').click();
      await field(refused, '日本語名').fill('つき');
      await field(refused, 'ローマ字').fill('Tsuki');
      await serve(refused, { session: WHO() });
      await button(refused, 'はじめる').click();
      await until(() => read(refused), line('4位'));
      const before = (await fails(refused)).length;
      await serve(refused, { 'records/name': named('つき', 'Tsuki') });
      await edit(refused, 'つき', 'Tsuki');
      await button(refused, '保存する').click();
      same('その訳は、あとで名前を変えられたら、下がる', [before, await until(() => read(refused), line('4位', 'Tsuki')), await until(() => fails(refused), [])], [1, line('4位', 'Tsuki'), []]);
      quiet(refused, '名前決めで断られた');
      await refused.context().close();

      // 答えが来ないときは、10秒で、やめる。
      const hung = await account(browser);
      await until(() => read(hung), line('4位'));
      for (const name of ['name', 'own']) await hung.route(`**/api/records/${name}`, () => {});
      await hung.reload();
      await edit(hung, 'つき', 'Tsuki');
      await button(hung, '保存する').click();
      for (const text of ['つながりませんでした。もう一度、押してください。', '自分の記録を、いま読めません']) same(`答えが来なければ、届かなかったとする：${text}`, await until(() => hung.getByText(text).count(), 1), 1);
      await hung.context().close();

      // 名前だけが、読めない。
      const blank = await account(browser, { session: WHO({ name: undefined }) });
      same('名前を読めなければ、そう言う', [await until(() => blank.getByRole('main').getByText('名前を、いま読めません').count(), 1), await button(blank, '名前を変える').count()], [1, 0]);
      await serve(blank, { session: WHO() });
      await button(blank, 'もう一度').click();
      same('読み直して、読めれば、いつもの形', await until(() => read(blank), line('4位')), line('4位'));
      quiet(blank, '名前を読めない');
    },

    async 'アカウント：直しているあいだに、ほかのタブで替わる'(browser) {
      const page = await account(browser);
      await until(() => read(page), line('4位'));
      await edit(page);
      await ring(page, WHO({ name: { ja: 'つき', romaji: 'Tsuki' } }));
      same('まだ触っていなければ、欄も、新しい名前になる', await until(() => texts(page), ['つき', 'Tsuki']), ['つき', 'Tsuki']);
      await field(page, 'ローマ字').fill('Hoshi');
      await ring(page, WHO({ name: { ja: 'そら', romaji: 'Sora' } }));
      await menu(page).click();
      const others = await until(() => sheet(page).getByText('そら').count(), 1);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'detached' });
      same('総合メニューの名前が替わっても、触っていれば、書いた字を残す', [others, await texts(page)], [1, ['つき', 'Hoshi']]);
      await ring(page, NOBODY);
      await cover(page).waitFor();
      await ring(page, WHO({ name: { ja: 'そら', romaji: 'Sora' } }));
      await cover(page).waitFor({ state: 'detached' });
      same('ログインが切れて、同じ人で入り直せば、続きから', await texts(page), ['つき', 'Hoshi']);
      // 送ったら、別の人に替わっていた。
      page.api['records/name'] = json(403, { error: 'other-account' });
      await serve(page, { session: WHO({ id: 'a2', name: { ja: 'べつ', romaji: 'Betsu' } }) });
      page.api['records/own'] = own();
      await button(page, '保存する').click();
      const OTHER = `まだ載っている記録はありません${SAMPLE('Betsu')}`;
      same('別の人に替わっていたら、変えずに、その人の画面へ。書きかけは、残さない', [await until(() => read(page), OTHER), await field(page, 'ローマ字').count(), await page.getByText('ほかのタブでログインが替わったので、名前は変えていません。').count() > 0], [OTHER, 0, true]);
      same('別の人に替わっても、焦点は、画面の中に残る', await until(() => page.evaluate(() => document.activeElement !== document.body), true));
      page.api['records/name'] = named('べつ', 'Betsuno');
      await edit(page, undefined, 'Betsuno');
      await button(page, '保存する').click();
      same('その人の名前を、変えられる。前の失敗の知らせは、下がる', [await until(() => read(page), `まだ載っている記録はありません${SAMPLE('Betsuno')}`), await until(() => fails(page), [])], [`まだ載っている記録はありません${SAMPLE('Betsuno')}`, []]);
      quiet(page, 'ほかのタブで替わる');
      await page.context().close();

      // 名前の答えを待つあいだに替わる。答えは、あとから届く。
      const [BETSU, SORA] = [{ ja: 'べつ', romaji: 'Betsu' }, { ja: 'そら', romaji: 'Sora' }];
      const big = (at) => at.locator('main p.voice-figure').first().textContent();
      for (const [what, session, name] of [['別の人に', WHO({ id: 'a2', name: BETSU }), BETSU], ['同じ人が、また変えた名前に', WHO({ name: SORA }), SORA]]) {
        const slow = await account(browser);
        await until(() => read(slow), line('4位'));
        const answer = await hold(slow, '**/api/records/name');
        slow.api['records/name'] = named('つき', 'Tsuki');
        await edit(slow, 'つき', 'Tsuki');
        await Promise.all([slow.waitForRequest('**/api/records/name'), button(slow, '保存する').click()]);
        await ring(slow, session);
        await menu(slow).click();
        await sheet(slow).getByText(name.ja).waitFor();
        await slow.keyboard.press('Escape');
        await sheet(slow).waitFor({ state: 'detached' });
        const replied = slow.waitForResponse('**/api/records/name');
        answer();
        await replied;
        await still(slow);
        same(`待つあいだに、${what}替わっていたら、遅れた答えの名前は出さない`, [await until(() => big(slow), name.romaji), await slow.getByText('名前を変えました').count()], [name.romaji, 0]);
        quiet(slow, `待つあいだに、${what}`);
        await slow.context().close();
      }

      // 名前を決めずに入った人。
      const late = await account(browser, { session: WHO({ name: null }), api: { 'records/name': STOPPED, 'records/own': json(200, { runner: null, records: [], requests: [], notices: [] }) } });
      await button(late, 'はじめる').click();
      await field(late, '日本語名').fill('つき');
      await field(late, 'ローマ字').fill('Tsuki');
      await button(late, 'はじめる').click();
      await button(late, '名前は、あとで決める').click();
      await late.locator('[data-rows]').waitFor();
      await menu(late).click();
      await sheet(late).getByRole('link', { name: 'アカウント・設定' }).click();
      same('名前がまだの人には、はじめから欄を出す。やめるは、無い', [await until(() => button(late, '決める').count(), 1), await button(late, 'やめる').count(), await until(async () => (await heading(late).textContent()), 'まだ載っている記録はありません')], [1, 0, 'まだ載っている記録はありません']);
      late.api['records/name'] = named('つき', 'Tsuki');
      await field(late, '日本語名').fill('つき');
      await field(late, 'ローマ字').fill('Tsuki');
      await button(late, '決める').click();
      same('決めたら、いつもの形', await until(() => button(late, '名前を変える').count(), 1), 1);
      quiet(late, '名前がまだ');
    },

    async 'アカウント：申請で最初から公開するもの'(browser) {
      const page = await account(browser);
      const group = page.getByRole('region', { name: '申請で最初から公開するもの' });
      await group.waitFor();
      same('はじめは、4つとも、公開する', [await until(() => checked(page), [true, true, true, true]), await group.getByRole('checkbox').count()], [[true, true, true, true], 4]);
      const tab = await page.context().newPage();
      await firstGoto(tab, `${FRAME}/account`);
      await until(() => checked(tab), [true, true, true, true]);
      await box(page, 'ルート').click();
      await box(page, '聖遺物').focus();
      await page.keyboard.press('Space');
      same('押した物だけが替わる', await until(() => checked(page), [true, false, true, false]), [true, false, true, false]);
      // ほかのタブに出たら、保存に入っている（入る前に読み込み直すと、消える）。
      same('ほかのタブにも、すぐ出る', await until(() => checked(tab), [true, false, true, false]), [true, false, true, false]);
      await page.reload();
      await group.waitFor();
      same('端末に残る', await until(() => checked(page), [true, false, true, false]), [true, false, true, false]);
      // 続けて、速く押す。
      await box(page, '区間タイム').evaluate((el) => { el.click(); el.click(); el.click(); });
      same('続けて押しても、押した数のとおり', await until(() => checked(page), [false, false, true, false]), [false, false, true, false]);
      // ほかのタブで、別の項目を。
      await until(() => checked(tab), [false, false, true, false]);
      await box(tab, '鶴観の配置').click();
      same('ほかのタブで替えた分が、すぐ出る', await until(() => checked(page), [false, false, false, false]), [false, false, false, false]);
      await Promise.all([box(page, 'ルート').click(), box(tab, '聖遺物').click()]);
      const BOTH = [false, true, false, true];
      same('2つのタブで、別々の項目を替えても、どちらも残る', [await until(() => checked(page), BOTH), await until(() => checked(tab), BOTH)], [BOTH, BOTH]);
      await box(tab, 'ルート').click();
      same('ここで押した項目を、ほかのタブが替えても、すぐ出る', await until(() => checked(page), [false, false, false, true]), [false, false, false, true]);
      same('サーバーには、送らない', page.api.asked.filter((name) => /^sync|records\/(send|name)/.test(name)), []);
      quiet(page, '公開の選び');
      await page.context().close();

      // 端末に残せない。
      const full = await account(browser, FILLING);
      const ALL = [true, true, true, true];
      await until(() => checked(full), ALL);
      await full.evaluate(() => { globalThis.isFull = true; });
      await box(full, 'ルート').click();
      same('残せなければ、そう言って、もとに戻す', [await until(async () => (await full.getByText('変えられませんでした。もう一度、押してください。').count()) > 0, true), await until(() => checked(full), ALL)], [true, ALL]);
      await full.evaluate(() => { globalThis.isFull = false; });
      await box(full, 'ルート').click();
      const ONE = [true, false, true, true];
      same('残せるようになったら、選べる。前の失敗の知らせは、下がる', [await until(() => checked(full), ONE), await until(() => fails(full), [])], [ONE, []]);
      await kept(full, 'publishChoices');
      await full.reload();
      same('読み込み直しても、残る', await until(() => checked(full).catch(() => null), ONE), ONE);
      await full.evaluate(() => { globalThis.isFull = true; });
      await box(full, 'ルート').click();
      await until(() => fails(full).then((all) => all.length), 1);
      await ring(full, WHO({ name: { ja: 'つき', romaji: 'Tsuki' } }));
      await until(() => full.locator('main p.voice-figure').first().textContent(), 'Tsuki');
      await settled(full);
      same('同じ人の、名前だけが替わったら、できなかった知らせは、残る', (await fails(full)).length, 1);
      await ring(full, WHO({ id: 'a2' }));
      same('別の人に替わったら、前の人の、できなかった知らせは、下がる', await until(() => fails(full), []), []);
      await full.context().close();

      const none = await account(browser, { before: (p) => p.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('開けない', 'SecurityError'); }; }) });
      same('保存が使えなければ、選びを見せずに、そう言う', [await until(() => none.getByText('この端末の保存を、いま使えません').count(), 1), await none.getByRole('main').getByRole('checkbox').count()], [1, 0]);
      quiet(none, '保存が使えない');
    },

    async 'アカウント：ログアウト・初めて開いたとき'(browser) {
      const page = await account(browser);
      await until(() => read(page), line('4位'));
      same('Discord は、ログインに使っていることだけ。外すボタンは無い', [await page.getByRole('region', { name: '連携' }).textContent(), await page.getByRole('region', { name: '連携' }).getByRole('button').count()], ['連携Discord ログインに使っています', 0]);
      await edit(page, 'つき', 'Tsuki');
      await button(page, 'ログアウト').click();
      await button(page, '入力を続ける').click();
      same('書きかけがあれば、尋ねる。やめれば、ログインも、そのまま', [await texts(page), page.api.asked.includes('session/sign-out')], [['つき', 'Tsuki'], false]);
      await button(page, 'ログアウト').click();
      await button(page, '消して移る').click();
      same('ログアウトしたら、入口へ', [await until(() => page.locator('[data-stage]').count(), 1), await cover(page).count(), await button(page, 'ログアウト').count()], [1, 0, 0]);
      quiet(page, 'ログアウト');
      await page.context().close();

      const free = await account(browser, { look: { mode: 'open' } });
      await until(() => read(free), line('4位'));
      await button(free, 'ログアウト').click();
      same('だれでも見られる形では、ログインの入口だけになる。焦点は、画面の中に残る', [await until(() => button(free, 'Discordでログイン').count(), 1), await box(free, 'ルート').count(), await until(() => free.evaluate(() => document.activeElement !== document.body), true)], [1, 0, true]);
      quiet(free, 'だれでも見られる形');

      const first = await account(browser, { look: { firsts: true } });
      const TOLD = '名前と、申請で公開するものを、ここで変えられます';
      same('初めて開いたら、できることを1文で言う', await until(async () => (await first.getByText(TOLD).count()) > 0, true));
      await until(() => read(first), line('4位'));
      await kept(first, 'firstTimes');
      await first.reload();
      await until(() => read(first), line('4位'));
      // 出る物は、画面と同じコマで出る（あとから出ることは無い）。
      await still(first);
      same('2度めは、言わない', await first.getByText(TOLD).count(), 0);
      quiet(first, '初めて開いた');
      await first.context().close();

      const passer = await account(browser, { session: NOBODY, look: { mode: 'open', firsts: true } });
      await button(passer, 'Discordでログイン').waitFor();
      await still(passer);
      const early = await passer.getByText(TOLD).count();
      await ring(passer, WHO());
      same('ログインの前は、言わない。入ったら、言う', [early, await until(async () => (await passer.getByText(TOLD).count()) > 0, true)], [0, true]);
      quiet(passer, 'ログインの前');
    },

    async 'アカウント：幅・字の大きさ・低い画面・動きを減らす・色をまとめて替える'(browser) {
      const LONG = { ja: 'か'.repeat(12), romaji: 'W'.repeat(16) };
      const wide = run('mine', 35_999_990, { who: ['me', 'other'], loadExcludedMs: 35_999_980, of: rules({ enkanomiya: true }, 'coop'), source: { site: 'src', id: 'abcd1234', low: true, mavuika: false } });
      wide.runners[1].name.romaji = 'M'.repeat(16);
      const MANY = Array.from({ length: 1233 }, (_, i) => run(`x${i}`, 60_000 + i, { of: wide.summary.rules }));
      /** @type {[string, object, boolean?][]} */
      const sizes = [['PC', { width: 1280 }], ['広いPC', { width: 1920 }], ['区切りの幅', { width: 768 }], ['スマホ', { width: 390, height: 780 }], ['320px', { width: 320, height: 640 }], ['字が2倍', { width: 390, height: 780 }, true], ['PCで、字が2倍', { width: 1280 }, true], ['横向き', { width: 740, height: 340 }], ['動きを減らす', { width: 390, height: 780, reducedMotion: 'reduce' }], ['色をまとめて替える', { width: 390, height: 780, forcedColors: 'active' }]];
      for (const [what, options, large] of sizes) {
        for (const { which, one, name } of [{ which: 'ふつう', one: MINE, name: NAME }, { which: '長い', one: wide, name: LONG }]) {
          const page = await account(browser, { ...options, session: WHO({ name }), api: { 'records/own': own(mine(one)), 'records/shown': whole(...(one === wide ? MANY : OTHERS), one) } });
          if (large) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
          same(`${what} ${which}：読める`, await until(async () => (await read(page))?.startsWith(HOLD), true));
          for (const editing of [false, true]) {
            const at = `${what} ${which}${editing ? '（直している）' : ''}`;
            if (editing) await edit(page);
            await still(page);
            same(`${at}：横に、はみ出さない`, await until(() => overflow(page), 0), 0);
            const odd = await page.evaluate(() => {
              const shown = [...document.querySelectorAll('main button, main input, main p, main h2, main label')].filter((el) => el.checkVisibility() && !el.closest('.sr-only'));
              return { small: shown.filter((el) => el.matches('button, label') && el.closest('label, button') === el && !el.htmlFor && el.getBoundingClientRect().height < 34).map((el) => el.textContent), cut: shown.filter((el) => el.matches('p, h2, button, label') && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent) };
            });
            same(`${at}：押せる物は低くならず、字は切れない`, odd, { small: [], cut: [] });
          }
          same(`${what} ${which}：順位は1行で、1行の中の物は、どれも枠に収まる`, await page.evaluate(() => {
            const rank = document.querySelector('main p.voice-rank');
            const figure = document.createRange();
            figure.selectNodeContents([...rank.childNodes].find((one) => one.nodeType === Node.TEXT_NODE));
            const edge = rank.parentElement.getBoundingClientRect().right - 2;
            return [figure.toString(), new Set([...figure.getClientRects()].map(({ top }) => Math.round(top))).size, [...rank.parentElement.querySelectorAll('*')].filter((el) => !el.closest('.sr-only') && el.getBoundingClientRect().right > edge).map((el) => el.textContent)];
          }), [which === '長い' ? '1234' : '4', 1, []]);
          const rows = (selector) => page.evaluate((s) => { const tops = [...document.querySelectorAll(s)].map((el) => Math.round(el.getBoundingClientRect().top / 8)); return [...new Set(tops)].map((top) => tops.filter((one) => one === top).length); }, selector);
          const four = await rows('main [role=checkbox], main input[type=checkbox]');
          same(`${what} ${which}：4つの選びは、1つだけ次の行に残らない（${four}）`, four.length === 4 || new Set(four).size === 1);
          same(`${what} ${which}：やめると保存するは、同じ行に並ぶ`, await page.evaluate(() => { const [quit, save] = ['やめる', '保存する'].map((name) => [...document.querySelectorAll('main button')].find((el) => el.textContent === name).getBoundingClientRect()); return save.left > quit.left && Math.abs(save.top + save.height / 2 - quit.top - quit.height / 2) < 4; }));
          const faces = await page.evaluate(() => [...(document.querySelector('main [role=img]')?.children ?? [])].map((el) => Math.round(el.getBoundingClientRect().width)));
          same(`${what} ${which}：4人の顔が、つぶれない`, [faces.length, faces.every((width) => width >= 32)], [4, true]);
          if (options.forcedColors && (await page.evaluate(() => matchMedia('(forced-colors: active)').matches))) {
            same('色をまとめて替える設定でも、主役の1行に、枠が残る', await page.evaluate(() => getComputedStyle(document.querySelector('main [role=img]').parentElement).borderTopWidth), '2px');
          }
          quiet(page, `${what} ${which}`);
          await page.context().close();
        }
      }
      // キーだけで、終わりまで。焦点のある物は、隠れない。
      const keys = await account(browser, { ...UA.pc, width: 390, height: 600 });
      await until(() => read(keys), line('4位'));
      const SYNCED = ['バックアップする', 'スマホをつなぐ', 'つないだ端末を見る'];
      await until(() => button(keys, SYNCED[0]).count(), 1); // 1行とは、別に届く
      await until(() => keys.getByRole('checkbox').count(), ITEMS.length); // 1行とは、別に届く
      await button(keys, '名前を変える').focus();
      const walked = [];
      await until(() => button(keys, COPY).count(), 1);
      const LAST = ['ログアウト', COPY, '退会する'];
      for (let i = 0; i < 5 + SYNCED.length + LAST.length; i++) {
        walked.push([await focused(keys), await until(async () => (await shownOf(keys)) > 0.9, true)]); // WebKit は、少しあとから送る
        await keys.keyboard.press(engine() === 'webkit' ? 'Alt+Tab' : 'Tab');
      }
      same('キーで、上から順に回れる', walked, [['名前を変える', true], ...SYNCED.map((name) => [name, true]), ...[...ITEMS, ...LAST].map((name) => [name, true])]);
    },
  };
}
