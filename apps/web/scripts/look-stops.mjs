// 止めているとき・枠のいちばん上の帯（DK-0168）・本人への知らせの印（DK-0169）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 見本：画面1つが、まるごと止まる表は sample/frame/told.ts（look.whole）、一部だけが休む画面と、知らせを見せる画面は sample/frame/screens.tsx。

export function stopChecks({ FRAME, open, hold, same, until, still, at, link, menu, sheet, steps, y, scrollTo, ready, quiet, focusedName, overflow, healthy, record, HOME, json, NOBODY, SOMEONE }) {
  const HALTED = ['メンテナンス中です - EliteRunDB', 'メンテナンス中です'];
  const WHO = (more = {}) => json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null, name: { ja: '走者', romaji: 'Runner' }, admin: false, ...more });
  const FULL = json(429, {}, { 'retry-after': '20000' });
  const accident = (text = '記録の一覧が、正しく出ないことがあります。直しています。', at = Date.UTC(2026, 11, 25, 5, 5)) => ({ kind: 'accident', text, at });
  const closing = (at = 1000) => ({ kind: 'closing', text: 'EliteRunDB は、来年の3月31日に終わります。', at });
  const cover = (page) => page.locator('[data-cover]');
  /** サイトの今が替わったことにして、聞き直させる（少したって、画面に戻ったときと同じ道）。 */
  const turn = async (page, health) => {
    if (health !== undefined) page.api.health = health;
    await page.evaluate(() => {
      globalThis.realNow ??= Date.now.bind(Date);
      globalThis.shift = (globalThis.shift ?? 0) + 120_000;
      Date.now = () => globalThis.realNow() + globalThis.shift;
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };
  const stop = async (page, halt = { site: true }) => { await turn(page, healthy(halt)); await cover(page).waitFor(); };
  const resume = async (page) => { await turn(page, healthy()); await cover(page).waitFor({ state: 'detached' }); };
  const halted = (page) => until(async () => (await at(page))?.slice(1), HALTED);
  /** 焦点が、覆いの中にあるか。 */
  const held = (page) => until(() => page.evaluate(() => document.activeElement?.closest('[data-cover]') !== null), true);
  /** 画面のどこを押しても、覆いの中か。 */
  const whole = (page) => page.evaluate(() => [0.02, 0.5, 0.98].flatMap((a) => [0.02, 0.5, 0.98].map((b) => document.elementFromPoint(innerWidth * a, innerHeight * b))).every((el) => el?.closest('[data-cover]')));
  /** その物の真ん中を押しても、覆いの中か。 */
  const under = (at) => at.evaluate((el) => { const r = el.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('[data-cover]') != null; });
  /** 焦点のある物が、これか（遅れて動くことがあるので、2コマおいて見る）。 */
  const on = async (page, at) => { await frames(page); return until(() => at.evaluate((el) => el === document.activeElement), true); };
  /** 総合メニューから、書く欄のある画面へ（読み込み直さずに移る）。 */
  const account = async (page) => { await menu(page).click(); await sheet(page).getByRole('link', { name: 'アカウント・設定' }).click(); await page.getByLabel('メモ').waitFor(); await sheet(page).waitFor({ state: 'detached' }); };
  const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
  /** 帯：全部見せている物の名前と、まとめた行の字。 */
  const bands = (page) => page.evaluate(() => [[...document.querySelectorAll('[data-band]')].filter((el) => el.checkVisibility()).map((el) => el.dataset.band), [...document.querySelectorAll('button[aria-controls]')].find((el) => document.getElementById(el.getAttribute('aria-controls'))?.querySelector('[data-band]'))?.textContent ?? null]);
  const top = (at) => at.evaluate((el) => Math.round(el.getBoundingClientRect().top));
  /** 出てはいけない物が、1コマでも出たかを、書き留める。 */
  const watch = (selector) => (p) => p.addInitScript((wanted) => {
    globalThis.seen = 0;
    const look = () => { if (document.querySelector(wanted)) globalThis.seen++; requestAnimationFrame(look); };
    look();
  }, selector);

  return {
    async '枠・止まる：サイトの全部を、開いたときから'(browser) {
      const text = 'しばらくお待ちください';
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width, api: { health: healthy({ site: true }, [accident()]) } });
        for (const path of ['/', record(1), '/hunt', '/tsurumi', '/nothing', '/ai?sheet=intro']) {
          await page.goto(`${FRAME}${path}`);
          same(`${width} ${path}：止めていることだけを見せる`, await halted(page), HALTED);
          same(`${width} ${path}：住所は替えない。枠も、入れ物も、使えない`, [new URL(page.url()).pathname + new URL(page.url()).search, await page.getByRole('banner').count(), await page.getByRole('dialog', { name: 'はじめに' }).count()], [path, 0, 0]);
          same(`${width} ${path}：知らせの帯は、上に出ている`, await until(async () => (await bands(page))[0].at(-1), 'accident'), 'accident');
        }
        same(`${width}：端末のデータのことを言う。配っていないアプリのことは、言わない`, [await page.getByText(text).count() > 0, await page.getByText('この端末に保存したデータは、消えていません。').count() > 0, await page.getByText('PCのアプリ').count(), await page.getByText('入力の途中').count()], [true, true, 0, 0]);
        quiet(page, `止めている ${width}`);
        await page.context().close();
      }

      // 2度め：前に止まっていたことを覚えているので、答えを待つあいだ、画面を見せない。
      const again = await open(browser, '/', { api: { health: healthy({ site: true }) }, before: watch('header, [data-rows]') });
      await halted(again);
      const let_go = await hold(again, '**/api/health');
      await again.reload();
      await again.getByRole('main').getByText('読み込み中').waitFor();
      await again.waitForTimeout(500); // 待つあいだに出る物があるなら、もう出ている
      let_go();
      await halted(again);
      same('2度めは、枠も中身も、1コマも見せない', await again.evaluate(() => globalThis.seen), 0);
      again.api.health = healthy();
      await again.reload();
      await ready(again);
      same('もう止まっていなければ、答えのあとに、画面を出す', await until(() => at(again), HOME), HOME);
      again.api.health = healthy({ site: true });
      await again.reload();
      await halted(again);
      again.api.health = null;
      await again.reload();
      await ready(again);
      same('止めているかを聞けなければ、画面を出す', await until(() => at(again), HOME), HOME);
      quiet(again, '2度め');

      const to = '管理者の画面へ';
      const admin = await open(browser, '/', { look: { admin: true, app: true }, api: { health: healthy({ site: true }), session: WHO({ admin: true }) } });
      await halted(admin);
      same('アプリがあれば、使える物と、止まっている物を分けて見せる', await until(() => admin.locator('dl').last().textContent(), 'いまも使える計測（PCのアプリ）止まっているこのサイトの全部'), 'いまも使える計測（PCのアプリ）止まっているこのサイトの全部');
      await link(admin, to).click();
      same('管理者には、管理者の画面への道がある', await until(async () => (await at(admin))?.[0], '/admin/ops'), '/admin/ops');
      same('そこは、使える', await until(() => admin.locator('[data-fine]').count(), 1), 1);
      await admin.goBack();
      same('戻れば、止めている画面', await halted(admin), HALTED);
      for (const [what, health, session] of [['全部を止めているときは、道も無い', healthy({ all: true }), WHO({ admin: true })], ['管理者でなければ、道は無い', healthy({ site: true }), WHO()]]) {
        Object.assign(admin.api, { health, session });
        await admin.goto(`${FRAME}/`);
        await halted(admin);
        await until(() => admin.api.asked.filter((name) => name === 'session').length > 1, true);
        await admin.waitForTimeout(200);
        same(what, await link(admin, to).count(), 0);
      }
      quiet(admin, '管理者');
    },

    async '枠・止まる：使っている途中で、サイトの全部'(browser) {
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width });
        await ready(page);
        await scrollTo(page, 1500);
        await link(page, '記録 45').focus();
        const [place, where] = [await y(page), await top(link(page, '記録 45'))];
        await stop(page);
        same(`${width}：全部を覆い、焦点も、その中`, [await halted(page), await whole(page), await held(page)], [HALTED, true, true]);
        same(`${width}：下の物は、読み上げにも、キーにも、届かない`, [await page.getByRole('banner').count(), await link(page, '記録 45').count()], [0, 0]);
        await page.keyboard.press('Escape');
        await page.mouse.click(5, 5);
        await frames(page);
        same(`${width}：Esc でも、外を押しても、閉じない`, await cover(page).count(), 1);
        await resume(page);
        same(`${width}：戻したら、同じ画面`, await until(() => at(page), HOME), HOME);
        same(`${width}：見ていた所も、焦点も、そのまま`, [await until(() => focusedName(page), '記録 45'), await y(page), await top(link(page, '記録 45'))], ['記録 45', place, where]);

        // 覆っているあいだに、別の所へ戻った。
        await link(page, '記録 45').click();
        await until(async () => (await at(page))?.[0], record(45));
        await stop(page);
        await page.goBack();
        same(`${width}：覆っているあいだに戻っても、止めている画面のまま`, [await until(async () => (await at(page))?.[0], '/'), await until(() => cover(page).count(), 0), await halted(page), await page.locator('[data-rows]').count()], ['/', 0, HALTED, 0]);
        await page.goForward();
        await until(async () => (await at(page))?.[0], record(45));
        same(`${width}：また進んでも、使っていた画面としては、扱わない（作り直さない）`, [await halted(page), await until(() => cover(page).count(), 0)], [HALTED, 0]);
        await page.goBack();
        await until(async () => (await at(page))?.[0], '/');
        await turn(page, healthy());
        await ready(page);
        same(`${width}：戻したら、いまの住所の画面。焦点は、どこかにある`, [await until(() => at(page), HOME), await until(() => page.evaluate(() => document.activeElement !== document.body), true)], [HOME, true]);
        quiet(page, `使っている途中 ${width}`);
        await page.context().close();
      }

      // 書いている途中。
      const page = await open(browser, '/account');
      const memo = page.getByLabel('メモ');
      await memo.fill('書きかけ');
      const where = await top(memo);
      await stop(page);
      same('書きかけがあれば、残ることを言う', await until(() => cover(page).getByText('入力の途中のものも').count(), 1), 1);
      await resume(page);
      same('書いた字も、焦点も、位置も、そのまま', [await memo.inputValue(), await until(() => memo.evaluate((el) => el === document.activeElement), true), await top(memo)], ['書きかけ', true, where]);
      quiet(page, '書きかけ');

      // 焦点が、押せない物にあるとき。小さな窓・残る知らせを、出したままのとき。
      const plain = await open(browser, '/', { api: { session: SOMEONE } });
      await ready(plain);
      await account(plain);
      const face = plain.getByRole('main');
      same('移ったすぐあと、焦点は、中身の面', await on(plain, face), true);
      await stop(plain);
      await resume(plain);
      same('戻したときも、中身の面（中の、はじめの押せる物へ、移さない）', await on(plain, face), true);
      await plain.getByRole('button', { name: '小窓', exact: true }).click();
      const small = plain.getByLabel('小窓の欄');
      await small.fill('途中');
      await stop(plain);
      same('小さな窓の上も、覆う', [await under(small), await held(plain)], [true, true]);
      await resume(plain);
      same('戻したら、小さな窓は開いたまま、字も、焦点も、そのまま', [await small.inputValue(), await on(plain, small)], ['途中', true]);
      await plain.keyboard.press('Escape');
      await small.waitFor({ state: 'detached' });
      await plain.getByRole('button', { name: '送れない', exact: true }).click();
      const fail = plain.locator('[data-notice=fail]');
      await fail.waitFor();
      await stop(plain);
      same('うまくいかなかった知らせは、覆いの上に残り、閉じられる', [await fail.count(), await held(plain)], [1, true]);
      await fail.getByRole('button', { name: '閉じる' }).click();
      same('閉じても、覆いと、その中の焦点は、そのまま', [await until(() => fail.count(), 0), await cover(plain).count(), await held(plain)], [0, 1, true]);
      quiet(plain, '焦点と小さな窓');

      // 端末の保存が使えないとき。
      const stale = await open(browser);
      await ready(stale);
      await until(() => stale.evaluate(async () => (await indexedDB.databases()).length > 0), true);
      await stale.evaluate(async () => {
        for (const { name, version } of await indexedDB.databases()) await new Promise((r) => { const ask = indexedDB.open(name, version + 100); ask.onsuccess = () => { ask.result.close(); r(); }; ask.onerror = ask.onblocked = r; });
      });
      const reload = stale.locator('[data-notice=fail]');
      await reload.waitFor();
      await stop(stale);
      same('止めているあいだは、読み込み直すことを勧めない', await until(() => reload.count(), 0), 0);
      await resume(stale);
      same('戻したら、また勧める', await until(() => reload.count(), 1), 1);
      quiet(stale, '保存と覆い');

      // 総合メニューを開いたまま。
      const moved = await open(browser, '/', { api: { session: SOMEONE } });
      await ready(moved);
      await menu(moved).click();
      await sheet(moved).waitFor();
      await stop(moved);
      same('総合メニューは、閉じている', await until(() => sheet(moved).count(), 0), 0);
      await resume(moved);
      await frames(moved);
      same('戻したとき、焦点は、どこかにある', await until(() => moved.evaluate(() => document.activeElement !== document.body), true), true);
      // 書きかけを置いて、覆われているあいだに、戻る：尋ねる窓は、覆いの上に出る。
      await account(moved);
      await moved.getByLabel('メモ').fill('あ');
      await stop(moved);
      await moved.goBack();
      const ask = dialog(moved, '入力の途中です');
      await ask.waitFor();
      const keep = ask.getByRole('button', { name: '入力を続ける' });
      same('尋ねる窓が、覆いの上に出て、押せる', await keep.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }), true);
      await keep.click();
      await ask.waitFor({ state: 'detached' });
      same('続けると答えれば、まだ覆われていて、字も残る', [await cover(moved).count(), await moved.getByLabel('メモ').inputValue()], [1, 'あ']);
      await resume(moved);
      quiet(moved, '窓と覆い');

      // 案内の窓・尋ねる窓が、出ている途中。
      for (const [what, { begin, name }] of Object.entries({
        案内の窓: { begin: async (p) => p.getByRole('button', { name: '比べる', exact: true }).click(), name: '比べるはメンテナンス中です' },
        尋ねる窓: { begin: async (p) => { await p.getByLabel('メモ').fill('あ'); await p.goBack(); }, name: '入力の途中です' },
      })) {
        const at = await open(browser, '/', { api: { session: SOMEONE } });
        await ready(at);
        await account(at);
        await begin(at);
        await dialog(at, name).waitFor();
        await stop(at);
        same(`${what}を開いたまま止めたら、下げて、覆う`, [await until(() => dialog(at, name).count(), 0), await held(at), await whole(at)], [0, true, true]);
        await resume(at);
        await frames(at);
        same(`${what}：戻したとき、焦点は、どこかにあり、窓は出ない`, [await until(() => at.evaluate(() => document.activeElement !== document.body), true), await at.getByRole('dialog').count()], [true, 0]);
        quiet(at, what);
        await at.context().close();
      }

      // 重ねた入れ物。
      const over = await open(browser, '/ai', { look: {} });
      await link(over, '人 1').click();
      const person = dialog(over, '人 1 の詳細');
      await person.waitFor();
      await until(() => person.evaluate((el) => el === document.activeElement), true);
      await stop(over);
      same('入れ物の上も、全部を覆う', [await whole(over), await held(over)], [true, true]);
      await over.keyboard.press('Escape');
      await over.mouse.click(5, 5);
      await over.waitForTimeout(400);
      await resume(over);
      same('Esc や、外を押したことは、下の入れ物にも届かない。戻したら、入れ物は開いたまま、焦点は、その面', [await person.count(), await over.evaluate(() => location.search !== ''), await on(over, person)], [1, true, true]);
      await stop(over);
      await over.goBack();
      await until(() => over.evaluate(() => location.search), '');
      await over.goForward();
      await until(() => over.evaluate(() => location.search !== ''), true);
      await over.waitForTimeout(400);
      same('覆っているあいだに、入れ物を開け閉めしても、覆いの上には出ず、焦点も奪わない', [await whole(over), await held(over)], [true, true]);
      await over.goBack();
      await until(() => over.evaluate(() => location.search), '');
      await over.waitForTimeout(400);
      same('閉じるほうでも、焦点は、覆いの中のまま', [await whole(over), await held(over)], [true, true]);
      await resume(over);
      same('戻したら、いまの住所の形（入れ物は、無い）', await until(() => over.getByRole('dialog').count(), 0), 0);
      same('そのとき、焦点は、どこかにある', await until(() => over.evaluate(() => document.activeElement !== document.body), true), true);
      // 後ろのリンクに焦点があるときに覆い、覆っているあいだに、入れ物が開いた。
      await link(over, '人 1').focus();
      await stop(over);
      await over.goForward();
      await until(() => over.evaluate(() => location.search !== ''), true);
      await over.waitForTimeout(400);
      await resume(over);
      same('覆っているあいだに開いた入れ物があれば、焦点は、後ろへ戻さず、その面', [await person.count(), await on(over, person)], [1, true]);
      quiet(over, '入れ物と覆い');

      // 束を待っている途中。
      const wait = await open(browser);
      await ready(wait);
      const let_go = await hold(wait, '**/assets/late-*.js');
      await link(wait, 'バッグ').click();
      await until(() => wait.evaluate(() => location.pathname), '/bag');
      await turn(wait, healthy({ site: true }));
      same('移っている途中で止めても、止めている画面', await halted(wait), HALTED);
      let_go();
      await wait.locator('[data-late]').waitFor({ state: 'attached' }); // 覆いの下で、描ける
      await wait.waitForTimeout(300);
      same('そのあと束が届いても、同じ', await at(wait), ['/bag', ...HALTED]);
      await resume(wait);
      await wait.locator('[data-late]').waitFor();
      same('戻したら、移った先', await until(async () => (await at(wait))?.slice(0, 2), ['/bag', 'バッグ - EliteRunDB']), ['/bag', 'バッグ - EliteRunDB']);
      quiet(wait, '移っている途中');
    },

    async '枠・止まる：画面1つの機能・一部の機能'(browser) {
      const NAME = '記録の申請はメンテナンス中です';
      const look = { whole: true };
      const off = healthy({ features: ['records'] });
      for (const width of [1280, 390]) {
        const page = await open(browser, '/submit', { width, look, api: { health: off } });
        const before = await steps(page);
        await dialog(page, NAME).waitFor();
        same(`${width}：直接開いたら、窓で知らせ、中身は出さない`, await page.getByRole('main').getByRole('textbox').count(), 0);
        await dialog(page, NAME).getByRole('button', { name: '閉じる' }).click();
        same(`${width}：閉じると、上の画面へ。履歴は足さない`, [await until(() => at(page), HOME), await steps(page)], [HOME, before]);
        await dialog(page, NAME).waitFor({ state: 'detached' });
        same(`${width}：焦点は、どこかにある`, await until(() => page.evaluate(() => document.activeElement !== document.body), true), true);
        quiet(page, `機能 ${width}`);
        await page.context().close();
      }

      const page = await open(browser, '/', { look, api: { health: off } });
      await ready(page);
      await page.evaluate(() => window.scrollTo(0, 0));
      for (const [how, shut] of Object.entries({ 閉じる: (name = NAME) => dialog(page, name).getByRole('button', { name: '閉じる' }).click(), Esc: () => page.keyboard.press('Escape'), 戻る: () => page.goBack() })) {
        await link(page, '記録申請').click();
        await dialog(page, NAME).waitFor();
        await shut();
        await dialog(page, NAME).waitFor({ state: 'detached' });
        same(`${how}：前の画面の、押したリンクへ`, [await until(() => at(page), HOME), await until(() => focusedName(page), '記録申請')], [HOME, '記録申請']);
        // 中身のリンクは、戻ると作り直される。
        await scrollTo(page, 1500);
        const place = await top(link(page, '記録 45'));
        await link(page, '記録 45').click();
        await dialog(page, '記録の詳細はメンテナンス中です').waitFor();
        await shut('記録の詳細はメンテナンス中です');
        await dialog(page, '記録の詳細はメンテナンス中です').waitFor({ state: 'detached' });
        await ready(page);
        same(`${how}：中身のリンクから開いたときも、そのリンクと、見ていた所へ`, [await until(() => focusedName(page), '記録 45'), await until(async () => Math.abs((await top(link(page, '記録 45'))) - place) <= 1, true)], ['記録 45', true]);
        await scrollTo(page, 0);
      }
      await link(page, '記録申請').click();
      await dialog(page, NAME).waitFor();
      await turn(page, healthy());
      await page.getByRole('main').getByRole('textbox').first().waitFor();
      same('窓を出しているあいだに、止めるのが終わったら、窓を下げて、画面を出す', [await until(() => dialog(page, NAME).count(), 0), (await at(page))[0]], [0, '/submit']);
      const field = page.getByRole('main').getByRole('textbox').first();
      await field.fill('あ');
      const asks = () => page.api.asked.filter((name) => name === 'health').length;
      const loads = asks() + 1;
      await turn(page, off);
      await until(asks, loads);
      await page.waitForTimeout(300);
      same('使っている途中で止まったら、画面は、そのまま', [await page.getByRole('dialog').count(), await field.inputValue()], [0, 'あ']);
      await field.fill('');
      await menu(page).click();
      await sheet(page).getByRole('link', { name: 'ホーム', exact: true }).click();
      await ready(page);
      await link(page, '記録申請').click();
      await dialog(page, NAME).waitFor();
      same('1度離れたら、もう使っている途中ではない：窓で知らせる', [await page.getByRole('main').getByRole('textbox').count(), asks()], [0, loads]);
      quiet(page, '機能の窓');

      let let_go = () => {};
      const late = await open(browser, '/submit', { look, before: async (p) => { let_go = await hold(p, '**/api/health'); } });
      await late.getByRole('main').getByText('読み込み中').waitFor();
      same('止めているかを聞けるまでは、枠と、待っている印', await late.getByRole('banner').count(), 1);
      let_go();
      await late.getByRole('main').getByRole('textbox').first().waitFor();
      quiet(late, '待つ');

      const part = await open(browser, '/tsurumi/plan', { look, api: { health: FULL } });
      await part.getByText('公開記録の一覧は、いま休んでいます').waitFor();
      same('一部だけなら、その場所に。ほかの中身は、そのまま', [await part.getByText('記録の申請は、メンテナンス中です').count(), await until(() => part.getByText(/^みんなの使う編成は、.*時ごろに戻ります$/).count(), 1), await part.getByText('ほかの中身').count()], [1, 1, 1]);
      quiet(part, '一部');
    },

    async '枠・帯：順・まとめ方・読んでいる所'(browser) {
      const all = [accident(), closing()];
      const rest = 'アクセスが集中しています・終了のお知らせ';
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width, api: { health: healthy({}, all) } });
        await ready(page);
        const two = width > 700 ? [['accident', 'closing'], null] : [['accident'], '終了のお知らせ'];
        same(`${width}：2つなら、広い画面では並べ、狭い画面では1つだけ`, await until(() => bands(page), two), two);
        await turn(page, FULL);
        same(`${width}：3つなら、大事な1つと、まとめた1行`, await until(() => bands(page), [['accident'], rest]), [['accident'], rest]);
        const more = page.getByRole('button', { name: rest });
        same(`${width}：まとめた行は、閉じていると伝える`, await more.getAttribute('aria-expanded'), 'false');
        await more.click();
        same(`${width}：押すと、全部`, [await until(async () => (await bands(page))[0], ['accident', 'busy', 'closing']), await more.getAttribute('aria-expanded')], [['accident', 'busy', 'closing'], 'true']);
        same(`${width}：混んでいる帯は、止まっている物と、使える物を分ける。まだ無い物のことは、言わない`, (await page.locator('[data-band=busy] dl').textContent()).replace(/（.*?時ごろに戻ります）/, '（X）'), '止まっている公開記録・ログイン・同期・記録の申請・AI相談（X）いまも使えるこの端末のデータ');
        same(`${width}：はみ出さない`, await overflow(page), 0);
        await turn(page, healthy({}, [accident(`くわしくは https://example.com/${'0123456789'.repeat(12)} を見てください。`)]));
        await page.locator('[data-band=accident]').getByText('くわしくは').waitFor();
        same(`${width}：切れ目の無い長い語でも、はみ出さない`, await overflow(page), 0);
        quiet(page, `帯 ${width}`);
        await page.context().close();
      }

      // 1つの使い道だけが断られたとき。
      const part = await open(browser, '/', { api: { 'login/discord': FULL } });
      await ready(part);
      await menu(part).click();
      await sheet(part).getByRole('button', { name: 'ログイン' }).click();
      same('断られた使い道だけを言う', await until(() => part.locator('[data-band=busy] dd').first().textContent({ timeout: 1000 }).then((t) => t.replace(/（.*/, ''), () => null), 'ログイン'), 'ログイン');
      await stop(part);
      same('サイトの全部を止めたら、混んでいることは言わない', await cover(part).locator('[data-band=busy]').count(), 0);
      await part.context().close();

      const page = await open(browser, '/', { api: { health: healthy({}, [closing()]) } });
      await ready(page);
      const fold = page.getByRole('button', { name: 'たたむ' });
      await fold.focus(); // WebKit は、押しただけでは、ボタンに焦点を置かない
      await page.keyboard.press('Enter');
      same('終了の予告は、たためる。消えはしない', await until(() => bands(page), [[], '終了のお知らせ']), [[], '終了のお知らせ']);
      const row = page.getByRole('button', { name: '終了のお知らせ' });
      same('たたんだあと、焦点は、まとめた行', await on(page, row), true);
      await page.reload();
      await ready(page);
      same('開き直しても、たたんだまま', await until(() => bands(page), [[], '終了のお知らせ']), [[], '終了のお知らせ']);
      await turn(page, healthy({}, [closing(2000)]));
      same('文が替わったら、また全部', await until(() => bands(page), [['closing'], null]), [['closing'], null]);
      await turn(page, healthy({ site: true }, [closing(2000)]));
      await cover(page).getByRole('button', { name: 'たたむ' }).click();
      await turn(page, healthy({}, [closing(2000)]));
      await cover(page).waitFor({ state: 'detached' });
      same('止めている画面でたたんだら、戻したあとも、たたんだまま', await until(() => bands(page), [[], '終了のお知らせ']), [[], '終了のお知らせ']);
      // まとめた中で、たたんだとき（押したボタンだけが、消える）。
      await turn(page, healthy({}, [accident(), closing(3000)]));
      await page.setViewportSize({ width: 390, height: 800 });
      await row.click();
      await fold.focus();
      await page.keyboard.press('Enter');
      same('まとめた中でたたんでも、焦点は、まとめた行', [await until(() => fold.count(), 0), await on(page, row)], [0, true]);
      await page.setViewportSize({ width: 1280, height: 800 });
      await turn(page, healthy({}, [closing(3000)]));
      await until(async () => (await bands(page))[0].includes('accident'), false);

      // 読み上げ：あとから出た事故だけ。
      const said = () => page.locator('section[aria-live] > .sr-only').allTextContents();
      await turn(page, healthy({}, [accident('いま出た')]));
      same('あとから出た事故は、読み上げる', await until(async () => (await said()).includes('いま出た'), true), true);
      const first = await open(browser, '/', { api: { health: healthy({}, [accident('はじめから')]) } });
      await first.getByText('はじめから').waitFor();
      await first.waitForTimeout(300);
      same('はじめから出ている事故は、読み上げに、割り込まない', (await first.locator('section[aria-live] > .sr-only').allTextContents()).includes('はじめから'), false);
      quiet(first, '読み上げ');

      // 読んでいる所：帯が出ても、消えても、高さが替わっても、動かない。
      // 送りを自分で合わせるブラウザと、合わせないブラウザがある。どちらの形でも見る。
      for (const [where, { width, alone }] of Object.entries({ 1280: { width: 1280 }, 390: { width: 390 }, '390・合わせないブラウザ': { width: 390, alone: true } })) {
        const read = await open(browser, '/', { width });
        await ready(read);
        if (alone) await read.evaluate(() => document.documentElement.style.setProperty('overflow-anchor', 'none'));
        await scrollTo(read, 1500);
        const row = link(read, '記録 45');
        const place = await top(row);
        for (const [what, health] of [['出たとき', healthy({}, [accident()])], ['増えたとき', healthy({}, all)], ['長くなったとき', healthy({}, [accident('長い文。'.repeat(40)), closing()])], ['消えたとき', healthy()]]) {
          const before = JSON.stringify(await bands(read));
          await turn(read, health);
          await until(async () => JSON.stringify(await bands(read)) !== before || what === '長くなったとき', true);
          await still(read);
          await frames(read);
          same(`${where}：帯が${what}、読んでいる所は動かない`, Math.abs((await top(row)) - place) <= 1, true);
        }
        // 帯があるときに見ていた所へ、帯が消えたあとで戻る。
        await turn(read, healthy({}, [accident()]));
        await until(async () => (await bands(read))[0].length, 1);
        await frames(read);
        await row.click();
        await until(async () => (await at(read))?.[0], record(45));
        await turn(read, healthy());
        await until(async () => (await bands(read))[0].length, 0);
        await read.goBack();
        await ready(read);
        same(`${where}：帯があったときに見ていた所へ、消えたあとで戻っても、同じ所`, await until(async () => Math.abs((await top(row)) - place) <= 1, true), true);
        await scrollTo(read, 0);
        await turn(read, healthy({}, [accident()]));
        await until(async () => (await bands(read))[0].length, 1);
        await frames(read);
        same(`${where}：いちばん上にいるなら、帯を見せる`, [await y(read), await top(read.locator('[data-band=accident]')) >= 0], [0, true]);
        quiet(read, `読んでいる所 ${where}`);
        await read.context().close();
      }

      // 帯があるとき、いちばん下で中身が短くなって位置が詰まっても、本人が戻したとはみない（隠れたヘッダーは、出てこない）。
      const low = await open(browser, '/', { api: { health: healthy({}, [accident()]) } });
      await ready(low);
      await until(async () => (await bands(low))[0].length, 1);
      await until(() => low.evaluate(() => document.documentElement.style.getPropertyValue('--lead') !== ''), true); // 帯の高さの分が、下にも空いてから
      /** いちばん下へ送る。字の形があとから届くと、下の帯の行が増えて、ページが伸びるので、伸びなくなるまで。 */
      const bottom = async () => {
        const sent = () => low.evaluate(() => { window.scrollTo(0, 1e6); return [document.fonts.status, window.scrollY]; });
        let last = await sent();
        await until(async () => { const before = last; await frames(low); last = await sent(); return last[0] === 'loaded' && last[1] === before[1]; }, true);
        return last[1];
      };
      const room = (more) => low.getByRole('main').evaluate((el, px) => { el.style.paddingBottom = px ? `calc(${getComputedStyle(el).paddingBottom} + ${px}px)` : ''; }, more);
      await room(30);
      const end = await bottom();
      await frames(low);
      await room(0);
      await frames(low);
      same('帯があるとき、中身が短くなって位置が詰まっても、ヘッダーは出てこない', await low.evaluate((from) => [Math.round(from - window.scrollY), getComputedStyle(document.documentElement).getPropertyValue('--stuck').trim()], end), [30, '0px']);
      quiet(low, '詰まる');

      // 開き直したとき：前の知らせを、はじめから出す（あとから押し下げない）。
      const again = await open(browser, '/', { api: { health: healthy({}, [accident()]) } });
      await again.locator('[data-band=accident]').waitFor();
      const let_go = await hold(again, '**/api/health');
      await again.reload();
      await ready(again);
      same('開き直したとき、答えを待たずに出ている', [(await bands(again))[0], again.api.asked.filter((name) => name === 'health').length], [['accident'], 1]);
      let_go();
      quiet(again, '開き直し');
    },

    async '枠・知らせの印：総合メニューと、その中'(browser) {
      const HAS = '（新しい知らせがあります）';
      const told = (...ats) => json(200, { runner: null, records: [], requests: [], notices: ats.map((time) => ({ id: 'r1', what: 'approved', at: time })) });
      const api = { session: WHO(), 'records/own': told(200, 100) };
      const label = (page) => menu(page).getAttribute('aria-label');
      const asked = (page) => page.api.asked.filter((name) => name === 'records/own').length;
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width, look: { news: true, firsts: true }, api });
        await ready(page);
        same(`${width}：届いていれば、総合メニューに、印と、読み上げの名前`, [await until(() => label(page), `総合メニュー${HAS}`), await menu(page).locator('[data-news]').count(), await menu(page).locator('span[aria-hidden]').count()], [`総合メニュー${HAS}`, 1, 1]);
        await menu(page).click();
        await sheet(page).waitFor();
        const row = sheet(page).getByRole('link', { name: /^申請の状況/ });
        same(`${width}：メニューの中の行に、何の印かが、字でも分かる`, [await row.innerText().then((t) => t.includes('新しい知らせ')), await row.locator('[data-news]').count()], [true, 1]);
        same(`${width}：アカウントの行は、名前`, (await sheet(page).getByRole('link', { name: /アカウント・設定/ }).innerText()).split('\n')[0].trim(), '走者');
        await row.click();
        await page.getByRole('button', { name: '知らせを見た' }).click();
        same(`${width}：見せたら、消える`, [await until(async () => (await label(page)).includes(HAS), false), await menu(page).locator('[data-news]').count()], [false, 0]);
        await page.goto(`${FRAME}/`);
        await ready(page);
        await until(() => asked(page), 1);
        await page.waitForTimeout(300);
        same(`${width}：開き直しても、消えたまま。続けては、聞かない`, [(await label(page)).includes(HAS), asked(page)], [false, 1]);
        await menu(page).click();
        await sheet(page).waitFor();
        same(`${width}：行は、残っている`, [await row.count(), await row.locator('[data-news]').count()], [1, 0]);
        quiet(page, `印 ${width}`);
        await page.context().close();
      }
      for (const [what, { look, more }] of Object.entries({
        見せる画面が無い: { look: {}, more: {} },
        入っていない: { look: { news: true }, more: { session: NOBODY } },
        その機能を止めている: { look: { news: true }, more: { health: healthy({ features: ['own-records'] }) } },
      })) {
        const page = await open(browser, '/', { look, api: { ...api, ...more } });
        await ready(page);
        await page.waitForTimeout(400);
        same(`${what}：聞かない。印も出ない`, [asked(page), await page.locator('[data-news]').count()], [0, 0]);
        quiet(page, what);
        await page.context().close();
      }

      const long = '長い名前'.repeat(12);
      const page = await open(browser, '/', { width: 320, look: { news: true, admin: true }, api: { ...api, session: WHO({ name: { ja: long, romaji: 'Long' }, admin: true }) } });
      await ready(page);
      await until(() => label(page), `総合メニュー${HAS}`);
      await menu(page).click();
      await sheet(page).waitFor();
      same('長い名前でも、はみ出さない', await sheet(page).evaluate((el) => [...el.querySelectorAll('*')].every((one) => one.getBoundingClientRect().right <= innerWidth + 1 || one.closest('[class*=who]'))), true);
      await link(page, '管理者の画面').click();
      same('管理者には、管理者の画面への行がある', await until(async () => (await at(page))?.[0], '/admin/queue'), '/admin/queue');
      const plain = await open(browser, '/', { look: { admin: true }, api: { session: SOMEONE } });
      await ready(plain);
      await menu(plain).click();
      await sheet(plain).getByRole('link', { name: 'アカウント・設定' }).waitFor();
      same('名前の無い人は、入口の名前だけ。管理者の行は無い', await link(plain, '管理者の画面').count(), 0);
      quiet(plain, '名前が無い');
    },

    async '枠・止まる：重ならない・はみ出さない'(browser) {
      const long = accident('記録の一覧が、正しく出ないことがあります。直しています。'.repeat(3));
      for (const [width, height] of [[1440, 900], [768, 900], [390, 844], [320, 640], [844, 390]]) {
        for (const size of ['100%', '200%']) {
          const at = `${width}×${height} ${size}`;
          const scale = async (page) => { await page.evaluate((to) => { document.documentElement.style.fontSize = to; }, size); await still(page); };
          const page = await open(browser, '/', { width, height, look: { ai: 'on', app: true, news: true }, api: { session: WHO(), health: healthy({}, [long, closing()]), 'records/own': json(200, { runner: null, records: [], requests: [], notices: [{ id: 'r1', what: 'approved', at: 5 }] }) } });
          await ready(page);
          await turn(page, FULL);
          await until(async () => (await bands(page))[1] !== null, true);
          await scale(page);
          await page.getByRole('button', { name: /アクセスが集中しています/ }).click();
          same(`${at}：帯を全部開いても、横にはみ出さず、字が切れない`, [await until(() => overflow(page), 0), await page.evaluate(() => [...document.querySelectorAll('[data-band] :is(p, dt, dd, button)')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline').map((el) => el.textContent))], [0, []]);
          const boxes = await page.evaluate(() => { const [bar, mark] = [menuOf(), document.querySelector('header [data-news]')].map((el) => el.getBoundingClientRect()); function menuOf() { return document.querySelector('header button'); } return [mark.left >= bar.left, mark.right <= bar.right + 0.5, mark.top >= bar.top, mark.bottom <= bar.bottom]; });
          same(`${at}：印は、総合メニューのボタンの中`, boxes, [true, true, true, true]);
          await stop(page);
          same(`${at}：止めている画面は、横にはみ出さず、下まで送れる`, await cover(page).evaluate(async (el) => { el.scrollTo(0, 1e6); await new Promise((r) => requestAnimationFrame(r)); const last = [...el.querySelectorAll('h1, p, dd, a')].at(-1).getBoundingClientRect(); return [el.scrollWidth - el.clientWidth, last.bottom <= innerHeight + 1]; }), [0, true]);
          quiet(page, at);
          await page.context().close();
        }
      }
      // 作業の場所（画面の高さに収める画面）で、帯が高いとき。
      for (const [width, height] of [[1280, 800], [844, 390], [390, 844]]) {
        const work = await open(browser, '/tsurumi', { width, height, api: { health: healthy({}, [long, closing()]) } });
        const pane = work.locator('[data-pane=list]');
        await pane.waitFor();
        await work.locator('[data-band=accident]').waitFor();
        await still(work);
        same(`${width}×${height}：帯が高くても、作業の場所は、つぶれない`, await until(() => pane.evaluate((el) => el.clientHeight >= 200), true), true);
        quiet(work, `作業の場所 ${width}`);
        await work.context().close();
      }
      // 色をまとめて替える設定・動きを減らす設定。
      const forced = await open(browser, '/', { forcedColors: 'active', reducedMotion: 'reduce', look: { news: true }, api: { session: WHO(), health: healthy({}, [accident()]), 'records/own': json(200, { runner: null, records: [], requests: [], notices: [{ id: 'r1', what: 'approved', at: 5 }] }) } });
      await ready(forced);
      await forced.locator('header [data-news]').waitFor();
      same('色をまとめて替える設定でも、印が見える', await forced.locator('header [data-news]').evaluate((el) => { const s = getComputedStyle(el); return s.borderTopColor !== getComputedStyle(document.body).backgroundColor && s.borderTopWidth === '6px'; }), true);
      await stop(forced);
      await resume(forced);
      same('動きを減らす設定でも、覆って、戻る', await until(() => at(forced), HOME), HOME);
      quiet(forced, '色と動き');
    },
  };
}
