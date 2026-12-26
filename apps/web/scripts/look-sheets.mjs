// 重ねて開く入れ物・書きかけの守り・戻る操作（DK-0150〜DK-0152）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 見本の中身は sample/frame/sheets.tsx。

export function sheetChecks({ FRAME, open, same, until, still, link, menu, sheet, back, steps, y, scrollTo, loadsOf, quiet, mainFocused, focusedName, healthy, engine }) {
  const RUN = '7b1c2d3e4f50';
  const person = (n) => `person.hito-${10000001 + n}`;
  const on = (path, ...sheets) => (sheets.length ? `${path}?sheet=${sheets.join(',')}` : path);
  const AI = 'AI相談';
  /** いまの、住所・題・開いている入れ物の見出し（下から）。食い違わないかを、1度に見る。 */
  const over = (page) =>
    page
      .evaluate(() => [location.pathname + location.search, document.title.replace(/ - EliteRunDB$/, ''), [...document.querySelectorAll('[role="dialog"]:not([data-closed])')].map((el) => document.getElementById(el.getAttribute('aria-labelledby'))?.textContent)])
      .catch(() => null);
  const shut = (path = '/ai', title = AI) => [path, title, []];
  const shown = (sheets, titles, path = '/ai', title = AI) => [on(path, ...sheets), `${titles.at(-1)} - ${title}`, titles];
  const is = async (page, what, want) => same(what, await until(() => over(page), want), want);
  /** どれに落ち着くかが、速さで替わる所：`goals` のどれかに落ち着く（1秒あけて2度見て、同じ）まで待つ。落ち着かなければ、さいごに見たもの。 */
  const settled = async (page, goals) => {
    let now = null;
    await until(async () => {
      const before = JSON.stringify(await over(page));
      await page.waitForTimeout(1000);
      now = await over(page);
      return JSON.stringify(now) === before && goals.some((goal) => JSON.stringify(goal) === before);
    }, true);
    return now;
  };
  const box = (page, name) => page.getByRole('dialog', { name, exact: true });
  /** 閉じる動きが終わり、借りた部品が、焦点を動かし終わるまで待つ。 */
  const gone = async (page) => {
    await page.waitForFunction(() => !document.querySelector('[role="dialog"][data-closed]'));
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  };
  /** 開いて、入れ物に焦点が来るまで待つ。 */
  const opened = (page, name) => until(() => box(page, name).evaluate((el) => el.contains(document.activeElement)).catch(() => false), true);
  /**
   * 読み込み直したあとの、送った位置。Firefox は、位置を戻したあとに書体が届くと、読んでいる字が動かないように、1px だけ送ることがある
   * （字が、行の中で 1px 動くため。面の位置は、替わらない）。その 1px だけは、同じとみる。
   */
  const about = async (page, top) => { const at = await y(page); return engine() === 'firefox' && Math.abs(at - top) === 1 ? top : at; };
  /** 入れ物の中身が届くまで待つ。届くと、下から出る入れ物は背が伸び、✕ が上へ動く。ちょうどその時に押すと、押したことが消える。 */
  const filled = (page) => page.waitForFunction(() => document.querySelector('[role="dialog"]') && !document.querySelector('[role="dialog"] [role="status"]'));
  const nowhere = (page) => page.evaluate(() => document.activeElement === document.body || document.activeElement === null);
  const close = (page, name) => box(page, name).getByRole('button', { name: '閉じる', exact: true });
  const people = (page) => page.locator('[data-people]').waitFor();
  /** 一覧の候補。上に重ねているあいだは、読み上げからは隠れている（役割と名前では、引けない）。 */
  const pick = (page, n) => page.locator('[data-people] a').nth(n);
  /** 入れ物の後ろの、何もない所（リンクの無い所）を押す。 */
  const behind = (page, width) => page.mouse.click(width > 700 ? 480 : 195, 90);
  /** その真ん中を、マウスで押す。Playwright の click は、下に留まる足の物でも、先に中を送ってしまう。 */
  const press = async (page, at) => { const r = await at.boundingBox(); await page.mouse.click(r.x + r.width / 2, r.y + r.height / 2); };
  const ASK = '入力の途中です';
  const ask = (page) => box(page, ASK);
  const keep = (page) => ask(page).getByRole('button', { name: '入力を続ける' });
  const drop = (page) => ask(page).getByRole('button', { name: /^消して/ });

  return {
    async '枠・入れ物：開く・閉じる・進む・読み込み直す・直接開く'(browser) {
      for (const width of [1280, 390]) {
        for (const [name, path, title] of [['人 12', person(12), '人 12 の詳細'], ['はじめに', 'intro', 'はじめに']]) {
          const at = `${width} ${name}`;
          const page = await open(browser, '/ai', { width, height: 800 });
          await people(page);
          await scrollTo(page, name === '人 12' ? 1100 : 1900);
          const top = await y(page);
          const before = await steps(page);
          const ways = { '✕': () => close(page, title).click(), Esc: () => page.keyboard.press('Escape'), 戻る: () => page.goBack() };
          if (name === 'はじめに' || width === 1280) ways['後ろ'] = () => behind(page, width); // スマホの幅では、右から出る物が、全部を覆う
          for (const [how, shutIt] of Object.entries(ways)) {
            await link(page, name).click();
            await is(page, `${at}：開くと、住所・題・見出しが、一緒に替わる（${how}）`, shown([path], [title]));
            same(`${at}：入れ物に、焦点が来る（${how}）`, await opened(page, title));
            same(`${at}：履歴は、1つだけ足す（${how}）`, await steps(page), before + 1);
            await shutIt();
            await is(page, `${at}：${how}で閉じる`, shut());
            await gone(page);
            same(`${at}：${how}で閉じると、押した所に焦点が戻り、後ろは動いていない`, [await focusedName(page), await y(page)], [name, top]);
          }
          await page.goForward();
          await is(page, `${at}：進むで、開き直す`, shown([path], [title]));
          await opened(page, title);
          same(`${at}：開き直しても、後ろは動かない`, await y(page), top);
          await page.reload();
          await is(page, `${at}：読み込み直しても、開いたまま`, shown([path], [title]));
          await opened(page, title);
          same(`${at}：読み込み直しても、後ろは、見ていた所`, await until(() => about(page, top), top), top);
          await filled(page);
          await close(page, title).click();
          await is(page, `${at}：読み込み直したあとの ✕ も、1つ前へ`, shut());
          await gone(page);
          same(`${at}：読み込み直したあとに閉じても、押した所に焦点が戻る`, [await focusedName(page), await about(page, top)], [name, top]);
          same(`${at}：足した履歴は、増えも減りもしない`, await steps(page), before + 1);
          quiet(page, at);

          const direct = await open(browser, on('/ai', path), { width, height: 800 });
          await is(direct, `${at}：直接開く`, shown([path], [title]));
          await opened(direct, title);
          const alone = await steps(direct);
          await filled(direct);
          await close(direct, title).click();
          await is(direct, `${at}：直接開いた物を閉じると、外した住所`, shut());
          await gone(direct);
          same(`${at}：そのとき、履歴は足さず、焦点は、中身の面`, [await steps(direct), await mainFocused(direct)], [alone, true]);
          quiet(direct, `直接 ${at}`);
          await page.context().close();
          await direct.context().close();
        }
      }
    },

    async '枠・入れ物：2つ重ねる'(browser) {
      for (const width of [1280, 390]) {
        for (const [first, a, aTitle, second, b, bTitle] of [
          ['人 3', person(3), '人 3 の詳細', 'この人の狩り', `hunted.${RUN}`, '狩りの詳細'],
          ['人 3', person(3), '人 3 の詳細', 'この上に、はじめに', 'intro', 'はじめに'],
          ['はじめに', 'intro', 'はじめに', 'はじめの狩り', `hunted.${RUN}`, '狩りの詳細'],
          ['下で書く', 'write-below', '下で書く', '重ねて見る', `hunted.${RUN}`, '狩りの詳細'],
        ]) {
          const at = `${width} ${first} の上に ${bTitle}`;
          const page = await open(browser, '/ai', { width, height: 800 });
          await people(page);
          await link(page, first).click();
          await opened(page, aTitle);
          const top = await y(page);
          const before = await steps(page);
          const both = shown([a, b], [aTitle, bTitle]);
          for (const [how, shutIt] of Object.entries({ '✕': () => close(page, bTitle).click(), Esc: () => page.keyboard.press('Escape'), 戻る: () => page.goBack() })) {
            await link(page, second).click();
            await is(page, `${at}：重ねる（${how}）`, both);
            await opened(page, bTitle);
            await shutIt();
            await is(page, `${at}：${how}では、上だけが閉じる`, shown([a], [aTitle]));
            await gone(page);
            same(`${at}：${how}で上を閉じると、下の入れ物の、押した所に焦点が戻る`, [await focusedName(page), await steps(page)], [second, before + 1]);
          }
          await page.goForward();
          await is(page, `${at}：進むで、また重なる`, both);
          await page.reload();
          await is(page, `${at}：読み込み直しても、2つとも`, both);
          await opened(page, bTitle);
          await filled(page);
          await close(page, bTitle).click();
          await is(page, `${at}：読み込み直しても、上だけを閉じられる`, shown([a], [aTitle]));
          await gone(page);
          same(`${at}：そのとき、焦点は、下の入れ物の中`, [await nowhere(page), await box(page, aTitle).evaluate((el) => el.contains(document.activeElement))], [false, true]);
          await page.goBack();
          await is(page, `${at}：続けて戻ると、下も閉じる`, shut());
          await gone(page);
          same(`${at}：はじめの所に焦点が戻り、後ろは動いていない`, [await focusedName(page), await y(page)], [first, top]);
          quiet(page, at);

          const direct = await open(browser, on('/ai', a, b), { width, height: 800 });
          await is(direct, `${at}：2つを直接開く`, both);
          same(`${at}：2つを直接開くと、上に焦点`, await opened(direct, bTitle));
          await direct.keyboard.press('Escape');
          await is(direct, `${at}：直接開いた2つの、上を閉じる`, shown([a], [aTitle]));
          await gone(direct);
          await opened(direct, aTitle);
          await direct.keyboard.press('Escape');
          await is(direct, `${at}：直接開いた2つの、下も閉じる`, shut());
          await gone(direct);
          same(`${at}：直接開いた2つを閉じたあとの焦点`, await mainFocused(direct));
          quiet(direct, `直接 ${at}`);
          await page.context().close();
          await direct.context().close();
        }
      }
      // 後ろを押すと、2つとも閉じる。3つめは、上の1つと入れ替わる。住所の3つは、上と下だけ。
      const page = await open(browser, '/ai');
      await people(page);
      const first = await steps(page);
      await link(page, '人 3').click();
      await opened(page, '人 3 の詳細');
      await link(page, 'この人の狩り').click();
      await opened(page, '狩りの詳細');
      await link(page, '書き直す').click();
      await is(page, '3つめは、上の1つと入れ替わる', shown([person(3), 'write'], ['人 3 の詳細', '書く']));
      same('そのとき、履歴は足さない', await steps(page), first + 2);
      await opened(page, '書く');
      await behind(page, 1280);
      await is(page, '後ろを押すと、2つとも閉じる', shut());
      await gone(page);
      same('2つとも閉じたら、はじめの所に焦点が戻る', await focusedName(page), '人 3');
      await page.goForward();
      await is(page, '2つ閉じたあとも、1つずつ進める', shown([person(3)], ['人 3 の詳細']));
      await page.goto(`${FRAME}${on('/ai', person(1), 'intro', person(2), `hunted.${RUN}`)}`);
      await is(page, '住所に3つ以上なら、いちばん下と、いちばん上', shown([person(1), `hunted.${RUN}`], ['人 1 の詳細', '狩りの詳細']));
      // 続けて選べる入れ物（swap）も、ほかの入れ物の上では、後ろを押せば閉じる。答えてから進む入れ物（stay）は、下から出ていても、閉じない。
      for (const [sheets, titles, left] of [
        [['intro', person(1)], ['はじめに', '人 1 の詳細'], 1],
        [['firm'], ['答えてから'], 1],
      ]) {
        await page.goto(`${FRAME}${on('/ai', ...sheets)}`);
        const name = String(titles);
        await is(page, `直接開く：${name}`, shown(sheets, titles));
        await opened(page, titles.at(-1));
        await behind(page, 1280);
        await page.waitForTimeout(400);
        await is(page, `後ろを押す：${name}`, shown(sheets.slice(0, left), titles.slice(0, left)));
      }
      quiet(page, '重ねる');
    },

    // 試し（main に入れない）：読み込み直したあと、画面が出ないことがあるか。止まったら、中の様子を書き出す。
    ...Object.fromEntries((process.env.ONLY ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12] : []).map((lane) => [`枠・試し：読み直し ${lane}`, async (browser) => {
      let bad = 0;
      const N = Number(process.env.TRY ?? 45);
      for (let k = 0; k < N && bad < 3; k++) {
        const heard = [];
        let from = Date.now();
        const note = (text) => heard.push(`${Date.now() - from} ${text}`);
        const page = await open(browser, '/ai', { before: (page) => {
          page.on('request', (r) => note(`→ ${r.resourceType()} ${r.url().slice(-60)}`));
          page.on('requestfinished', (r) => note(`済 ${r.url().slice(-60)}`));
          page.on('requestfailed', (r) => note(`× ${r.url().slice(-60)} ${r.failure()?.errorText}`));
          page.on('console', (m) => note(`言 ${m.type()} ${m.text().slice(0, 200)}`));
          page.on('pageerror', (e) => note(`誤 ${e.message.slice(0, 200)}`));
          page.on('framenavigated', (f) => note(`移 ${f.url().slice(-60)}`));
          page.on('load', () => note('load'));
          page.on('domcontentloaded', () => note('dom'));
        } });
        await people(page);
        await link(page, '人 5').click();
        await opened(page, '人 5 の詳細');
        await link(page, '人 7').click();
        await is(page, '試し', shown([person(7)], ['人 7 の詳細']));
        await box(page, '人 7 の詳細').getByRole('radio', { name: 'くわしく' }).click();
        await is(page, '試し', shown([`${person(7)}.more`], ['人 7 の詳細']));
        note('---- 読み直す');
        const at = heard.length;
        from = Date.now();
        await page.reload();
        note('reload が返った');
        const ok = await page.locator('[data-step]').waitFor({ timeout: 12_000 }).then(() => true, () => false);
        if (!ok) {
          bad++;
          const inside = await Promise.race([
            page.evaluate(async () => ({
              state: document.readyState, title: document.title, html: document.documentElement.outerHTML.slice(0, 1200), shown: document.visibilityState,
              nav: performance.getEntriesByType('navigation').map((n) => [n.type, Math.round(n.duration)]),
              files: performance.getEntriesByType('resource').map((r) => [r.name.slice(-50), Math.round(r.startTime), Math.round(r.duration), r.responseStatus]),
              raf: await Promise.race([new Promise((f) => requestAnimationFrame(() => f('来る'))), new Promise((f) => setTimeout(f, 1000, '来ない'))]),
              locks: await Promise.race([navigator.locks?.query().then((q) => JSON.stringify(q)), new Promise((f) => setTimeout(f, 1000, '答えない'))]),
              db: await Promise.race([indexedDB.databases().then((d) => JSON.stringify(d)), new Promise((f) => setTimeout(f, 2000, '答えない'))]),
            })),
            new Promise((f) => setTimeout(f, 8000, '中を読めない')),
          ]);
          console.log(`試し：止まった（${lane} の ${k + 1} 回め）：${JSON.stringify(inside)}`);
          console.log(`試し：音：${JSON.stringify(heard.slice(at))}`);
          const later = await page.locator('[data-step]').waitFor({ timeout: 25_000 }).then(() => '出た', () => 'まだ出ない');
          console.log(`試し：さらに 25 秒待つと：${later}`);
          await page.reload();
          console.log(`試し：もう1度読み直すと：${await page.locator('[data-step]').waitFor({ timeout: 12_000 }).then(() => '出た', () => 'まだ出ない')}`);
        }
        await page.context().close();
      }
      console.log(`試し：${lane}：${N} 回のうち、止まった ${bad}`);
      same('試し：止まらない', bad, 0);
    }])),

    async '枠・入れ物：一覧の別の候補・中の切り替え'(browser) {
      const page = await open(browser, '/ai');
      await people(page);
      await scrollTo(page, 700);
      const before = await steps(page);
      await link(page, '人 5').click();
      await opened(page, '人 5 の詳細');
      await box(page, '人 5 の詳細').evaluate((el) => el.scrollTo(0, 300));
      await link(page, '人 7').click();
      await is(page, '別の候補を押すと、開いたまま、中身が替わる', shown([person(7)], ['人 7 の詳細']));
      same('そのとき、履歴を足さず、後ろは動かず、中は頭から', [await steps(page), await y(page), await until(() => box(page, '人 7 の詳細').evaluate((el) => el.scrollTop), 0)], [before + 1, 700, 0]);
      same('替わったことを、読み上げる', await until(() => page.locator('section[aria-live] > .sr-only').last().textContent(), '人 7 の詳細'), '人 7 の詳細');
      same('選んでいる候補の印', await page.locator('[data-people] [aria-current]').allTextContents(), ['人 7']);
      await box(page, '人 7 の詳細').getByRole('radio', { name: 'くわしく' }).click();
      await is(page, '中の切り替えも、住所に出る', shown([`${person(7)}.more`], ['人 7 の詳細']));
      same('中の切り替えは、履歴を足さず、閉じない', [await steps(page), await page.locator('[data-step]').textContent()], [before + 1, 'more']);
      await page.reload();
      await is(page, '読み込み直しても、同じ面', shown([`${person(7)}.more`], ['人 7 の詳細']));
      same('面が、そのまま出る', await until(() => page.locator('[data-step]').textContent(), 'more'), 'more');
      // 上に重ねたまま、後ろの候補。
      await link(page, 'この人の狩り').click();
      await opened(page, '狩りの詳細');
      await pick(page, 6).click();
      await is(page, '重ねたまま別の候補を押すと、上が閉じて、下が替わる', shown([person(6)], ['人 6 の詳細']));
      await page.goBack();
      await is(page, 'そのあとの戻るは、一覧へ', shut());
      await gone(page);
      same('閉じると、最後に押した候補に、焦点が戻る', [await focusedName(page), await y(page)], ['人 6', 700]);
      // 開いたまま、Ctrl で押すと、別のタブで、同じ形が開く。
      await link(page, '人 5').click();
      await opened(page, '人 5 の詳細');
      const [tab] = await Promise.all([page.context().waitForEvent('page'), link(page, '人 8').click({ modifiers: ['ControlOrMeta'] })]);
      await is(tab, 'Ctrl で押すと、別のタブで開く', shown([person(8)], ['人 8 の詳細']));
      await is(page, 'もとのタブは、そのまま', shown([person(5)], ['人 5 の詳細']));
      await tab.close();
      // 後ろを送ってから閉じても、送った所のまま。
      await page.mouse.move(200, 400);
      await page.mouse.wheel(0, 240);
      const moved = await until(async () => (await y(page)) > 700, true);
      await page.waitForTimeout(400);
      const there = await y(page);
      await page.keyboard.press('Escape');
      await is(page, '後ろを送ったあとに閉じる', shut());
      await gone(page);
      same('後ろを送ってから閉じても、戻されない', [moved, await y(page)], [true, there]);
      quiet(page, '別の候補');
    },

    async '枠・入れ物：中から移って、戻る'(browser) {
      const hunts = ['/hunt/history', '狩り履歴', []];
      for (const width of [1280, 390]) {
        const page = await open(browser, '/ai', { width, height: 800 });
        await people(page);
        await scrollTo(page, 900);
        const top = await y(page);
        await link(page, '人 9').click();
        await opened(page, '人 9 の詳細');
        await box(page, '人 9 の詳細').evaluate((el) => el.scrollTo(0, 260));
        await page.waitForTimeout(300);
        await press(page, link(page, '狩り履歴で開く'));
        await is(page, `${width}：移ると、入れ物は閉じる`, hunts);
        await gone(page);
        same(`${width}：「← 戻る」に、入れ物の名前。焦点は、中身の面`, [(await back(page).textContent()).trim(), await mainFocused(page)], ['人 9 の詳細へ戻る', true]);
        await back(page).click();
        await is(page, `${width}：戻ると、入れ物が開いたままの、もとの画面`, shown([person(9)], ['人 9 の詳細']));
        same(`${width}：後ろも、入れ物の中も、見ていた所`, [await until(() => y(page), top), await until(() => box(page, '人 9 の詳細').evaluate((el) => el.scrollTop), 260)], [top, 260]);
        same(`${width}：押したリンクに、焦点が戻る`, await until(() => focusedName(page), '狩り履歴で開く'), '狩り履歴で開く');
        await page.waitForTimeout(300);
        same(`${width}：そのまま、動かない`, await focusedName(page), '狩り履歴で開く');
        await page.goForward();
        await is(page, `${width}：進む`, hunts);
        await page.reload();
        await is(page, `${width}：移った先で、読み込み直す`, hunts);
        same(`${width}：読み込み直したら、入れ物の、ふだんの名前`, (await back(page).textContent()).trim(), '人の詳細へ戻る');
        await back(page).click();
        await is(page, `${width}：そこから戻っても、開いた形`, shown([person(9)], ['人 9 の詳細']));
        await opened(page, '人 9 の詳細');
        await page.keyboard.press('Escape');
        await is(page, `${width}：閉じる`, shut());
        await gone(page);
        same(`${width}：閉じたら、はじめに押した所`, [await focusedName(page), await y(page)], ['人 9', top]);
        same(`${width}：名前は、履歴に残さない`, await page.evaluate(() => JSON.stringify(history.state).includes('人')), false);
        quiet(page, `移って戻る ${width}`);
        await page.context().close();
      }
      // 重ねた上から移る。
      const page = await open(browser, on('/ai', person(2), `hunted.${RUN}`));
      await opened(page, '狩りの詳細');
      await link(page, '履歴へ').click();
      await is(page, '重ねた上から移る', hunts);
      same('「← 戻る」は、上の入れ物の名前', (await back(page).textContent()).trim(), '狩りの詳細へ戻る');
      await back(page).click();
      await is(page, '戻ると、2つとも開いた形', shown([person(2), `hunted.${RUN}`], ['人 2 の詳細', '狩りの詳細']));
      same('そのとき、上の入れ物の、押したリンクに、焦点が戻る', await until(() => focusedName(page), '履歴へ'), '履歴へ');
      await gone(page);
      await link(page, '履歴へ').click();
      await is(page, 'もう1度、移る', hunts);
      await gone(page);
      await back(page).click();
      await is(page, '閉じる動きが終わってから戻っても、2つとも開いた形', shown([person(2), `hunted.${RUN}`], ['人 2 の詳細', '狩りの詳細']));
      same('そのときも、押したリンクに、焦点が戻る', await until(() => focusedName(page), '履歴へ'), '履歴へ');
      quiet(page, '重ねた上から');
    },

    async '枠・入れ物：続けて押す・束を待つ'(browser) {
      const page = await open(browser, '/hunt/history');
      await until(() => over(page), ['/hunt/history', '狩り履歴', []]);
      await menu(page).click();
      await sheet(page).getByRole('link', { name: 'AI相談' }).click();
      await is(page, '一覧へ', shut());
      await gone(page);
      await link(page, '人 1').click();
      await opened(page, '人 1 の詳細');
      const x = await close(page, '人 1 の詳細').elementHandle();
      await x.evaluate((el) => { el.click(); el.click(); });
      await is(page, '✕ を2度押しても、1つだけ戻る', shut());
      await x.evaluate((el) => { el.click(); });
      await page.waitForTimeout(500);
      await is(page, '消えていく途中に押しても、動かない', shut());
      await link(page, '人 1').evaluate((a) => { a.click(); setTimeout(() => history.back(), 0); }); // 履歴に足されるのは、押した仕事が終わったとき
      await page.waitForTimeout(500);
      await is(page, '開いた直後に戻る：住所と中身が合う', shut());
      await link(page, '人 1').click();
      await opened(page, '人 1 の詳細');
      await page.evaluate(() => { document.querySelector('[role="dialog"] header button').click(); [...document.querySelectorAll('[data-people] a')][3].click(); });
      await is(page, '閉じている途中に別の候補を押すと、その候補が開く', shown([person(3)], ['人 3 の詳細']));
      await opened(page, '人 3 の詳細');
      await page.goBack();
      await is(page, 'その戻るで、一覧へ', shut());
      await page.goBack();
      await is(page, 'もう1つ戻ると、その前の画面', ['/hunt/history', '狩り履歴', []]);
      await page.goForward();
      await is(page, '進むと、一覧', shut());

      // 別の画面の束を待つあいだに、開いて、閉じる。
      let let_go;
      const held = new Promise((r) => { let_go = r; });
      await page.route('**/assets/late-*.js', async (route) => { await held; await route.continue().catch(() => {}); });
      await page.evaluate(() => { document.querySelector('header a[aria-label="バッグ"]').click(); [...document.querySelectorAll('[data-people] a')][2].click(); });
      await is(page, '画面の束を待つあいだに開く', shown([person(2)], ['人 2 の詳細']));
      await opened(page, '人 2 の詳細');
      await page.keyboard.press('Escape');
      await is(page, 'それを閉じる', shut());
      // 待っているあいだに、総合メニューから、もとの画面を押す：戻るを、メニューが受けてしまわない。0.4 秒のうちに済むように、ページの中で押す。
      await page.evaluate(async () => {
        document.querySelector('header a[aria-label="バッグ"]').click();
        document.querySelector('header button[aria-haspopup="dialog"]').click();
        for (;;) {
          const from = [...document.querySelectorAll('[role="dialog"] a')].find((a) => a.textContent.includes('AI相談'));
          if (from) return from.click();
          await new Promise((next) => requestAnimationFrame(next));
        }
      });
      await is(page, '束を待つあいだに、メニューから、もとの画面を押す', shut());
      await gone(page);
      let_go();
      await page.waitForTimeout(500);
      await is(page, 'そのまま、動かない', shut());
      await page.goBack();
      await is(page, '見ていない画面は、履歴に残らない', ['/hunt/history', '狩り履歴', []]);
      await page.goForward();

      // 入れ物の束を待つ。
      let open_up;
      const late = new Promise((r) => { open_up = r; });
      await page.route('**/assets/late-sheet-*.js', async (route) => { await late; await route.continue().catch(() => {}); });
      await link(page, '遅い物').click();
      await is(page, '束を待つあいだも、入れ物と見出しは出る', shown(['late'], ['遅い物']));
      await box(page, '遅い物').getByText('読み込み中').waitFor();
      await opened(page, '遅い物');
      await page.keyboard.press('Escape');
      await is(page, '待つあいだに、閉じられる', shut());
      await gone(page);
      same('そのときも、押した所に焦点が戻る', await focusedName(page), '遅い物');
      open_up();
      await link(page, '遅い物').click();
      await page.locator('[data-late-sheet]').waitFor();
      same('届いたら、出る', true);
      quiet(page, '続けて押す');
    },

    async '枠・入れ物：束が届かない・描けない・枠が落ちる'(browser) {
      const page = await open(browser, '/ai');
      await people(page);
      const loads = loadsOf(page);
      const lost = (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html>' });
      await page.route('**/assets/late-sheet-*.js', lost);
      await link(page, '遅い物').click();
      const late = shown(['late'], ['遅い物']);
      await box(page, '遅い物').getByText('読み込めませんでした').waitFor();
      await is(page, '束が届かないと、入れ物の中だけで伝える', late);
      same('読み込み直しは、1度だけ。後ろの画面は、出ている', [loads(), await page.locator('[data-people]').count()], [1, 1]);
      same('入れ物の中からは、「ホームへ」を出さない', await box(page, '遅い物').getByRole('link').count(), 0);
      await page.unroute('**/assets/late-sheet-*.js', lost);
      await box(page, '遅い物').getByRole('button', { name: 'もう一度' }).click();
      await page.locator('[data-late-sheet]').waitFor();
      await is(page, '「もう一度」で、描ける', late);
      await close(page, '遅い物').click();
      await is(page, '届かなかったあとも、閉じられる', shut());

      const off = await open(browser, '/ai');
      await people(off);
      const again = loadsOf(off);
      await off.context().setOffline(true);
      await link(off, '遅い物').click();
      await box(off, '遅い物').getByText('読み込めませんでした').waitFor();
      await box(off, '遅い物').getByRole('button', { name: 'もう一度' }).click();
      await box(off, '遅い物').getByText('読み込み中').waitFor();
      await box(off, '遅い物').getByText('読み込めませんでした').waitFor();
      same('電波が無いあいだは、読み込み直さず、入れ物の中で伝える', again(), 0);
      await off.keyboard.press('Escape');
      await is(off, '電波が無くても、閉じられる', shut());
      await gone(off);
      await off.context().setOffline(false);
      same('閉じると、押した所に焦点が戻る', await focusedName(off), '遅い物');
      await off.keyboard.press('Enter'); // 指やマウスでは、押す前に読み始めるので、それだけで直ることがある
      await is(off, 'つながってから、開き直す', late);
      same('届かなかった中身を、取りに行き直して、描ける', await until(() => off.locator('[data-late-sheet]').count(), 1), 1);

      const bad = await open(browser, '/ai', { look: { broken: true } });
      await people(bad);
      await link(bad, '落ちる物').click();
      await box(bad, '落ちる物').getByText('表示できませんでした').waitFor();
      same('描けないとき：入れ物の中だけで伝え、後ろは、そのまま', [await over(bad), await bad.locator('[data-people]').count()], [shown(['fallen'], ['落ちる物']), 1]);
      await bad.evaluate(() => { globalThis.look.broken = false; });
      await box(bad, '落ちる物').getByRole('button', { name: 'もう一度' }).click();
      await bad.locator('[data-fine]').waitFor();
      same('「もう一度」で、描けて、焦点は、入れ物の中', [await opened(bad, '落ちる物'), await nowhere(bad)], [true, false]);
      await bad.keyboard.press('Escape');
      await is(bad, '描けたあと、閉じる', shut());
      await gone(bad);
      same('描けなかったあとも、押した所に焦点が戻る', await focusedName(bad), '落ちる物');

      // 開いたまま、枠ごと落ちる。
      await link(bad, '人 1').click();
      await opened(bad, '人 1 の詳細');
      await bad.evaluate(() => { Object.defineProperty(Document.prototype, 'title', { set() { throw new Error('枠が落ちた'); } }); });
      await link(bad, '人 2').click();
      await bad.getByRole('heading', { name: '表示できませんでした' }).waitFor();
      same('開いたまま枠が落ちても、入れ物も幕も残らず、読み込み直せる', [await bad.getByRole('dialog').count(), await bad.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('main') !== null), await bad.getByRole('link', { name: '読み込み直す' }).count()], [0, true, 1]);
    },

    async '枠・入れ物：止めている・消した・指す物が無い・出せない所'(browser) {
      const page = await open(browser, '/ai');
      await people(page);
      await link(page, '人 1').click();
      await opened(page, '人 1 の詳細');
      page.api.health = healthy({ site: true });
      page.api.session = { status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'site-halted' }) };
      await page.evaluate(() => { const at = Date.now(); Date.now = () => at + 120_000; document.dispatchEvent(new Event('visibilitychange')); });
      const under = [on('/ai', person(1)), 'メンテナンス中です', ['人 1 の詳細', undefined]];
      await is(page, '開いたまま、サイトを止める：入れ物の上を覆い、題は、止めていることだけ。住所は替えない', under);
      same('そのとき、焦点は、覆っている面', await until(() => page.evaluate(() => document.activeElement.matches('[data-cover]')), true), true);
      page.api.health = healthy();
      await page.reload();
      await is(page, '戻ったら、また開いた形', shown([person(1)], ['人 1 の詳細']));

      const wiped = await open(browser, on('/ai', person(1), `hunted.${RUN}`));
      await opened(wiped, '狩りの詳細');
      await until(() => wiped.evaluate(async () => (await indexedDB.databases()).length > 0), true);
      const erase = (at) => at.evaluate(async () => { for (const { name } of await indexedDB.databases()) await new Promise((r) => { const it = indexedDB.deleteDatabase(name); it.onsuccess = it.onerror = it.onblocked = r; }); });
      await erase(wiped);
      const erased = 'この端末のデータを消しました';
      await is(wiped, 'データを消したら、入れ物も外れる', [on('/ai', person(1), `hunted.${RUN}`), erased, []]);
      await gone(wiped);
      same('消したあと、前の中身は残らず、焦点は、中身の面', [await wiped.getByText('人 1 の詳細').count(), await mainFocused(wiped)], [0, true]);
      quiet(wiped, '消した');

      // 総合メニュー・止めている知らせ・尋ねる窓を開いたまま、消したとき。
      for (const [what, begin] of Object.entries({
        総合メニュー: async (at) => { await menu(at).click(); await sheet(at).waitFor(); },
        止めている知らせ: async (at) => { await link(at, '人 1').click(); await opened(at, '人 1 の詳細'); await at.getByRole('button', { name: '止めている機能' }).click(); await box(at, '比べるはメンテナンス中です').waitFor(); },
        尋ねる窓: async (at) => { await link(at, '書く').click(); await opened(at, '書く'); await at.getByLabel('メモ').fill('あ'); await at.keyboard.press('Escape'); await ask(at).waitFor(); },
      })) {
        const at = await open(browser, '/ai');
        await people(at);
        await until(() => at.evaluate(async () => (await indexedDB.databases()).length > 0), true);
        await begin(at);
        await erase(at);
        await at.getByRole('heading', { name: erased }).waitFor();
        await until(() => at.getByRole('dialog').count(), 0);
        await gone(at);
        same(`${what}を開いたまま消したら、閉じて、焦点は、中身の面`, [await at.getByRole('dialog').count(), await mainFocused(at)], [0, true]);
        quiet(at, `${what}と消した`);
        await at.context().close();
      }

      // 開いたまま、ほかのタブでログアウトした・サーバーに断られた。
      const signed = await open(browser, on('/ai', person(1), `hunted.${RUN}`), { api: { session: { status: 200, contentType: 'application/json', body: JSON.stringify({ id: 'a1', admitted: true, suspended: false, withdrawing: null }) } } });
      await opened(signed, '狩りの詳細');
      signed.api.session = { status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'signed-out' }) };
      const heard = signed.api.asked.length;
      await signed.evaluate(() => { const at = Date.now(); Date.now = () => at + 120_000; document.dispatchEvent(new Event('visibilitychange')); });
      await until(() => signed.api.asked.slice(heard).includes('session'), true);
      await signed.waitForTimeout(300);
      await is(signed, 'ログインが切れても、開いたまま（この端末の物は、読める）', shown([person(1), `hunted.${RUN}`], ['人 1 の詳細', '狩りの詳細']));
      await signed.keyboard.press('Escape');
      await is(signed, 'そのあとも、閉じられる', shown([person(1)], ['人 1 の詳細']));
      quiet(signed, 'ログインが切れた');

      // 指す物が無い。
      const none = await open(browser, on('/ai', 'hunted.000000000000'));
      /** 届き終わってから、次を開く。途中で離れると、WebKit は、前の画面の束を取りやめて、それを誤りとして残す。 */
      const go = async (path) => { await none.waitForLoadState('networkidle'); await none.goto(`${FRAME}${path}`); };
      await is(none, '公開のページの上で、自分の物が無ければ、黙って外す', shut());
      same('そのとき、何も言わない', await none.getByText('ありません').count(), 0);
      await go(on('/hunt/history', 'hunted.000000000000'));
      await box(none, '狩りの詳細').getByText('この端末には、ありません').waitFor();
      same('自分のページの上なら、無いと言う', true);
      await go(on('/ai', 'gone.0123456789ab'));
      await box(none, '公開の物').getByText('見つかりません').waitFor();
      await close(none, '公開の物').click();
      await is(none, '公開の物が無いときは、そう言って、閉じられる', shut());
      // 出せない所・知らない名前・形の違う値。
      await go('/admin/queue?sheet=intro');
      await is(none, '管理者の画面では、外して置き換える', ['/admin/queue', '管理者の確認待ち', []]);
      await go('/about?sheet=intro');
      await is(none, '枠の無い画面でも', ['/about', 'EliteRunDB の紹介', []]);
      const loads = loadsOf(none);
      for (const raw of ['nothing.1', 'person', 'intro,nothing', 'hunted.x']) {
        await go(`/ai?sheet=${raw}`);
        await is(none, `読めない入れ物（${raw}）は、開かずに、住所に残す`, shut(`/ai?sheet=${raw}`));
      }
      await none.waitForTimeout(400);
      same('いまの版のままなら、読み込み直さない', loads(), 4);
      await link(none, '人 1').click();
      await is(none, '読めない物の上から開いたら、読めないほうは、残さない', shown([person(1)], ['人 1 の詳細']));
      await go(on('/ai', 'person.hito-10000002.later'));
      await is(none, '知らない面は、ふだんの面', shown([person(1)], ['人 1 の詳細']));
      quiet(none, '指す物が無い');
    },

    async '枠・書きかけの守り'(browser) {
      const page = await open(browser, '/hunt/history');
      await until(() => over(page), ['/hunt/history', '狩り履歴', []]);
      await menu(page).click();
      await sheet(page).getByRole('link', { name: 'AI相談' }).click();
      await people(page);
      await gone(page);
      const field = page.getByLabel('メモ');
      for (const [which, side, title] of [['書く', 'write', '書く'], ['下で書く', 'write-below', '下で書く']]) {
        await link(page, which).click();
        await opened(page, title);
        await page.keyboard.press('Escape');
        await is(page, `${title}：書いていなければ、尋ねずに閉じる`, shut());
        await gone(page);
        await link(page, which).click();
        await opened(page, title);
        await field.fill('あいう');
        const before = [await over(page), await steps(page), await y(page)];
        const asked = [before[0][0], before[0][1], [title, ASK]];
        const ways = {
          Esc: () => page.keyboard.press('Escape'),
          '✕': () => close(page, title).click(),
          戻る: () => page.goBack(),
          リンク: () => link(page, '祈願へ').click(),
          ...(side === 'write-below' ? { 後ろ: () => behind(page, 1280) } : {}),
        };
        for (const [how, act] of Object.entries(ways)) {
          await field.focus();
          await act();
          await is(page, `${title}：${how}で、尋ねる。住所と題は、そのまま`, asked);
          await opened(page, ASK);
          await keep(page).click();
          await until(() => over(page), before[0]);
          await gone(page);
          const there = { '✕': '閉じる', リンク: '祈願へ' }[how];
          const at = await page.evaluate(() => [document.activeElement.tagName, document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent]);
          const right = there === undefined ? at[0] === 'INPUT' : at[1] === there || (engine() === 'webkit' && at[0] !== 'BODY');
          same(`${title}：${how}のあと「入力を続ける」：住所・履歴・題・位置・焦点・書いた字が、前のまま`, [await over(page), await steps(page), await y(page), right, await field.inputValue()], [...before, true, 'あいう']);
        }
        // 尋ねているあいだに、もう1度戻る・Esc。後ろを押しても、答えたことにはしない。
        await page.goBack();
        await opened(page, ASK);
        await page.mouse.click(20, 20);
        await page.waitForTimeout(400);
        same(`${title}：尋ねる窓は、後ろを押しても、閉じない`, await ask(page).count(), 1);
        await page.goBack();
        await until(() => over(page), before[0]);
        await gone(page);
        same(`${title}：尋ねているあいだに、もう1度戻ると、続ける`, [await over(page), await steps(page), await field.inputValue()], [before[0], before[1], 'あいう']);
        await page.evaluate(() => { history.back(); history.back(); });
        await page.waitForTimeout(1000);
        // 2度めが、尋ねる窓を閉じていることもある。込んでいれば、窓は、あとから出る。
        await until(async () => { if (await ask(page).count()) await page.keyboard.press('Escape'); return over(page); }, before[0]);
        same(`${title}：続けて2度戻っても、動かない`, [await over(page), await field.inputValue(), await page.evaluate(() => history.state.__TSR_index)], [before[0], 'あいう', 2]);
        await gone(page);
        // 消す。
        await page.goBack();
        await opened(page, ASK);
        await still(page); // 出る動きの途中で閉じると、消える動きも、その分だけ短くなる
        const fading = await drop(page).evaluate(async (button) => {
          const window_ = button.closest('[role=dialog]');
          button.click();
          for (const start = performance.now(); window_.isConnected && performance.now() - start < 100; ) await new Promise((next) => requestAnimationFrame(next));
          return window_.isConnected;
        });
        same(`${title}：尋ねる窓は、入れ物と一緒に、消えていく（先に、ぱっと消えない）`, fading);
        await is(page, `${title}：戻るを、「消して閉じる」と、閉じる`, shut());
        await gone(page);
        same(`${title}：閉じたら、押した所に焦点`, await focusedName(page), which);
        await link(page, which).click();
        await opened(page, title);
        same(`${title}：開き直したら、空`, await field.inputValue(), '');
        await field.fill('え');
        await box(page, title).getByRole('button', { name: '保存する' }).click();
        await is(page, `${title}：保存し終わったら、尋ねずに閉じる`, shut());
        await gone(page);
      }
      await link(page, '書く').click();
      await opened(page, '書く');
      await field.fill('お');
      await link(page, '祈願へ').click();
      await drop(page).click();
      await is(page, '「消して移る」と、移る', ['/wishes', '祈願', []]);
      await gone(page);
      same('移ったあとの焦点は、中身の面', await mainFocused(page));
      await page.goBack();
      await is(page, '戻ると、入れ物は開いた形（書いた字は、無い）', shown(['write'], ['書く']));
      same('字は、消えている', await field.inputValue(), '');
      quiet(page, '書きかけ');
    },

    async '枠・書きかけの守り：別の候補・重ねた上・画面そのもの・閉じる前'(browser) {
      // 下（一覧から選ぶ物）の上だけに、書きかけ。
      const page = await open(browser, '/ai');
      await people(page);
      await link(page, '人 1').click();
      await opened(page, '人 1 の詳細');
      await link(page, 'この人の狩り').click();
      await opened(page, '狩りの詳細');
      await link(page, '書き直す').click();
      await opened(page, '書く');
      const field = page.getByLabel('メモ');
      await field.fill('か');
      const both = shown([person(1), 'write'], ['人 1 の詳細', '書く']);
      const asked = [both[0], both[1], [...both[2], ASK]];
      for (const [how, act] of Object.entries({ 別の候補: () => pick(page, 2).click(), 後ろ: () => behind(page, 1280), Esc: () => page.keyboard.press('Escape'), 戻る: () => page.goBack() })) {
        await act();
        await is(page, `重ねた上の書きかけ：${how}で、尋ねる`, asked);
        await opened(page, ASK);
        await page.keyboard.press('Escape');
        await is(page, `重ねた上の書きかけ：${how}を、やめる（尋ねる窓の Esc は、下の入れ物を閉じない）`, both);
        await gone(page);
        same(`${how}を、やめたあと：字が残り、焦点は、どこかにある`, [await field.inputValue(), await nowhere(page)], ['か', false]);
      }
      await pick(page, 2).click();
      await drop(page).click();
      await is(page, '消して、別の候補へ', shown([person(2)], ['人 2 の詳細']));
      await opened(page, '人 2 の詳細');
      await page.keyboard.press('Escape');
      await is(page, '上の書きかけが無くなったら、下は、尋ねずに閉じる', shut());
      quiet(page, '重ねた上の書きかけ');

      // 右の書きかけを消して、下から出る物に替える。右の物は、消えていくあいだも、まだ画面にある。
      const swift = await open(browser, '/ai');
      await people(swift);
      await swift.evaluate(() => document.documentElement.style.setProperty('--transition-duration-exit', '3s'));
      const note = swift.getByLabel('メモ');
      const write = async () => { await link(swift, '書く').click(); await opened(swift, '書く'); await note.fill('さ'); };
      await write();
      await swift.locator('[data-people] + ul a', { hasText: 'はじめに' }).evaluate((el) => el.click()); // 後ろの一覧の候補の代わり
      await drop(swift).click();
      await is(swift, '右の書きかけを消して、下から出る物へ', shown(['intro'], ['はじめに']));
      await opened(swift, 'はじめに');
      const fading = await note.count();
      await swift.keyboard.press('Escape');
      await is(swift, '消えていく物のことは、もう尋ねない', shut());
      same('そのとき、書いた所は、まだ消えていく途中', fading, 1);
      await gone(swift);
      await write();
      await close(swift, '書く').click();
      await drop(swift).click();
      await is(swift, '消して閉じる', shut());
      await swift.goForward();
      await is(swift, '消えきる前に、開き直す', shown(['write'], ['書く']));
      await opened(swift, '書く');
      const back2 = await note.inputValue();
      await swift.keyboard.press('Escape');
      await is(swift, '字が残っていれば、また尋ねる', [...shown(['write'], ['書く']).slice(0, 2), ['書く', ASK]]);
      same('そのとき、字は、残っていた', back2, 'さ');
      quiet(swift, '消えていく書きかけ');

      // 画面そのものの書きかけ。
      const own = await open(browser, '/wishes');
      await until(() => over(own), ['/wishes', '祈願', []]);
      await link(own, '記録申請').click();
      const writing = own.getByLabel('書く欄');
      await writing.fill('き');
      const here = shut('/submit', '記録の申請');
      await link(own, 'はじめに').click();
      await is(own, '画面に書きかけがあっても、重ねるだけなら、尋ねない', shown(['intro'], ['はじめに'], '/submit', '記録の申請'));
      await opened(own, 'はじめに');
      await own.goBack();
      await is(own, '重ねた物を閉じるときも', here);
      await gone(own);
      await link(own, '同じ画面').click();
      same('同じ画面の中の移動でも、尋ねない', [await ask(own).count(), await writing.inputValue()], [0, 'き']);
      await own.goBack();
      await is(own, 'もとの所', here);
      for (const [how, act] of Object.entries({ ヘッダーのリンク: () => link(own, 'バッグ').click(), '「← 戻る」': () => back(own).click(), 戻る: () => own.goBack() })) {
        await act();
        await is(own, `画面の書きかけ：${how}で、尋ねる`, [...here.slice(0, 2), [ASK]]);
        await opened(own, ASK);
        await keep(own).click();
        await is(own, `画面の書きかけ：${how}を、やめる`, here);
        await gone(own);
        same(`${how}を、やめたあと：字と、焦点`, [await writing.inputValue(), await nowhere(own)], ['き', false]);
      }
      await own.evaluate(() => document.activeElement.blur());
      await own.goBack();
      await opened(own, ASK);
      await keep(own).click();
      await is(own, 'どこにも焦点が無いときに尋ねて、やめる', here);
      await gone(own);
      same('そのときの焦点は、中身の面', await mainFocused(own));
      await menu(own).click();
      await sheet(own).getByRole('link', { name: 'ホーム' }).click();
      await is(own, '総合メニューから移るときも、メニューの上で尋ねる', [...here.slice(0, 2), ['総合メニュー', ASK]]);
      await opened(own, ASK);
      await keep(own).click();
      await is(own, 'やめると、メニューは開いたまま', [...here.slice(0, 2), ['総合メニュー']]);
      await gone(own);
      same('焦点は、メニューの中', await sheet(own).evaluate((el) => el.contains(document.activeElement)));
      await sheet(own).getByRole('link', { name: 'ホーム' }).click();
      await drop(own).click();
      await is(own, '消して移ると、メニューも閉じる', ['/', 'EliteRunDB', []]);
      await gone(own);
      same('焦点は、中身の面', await mainFocused(own));
      await own.goBack();
      await is(own, '戻る', here);
      await writing.fill('く');
      await own.goBack();
      await keep(own).click();
      await gone(own);
      await own.goForward();
      await is(own, '進むでも、尋ねる', [...here.slice(0, 2), [ASK]]);
      await drop(own).click();
      await is(own, '消して、進む', ['/', 'EliteRunDB', []]);
      quiet(own, '画面の書きかけ');

      // 番号が、無くてもよい画面で、別の物を選ぶ：画面が残るので、消してよいと答えても、字が残る。
      const stays = await open(browser, '/hunt/routes');
      const left = stays.getByLabel('書く欄');
      await left.fill('け');
      const chosen = ['/hunt/routes/7b1c2d3e4f50', 'ルートの詳細', []];
      await link(stays, '別の道').click();
      await drop(stays).click();
      await is(stays, '同じ画面の、別の物へ', chosen);
      await gone(stays);
      same('画面が残れば、字も残る', await left.inputValue(), 'け');
      await link(stays, '祈願へ').click();
      await is(stays, '残った字は、また守る', [...chosen.slice(0, 2), [ASK]]);
      await opened(stays, ASK);
      await keep(stays).click();
      await is(stays, 'また、続けられる', chosen);
      quiet(stays, '残った書きかけ');

      // 知らない `?` のある住所。新しい版が載っていて、はじめの1度は、読み込み直したあと。
      let turns;
      const strange = await open(browser, '/submit?utm_source=x', {
        before: async (p, context) => {
          turns = loadsOf(p);
          const html = await (await p.request.get(`${FRAME}/`)).text();
          await context.route(`${FRAME}/`, (route) => route.fulfill({ contentType: 'text/html', body: html.replace(/index-[\w-]+\.js/, 'index-newer.js') }));
        },
      });
      const asks = [];
      strange.on('dialog', (dialog) => { asks.push(dialog.type()); void dialog.dismiss(); });
      await until(() => turns(), 2);
      await strange.getByText('サイトが新しくなりました').waitFor();
      await strange.getByLabel('書く欄').fill('こ');
      await link(strange, 'はじめに').click();
      await is(strange, '知らない `?` のある住所でも、重ねて開ける', ['/submit?utm_source=x&sheet=intro', 'はじめに - 記録の申請', ['はじめに']]);
      await strange.waitForTimeout(500);
      same('新しい版があっても、書きかけがあるあいだは、かってに読み込み直さない', [turns(), asks, await strange.getByLabel('書く欄').inputValue()], [2, [], 'こ']);

      // 読み込み直す・タブを閉じる：ブラウザの尋ねる窓。書きかけが無ければ、出ない。
      const leave = await open(browser, '/submit');
      const dialogs = [];
      leave.on('dialog', (dialog) => { dialogs.push(dialog.type()); void dialog.dismiss(); });
      const loads = loadsOf(leave);
      await leave.getByLabel('書く欄').click();
      await leave.keyboard.type('a');
      await leave.evaluate(() => { setTimeout(() => location.reload(), 0); });
      same('書きかけがあれば、読み込み直す前に、ブラウザが尋ねる', await until(() => dialogs.join(), 'beforeunload'), 'beforeunload');
      same('やめれば、字は残る', await leave.getByLabel('書く欄').inputValue(), 'a');
      const closing = leave.waitForEvent('dialog');
      await leave.close({ runBeforeUnload: true });
      same('タブを閉じる前にも、尋ねる', (await closing).type(), 'beforeunload');
      await leave.getByLabel('書く欄').fill('');
      const count = dialogs.length;
      const at = loads();
      await leave.reload();
      same('書きかけが無くなれば、尋ねない', [dialogs.length, loads() - at], [count, 1]);
    },

    async '枠・戻る操作：総合メニューと、住所を持たない窓'(browser) {
      for (const width of [1280, 390]) {
        const page = await open(browser, '/hunt/history', { width, height: 800 });
        const hunts = ['/hunt/history', '狩り履歴', []];
        await until(() => over(page), hunts);
        await link(page, '祈願').click();
        const wishes = ['/wishes', '祈願', []];
        await until(() => over(page), wishes);
        await link(page, 'ルート').click();
        await until(() => over(page), ['/routes', 'ルート', []]);
        await page.goBack();
        await until(() => over(page), wishes);
        const before = await steps(page);
        await menu(page).click();
        await sheet(page).waitFor();
        await page.goBack();
        await is(page, `${width}：総合メニューを開いて戻ると、閉じるだけ`, wishes);
        await gone(page);
        await menu(page).click();
        await sheet(page).waitFor();
        await page.evaluate(() => { history.back(); history.back(); });
        const twice = await settled(page, [wishes, hunts]);
        same(`${width}：続けて2度戻っても、住所と中身が合う`, [wishes, hunts].some((one) => JSON.stringify(one) === JSON.stringify(twice)));
        if (twice[0] !== wishes[0]) await page.goForward();
        await until(() => over(page), wishes);
        await menu(page).click();
        await sheet(page).waitFor();
        await page.goBack();
        await until(() => over(page), wishes);
        await gone(page);
        same(`${width}：開いたボタンに焦点が戻り、履歴は、そのまま`, [await focusedName(page), await steps(page)], ['総合メニュー', before]);
        await page.goForward();
        await is(page, `${width}：進む先も、残っている`, ['/routes', 'ルート', []]);
        await page.goBack();
        await is(page, `${width}：もう1度戻る`, wishes);
        await menu(page).click();
        await sheet(page).waitFor();
        await page.evaluate(() => { history.back(); });
        await until(() => over(page), wishes);
        await gone(page);
        await back(page).click();
        await is(page, `${width}：そのあとの「← 戻る」は、1つ前`, hunts);
        await gone(page);

        // 入れ物の中で出た、住所を持たない窓。
        await page.goto(`${FRAME}/ai`);
        await people(page);
        await link(page, '人 1').click();
        await opened(page, '人 1 の詳細');
        const one = shown([person(1)], ['人 1 の詳細']);
        const STOPPED = '比べるはメンテナンス中です';
        for (const [how, act] of Object.entries({ 戻る: () => page.goBack(), Esc: () => page.keyboard.press('Escape') })) {
          await page.getByRole('button', { name: '止めている機能' }).click();
          await is(page, `${width}：入れ物の中で、止めている機能を使う`, [one[0], one[1], [...one[2], STOPPED]]);
          await opened(page, STOPPED);
          await act();
          await is(page, `${width}：${how}で、知らせだけが閉じる`, one);
          await gone(page);
          same(`${width}：${how}のあと、焦点は、入れ物の中`, await box(page, '人 1 の詳細').evaluate((el) => el.contains(document.activeElement)));
        }
        await page.goBack();
        await is(page, `${width}：その次の戻るで、入れ物が閉じる`, shut());

        // 知らせを出すのと一緒に、下の入れ物が閉じる：知らせは、残った所へ移る。
        await link(page, '人 1').click();
        await opened(page, '人 1 の詳細');
        const most = page.evaluate(async (title) => {
          let count = 0;
          for (const start = performance.now(); performance.now() - start < 1500; ) {
            count = Math.max(count, [...document.querySelectorAll('[role=dialog]')].filter((el) => el.textContent.startsWith(title)).length);
            await new Promise((next) => requestAnimationFrame(next));
          }
          return count;
        }, STOPPED);
        await page.getByRole('button', { name: '断られたら閉じる' }).click();
        await box(page, '人 1 の詳細').waitFor({ state: 'detached' });
        same(`${width}：下の入れ物が閉じても、知らせは残る。消えていくあいだも、出るのは1つだけ`, [await most, await box(page, STOPPED).count()], [1, 1]);
        await page.keyboard.press('Escape');
        await is(page, `${width}：そのあと、知らせも閉じられる`, shut());
        await gone(page);

        // 重ねた2つの上で出た窓も、窓だけが閉じる。いちどに2つ開いたときも（上が、先に開く）。
        const both = shown([person(1), `hunted.${RUN}`], ['人 1 の詳細', '狩りの詳細']);
        for (const [how, begin] of Object.entries({
          重ねて: async () => { await link(page, '人 1').click(); await opened(page, '人 1 の詳細'); await link(page, 'この人の狩り').click(); },
          読み込み直して: () => page.reload(),
        })) {
          await begin();
          await opened(page, '狩りの詳細');
          for (const [way, act] of Object.entries({ Esc: () => page.keyboard.press('Escape'), 後ろ: () => page.mouse.click(width - 10, 10), 戻る: () => page.goBack() })) {
            await page.getByRole('button', { name: '止めている編成' }).click();
            await opened(page, '編成はメンテナンス中です');
            await act();
            await is(page, `${width} ${how}開いた2つの上：${way}で、知らせだけが閉じる`, both);
            await gone(page);
            await is(page, `${width} ${how}開いた2つの上：${way}のあとも、2つとも、そのまま`, both);
          }
        }
        quiet(page, `戻る操作 ${width}`);
        await page.context().close();
      }
    },

    async '枠・入れ物：キーだけ・大きい字・横向き'(browser) {
      const page = await open(browser, '/ai');
      await people(page);
      await link(page, '人 1').focus();
      await page.keyboard.press('Enter');
      await opened(page, '人 1 の詳細');
      const names = [];
      for (let i = 0; i < 4; i++) {
        await page.keyboard.press('Tab');
        names.push(await focusedName(page));
      }
      if (engine() !== 'webkit') same('キーで回る順（開いたら、入れ物の中から）', names.slice(0, 1), ['閉じる']); // WebKit は、Tab でリンクを飛ばす
      await link(page, 'この人の狩り').focus();
      await page.keyboard.press('Enter');
      await opened(page, '狩りの詳細');
      await page.keyboard.press('Escape');
      await is(page, 'キーだけで、重ねて、閉じる', shown([person(1)], ['人 1 の詳細']));
      await gone(page);
      same('重ねた物を閉じると、押したリンクに戻る', await focusedName(page), 'この人の狩り');
      await page.keyboard.press('Escape');
      await is(page, 'キーだけで、閉じる', shut());
      await gone(page);
      same('押したリンクに戻る', await focusedName(page), '人 1');
      for (const [width, height, size] of [[390, 844, '200%'], [844, 390, '100%'], [640, 400, '100%']]) {
        const small = await open(browser, on('/ai', person(1), 'write'), { width, height });
        await opened(small, '書く');
        await small.evaluate((s) => { document.documentElement.style.fontSize = s; }, size);
        await small.getByLabel('メモ').fill('あ');
        await small.keyboard.press('Escape');
        const at = `${width}×${height}（字 ${size}）`;
        await opened(small, ASK);
        const fits = await ask(small).evaluate((el) => {
          const r = el.getBoundingClientRect();
          return [r.left >= 0 && r.right <= innerWidth + 0.5 && r.top >= 0 && r.bottom <= innerHeight + 0.5, [...el.querySelectorAll('button')].every((b) => { b.scrollIntoView({ block: 'nearest' }); const s = b.getBoundingClientRect(); return b.contains(document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2)); })];
        });
        same(`${at}：尋ねる窓が、画面に収まり、ボタンを押せる`, fits, [true, true]);
        await small.context().close();
      }
      quiet(page, 'キーだけ');
    },
  };
}
