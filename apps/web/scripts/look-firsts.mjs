// 初回発見の印と吹き出し（DK-0164）・使おうとした瞬間の案内（DK-0165）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 見本の表は sample/frame/told.ts（look.firsts を渡したときだけ、効く）。案内を出す画面は sample/frame/gates.tsx（/account）。
import { firstGoto } from './look-goto.ts';

export function firstChecks({ FRAME, open, serve, depart, same, until, still, link, menu, sheet, back, steps, y, scrollTo, quiet, mainFocused, focusedName, overflow, healthy, engine, NOBODY, SOMEONE, json }) {
  const NEW = '（まだ開いていません）';
  const HAS = '（まだ開いていない入口があります）';
  const IN = { session: SOMEONE };
  const look = { firsts: true, ai: 'off' };
  /** 印の付いた、見えている入口の名前（並びの順）。within：その中だけ。 */
  const marked = (page, within = 'body') =>
    page.evaluate(([at, tail]) => [...document.querySelectorAll(`${at} :is(a, button)`)]
      .filter((el) => el.checkVisibility())
      .map((el) => [el.getAttribute('aria-label') ?? el.textContent, [...el.querySelectorAll('span[aria-hidden]')].some((s) => getComputedStyle(s).rotate === '45deg')])
      .filter(([name, mark]) => mark || tail.some((t) => name.includes(t)))
      .map(([name, mark]) => (mark && tail.some((t) => name.endsWith(t) || name.includes(t)) ? name.replace(new RegExp(tail.join('|')), '') : `${name}：印と名前が、食い違う`)), [within, [NEW, HAS]]);
  const HEAD = ['総合メニュー', '記録申請', 'ルート', 'バッグ', 'キャラ'];
  const note = (page) => page.getByRole('note');
  const says = (page) => note(page).textContent({ timeout: 1000 }).catch(() => null);
  const shut = (page) => note(page).getByRole('button', { name: 'この案内を閉じる' });
  const marks = (page) => page.evaluate(async () => (await globalThis.records.firstTimes()).marks);
  const box = (at) => at.evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); });
  const hits = ([al, at, aw, ah], [bl, bt, bw, bh]) => al < bl + bw && bl < al + aw && at < bt + bh && bt < at + ah;
  /** ログインの今を、聞き直させる（ほかのタブで替わったときと同じ道）。 */
  const session = async (page, answer) => { await serve(page, { session: answer }); await page.evaluate(() => { const bell = new BroadcastChannel('erd:session'); bell.postMessage('changed'); bell.close(); }); };
  const frames = (page) => page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  /** ページを開く前に頼む：delayed の答えを遅らせ、ヘッダーの印と文の数の移り変わりを、`counts` に書き留める。 */
  const late = (delayed) => async (p) => {
    await p.route(delayed, async (route) => { await new Promise((r) => setTimeout(r, 900)); await route.fallback(); });
    await p.addInitScript(() => {
      globalThis.counts = [];
      const count = () => { const n = document.querySelectorAll('header [aria-label*="まだ開いて"], [role=note]').length; if (globalThis.counts.at(-1) !== n) globalThis.counts.push(n); requestAnimationFrame(count); };
      count();
    });
  };
  const counts = (page) => page.evaluate(() => globalThis.counts);
  /** 吹き出しの尾の先が、いまの所の名前を向いているか。 */
  const aimed = (page) => page.evaluate(() => {
    const el = document.querySelector('[role=note]');
    const name = document.querySelector('[aria-label="現在地"] [aria-current]').getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (!el.hasAttribute('data-below')) return r.left >= name.right && Math.abs((r.top + r.bottom) / 2 - (name.top + name.bottom) / 2) < 12;
    const tail = r.left + Number.parseFloat(getComputedStyle(el).getPropertyValue('--tail'));
    return r.top >= name.bottom && tail >= name.left - 1 && tail <= Math.max(name.right, r.left + 17) + 1;
  });

  // ---- 案内 ----
  const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
  const LOGIN = 'ほかの端末との同期には、ログインが要ります';
  const APP = '聖遺物のスキャンは、PCのアプリで行います';
  const button = (page, name) => page.getByRole('main').getByRole('button', { name, exact: true });
  const inside = (at) => until(() => at.evaluate((el) => el.contains(document.activeElement)).catch(() => false), true);
  const none = async (page) => { await until(() => page.getByRole('dialog').count(), 0); await frames(page); };
  /** 案内の［ログイン］が、押せるか（出かけている途中は、押せない）。 */
  const ready = async (page) => (await dialog(page, LOGIN).getByRole('button', { name: 'ログイン' }).getAttribute('aria-disabled')) !== 'true';
  const saved = (page) => page.locator('[data-saved]').textContent();
  /** 「使う」の画面が、ログインの今と、止めている物を、知るまで。押すとどうなるかは、知っているかで変わるので、押す前に待つ。 */
  const known = (page, state = 'out') => until(() => page.locator('[data-known]').textContent(), `${state} known`);

  return {
    async '枠・印：入っていない・入った・開いた'(browser) {
      const page = await open(browser, '/', { look });
      same('入っていなければ、総合メニューだけ', await until(() => marked(page), ['総合メニュー']), ['総合メニュー']);
      await menu(page).click();
      await sheet(page).waitFor();
      same('メニューの中では、ログインのボタンだけ', await until(() => marked(page, '[role=dialog]'), ['ログイン']), ['ログイン']);

      // ログインに出かけただけでは、済んだことにしない。
      await depart(page, sheet(page).getByRole('button', { name: /^ログイン/ }));
      await page.goto(`${FRAME}/?login=cancelled`);
      await page.getByText('ログインをやめました。').waitFor();
      same('出かけて、やめて戻っても、残っている', await until(() => marked(page), ['総合メニュー']), ['総合メニュー']);

      await serve(page, { session: SOMEONE });
      await page.goto(`${FRAME}/?login=signed-in`);
      const all = [...HEAD, 'AI相談（未接続）', 'MY HUNT狩りを始める'];
      same('入ったら、使える入口に付く（まだ使えない祈願には、付かない）', await until(() => marked(page), all), all);
      await menu(page).click();
      await sheet(page).waitFor();
      const inMenu = ['アカウント・設定', '自分の狩り', 'ルート', 'バッグ', 'キャラ', '鶴観調整', 'ガイド', '狩り履歴', '自分のルート', '記録を申請', 'AI相談', 'PCのアプリ'];
      same('メニューの中でも', await until(() => marked(page, '[role=dialog]'), inMenu), inMenu);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'detached' });

      await link(page, `キャラ${NEW}`).click();
      await page.locator('[data-fine]').waitFor();
      same('開くと、その入口の印は消え、文が1つ出る', [await until(() => marked(page, 'header'), HEAD.slice(0, 4)), await says(page)], [HEAD.slice(0, 4), '手持ちを登録すると、組める記録を探せます']);
      same('焦点は、着いた画面のまま。文は、読み上げに伝える', [await mainFocused(page), await until(() => page.evaluate(() => [...document.querySelectorAll('[role=log], [aria-live]')].some((el) => el.textContent.includes('手持ちを登録すると'))), true)], [true, true]);
      await link(page, `バッグ${NEW}`).click();
      await page.locator('[data-late]').waitFor();
      same('移ると、前の文は消え、次の文が出る', await until(() => says(page), '聖遺物を取り込むと、キャラの装備と評価が出ます'), '聖遺物を取り込むと、キャラの装備と評価が出ます');
      await page.goBack();
      await page.locator('[data-fine]').waitFor();
      await page.waitForTimeout(200);
      same('戻っても、もう出さない', await note(page).count(), 0);
      await page.reload();
      await page.locator('[data-fine]').waitFor();
      const left = ['総合メニュー', '記録申請', 'ルート', 'AI相談（未接続）'];
      same('読み込み直しても、開いた分は消えたまま', [await until(() => marked(page), left), await note(page).count()], [left, 0]);

      // 無い画面には、前の画面の文を持ち越さない。
      const lost = await open(browser, '/nothing', { look, api: IN });
      await lost.locator('header').getByRole('link', { name: /^キャラ/ }).click();
      await note(lost).waitFor();
      await lost.goBack();
      await until(() => lost.evaluate(() => location.pathname), '/nothing');
      await lost.waitForTimeout(200);
      same('無い画面には、前の画面の文を持ち越さない', await note(lost).count(), 0);
      await lost.goForward();
      await lost.locator('[data-fine]').waitFor();
      await lost.waitForTimeout(200);
      same('無い画面を挟んで戻っても、もう出さない', await note(lost).count(), 0);
      await lost.context().close();
      const fell = await open(browser, '/ai', { look: { ...look, broken: true }, api: IN });
      await note(fell).waitFor();
      await link(fell, `キャラ${NEW}`).click();
      await fell.getByText('表示できませんでした').first().waitFor();
      await fell.goBack();
      await link(fell, '人 1').waitFor();
      await fell.waitForTimeout(200);
      same('描けない画面を挟んで戻っても、もう出さない', await note(fell).count(), 0);
      await fell.context().close();

      // 自分の狩りの4つは、1つずつ。
      await page.goto(`${FRAME}/hunt`);
      const ways = ['狩り履歴', 'ルート'];
      same('自分の狩りの切り替えにも、別々に付く', await until(() => marked(page, 'main'), ways), ways);
      await page.goto(`${FRAME}/routes`);
      same('まだ無い画面・まだ使えない画面でも、開いたら消える', await until(() => marked(page, 'header'), ['総合メニュー', '記録申請']), ['総合メニュー', '記録申請']);

      await session(page, NOBODY);
      same('ログアウトすると、どこにも付かない（ログインの入口は、もう済んでいる）', await until(() => marked(page), []), []);
      quiet(page, '印');
      await page.context().close();
    },

    async '枠・印：ログインの要る画面・許可・止めている'(browser) {
      const page = await open(browser, '/account', { look });
      await button(page, '同期する').waitFor();
      await until(() => marked(page), ['総合メニュー']);
      await page.waitForFunction(() => globalThis.document.querySelector('main'));
      same('入っていなければ、開いても、文を出さない', await note(page).count(), 0);
      await session(page, json(200, { id: 'a1', admitted: false, suspended: false, withdrawing: null }));
      await until(() => marked(page), []);
      same('許可される前も、付けず、出さない', [await marked(page), await note(page).count()], [[], 0]);
      await session(page, SOMEONE);
      const text = '使っている端末と、ログインをまとめて見られます';
      same('使えるようになったら、開いている画面の文が出る', [await until(() => says(page), text), (await marked(page)).includes('総合メニュー')], [text, true]);
      await page.context().close();

      const halted = await open(browser, '/', { look, api: { health: healthy({ features: ['login'] }) } });
      await halted.locator('[data-rows]').waitFor();
      await halted.waitForFunction(() => globalThis.records);
      await halted.waitForTimeout(400);
      same('ログインを止めているあいだは、ログインの入口にも付けない', await marked(halted), []);
      await halted.context().close();

      // 止めていることが、遅れて分かる。分かるまで、付けず、出さず、開いたと数えない。
      for (const [what, path, halt, given, says_] of [
        ['ログイン', '/', { features: ['login'] }, NOBODY, null],
        ['その画面の機能', '/submit', { features: ['records'] }, SOMEONE, '残した記録を、確認に出せます'],
        ['サイトの全部', '/characters', { site: true }, SOMEONE, '手持ちを登録すると、組める記録を探せます'],
      ]) {
        const slow = await open(browser, path, { look, api: { session: given, health: healthy(halt) }, before: late('**/api/health') });
        await slow.waitForTimeout(1700);
        const settled = await until(async () => (await marked(slow)).includes('総合メニュー'), path === '/submit'); // PC が重いと、付くのが、もっと遅れる
        same(`${what}を止めていることが遅れて分かっても、出てすぐ消える物が無い`, [(await counts(slow)).every((n, i, all) => i === 0 || n > all[i - 1]), await note(slow).count(), settled], [true, 0, path === '/submit']);
        await serve(slow, { health: healthy() });
        await slow.reload();
        same(`${what}：使えるようになってから、はじめて出る`, says_ === null ? await until(() => marked(slow), ['総合メニュー']) : await until(() => says(slow), says_), says_ ?? ['総合メニュー']);
        await slow.context().close();
      }
    },

    async '枠・印：ほかのタブ・保存なし・遅い端末'(browser) {
      const page = await open(browser, '/', { look, api: IN });
      await until(() => marked(page, 'header'), HEAD);
      const other = await page.context().newPage();
      await firstGoto(other, `${FRAME}/bag`);
      await other.locator('[data-late]').waitFor();
      const rest = HEAD.filter((name) => name !== 'バッグ');
      same('ほかのタブで開いた分は、すぐ消える', await until(() => marked(page, 'header'), rest), rest);
      same('残した印の名前', await until(() => marks(page), ['look.bag', 'open.login']), ['look.bag', 'open.login']);
      // 同じ画面を、2つのタブで同時に開いて、片方で閉じても、もう片方は残る。
      await other.reload();
      await other.locator('[data-late]').waitFor();
      await page.waitForTimeout(200);
      same('開いたことのある画面は、ほかのタブでも、文を出さない', await note(other).count(), 0);
      // ほかの端末で開いた印が、まとめて届いた。メニューの中にしか無い入口を、どれも開いたら、メニューのボタンの印は消える。
      await page.evaluate(async () => { for (const name of ['hunt', 'tsurumi', 'guide', 'app']) await globalThis.records.markOnce(`look.${name}`); });
      const outside = ['記録申請', 'ルート', 'キャラ'];
      same('メニューのボタンの印は、中にしか無い入口の分だけ', await until(() => marked(page, 'header'), outside), outside);
      await page.context().close();

      // 端末の側の束・ログインの答え・止めている物の答えが遅い：分かるまで、何も出さない。出たあとは、減らない。
      for (const [what, delayed] of [['端末の側', '**/assets/device-side-*.js'], ['ログインの答え', '**/api/session'], ['止めている物の答え', '**/api/health']]) {
        const slow = await open(browser, '/characters', { look, api: IN, before: late(delayed) });
        await slow.locator('[data-fine]').waitFor();
        await until(() => says(slow), '手持ちを登録すると、組める記録を探せます');
        await until(() => marked(slow, 'header'), HEAD.slice(0, 4));
        await slow.waitForTimeout(300);
        const seen = await counts(slow);
        same(`${what}が遅い：何も無い所から、増えるだけ`, [seen[0], seen.every((n, i) => i === 0 || n > seen[i - 1]), seen.at(-1)], [0, true, 5]);
        quiet(slow, what);
        await slow.context().close();
      }

      const none = await open(browser, '/characters', { look, api: IN, before: (p) => p.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('使えない', 'InvalidStateError'); }; }) });
      await none.locator('[data-fine]').waitFor();
      await none.waitForTimeout(600);
      same('保存を開けなければ、何も出さない', [await marked(none), await note(none).count()], [[], 0]);
      await none.context().close();
      const gone = await open(browser, '/characters', { look, api: IN, before: (p) => p.addInitScript(() => { for (const name of ['indexedDB', 'webkitIndexedDB']) Object.defineProperty(globalThis, name, { value: undefined, configurable: true }); }) });
      await gone.locator('[data-fine]').waitFor();
      await gone.waitForTimeout(600);
      same('保存の仕組みが無くても', [await marked(gone), await note(gone).count()], [[], 0]);
      await gone.context().close();

      // 描けなかった画面は、開いたと数えない。
      const broken = await open(browser, '/', { look: { ...look, broken: true }, api: IN });
      await until(() => marked(broken, 'header'), HEAD);
      await link(broken, `キャラ${NEW}`).click();
      await broken.getByText('表示できませんでした').first().waitFor();
      await broken.waitForTimeout(200);
      same('描けなかった画面は、開いたと数えない', [await marked(broken, 'header'), await note(broken).count()], [HEAD, 0]);
      await broken.context().close();
    },

    async '枠・印：入口の位置と幅は、変わらない'(browser) {
      const places = async (page) => page.evaluate(() => {
        const at = (el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v * 10) / 10); };
        const css = document.documentElement.style;
        return [[css.getPropertyValue('--dock-w'), css.getPropertyValue('--dock-h')], ...[...document.querySelectorAll('header a, header button, main nav a, a[aria-label^="AI相談"], a[data-calls], [role=dialog] :is(a, button)')].filter((el) => el.checkVisibility()).map(at)];
      });
      for (const [width, height, size] of [[1440, 900], [768, 900], [390, 844], [320, 640], [844, 390], [390, 844, '200%']]) {
        const at = `${width}×${height}${size ? ' 字が2倍' : ''}`;
        const [plain, page] = [await open(browser, '/', { width, height, look: { ai: 'off' }, api: IN }), await open(browser, '/', { width, height, look, api: IN })];
        for (const path of ['/', '/hunt/compare']) {
          for (const one of [plain, page]) {
            await one.goto(`${FRAME}${path}`);
            await one.locator(path === '/' ? '[data-rows]' : 'main nav').waitFor();
            if (size) await one.evaluate((s) => { document.documentElement.style.fontSize = s; }, size);
          }
          await until(async () => (await marked(page)).length > 4, true);
          const want = await until(async () => { const a = await places(plain); await plain.waitForTimeout(100); return JSON.stringify(a) === JSON.stringify(await places(plain)) ? 'still' : a; }, 'still') && (await places(plain));
          same(`${at} ${path}：印が付いても、同じ所`, await until(() => places(page), want), want);
        }
        for (const one of [plain, page]) { await menu(one).click(); await sheet(one).waitFor(); await still(one); }
        const want = await places(plain);
        same(`${at}：メニューの中も`, await until(() => places(page), want), want);
        // 印は、入口の字にも、隣の入口にも、重ならない。画面の外に出ない。
        const bad = async () => page.evaluate(() => [...document.querySelectorAll('span[aria-hidden]')].filter((el) => el.checkVisibility() && getComputedStyle(el).rotate === '45deg').flatMap((el) => {
          const r = el.getBoundingClientRect();
          const mine = el.closest('a, button');
          const over = [];
          if (r.left < 0 || r.right > innerWidth) over.push(`${mine.textContent}：画面の外`);
          const walk = document.createTreeWalker(mine, NodeFilter.SHOW_TEXT);
          for (let node = walk.nextNode(); node; node = walk.nextNode()) {
            if (!node.data.trim() || node.parentElement.closest('.sr-only')) continue;
            const range = document.createRange();
            range.selectNodeContents(node);
            // ひし形なので、角の四角より小さく見る。
            for (const t of range.getClientRects()) if (r.left + 3 < t.right - 1 && t.left + 1 < r.right - 3 && r.top + 3 < t.bottom - 3 && t.top + 3 < r.bottom - 3) over.push(`${mine.textContent}：字に重なる`);
          }
          return over;
        }));
        same(`${at}：印が、字に重ならず、画面の外に出ない`, await bad(), []);
        await page.keyboard.press('Escape');
        await sheet(page).waitFor({ state: 'detached' });
        same(`${at}：メニューの外でも`, [await bad(), await overflow(page)], [[], 0]);
        await page.context().close();
        await plain.context().close();
      }
    },

    async '枠・印：名前を付けた、固定のボタン'(browser) {
      const page = await open(browser, '/tsurumi/goal', { look, api: IN });
      const mine = async () => (await marked(page)).filter((name) => name.startsWith('使い方'));
      same('文がまだ決まらないあいだも、名前と印が合う', await until(mine, ['使い方']), ['使い方']);
      await page.context().close();
    },

    async '枠・印：吹き出し'(browser) {
      const text = 'ルートの版ごとに、タイムを比べられます';
      for (const [width, height, size] of [[1440, 900], [1024, 768], [768, 900], [390, 844], [320, 640], [844, 390], [390, 844, '200%'], [1280, 800, '200%']]) {
        const at = `${width}×${height}${size ? ' 字が2倍' : ''}`;
        const page = await open(browser, '/hunt/history', { width, height, look, api: IN });
        await until(async () => (await marked(page)).length > 4, true);
        if (size) await page.evaluate((s) => { document.documentElement.style.fontSize = s; }, size);
        await page.getByRole('navigation', { name: '自分の狩り' }).getByRole('link', { name: /^ルート/ }).click();
        await note(page).waitFor();
        await still(page);
        await frames(page);
        const placed = async () => {
          const mine = await box(note(page));
          const others = { ヘッダー: page.locator('header').first(), 本文: page.locator('main'), 戻る: back(page), いまの所: page.locator('[aria-label="現在地"] [aria-current]'), AI相談: page.getByRole('link', { name: /^AI相談（/ }) };
          const over = [];
          for (const [name, one] of Object.entries(others)) if (hits(mine, await box(one))) over.push(name);
          return [over, mine[0] >= 0 && mine[0] + mine[2] <= width, await overflow(page)];
        };
        same(`${at}：本文にも、枠の物にも、右下の入口にも、重ならない`, await until(placed, [[], true, 0]), [[], true, 0]);
        same(`${at}：尾が、いまの所の名前を向く`, await until(() => aimed(page), true), true);
        if (!size) same(`${at}：狭い幅では、下の行。広い幅では、同じ行`, await note(page).evaluate((el) => el.hasAttribute('data-below')), width < 720);
        if (width < 720) same(`${at}：狭い幅では、行いっぱい`, await note(page).evaluate((el) => { const css = getComputedStyle(el.parentElement); return Math.abs(el.parentElement.clientWidth - Number.parseFloat(css.paddingLeft) - Number.parseFloat(css.paddingRight) - el.offsetWidth) <= 1; }));
        same(`${at}：文が、切れない`, await note(page).locator('p').evaluate((el) => [el.textContent, el.scrollWidth <= el.clientWidth + 1]), [text, true]);
        const button = await shut(page).evaluate((el) => { const r = el.getBoundingClientRect(); return [el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)), r.width >= 24 && r.height >= 24]; });
        same(`${at}：閉じるボタンが、押せる`, button, [true, true]);
        const [, top] = await box(page.locator('main'));
        const sameRow = await note(page).evaluate((el) => !el.hasAttribute('data-below'));
        await shut(page).focus();
        await page.keyboard.press('Enter');
        await until(() => note(page).count(), 0);
        if (sameRow) same(`${at}：同じ行なら、消えても、中身が上下しない`, (await box(page.locator('main')))[1], top);
        await frames(page);
        await frames(page);
        same(`${at}：キーで閉じると、焦点は、近くの物へ`, await until(() => page.evaluate(() => document.activeElement !== document.body && document.activeElement.closest('main, nav') !== null), true), true);
        same(`${at}：印は、残した分に入っている`, await page.evaluate(() => document.querySelectorAll('[role=note]').length), 0);
        quiet(page, `吹き出し ${at}`);
        await page.context().close();
      }

      // 出したまま、窓の幅が変わって、次の行へ落ちても、戻っても、尾が合う。
      const wide = await open(browser, '/hunt/routes', { width: 1600, height: 900, look, api: IN });
      await note(wide).waitFor();
      await wide.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
      for (const [width, below] of [[1600, false], [800, true], [1600, false]]) {
        await wide.setViewportSize({ width, height: 900 });
        same(`幅が ${width} に変わったあとも、尾が、いまの所の名前を向く`, [await until(() => note(wide).evaluate((el) => el.hasAttribute('data-below')), below), await until(() => aimed(wide), true)], [below, true]);
      }
      await wide.context().close();

      // 時間では消えない。入れ物・総合メニューの下になり、閉じると、まだある。
      const page = await open(browser, '/ai', { width: 390, height: 800, look, api: IN });
      await until(() => says(page), '手持ちと記録をもとに、相談できます');
      await menu(page).click();
      await sheet(page).waitFor();
      await still(page);
      const covered = () => page.evaluate(() => { window.scrollTo(0, 0); const r = document.querySelector('[role=note]').getBoundingClientRect(); return document.querySelector('[role=note]').contains(document.elementFromPoint(r.left + 40, r.top + r.height / 2)); });
      same('総合メニューの、下になる', await covered(), false);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'detached' });
      await link(page, '人 1').click();
      await dialog(page, '人 1 の詳細').waitFor();
      await still(page);
      same('入れ物の、下になる', await covered(), false);
      await page.keyboard.press('Escape');
      await none(page);
      same('閉じると、まだある', [await until(covered, true), await says(page)], [true, '手持ちと記録をもとに、相談できます']);
      await page.context().close();

      // 狭い画面の知らせは、上から出る。吹き出しは、そのあとも残る。
      const told = await open(browser, '/ai', { width: 390, height: 800, look, before: (p) => p.addInitScript(() => { if (!sessionStorage.getItem('erd:return')) sessionStorage.setItem('erd:return', '/ai'); }) });
      await told.goto(`${FRAME}/?login=cancelled`);
      await told.getByText('ログインをやめました。').waitFor();
      await told.waitForTimeout(300);
      same('知らせが出ていても、住所は、そのまま', await told.evaluate(() => location.pathname), '/ai');
      await told.context().close();

      // 動きを減らす設定・色をまとめて替える設定。
      const calm = await open(browser, '/characters', { width: 390, height: 844, look, api: IN, reducedMotion: 'reduce', ...(engine() !== 'webkit' && { forcedColors: 'active' }) });
      await note(calm).waitFor();
      same('動きを減らす設定では、動かない', await calm.evaluate(() => document.getAnimations().filter((a) => a.effect.getComputedTiming().duration > 0 && a.effect.target?.closest('[role=note]')).length), 0);
      if (engine() !== 'webkit') {
        const seen = () => calm.evaluate(() => [...document.querySelectorAll('header span[aria-hidden]')].filter((el) => getComputedStyle(el).rotate === '45deg').map((el) => { const css = getComputedStyle(el); return css.borderTopColor !== getComputedStyle(el.closest('header')).backgroundColor && Number.parseFloat(css.borderTopWidth) >= 4; }));
        same('色をまとめて替える設定でも、印が見える', await until(seen, [true, true, true, true]), [true, true, true, true]);
      }
      await calm.context().close();
    },

    async '枠・案内：ログインが要る'(browser) {
      for (const width of [1280, 390]) {
        const page = await open(browser, '/', { width, height: 700, api: IN });
        await menu(page).click();
        await sheet(page).getByRole('link', { name: 'アカウント・設定' }).click();
        await button(page, '同期する').waitFor();
        await session(page, NOBODY);
        await known(page);
        await sheet(page).waitFor({ state: 'detached' });
        await page.waitForTimeout(300);
        await scrollTo(page, 700);
        const before = [await steps(page), await y(page)];
        const ways = { あとで: (at) => at.getByRole('button', { name: 'あとで' }).click(), '×': (at) => at.getByRole('button', { name: '閉じる' }).click(), Esc: () => page.keyboard.press('Escape'), 後ろ: () => page.mouse.click(8, 120), 戻る操作: () => page.goBack() };
        for (const [how, act] of Object.entries(ways)) {
          await button(page, '同期する').click();
          await inside(dialog(page, LOGIN));
          same(`${width} ${how}：何のために要るかを言い、行き先は、ログインだけ`, [await dialog(page, LOGIN).count(), await dialog(page, LOGIN).evaluate((el) => [...el.querySelectorAll('button')].map((one) => one.getAttribute('aria-label') ?? one.textContent)), await dialog(page, LOGIN).getByRole('link').count()], [1, ['閉じる', 'あとで', 'ログイン'], 0]);
          await act(dialog(page, LOGIN));
          await none(page);
          same(`${width} ${how}：押す前と同じ（焦点・位置・履歴・していない）`, [await until(() => focusedName(page), '同期する'), await y(page), await steps(page), await saved(page), await page.evaluate(() => location.pathname)], ['同期する', before[1], before[0], '0', '/account']);
        }
        // 続けて押す。
        const [left, top] = await box(button(page, '同期する'));
        await button(page, '同期する').dblclick();
        await page.waitForTimeout(600);
        same(`${width}：続けて2度押しても、案内が1つ、開いたまま`, await page.getByRole('dialog').count(), 1);
        await page.mouse.click(...(width > 700 ? [left + 40, top + 20] : [8, 120])); // 狭い幅では、押した所に、案内が重なる
        await none(page);
        same(`${width}：間をおいてなら、同じ所の幕を押しても、閉じる`, await page.getByRole('dialog').count(), 0);
        await button(page, '同期する').click();
        await inside(dialog(page, LOGIN));
        await page.keyboard.press('Escape');
        await none(page);
        // リンク。
        await link(page, '申請へ').click();
        await inside(dialog(page, '記録の申請には、ログインが要ります'));
        await page.keyboard.press('Escape');
        await none(page);
        same(`${width}：リンクは、移らずに、案内を出す`, [await page.evaluate(() => location.pathname), await steps(page), await focusedName(page)], ['/account', before[0], '申請へ']);
        // 欄で Enter を押して、送る。
        await page.getByLabel('題', { exact: true }).press('Enter');
        await inside(dialog(page, '記録の申請には、ログインが要ります'));
        await page.keyboard.press('Escape');
        await none(page);
        same(`${width}：欄で Enter を押したなら、閉じると、その欄へ`, await until(() => page.getByLabel('題', { exact: true }).evaluate((el) => el === document.activeElement), true), true);
        // 開いたまま、別のタブでログインが済む。
        await button(page, '同期する').click();
        await inside(dialog(page, LOGIN));
        await session(page, SOMEONE);
        await known(page, 'in');
        await none(page);
        same(`${width}：別のタブでログインが済むと、閉じて、押した所へ`, await until(() => focusedName(page), '同期する'), '同期する');
        await button(page, '同期する').click();
        same(`${width}：入っていれば、案内を出さずに、する`, [await until(() => saved(page), '1'), await page.getByRole('dialog').count()], ['1', 0]);
        // 開いているあいだに、ログアウトする。
        await button(page, '断られた').click();
        await inside(dialog(page, LOGIN));
        await session(page, NOBODY);
        await known(page);
        await page.waitForTimeout(300);
        same(`${width}：サーバーに断られて開いた案内は、ログアウトしても、開いたまま`, await dialog(page, LOGIN).count(), 1);
        await page.keyboard.press('Escape');
        await none(page);
        quiet(page, `ログインの案内 ${width}`);
        await page.context().close();
      }
    },

    async '枠・案内：ログインに出かけて、戻る'(browser) {
      const page = await open(browser, '/', { height: 700 });
      await page.locator('[data-rows]').waitFor();
      await page.goto(`${FRAME}/account`);
      await known(page);
      await scrollTo(page, 650);
      await button(page, '同期する').click();
      await inside(dialog(page, LOGIN));
      await depart(page, dialog(page, LOGIN).getByRole('button', { name: 'ログイン' }));
      for (const [result, answer] of [['signed-in', SOMEONE]]) {
        await serve(page, { session: answer });
        await page.goto(`${FRAME}/?login=${result}`);
        await button(page, '同期する').waitFor();
        same('戻ると、押した画面の、押した所', [await until(() => y(page), 650), await page.evaluate(() => location.pathname + location.search), await page.getByRole('dialog').count()], [650, '/account', 0]);
        await page.reload();
        await button(page, '同期する').waitFor();
        same('読み込み直しても', await until(() => y(page), 650), 650);
        await back(page).click();
        same('「← 戻る」は、サイトの外へ出ない', await until(() => page.evaluate(() => location.pathname), '/'), '/');
      }
      quiet(page, 'ログインの行き帰り');

      // 止めている・つながらない・始められない。
      const halted = await open(browser, '/account', { api: { health: healthy({ features: ['login'] }) } });
      await known(halted);
      await button(halted, '同期する').click();
      await inside(dialog(halted, LOGIN));
      same('押す前から止まっていると分かっていれば、先に言う', [await dialog(halted, LOGIN).getByText('ログインは、いまメンテナンス中です。').count(), await dialog(halted, LOGIN).getByRole('button', { name: 'ログイン' }).count()], [1, 0]);
      await dialog(halted, LOGIN).getByRole('button', { name: '閉じる' }).last().click();
      await none(halted);
      await serve(halted, { health: healthy() });
      await halted.reload();
      await known(halted);
      halted.api['login/discord'] = json(503, { error: 'feature-stopped' });
      await button(halted, '同期する').click();
      await inside(dialog(halted, LOGIN));
      await dialog(halted, LOGIN).getByRole('button', { name: 'ログイン' }).click();
      await dialog(halted, 'ログインはメンテナンス中です').waitFor();
      same('押してから止まっていると分かったら、同じ窓の中身が替わる', [await halted.getByRole('dialog').count(), await inside(halted.getByRole('dialog'))], [1, true]);
      await halted.keyboard.press('Escape');
      await none(halted);
      same('閉じると、押した所へ', await until(() => focusedName(halted), '同期する'), '同期する');
      halted.api['login/discord'] = json(500, { error: 'failed' });
      await button(halted, '同期する').click();
      await inside(dialog(halted, LOGIN));
      await dialog(halted, LOGIN).getByRole('button', { name: 'ログイン' }).click();
      await halted.locator('[data-notice]').first().waitFor();
      same('始められなければ、知らせて、もう一度押せる', [await dialog(halted, LOGIN).count(), await until(() => ready(halted), true)], [1, true]);
      await halted.context().close();

      // 答えを待つあいだに、やめる。あとから答えが来ても、出かけず、何も言わない。
      const quits = await open(browser, '/', { api: IN });
      await menu(quits).click();
      await sheet(quits).getByRole('link', { name: 'アカウント・設定' }).click();
      await button(quits, '同期する').waitFor();
      await session(quits, NOBODY);
      await known(quits);
      await sheet(quits).waitFor({ state: 'detached' });
      await quits.context().route('https://discord.com/**', (route) => route.abort());
      let gone = 0;
      quits.on('request', (request) => { if (request.url().startsWith('https://discord.com/')) gone++; });
      /** 答えを待たせてある要求。 */
      const waits = [];
      await quits.route('**/api/login/discord', async (route) => { await new Promise((let_go) => { waits.push(let_go); }); await route.fallback(); });
      const go = quits.api['login/discord'];
      const asked = (count = 1) => until(() => waits.length, count);
      const replied = async () => { waits.shift()(); await quits.waitForTimeout(400); };
      const said = () => quits.locator('[role=dialog], [data-notice]').count();
      for (const [how, act] of Object.entries({ あとで: () => dialog(quits, LOGIN).getByRole('button', { name: 'あとで' }).click(), Esc: () => quits.keyboard.press('Escape'), 戻る操作: () => quits.goBack() })) {
        for (const reply of [go, json(503, { error: 'feature-stopped' }), json(500, { error: 'failed' })]) {
          quits.api['login/discord'] = reply;
          await button(quits, '同期する').click();
          await inside(dialog(quits, LOGIN));
          await dialog(quits, LOGIN).getByRole('button', { name: 'ログイン' }).click();
          await asked();
          await act();
          await none(quits);
          await replied();
          same(`答えを待つあいだに${how}（${reply.status}）：出かけず、何も言わず、押した所のまま`, [gone, await said(), await focusedName(quits), await quits.evaluate(() => location.pathname)], [0, 0, '同期する', '/account']);
        }
      }
      quits.api['login/discord'] = go;
      const inMenu = sheet(quits).getByRole('button', { name: 'ログイン' });
      for (const [when, wait] of Object.entries({ 消えていく途中に: async () => {}, 閉じ終わってから: () => none(quits) })) {
        const going = when === '消えていく途中に';
        // 消えるまでを長くして、答えを、その途中に届ける。
        await menu(quits).click();
        await sheet(quits).waitFor();
        await still(quits);
        await inMenu.click();
        await asked();
        if (going) await quits.evaluate(() => document.documentElement.style.setProperty('--transition-duration-exit', '20s'));
        await quits.keyboard.press('Escape');
        await wait();
        const came = quits.waitForResponse('**/api/login/discord');
        waits.shift()();
        await came;
        const left = await sheet(quits).count();
        await quits.waitForTimeout(400);
        await quits.evaluate(() => {
          document.documentElement.style.removeProperty('--transition-duration-exit');
          for (const moving of document.getAnimations()) if (moving.effect?.getComputedTiming().endTime !== Infinity) moving.finish();
        });
        await none(quits);
        same(`総合メニューを閉じ、${when}答えが来た：そのとき、メニューは、まだ見えているか`, left, Number(going));
        same(`答えを待つあいだに総合メニューを閉じ、${when}答えが来た：出かけず、何も言わない`, [gone, await said(), await until(() => focusedName(quits), '総合メニュー')], [0, 0, '総合メニュー']);
      }
      // やめたあとで、また押す。案内の部品は、閉じても外れないので、待ちの形も、前の回と混ざりうる。
      const inGate = dialog(quits, LOGIN).getByRole('button', { name: 'ログイン' });
      for (const count of [1, 2]) {
        await button(quits, '同期する').click();
        await inside(dialog(quits, LOGIN));
        same(`${count}回め：開いた直後から、押せる`, await inGate.getAttribute('aria-disabled'), null);
        await inGate.click();
        await asked(count);
        if (count === 1) { await quits.keyboard.press('Escape'); await none(quits); }
      }
      await replied();
      same('やめた分の答えが来ても、あとから押した分を、待ったまま', [gone, await inGate.getAttribute('aria-disabled')], [0, 'true']);
      await replied();
      same('あとから押した分の答えで、出かける', await until(() => gone, 1), 1);
      await quits.context().close();

      const far = await open(browser, '/account', { api: { session: null } });
      await known(far, 'unknown');
      await button(far, '同期する').click();
      same('つながらず、入っているかが分からないあいだは、通す', [await until(() => saved(far), '1'), await far.getByRole('dialog').count()], ['1', 0]);
      await button(far, '断られた').click();
      await dialog(far, LOGIN).getByText('いまは、つながりません。').waitFor();
      await serve(far, { session: NOBODY });
      await dialog(far, LOGIN).getByRole('button', { name: 'もう一度' }).click();
      await dialog(far, LOGIN).getByRole('button', { name: 'ログイン' }).waitFor();
      same('つながったら、ログインできる', await inside(dialog(far, LOGIN)));
      await far.context().close();

      // 書きかけのある画面では、案内を閉じて、消してよいかを尋ねる。ブラウザの窓は、出さない。
      const draft = await open(browser, '/account');
      await known(draft);
      await draft.context().route('https://discord.com/**', (route) => route.abort());
      const asks = [];
      draft.on('dialog', (one) => { asks.push(one.type()); void one.dismiss(); });
      await draft.getByLabel('メモ').fill('あ');
      const ASK = '入力の途中です';
      for (const [answer, gone] of [['入力を続ける', 0], ['消して移る', 1]]) {
        let left = 0;
        const count = (request) => { if (request.url().startsWith('https://discord.com/')) left++; };
        draft.on('request', count);
        await button(draft, '同期する').click();
        await inside(dialog(draft, LOGIN));
        await dialog(draft, LOGIN).getByRole('button', { name: 'ログイン' }).click();
        await inside(dialog(draft, ASK));
        await dialog(draft, LOGIN).waitFor({ state: 'detached' });
        await draft.waitForTimeout(300); // Firefox は、案内が消え終わったあとに、焦点を戻すことがある
        const only = async () => [await draft.getByRole('dialog').count(), await dialog(draft, ASK).evaluate((el) => el.contains(document.activeElement)), left];
        same(`書きかけがあって、${answer}：尋ねる窓だけになる`, await until(only, [1, true, 0]), [1, true, 0]);
        await dialog(draft, ASK).getByRole('button', { name: answer }).click();
        await none(draft);
        same(`書きかけがあって、${answer}`, [await until(() => left, gone), asks], [gone, []]);
        if (!gone) same('続けるなら、書いた物は残り、焦点は、押した所', [await draft.getByLabel('メモ').inputValue(), await until(() => focusedName(draft), '同期する')], ['あ', '同期する']);
        draft.off('request', count);
      }
      await draft.context().close();
      // 総合メニューから：尋ねる窓は、メニューの上に出て、焦点を持ったまま。続けるなら、メニューの、押したボタンへ戻る。
      const above = await open(browser, '/account');
      await above.getByLabel('メモ').fill('あ');
      await menu(above).click();
      await sheet(above).getByRole('button', { name: 'ログイン' }).click();
      await inside(dialog(above, ASK));
      await above.waitForTimeout(400);
      same('書きかけがあって、総合メニューから：尋ねる窓が、焦点を持ったまま', await until(() => dialog(above, ASK).evaluate((el) => el.contains(document.activeElement)), true), true);
      await dialog(above, ASK).getByRole('button', { name: '入力を続ける' }).click();
      await dialog(above, ASK).waitFor({ state: 'detached' });
      same('続けるなら、メニューの、押したボタンへ。書いた物も、残る', [await until(() => focusedName(above), 'ログイン'), await sheet(above).count(), await above.getByLabel('メモ').inputValue()], ['ログイン', 1, 'あ']);
      await above.context().close();

      // 出かけている途中で、ブラウザの「中止」を押した。Chromium は、移っている途中のページを、外から読めないので、中で書き留める。
      const stays = await open(browser, '/account');
      await known(stays);
      await stays.context().route('https://discord.com/**', () => {});
      await button(stays, '同期する').click();
      await inside(dialog(stays, LOGIN));
      await stays.evaluate(() => {
        globalThis.seen = [];
        const see = () => { const now = [...document.querySelectorAll('[role=dialog] button')].at(-1)?.getAttribute('aria-disabled') === 'true'; if (globalThis.seen.at(-1) !== now) globalThis.seen.push(now); };
        see();
        setInterval(see, 50);
        addEventListener('beforeunload', () => setTimeout(() => window.stop(), 1500)); // 移り始めてから。押すより先に止めると、そのあとの移動は、終わらない
      });
      // 移動の終わりを、待たない：押し終わる前に移り始めると（遅い機械）、WebKit では、止めても、終わったと知らされない。
      await dialog(stays, LOGIN).getByRole('button', { name: 'ログイン' }).click({ noWaitAfter: true });
      await stays.waitForTimeout(8000);
      same('出かけている途中は、押せない。まだ居るなら、また押せる', await stays.evaluate(() => globalThis.seen), [false, true, false]);
      await stays.context().close(); // 受け口（route）を先に外すと、止めてある移動が、本物の Discord へ出る

      // 重ねた入れ物の中で押す。
      const over = await open(browser, '/ai');
      await link(over, '人 1').click();
      await inside(dialog(over, '人 1 の詳細'));
      for (const [how, act] of Object.entries({ Esc: () => over.keyboard.press('Escape'), 後ろ: () => over.mouse.click(8, 300), 戻る操作: () => over.goBack() })) {
        await dialog(over, '人 1 の詳細').getByRole('button', { name: '入れ物の中の同期' }).click();
        await inside(dialog(over, LOGIN));
        await act();
        await dialog(over, LOGIN).waitFor({ state: 'detached' });
        await frames(over);
        same(`入れ物の中：${how}で、案内だけが閉じる`, [await dialog(over, '人 1 の詳細').count(), await until(() => focusedName(over), '入れ物の中の同期')], [1, '入れ物の中の同期']);
      }
      await over.context().close();
    },

    async '枠・案内：総合メニューの上で、下の側が替わる'(browser) {
      const STOPPED = 'ログインはメンテナンス中です';
      const stop = { api: { 'login/discord': json(503, { error: 'feature-stopped' }) } };
      /** 総合メニューの「ログイン」から、止めている知らせを、メニューの上に出す。 */
      const told = async (page) => {
        await menu(page).click();
        await sheet(page).getByRole('button', { name: 'ログイン' }).click();
        await inside(dialog(page, STOPPED));
        await page.waitForTimeout(300);
      };
      const wiped = await open(browser, '/account', stop);
      await wiped.waitForFunction(async () => (await indexedDB.databases()).length > 0);
      await told(wiped);
      const other = await wiped.context().newPage();
      await firstGoto(other, `${FRAME}/bag`);
      await other.evaluate(async () => { for (const { name } of await indexedDB.databases()) await new Promise((r) => { const it = indexedDB.deleteDatabase(name); it.onsuccess = it.onerror = it.onblocked = r; }); });
      await until(() => wiped.locator('main h1').textContent(), 'この端末のデータを消しました');
      await none(wiped);
      await wiped.waitForTimeout(400); // 消え終わったあとに、焦点を戻すことがある
      same('知らせを出したまま、ほかのタブで端末のデータを消す：どちらも閉じて、焦点は、中身の面', [await wiped.getByRole('dialog').count(), await until(() => mainFocused(wiped), true)], [0, true]);
      await wiped.context().close();

      const came = await open(browser, '/account', stop);
      await told(came);
      await session(came, SOMEONE);
      await came.getByText('アカウント・設定').waitFor(); // 知らせの下なので、役割では探せない
      await came.keyboard.press('Escape');
      await dialog(came, STOPPED).waitFor({ state: 'detached' });
      same('知らせを出したまま、ほかのタブで入る：閉じると、焦点は、メニューの中', await until(() => sheet(came).evaluate((el) => el.contains(document.activeElement)), true), true);
      await came.keyboard.press('Escape');
      await none(came);
      same('もう1度 Esc で、メニューが閉じる', await until(() => focusedName(came), '総合メニュー'), '総合メニュー');
      await came.context().close();

      // 答えを待つあいだに、ほかのことをした。
      const waits = [];
      let gone = 0;
      const held = async (path) => {
        const page = await open(browser, path);
        page.on('request', (request) => { if (request.url().startsWith('https://discord.com/')) gone++; });
        await page.context().route('https://discord.com/**', (route) => route.abort());
        await page.route('**/api/login/discord', async (route) => { await new Promise((go) => { waits.push(go); }); await route.fallback(); });
        return page;
      };
      const press = async (page) => {
        await menu(page).click();
        await sheet(page).getByRole('button', { name: 'ログイン' }).click();
        await until(() => waits.length, 1);
      };
      const replied = async (page) => { waits.shift()(); await page.waitForTimeout(400); };
      const ASK = '入力の途中です';
      const draft = await held('/account');
      await draft.getByLabel('メモ').fill('あ');
      await press(draft);
      await sheet(draft).getByRole('link', { name: 'ルート', exact: true }).click();
      await inside(dialog(draft, ASK));
      await replied(draft);
      same('待つあいだに行き先を押し、消してよいかを尋ねている：尋ねる窓は、そのまま', [await dialog(draft, ASK).count(), gone], [1, 0]);
      await dialog(draft, ASK).getByRole('button', { name: '消して移る' }).click();
      same('「消して移る」は、押した行き先へ', [await until(() => draft.evaluate(() => location.pathname), '/routes'), gone], ['/routes', 0]);
      await draft.context().close();

      const already = await held('/account');
      await press(already);
      await session(already, SOMEONE);
      await sheet(already).getByRole('link', { name: 'アカウント・設定' }).waitFor();
      await replied(already);
      same('待つあいだに、ほかのタブで入った：出かけない', [gone, await sheet(already).count(), await already.evaluate(() => location.pathname)], [0, 1, '/account']);
      await already.context().close();
    },

    async '枠・案内：PCのアプリが要る'(browser) {
      const page = await open(browser, '/account');
      await button(page, 'スキャンする').click();
      await inside(dialog(page, APP));
      same('入手の画面が無いあいだは、行き先を出さない', [await dialog(page, APP).getByText('アプリは、まだ配っていません。').count(), await dialog(page, APP).getByRole('link').count()], [1, 0]);
      await page.keyboard.press('Escape');
      await none(page);
      await page.context().close();

      const made = await open(browser, '/account', { look: { app: true } });
      await button(made, 'スキャンする').click();
      await inside(dialog(made, APP));
      await dialog(made, APP).getByRole('link', { name: '入れ方を見る' }).click();
      await made.locator('[data-fine]').waitFor();
      await none(made);
      same('入手の画面へ移り、案内は閉じ、焦点は、着いた画面', [await made.evaluate(() => location.pathname), await until(() => mainFocused(made), true)], ['/app', true]);
      await made.goBack();
      await button(made, 'スキャンする').waitFor();
      // 書きかけがあれば、案内を閉じてから、尋ねる。
      await made.getByLabel('メモ').fill('あ');
      for (const [answer, path] of [['入力を続ける', '/account'], ['消して移る', '/app']]) {
        await button(made, 'スキャンする').click();
        await inside(dialog(made, APP));
        await dialog(made, APP).getByRole('link', { name: '入れ方を見る' }).click();
        await dialog(made, '入力の途中です').waitFor();
        await dialog(made, APP).waitFor({ state: 'detached' });
        await dialog(made, '入力の途中です').getByRole('button', { name: answer }).click();
        await none(made);
        same(`書きかけがあって、${answer}`, [await until(() => made.evaluate(() => location.pathname), path), await made.evaluate(() => document.activeElement !== document.body)], [path, true]);
      }
      quiet(made, 'アプリの案内');
      await made.context().close();

      if (engine() === 'firefox') return; // Firefox は、指だけの端末のまねが、できない
      const touch = await open(browser, '/account', { width: 390, height: 800, look: { app: true }, isMobile: true, hasTouch: true });
      await button(touch, 'スキャンする').tap();
      await inside(dialog(touch, APP));
      await touch.keyboard.press('Escape');
      await none(touch);
      const at = await box(button(touch, 'スキャンする'));
      for (let i = 0; i < 2; i++) { await touch.touchscreen.tap(at[0] + 20, at[1] + 20); await touch.waitForTimeout(120); }
      await touch.waitForTimeout(500);
      same('指で続けて2度押しても、開いたまま', await dialog(touch, APP).count(), 1);
      same('スマホでは、使えないことと、PCで使えることを言う。入手の画面へは、送らない', [await dialog(touch, APP).getByText('スマホとタブレットでは使えません。').count(), await dialog(touch, APP).getByRole('link').count()], [1, 0]);
      await touch.context().close();
    },
  };
}
