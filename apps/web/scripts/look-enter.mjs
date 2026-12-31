// 入口・名前決め・入室していない人に入口だけを見せる関所（DK-0172・DK-0173）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// ほかの確かめは、関所の無い形（look.mode の既定が `open`）で動く。ここだけが、形を替える。

export function enterChecks({ FRAME, open, hold, serve, askAgain, depart, vanished, renew, reloaded, loadsOf, same, until, still, at, link, menu, sheet, y, scrollTo, ready, quiet: noTrouble, overflow, healthy, record, json, NOBODY, engine, shutStore }) {
  const KEY = 'sample-token-0000000000001'; // 作り物
  /** 見本の応答のヘッダーは、どの環境でも同じ行だけなので、環境ごとに決める、ゲームの画像の置き場所を、読めない。名前決めの見え方が、頭文字で出る。 */
  const quiet = (page, what) => noTrouble({ troubles: page.troubles.filter((text) => !text.includes('localhost:8281')) }, what);
  const WHO = (more = {}) => json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null, name: { ja: '走者', romaji: 'Runner' }, admin: false, ...more });
  const NEW = WHO({ name: null });
  const WAITING = WHO({ admitted: false, name: null });
  const card = (page) => page.locator('[data-stage]');
  const title = (page) => page.evaluate(() => [...document.querySelectorAll('[data-stage] h1')].find((el) => el.checkVisibility())?.textContent ?? null).catch(() => null);
  const titled = (page, want) => until(() => title(page), want);
  const path = (page) => page.evaluate(() => location.pathname + location.search + location.hash);
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const field = (page, name) => page.getByRole('textbox', { name, exact: true });
  const cover = (page) => page.locator('[data-cover]');
  const token = (page) => field(page, 'アクセストークン');
  const inside = (page) => page.evaluate(() => localStorage.getItem('erd:inside'));
  /** 関所のある形で、開く。got：読みに行った束の名前。said：コンソールに出た字。 */
  async function enter(browser, href, { session = NOBODY, mode = 'approval', look, api, before, ...options } = {}) {
    const got = [];
    const said = [];
    const page = await open(browser, href, {
      ...options,
      look: { mode, ...look },
      api: { session, 'login/key': json(200, { opens: true }), 'login/discord': json(200, { url: 'https://discord.com/oauth2/authorize?x=1', keyed: true }), ...api },
      before: async (p, context) => {
        p.on('request', (r) => { const name = /\/assets\/([a-z-]+?)-[\w-]{8}\.js/.exec(r.url())?.[1]; if (name) got.push(name); });
        p.on('console', (m) => said.push(m.text()));
        await before?.(p, context);
      },
    });
    return Object.assign(page, { got, said });
  }
  /** 中の束（ホームの画面・分けた画面・端末の側）を、読みに行ったか。 */
  const deep = (page) => page.got.filter((name) => ['home', 'late', 'device-side'].includes(name));
  /** 要求の本文を、集める。 */
  const bodies = (page, name) => { const all = []; page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/${name}`) all.push({ body: r.postDataJSON(), account: r.headers()['x-account'] ?? null }); }); return all; };
  /** 出ている、失敗の知らせの数。 */
  const failing = (page) => page.locator('[data-notice=fail]:not([data-leaving])').count();
  /** 画面に戻ったことにして、聞き直させる。 */
  const wake = (page, session) => askAgain(page, session && { session });
  /** ほかのタブで、ログインが替わったことにする。 */
  const ring = async (page, session) => { await serve(page, { session }); await page.evaluate(() => { const bell = new BroadcastChannel('erd:session'); bell.postMessage('changed'); bell.close(); }); };
  /** 焦点が、札の題にあるか（WebKit は、押したボタンでなく、中身の面に焦点を置く。面に残っていれば、そのまま）。 */
  const rested = (page) => page.evaluate(() => ['H1', 'MAIN'].includes(document.activeElement?.tagName ?? ''));
  /** 出てはいけない物が、1コマでも出たか。 */
  const watch = (selector) => (p) => p.addInitScript((wanted) => { globalThis.seen = 0; const look = () => { if (document.querySelector(wanted)) globalThis.seen++; requestAnimationFrame(look); }; look(); }, selector);
  const seen = (page) => page.evaluate(() => globalThis.seen);
  const slow = (page, name, ms) => page.route(`**/api/${name}`, async (route) => { await new Promise((r) => setTimeout(r, ms)); await route.fallback(); });
  /** はじめの1回だけ、答えも、誤りも返さない（電波の切れた所で出した要求）。 */
  const hang = (page, name) => { let first = true; return page.route(`**/api/${name}`, (route) => { if (!first) return route.fallback(); first = false; }); };
  const kept = (value) => (_, context) => context.addInitScript((v) => { if (!sessionStorage.getItem('set')) { localStorage.setItem('erd:inside', v); localStorage.setItem('erd:held', '1'); sessionStorage.setItem('set', '1'); } }, value);
  const both = (...all) => async (...given) => { for (const one of all) await one(...given); };
  /** 鍵が、残っていてよい所（入力の欄・要求の本文）のほかに、無いか。 */
  const traces = (page) => page.evaluate((key) => ({ url: location.href.includes(key), state: JSON.stringify(history.state)?.includes(key) ?? false, local: JSON.stringify(Object.entries(localStorage)).includes(key), tab: JSON.stringify(Object.entries(sessionStorage)).includes(key), title: document.title.includes(key), cookie: document.cookie.includes(key) }), KEY);
  const CLEAN = { url: false, state: false, local: false, tab: false, title: false, cookie: false };
  /** 前のページが、このタブの覚えに預けた鍵を、サイトが読む前に、控える。 */
  const watchCarried = (page) => page.addInitScript(() => { globalThis.carried = sessionStorage.getItem('erd:key'); });
  const carried = (page) => page.evaluate(() => globalThis.carried);
  /**
   * Discord へ出かけ、やめて戻る。よそのサイトの頁へ、本当に移る：移るときに、頁の入れ物ごと替わって、離れぎわに書いた覚えが残らないブラウザがある。
   * how：Discord の画面でやめるか、ブラウザの「戻る」か。Playwright の WebKit は、よそのサイトとの行き来で、確かめごと落ちるので、出かけ始めた所から、戻りの住所を開く。
   */
  const trip = async (page, label, how) => {
    const back = `${FRAME}${how === 'やめる' ? '/?login=cancelled' : await path(page)}`;
    if (engine() === 'webkit') {
      await depart(page, button(page, label));
      await page.goto(back);
      return;
    }
    await page.context().route('https://discord.com/**', (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: `<a href="${back}">やめる</a>` }));
    await page.loaded();
    await button(page, label).click();
    await page.waitForURL('https://discord.com/**');
    await (how === 'やめる' ? page.getByRole('link').click() : page.goBack());
    await page.waitForURL(`${FRAME}/**`);
  };
  const name = async (page, ja = 'かなで', romaji = 'Kanade') => { await field(page, '日本語名').fill(ja); await field(page, 'ローマ字').fill(romaji); };
  const HOME = ['/', 'EliteRunDB', 'ホーム'];

  return {
    async '入口：この端末のデータを消す操作のある札'(browser) {
      const held = (_, context) => context.addInitScript(() => localStorage.setItem('erd:held', '1'));
      const shown = async (page, want) => [await titled(page, want), await button(page, 'この端末のデータを消す').count(), deep(page)];
      for (const [what, session, want, count] of [
        ['ログインしていない', NOBODY, 'アクセストークン', 1],
        ['止められている', WHO({ suspended: true }), '利用できません', 1],
        ['退会の予約', WHO({ withdrawing: { requestedAt: 0, dueAt: Date.UTC(2027, 0, 2, 3) } }), '退会の手続き中です', 1],
        ['確認中：待っている人と、取り消された人で、中身を変えない', WAITING, '確認中', 0],
        ['許可が出た', NEW, '入れるようになりました', 0],
        ['つながらない', json(503, { error: 'maintenance' }), 'つながりません', 0],
      ]) {
        const page = await enter(browser, '/', { session, before: held });
        same(`${what}：札と、消す操作。端末の側の束は、押すまで読まない`, await shown(page, want), [want, count, []]);
        if (session === NEW) {
          await button(page, 'はじめる').click();
          same('名前決め：ログアウトした先の札にある（端末の側の束は、このあと中に入るので、先に読む）', (await shown(page, '名前を決める')).slice(0, 2), ['名前を決める', 0]);
        }
        await page.context().close();
      }
      const page = await enter(browser, `/enter#${KEY}`, { before: held });
      same('申請：1つ前の札に戻れば、ある', await shown(page, '入室を申請する'), ['入室を申請する', 0, []]);
      await page.context().close();
      const fresh = await enter(browser, '/');
      same('だれも入っていない端末には、出さない', await shown(fresh, 'アクセストークン'), ['アクセストークン', 0, []]);
      await fresh.context().close();
      // 窓は、消す物の数が分かるまで出ない。
      const slow = await enter(browser, '/', { before: both(held, (_, context) => shutStore(context)) });
      const waits = () => button(slow, 'この端末のデータを消す').evaluate((el) => [el.getAttribute('aria-disabled'), getComputedStyle(el).backgroundImage !== 'none']);
      const before = await waits();
      await button(slow, 'この端末のデータを消す').click();
      await until(() => slow.got.includes('erase-window'), true);
      await slow.waitForTimeout(300);
      same('保存を開けるまで、待っていると見せる', [before, await waits(), await slow.getByRole('dialog').count()], [['false', false], ['true', true], 0]);
      await slow.evaluate(() => globalThis.letOpen());
      await slow.getByRole('dialog').waitFor();
      same('開けたら、窓が出る', await slow.locator('[data-stage] button[aria-disabled=true]').count(), 0);
      for (const [what, session, gone] of [['止められた', WHO({ suspended: true }), '[role=dialog]'], ['入った', WHO(), '[data-stage]']]) {
        if (what === '入った') {
          await button(slow, 'この端末のデータを消す').click();
          await slow.getByRole('dialog').waitFor();
        }
        await ring(slow, session);
        await until(() => slow.locator(gone).count(), 0);
        const at = what === '入った' ? 'MAIN' : 'H1';
        same(`窓を開いているあいだに、ほかのタブで、${what}：焦点は、画面の中に残る`, await until(() => slow.evaluate(() => document.activeElement?.tagName), at), at);
      }
      quiet(slow, '保存を開けない入口');
      await slow.context().close();
      // 色をまとめて替える設定では、流れる帯が消えるので、線で示す。
      const forced = await enter(browser, '/', { forcedColors: 'active', before: both(held, (_, context) => shutStore(context)) });
      if (await forced.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
        const erase = button(forced, 'この端末のデータを消す');
        await erase.click();
        await until(() => erase.getAttribute('aria-disabled'), 'true');
        same('色をまとめて替える設定でも、待っている印は、押した字の下だけに出る', await erase.evaluate((el) => { const { borderBottomWidth, width } = getComputedStyle(el, '::after'); return [borderBottomWidth, Math.round(parseFloat(width) - el.getBoundingClientRect().width)]; }), ['3px', 0]);
      }
      await forced.context().close();
    },

    async '入口：どの住所を開いても、入口だけ'(browser) {
      const states = [
        ['ログインしていない', NOBODY, 'アクセストークン'],
        ['確認中', WAITING, '確認中'],
        ['許可を取り消された', WHO({ admitted: false }), '確認中'],
        ['許可が出て、名前がまだ', NEW, '入れるようになりました'],
        ['止められている', WHO({ suspended: true }), '利用できません'],
        ['退会の予約', WHO({ withdrawing: { requestedAt: 0, dueAt: Date.UTC(2027, 0, 2, 3) } }), '退会の手続き中です'],
        ['つながらない', null, 'つながりません'],
      ];
      for (const [what, session, want] of states) {
        const page = await enter(browser, '/', { session });
        for (const href of ['/', record(1), '/hunt', '/tsurumi', '/bag', '/admin/queue', '/nothing', '/ai?sheet=intro', '/enter']) {
          await page.goto(`${FRAME}${href}`);
          same(`${what} ${href}：入口`, [await titled(page, want), await page.title(), await path(page)], [want, '入口 - EliteRunDB', href]);
          same(`${what} ${href}：枠も、入れ物も、無い`, [await page.getByRole('banner').count(), await page.getByRole('dialog').count(), await page.getByRole('navigation', { name: '現在地' }).count()], [0, 0, 0]);
        }
        same(`${what}：中の束を、読みに行かない`, deep(page), []);
        same(`${what}：下の表示は、入室の前に読める画面だけ`, await page.getByRole('contentinfo').getByRole('link').allTextContents(), ['利用規約', 'プライバシーポリシー', '権利の表示']);
        for (const href of ['/terms?sheet=intro', '/privacy', '/credits', '/about']) {
          await page.goto(`${FRAME}${href}`);
          await until(() => page.getByRole('main').evaluate((el) => el.textContent !== '読み込み中'), true);
          same(`${what} ${href}：入室の前でも、読める。中へ進む入口は、出ない`, [await card(page).count(), await menu(page).count(), await page.getByRole('navigation', { name: 'おもな入口' }).count(), await page.getByRole('dialog').count()], [0, 0, 0, 0]);
          const linked = await page.evaluate(() => [...document.querySelectorAll('a[href]')].map((el) => new URL(el.href)).filter((url) => url.origin === location.origin).map((url) => url.pathname));
          same(`${what} ${href}：まだ読めない画面へのリンクは、1つも無い`, [linked.length > 0, linked.filter((to) => !['/enter', '/terms', '/privacy', '/credits', '/about'].includes(to))], [true, []]);
          if (href !== '/about') same(`${what} ${href}：パンくずの起点は、入口`, await page.getByRole('navigation', { name: '現在地' }).getByRole('link').allTextContents(), ['入口']);
        }
        // 開いていた住所には、名前を出さずに戻る。
        await page.goto(`${FRAME}/bag`);
        await link(page, '利用規約').first().click();
        await until(() => path(page), '/terms');
        const back = await link(page, '入口へ戻る').getAttribute('href');
        await link(page, '入口へ戻る').click();
        same(`${what}：規約から戻ると、開いていた住所の入口`, [back, await until(() => path(page), '/bag'), await titled(page, want)], ['/bag', '/bag', want]);
        await page.goto(`${FRAME}/terms`);
        await link(page, 'EliteRunDB の入口').click();
        same(`${what}：サイトの名前は、入口へ戻る`, [await titled(page, want), await path(page)], [want, '/enter']);
        same(`${what}：読める画面でも、中の束を、読みに行かない`, deep(page), []);
        await page.goto(`${FRAME}/terms`);
        await page.locator('main .min-h-100').waitFor();
        await page.evaluate(() => { const text = () => document.querySelector('main .min-h-100'); text().kept = true; globalThis.lost = 0; new MutationObserver(() => { if (!text()?.kept) globalThis.lost++; }).observe(document.body, { childList: true, subtree: true }); });
        await ring(page, WHO());
        await menu(page).waitFor();
        await until(() => deep(page).includes('device-side'), true);
        await page.waitForTimeout(300);
        same(`${what}：読んでいるあいだに入れるようになったら、枠だけが替わる`, [await page.evaluate(() => globalThis.lost), deep(page)], [0, ['device-side']]);
        same(`${what}：入れたら、パンくずの起点は、ホーム`, await page.getByRole('navigation', { name: '現在地' }).getByRole('link').first().textContent(), 'ホーム');
        quiet(page, what);
        await page.context().close();
      }
    },

    async '入口：見送り・取り消しと、待っている人の画面は、同じ'(browser) {
      const looks = [];
      for (const session of [WAITING, WHO({ admitted: false }), WHO({ admitted: false, id: 'a9', name: { ja: 'ほか', romaji: 'Other' } })]) {
        const page = await enter(browser, '/', { session });
        await titled(page, '確認中');
        looks.push(await page.evaluate(() => {
          const body = document.body.cloneNode(true);
          // 画面の名前の読み上げは、答えが届く早さで、有ったり無かったりする。
          for (const said of body.querySelectorAll('[aria-live] > .sr-only')) if (said.textContent === '確認中') said.remove();
          return body.innerHTML;
        }));
        await page.context().close();
      }
      same('画面の中身が、1字も違わない', [looks[1] === looks[0], looks[2] === looks[0], looks[0].includes('申請を受け付けました')], [true, true, true]);
    },

    async '入口：鍵のリンク'(browser) {
      const page = await enter(browser, `/enter#${KEY}`, { before: watchCarried });
      const sent = bodies(page, 'login/discord');
      same('開くだけで、申請の段へ。鍵は、どこにも残らない', [await titled(page, '入室を申請する'), await path(page), await traces(page), page.said.join().includes(KEY)], ['入室を申請する', '/enter', CLEAN, false]);
      await link(page, '利用規約').first().click();
      await until(() => path(page), '/terms');
      await page.goBack();
      same('規約を読んで戻っても、続きから。戻った住所にも、鍵は無い', [await titled(page, '入室を申請する'), await path(page), await traces(page)], ['入室を申請する', '/enter', CLEAN]);
      const away = await depart(page, button(page, 'Discordでログインして申請'));
      same('申請：鍵は、本文だけで渡す', [sent.map(({ body }) => body), away.url().includes(KEY), away.headers()['referer'] ?? null], [[{ key: KEY }], false, null]);
      same('出かけ始めても、ページが残っていれば、鍵は、どこにも残らない', await until(() => traces(page), CLEAN), CLEAN);
      await trip(page, 'Discordでログインして申請', '戻る');
      same('ブラウザの「戻る」で戻ると、申請の段から', [await titled(page, '入室を申請する'), await path(page), await until(() => traces(page), CLEAN)], ['入室を申請する', '/enter', CLEAN]);
      await trip(page, 'Discordでログインして申請', 'やめる');
      same('やめて戻ると、申請の段から。預けた物は、もう無い', [await titled(page, '入室を申請する'), await path(page), await carried(page), await traces(page), await page.getByText('ログインをやめました。').count() > 0], ['入室を申請する', '/enter', KEY, CLEAN, true]);
      await page.reload();
      await page.evaluate((key) => { sessionStorage.setItem('erd:key', key); window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true })); }, KEY);
      same('出かけたページが、そのまま生き返ったら、預けた鍵を消す', await traces(page), CLEAN);
      await page.reload();
      same('読み込み直すと、鍵は消える', [await titled(page, 'アクセストークン'), await carried(page), await token(page).inputValue(), await traces(page)], ['アクセストークン', null, '', CLEAN]);
      // 開いたままの入口に、リンクを貼る。
      await page.evaluate((key) => { location.hash = key; }, KEY);
      same('開いたままの入口に貼っても、同じ', [await titled(page, '入室を申請する'), await until(() => path(page), '/enter'), await traces(page)], ['入室を申請する', '/enter', CLEAN]);
      await page.goBack();
      same('戻っても、鍵の付いた住所は無い', [await until(() => path(page), '/enter'), await traces(page)], ['/enter', CLEAN]);
      quiet(page, '鍵のリンク');

      // 出かけ始めたのに、ページが残り（ブラウザの「中止」・Discord のアプリに替わった）、ほかのタブで、ログインできた。時計は、止めておく。
      const kept = await enter(browser, `/enter#${KEY}`, { before: async (p) => { await watchCarried(p); await p.clock.install(); } });
      await titled(kept, '入室を申請する');
      await kept.clock.pauseAt(Date.now() + 60_000);
      await depart(kept, button(kept, 'Discordでログインして申請'));
      same('ほかのタブで、ログインできるまでは、預けてある', await traces(kept), { ...CLEAN, tab: true });
      await ring(kept, WAITING);
      same('ログインできたら、すぐ消す', [await titled(kept, '確認中'), await traces(kept)], ['確認中', CLEAN]);
      quiet(kept, 'ほかのタブで、ログインできた');
      await kept.context().close();

      const loose = await enter(browser, `/Enter#${KEY}`);
      same('入口に直る書き方のリンクでも、同じ', [await titled(loose, '入室を申請する'), await path(loose), await traces(loose)], ['入室を申請する', '/enter', CLEAN]);

      const wrong = await enter(browser, `/enter#${KEY}`, { api: { 'login/key': json(200, { opens: false }) } });
      same('違う鍵のリンク：その場で言い、直せる', [await titled(wrong, 'アクセストークン'), await wrong.getByText('トークンが違います').count(), await token(wrong).inputValue(), await path(wrong)], ['アクセストークン', 1, KEY, '/enter']);
      const known = await enter(browser, `/enter#${KEY}`, { session: WAITING });
      same('もう申請した人が、リンクをもう一度開いた', [await titled(known, '確認中'), await traces(known)], ['確認中', CLEAN]);
      const member = await enter(browser, `/enter#${KEY}`, { session: WHO() });
      await ready(member);
      same('入れる人が開いたら、ホームへ', [await until(() => at(member), HOME), await traces(member)], [HOME, CLEAN]);
      for (const one of [loose, wrong, known, member]) quiet(one, '鍵のリンク（ほかの人）');
    },

    async '入口：鍵を入れる・Discord で入る'(browser) {
      const page = await enter(browser, record(1));
      const asked = bodies(page, 'login/key');
      const sent = bodies(page, 'login/discord');
      await titled(page, 'アクセストークン');
      same('空のままでは、進めない', await button(page, '次へ').isDisabled());
      page.api['login/key'] = json(200, { opens: false });
      for (let i = 0; i < 3; i++) {
        await token(page).fill(`${KEY}${i}`);
        await token(page).press('Enter');
        await until(() => asked.length, i + 1);
        await page.getByText('トークンが違います').waitFor();
      }
      await token(page).fill('x');
      same('何度でも入れ直せる。書き直すと、誤りは消える', await until(() => page.getByText('トークンが違います').count(), 0), 0);
      page.api['login/key'] = null;
      await button(page, '次へ').click();
      same('届かない：字は残る', [await until(() => page.getByText('つながりませんでした。もう一度、押してください。').count(), 1), await token(page).inputValue()], [1, 'x']);
      page.api['login/key'] = json(200, { opens: true });
      await token(page).fill(` ${KEY} `);
      await button(page, '次へ').click();
      same('合えば、申請の段へ。住所は、開いたときのまま', [await titled(page, '入室を申請する'), await path(page), asked.at(-1).body], ['入室を申請する', record(1), { key: KEY }]);
      same('段が替わったら、焦点は、いまの段に', await until(() => page.evaluate(() => document.activeElement?.textContent), '02Discordで申請'), '02Discordで申請');
      await button(page, 'トークンに戻る').click();
      same('前の段へ戻れる。字は残る', [await titled(page, 'アクセストークン'), await token(page).inputValue()], ['アクセストークン', KEY]);
      await button(page, '次へ').click();
      await titled(page, '入室を申請する');
      // 始めたら、鍵が、もう替わっていた。
      page.api['login/discord'] = json(200, { url: 'https://discord.com/oauth2/authorize?x=1', keyed: false });
      await button(page, 'Discordでログインして申請').click();
      same('鍵が替わっていたら、出かけずに、その場で言う', [await titled(page, 'アクセストークン'), await page.getByText('トークンが違います').count(), new URL(page.url()).origin], ['アクセストークン', 1, FRAME]);
      page.api['login/discord'] = json(200, { url: 'https://discord.com/oauth2/authorize?x=1', keyed: false });
      // 許可された人は、鍵なしで。
      const enterBy = button(page, '許可された人は、Discordでログイン');
      await depart(page, enterBy);
      same('許可された人は、鍵を渡さずに、ログインする', [sent.at(-1).body, await traces(page)], [{}, CLEAN]);
      await page.goto(`${FRAME}/?login=key-needed`);
      same('アカウントが無ければ、鍵の段で言う。住所は、開いていた所', [await titled(page, 'アクセストークン'), await until(() => page.getByRole('status').getByText('はじめての方は、先にトークンを入れてください。').count(), 1), await path(page)], ['アクセストークン', 1, record(1)]);
      for (const [result, text] of [['busy', 'アクセスが集中しています。時間をおいて、もう一度、始めてください。'], ['failed', 'ログインできませんでした。もう一度、始めてください。'], ['suspended', 'このアカウントでは、利用できません。']]) {
        await page.goto(`${FRAME}/?login=${result}`);
        same(`${result}：訳を言い、入口のまま`, [await until(async () => (await page.getByText(text).count()) > 0, true), await titled(page, 'アクセストークン')], [true, 'アクセストークン']);
      }
      await page.goto(`${FRAME}/?login=signed-in`);
      await titled(page, 'アクセストークン');
      await page.waitForTimeout(300);
      same('住所の結果だけで、「ログインしました」と言わない', await page.getByText('ログインしました').count(), 0);
      quiet(page, '鍵を入れる');
      same('ここまで、中の束を、読みに行っていない', deep(page), []);
    },

    async '入口：待っているあいだに、許可が出る → 名前 → 中へ'(browser) {
      for (const [about, first] of [[false, HOME], [true, ['/about', 'EliteRunDB の紹介 - EliteRunDB', 'キャラ']]]) {
        const page = await enter(browser, '/bag', { session: WAITING, look: { about }, before: watch('[data-rows]') });
        const sent = bodies(page, 'records/name');
        await titled(page, '確認中');
        await wake(page, NEW);
        same('許可されたら、その場で次へ', [await titled(page, '入れるようになりました'), await path(page)], ['入れるようになりました', '/bag']);
        await button(page, 'はじめる').click();
        await titled(page, '名前を決める');
        same('名前決めでも、焦点は、札の題に', await until(() => rested(page), true));
        same('まだ書いていないので、決められない', await button(page, 'はじめる').isDisabled());
        for (const [ja, romaji, text] of [['か'.repeat(13), 'K', '12文字までにしてください'], ['か', 'かなで', '半角の英字で入れてください'], ['か', 'K'.repeat(17), '16文字までにしてください']]) {
          await name(page, ja, romaji);
          same(`${text}：その場で言う`, [await until(() => page.getByText(text).count(), 1), await button(page, 'はじめる').isDisabled()], [1, true]);
        }
        await name(page, ' かなで ', 'Kanade');
        same('ホームの1行での見え方', await until(() => page.getByRole('img', { name: 'ホームでの見え方：1位 Kanade' }).count(), 1), 1);
        const before = page.got.length;
        page.api['records/name'] = json(200, { runner: { id: 'w1', name: { ja: 'かなで', romaji: 'Kanade' } } });
        await serve(page, { session: WHO({ name: { ja: 'かなで', romaji: 'Kanade' } }) });
        await field(page, 'ローマ字').press('Enter');
        same('決めたら、入る前の住所ではなく、決まった行き先へ', await until(() => at(page), first), first);
        same('だれの名前かを書いて、前後の空白を落として送る', sent, [{ body: { name: { ja: 'かなで', romaji: 'Kanade' } }, account: 'a1' }]);
        same('入る前の住所の画面を、読みに行かない', page.got.slice(before).includes('late'), false);
        await page.goto(`${FRAME}/`);
        await ready(page);
        await menu(page).click();
        same('名前は、総合メニューにも、すぐ出る', await sheet(page).getByText('かなで').count(), 1);
        same('入れたことを覚える', await inside(page), 'in');
        await page.goto(`${FRAME}/enter`);
        same('2回目からは、入口を開いても、ホーム', await until(() => at(page), HOME), HOME);
        quiet(page, '許可が出る');
        await page.context().close();
      }
      // Discord から戻ったところ：中に入れた人にだけ、ログインしたことを言う（入口では、段が替わって分かる）。
      for (const [session, want, times] of [[WAITING, '確認中', 0], [NEW, '入れるようになりました', 0], [WHO(), 'ホーム', 1]]) {
        const page = await enter(browser, '/?login=signed-in', { session });
        await until(async () => (await title(page)) ?? (await at(page))?.[2], want);
        await page.waitForTimeout(200);
        const said = async () => [await path(page), (await page.getByText('ログインしました').count()) > 0];
        same(`戻ったところ（${want}）：住所から結果を消し、「ログインしました」と言うのは、中でだけ`, await until(said, ['/', times > 0]), ['/', times > 0]);
        quiet(page, `戻ったところ（${want}）`);
        await page.context().close();
      }
      // 名前のある人（いちど取り消されて、また許可された）は、開いていた画面へ。
      const back = await enter(browser, record(1), { session: WHO({ admitted: false }) });
      await titled(back, '確認中');
      await wake(back, WHO());
      const RECORD = [record(1), '記録 1 - 記録の詳細 - EliteRunDB', '記録 1 の詳細'];
      same('名前のある人は、開いていた住所の画面へ', await until(() => at(back), RECORD), RECORD);
      quiet(back, 'また許可された');
      // 書きかけや鍵を消して、中を開けるときも、中身が出る（画面が、束より先に描かれても、空のままにならない）。
      for (const [what, session, write] of [
        ['名前を書きかけて', NEW, async (page) => { await button(page, 'はじめる').click(); await titled(page, '名前を決める'); await name(page); }],
        ['トークンを打ちかけて', NOBODY, (page) => field(page, 'アクセストークン').fill('abc')],
      ]) {
        const page = await enter(browser, record(1), { session });
        await until(async () => (await title(page)) !== undefined, true);
        await write(page);
        await ring(page, WHO({ id: 'a2' }));
        same(`${what}いるあいだに、ほかのタブで、名前のある人に替わったら、開いていた住所の画面へ`, await until(() => at(page), RECORD), RECORD);
        quiet(page, `${what}いるあいだに替わった`);
      }
      const lent = await enter(browser, record(1), { session: WHO(), before: (p) => p.addInitScript((key) => sessionStorage.setItem('erd:key', key), KEY) });
      same('トークンを預けて Discord へ出かけ、名前のある人として戻ったときも、中身が出る', [await until(() => at(lent), RECORD), await traces(lent)], [RECORD, CLEAN]);
      quiet(lent, 'トークンを預けて戻った');
      // 束がなかなか届かないときも、枠は先に出し、中身の所に、待っている印を出す（枠ごと隠れたり、空のままになったりしない）。
      const start = async (page) => { await button(page, 'はじめる').click(); await titled(page, '名前を決める'); await name(page); };
      for (const [what, session, act] of [
        ['名前を決めて', NEW, async (page) => { await start(page); page.api['records/name'] = json(200, { runner: { id: 'w1', name: { ja: 'かなで', romaji: 'Kanade' } } }); await serve(page, { session: WHO() }); await field(page, 'ローマ字').press('Enter'); }],
        ['許可が出て', WHO({ admitted: false }), async (page) => { await titled(page, '確認中'); await wake(page, WHO()); }],
        ['名前を書きかけて、ほかのタブで替わって', NEW, async (page) => { await start(page); await ring(page, WHO({ id: 'a2' })); }],
      ]) {
        const page = await enter(browser, '/bag', { session });
        const arrive = await hold(page, '**/assets/{home,late}-*.js');
        await act(page);
        const shows = async () => [await page.getByRole('banner').count(), await page.getByRole('main').getByRole('status').count(), await page.locator('main :is([data-rows], [data-late])').count()];
        same(`${what}入ったら、束が届くまで、枠と、待っている印を出す`, await until(shows, [1, 1, 0]), [1, 1, 0]);
        arrive();
        same(`${what}入って、束が届いたら、中身になる`, await until(shows, [1, 0, 1]), [1, 0, 1]);
        quiet(page, `${what}入った（束が遅い）`);
      }
      // 名前の答えを待つあいだに、ほかのタブで、名前がまだの、別の人に替わる。
      const late = await enter(browser, '/bag', { session: NEW });
      await button(late, 'はじめる').click();
      await titled(late, '名前を決める');
      await name(late, 'かなで', 'Kanade');
      const let_go = await hold(late, '**/api/records/name');
      late.api['records/name'] = json(200, { runner: { id: 'w1', name: { ja: 'かなで', romaji: 'Kanade' } } });
      const reply = late.waitForResponse('**/api/records/name');
      await button(late, 'はじめる').click();
      await ring(late, WHO({ id: 'a2', name: null }));
      await until(() => field(late, '日本語名').inputValue(), ''); // 替わったことが、画面に出てから、前の答えを放す
      let_go();
      await reply;
      await still(late);
      same('前の人の名前では、中に入れない。その人の名前決めから', [await title(late), await path(late), await field(late, '日本語名').inputValue()], ['名前を決める', '/bag', '']);
      quiet(late, '別の人に替わった');
    },

    async '入口：名前を決められないとき'(browser) {
      const page = await enter(browser, '/', { session: NEW });
      await button(page, 'はじめる').click();
      await name(page);
      const go = button(page, 'はじめる');
      const texts = async () => [await field(page, '日本語名').inputValue(), await field(page, 'ローマ字').inputValue()];
      page.api['records/name'] = null;
      await go.click();
      same('届かない：書いた字は残る', [await until(() => page.getByText('つながりませんでした。もう一度、押してください。').count(), 1), await texts()], [1, ['かなで', 'Kanade']]);
      // 止めているあいだと、ログインが切れているあいだも。
      await serve(page, { health: healthy({ site: true }) });
      await wake(page);
      await page.getByRole('heading', { name: 'メンテナンス中です' }).waitFor();
      await serve(page, { health: healthy() });
      await wake(page);
      await titled(page, '入れるようになりました');
      await go.click();
      same('サイトを止めて、戻しても、書いた字は残る', await texts(), ['かなで', 'Kanade']);
      await ring(page, NOBODY);
      await titled(page, 'アクセストークン');
      await ring(page, NEW);
      await titled(page, '名前を決める');
      same('ログインが切れて、別のタブで入り直しても、残る', await texts(), ['かなで', 'Kanade']);
      page.api['records/name'] = json(503, { error: 'feature-stopped' });
      await go.click();
      const later = button(page, '名前は、あとで決める');
      same('記録の機能を止めている：決めずに入る道を出す', [await until(() => later.count(), 1), await page.getByText('名前の登録は、メンテナンス中です').count(), await texts()], [1, 1, ['かなで', 'Kanade']]);
      await later.click();
      same('決めずに入る', await until(() => at(page), HOME), HOME);
      same('次に開いたら、また聞く', [await inside(page), await page.reload().then(() => titled(page, '入れるようになりました'))], [null, '入れるようになりました']);
      await go.click();
      await name(page);
      page.api['records/name'] = json(200, { refused: 'today' });
      await serve(page, { session: WHO() });
      await go.click();
      same('もう名前があって、きょうは変えられない：訳を言って、中へ', [await until(() => at(page), HOME), await page.getByText('名前を変えられるのは、1日5回までです。').count() > 0], [HOME, true]);
      await ring(page, NOBODY);
      same('ログアウトしたら、その訳は、下がる', [await titled(page, 'ログインが切れました'), await until(() => failing(page), 0)], ['ログインが切れました', 0]);
      quiet(page, '名前を決められない');

      const other = await enter(browser, record(1), { session: NEW });
      await button(other, 'はじめる').click();
      await titled(other, '名前を決める');
      await ring(other, WHO());
      same('別のタブで先に決めた：そのまま、開いていた画面へ', await until(async () => (await at(other))?.[2], '記録 1 の詳細'), '記録 1 の詳細');
      quiet(other, '別のタブで先に決めた');
    },

    async '入口：使っている途中で、外れる'(browser) {
      for (const [what, session, want] of [['ログインが切れた', NOBODY, 'ログインが切れました'], ['取り消された', WHO({ admitted: false }), '確認中'], ['止められた', WHO({ suspended: true }), '利用できません']]) {
        const page = await enter(browser, '/', { session: WHO() });
        await ready(page);
        await scrollTo(page, 1500);
        await link(page, '記録 45').focus();
        await wake(page, session);
        await cover(page).waitFor();
        same(`${what}：画面を替えずに、上から覆って、伝える`, [await titled(page, want), await page.locator('[data-rows]').count(), await page.getByRole('banner').count(), await until(() => page.evaluate(() => document.activeElement?.closest('[data-cover]') !== null), true)], [want, 1, 0, true]);
        await wake(page, WHO());
        await cover(page).waitFor({ state: 'detached' });
        same(`${what}：戻れば、見ていた所も、焦点も、そのまま`, [await y(page), await until(() => page.evaluate(() => document.activeElement?.textContent), '記録 45')], [1500, '記録 45']);
        await wake(page, session);
        await cover(page).waitFor();
        await page.goto(`${FRAME}${record(2)}`);
        same(`${what}：次に開いた画面は、はじめから入口`, [await until(async () => (await title(page)) !== null, true), await cover(page).count(), await page.getByText('記録 2').count()], [true, 0, 0]);
        quiet(page, what);
        await page.context().close();
      }
      // 選んだ物だけが替わる画面で、覆っているあいだに、戻る。
      const guide = await enter(browser, '/guide', { session: WHO() });
      await link(guide, 'item-1').click();
      await until(() => path(guide), '/guide/item-1');
      const count = guide.locator('button', { hasText: /^数える/ }); // 覆いの下でも読む
      for (let i = 0; i < 3; i++) await count.click();
      await ring(guide, NOBODY);
      await cover(guide).waitFor();
      await guide.goBack();
      same('覆っているあいだに、選ぶ前に戻っても、下の画面は外れない', [await until(() => path(guide), '/guide'), await cover(guide).count(), await count.textContent()], ['/guide', 1, '数える 3']);
      await ring(guide, WHO());
      await cover(guide).waitFor({ state: 'detached' });
      same('入り直すと、使っていた画面のまま。焦点も、もとの所', [await count.textContent(), await until(() => count.evaluate((el) => el === document.activeElement), true)], ['数える 3', true]);
      quiet(guide, '覆っているあいだに戻った');
      await guide.context().close();
      // 書いている途中：消さずに、別のタブで入り直せる。
      const page = await enter(browser, '/account', { session: WHO() });
      const memo = page.getByLabel('メモ');
      await memo.fill('書きかけ');
      await ring(page, NOBODY);
      await cover(page).waitFor();
      same('書きかけがあれば、別のタブで入り直すように言う', await until(() => cover(page).getByText('入力の途中のものは、このタブに残っています。').count(), 1), 1);
      const [tab] = await Promise.all([page.context().waitForEvent('page'), link(page, '新しいタブでログイン').click()]);
      same('別のタブで、入口が開く。前に入れた人には、ログインを先に出す', [await titled(tab, 'ログイン'), await path(tab)], ['ログイン', '/enter']);
      await serve(page, { session: WHO() });
      await tab.goto(`${FRAME}/?login=signed-in`);
      await ready(tab);
      await cover(page).waitFor({ state: 'detached' });
      same('そこで入り直すと、もとのタブの覆いが外れ、書いた字も、焦点も、そのまま', [await memo.inputValue(), await until(() => memo.evaluate((el) => el === document.activeElement), true)], ['書きかけ', true]);
      await tab.close();
      // 入室の前でも読める画面で、総合メニューを開いているときに、外れた。
      const reads = await enter(browser, '/terms', { session: WHO() });
      await menu(reads).click();
      await sheet(reads).waitFor();
      await ring(reads, NOBODY);
      same('読める画面は、覆わず、中へ進む物だけが外れる', [await until(() => reads.getByRole('dialog').count(), 0), await until(() => link(reads, 'EliteRunDB の入口').count(), 1), await menu(reads).count(), await cover(reads).count(), await path(reads)], [0, 1, 0, 0, '/terms']);
      quiet(reads, '読める画面で外れた');
      await reads.context().close();
      // 自分でログアウト：書きかけがあれば尋ね、覆わずに、入口へ。
      await menu(page).click();
      await sheet(page).getByRole('button', { name: 'ログアウト' }).click();
      await button(page, '入力を続ける').click();
      same('やめれば、書きかけも、ログインも、そのまま', [await memo.inputValue(), page.api.asked.includes('session/sign-out')], ['書きかけ', false]);
      await sheet(page).getByRole('button', { name: 'ログアウト' }).click();
      await button(page, '消して移る').click();
      same('自分でログアウトしたら、使っていた画面を残さず、入口へ', [await titled(page, 'ログイン'), await cover(page).count(), await page.getByLabel('メモ').count(), await path(page), await inside(page)], ['ログイン', 0, 0, '/account', 'left']);
      await button(page, 'はじめての方は、トークンで申請').click();
      same('別の人は、トークンの段へ。押したボタンが消えるので、焦点は、札の題に', [await titled(page, 'アクセストークン'), await until(() => rested(page), true)], ['アクセストークン', true]);
      quiet(page, '書きかけ');
    },

    async '入口：束が届かない'(browser) {
      let loads;
      const page = await enter(browser, '/bag', { session: NOBODY, before: async (p) => { loads = loadsOf(p); await renew(p); await p.route('**/assets/enter-*.js', vanished); } });
      await reloaded(page);
      const failed = ['読み込めませんでした', '/bag'];
      const says = async () => [await page.locator('h1').first().textContent({ timeout: 1000 }).catch(() => null), await path(page)];
      same('入口の束が消えていたら、読み込み直して、だめなら、そう出す', await until(says, failed), failed);
      same('読み込み直しは、1度だけ', loads(), 2);
      await page.unroute('**/assets/enter-*.js', vanished);
      await button(page, 'もう一度').click();
      same('「もう一度」で、入口が出る', [await titled(page, 'アクセストークン'), await path(page)], ['アクセストークン', '/bag']);
      same('中の束は、読んでいない', deep(page), []);
    },

    async '入口：前に入れた人・つながらないとき・答えが遅いとき'(browser) {
      const shown = 'header, [data-rows]';
      const first = await enter(browser, '/', { session: WHO(), before: async (p) => { await watch('[data-stage]:not([data-stage=wait])')(p); await slow(p, 'session', 500); } });
      await ready(first);
      same('はじめての端末：答えを待つあいだに、入口を、1コマも見せない', await seen(first), 0);
      // 2度めからは、枠を先に出し、入口の束は、読みにも行かない。
      const again = first.got.length;
      const let_go = await hold(first, '**/api/session');
      await first.reload({ waitUntil: 'commit' });
      await menu(first).waitFor();
      same('前に入れた人：答えを待つあいだに、枠が出る。中身は、まだ', [await first.locator('[data-rows]').count(), await first.locator('[data-stage]').count()], [0, 0]);
      let_go();
      await ready(first);
      same('前に入れた人には、入口の束を読まない', first.got.slice(again).includes('enter'), false);
      await serve(first, { session: null });
      await first.reload();
      await ready(first);
      same('つながらなくても、前に入れた人は、中を使える', await until(() => at(first), HOME), HOME);
      same('そのあいだに、入口を見せていない', await seen(first), 0);
      quiet(first, '前に入れた人');

      const late = await enter(browser, '/', { session: NOBODY, before: async (p) => { await watch(shown)(p); await slow(p, 'session', 500); } });
      await titled(late, 'アクセストークン');
      same('入ったことの無い人：答えを待つあいだに、中の枠も、中身も、1コマも見せない', await seen(late), 0);

      const lost = await enter(browser, '/', { session: NOBODY, before: async (p, context) => { await both(kept('in'), watch('[data-rows], [data-cover]'))(p, context); await slow(p, 'session', 1500); } });
      same('ログインが切れていた：中身は見せず、ログインの札へ', [await titled(lost, 'ログイン'), await seen(lost), await inside(lost)], ['ログイン', 0, 'was']);
      await serve(lost, { session: null });
      await lost.reload();
      await ready(lost);
      same('切れていても、つながらないあいだは、この端末のデータを使える', await until(() => at(lost), HOME), HOME);
      await wake(lost, NOBODY);
      same('つながったら、覆って伝える', [await titled(lost, 'ログインが切れました'), await cover(lost).count()], ['ログインが切れました', 1]);
      quiet(lost, '切れていた');

      const far = await enter(browser, record(1), { session: null });
      await titled(far, 'つながりません');
      await serve(far, { session: WHO() });
      await button(far, 'もう一度').click();
      same('はじめての端末で、つながらなかった：もう一度で、開いていた画面へ', await until(async () => (await at(far))?.[2], '記録 1 の詳細'), '記録 1 の詳細');
      quiet(far, 'つながらない');

      // 送ったまま、答えも誤りも返らない。リンクで来た鍵も、一緒に。
      const held = await enter(browser, `/enter#${KEY}`, { before: async (p) => { await hang(p, 'session'); await hang(p, 'login/key'); } });
      same('答えが返らないまま止まっても、待ち続けない', await titled(held, 'つながりません'), 'つながりません');
      await button(held, 'もう一度').click();
      same('もう一度で、どちらも、聞き直す', [await titled(held, '入室を申請する'), await traces(held)], ['入室を申請する', CLEAN]);
      quiet(held, '答えが返らない');
      const half = await enter(browser, `/enter#${KEY}`, { before: (p) => hang(p, 'login/key') });
      same('鍵の答えだけが返らない：入れた形で、確かめ直せる', [await titled(half, 'アクセストークン'), await until(() => half.getByText('つながりませんでした。もう一度、押してください。').count(), 1), await token(half).inputValue()], ['アクセストークン', 1, KEY]);
      await button(half, '次へ').click();
      same('次へで、申請の段へ', await titled(half, '入室を申請する'), '入室を申請する');
      quiet(half, '鍵の答えが返らない');
    },

    async '入口：時計を進めて見る（許可を待つあいだの聞き直し・答えの返らない要求）'(browser) {
      const page = await enter(browser, '/', { session: WAITING, before: async (p) => {
        await p.clock.install();
        // 聞いた時刻は、ページの中の（作り物の）時計で控える。外から数えると、機械が遅いとき、となりの分に入る。
        await p.addInitScript(() => { const send = globalThis.fetch; globalThis.asks = []; globalThis.fetch = (...all) => { if (String(all[0]?.url ?? all[0]).endsWith('/api/session')) globalThis.asks.push(Date.now()); return send(...all); }; });
      } });
      await titled(page, '確認中');
      const asks = () => page.evaluate(() => globalThis.asks);
      const see = (state) => page.evaluate((now) => Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => now }), state);
      // 数え始めるのは、画面を描いた、少しあと（いつかは、外から見えない）。1分ずつ進めて、1度聞いてから、次に聞くまでの長さを見る。
      const first = (await asks()).length;
      for (let minute = 0; minute < 30 && (await asks()).length < first + 2; minute++) {
        await page.clock.fastForward('01:00');
        await page.waitForTimeout(50);
      }
      const [once, again] = (await asks()).slice(first);
      same('見えているあいだは、10分ごとに聞く', Math.round((again - once) / 60_000), 10);
      await see('hidden');
      await page.clock.fastForward('10:00');
      await page.clock.fastForward('10:00');
      await page.waitForTimeout(300);
      same('隠れているあいだは、聞かない', (await asks()).length, first + 2);
      await see('visible');
      await serve(page, { session: NEW });
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      same('戻ってきたら、すぐ聞く。許可が出ていれば、その場で次へ', await titled(page, '入れるようになりました'), '入れるようになりました');
      /** 押したまま、答えが返らない：10秒で、届かなかったと言い、要求もやめて、また押せる。それまでは、押せない（要求が、重ならない）。 */
      const giveUp = async (page, what, api, label, text) => {
        await hang(page, api);
        await button(page, label).click();
        await until(() => button(page, label).getAttribute('aria-disabled'), 'true');
        const stopped = page.waitForEvent('requestfailed', { predicate: (one) => one.url().endsWith(`/api/${api}`) }).then(() => true, () => false);
        await page.clock.fastForward('00:08');
        await page.waitForTimeout(200);
        const waits = await button(page, label).getAttribute('aria-disabled');
        await page.clock.fastForward('00:02');
        same(`${what}：答えが返らなければ、10秒で言い、また押せる`, [waits, await until(async () => (await page.getByText(text).count()) > 0, true), await until(() => button(page, label).getAttribute('aria-disabled'), null), await stopped], ['true', true, null, true]);
      };
      await button(page, 'はじめる').click();
      await name(page);
      await giveUp(page, '名前を決める', 'records/name', 'はじめる', 'つながりませんでした。もう一度、押してください。');
      same('書いた字は、残る', [await field(page, '日本語名').inputValue(), await field(page, 'ローマ字').inputValue()], ['かなで', 'Kanade']);
      await ring(page, WHO({ withdrawing: { requestedAt: 0, dueAt: Date.UTC(2027, 0, 2, 3) } }));
      await titled(page, '退会の手続き中です');
      await giveUp(page, '退会を取り消す', 'withdrawal/cancel', '退会を取り消す', '取り消せませんでした。もう一度、押してください。');
      await hang(page, 'withdrawal/cancel');
      const dropped = page.waitForEvent('requestfailed', { predicate: (one) => one.url().endsWith('/api/withdrawal/cancel') });
      await button(page, '退会を取り消す').click();
      await until(() => button(page, '退会を取り消す').getAttribute('aria-disabled'), 'true');
      await ring(page, WHO());
      await until(() => at(page), HOME);
      await page.clock.fastForward('00:10');
      await dropped;
      await page.waitForTimeout(300);
      same('待つあいだに、ほかのタブで取り消しが済んだら、できなかったとは言わない', [await failing(page), await at(page)], [0, HOME]);
      quiet(page, '時計を進める');

      const starts = await enter(browser, `/enter#${KEY}`, { before: (p) => p.clock.install() });
      await titled(starts, '入室を申請する');
      await giveUp(starts, 'ログインを始める', 'login/discord', 'Discordでログインして申請', 'ログインできませんでした。もう一度、始めてください。');
      // 答えを待つあいだに、ほかの所で始め直す。前の答えのクッキーが、あとから届くと、いま始めた分が、途中で切れる。
      await button(starts, 'トークンに戻る').click();
      await hang(starts, 'login/discord');
      let stopped = false;
      starts.on('requestfailed', (one) => { if (one.url().endsWith('/api/login/discord')) stopped = true; });
      await button(starts, '許可された人は、Discordでログイン').click();
      await until(() => button(starts, '許可された人は、Discordでログイン').getAttribute('aria-disabled'), 'true');
      same('始め直すと、前の失敗の知らせは、下がる', await until(() => failing(starts), 0), 0);
      await button(starts, '次へ').click();
      await titled(starts, '入室を申請する');
      same('ほかの所で始め直すまでは、前の要求を待つ', stopped, false);
      await depart(starts, button(starts, 'Discordでログインして申請'));
      same('始め直したら、前の要求は、やめる', stopped, true);
      quiet(starts, 'ログインを始める');
      const beside = await enter(browser, '/', { api: { 'login/discord': null } });
      await titled(beside, 'アクセストークン');
      await button(beside, '許可された人は、Discordでログイン').click();
      await until(() => failing(beside), 1);
      await wake(beside, WHO());
      same('ほかのタブでログインが済んだら、中へ。できなかった知らせは、下がる', [await until(() => at(beside), HOME), await until(() => failing(beside), 0)], [HOME, 0]);
      quiet(beside, 'ほかのタブでのログイン');
    },

    async '入口：退会の取り消し・ログアウト'(browser) {
      const going = { session: WHO({ withdrawing: { requestedAt: 0, dueAt: Date.UTC(2027, 0, 2, 3) } }), api: { 'withdrawal/cancel': null } };
      const page = await enter(browser, '/', going);
      await page.getByText('1月2日（土）に、サーバーのデータを消す予定です。それまでは、取り消せます。').waitFor();
      await button(page, '退会を取り消す').click();
      same('届かなければ、そのまま', [await until(async () => (await page.getByText('取り消せませんでした。もう一度、押してください。').count()) > 0, true), await title(page)], [true, '退会の手続き中です']);
      await serve(page, { 'withdrawal/cancel': json(200, { cancelled: true }), session: WHO() });
      await button(page, '退会を取り消す').click();
      same('取り消すと、中へ。前の失敗の知らせは、下がる', [await until(() => at(page), HOME), await until(() => failing(page), 0)], [HOME, 0]);
      quiet(page, '退会の取り消し');
      const beside = await enter(browser, '/', going);
      await button(beside, '退会を取り消す').click();
      await until(() => failing(beside), 1);
      await wake(beside, WHO());
      same('ほかの所で取り消しが済んだら、中へ。できなかった知らせは、下がる', [await until(() => at(beside), HOME), await until(() => failing(beside), 0)], [HOME, 0]);
      quiet(beside, 'ほかの所での取り消し');
      for (const [what, status, error] of [['ログインが切れていた', 401, 'signed-out'], ['ほかのタブでログインが替わった', 403, 'other-account']]) {
        const lost = await enter(browser, '/', going);
        const sent = bodies(lost, 'withdrawal/cancel');
        await serve(lost, { 'withdrawal/cancel': json(status, { error }), session: error === 'signed-out' ? NOBODY : WHO({ id: 'b2' }) });
        await button(lost, '退会を取り消す').click();
        same(`${what}：だれのつもりかを送り、取り消していないことを言う`, [await until(async () => (await lost.getByText(`${what}ので、取り消していません。`).count()) > 0, true), sent.map(({ account }) => account)], [true, ['a1']]);
        quiet(lost, what);
      }

      const out = await enter(browser, '/', { session: WAITING, api: { 'session/sign-out': null } });
      await titled(out, '確認中');
      await button(out, 'ログアウト').click();
      same('ログアウトが届かなければ、そのまま', [await until(async () => (await out.getByText('ログアウトできませんでした。もう一度、押してください。').count()) > 0, true), await title(out)], [true, '確認中']);
      const elsewhere = await enter(browser, '/', { session: WAITING, api: { 'session/sign-out': null } });
      await titled(elsewhere, '確認中');
      await button(elsewhere, 'ログアウト').click();
      await until(() => failing(elsewhere), 1);
      await wake(elsewhere, NOBODY);
      same('ほかのタブでログアウトが済んだら、できなかった知らせは、下がる', [await titled(elsewhere, 'アクセストークン'), await until(() => failing(elsewhere), 0)], ['アクセストークン', 0]);
      quiet(elsewhere, 'ほかのタブでのログアウト');
      await serve(out, { 'session/sign-out': json(200, {}), session: NOBODY });
      await button(out, 'ログアウト').click();
      same('別のアカウントでやり直せる（トークンの段から）。前の失敗の知らせは、下がる', [await titled(out, 'アクセストークン'), await until(() => failing(out), 0)], ['アクセストークン', 0]);
      quiet(out, 'ログアウト');
    },

    async '入口：止まっているとき'(browser) {
      const page = await enter(browser, '/enter', { api: { health: healthy({ features: ['login'] }) } });
      same('ログインを止めている', await until(() => card(page).getByText('ログインは、メンテナンス中です').count(), 1), 1);
      await serve(page, { health: healthy() });
      await wake(page);
      await token(page).fill(KEY);
      page.api['login/key'] = json(503, { error: 'feature-stopped' });
      await serve(page, { health: healthy({ features: ['login'] }) });
      await button(page, '次へ').click();
      await card(page).getByText('ログインは、メンテナンス中です').waitFor();
      await serve(page, { health: healthy() });
      await wake(page);
      same('戻したら、入れた字は、そのまま', await token(page).inputValue(), KEY);
      page.api['login/key'] = json(503, { error: 'maintenance' });
      await serve(page, { health: healthy({ site: true }) });
      await wake(page);
      same('サイトを止めている：入口の住所だけは開き、はじめての人は入れないと言う', await until(() => page.getByText('いまはメンテナンス中です。はじめての方は、終わってから、もう一度、開いてください。').count(), 1), 1);
      await button(page, '次へ').click();
      same('鍵を確かめられなくても、申請の段へ進める（管理者が、止めたまま入る）', await titled(page, '入室を申請する'), '入室を申請する');
      await page.goto(`${FRAME}/`);
      same('ほかの住所は、止めている画面', await until(() => page.getByRole('heading', { name: 'メンテナンス中です' }).count(), 1), 1);
      quiet(page, '止まっているとき');

      const FULL = json(429, {}, { 'retry-after': '20000' });
      const full = await enter(browser, '/', { session: FULL, api: { health: FULL } });
      same('1日の枠が尽きている：電波のせいにしない', [await titled(full, 'つながりません'), await until(() => card(full).getByText('アクセスが集中しています。時間をおいて、もう一度、押してください。').count(), 1), await card(full).getByText('電波').count()], ['つながりません', 1, 0]);
      same('帯は、まだ入れない人に、「いまも使える」と言わない', [await full.locator('[data-band=busy]').count(), await full.getByText('いまも使える').count()], [1, 0]);
      await serve(full, { session: NOBODY });
      await serve(full, { health: healthy() });
      await button(full, 'もう一度').click();
      same('戻れば、先へ進める', await titled(full, 'アクセストークン'), 'アクセストークン');
      quiet(full, '枠が尽きている');
      // 管理者も入れない止め方では、だれのログインかも、答えない。
      const shut = await enter(browser, '/enter', { session: json(503, { error: 'maintenance' }), api: { health: healthy({ all: true }) } });
      same('全部を止めている：電波のせいにしない', [await titled(shut, 'つながりません'), await until(() => card(shut).getByText('いまはメンテナンス中です。時間をおいて、もう一度、押してください。').count(), 1), await card(shut).getByText('電波').count()], ['つながりません', 1, 0]);
      quiet(shut, '全部を止めている');
    },

    async '入口：ほかの関所の形'(browser) {
      const page = await enter(browser, `/enter#${KEY}`, { mode: 'token' });
      same('トークンだけの形：2つの段', [await titled(page, 'ログイン'), await page.getByRole('list', { name: '入室の手順' }).getByRole('listitem').count(), await button(page, 'Discordでログイン').count(), await page.getByText('申請').count()], ['ログイン', 2, 1, 0]);
      await button(page, 'トークンに戻る').click();
      same('はじめの段でも、許可や申請のことは、言わない', [await titled(page, 'アクセストークン'), await button(page, '前に入った人は、Discordでログイン').count(), await page.getByText(/申請|許可/).count()], ['アクセストークン', 1, 0]);
      await wake(page, NEW);
      same('ログインしたら、すぐ名前決め', await titled(page, '名前を決める'), '名前を決める');
      const free = await enter(browser, '/', { mode: 'open' });
      await ready(free);
      same('関所の無い形：だれでも、中を見られる', await until(() => at(free), HOME), HOME);
      await free.goto(`${FRAME}/enter`);
      same('入口の住所は、ホームへ', await until(() => at(free), HOME), HOME);
      const named = await enter(browser, '/?login=signed-in', { mode: 'open', session: NEW, before: async (p) => { await watch('[data-rows]')(p); await slow(p, 'session', 300); } });
      same('はじめてログインしたら、名前決め。中を見せてから替えない', [await titled(named, '名前を決める'), await seen(named)], ['名前を決める', 0]);
      for (const one of [page, free, named]) quiet(one, 'ほかの関所の形');
    },

    async '入口：幅・字の大きさ・低い画面・動きを減らす・色をまとめて替える'(browser) {
      const cards = [['アクセストークン', NOBODY, '/enter'], ['入室を申請する', NOBODY, `/enter#${KEY}`], ['確認中', WAITING, '/'], ['名前を決める', NEW, '/'], ['退会の手続き中です', WHO({ withdrawing: { requestedAt: 0, dueAt: 1 } }), '/']];
      /** @type {[string, object, boolean?][]} */
      const sizes = [['PC', { width: 1280 }], ['スマホ', { width: 390, height: 780 }], ['320px', { width: 320, height: 640 }], ['字が2倍', { width: 390, height: 780 }, true], ['PCで、字が2倍', { width: 1280 }, true], ['横向き', { width: 740, height: 340 }], ['動きを減らす', { width: 390, height: 780, reducedMotion: 'reduce' }], ['色をまとめて替える', { width: 390, height: 780, forcedColors: 'active' }]];
      for (const [what, options, large] of sizes) {
        for (const [want, session, href] of cards) {
          const page = await enter(browser, href, { session, ...options });
          if (want === '名前を決める') {
            await button(page, 'はじめる').click();
            await name(page, 'か'.repeat(12), 'W'.repeat(16));
          }
          if (want === 'アクセストークン') await token(page).fill('W'.repeat(128));
          if (large) await page.addStyleTag({ content: 'html { font-size: 200% }' }).catch(() => page.evaluate(() => { document.documentElement.style.fontSize = '200%'; }));
          await titled(page, want);
          await still(page);
          same(`${what} ${want}：横に、はみ出さない`, await until(() => overflow(page), 0), 0);
          const small = await page.evaluate(() => [...document.querySelectorAll('[data-stage] button, [data-stage] input, [data-stage] a')].filter((el) => el.checkVisibility() && !el.closest('p') && el.getBoundingClientRect().height < 34).map((el) => el.textContent));
          same(`${what} ${want}：押せる物は、低くならない`, small, []);
          const cutOff = await page.evaluate(() => [...document.querySelectorAll('[data-stage] button, [data-stage] h1, [data-stage] p, [data-stage] label')].filter((el) => el.checkVisibility() && !el.classList.contains('sr-only') && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent));
          same(`${what} ${want}：字が、切れない`, cutOff, []);
          if (want === '名前を決める') {
            await name(page, 'かなで', 'Rakkas Runner');
            const row = () => page.evaluate(() => { const spans = [...document.querySelectorAll('[data-stage] [role=img] span')].filter((el) => el.checkVisibility() && el.children.length === 0); const heads = spans.filter((el) => /^(Rank|Team|Time|Runner)$/.test(el.textContent)); const shown = spans.find((el) => el.textContent === 'Rakkas Runner'); return [shown ? shown.scrollWidth <= shown.clientWidth : null, heads.every((el) => el.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth + 1)]; });
            same(`${what}：見え方の名前と見出しが、切れない`, await until(row, [true, true]), [true, true]);
          }
          await page.context().close();
        }
      }
    },
  };
}
