// ルートを、地図の上で直して保存する画面（src/screens/routes/edit.tsx。DK-0226〜DK-0230）の確かめ。look-frame.mjs が、ほかの確かめと一緒に走らせる。
//
// 画面・枠・移動・端末の保存は本物（見本の旗 look.routes）。地図の絵と印だけが、作り物。
import { calm, drawn, inside, look } from './look-map.mjs';
import { routeTools } from './look-routes.mjs';

const LIST = '/hunt/routes';
const ONE = `${LIST}/000000010001`;
const TOUCH = { hasTouch: true, isMobile: true };
const PHONE = { width: 390, height: 664, ...TOUCH };

export function routeEditChecks({ open, same, until, overflow }) {
  const { start, ready, again, pane, settled, shows, link, press, rows, legRow, pickOf, pathOf, focused, told, hitOf } = routeTools({ open, until });

  /** 地図の場所が、窓のどこか。 */
  const pointOf = (page, spot) =>
    inside(page, ({ stage }, { x, y }) => {
      const root = document.querySelector('[data-map]');
      const { left, top } = root.getBoundingClientRect();
      const hidden = (side) => parseFloat(root.style.getPropertyValue(`--map-${side}`)) || 0;
      const { box, zoom } = stage.look();
      return [left + hidden('left') + (x - box[0]) * 2 ** zoom, top + hidden('top') + (y - box[1]) * 2 ** zoom];
    }, spot);
  const hit = async (page, x, y, [right, down] = [0, 0]) => {
    const [a, b] = await pointOf(page, { x, y });
    await (page.isTouch ? page.touchscreen.tap(a + right, b + down) : page.mouse.click(a + right, b + down));
  };
  /** 消して、すぐ、そこを押す（押す所は、先に測る）。 */
  const eraseAndHit = async (page, x, y) => {
    const spot = await pointOf(page, { x, y });
    await page.keyboard.press('Delete');
    await page.mouse.click(...spot);
  };
  const see = async (page, x, y, zoom = 1) => { await inside(page, ({ stage }, to) => void stage.go(to), { spot: { x, y }, zoom }); await calm(page); };
  /** 地図に出ている点の並び：種類と数 @ 場所。 */
  const stops = (page) => inside(page, ({ route }) => route.shown().stops.map(({ kind, at, plannedCount }) => `${kind[0]}${plannedCount ?? ''}@${Math.round(at.x)},${Math.round(at.y)}`));
  const count = async (page) => (await stops(page)).length;
  const modeOf = (page) => inside(page, ({ route }) => route.shown().mode);
  const guide = (page) => page.locator('[data-map]').getByRole('region', { name: '地点を追加' });
  const guideSays = (page) => guide(page).getByRole('status').textContent();
  const undo = (page) => press(page, '元に戻す').first();
  /** 端末にある、直しかけ・版・ルートの数。 */
  const held = (page) => page.evaluate(async () => Promise.all(['routeDraft', 'routeVersion', 'route'].map(async (kind) => (await window.records.list(kind)).length)));
  const draftStops = (page) => page.evaluate(async () => (await window.records.list('routeDraft')).map((one) => one.stops.length));
  /** 1つだけある直しかけの、その地点の数。 */
  const draftCount = (page, at) => page.evaluate(async (at) => (await window.records.list('routeDraft'))[0]?.stops[at].plannedCount ?? null, at);
  const at = (n) => ({ kind: 'stop', at: n });
  const begin = async (page) => { await press(page, '地点を追加').click(); await until(() => modeOf(page), 'place'); await calm(page); };
  const finish = async (page) => { await press(page, '追加を終える').click(); await until(() => modeOf(page), 'edit'); await calm(page); };
  const touch = (page, isOn) => Object.assign(page, { isTouch: isOn });
  const MAIN = async () => { const { make, legs } = window.data; await make(1, 'メインルート', legs(4, 2)); };
  /** 直す画面を、じかに開く。 */
  const edit = async (browser, fill = MAIN, { path = `${ONE}/edit`, ...options } = {}) => {
    const page = touch(await start(browser, fill, options), options.hasTouch === true);
    await page.goto(new URL(path, page.url()).href);
    await ready(page);
    return page;
  };
  /** 見えている印のうち、その種類のもの。真ん中に近い順。 */
  const warps = (page) => inside(page, ({ marks }) => marks.inSight().map(({ id, x, y, place }) => ({ id, x, y, place })));
  const WHOLE = { kind: 'whole' };
  /** その中の、css の物の字。つないだ選び方のまま並びを読むと、Playwright の Firefox が、ページごと落ちる（DK-0089）。 */
  const textsIn = (box, css) => box.evaluate((el, css) => [...el.querySelectorAll(css)].map((one) => one.textContent), css);

  return {
    async 'ルートを直す：新しく作って、保存する'(browser) {
      for (const size of [{ width: 1280, height: 800 }, PHONE]) {
        const page = touch(await start(browser, null, size), size === PHONE);
        const name = (text) => `${size.width}：${text}`;
        await link(page, '地図で作る').click();
        await shows(page, '新しいルート');
        same(name('はじめから、置く形。まだ、何も残していない'), [await modeOf(page), await held(page), await press(page, '地点を追加').count()], ['place', [0, 0, 0], page.isTouch ? 0 : 1]);
        await see(page, 200, 3600, -1);
        same(name('ワープの印が見える所なら、何を押すかを言う'), await until(() => guideSays(page), 'ワープの印か、敵のいる所を押します'), 'ワープの印か、敵のいる所を押します');
        const [near] = await warps(page);
        await see(page, near.x, near.y + 60, -1); // 案内に隠れない所へ
        await hit(page, near.x, near.y);
        same(name('ワープの印を押すと、ワープ。名前は、そこの地名'), [await until(() => count(page), 1), await inside(page, ({ route }) => { const [{ kind, warp, name }] = route.shown().stops; return [kind, warp, name]; })], [1, ['warp', near.id, near.place || null]]);
        await settled(page);
        const from = await look(page);
        for (const [n, x, y] of [[2, -90, -60], [3, 120, -60], [4, 20, -165]]) {
          await hit(page, near.x + x, near.y + y);
          await until(() => count(page), n);
          await page.waitForTimeout(340);
        }
        same(name('続けて置いても、地図は動かない。どれも1体の敵地点で、さいごの1つを選んでいる'), [await look(page), (await stops(page)).slice(1).every((one) => one.startsWith('e1@')), await pickOf(page), await guideSays(page)], [from, true, at(3), '区間1の敵地点3のつぎに置きます']);
        same(name('直しかけは、置くたびに残り、住所は、その続きになる'), [await until(() => draftStops(page), [4]), /^\/hunt\/routes\/new\?draft=[0-9a-f]{12}$/.test(await pathOf(page))], [[4], true]);
        await finish(page);
        same(name('終えても、選んだ地点が、地図に見えている'), await until(async () => { const { x, y } = await inside(page, ({ route, work }) => route.shown().stops[work.shown().pick.at].at); const [, top] = await pointOf(page, { x, y }); const box = await page.locator('[data-map]').evaluate((el) => { const { top, bottom } = el.getBoundingClientRect(); return [top, bottom - (parseFloat(el.style.getPropertyValue('--map-bottom')) || 0)]; }); return top > box[0] && top < box[1]; }, true), true);
        await settled(page);
        await pane(page).getByRole('button', { name: '1体増やす' }).click();
        await until(async () => (await stops(page))[3].startsWith('e2@'), true);
        await pane(page).getByRole('textbox', { name: '予定の数' }).first().fill('１２');
        await page.keyboard.press('Enter');
        same(name('数は、行で足しても、打っても、地図と同じ'), await until(async () => (await stops(page)).map((one) => one.split('@')[0]), ['w', 'e12', 'e1', 'e2']), ['w', 'e12', 'e1', 'e2']);
        await press(page, size === PHONE ? '保存' : 'ルートを保存').click();
        const ask = page.getByRole('dialog', { name: 'ルートを保存' });
        await ask.getByRole('textbox').waitFor();
        same(name('名前を聞く。まだ、保存していない'), await held(page), [1, 0, 0]);
        await ask.getByRole('textbox').fill('はじめのルート');
        await ask.getByRole('button', { name: '保存', exact: true }).click();
        await shows(page, 'はじめのルート');
        same(name('保存すると、見る画面へ。直しかけは、残らない'), [await held(page), /^\/hunt\/routes\/[0-9a-f]{12}$/.test(await pathOf(page)), await told(page, '「はじめのルート」を保存しました'), await count(page), await modeOf(page)], [[0, 1, 1], true, true, 4, 'look']);
        await page.goBack();
        await shows(page, '自分のルート');
        same(name('戻ると、一覧'), [await pathOf(page), (await rows(page)).length], [LIST, 1]);
        same(name('エラーが無い'), page.troubles, []);
        await page.context().close();
      }
    },

    async 'ルートを直す：置き方'(browser) {
      const page = await edit(browser);
      same('開いただけでは、直しかけは、できない', [await modeOf(page), await pickOf(page), await held(page), await pathOf(page)], ['edit', WHOLE, [0, 1, 1], `${ONE}/edit`]);
      const was = await stops(page);
      await see(page, 300, 20, 1);
      await hit(page, 255, 140);
      await calm(page);
      same('直す形では、何も無い所を押しても、増えない', await stops(page), was);
      await begin(page);
      same('置く形に入ると、さいごの地点のつぎ。焦点は、地図の面', [await pickOf(page), await guideSays(page), await page.evaluate(() => document.activeElement.getAttribute('role'))], [at(11), '区間4の敵地点2のつぎに置きます', 'application']);
      // ルートの地点を押す：選ぶだけ。つぎに置く所が、そこになる。
      await see(page, 255, 40, 1);
      await hit(page, 240, 40);
      same('地点を押すと、選ぶだけ。途中に入ると言う', [await until(() => pickOf(page), at(4)), await until(() => guideSays(page), '途中：区間2の敵地点1のつぎに入ります'), await count(page)], [at(4), '途中：区間2の敵地点1のつぎに入ります', 12]);
      await hit(page, 240, 110);
      same('途中に入る', [await until(() => count(page), 13), (await stops(page))[5], await pickOf(page)], [13, 'e1@240,110', at(5)]);
      await page.waitForTimeout(340);
      await hit(page, 200, 0);
      same('ルートの中のワープを押すと、もう1度、そこへ飛ぶ', [await until(() => count(page), 14), (await stops(page))[6], await pickOf(page)], [14, 'w@200,0', at(6)]);
      await page.waitForTimeout(340);
      await hit(page, 200, 0);
      await drawn(page);
      await page.waitForTimeout(340);
      same('続けて同じワープを押しても、増えない', [await count(page), await pickOf(page)], [14, at(6)]);
      await press(page, '終わりへ').click();
      same('終わりへ', [await until(() => pickOf(page), at(13)), await guideSays(page)], [at(13), '区間5の敵地点2のつぎに置きます']);
      // 引っ張っても、つぎに置く所は、変わらない。
      await see(page, 255, 40, 1);
      const [x, y] = await pointOf(page, { x: 270, y: 40 });
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y + 60, { steps: 4 });
      await page.mouse.up();
      same('置く形で地点を引っ張ると、場所だけが変わる', [await until(async () => (await stops(page)).includes('e5@280,70'), true), await pickOf(page)], [true, at(13)]);
      // 引いた所。
      await see(page, 2000, 2000, -4);
      same('ワープの印が出ない引き方なら、そう言う', await until(() => guideSays(page), '地図を押すと、そこへ寄ります。寄ると、置けます'), '地図を押すと、そこへ寄ります。寄ると、置けます');
      const n = await count(page);
      await hit(page, 2400, 2400);
      await calm(page);
      same('引いた所では、寄るだけ', [await count(page), (await look(page)).zoom], [n, -1]);
      await see(page, 2000, 2000, -4);
      await page.locator('[data-map] [role=application]').focus();
      await page.keyboard.press('Enter');
      await calm(page);
      same('Enter でも、寄るだけ', [await count(page), (await look(page)).zoom], [n, -1]);
      // 板のほかの置き方。
      await see(page, 200, 3600, -1);
      await press(page, 'ほかの置き方').click();
      const ways = page.getByRole('dialog', { name: 'ほかの置き方' });
      await ways.waitFor();
      const near = await warps(page);
      const labels = await textsIn(ways, 'button');
      same('見えているワープが、近い順に、8つまで並ぶ', [labels.slice(0, 3), labels.length, new Set(labels).size], [['地図の真ん中に、敵地点', '地図の真ん中に、曲がり目', '次は、いちばん前に入れる'], 3 + Math.min(8, near.length), labels.length]);
      await ways.getByRole('button').nth(3).focus();
      same('選びかけたワープの印が、地図で目立つ', await until(() => inside(page, ({ marks }) => marks.shown().chosen), near[0].id), near[0].id);
      await page.keyboard.press('Enter');
      same('名前で選んで、ワープを置ける', [await until(() => count(page), n + 1), (await stops(page)).at(-1)], [n + 1, `w@${Math.round(near[0].x)},${Math.round(near[0].y)}`]);
      await until(() => ways.count(), 0);
      await settled(page);
      await eraseAndHit(page, near[1].x, near[1].y);
      await page.waitForTimeout(600);
      same('消した直後は、ワープの印の押しも、受けない', await count(page), n);
      await hit(page, near[1].x, near[1].y);
      same('少し待てば、受ける', await until(() => count(page), n + 1), n + 1);
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await until(() => count(page), n + 1);
      await page.locator('[data-map] [role=application]').focus();
      await page.keyboard.press('ArrowDown');
      await calm(page);
      await page.keyboard.press('Enter');
      const eye = await look(page);
      same('矢印で動かし、Enter で、真ん中に置ける', [await until(() => count(page), n + 2), (await stops(page)).at(-1)], [n + 2, `e1@${eye.x},${eye.y}`]);
      // いちばん前。
      await press(page, 'ほかの置き方').click();
      await ways.getByRole('button', { name: '次は、いちばん前に入れる' }).click();
      same('いちばん前に入れると選べる', [await until(() => guideSays(page), 'いちばん前に入ります'), await pickOf(page)], ['いちばん前に入ります', at(0)]);
      await until(() => ways.count(), 0);
      await settled(page);
      await page.locator('[data-map] [role=application]').focus();
      await page.keyboard.press('ArrowLeft');
      await calm(page);
      await page.keyboard.press('Enter');
      const head = await look(page);
      same('いちばん前に入り、次からは、そのつぎ', [await until(() => count(page), n + 3), (await stops(page))[0], await pickOf(page), await until(() => guideSays(page), '途中：区間1の敵地点1のつぎに入ります')], [n + 3, `e1@${head.x},${head.y}`, at(0), '途中：区間1の敵地点1のつぎに入ります']);
      await page.keyboard.press('Escape');
      same('Esc で終わる。焦点は、地図の面のまま', [await until(() => modeOf(page), 'edit'), await page.evaluate(() => document.activeElement.getAttribute('role')), await guide(page).count()], ['edit', 'application', 0]);
      await begin(page);
      await press(page, '追加を終える').focus();
      await page.keyboard.press('Enter');
      same('「追加を終える」をキーで押しても、焦点は、地図の面へ', [await until(() => modeOf(page), 'edit'), await page.evaluate(() => document.activeElement.getAttribute('role'))], ['edit', 'application']);
      same('置き方：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：線の上に足す'(browser) {
      const page = await edit(browser);
      await see(page, 255, 40, 2);
      await hit(page, 255, 40);
      const adder = page.getByRole('group', { name: '線のとちゅうに足す' });
      await adder.waitFor();
      same('線を押すと、その区間を選び、2つの操作が出る', [await pickOf(page), await count(page)], [{ kind: 'legs', first: 1, last: 1 }, 12]);
      await page.keyboard.press('Escape');
      same('Esc で、しまう', await until(() => adder.count(), 0), 0);
      await page.waitForTimeout(340);
      await hit(page, 255, 40);
      await adder.getByRole('button', { name: '敵地点を入れる' }).click();
      same('押した所に、敵地点が入る', [await until(() => count(page), 13), (await stops(page))[5], await pickOf(page), await until(() => adder.count(), 0)], [13, 'e1@255,40', at(5), 0]);
      await settled(page);
      await hit(page, 220, 20);
      await adder.getByRole('button', { name: '曲がり目を入れる' }).click();
      same('曲がり目も', [await until(() => count(page), 14), (await stops(page))[4], await pickOf(page)], [14, 'v@220,20', at(4)]);
      await settled(page);
      await press(page, /曲がり目を消す$/).first().click();
      same('曲がり目だけを、消せる', await until(() => count(page), 13), 13);
      await settled(page);
      // 地図の端。
      await see(page, 255, 40, 2);
      const box = await page.locator('[data-map] canvas').first().boundingBox();
      await inside(page, ({ stage }, to) => void stage.go(to), { spot: { x: 255 - (box.width / 2 - 190) / 4, y: 40 - (box.height / 2 - 12) / 4 }, zoom: 2 });
      await calm(page);
      await hit(page, 247, 40);
      await adder.waitFor();
      await calm(page);
      same('地図の端でも、はみ出さずに、押せる', await adder.getByRole('button').evaluateAll((all) => all.map((el) => { const r = el.getBoundingClientRect(); return [[r.left + 4, r.top + 4], [r.right - 4, r.bottom - 4]].every(([x, y]) => el.contains(document.elementFromPoint(x, y))); })), [true, true]);
      same('線の上に足す：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：消す・元に戻す・やり直す'(browser) {
      const page = await edit(browser);
      const was = await stops(page);
      await see(page, 255, 40, 1);
      await hit(page, 240, 40);
      await until(() => pickOf(page), at(4));
      same('まだ直していなければ、元に戻すも、やり直すも、薄い', await Promise.all(['元に戻す', 'やり直す'].map((name) => press(page, name).first().getAttribute('aria-disabled'))), ['true', 'true']);
      const eraser = page.locator('[data-map]').getByRole('button', { name: '区間2の敵地点1を消す' });
      await eraser.click();
      same('選んだ地点のそばの「消す」で、消える。前の地点を選ぶ', [await until(() => count(page), 11), await pickOf(page), await told(page, '区間2の敵地点1を消しました')], [11, at(3), true]);
      await page.locator('[data-notice]').getByRole('button', { name: '元に戻す' }).click();
      same('知らせの「元に戻す」で、消す前に戻る。そのときの選びにも', [await until(async () => JSON.stringify(await stops(page)) === JSON.stringify(was), true), await pickOf(page), await told(page, '「区間2の敵地点1を消す」を、元に戻しました')], [true, at(4), true]);
      same('元に戻して、はじめの形なら、保存は薄い', await press(page, '変更を保存').getAttribute('aria-disabled'), 'true');
      await press(page, 'やり直す').first().click();
      same('やり直す', await until(() => count(page), 11), 11);
      // 続けて、速く。
      await page.evaluate(() => { const back = document.querySelector('[data-pane]').closest('section').querySelector('[aria-label="元に戻す"]'); for (let i = 0; i < 5; i++) back.click(); });
      await page.evaluate(() => { const on = document.querySelector('[data-pane]').closest('section').querySelector('[aria-label="やり直す"]'); for (let i = 0; i < 5; i++) on.click(); });
      same('続けて速く押しても、段を、越えない', await until(() => count(page), 11), 11);
      // 消した、すぐあと。
      await settled(page);
      await until(() => pickOf(page), at(3));
      await see(page, 200, 40, 1);
      await eraseAndHit(page, 270, 40);
      await drawn(page);
      same('Delete で消える。消した直後の押しは、受けない', [await until(() => count(page), 10), await pickOf(page), await told(page, '区間2の「所2」を消しました。前後は、まっすぐつながります')], [10, at(2), true]);
      await settled(page);
      // 行から消す。
      await pane(page).getByRole('button', { name: /^区間1の敵地点2を消す$/ }).focus();
      await page.keyboard.press('Enter');
      same('行の「消す」。焦点は、選んだ行へ', [await until(() => count(page), 9), await until(async () => (await focused(page)).startsWith('区間1の敵地点1'), true)], [9, true]);
      // 地図の「消す」を、キーで。
      await settled(page);
      const erasing = page.locator('[data-map]').getByRole('button', { name: /を消す$/ });
      await erasing.focus();
      await page.keyboard.press('Enter');
      same('地図の「消す」をキーで押すと、焦点は、地図の面へ', [await until(() => count(page), 8), await page.evaluate(() => document.activeElement.getAttribute('role'))], [8, 'application']);
      await page.keyboard.press('Control+z');
      await until(() => count(page), 9);
      // 欄の中の Ctrl+Z・Delete は、字のもの。
      const field = pane(page).getByRole('textbox', { name: '予定の数' }).first();
      await field.click();
      await field.fill('77');
      await page.keyboard.press('Delete');
      await page.keyboard.press('Control+z');
      same('欄で打っているあいだの Delete と Ctrl+Z は、ルートを動かさない', await count(page), 9);
      await page.keyboard.press('Escape');
      await page.evaluate(() => document.activeElement.blur());
      for (let n = 0; n < 6; n++) await page.keyboard.press('Control+z');
      same('Ctrl+Z で、はじめまで戻る', await until(async () => JSON.stringify(await stops(page)) === JSON.stringify(was), true));
      await page.keyboard.press('Control+y');
      await page.keyboard.press('Control+Shift+z');
      same('Ctrl+Y と Ctrl+Shift+Z で、やり直せる', await until(() => count(page), 10), 10);
      // 引っ張っている途中で、元に戻す。
      await page.keyboard.press('Control+z');
      await page.keyboard.press('Control+z');
      await see(page, 255, 40, 1);
      const [x, y] = await pointOf(page, { x: 270, y: 40 });
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 20, y + 90, { steps: 4 });
      same('引っ張っているあいだは、「消す」を出さない', await until(() => page.locator('[data-map]').getByRole('button', { name: /を消す$/ }).count(), 0), 0);
      await page.keyboard.press('Control+Shift+z');
      await page.mouse.up();
      await drawn(page);
      same('引っ張っている途中で、やり直しても、離した所が、ほかの地点に当たらない', (await stops(page)).filter((one) => !was.includes(one)), []);
      // 消した直後は、地面・線・ワープの印の押しも、置く・足すにならない。少し待てば、受ける。
      await see(page, 200, 40, 1);
      await hit(page, 270, 40);
      await until(() => pickOf(page), at(4));
      await settled(page);
      const n = await count(page);
      await eraseAndHit(page, 250, 0);
      await until(() => count(page), n - 1);
      await drawn(page);
      same('消した直後に線を押しても、足す操作は出ない', await page.getByRole('group', { name: '線のとちゅうに足す' }).count(), 0);
      await begin(page);
      await eraseAndHit(page, 255, 130);
      await page.waitForTimeout(600);
      same('置いているあいだも、消した直後の押しは、受けない', await count(page), n - 2);
      await hit(page, 255, 130);
      same('少し待てば、置ける', await until(() => count(page), n - 1), n - 1);
      // 「消す」の2度押し：前の地点の「消す」が、同じ所に来ても。
      await finish(page);
      await settled(page);
      await page.evaluate(async () => { for (let n = 1; n < 3; n++) { document.querySelector('[data-map] [aria-label$="を消す"]').dispatchEvent(new MouseEvent('click', { bubbles: true, detail: n })); await new Promise((done) => setTimeout(done, 60)); } });
      same('「消す」を2度続けて押しても、消えるのは1つ', await count(page), n - 2);
      await settled(page);
      const was2 = await pickOf(page);
      await pane(page).getByRole('button', { name: /を消す$/ }).dblclick();
      await drawn(page);
      same('行の「消す」でも。2度めは、次の行にも当たらない', [await count(page), await pickOf(page)], [n - 3, at(was2.at - 1)]);
      // いちばん前を消して、置き直す。
      await settled(page);
      await pane(page).getByRole('button', { name: '区間1の敵地点1を消す' }).or(pane(page).getByRole('button', { name: /^区間1.*を消す$/ })).first().waitFor({ state: 'attached' });
      await hit(page, 0, 0);
      await until(() => pickOf(page), at(0));
      await settled(page);
      const [, second] = await stops(page);
      await page.keyboard.press('Delete');
      same('いちばん前を消すと、輪は、新しい1番めに', [await until(async () => (await stops(page))[0], second), await pickOf(page)], [second, at(0)]);
      await settled(page);
      await begin(page);
      same('次は、いちばん前に入ると言う', await guideSays(page), 'いちばん前に入ります');
      await hit(page, 30, 120);
      same('いちばん前に、置き直せる', [await until(async () => (await stops(page))[0], 'e1@30,120'), (await stops(page))[1], await pickOf(page)], ['e1@30,120', second, at(0)]);
      same('消す・元に戻す：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：数'(browser) {
      for (const size of [{ width: 1280, height: 800 }, PHONE]) {
        const page = await edit(browser, MAIN, size);
        const name = (text) => `${size.width}：${text}`;
        await see(page, 255, 40, 1.6);
        await hit(page, 240, 40);
        await until(() => pickOf(page), at(4));
        await settled(page);
        await hit(page, 240, 40, [45, 0]);
        same(name('地図の＋で、1体増える。行の数も、同じ'), [await until(async () => (await stops(page))[4], 'e6@240,40'), await until(() => pane(page).getByRole('textbox', { name: '予定の数' }).first().inputValue(), '6')], ['e6@240,40', '6']);
        for (let n = 0; n < 3; n++) await hit(page, 240, 40, [-45, 0]);
        same(name('地図の−を、続けて'), await until(async () => (await stops(page))[4], 'e3@240,40'), 'e3@240,40');
        await undo(page).click();
        same(name('続けた分は、1度で戻る'), await until(async () => ['e5@240,40', 'e6@240,40'].includes((await stops(page))[4]), true));
        const field = pane(page).getByRole('textbox', { name: '予定の数' }).first();
        const box = async (typed) => { await field.fill(typed); await field.blur(); return [(await stops(page))[4].split('@')[0], await field.inputValue()]; };
        same(name('打った数：全角・空・4桁・字'), [await box('１８'), await box(''), await box('1234'), await box('abc'), await box('0')], [['e18', '18'], ['e18', '18'], ['e999', '999'], ['e999', '999'], ['e0', '0']]);
        // 打つたびに、入る。
        await field.fill('7');
        same(name('打っているあいだも、地図と下書きに入る'), [await until(async () => (await stops(page))[4], 'e7@240,40'), await until(() => draftCount(page, 4), 7)], ['e7@240,40', 7]);
        await page.waitForTimeout(1600);
        await field.fill('78');
        await until(async () => (await stops(page))[4], 'e78@240,40');
        await page.keyboard.press('Escape');
        same(name('Esc で、打つ前の数へ'), [await until(async () => (await stops(page))[4], 'e0@240,40'), await field.inputValue()], ['e0@240,40', '0']);
        // 決めたあとも、欄に居る。続けて打つ・Ctrl+Z（字を戻すのは、ブラウザ）。
        await field.blur();
        await field.click();
        for (const typed of ['12', '15']) {
          await page.keyboard.type(typed);
          await page.keyboard.press('Enter');
        }
        same(name('Enter のあとに、続けて打つと、次の数に替わる'), await until(async () => (await stops(page))[4], 'e15@240,40'), 'e15@240,40');
        await page.keyboard.press('Control+z');
        await drawn(page);
        same(name('決めたあとに、欄の中で Ctrl+Z を押しても、欄と地図の数は、同じ'), (await stops(page))[4], `e${await field.inputValue()}@240,40`);
        await field.blur();
        // 打ちかけのまま、地図を押す。
        await field.fill('44');
        await hit(page, 270, 40);
        same(name('打ちかけのまま地図を押すと、打った分は、その地点に入り、選びは、押した所へ'), [await until(async () => (await stops(page))[4], 'e44@240,40'), await until(() => pickOf(page), at(5))], ['e44@240,40', at(5)]);
        // 押した先が、ほかの区間なら、打っていた行は、閉じる。
        await settled(page);
        await see(page, 350, 40, 0);
        await pane(page).getByRole('textbox', { name: '予定の数' }).nth(1).fill('33');
        await hit(page, 440, 40);
        same(name('ほかの区間の地点を押しても、打った分は、入る'), [await until(() => pickOf(page), at(7)), (await stops(page))[5]], [at(7), 'e33@270,40']);
        // 打ちかけのまま、読み込み直す・ブラウザの「戻る」。
        await settled(page);
        const last = pane(page).getByRole('textbox', { name: '予定の数' }).last();
        await last.fill('21');
        await until(() => draftCount(page, 8), 21);
        await again(page);
        same(name('打ちかけのまま読み込み直しても、残っている'), await until(async () => (await stops(page))[8].split('@')[0], 'e21'), 'e21');
        await pane(page).getByRole('textbox', { name: '予定の数' }).last().fill('22');
        await until(() => draftCount(page, 8), 22); // 書き終わる前に離れると、どの1手でも、失うことがある
        await page.goBack();
        await until(async () => (await pathOf(page)).includes('/edit'), false);
        await ready(page);
        same(name('打ちかけのまま、ブラウザで戻っても、残っている'), await until(() => draftCount(page, 8), 22), 22);
        same(name('数：エラーが無い'), page.troubles, []);
        await page.context().close();
      }
      // 指で、ワープのすぐ横を押す：その1押しが、前の場所（ワープの横）に出た −＋ にも当たらない。
      const thumb = await edit(browser, MAIN, PHONE);
      const before = await count(thumb);
      await begin(thumb); // ワープの印は、置くあいだだけ出る
      await see(thumb, 200, 3600, -1);
      await until(async () => (await warps(thumb)).length > 0, true);
      const [{ x, y }] = await warps(thumb);
      await see(thumb, x, y + 40, -1);
      const last = async (n) => (await stops(thumb)).slice(-n).map((one) => one.split('@')[0]);
      const placed = [];
      for (const right of [60, 44, 30, -30, -44, -60]) {
        await hit(thumb, x, y);
        await until(() => pickOf(thumb), at(before));
        await settled(thumb);
        await hit(thumb, x, y, [right, 0]);
        await until(() => pickOf(thumb), at(before + 1));
        await settled(thumb);
        placed.push(...(await last(2)));
        if (right === -60) break;
        for (let n = 0; n < 4 && (await count(thumb)) > before; n++) { await undo(thumb).click(); await settled(thumb); } // 数も替わっていたら、3手
      }
      same('指で、ワープの横に置いた地点は、どれも1体', placed, Array(6).fill(['w', 'e1']).flat());
      await finish(thumb);
      await inside(thumb, ({ work }, stop) => work.choose({ kind: 'stop', at: stop }, 'panel'), before); // 印は、いま出ている −＋ の下
      await until(() => pickOf(thumb), at(before));
      await settled(thumb);
      await see(thumb, x, y - 20, -1); // 上の道具と、下の板の、あいだ
      await hit(thumb, x, y, [-60, 0]);
      same('指で、選んだワープの横の地点を選ぶだけでは、数は替わらない', [await until(() => pickOf(thumb), at(before + 1)), await last(2)], [at(before + 1), ['w', 'e1']]);
      same('指で、ワープの横に置く：エラーが無い', thumb.troubles, []);
    },

    async 'ルートを直す：直しかけが、失われない'(browser) {
      const page = await edit(browser);
      await see(page, 255, 40, 1);
      await begin(page);
      await hit(page, 240, 150);
      await until(() => count(page), 13);
      const mine = await until(() => pathOf(page).then((path) => path.startsWith(`${ONE}/edit?draft=`)), true) && (await pathOf(page));
      const eye = async () => { const { map, x, y, zoom } = await look(page); return [map, Math.round(x), Math.round(y), zoom]; };
      const seen = [await pickOf(page), await eye()];
      await again(page);
      same('読み込み直しても、続きから。置く形は、終わっている', [await count(page), await modeOf(page), await pathOf(page), await held(page)], [13, 'edit', mine, [1, 1, 1]]);
      same('選んでいた地点も、見ていた所も、前のまま', [await pickOf(page), await eye()], seen);
      same('続きからは、元に戻す物が無い。保存は、できる', [await undo(page).getAttribute('aria-disabled'), await press(page, '変更を保存').getAttribute('aria-disabled')], ['true', 'false']);
      await page.goBack();
      await until(async () => (await pathOf(page)).includes('/edit'), false);
      await ready(page);
      await page.goForward();
      await until(async () => (await pathOf(page)).includes('/edit'), true);
      await ready(page);
      same('離れて戻っても、続きから', [await until(() => count(page), 13), await pathOf(page), await held(page)], [13, mine, [1, 1, 1]]);
      await link(page, 'ルート').click();
      await until(() => modeOf(page), 'look');
      await ready(page);
      same('見る画面では、いまのルートのまま。続きからへの入口がある', [await until(() => count(page), 12), await link(page, '続きから編集').getAttribute('href')], [12, mine]);
      await link(page, 'いまの形から編集').click();
      await until(() => modeOf(page), 'edit');
      await settled(page);
      same('いまの形からなら、いまのルートから。直しかけは、そのまま', [await count(page), await held(page)], [12, [1, 1, 1]]);

      // 端末に書けない。
      await page.evaluate(() => { const at = window.records; const real = at.together.bind(at); at.together = () => Promise.reject(new Error('書けない')); window.mend = () => { at.together = real; }; });
      await see(page, 255, 40, 1);
      await begin(page);
      await hit(page, 240, 150);
      await until(() => count(page), 13);
      const BAD = '直したことを、この端末に残せていません';
      same('残せなければ、そう言い続ける。画面の中身は、そのまま', [await told(page, BAD), await count(page), await pane(page).locator('..').getByText('直しかけを、残せていません').count()], [true, 13, 1]);
      await page.evaluate(() => window.mend());
      await page.locator('[data-notice]').getByRole('button', { name: 'もう一度' }).click();
      same('もう一度で、残る。知らせは下がる', [await until(() => draftStops(page).then((all) => all.sort()), [13, 13]), await until(() => page.locator('[data-notice]:not([data-leaving])').getByText(BAD).count(), 0)], [[13, 13], 0]);

      // 捨てる。
      await finish(page);
      await press(page, 'このルートの操作').click();
      await settled(page);
      await page.getByRole('dialog').getByRole('button', { name: '直しかけを捨てる' }).click();
      await shows(page, 'メインルート');
      same('捨てると、見る画面へ。ほかの直しかけは、残る', [await modeOf(page), await held(page), await told(page, '直しかけを捨てました')], ['look', [1, 1, 1], true]);
      await page.locator('[data-notice]').getByRole('button', { name: '元に戻す' }).click();
      same('捨てたものを、戻せる', [await until(() => draftStops(page), [13, 13]), await told(page, '直しかけを戻しました')], [[13, 13], true]);
      await until(async () => (await link(page, '続きから編集').getAttribute('href')) !== mine, true); // 新しいほうの番号に替わる
      await settled(page);
      await link(page, '続きから編集').click();
      await until(() => modeOf(page), 'edit');
      same('戻したものから、続けられる', await until(() => count(page), 13), 13);
      // 無くなった直しかけの住所。
      await page.goto(new URL(mine.replace(/draft=.*/, 'draft=0123456789ab'), page.url()).href);
      await ready(page);
      same('無い直しかけなら、そう言い、いまの形から始められる', [await until(async () => (await pane(page).textContent()).startsWith('この直しかけは、もうありません'), true), await link(page, 'いまの形から編集').getAttribute('href')], [true, `${ONE}/edit`]);
      await link(page, 'いまの形から編集').click();
      await until(() => modeOf(page), 'edit');
      same('始められる', await until(() => count(page), 12), 12);
      same('失わない：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：保存の前に聞くこと'(browser) {
      const page = await edit(browser);
      /** 保存しても選びは残るので、選んであれば、押さない（もう1度押すと、区間になる）。 */
      const change = async () => { await see(page, 255, 40, 1); if ((await pickOf(page)).at !== 4) await hit(page, 240, 40); await until(() => pickOf(page), at(4)); await settled(page); const was = (await stops(page))[4]; await hit(page, 240, 40, [45, 0]); await until(async () => (await stops(page))[4] !== was, true); };
      const dialog = (name) => page.getByRole('dialog', { name });
      /** ほかの端末の保存が、届いた。 */
      const other = (n, count) => page.evaluate(async ([n, count]) => { const { uuid, legs, START } = window.data; const row = await window.records.get('route', uuid(1, 1)); await window.records.put('routeVersion', { id: uuid(1, n), route: uuid(1, 1), parent: uuid(1, 2), createdAt: START + n * 60_000, stops: legs(count, 2) }); await window.records.put('route', { ...row, currentVersion: uuid(1, n) }); }, [n, count]);
      await press(page, '変更を保存').click({ force: true });
      same('変えていなければ、訳を言うだけ', [await told(page, 'まだ、変えた所がありません'), await pathOf(page), await page.getByRole('dialog').count()], [true, `${ONE}/edit`, 0]);
      await press(page, '変更を保存').click({ force: true });
      await drawn(page);
      same('もう1度押しても、同じ知らせを重ねない', await page.locator('[data-notice]:not([data-leaving])').getByText('まだ、変えた所がありません').count(), 1);
      await change();
      await other(3, 6);
      same('開いているあいだに、ほかで替わっても、画面は、そのまま', await count(page), 12);
      await press(page, '変更を保存').click();
      const MOVED = 'ほかの所で、先に変わっています';
      await dialog(MOVED).waitFor();
      same('上に書かず、両方の大きさを並べて、聞く', [await textsIn(dialog(MOVED), 'dd').then((all) => all.map((one) => one.replace(/\d+月.*/, ''))), await textsIn(dialog(MOVED), 'button').then((all) => all.filter(Boolean)), (await held(page))[1]], [['6区間・予定60体', '4区間・予定41体'], ['続けて直す', '別のルートとして残す', 'この内容に替える'], 2]);
      await dialog(MOVED).getByRole('button', { name: '続けて直す' }).click();
      await until(() => page.getByRole('dialog').count(), 0);
      same('続けて直すと、ほかで変わった線が、細く重なる', [await until(() => inside(page, ({ route }) => route.shown().others.length), 1), await focused(page)], [1, '変更を保存']);
      // 替える途中で、もう1度、ほかで替わる。
      await press(page, '変更を保存').click();
      await dialog(MOVED).waitFor();
      await settled(page);
      await other(4, 7);
      await dialog(MOVED).getByRole('button', { name: 'この内容に替える' }).click();
      same('見せた形から、さらに替わっていたら、もう1度、聞く', await until(() => dialog(MOVED).getByRole('definition').first().textContent().then((one) => one.replace(/\d+月.*/, '')), '7区間・予定70体'), '7区間・予定70体');
      await settled(page);
      await dialog(MOVED).getByRole('button', { name: 'この内容に替える' }).click();
      await shows(page, 'メインルート');
      same('替えると、見る画面へ。前の形も、残っている', [await until(() => modeOf(page), 'look'), await held(page), await until(() => count(page), 12)], ['look', [0, 4, 1], 12]);

      // 別のルートとして。
      await link(page, '編集').click();
      await until(() => modeOf(page), 'edit');
      await change();
      await other(5, 2);
      await press(page, '変更を保存').click();
      await dialog(MOVED).getByRole('button', { name: '別のルートとして残す' }).click();
      const COPY = '別のルートとして残す';
      await dialog(COPY).waitFor();
      const field = dialog(COPY).getByRole('textbox');
      same('名前は、もとの名前から。同じ名前があると、言う', [await until(() => page.getByRole('dialog').count(), 1), await field.inputValue(), await until(() => dialog(COPY).getByText('同じ名前のルートが、ほかにもあります').count(), 1)], [1, 'メインルート', 1]);
      await field.fill('あ'.repeat(81));
      await dialog(COPY).getByRole('button', { name: '保存', exact: true }).click();
      same('長すぎる名前は、そう言って、欄へ戻す', [await field.getAttribute('aria-invalid'), await page.evaluate(() => document.activeElement.tagName), (await held(page))[2]], ['true', 'INPUT', 1]);
      await field.fill('別の回り方');
      await field.press('Enter');
      await shows(page, '別の回り方');
      same('別のルートになり、もとのルートは、そのまま', [await held(page), await count(page), await page.evaluate(async () => (await window.records.get('route', window.data.uuid(1, 1))).currentVersion === window.data.uuid(1, 5))], [[0, 6, 2], 12, true]);

      // 消されていた。
      await link(page, '編集').click();
      await until(() => modeOf(page), 'edit');
      await change();
      await page.evaluate(async () => { for (const { id, name } of await window.records.list('route')) if (name === '別の回り方') await window.records.remove('route', id); });
      await drawn(page);
      same('開いているあいだに消されても、画面は、そのまま', [await count(page), await modeOf(page)], [12, 'edit']);
      await press(page, '変更を保存').click();
      await dialog('このルートは、消されています').getByRole('button', { name: '別のルートとして残す' }).click();
      await dialog(COPY).getByRole('button', { name: '保存', exact: true }).click();
      await until(() => modeOf(page), 'look');
      await shows(page, '別の回り方');
      same('消されていても、別のルートとして、残せる', (await held(page)).slice(0, 1).concat((await held(page))[2]), [0, 2]);

      // 保存が、書けない。
      const view = await pathOf(page);
      await link(page, '編集').click();
      await until(() => modeOf(page), 'edit');
      await change();
      await page.evaluate(() => { const at = window.records; const real = at.together.bind(at); at.together = () => Promise.reject(new Error('書けない')); window.mend = () => { at.together = real; }; });
      const before = await held(page);
      await press(page, '変更を保存').click();
      same('保存できなければ、そう言って、とどまる', [await told(page, '保存できませんでした。もう一度、押してください。'), await modeOf(page), await held(page)], [true, 'edit', before]);
      await page.evaluate(() => window.mend());
      await settled(page);
      const seen = [await pickOf(page), await look(page)];
      await press(page, '変更を保存').dblclick();
      await until(() => modeOf(page), 'look');
      await drawn(page);
      same('保存しても、選んでいた地点と、見ていた所は、そのまま', [await pickOf(page), await look(page), seen[0]], [...seen, at(4)]);
      await settled(page);
      same('2度続けて押しても、1度だけ保存し、見る画面へ。失敗の知らせは、下がる', [(await held(page))[1], await pathOf(page), await until(() => page.locator('[data-notice]:not([data-leaving])').getByText('保存できませんでした').count(), 0)], [before[1] + 1, view, 0]);
      same('保存の前に聞く：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：2つのタブ・書けないまま離れる・すぐ読み込み直す'(browser) {
      const page = await edit(browser);
      const two = await page.context().newPage();
      await two.goto(page.url());
      await ready(two);
      const put = async (at, y) => { await see(at, 255, 40, 1); await begin(at); await hit(at, 240, y); await until(() => count(at), 13); };
      await put(page, 150);
      await until(() => new URL(page.url()).search !== '', true);
      const mine = new URL(page.url()).search;
      await two.goto(page.url());
      await ready(two);
      same('同じ直しかけを、2つめのタブでも開ける', await count(two), 13);
      await see(two, 255, 40, 1);
      await begin(two);
      await hit(two, 300, 150);
      same('先に直したタブの分が、残る', [await until(() => count(two), 14), await until(() => draftStops(two), [14])], [14, [14]]);
      await hit(page, 300, 90);
      same('あとから直したタブは、別の直しかけに分けて、そう言う。住所も、自分のほうに', [await told(page, 'ほかのタブか端末でも直しているので、この画面の分は、別の直しかけに分けました'), await until(() => draftStops(page).then((all) => all.sort()), [14, 14]), await until(async () => new URL(page.url()).search !== mine, true), new URL(two.url()).search === mine], [true, [14, 14], true, true]);
      await two.close();

      // 置いて、すぐ読み込み直す。
      await hit(page, 300, 150);
      await again(page);
      same('置いて、すぐ読み込み直しても、残っている', await until(() => count(page), 15), 15);

      // 書けないまま、離れようとする。
      await page.evaluate(() => { window.records.together = () => Promise.reject(new Error('書けない')); });
      await see(page, 255, 40, 1);
      await hit(page, 240, 40);
      await until(() => pickOf(page), at(4));
      await page.keyboard.press('Delete');
      await told(page, '直したことを、この端末に残せていません');
      await link(page, 'ルート').click();
      const stay = page.getByRole('alertdialog').or(page.getByRole('dialog')).first();
      await stay.waitFor();
      same('離れる前に、聞く', [(await pathOf(page)).startsWith(`${ONE}/edit`), await count(page)], [true, 14]);
      same('2つのタブ・書けない：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：点が、いちばん多いとき・地図と階をまたぐとき'(browser) {
      const page = await edit(browser, async () => {
        const { make, legs, warp, enemy } = window.data;
        await make(1, 'メインルート', legs(400, 4).slice(0, 1999));
        await make(2, '2つの地図', [warp('北', 0, 0, '2'), enemy(3, null, 60, 40, '2'), warp('深い所', 0, 0), enemy(7, null, -60, 200, '1', '11')]);
      });
      await begin(page);
      await see(page, 255, 110, 1);
      await hit(page, 255, 110);
      same('2,000か所めまで、置ける', await until(() => count(page), 2000), 2000);
      await page.waitForTimeout(340);
      await hit(page, 255, 150);
      same('それより多くは、置けない。訳を言う', [await until(() => guide(page).getByText('地点は、2,000か所までです').count(), 1), await count(page)], [1, 2000]);
      await page.keyboard.press('Control+z');
      same('戻せる', await until(() => count(page), 1999), 1999);

      await page.goto(new URL(`${LIST}/000000020001/edit`, page.url()).href);
      await ready(page);
      await legRow(page, 2).click();
      await calm(page);
      await pane(page).getByRole('button', { name: /^区間2の敵地点1/ }).first().click();
      await calm(page);
      same('ほかの地図の地点を選ぶと、そこへ移る', [(await look(page)).map, (await look(page)).floor], ['1', '11']);
      await settled(page);
      await begin(page);
      await hit(page, -20, 260);
      same('いま見ている地図と階に、置く', await until(() => inside(page, ({ route }) => route.shown().stops.slice(4).map(({ at }) => [at.map, at.floor])), [['1', '11']]), [['1', '11']]);
      await finish(page);
      await page.getByRole('combobox').first().selectOption({ index: 1 });
      await calm(page);
      await settled(page);
      same('ほかの地図を見ているあいだは、選んだ地点の「消す」を出さない', await page.locator('[data-map]').getByRole('button', { name: /を消す$/ }).count(), 0);
      await undo(page).click();
      same('ほかの地図を見ているときに元に戻しても、変わった所へ移る', [await until(() => count(page), 4), await until(async () => (await look(page)).map, '1')], [4, '1']);
      same('多い・またぐ：エラーが無い', page.troubles, []);
    },

    async 'ルートを直す：どの大きさでも'(browser) {
      const LONG = async () => { const { make, legs } = window.data; await make(1, 'ABCDEFGHIJ'.repeat(8), legs(6, 3)); };
      /** 窓に入れて、真ん中を押せるか。 */
      const reach = async (at) => { await at.scrollIntoViewIfNeeded(); return hitOf(at); };
      const SIZES = [
        { width: 1280, height: 800 },
        { width: 1000, height: 700, look: { ai: 'on' } },
        { ...PHONE, look: { ai: 'on' } },
        { width: 375, height: 553, ...TOUCH },
        { width: 360, height: 640, ...TOUCH },
        { width: 844, height: 390, ...TOUCH },
        { width: 320, height: 568, ...TOUCH },
        { width: 390, height: 844, size: 32 },
        { width: 1280, height: 800, size: 32 },
        { width: 390, height: 844, forcedColors: 'active', reducedMotion: 'reduce' },
      ];
      for (const { size = 16, ...given } of SIZES) {
        const { width, height } = given;
        const page = await edit(browser, LONG, { ...given, before: (page, context) => context.addInitScript((to) => { addEventListener('DOMContentLoaded', () => { document.documentElement.style.fontSize = `${to}px`; }); }, size) });
        const name = (text) => `${width}×${height}・字 ${size}${given.forcedColors ? '・色を替える' : ''}：${text}`;
        await see(page, 255, 40, 1);
        await pane(page).getByRole('button', { name: /^区間2/ }).click();
        await calm(page);
        await pane(page).getByRole('button', { name: /^区間2の敵地点1/ }).first().click();
        await calm(page);
        await settled(page);
        const save = page.getByRole('button', { name: /^(変更を)?保存$/ });
        same(name('はみ出さない。板の操作を、どれも押せる'), [await overflow(page), await reach(save), await reach(press(page, '地点を追加')), await reach(press(page, 'このルートの操作')), await reach(pane(page).getByRole('button', { name: '1体増やす' })), await reach(pane(page).getByRole('button', { name: '区間2の敵地点1を消す' }))], [0, true, true, true, true, true]);
        await page.locator('[data-map]').evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
        await calm(page);
        const eraser = page.locator('[data-map]').getByRole('button', { name: '区間2の敵地点1を消す' });
        same(name('地図の「消す」も、押せる'), await until(() => hitOf(eraser), true));
        // 選んだ地点が、見えている所の、下の端にあるとき。
        const box = await inside(page, ({ stage }) => stage.look().box);
        await see(page, 255, 40 - (box[3] - box[1]) / 2 + 6, 1);
        same(name('下の端の地点でも、「消す」が押せる'), await until(() => hitOf(eraser), true));
        await see(page, 255, 40, 1);
        if (given.hasTouch) same(name('指で押す所は、44px ある'), await page.evaluate(() => [...document.querySelectorAll('section[aria-labelledby] button, [data-map] button')].filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.height < 32 || (r.height < 44 && parseFloat(getComputedStyle(el, '::after').height || 0) < 44)); }).map((el) => el.getAttribute('aria-label') ?? el.textContent)), []);
        await page.evaluate(() => scrollTo(0, 0));
        await begin(page);
        await settled(page);
        const board = await guide(page).evaluate((el) => { const r = el.getBoundingClientRect(); return [r.left >= 0, r.right <= innerWidth, r.bottom <= innerHeight, r.top >= 0]; });
        same(name('置く形の案内が、窓の中に、全部見える'), [board, await Promise.all(['追加を終える', 'ほかの置き方'].map((one) => hitOf(press(page, one)))), await overflow(page)], [[true, true, true, true], [true, true], 0]);
        // 階の切り替えが出る所。途中に置くので、案内の操作も、いちばん多い。
        await see(page, 240, 40, -0.5);
        const floors = page.locator('[data-map]').getByRole('region', { name: '階' });
        await until(() => floors.count(), 1);
        const top = floors.getByRole('radio', { name: 'B3' });
        same(name('階の切り替えが出ても、案内の操作を、どれも押せる'), await Promise.all([press(page, '追加を終える'), press(page, 'ほかの置き方'), press(page, '終わりへ')].map(hitOf)), [true, true, true]);
        const [over, under] = [await floors.boundingBox(), await guide(page).boundingBox()];
        if (size < 32) same(name('案内と、階の切り替えが、重ならない'), [over.y + over.height <= under.y || over.x >= under.x + under.width || over.x + over.width <= under.x, await hitOf(top.locator('..'))], [true, true]);
        same(name('エラーが無い'), page.troubles, []);
        await page.context().close();
      }
    },
  };
}
