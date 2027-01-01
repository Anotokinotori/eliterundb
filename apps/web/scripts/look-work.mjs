// 作業の場所（src/workspace/。DK-0200〜DK-0202）の確かめ：横いっぱいの地図と、板1枚。look-frame.mjs が、ほかの確かめと一緒に走らせる。
//
// 枠・移動・外側・地図は本物。本文4つ（一覧・ルート・研究・編集）と、地図の絵は、作り物（sample/frame/work.tsx）。
import { calm, drawn, inside, look, PHONE, touching } from './look-map.mjs';

const LIST = '/hunt/routes';
const [ONE, MANY, STUDY] = ['aaaaaaaaaaaa', 'cccccccccccc', 'eeeeeeeeeeee'].map((id) => `${LIST}/${id}`);
const NARROW = { width: 390, height: 844 };

export function workChecks({ open, same, until, menu, sheet, closed, overflow, engine }) {
  const arrived = async (page) => {
    await page.waitForFunction(() => window.sampleMap?.stage.shown().state === 'ready');
    await calm(page);
  };
  const start = async (browser, path = LIST, options = {}) => {
    const page = await open(browser, path, { width: 1280, height: 800, look: { work: true }, ...options });
    await arrived(page);
    return page;
  };
  const panel = (page) => page.locator('section[aria-labelledby]').first();
  const box = (at) => at.evaluate((el) => { const { left, top, right, bottom, width, height } = el.getBoundingClientRect(); return { left, top, right, bottom, width, height }; });
  const title = (page) => page.locator('section[aria-labelledby] h2').first();
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const link = (page, name) => panel(page).getByRole('link', { name, exact: true });
  const row = (page, name) => panel(page).getByRole('button', { name });
  const pickOf = (page) => page.locator('[data-pick]').textContent();
  const pane = (page) => page.locator('[data-pane]').first();
  const flowOf = (page) => pane(page).evaluate((el) => Math.round(el.scrollTop));
  const steps = (page) => page.evaluate(() => history.length);
  const pathOf = (page) => page.evaluate(() => location.pathname);
  /** 焦点のある物の文。 */
  const focused = (page) => page.evaluate(() => (document.activeElement.getAttribute('role') === 'application' ? '地図' : (document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)));
  /** 題が出て、地図が止まるまで。 */
  const shows = async (page, name) => {
    await until(() => title(page).textContent().catch(() => null), name);
    await calm(page);
  };
  /** ゲームの場所の、窓の中の点。 */
  const pointOf = (page, x, y) =>
    inside(page, ({ stage }, [gx, gy]) => {
      const root = document.querySelector('[data-map]');
      const { left, top } = root.getBoundingClientRect();
      const hidden = (side) => parseFloat(root.style.getPropertyValue(`--map-${side}`)) || 0;
      const seen = stage.look();
      return [left + hidden('left') + (gx - seen.box[0]) * 2 ** seen.zoom, top + hidden('top') + (gy - seen.box[1]) * 2 ** seen.zoom];
    }, [x, y]);
  /** 地図を押す。続けて2度押したことに、ならないように、間をおく。 */
  const pressAt = async (page, x, y) => {
    await page.waitForTimeout(500);
    await page.mouse.click(...(await pointOf(page, x, y)));
    await drawn(page);
  };
  /** 窓の中の点の色。線・印・囲む枠を描く面で見る（地面と同じ細かさの画面では、地面の面に描く）。 */
  const inkAt = (page, at) =>
    page.evaluate(([x, y]) => {
      const [ground, over] = document.querySelectorAll('[data-map] canvas');
      const canvas = over.hidden ? ground : over;
      const { left, top, width } = canvas.getBoundingClientRect();
      const [px, py] = [x - left, y - top].map((one) => Math.floor((one * canvas.width) / width));
      return canvas.getContext('2d').getImageData(px, py, 1, 1).data.join();
    }, at);
  /** 選んだ所（点の列の何番め）が、板の外で、見えているか。 */
  const isSeen = (page, at) => inside(page, ({ stage, route }, i) => { const { x, y } = route.shown().stops[i].at; const [l, t, r, b] = stage.look().box; return x > l && x < r && y > t && y < b; }, at);
  /** 板の、流れる所の中で、その行が見えているか。 */
  const rowSeen = (page, name) =>
    row(page, name).evaluate((el) => { const [at, all] = [el.getBoundingClientRect(), el.closest('[data-pane]').getBoundingClientRect()]; return at.top >= all.top - 1 && at.bottom <= all.bottom + 1; });
  const openOf = (page) => page.locator('[data-open]').getAttribute('data-open');
  /** 選びと見ている所が、タブの覚えに書かれるまで待つ（書くのは、止まって少したってから）。 */
  const saved = (page, name) =>
    until(() => inside(page, ({ stage, work }, key) => {
      const kept = JSON.parse(sessionStorage.getItem('erd:spots') ?? '[]').at(-1)?.[1].kept?.[key];
      const [at, now] = [work ? kept?.look : kept, stage.look()];
      return ['x', 'y', 'zoom'].every((one) => at?.[one] === now[one]) && (!work || JSON.stringify(kept.pick) === JSON.stringify(work.shown().pick));
    }, name), true);
  /** 板も、地図も、止まるまで。 */
  const settled = (page) => page.waitForFunction(() => document.getAnimations().every((one) => one.playState !== 'running')).then(() => calm(page));

  return {
    async '作業の場所：広い画面の置き方'(browser) {
      for (const [width, height] of [[768, 800], [1024, 700], [1440, 900], [1920, 1000]]) {
        const page = await start(browser, ONE, { width, height });
        const [board, map, lead, tools] = [await box(panel(page)), await box(page.locator('[data-map]')), await box(page.getByText('MY HUNT', { exact: true }).first()), await box(page.getByRole('group', { name: '地図の操作' }).or(page.locator('section[aria-label="地図に出す印"]')).first())];
        same(`${width}：横に、はみ出さない`, await overflow(page), 0);
        same(`${width}：地図は、横いっぱい。板は、その上の、左`, [map.left, map.right, board.left >= 12 && board.right < width / 2, tools.left > board.right], [0, width, true, true]);
        same(`${width}：板の幅`, board.width >= 339 && board.width <= 411);
        same(`${width}：板の左の端は、領域の頭の大きな英字と、そろう（${Math.round(board.left)}・${Math.round(lead.left)}）`, Math.abs(board.left - lead.left) <= 4); // 英字の、左の余白の分
        same(`${width}：板は、上も下も、地図の中`, board.top > map.top && board.bottom < map.bottom);
        same(`${width}：隠れる分を、台が知っている`, await page.locator('[data-map]').evaluate((el) => Math.round(parseFloat(el.style.getPropertyValue('--map-left')))), Math.round(board.right));
        const [main, inner] = [await box(link(page, '編集')), await box(pane(page))];
        same(`${width}：主な操作は、横いっぱい。流れる所の下`, [Math.abs(main.width - (board.width - 42)) < 2, main.top >= inner.bottom, main.bottom < board.bottom], [true, true, true]);
        same(`${width}：ルートの真ん中が、板の無い所の真ん中に来る`, await inside(page, ({ stage }) => { const [l, , r] = stage.look().box; return Math.round((l + r) / 2 - stage.look().x); }), 0);
        same(`${width}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      const list = await start(browser, `${STUDY}`);
      same('板は、題で名のる', await panel(list).evaluate((el) => document.getElementById(el.getAttribute('aria-labelledby')).textContent), '区間の研究');
      same('本文が、地図の上に置いた物が出る', await list.locator('[data-map] [data-on-map]').count(), 1);
    },

    async '作業の場所：中身を替えても、地図と選びは、そのまま'(browser) {
      const page = await start(browser);
      await inside(page, (all) => void (window.firstStage = all.stage));
      await pane(page).evaluate((el) => el.scrollTo(0, 60));
      await drawn(page);
      await link(page, '試験のルート').evaluate((el) => el.focus({ preventScroll: true })); // マウスで押すと、道具が、見える所まで流す
      await page.keyboard.press('Enter');
      await shows(page, '試験のルート');
      same('題へ、焦点が移る', await focused(page), '試験のルート');
      same('新しい本文は、頭から', await flowOf(page), 0);
      same('ルートの全体が見える', [await pickOf(page), await isSeen(page, 0), await isSeen(page, 4)], ['ルートの全体', true, true]);
      await row(page, /^区間5（/).click();
      await calm(page);
      const [seen, count] = [await look(page), await steps(page)];
      await link(page, '研究').click();
      await shows(page, '区間の研究');
      same('研究へ：選びも、見ている所も、そのまま', [await pickOf(page), await look(page)], ['区間5', seen]);
      same('研究へ：線も、範囲も、続けて出ている', await inside(page, ({ route }) => [route.shown().stops.length, route.shown().range]), [17, { first: 4, last: 4 }]);
      same('選んだ行が、はじめから見えている', await rowSeen(page, /^区間5（/));
      await link(page, '試験のルート').click(); // 1つ上へ
      await shows(page, '試験のルート');
      same('1つ上へは、履歴を戻る', [await pathOf(page), await steps(page), await look(page)], [ONE, count + 1, seen]);
      same('押したリンクへ、焦点が戻る', await until(() => focused(page), '研究'), '研究');
      await link(page, '編集').click();
      await shows(page, '編集');
      same('編集へ：選びも、見ている所も、そのまま', [await pickOf(page), await look(page)], ['区間5・3', seen]);
      await link(page, 'ルート').click();
      await shows(page, '試験のルート');
      await link(page, 'ルートの一覧').click();
      await shows(page, 'ルートの一覧');
      same('一覧へ戻ると、流していた所と、押した行へ', [await until(() => flowOf(page), 60), await until(() => focused(page), '試験のルート')], [60, '試験のルート']);
      same('地図は、ずっと同じ1つ', await inside(page, (all) => window.firstStage === all.stage));
      same('ルートの線は、消える', await inside(page, ({ route }) => route.shown().stops.length), 0);
      await link(page, '試験のルート').click();
      await shows(page, '試験のルート');
      await pane(page).evaluate((el) => el.scrollTo(0, 200));
      await link(page, '別のルート').click();
      await shows(page, '区間の多いルート');
      same('ルートから、別のルートへ、じかに移っても、頭から。焦点は、題', [await flowOf(page), await focused(page)], [0, '区間の多いルート']);
      await menu(page).click();
      await sheet(page).getByRole('link', { name: '自分のルート', exact: true }).click();
      await closed(page);
      await shows(page, 'ルートの一覧');
      same('総合メニューから、同じ外側の中へ移っても、焦点は、題（メニューのボタンへ、戻さない）', await focused(page), 'ルートの一覧');
      same('エラーが無い', page.troubles, []);

      const direct = await start(browser, ONE);
      const before = await steps(direct);
      await link(direct, 'ルートの一覧').click();
      await shows(direct, 'ルートの一覧');
      same('じかに開いたルートからは、ふつうのリンクとして、一覧へ', [await pathOf(direct), await steps(direct)], [LIST, before + 1]);
    },

    async '作業の場所：戻ると、その1件の選びと、見ていた所'(browser) {
      const page = await start(browser, ONE);
      await row(page, /^区間1の敵地点2（/).click();
      await calm(page);
      await page.mouse.move(1000, 500);
      await page.mouse.wheel(0, 200);
      await calm(page);
      const [seen, flow] = [await look(page), await flowOf(page)];
      await link(page, 'ルートの一覧').click();
      await shows(page, 'ルートの一覧');
      await link(page, '離れたルート').click();
      await shows(page, '離れたルート');
      same('別のルートは、はじめの選びで、その全体', [await pickOf(page), await isSeen(page, 0)], ['ルートの全体', true]);
      await row(page, /^区間1（/).click();
      await calm(page);
      const far = await look(page);
      await page.goBack();
      await shows(page, 'ルートの一覧');
      await page.goBack();
      await shows(page, '試験のルート');
      same('2つ戻ると、前の選びと、見ていた所', [await pickOf(page), await look(page), await until(() => flowOf(page), flow)], ['区間1の敵地点2（予定12体）', seen, flow]);
      await page.goForward();
      await shows(page, 'ルートの一覧');
      await page.locator('[role=application]').focus();
      await page.goForward();
      await shows(page, '離れたルート');
      same('進むのも、同じ。地図にある焦点は、動かない', [await pickOf(page), await look(page), await focused(page)], ['区間1', far, '地図']);
      await saved(page, 'work.ownRoutes');
      await page.reload();
      await arrived(page);
      same('読み込み直しても、残る', [await pickOf(page), await look(page)], ['区間1', far]);
      await page.goto(`${new URL(page.url()).origin}/wishes`);
      await page.goBack();
      await arrived(page);
      same('ほかの画面から戻っても、残る', [await pickOf(page), await look(page)], ['区間1', far]);

      const list = await start(browser);
      const whole = await look(list);
      await list.mouse.move(1000, 500);
      await list.mouse.wheel(0, -300);
      await calm(list);
      const where = await look(list);
      same('一覧で、地図を動かした', where.zoom > whole.zoom);
      await link(list, '試験のルート').click();
      await shows(list, '試験のルート');
      same('ルートへ行くと、その所へ', (await look(list)).x !== where.x);
      await link(list, 'ルートの一覧').click();
      await shows(list, 'ルートの一覧');
      same('選びの無い一覧でも、見ていた所へ戻る', await look(list), where);
      await saved(list, 'work.ownRoutes');
      await list.reload();
      await arrived(list);
      same('読み込み直しても、一覧の、見ていた所', await look(list), where);
      await list.mouse.move(1000, 500);
      await list.mouse.down();
      await list.mouse.move(820, 400, { steps: 4 });
      await list.waitForTimeout(150); // 止めてから離す（はじかない）
      await list.mouse.up();
      await calm(list);
      const dragged = await look(list);
      same('手で引っ張って止めた所も、そのとき覚える', [dragged.x > where.x, await saved(list, 'work.ownRoutes')], [true, true]);
      await list.reload();
      await arrived(list);
      same('読み込み直しても、引っ張った所', await look(list), dragged);
    },

    async '作業の場所：地図が動いている途中で、出かける'(browser) {
      /** 寄る（引く）のと、すぐあとに、`to` へのリンクを押す。返すもの：着くはずの所。 */
      const goes = (page, by, to) =>
        inside(page, ({ stage }, [zoomBy, href]) => {
          stage.zoom(zoomBy);
          const { map, floor, x, y, zoom } = stage.look(true);
          if (href) [...document.querySelectorAll(`a[href="${href}"]`)].at(-1).click(); // 上のほうは「← 戻る」のことがある（履歴を置き換える）
          return { map, floor, x: Math.round(x), y: Math.round(y), zoom: Math.round(zoom * 100) / 100 };
        }, [by, to]);
      for (const [name, path] of [['作業の場所', ONE], ['板の無い画面の地図', '/hunt/history']]) {
        const page = await start(browser, path);
        if (path !== ONE) await until(async () => (await look(page))?.x, 100);
        await calm(page);
        const before = await look(page);
        const first = await goes(page, 1, '/hunt');
        await until(() => pathOf(page), '/hunt');
        await page.goBack();
        await arrived(page);
        same(`${name}：戻ると、着くはずだった所`, [first.zoom > before.zoom, await look(page)], [true, first]);
        const second = await goes(page, 0.5, null);
        await page.reload();
        await arrived(page);
        same(`${name}：途中で読み込み直しても`, [second.zoom > first.zoom, await look(page)], [true, second]);
        same(`${name}：エラーが無い`, page.troubles, []);
      }
      // 車輪は、指した所を止めて寄る：着く先の真ん中は、板に隠れる分で替わる。板は、地図より先に、片づけられうる。
      for (const size of [{}, NARROW]) {
        const page = await start(browser, ONE, size);
        const goal = await inside(page, ({ stage }) => {
          const field = document.querySelector('[data-map] [role=application]');
          const { left, top, width } = field.getBoundingClientRect();
          field.dispatchEvent(new WheelEvent('wheel', { deltaY: -300, clientX: left + width * 0.7, clientY: top + 120, ctrlKey: true, bubbles: true, cancelable: true }));
          const [now, { map, floor, x, y, zoom }] = [stage.look(), stage.look(true)];
          document.querySelector('a[href="/hunt"]').click();
          return [zoom > now.zoom, { map, floor, x: Math.round(x), y: Math.round(y), zoom: Math.round(zoom * 100) / 100 }];
        });
        await until(() => pathOf(page), '/hunt');
        await page.goBack();
        await arrived(page);
        same(`車輪で寄っている途中で出かけて、戻っても、着くはずだった所（${size.width ?? 1280}）`, [goal[0], await look(page)], [true, goal[1]]);
      }
    },

    async '作業の場所：地図に触らずに、出かける'(browser) {
      // 見せてもらったままの全体は、見える広さが替わると、入れ直す。板が先に片づくと、板の無い広さに入れ直した所を、覚えてしまう。
      for (const [width, height] of [[390, 664], [1280, 800]]) {
        for (const path of [ONE, '/hunt/routes/cccccccccccc', '/hunt/routes']) {
          const page = await start(browser, path, { width, height });
          await calm(page);
          const before = await look(page);
          await page.evaluate(() => [...document.querySelectorAll('a[href="/hunt"]')].at(-1).click());
          await until(() => pathOf(page), '/hunt');
          await page.goBack();
          await arrived(page);
          same(`${width}×${height}・${path}：戻ると、見せてもらったまま`, await look(page), before);
          await page.context().close();
        }
      }
    },

    async '作業の場所：次の本文と、その中身を、待つあいだ'(browser) {
      const page = await start(browser, ONE);
      const hold = (at = page) => at.evaluate(() => void (window.held = new Promise((go) => { window.letGo = go; })));
      const letGo = (at = page) => at.evaluate(() => window.letGo());
      await row(page, /^区間2（/).click();
      await calm(page);
      const at = await look(page);
      await hold();
      await link(page, '編集').click();
      await until(() => pane(page).isVisible(), false);
      same('束を待つあいだ：焦点は、中身の面に預ける。地図は、そのまま', [await until(() => page.evaluate(() => document.activeElement.tagName), 'MAIN'), await look(page)], ['MAIN', at]);
      await letGo();
      await shows(page, '編集');
      same('届いたら、題へ。選びも、見ている所も、そのまま', [await focused(page), await pickOf(page), await look(page)], ['編集', '区間2・3', at]);
      await link(page, 'ルート').click();
      await shows(page, '試験のルート');
      await calm(page);

      await hold();
      await link(page, '別のルート').click();
      await shows(page, '区間の多いルート');
      same('中身を待つあいだ：題は出て、選びは、まだ無い。地図は、そのまま', [await focused(page), await pickOf(page), await look(page)], ['区間の多いルート', '', at]);
      await page.mouse.move(1000, 500);
      await page.mouse.down();
      await page.mouse.move(800, 380, { steps: 5 });
      await page.mouse.up();
      await calm(page);
      same('待つあいだに、地図を動かせる', (await look(page)).x !== at.x);
      await letGo();
      await until(() => pickOf(page), 'ルートの全体');
      await calm(page);
      same('届いたら、その全体', [await isSeen(page, 0), await isSeen(page, 95)], [true, true]);
      await page.goBack();
      await shows(page, '試験のルート');
      same('戻ると、待つ前に見ていた所（待つあいだに動かした分は、混ざらない）', [await pickOf(page), await look(page)], ['区間2', at]);

      // 読み込み直してから戻ると、その本文の束は、まだ無い。
      const late = await start(browser, `${ONE}/edit`);
      await link(late, 'ルート').click();
      await shows(late, '試験のルート');
      await late.reload();
      await arrived(late);
      await hold(late);
      await late.goBack();
      await until(() => pane(late).isVisible(), false);
      await letGo(late);
      await shows(late, '編集');
      same('束を待って戻っても、焦点は、押したリンクへ', await until(() => focused(late), 'ルート'), 'ルート');
      same('そのページでも、エラーが無い', late.troubles, []);
      same('エラーが無い', page.troubles, []);
    },

    async '作業の場所：地図と一覧の選びは、1つ'(browser) {
      const page = await start(browser, MANY);
      await row(page, /^区間24（/).click();
      await calm(page);
      same('板で選ぶと、地図が、そこを見せる', [await pickOf(page), await isSeen(page, 93)], ['区間24', true]);
      const near = await look(page);
      await row(page, /^区間24の敵地点1/).click();
      await calm(page);
      same('もう見えている所なら、地図は動かない', [await pickOf(page), await look(page)], ['区間24の敵地点1：門の前（予定4体）', near]);
      await pane(page).evaluate((el) => el.scrollTo(0, 0));
      await inside(page, ({ route, stage }) => { const { x, y } = route.shown().stops[92].at; stage.show('1', { spot: { x, y }, zoom: 0 }); });
      await calm(page);
      const [warp, group] = await inside(page, ({ route }) => [92, 93].map((i) => route.shown().stops[i].at));
      const still = await look(page);
      await pressAt(page, group.x, group.y);
      same('地図で、選んでいる地点を押すと、その区間', await until(() => pickOf(page), '区間24'), '区間24');
      await pressAt(page, group.x, group.y);
      same('もう1度押すと、地点。行が、見える所まで流れる。地図は、動かない', [await until(() => pickOf(page), '区間24の敵地点1：門の前（予定4体）'), await until(() => rowSeen(page, /^区間24の敵地点1/), true), await look(page)], ['区間24の敵地点1：門の前（予定4体）', true, still]);
      await pressAt(page, warp.x, warp.y);
      same('ワープを押すと、地点', await until(() => pickOf(page), '区間24の始まり：試験の広場'), '区間24の始まり：試験の広場');
      await pressAt(page, warp.x - 150, warp.y - 150);
      same('地面を押すと、1つ外', await until(() => pickOf(page), '区間24'), '区間24');
      await pressAt(page, warp.x - 150, warp.y - 150);
      same('もう1度で、全体。地図の選びも、板と同じ', [await until(() => pickOf(page), 'ルートの全体'), await inside(page, ({ route }) => [route.shown().range, route.shown().chosen])], ['ルートの全体', [null, null]]);
      await row(page, /^区間3（/).click();
      await button(page, 'ここまでを選ぶ').click();
      await row(page, /^区間5（/).click();
      same('ここまで：区間が続く', [await pickOf(page), await inside(page, ({ route }) => route.shown().range), await button(page, 'ここまでを選ぶ').getAttribute('aria-pressed')], ['区間3〜5', { first: 2, last: 4 }, 'false']);
      await row(page, /^区間2（/).click({ modifiers: ['Shift'] });
      same('Shift でも、同じ', await pickOf(page), '区間2〜5');
      await button(page, 'ここまでを選ぶ').click();
      await inside(page, ({ stage }, spot) => stage.show('1', { spot, zoom: 0 }), group);
      await calm(page);
      await pressAt(page, group.x, group.y);
      same('ここまで：地図で押しても、そこまで続いて、下りる', [await until(() => pickOf(page), '区間2〜24'), await until(() => button(page, 'ここまでを選ぶ').getAttribute('aria-pressed'), 'false')], ['区間2〜24', 'false']);
      const other = await start(browser, ONE);
      await row(other, /^区間3（/).click();
      await button(other, 'ここまでを選ぶ').click();
      const isTo = () => button(other, 'ここまでを選ぶ').getAttribute('aria-pressed');
      const was = await isTo();
      await link(other, '別のルート').click();
      await shows(other, '区間の多いルート');
      same('ここまで：別のルートへ移ると、下りている', [was, await isTo()], ['true', 'false']);
      same('エラーが無い', [page.troubles, other.troubles], [[], []]);
    },

    async '作業の場所：直しているあいだ'(browser) {
      const page = await start(browser, `${ONE}/edit`);
      const name = '区間1の敵地点2（予定12体）';
      await row(page, /^区間1の敵地点2（/).click();
      const was = await inside(page, ({ stage, route }) => { const { x, y } = route.shown().stops[3].at; stage.show('1', { spot: { x, y }, zoom: 0 }); return [x, y]; });
      await calm(page);
      await pane(page).evaluate((el) => el.scrollTo(0, 1e6));
      await drawn(page);
      const from = await pointOf(page, ...was);
      // 右の端で持ったままにすると、地図が送られて、もとの所が、見えなくなる。
      const { right } = await box(page.locator('[data-map]'));
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(right - 16, from[1], { steps: 2 });
      await until(() => inside(page, ({ stage }, x) => stage.look().box[0] > x + 100, was[0]), true);
      await page.mouse.up();
      const dropped = await look(page);
      same('地図で動かすと、選びは、そのまま', await until(() => pickOf(page), `${name}・draft-1`), `${name}・draft-1`);
      await calm(page);
      const near = await inside(page, ({ stage, route }) => { const [, , end] = stage.look().box; return end - route.shown().stops[3].at.x; });
      same(`もとの所が見えなくなり、端の近くで離しても、地図は動かない（端まで ${Math.round(near)}）`, [await look(page), near > 0 && near < 32], [dropped, true]);
      same('その行が、見える所まで流れる', await until(() => rowSeen(page, /^区間1の敵地点2（/), true));

      await row(page, /^区間6の敵地点1/).click();
      await calm(page);
      await inside(page, ({ stage }) => void stage.zoom(3));
      await calm(page);
      await button(page, '地点を外す').click();
      await calm(page);
      same('外して、次の地点を選ぶと、次の地点が見える', [await pickOf(page), await isSeen(page, 14)], ['区間7の始まり・draft-2', true]);
      await button(page, '終わりに足す').click();
      await calm(page);
      same('終わりに足すと、足した所が見える。行も', [await pickOf(page), await isSeen(page, 16), await rowSeen(page, /足した所/)], ['区間7の敵地点2：足した所（予定4体）・draft-3', true, true]);

      await inside(page, ({ route }) => { const show = route.show; window.shows = 0; route.show = (...all) => { window.shows++; return show.apply(route, all); }; });
      await page.getByRole('textbox', { name: '名前' }).fill('朝の回り方');
      await drawn(page);
      same('ほかの欄に書いて、描き直しても、線は、渡し直さない', await page.evaluate(() => window.shows), 0);
      same('エラーが無い', page.troubles, []);
    },

    async '作業の場所：狭い画面の板'(browser) {
      for (const [width, height] of [[390, 844], [320, 640], [600, 900]]) {
        const page = await start(browser, MANY, { width, height });
        const [board, map] = [await box(panel(page)), await box(page.locator('[data-map]'))];
        same(`${width}：上に地図、下に板。流れる所が残る`, [await openOf(page), await overflow(page), board.left, board.right, Math.round(board.bottom - map.bottom), board.top - map.top > 80, (await box(pane(page))).height >= 40], ['half', 0, 0, width, 0, true, true]);
        await button(page, '板を広げる').click();
        await settled(page);
        const full = await box(panel(page));
        same(`${width}：いっぱい。地図は、触れない`, [await openOf(page), Math.round(full.top - map.top), await page.locator('[inert] [data-map]').count(), await button(page, '板を広げる').getAttribute('aria-disabled')], ['full', 0, 1, 'true']);
        await pane(page).evaluate((el) => el.scrollTo(0, 700));
        await drawn(page);
        await button(page, '板をたたむ').click();
        await button(page, '板をたたむ').click();
        await settled(page);
        const low = await box(panel(page));
        const cut = await page.locator('[data-open] section > div').last().evaluate((el) => el.scrollHeight - el.clientHeight);
        same(`${width}：たたむと、題と操作だけ。どちらも、切れない`, [await openOf(page), await title(page).isVisible(), await link(page, '編集').isVisible(), await pane(page).isVisible(), low.height < board.height, cut], ['low', true, true, false, true, 0]);
        await button(page, '板を広げる').click();
        await settled(page);
        same(`${width}：広げ直すと、流していた所`, await flowOf(page), 700);
        same(`${width}：板の広さが、読み上げでも分かる`, await page.getByRole('group', { name: '板の広さ：半分', exact: true }).count(), 1);
        same(`${width}：隠れる分を、滑る前の所で数えない`, await page.locator('[data-map]').evaluate((el, px) => Math.abs(parseFloat(el.style.getPropertyValue('--map-bottom')) - px) <= 1, map.bottom - board.top));
        same(`${width}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      const page = await start(browser, ONE, NARROW);
      const drag = async (by, on = page) => {
        const top = await on.locator('[data-open] section > div').first().evaluate((el) => { const r = el.getBoundingClientRect(); return r.top + r.height / 2; });
        await on.mouse.move(NARROW.width / 2, top);
        await on.mouse.down();
        await on.mouse.move(NARROW.width / 2, top + by, { steps: 2 });
        const moved = await box(panel(on));
        await on.mouse.up();
        await settled(on);
        return moved.top;
      };
      const top = (await box(panel(page))).top;
      same('つまみを引っ張ると、板がついてくる。少しなら、戻る', [Math.round((await drag(20)) - top), await openOf(page), Math.round((await box(panel(page))).top - top)], [20, 'half', 0]);
      await page.keyboard.press('ControlOrMeta+a');
      await drag(120);
      same('下へ引っ張ると、たたむ（文が、選ばれていても）', await openOf(page), 'low');
      await drag(-450);
      same('上へ大きく引っ張ると、いっぱい', await openOf(page), 'full');
      const high = (await box(panel(page))).top;
      same('いっぱいより上へは、ついてこない', [Math.round((await drag(-60)) - high), await openOf(page)], [0, 'full']);
      await button(page, '板をたたむ').click();
      await settled(page);
      await row(page, /^区間1（/).click();
      await calm(page);
      same('選んだ所は、板の無い所に見える', await isSeen(page, 0));
      await row(page, /^区間6の敵地点1/).click();
      await calm(page);
      const under = await look(page);
      await button(page, '板を広げる').click();
      await settled(page);
      await button(page, '板をたたむ').click();
      await settled(page);
      same('板をいっぱいに広げて、戻しても、見ていた所と、選んだ階が残る', [under.floor !== null, await look(page)], [true, under]);
      const calmed = await start(browser, ONE, { ...NARROW, reducedMotion: 'reduce' });
      await button(calmed, '板を広げる').click();
      const quick = await calmed.evaluate(() => Math.max(0, ...document.getAnimations().filter((one) => one.effect.getKeyframes().some((frame) => 'translate' in frame)).map((one) => one.effect.getTiming().duration)));
      same('動きを減らす設定では、滑らない', quick <= 1, true);

      // 引っ張っている途中で、つまみごと消える・2本めの指が来る。
      const slid = (at) => panel(at).evaluate((el) => getComputedStyle(el).translate);
      const gripOf = async (at) => { const { left, right, top, bottom } = await box(at.locator('[data-open] section > div').first()); return [(left + right) / 2, (top + bottom) / 2]; };
      const turned = await start(browser, ONE, NARROW);
      const [x, y] = await gripOf(turned);
      await button(turned, '板を広げる').focus();
      await turned.mouse.move(x, y);
      await turned.mouse.down();
      await turned.mouse.move(x, y + 90, { steps: 2 });
      same('引っ張っているあいだは、ずれている', await slid(turned), '0px 90px');
      await turned.setViewportSize({ width: 844, height: 390 });
      same('途中で、左の板に替わった', await until(() => turned.locator('[data-open]').count(), 0), 0);
      same('ずれたままに、ならない', await slid(turned), 'none');
      same('つまみのボタンにあった焦点は、板の、すぐ下の物へ', await until(() => turned.evaluate(() => document.activeElement.textContent), 'ルートの一覧'), 'ルートの一覧');
      await turned.mouse.up();
      await turned.setViewportSize(NARROW);
      await until(() => turned.locator('[data-open]').count(), 1);
      same('下の板に戻っても、ずれていない', [await openOf(turned), await slid(turned)], ['half', 'none']);

      // 離した知らせが来ないまま、つかみが外れる・同じマウスで、押し直す。
      await turned.evaluate(() => addEventListener('gotpointercapture', ({ target, pointerId }) => { globalThis.letGo = () => target.releasePointerCapture(pointerId); }, true));
      const [gx, gy] = await gripOf(turned);
      await turned.mouse.move(gx, gy);
      await turned.mouse.down();
      await turned.mouse.move(gx, gy + 90, { steps: 2 });
      const held = await slid(turned);
      await turned.evaluate(() => globalThis.letGo());
      await turned.mouse.move(gx + 1, gy + 90);
      await settled(turned);
      same('つかみが外れたら、もとの所へ戻る', [held, await openOf(turned), await until(() => slid(turned), 'none')], ['0px 90px', 'half', 'none']);
      await turned.mouse.up();
      await turned.locator('[data-open] section > div').first().evaluate((el) => {
        el.setPointerCapture = () => {};
        const { left, top } = el.getBoundingClientRect();
        for (const [type, y] of [['down', 0], ['move', 50], ['down', 50], ['move', 70]]) el.dispatchEvent(new PointerEvent(`pointer${type}`, { pointerId: 77, button: type === 'down' ? 0 : -1, clientX: left + 5, clientY: top + 5 + y, bubbles: true }));
      });
      same('押し直したら、そこから数える', await slid(turned), '0px 20px');
      await turned.locator('[data-open] section > div').first().evaluate((el) => {
        el.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 77, bubbles: true }));
        delete el.setPointerCapture;
      });
      await settled(turned);
      await drag(120, turned);
      same('そのあとも、引っ張れる', [await openOf(turned), await slid(turned)], ['low', 'none']);
      if (engine() !== 'chromium') return;
      const phone = await start(browser, ONE, PHONE);
      const touch = await touching(phone);
      const [px, py] = await gripOf(phone);
      await touch('touchStart', [[px - 30, py]]);
      await touch('touchMove', [[px - 30, py + 40]]);
      await touch('touchMove', [[px - 30, py + 90]]);
      await touch('touchStart', [[px - 30, py + 90], [px + 30, py + 90]]);
      await touch('touchEnd', []);
      await settled(phone);
      same('2本めの指を置いても、はじめの指で、たたむ', [await openOf(phone), await slid(phone)], ['low', 'none']);
    },

    async '作業の場所：狭い所でも、道具と操作が、板に隠れない'(browser) {
      /** 地図の道具の数と、板・地図の外・右下の AI 相談に、かかっているもの。ページが送られる低い画面では、いちばん上と、いちばん下で見る。 */
      const tools = (page, hasPill = true) =>
        page.locator('[data-map]').evaluate((map, hasPill) => {
          const isBelow = document.querySelector('[data-open]') !== null;
          const found = [...map.querySelectorAll('button, select')];
          const isOut = (el) => {
            const [all, board, pill] = [map, document.querySelector('section[aria-labelledby]'), document.querySelector('a[aria-label^=AI相談]')].map((one) => one.getBoundingClientRect());
            const { left, top, right, bottom } = el.getBoundingClientRect();
            const isOver = hasPill && left < pill.right && right > pill.left && top < pill.bottom && bottom > pill.top;
            return isOver || left < (isBelow ? all.left : board.right) - 1 || right > all.right + 1 || top < all.top - 1 || bottom > (isBelow ? board.top : all.bottom) + 1;
          };
          const out = [0, 1e6].flatMap((to) => { scrollTo({ top: to, behavior: 'instant' }); return found.filter(isOut).map((el) => el.getAttribute('aria-label') ?? el.textContent); });
          return [found.length, [...new Set(out)]];
        }, hasPill);
      /** 「板をたたむ」と、すぐ下の「1つ上へ」：見えている数と、四角の中（9 点）で、相手に取られている点の数。 */
      const taken = (page) =>
        panel(page).evaluate((el) => {
          const two = [...el.querySelectorAll('button, a')].filter((one) => ['板をたたむ', 'ルートの一覧'].includes(one.getAttribute('aria-label') ?? one.textContent));
          const lost = two.map((one) => {
            const { left, top, width, height } = one.getBoundingClientRect();
            const hits = [0.1, 0.5, 0.9].flatMap((x) => [0.02, 0.5, 0.98].map((y) => document.elementFromPoint(left + width * x, top + height * y)?.closest('button, a')));
            return hits.filter((at) => at !== one && two.includes(at)).length;
          });
          return [two.length, Math.max(...lost)];
        });
      // 3つめ：字の大きさ（px）。4つめ：板の置き方。5つめ：たたむと、少なくとも、どれだけ低くなるか。0 は、字2倍の小さな電話：題だけで、半分の高さになり、たたむと上がってくる AI 相談と、道具は、並びきらない（半分の形では、押せる）。
      for (const [width, height, size, where, drop] of [[390, 664, 16, 'half', 100], [375, 553, 16, 'half', 100], [320, 568, 16, 'half', 100], [390, 844, 32, 'half', 100], [360, 640, 32, 'half', 0], [844, 390, 16, null], [667, 375, 16, null], [1280, 800, 32, null]]) {
        const page = await start(browser, ONE, { width, height, look: { work: true, ai: 'on' } });
        await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, size);
        const [name, open] = [`${width}×${height}・字${size}px`, () => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('data-open') ?? null)];
        same(`${name}：板は、${where === null ? '左' : '下'}`, await until(open, where), where);
        await settled(page);
        same(`${name}：地図の道具は、どれも、板にも、AI 相談の入口にも、隠れない。横に、はみ出さない`, [await tools(page), await overflow(page)], [[5, []], 0]);
        const [half, inner] = [await box(panel(page)), await box(pane(page))];
        same(`${name}：流れる所が残る（${Math.round(inner.height)}px）`, inner.height >= (size === 16 && height > 600 ? 110 : 40));
        same(`${name}：「板をたたむ」と、すぐ下の「1つ上へ」の、押せる所が、重ならない`, await taken(page), [where === null ? 1 : 2, 0]);
        if (where !== null) {
          await button(page, '板をたたむ').click();
          await settled(page);
          const low = await box(panel(page));
          same(`${name}：たたむと、半分より低い（${Math.round(half.height)}→${Math.round(low.height)}px）。題は残り、道具も、隠れない`, [low.height <= half.height - drop, await title(page).isVisible(), await tools(page, drop > 0)], [true, true, [5, []]]);
        }
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      // 指で押すときは、1つ上への押せる所が、字より広い。
      const phone = await start(browser, ONE, engine() === 'chromium' ? PHONE : { ...NARROW, hasTouch: true });
      await settled(phone);
      same('指で押す電話でも、重ならない', await taken(phone), [2, 0]);
    },

    async '作業の場所：狭い所で、範囲を囲む'(browser) {
      for (const [width, height, size] of [[390, 664, 16], [320, 568, 16], [390, 844, 32], [667, 375, 16], [768, 1000, 16]]) {
        const page = await start(browser, LIST, { width, height, look: { work: true, ai: 'on' } });
        await page.evaluate((px) => { document.documentElement.style.fontSize = `${px}px`; }, size);
        await settled(page);
        await button(page, '範囲を囲む').click();
        const tool = page.getByRole('region', { name: '範囲を囲む' });
        await tool.waitFor();
        await settled(page);
        const [at, map, board, pill] = await Promise.all([tool, page.locator('[data-map]'), panel(page), page.getByRole('link', { name: /^AI相談/ })].map(box));
        const [name, isBelow] = [`${width}×${height}・字${size}px`, (await page.locator('[data-open]').count()) > 0];
        same(`${name}：案内は、板の無い所に、全部入る（ページが流れるなら、流れてくる）。AI 相談の入口とも、重ならない`, [at.top >= map.top, at.bottom <= Math.min(height, isBelow ? board.top : map.bottom), at.left >= (isBelow ? map.left : board.right), at.left < pill.right && at.right > pill.left && at.top < pill.bottom && at.bottom > pill.top], [true, true, true, false]);
        const under = await tool.evaluate((guide) => {
          const [at, map] = [guide.getBoundingClientRect(), guide.closest('[data-map]')];
          const seen = [...map.querySelectorAll('button, select')].filter((el) => !guide.contains(el) && el.checkVisibility());
          return [seen.length, seen.filter((el) => { const { left, top, right, bottom } = el.getBoundingClientRect(); return left < at.right && right > at.left && top < at.bottom && bottom > at.top; }).length];
        });
        same(`${name}：寄る・引くの道具（3つか、全部の5つ）は、案内に隠れない`, under, [width >= 760 ? 5 : 3, 0]);
        same(`${name}：${isBelow ? '板は、つまみだけ残る' : '左の板は、そのまま'}（${Math.round(board.height)}px）`, isBelow ? board.height > 30 && board.height <= 64 : board.height > 200);
        await button(page, 'やめる').click();
        await tool.waitFor({ state: 'detached' });
        await settled(page);
        same(`${name}：やめると、題も、もとのとおり`, [await title(page).isVisible(), await until(() => focused(page), '範囲を囲む')], [true, '範囲を囲む']);
        await page.context().close();
      }
    },

    async '作業の場所：下の操作と、右下の物が、重ならない'(browser) {
      for (const steps_ of [0, -1]) {
        const page = await start(browser, ONE, { ...NARROW, look: { work: true, ai: 'on' } });
        if (steps_ < 0) await button(page, '板をたたむ').click();
        await settled(page);
        const pill = page.getByRole('link', { name: /^AI相談/ });
        const [board, foot] = [await box(panel(page)), await box(link(page, '編集'))];
        const limit = steps_ < 0 ? board.top : foot.top;
        same(`${steps_ < 0 ? 'たたんだ板' : '半分の板'}：AI 相談の入口は、その上`, await until(async () => (await box(pill)).bottom <= limit + 1, true));
      }
    },

    async '作業の場所：範囲を囲む'(browser) {
      const page = await start(browser);
      const areaOf = (one = page) => one.locator('[data-area]').textContent();
      await button(page, '範囲を囲む').click();
      const tool = page.getByRole('region', { name: '範囲を囲む' });
      await tool.waitFor();
      same('焦点は、地図へ', await until(() => focused(page), '地図'), '地図');
      const [from, to] = [await pointOf(page, -3000, 1000), await pointOf(page, -1000, 2500)];
      await page.mouse.move(...from);
      await page.mouse.down();
      await page.mouse.move(...to, { steps: 2 });
      await page.mouse.up();
      await tool.waitFor({ state: 'detached' });
      const got = (await areaOf()).split(',').map(Number);
      same(`引っ張った所が、範囲になる（${got.join('・')}）`, got.length === 4 && [-3000, 1000, -1000, 2500].every((want, i) => Math.abs(got[i] - want) < 60));
      same('焦点は、押したボタンへ戻る', await until(() => focused(page), '範囲を囲む'), '範囲を囲む');
      await button(page, '範囲を囲む').click();
      await tool.waitFor();
      await page.keyboard.press('Escape');
      await tool.waitFor({ state: 'detached' });
      const kept = async () => (await areaOf()).split(',').map(Number);
      same('Esc でやめると、前の範囲のまま', await kept(), got);
      // 引っ張っている途中で、やめる。枠が出ているかは、左の辺で見る。
      const [left, top] = [to[0] + 30, from[1]];
      const edge = [left, top + 40];
      const plain = await inkAt(page, edge);
      const isFramed = async () => (await inkAt(page, edge)) !== plain;
      const drag = async () => {
        await page.mouse.move(left, top);
        await page.mouse.down();
        await page.mouse.move(left + 100, top + 80, { steps: 3 });
        await drawn(page);
        return isFramed();
      };
      await button(page, '範囲を囲む').click();
      await tool.waitFor();
      const first = await drag();
      await page.keyboard.press('Escape');
      await page.mouse.up();
      await drawn(page);
      same('引っ張っている途中の Esc は、その1回だけを、やめる。枠も消える', [first, await isFramed(), await kept(), await tool.count()], [true, false, got, 1]);
      const again = await drag();
      await inside(page, ({ area }) => area.show({ isDrawing: false }));
      await page.mouse.move(left + 130, top + 100, { steps: 2 });
      await page.mouse.up();
      await tool.waitFor({ state: 'detached' });
      await drawn(page);
      same('引っ張っている途中で、画面がやめても、範囲にしない', [again, await isFramed(), await kept()], [true, false, got]);
      await button(page, '範囲を囲む').click();
      await until(() => focused(page), '地図');
      await page.keyboard.press('Enter');
      await tool.waitFor({ state: 'detached' });
      const seen = await inside(page, ({ stage }) => stage.look().box);
      const all = (await areaOf()).split(',').map(Number);
      same('キーだけ：Enter で、見えている所が範囲になる', all.every((one, i) => (i < 2 ? one >= seen[i] - 2 : one <= seen[i] + 2)) && all[2] > all[0]);
      await button(page, '範囲を囲む').click();
      await tool.waitFor();
      await inside(page, ({ maps }) => maps.tell('stopped'));
      await tool.waitFor({ state: 'detached' });
      same('地図が止まったら、囲むのをやめる。止まっているあいだは、始められない', [await button(page, '範囲を囲む').isDisabled(), await inside(page, ({ area }) => area.shown().isDrawing)], [true, false]);
      await inside(page, ({ maps }) => maps.tell('ready'));
      await arrived(page);
      same('地図が戻れば、また囲める', await until(() => button(page, '範囲を囲む').isEnabled(), true), true);
      await link(page, '試験のルート').click();
      await shows(page, '試験のルート');
      same('ほかの本文へ移ると、範囲は消える', await inside(page, ({ area }) => area.shown().area), null);
      const whole = await pickOf(page);
      const mark = await inside(page, ({ route }) => route.shown().stops[0].at);
      await inside(page, ({ area }) => area.show({ isDrawing: true }));
      await tool.waitFor();
      await calm(page);
      await pressAt(page, mark.x, mark.y);
      same('囲んでいるあいだに押しても、下の線や地点を、選ばない', [await pickOf(page), await tool.count()], [whole, 1]);
      await inside(page, ({ area }) => area.show({ isDrawing: false }));
      await tool.waitFor({ state: 'detached' });
      await pressAt(page, mark.x, mark.y);
      same('やめたあとなら、同じ所で選べる', (await until(async () => (await pickOf(page)) !== whole, true)), true);
      same('エラーが無い', page.troubles, []);

      const phone = await start(browser, ONE, engine() === 'chromium' ? PHONE : { ...NARROW, hasTouch: true });
      await link(phone, 'ルートの一覧').click();
      await shows(phone, 'ルートの一覧');
      await button(phone, '範囲を囲む').click();
      await phone.getByRole('region', { name: '範囲を囲む' }).waitFor();
      await settled(phone);
      same('狭い画面では、囲むあいだ、板をたたむ。題と操作も、しまう', [await openOf(phone), await title(phone).isVisible()], ['low', false]);
      if (engine() === 'chromium') {
        const finger = await touching(phone);
        const [a, b] = [await pointOf(phone, -3000, 1000), await pointOf(phone, -1000, 2500)];
        await finger('touchStart', [a]);
        await finger('touchMove', [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]]);
        await finger('touchMove', [b]);
        await finger('touchEnd', []);
      } else await button(phone, '見えている所を範囲にする').click();
      await phone.getByRole('region', { name: '範囲を囲む' }).waitFor({ state: 'detached' });
      same('囲み終わると、板は、もとの段へ', [await until(() => openOf(phone), 'half'), (await areaOf(phone)) !== 'どこでも'], ['half', true]);
      await button(phone, '範囲を囲む').click();
      await phone.goBack();
      await shows(phone, '試験のルート');
      same('囲んでいる途中で戻ると、囲むのをやめて、板は、もとの段へ', [await openOf(phone), await phone.locator('[data-map]').getByRole('region', { name: '範囲を囲む' }).count()], ['half', 0]);
    },

    async '作業の場所：地図の束が届かない'(browser) {
      let isDown = true;
      const lost = async () => {
        isDown = true;
        const page = await open(browser, ONE, { look: { work: true }, before: (one) => one.route('**/assets/map-side-*.js', (route) => (isDown ? route.abort() : route.continue())) });
        await button(page, 'もう一度').waitFor();
        return page;
      };
      const page = await lost();
      same('地図の所にだけ、訳と「もう一度」。板は、出ている', [await title(page).textContent(), await page.locator('[data-map]').count()], ['試験のルート', 0]);
      await row(page, /^区間2（/).click();
      same('板だけで、選べる', await pickOf(page), '区間2');
      isDown = false;
      await button(page, 'もう一度').click();
      await arrived(page);
      same('届いたら、選んだ所から始まる。焦点は、どこかへ消えない', [await pickOf(page), await isSeen(page, 5), await inside(page, ({ route }) => route.shown().range), await page.evaluate(() => document.activeElement !== document.body)], ['区間2', true, { first: 1, last: 1 }, true]);

      const again = await lost();
      const turns = (name) => until(() => title(again).textContent().catch(() => null), name);
      await row(again, /^区間1（/).click();
      await link(again, '研究').click();
      await turns('区間の研究');
      await row(again, /^区間2（/).click();
      await link(again, '試験のルート').click(); // 戻った1件にも、いまの選びが、書き直される
      await turns('試験のルート');
      await until(() => again.evaluate(() => JSON.parse(sessionStorage.getItem('erd:spots') ?? '[]').at(-1)?.[1].kept?.['work.ownRoutes'].pick.first), 1);
      const loaded = again.waitForEvent('framenavigated');
      await button(again, 'もう一度').click();
      await loaded;
      isDown = false;
      await arrived(again);
      same('押しても、まだ届かなければ、ページを読み込み直す。選びは、残る', [await pickOf(again), await isSeen(again, 5)], ['区間2', true]);
    },

    async '作業の場所：地図を2つ並べる'(browser) {
      const page = await start(browser, ONE, { width: 1600, height: 900 });
      await row(page, /^区間1（/).click();
      await calm(page);
      await link(page, '研究').click();
      await shows(page, '区間の研究');
      const seen = await look(page);
      await button(page, '並べる').click();
      await page.waitForFunction(() => window.sampleFrom?.stage.shown().state === 'ready');
      await calm(page);
      const boards = page.locator('section[aria-labelledby]');
      same('板も地図も、2つ', [await boards.count(), await page.locator('[data-map]').count(), await overflow(page)], [2, 2, 0]);
      const now = await look(page);
      same('もとの地図は、狭くなった所に、同じ物を入れ直す。選びは、そのまま', [now.map, now.zoom <= seen.zoom, await isSeen(page, 0), await isSeen(page, 3), await pickOf(page)], [seen.map, true, true, true, '区間1']);
      await boards.last().getByRole('button', { name: /^区間2（/ }).click();
      same('選びは、別々', [await pickOf(page), await page.locator('[data-pick-from]').textContent(), await page.evaluate(() => window.sampleFrom.route.shown().range)], ['区間1', '区間2', { first: 1, last: 1 }]);
      await button(page, '1つに戻す').click();
      await until(() => page.locator('[data-map]').count(), 1);
      await calm(page);
      same('1つに戻すと、もとの1つが、横いっぱいに戻る', [(await box(page.locator('[data-map]'))).width, await pickOf(page), await look(page)], [1600, '区間1', seen]);
      same('エラーが無い', page.troubles, []);
    },

    async '作業の場所：板の無い画面でも、見ていた所を覚える'(browser) {
      const page = await start(browser, '/hunt/history');
      await until(async () => (await look(page))?.x, 100);
      await calm(page);
      same('覚えが無ければ、画面が決めた所から', await look(page), { map: '1', floor: null, x: 100, y: 200, zoom: -2 });
      await page.locator('[role=application]').focus();
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('+');
      await calm(page);
      const seen = await look(page);
      await page.getByRole('link', { name: '祈願へ' }).click();
      await until(() => pathOf(page), '/wishes');
      await page.goBack();
      await arrived(page);
      same('ほかの画面から戻ると、見ていた所', [seen.x !== 100, await look(page)], [true, seen]);
      await saved(page, 'small');
      await page.reload();
      await arrived(page);
      same('読み込み直しても', await look(page), seen);
      same('エラーが無い', page.troubles, []);
      if (engine() !== 'chromium') return;
      const phone = await start(browser, '/hunt/history', PHONE);
      const hint = phone.getByText('地図は、2本の指で動かせます');
      const shown = () => hint.evaluate((el) => el.hasAttribute('data-shown'));
      const { x, y } = await phone.locator('[data-map]').boundingBox();
      const finger = await touching(phone);
      same('ページの一部の地図：はじめは、動かし方を言わない', await shown(), false);
      await finger('touchStart', [[x + 100, y + 250]]);
      for (let by = 20; by <= 120; by += 20) await finger('touchMove', [[x + 100, y + 250 - by]]);
      await finger('touchEnd', []);
      same('1本の指で動かそうとすると、短く出て、消える', [await until(shown, true), await until(shown, false)], [true, false]);
    },

    async '作業の場所：出す印を覚える'(browser) {
      const page = await start(browser);
      const showOf = () => inside(page, ({ marks }) => marks.shown().show.enemies);
      await button(page, '地図に出す印').click();
      const menu = page.getByRole('dialog', { name: '地図に出す印' });
      await menu.waitFor();
      same('この場所で選べる印だけが並ぶ。はじめは、敵を出さない', [await menu.getByRole('button', { pressed: true }).or(menu.getByRole('button', { pressed: false })).count(), await showOf()], [4, false]);
      await menu.getByRole('button', { name: '公式マップの敵', exact: true }).click();
      same('押すと、出る', await until(showOf, true), true);
      await page.keyboard.press('Escape');
      await page.goto(`${new URL(page.url()).origin}/wishes`);
      await page.goto(`${new URL(page.url()).origin}${ONE}`);
      await arrived(page);
      same('ほかの画面へ行っても、タブのあいだ、覚えている', await showOf(), true);
    },

    async '作業の場所：キーだけ・字2倍・低い画面'(browser) {
      const page = await start(browser, ONE);
      await title(page).evaluate((el) => el.focus());
      const names = [];
      for (let i = 0; i < 60 && names.at(-1) !== '地図'; i++) {
        await page.keyboard.press(engine() === 'webkit' ? 'Alt+Tab' : 'Tab');
        names.push(await focused(page));
      }
      same('板の中を上から順に通って、地図へ', [names.indexOf('区間1（16体）') < names.indexOf('編集'), names.indexOf('編集') < names.indexOf('研究'), names.at(-1)], [true, true, '地図']);

      for (const [width, height] of [[1440, 900], [390, 844]]) {
        const big = await start(browser, ONE, { width, height });
        await big.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
        await calm(big);
        same(`字2倍（${width}）：横に、はみ出さない。流れる所が残る`, [await overflow(big), await panel(big).evaluate((el) => el.scrollWidth - el.clientWidth), (await box(pane(big))).height >= 40], [0, 0, true]);
        await link(big, '編集').scrollIntoViewIfNeeded();
        same(`字2倍（${width}）：主な操作まで、届く`, await link(big, '編集').evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }));
        await big.context().close();
      }
      const low = await start(browser, ONE, { width: 844, height: 390 });
      same('横に倒した電話：題と、流れる所と、操作が、板の中に入る', [await panel(low).locator('> div').evaluate((el) => el.scrollHeight - el.clientHeight), (await box(pane(low))).height >= 60], [0, true]);
    },
  };
}
