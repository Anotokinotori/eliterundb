// 地図の土台（src/map/）の、見本の画面（sample/map.tsx）での確かめ（DK-0174〜DK-0177）。look.mjs が、ほかの確かめと一緒に走らせる。
//
// 絵は、その場で作った模様。本物の地図での見た目と、動きの重さは、ここでは見ない（いつ、どう見たかは、記録に書く）。

const FIELD = '[role=application]';
const PC = [900, 500];
/** 画面の中の台（window.sampleMap）を使う。 */
export const inside = (page, act, arg) => page.evaluate(`(${act})(window.sampleMap, ${JSON.stringify(arg) ?? 'undefined'})`);
/** いま見ている所（丸めたもの）。 */
export const look = (page) =>
  inside(page, ({ stage }) => {
    const seen = stage.look();
    return seen === null ? null : { map: seen.map, floor: seen.floor, x: Math.round(seen.x), y: Math.round(seen.y), zoom: Math.round(seen.zoom * 100) / 100 };
  });
const zoomOf = async (page) => (await look(page)).zoom;
/** 見ている所と、さいごに描いた所（丸めない）。先に `watchPaint` を呼んでおく。 */
const eyeOf = (page) => inside(page, ({ stage }) => (({ x, y, zoom }) => [x, y, zoom])(stage.look()));
const paintOf = (page) => page.evaluate(() => [window.painted.x, window.painted.y, window.painted.zoom]);
const watchPaint = (page) => inside(page, ({ stage }) => void stage.add({ order: 99, draw: (_, { view }) => (window.painted = view) }));
/** ブラウザの窓の点の下にある、ゲームの場所。板に隠れる分は、CSS の変数から読む。 */
const under = (page, [x, y]) =>
  inside(page, ({ stage }, [px, py]) => {
    const root = document.querySelector('[data-map]');
    const { left, top } = root.getBoundingClientRect();
    const hidden = (side) => parseFloat(root.style.getPropertyValue(`--map-${side}`)) || 0;
    const { box, zoom } = stage.look();
    return { x: box[0] + (px - left - hidden('left')) / 2 ** zoom, y: box[1] + (py - top - hidden('top')) / 2 ** zoom, scale: 2 ** zoom };
  }, [x, y]);
/** 前に点の下にあった場所が、いまの点から、何 px ずれているか。 */
const slip = async (page, before, point) => {
  const now = await under(page, point);
  return Math.round(Math.hypot(now.x - before.x, now.y - before.y) * now.scale);
};
const stateOf = (page) => page.locator('[data-map]').getAttribute('data-map');
/** 動き（ページの送りも）が止まり、頼んだ絵が届いて、描き終わるまで待つ。描いたこまで数える（時計だけで数えると、重い機械では、次のこまを描く前に、止まったと思う）。 */
export const calm = (page) =>
  inside(page, async ({ stage, maps }) => {
    const end = Date.now() + 60_000;
    for (let same = 0, last = ''; same < 15; ) {
      if (Date.now() > end) throw new Error('1分たっても、止まりません');
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
      const next = JSON.stringify([stage.look(), maps.asked?.length, scrollY]);
      same = next === last && !(maps.flying > 0) ? same + 1 : 0;
      last = next;
    }
  });
/** 送った操作が、画面に届いて、描かれるまで待つ（指の動きは、こまごとに、まとめて届く）。 */
export const drawn = (page) => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done)))));
/** 地図の面の、その点の色。 */
export const colorAt = (page, [x, y]) =>
  page.evaluate(([px, py]) => {
    const canvas = document.querySelector('canvas');
    const ratio = canvas.width / canvas.clientWidth;
    return [...canvas.getContext('2d').getImageData(px * ratio, py * ratio, 1, 1).data].slice(0, 3);
  }, [x, y]);

/** 指（Chromium の道具で）。`fingers`：いま触っている点の並び。 */
export const touching = async (page) => {
  const tool = await page.context().newCDPSession(page);
  return (type, fingers) => tool.send('Input.dispatchTouchEvent', { type, touchPoints: fingers.map(([x, y], id) => ({ x, y, id })) });
};
export const PHONE = { width: 390, height: 844, hasTouch: true, isMobile: true, deviceScaleFactor: 3 };

export function mapChecks({ same, until, open, engine, HOME }) {
  const start = async (browser, query = '', options = {}) => {
    const page = await open(browser, { url: `${HOME}?map${query}`, ...options });
    await until(() => stateOf(page), 'ready');
    await calm(page);
    return page;
  };
  return {
    async '地図：引っ張る・車輪・押す'(browser) {
      const page = await start(browser);
      await inside(page, ({ stage }) => {
        window.presses = [];
        stage.onPress(({ hit, spot }) => window.presses.push(hit === null ? [Math.round(spot.x), Math.round(spot.y)] : hit.what));
        stage.go({ spot: { x: 2000, y: 2500 }, zoom: -1 });
      });
      await calm(page);
      const presses = () => page.evaluate(() => window.presses);
      const { mouse } = page;
      // 引っ張る：指した場所が、ずれない。窓の外で離しても、そこで終わる。
      const grabbed = await under(page, PC);
      await mouse.move(...PC);
      await mouse.down();
      await mouse.move(700, 420, { steps: 8 });
      await drawn(page);
      same('引っ張っているあいだ、指した場所が、ずれない', (await slip(page, grabbed, [700, 420])) <= 5);
      await mouse.move(1400, 130, { steps: 4 });
      await drawn(page);
      same('道具の上まで引っ張っても、離れない', (await slip(page, grabbed, [1400, 130])) <= 5);
      await mouse.move(700, 420, { steps: 4 });
      same('引っ張っているあいだ、つかんだ形', await page.locator('canvas').first().evaluate((el) => el.style.cursor), 'grabbing');
      await page.waitForTimeout(150);
      await mouse.move(700, -80);
      await page.waitForTimeout(150);
      await mouse.up();
      await calm(page);
      const after = await look(page);
      await mouse.move(300, 300, { steps: 3 });
      same('窓の外で離したあとは、動かしても、付いてこない', await look(page), after);
      same('引っ張ったのは、押したことにしない', await presses(), []);
      same('引っ張っても、字を選ばない', await page.evaluate(() => String(getSelection())), '');
      // 引っ張りながら右も押し、左だけを離す（右だけを先に押したあとだと、WebKit は、離したことを、別の形で知らせる）。
      await mouse.move(...PC);
      await mouse.down();
      await mouse.move(840, 460, { steps: 4 });
      await drawn(page);
      await mouse.down({ button: 'right' });
      await drawn(page);
      await mouse.up();
      await drawn(page);
      const freed = await look(page);
      await mouse.move(500, 300, { steps: 4 });
      await calm(page);
      same('引っ張れて、左を離せば、右を押したままでも、付いてこない', [await look(page), freed.x > after.x], [freed, true]);
      await mouse.up({ button: 'right' });
      await calm(page);
      // 右のボタンでは、動かない。
      await mouse.move(...PC);
      await mouse.down({ button: 'right' });
      await mouse.move(600, 300, { steps: 3 });
      await mouse.up({ button: 'right' });
      same('右のボタンでは、動かない', await look(page), freed);
      await page.keyboard.press('Escape');
      // 引っ張っている途中で、地図が替わる。
      await mouse.move(...PC);
      await mouse.down();
      await mouse.move(840, 460, { steps: 4 });
      await inside(page, ({ stage }) => stage.show('2', { spot: { x: 500, y: 700 }, zoom: -1 }));
      await calm(page);
      const other = await look(page);
      await mouse.move(500, 300, { steps: 4 });
      await calm(page);
      same('引っ張っている途中で替わった地図は、前の手に、付いてこない', [await look(page), other.map], [other, '2']);
      await mouse.up();
      await inside(page, ({ stage }) => stage.show('1'));
      await calm(page);
      same('前の地図へ、戻れる', (await look(page)).map, '1');
      // 車輪：指した場所を中心に寄る。
      await mouse.move(...PC);
      const aimed = await under(page, PC);
      await mouse.wheel(0, -200);
      await calm(page);
      same('車輪で寄る', (await zoomOf(page)) > after.zoom + 0.4);
      same('車輪で寄っても、指した場所が、ずれない', (await slip(page, aimed, PC)) <= 1);
      // 押す：場所と、層の物。
      const spot = await under(page, PC);
      await mouse.click(...PC);
      same('地面を押すと、すぐに、ゲームの座標が届く', await until(presses, [[Math.round(spot.x), Math.round(spot.y)]]), [[Math.round(spot.x), Math.round(spot.y)]]);
      await page.waitForTimeout(600);
      const before = await zoomOf(page);
      await mouse.dblclick(...PC);
      await calm(page);
      same('2度押すと、1段寄る', Math.abs((await zoomOf(page)) - Math.min(2, before + 1)) < 0.02);
      same('2度押しの2回めは、押したと知らせない', (await presses()).length, 2);
      same('2度押しても、押した場所が、ずれない', (await slip(page, spot, PC)) <= 1);
      await inside(page, ({ stage }) => stage.go({ spot: { x: -400, y: -200 }, zoom: 0 }));
      await calm(page);
      await mouse.move(720, 450);
      same('押せる物の上では、指の形', await until(() => page.locator('canvas').first().evaluate((el) => el.style.cursor), 'pointer'), 'pointer');
      await mouse.click(720, 450);
      same('層の物を押すと、その物が届く', (await until(async () => (await presses()).at(-1), 0)), 0);
      await page.waitForTimeout(600);
      await mouse.dblclick(720, 450);
      await calm(page);
      same('層の物は、2度押しても、寄らない', await zoomOf(page), 0);
      same('エラーが無い', page.troubles, []);
    },

    async '地図：板と、画面の描き直し'(browser) {
      const page = await start(browser);
      await inside(page, ({ stage }) => stage.go({ spot: { x: 700, y: 900 }, zoom: -1 }));
      await calm(page);
      const seen = await look(page);
      const pinAt = async () => {
        const { x } = await page.getByTestId('pin').boundingBox();
        return Math.round(x);
      };
      const wide = await pinAt();
      await page.evaluate(() => Object.assign(window, { canvas: document.querySelector('canvas'), asked: window.sampleMap.maps.asked.length }));
      await page.getByTestId('toggle').click();
      await calm(page);
      same('板が開いても、見ていた所が、見える所の真ん中に残る', await look(page), seen);
      // 板は、左の 12px から 340px。真ん中は、その半分だけ右へ。
      same('留めた部品も、地図と一緒に動く', (await pinAt()) - wide, 176);
      same('地図の真ん中の点に、見ていた所がある', await slip(page, seen, [(1440 + 352) / 2, 450]), 0);
      const { mouse } = page;
      await mouse.move(150, 500);
      await mouse.wheel(0, 300);
      await until(() => page.getByTestId('board').locator('section').evaluate((el) => el.scrollTop > 0), true);
      await mouse.down();
      await mouse.move(260, 560, { steps: 4 });
      await mouse.up();
      await mouse.dblclick(200, 700);
      await calm(page);
      same('板の上の、車輪・引っ張る・2度押しは、地図に届かない', await look(page), seen);
      await page.getByTestId('toggle').click();
      await inside(page, ({ again }) => again());
      await page.getByText('原点 1').waitFor();
      await calm(page);
      same('板を閉じると、元の所', [await look(page), await pinAt()], [seen, wide + 0]);
      same('画面を描き直しても、描く面は、同じ物', await page.evaluate(() => document.querySelector('canvas') === window.canvas));
      same('エラーが無い', page.troubles, []);
    },

    async '地図：ページの一部'(browser) {
      const page = await start(browser, '&page');
      const box = await page.getByTestId('box').boundingBox();
      const point = [box.x + 200, box.y + 200];
      await page.mouse.move(...point);
      const seen = await look(page);
      await page.mouse.wheel(0, 120);
      same('ただの車輪は、ページを送る', await until(() => page.evaluate(() => scrollY > 0), true));
      await calm(page);
      same('そのとき、地図は動かない', await look(page), seen);
      const ratio = await page.evaluate(() => devicePixelRatio);
      const scrolled = await page.evaluate(() => scrollY);
      await page.keyboard.down('Control');
      await page.mouse.wheel(0, -100);
      await page.keyboard.up('Control');
      await calm(page);
      same('Ctrl＋車輪は、地図に寄る', (await zoomOf(page)) > seen.zoom + 0.3);
      same('Ctrl＋車輪で、ページは、大きくならず、送られない', [await page.evaluate(() => devicePixelRatio), await page.evaluate(() => scrollY)], [ratio, scrolled]);
      // 見えない所では、描かない・頼まない。
      await page.evaluate(() => scrollTo(0, 5000));
      await page.waitForTimeout(300);
      await page.evaluate(() => {
        window.drawn = { count: 0, asked: window.sampleMap.maps.asked.length };
        const fillRect = Reflect.get(CanvasRenderingContext2D.prototype, 'fillRect');
        CanvasRenderingContext2D.prototype.fillRect = function (...all) {
          window.drawn.count++;
          return fillRect.apply(this, all);
        };
        window.sampleMap.stage.go({ spot: { x: 3000, y: 3000 }, zoom: 0 });
      });
      await page.waitForTimeout(400);
      const work = () => page.evaluate(() => [window.drawn.count, window.sampleMap.maps.asked.length - window.drawn.asked]);
      same('見えない所では、描かず、絵も頼まない', await work(), [0, 0]);
      await page.evaluate(() => scrollTo(0, 300));
      same('戻ると、描く', await until(async () => (await work()).every((one) => one > 0), true));
      same('エラーが無い', page.troubles, []);
    },

    async '地図：指'(browser) {
      // 指の動きを作れるのは、Chromium の道具だけ。
      if (engine() !== 'chromium') return;
      const page = await start(browser, '', PHONE);
      const touch = await touching(page);
      await inside(page, ({ stage }) => stage.go({ spot: { x: 2000, y: 2500 }, zoom: -2 }));
      await calm(page);
      const spot = await under(page, [200, 500]);
      await touch('touchStart', [[200, 500]]);
      for (let i = 1; i <= 6; i++) await touch('touchMove', [[200 - i * 15, 500 - i * 20]]);
      await drawn(page);
      same('1本の指で送ると、指の下が、ずれない', (await slip(page, spot, [110, 380])) <= 10);
      const two = [[110, 380], [250, 500]];
      const before = await look(page);
      await touch('touchStart', two);
      await drawn(page);
      same('2本めの指を置いても、跳ねない', await look(page), before);
      const held = await Promise.all(two.map((one) => under(page, one)));
      for (let i = 1; i <= 6; i++) await touch('touchMove', [[110 - i * 14, 380 - i * 12], [250 + i * 14, 500 + i * 12]]);
      const ends = [[26, 308], [334, 572]];
      await drawn(page);
      same('2本の指で寄ると、どちらの指の下も、ずれない', (await Promise.all(ends.map((one, i) => slip(page, held[i], one)))).every((px) => px <= 2));
      same('寄った分は、指の間の広がりと同じ', Math.abs((await zoomOf(page)) - before.zoom - Math.log2(264 / 120)) < 0.03);
      same('2本の指でも、ページは、大きくならない', await page.evaluate(() => visualViewport.scale), 1);
      await touch('touchEnd', [ends[0]]);
      await page.waitForTimeout(120);
      await touch('touchEnd', []);
      await calm(page);
      const low = await zoomOf(page);
      for (let i = 0; i < 2; i++) {
        await touch('touchStart', [[200, 600]]);
        await touch('touchEnd', []);
      }
      await calm(page);
      same('指で2度押すと、1段寄る', Math.abs((await zoomOf(page)) - low - 1) < 0.02);
      const at = await under(page, [300, 600]);
      await touch('touchStart', [[300, 600]]);
      // 答えを待たずに送る（重い機械で、止めてから離したことにならないように）。
      const sent = [];
      for (let i = 1; i <= 5; i++) {
        await page.waitForTimeout(12);
        sent.push(touch('touchMove', [[300 - i * 30, 600]]));
      }
      await Promise.all([...sent, touch('touchEnd', [])]);
      await calm(page);
      // 滑った分だけ、はじめの場所が、離した点より先にある。
      same('送って離すと、滑ってから、止まる', (await slip(page, at, [150, 600])) > 40);
      same('エラーが無い', page.troubles, []);

      const inPage = await start(browser, '&page', PHONE);
      const finger = await touching(inPage);
      const seen = await look(inPage);
      await finger('touchStart', [[200, 700]]);
      for (let i = 1; i <= 8; i++) await finger('touchMove', [[200, 700 - i * 25]]);
      await finger('touchEnd', []);
      same('ページの一部では、1本の指は、ページを送る', await until(() => inPage.evaluate(() => scrollY > 50), true));
      same('そのとき、地図は動かない', await look(inPage), seen);
      await inPage.waitForTimeout(600);
      const { y } = await inPage.getByTestId('box').boundingBox();
      await finger('touchStart', [[150, y + 330], [250, y + 330]]);
      const scrolled = await inPage.evaluate(() => scrollY);
      for (let i = 1; i <= 6; i++) await finger('touchMove', [[150 - i * 10, y + 330 - i * 10], [250 + i * 10, y + 330 - i * 10]]);
      await finger('touchEnd', []);
      await calm(inPage);
      same('そのとき、ページは、送られない', await inPage.evaluate(() => scrollY), scrolled);
      same('ページの一部でも、2本の指では、地図に寄る', (await zoomOf(inPage)) > seen.zoom + 0.8);
    },

    async '地図：キーと、読み上げ'(browser) {
      const page = await start(browser);
      const field = page.locator(FIELD);
      await field.focus();
      same('1つの物として、地図の名前と、動かし方を持つ', [await field.getAttribute('aria-label'), await page.locator(`#${CSS_ID(await field.getAttribute('aria-describedby'))}`).textContent()], ['見本の地図1', '矢印のキーで動かします。＋で拡大、−で縮小、0 で全体を見ます。']);
      const { keyboard } = page;
      const zoom = await zoomOf(page);
      await keyboard.press('+');
      await keyboard.press('+');
      await calm(page);
      same('＋で寄る（続けて押した分だけ）', Math.abs((await zoomOf(page)) - zoom - 2) < 0.02);
      const from = await look(page);
      await keyboard.press('ArrowRight');
      await keyboard.press('ArrowDown');
      await keyboard.press('Shift+ArrowDown');
      await calm(page);
      const to = await look(page);
      const px = (d) => Math.round(d * 2 ** from.zoom);
      same('矢印で動く。Shift で、大きく', [Math.abs(px(to.x - from.x) - 120) <= 1, Math.abs(px(to.y - from.y) - 480) <= 1], [true, true]);
      await keyboard.press('Control+-');
      await keyboard.press('Alt+ArrowLeft');
      await page.waitForTimeout(100);
      same('ブラウザの近道のキーでは、動かない', await look(page), to);
      await keyboard.press('0');
      await calm(page);
      same('0 で、全体', await zoomOf(page), zoom);
      const ring = () => field.evaluate((el) => getComputedStyle(el, '::after').borderTopWidth);
      await keyboard.press('ArrowLeft');
      same('キーで動かしているあいだ、焦点の輪が見える', await until(ring, '3px'), '3px');
      await inside(page, ({ stage }) => (stage.go({ spot: { x: 0, y: 250 }, zoom: 0 }), stage.pick('10')));
      same('選んだ階も、名前で分かる', await until(() => field.getAttribute('aria-label'), '見本の地図1・試験の遺跡 B1'), '見本の地図1・試験の遺跡 B1');
      same('地図の面は、読み上げの木に、1つだけ', await page.locator('canvas').evaluateAll((all) => all.every((el) => el.getAttribute('aria-hidden') === 'true')));
    },

    async '地図：道具'(browser) {
      for (const width of [320, 390, 1440]) {
        const page = await start(browser, '', width < 720 ? { ...PHONE, width, isMobile: engine() === 'chromium' ? true : undefined } : {});
        const button = (name) => page.getByRole('button', { name, exact: true });
        const select = page.getByRole('combobox', { name: '地図' });
        same(`${width}：地図の名前が、公式の順に、全部ある`, await select.locator('option').allTextContents(), [1, 2, 3, 4, 5, 6, 7].map((n) => `見本の地図${n}`));
        const whole = await look(page);
        same(`${width}：全体が見えているときは、引けない`, await button('縮小').getAttribute('aria-disabled'), 'true');
        await button('拡大').click();
        await button('拡大').click();
        await calm(page);
        same(`${width}：続けて押すと、2段寄る`, Math.abs((await zoomOf(page)) - whole.zoom - 2) < 0.02);
        same(`${width}：引けるようになる`, await button('縮小').getAttribute('aria-disabled'), 'false');
        const seen = await look(page);
        // 大きさの違う7つの地図の、どれも、全体が、はじめから見える。
        for (const id of ['2', '3', '4', '5', '6', '7']) {
          await select.selectOption(id);
          await calm(page);
          same(`${width}：地図 ${id} の全体が見える`, [await stateOf(page), (await look(page)).map, await button('縮小').getAttribute('aria-disabled')], ['ready', id, 'true']);
        }
        await select.selectOption('1');
        await calm(page);
        same(`${width}：戻ると、前に見ていた所`, await look(page), seen);
        await button('全体を見る').click();
        await calm(page);
        same(`${width}：全体に戻る`, await look(page), whole);
        const small = await page.locator('[data-map] section button').evaluateAll((all) => all.map((el) => el.getBoundingClientRect()).filter(({ width: w, height: h }) => w < 44 || h < 44).length);
        same(`${width}：道具のボタンは、44px より小さくない`, small, 0);
        same(`${width}：横に、はみ出さない`, await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));

        // 階：近くで見ているときだけ。
        const floors = page.getByRole('group', { name: '試験の遺跡の階' });
        same(`${width}：引いているときは、階を出さない`, await floors.count(), 0);
        await inside(page, ({ stage }) => stage.go({ spot: { x: -100, y: 250 }, zoom: -1 }));
        await calm(page);
        same(`${width}：近くでは、地上と、上の階から`, await floors.locator('label').allInnerTexts(), ['地上', 'B1', 'B2', 'B3']);
        const plain = await colorAt(page, [Math.min(width / 2, 100) + 60, 422]);
        const middle = await look(page);
        await floors.getByRole('radio', { name: 'B2' }).click();
        await calm(page);
        same(`${width}：階の絵を頼み、地図は動かない`, [await look(page), await inside(page, ({ maps }) => maps.asked.filter((path) => path.startsWith('/pictures/')).length)], [{ ...middle, floor: '11' }, 1]);
        same(`${width}：階の絵が、重なる`, (await colorAt(page, [Math.min(width / 2, 100) + 60, 422])).join() !== plain.join() || width === 1440);
        await inside(page, ({ stage }) => stage.go({ spot: { x: 1000, y: 1000 }, zoom: 0 }));
        await calm(page);
        same(`${width}：離れると、地上に戻り、隣の場所の階になる`, [(await look(page)).floor, await page.getByRole('radio').count()], [null, 2]);
        same(`${width}：名前の無い場所の階`, await page.getByRole('group', { name: '階', exact: true }).count(), 1);
        // 階が多くても、名前が長くても、どの札も、画面の中で押せる。置く側が、幅を限っていても、いなくても。
        for (const room of ['', 'none']) {
          await page.locator('[data-map] fieldset').evaluate((el, to) => (el.closest('.absolute').style.maxWidth = to), room);
          for (const [y, count] of [[3200, 13], [5200, 7]]) {
            await inside(page, ({ stage }, to) => stage.go({ spot: { x: 3300, y: to }, zoom: -1 }), y);
            await calm(page);
            const outside = await page.locator('[data-map] fieldset label').evaluateAll((all) => {
              const word = document.createRange();
              const out = all.filter((el) => {
                const plate = el.getBoundingClientRect();
                word.selectNodeContents(el.querySelector('[data-word]').firstChild);
                const name = word.getBoundingClientRect();
                return plate.left < 0 || plate.right > innerWidth || plate.top < 0 || plate.bottom > innerHeight || name.left < plate.left - 0.5 || name.right > plate.right + 0.5;
              });
              return [all.length, out.length];
            });
            same(`${width}：階が ${count - 1} あっても、札が画面から、名前が札から、出ない（${room || '幅を限る'}）`, outside, [count, 0]);
          }
        }
        same(`${width}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
    },

    async '地図：名前の札の上から、動かす'(browser) {
      const page = await start(browser);
      await inside(page, ({ stage }) => stage.go({ spot: { x: -3000, y: 2200 }, zoom: -1 }));
      await calm(page);
      // 道具の並びを、ボタンの幅にする（広いと、札が、並びの空いた所の上に収まる）。階の近くでない所で。
      await page.getByRole('combobox', { name: '地図' }).evaluate((el) => (el.style.display = 'none'));
      await page.getByRole('button', { name: '全体を見る', exact: true }).hover();
      const tip = page.getByText('全体を見る', { exact: true });
      await tip.waitFor();
      await page.waitForTimeout(300);
      // 札の中の、下が、地図の面の所。
      const over = await tip.evaluate((el) => {
        const { left, right, top, bottom } = el.getBoundingClientRect();
        for (let x = left + 2; x < right - 2; x += 2) {
          const y = (top + bottom) / 2;
          if (document.elementsFromPoint(x, y).find((one) => !el.contains(one) && !one.contains(el))?.matches('canvas')) return [x, y];
        }
        return null;
      });
      same('札が、地図の面に重なる', over !== null);
      const before = await under(page, over);
      await page.mouse.move(...over, { steps: 6 });
      await page.mouse.down();
      await page.mouse.move(over[0] - 160, over[1] + 60, { steps: 6 });
      await drawn(page);
      same('札の上から引っ張っても、地図が付いてくる', (await slip(page, before, [over[0] - 160, over[1] + 60])) <= 5);
      await page.mouse.up();
      same('エラーが無い', page.troubles, []);
    },

    async '地図：階を選んで、離れる'(browser) {
      const page = await start(browser);
      const { mouse, keyboard } = page;
      await inside(page, ({ stage }) => {
        window.floors = {};
        stage.onRest(({ floor }) => (window.floors.rest = floor));
        stage.add({ order: 9, draw: (_pen, { floor }) => (window.floors.drawn = floor?.id ?? null) });
      });
      /** 出している階：見ている所・止まったときの知らせ・層に渡したもの・道具で選んである札。 */
      const floors = () => page.evaluate(() => [window.sampleMap.stage.look().floor, window.floors.rest, window.floors.drawn, document.querySelector('[data-map] input:checked')?.parentElement.textContent ?? null]);
      const go = async (x) => {
        await inside(page, ({ stage }, to) => stage.go({ spot: { x: to, y: 250 }, zoom: 0 }), x);
        await calm(page);
      };
      const HERE = -100;
      const AWAY = 5000;
      const pick = async () => {
        await go(HERE);
        await page.getByRole('radio', { name: 'B1' }).click();
        await calm(page);
      };
      // 絵が届くたびに描き直すので、先に、両方の絵をそろえておく。
      await go(AWAY);
      await pick();
      same('選んだ階が、どこにも届く', await floors(), ['10', '10', '10', 'B1']);
      await go(AWAY);
      same('離れた所へ飛ぶと、どこにも、地上と届く', await floors(), [null, null, null, null]);
      await go(HERE);
      same('戻っても、地上', await floors(), [null, null, null, '地上']);
      await pick();
      await mouse.move(1300, 700);
      await mouse.down();
      await mouse.move(60, 700, { steps: 5 });
      await drawn(page);
      same('引っ張って、場所が見えなくなると、離す前でも、地上（止まった知らせだけは、まだ）', await floors(), [null, '10', null, null]);
      await mouse.move(900, 700, { steps: 5 });
      await drawn(page);
      same('離さずに戻せば、選んだ階のまま', await floors(), ['10', '10', '10', 'B1']);
      await mouse.move(60, 700, { steps: 5 });
      await page.waitForTimeout(200);
      await mouse.up();
      await calm(page);
      same('見えない所で、止めてから離すと、どこにも、地上と届く', await floors(), [null, null, null, null]);
      await go(HERE);
      same('そのあと戻っても、地上', await floors(), [null, null, null, '地上']);
      // 引いてから、キーで地上に戻すと、階の道具ごと消える。
      await pick();
      await inside(page, ({ stage }) => stage.zoom(-3));
      await calm(page);
      await page.getByRole('radio', { name: 'B1' }).focus();
      await keyboard.press('ArrowLeft');
      await calm(page);
      same('道具が消えても、焦点は、地図の中に残る', [await page.getByRole('radio').count(), await page.evaluate(() => document.activeElement.closest('[data-map]') !== null)], [0, true]);
      // 新しい版の一覧が来た。階のデータは、1度、届かない。
      await pick();
      const labels = () => page.locator('[data-map] fieldset label').allInnerTexts();
      await inside(page, ({ maps }) => {
        maps.loses = (path) => path.startsWith('/floors/');
        maps.renew();
      });
      await calm(page);
      same('新しい版の階が届くまで、前の階を出す', [await labels(), (await look(page)).floor], [['地上', 'B1', 'B2', 'B3'], '10']);
      await inside(page, ({ maps }) => {
        maps.loses = () => false;
        maps.tell();
      });
      same('知らせが来たら、階を引き直す', await until(labels, ['地上', 'B1', 'B2', 'B3', 'B4']), ['地上', 'B1', 'B2', 'B3', 'B4']);
      await calm(page);
      same('選んだ階は、そのまま', (await look(page)).floor, '10');
      same('エラーが無い', page.troubles, []);
    },

    async '地図：言われるまで待つ・届く前に選んだ階・いっぱいに開いた板'(browser) {
      const page = await open(browser, { url: `${HOME}?map&glass&waits` });
      await until(() => stateOf(page), 'waiting');
      await inside(page, ({ stage }) => {
        window.views = [];
        stage.add({ order: 9, draw: (_pen, { map, view }) => window.views.push([map.id, view.x, view.y, view.zoom].join(' ')) });
      });
      await page.waitForTimeout(500);
      same('言われるまでは、待っているまま。絵も、頼まない', [await stateOf(page), await look(page), await inside(page, ({ maps }) => maps.asked.length), await page.evaluate(() => window.views)], ['waiting', null, 0, []]);
      // 階のある場所は見えていて、真ん中には無い。
      const PLACE = { spot: { x: 400, y: 250 }, zoom: 0 };
      const late = () =>
        inside(page, ({ stage, maps }, aim) => {
          const wait = new Promise((done) => (window.free = done));
          maps.waits = (path) => (path.startsWith('/floors/') ? wait : null);
          stage.show('1', aim);
          stage.pick('10');
        }, PLACE);
      await late();
      await until(() => stateOf(page), 'ready');
      await calm(page);
      same('言われた所だけを見せる（ほかの所を、1こまも見せない）', await page.evaluate(() => [...new Set(window.views)]), ['1 400 250 0']);
      const here = await look(page);
      const chosen = () => page.evaluate(() => document.querySelector('[data-map] input:checked')?.parentElement.textContent ?? null);
      same('階のデータが届く前は、選んだことだけを覚えている', [here.floor, await chosen()], ['10', null]);
      await page.evaluate(() => window.free());
      same('届いたら、選んである', [await until(chosen, 'B1'), await look(page)], ['B1', here]);
      // 板を、地図の端から端まで開いて、もとに戻す。
      const board = page.getByTestId('board');
      const widen = async (width) => {
        await board.evaluate((el, to) => (el.style.width = to), width);
        await page.waitForTimeout(100);
        await calm(page);
      };
      await widen('calc(100% - 24px)');
      same('板をいっぱいに開いても、見ていた所と、選んだ階は、そのまま', [await look(page), await chosen()], [here, 'B1']);
      await widen('');
      same('もとに戻しても、そのまま', [await look(page), await chosen()], [here, 'B1']);
      // 別の地図へ行って戻ったとき・地図が止まって戻ったときも、前の階。
      const swap = async (to, aim) => {
        await inside(page, ({ stage }, [id, where]) => stage.show(id, where), [to, aim]);
        await calm(page);
      };
      await swap('2');
      const away = [(await look(page)).floor, await chosen()];
      await swap('1');
      same('別の地図へ行って戻ると、前に見ていた所と、前の階', [away, await until(chosen, 'B1'), await look(page)], [[null, null], 'B1', here]);
      await inside(page, ({ maps }) => maps.tell('stopped'));
      await until(() => stateOf(page), 'stopped');
      await inside(page, ({ maps }) => maps.tell('ready'));
      same('地図が止まって戻っても、前の階', [await until(chosen, 'B1'), await look(page)], ['B1', here]);
      await swap('2');
      await swap('1', PLACE);
      same('見せる所を言って戻ると、地上', [await until(chosen, '地上'), (await look(page)).floor], ['地上', null]);
      await swap('1', { spot: { x: -3000, y: 250 }, zoom: 0 });
      await inside(page, ({ stage }, aim) => (stage.go(aim), stage.pick('10'), stage.show('2')), PLACE);
      await swap('1');
      same('着く前に、別の地図へ行って戻っても、着く先と、そこで選んだ階', [await until(chosen, 'B1'), await look(page)], ['B1', here]);
      // 階のデータが届く前に、地上へ戻した・別の地図へ行って、戻った。
      const again = async (then) => {
        await swap('2');
        await late();
        await inside(page, then);
        await page.evaluate(() => window.free());
        await calm(page);
      };
      await again(({ stage }) => stage.pick(null));
      same('届く前に、地上へ戻したら、地上のまま', [await until(chosen, '地上'), (await look(page)).floor], ['地上', null]);
      await again(({ stage }) => (stage.show('2'), stage.show('1')));
      same('届く前に、別の地図へ行って戻っても、選んだ階', [await until(chosen, 'B1'), (await look(page)).floor], ['B1', '10']);
      await again(({ stage }) => (stage.show('2'), stage.show('1', { spot: { x: 0, y: 250 }, zoom: 0 })));
      same('届く前に、別の所を言われたら、忘れる', [await until(chosen, '地上'), (await look(page)).floor], ['地上', null]);
      same('エラーが無い', page.troubles, []);
      // 全体を見せるように言う・一覧が、あとから来る。
      const other = await open(browser, { url: `${HOME}?map&waits` });
      await until(() => stateOf(other), 'waiting');
      await inside(other, ({ stage }) => stage.whole());
      same('全体を見せるように言っても、始まる', [await until(() => stateOf(other), 'ready'), (await look(other)).map], ['ready', '1']);
    },

    async '地図：絵の取り方と、片付け'(browser) {
      const page = await open(browser, { url: `${HOME}?map&slow=60`, width: 3840, height: 2160 });
      await page.evaluate(() => {
        // 解いた絵の数と、閉じた数。`gate` を閉めると、解いた絵を、渡さずに待たせる。
        window.bitmaps = { made: 0, closed: 0, held: 0 };
        const make = Reflect.get(window, 'createImageBitmap');
        window.createImageBitmap = async (...all) => {
          const bitmap = await make.apply(window, all);
          window.bitmaps.held++;
          await window.gate;
          window.bitmaps.held--;
          window.bitmaps.made++;
          return bitmap;
        };
        const close = Reflect.get(ImageBitmap.prototype, 'close');
        ImageBitmap.prototype.close = function () {
          if (this.width > 0) window.bitmaps.closed++;
          close.call(this);
        };
      });
      await until(() => stateOf(page), 'ready');
      await calm(page);
      /** 外す。消えきるまで待つ。 */
      const away = async () => {
        await inside(page, ({ show }) => show(false));
        await page.locator('[data-map]').waitFor({ state: 'detached' });
      };
      // 数え始める前の絵を、全部閉じさせる。
      await away();
      await inside(page, ({ maps, show }) => {
        window.bitmaps = { made: 0, closed: 0, held: 0 };
        maps.asked.length = 0;
        show(true);
      });
      await until(() => stateOf(page), 'ready');
      await calm(page);
      const first = await inside(page, ({ maps }) => maps.asked.slice(0, 16));
      same('いちばん粗い段の全部を、はじめに頼む', first.every((path) => path.includes('/-4/')));
      const twice = () => inside(page, ({ maps }) => maps.asked.length - new Set(maps.asked).size + 0);
      same('同じ絵を、2度頼まない', await twice(), 0);
      await inside(page, ({ stage }) => stage.go({ spot: { x: 0, y: 2000 }, zoom: 0 }));
      await calm(page);
      const { asked, cancelled } = await inside(page, ({ maps }) => ({ asked: maps.asked.length, cancelled: maps.cancelled }));
      same(`飛ぶ途中の段は、頼まない（${asked} 枚）`, await inside(page, ({ maps }) => [...new Set(maps.asked.map((path) => path.split('/').at(-2)))]), ['-4', '-3', '0']);
      same('飛んだだけでは、頼んだ絵を、やめない', cancelled <= 8);
      // 絵が届くまで、粗い絵が見えている（地図の外の色が、見えない）。
      const holes = await inside(page, async ({ stage, maps }) => {
        maps.slow = 400;
        stage.go({ spot: { x: 5000, y: 6000 }, zoom: 0 });
        await new Promise((done) => setTimeout(done, 1500));
        const { width, height } = document.querySelector('canvas');
        const dots = document.querySelector('canvas').getContext('2d').getImageData(0, 0, width, height).data;
        let bare = 0;
        for (let i = 0; i < dots.length; i += 4 * 997) if (dots[i] === 16 && dots[i + 1] === 23) bare++;
        return bare;
      });
      same('細かい絵が届くまで、粗い絵を敷く', holes, 0);
      const pace = (ms) => inside(page, ({ maps }, to) => void (maps.slow = to), ms); // 絵を、どれだけ遅らせるか
      await pace(0);
      await calm(page);
      // 途中で、地図を替える・外す：残りを、やめる。
      await pace(400);
      const counts = () => inside(page, ({ maps }) => [maps.asked.length, maps.cancelled]);
      const held = () => page.evaluate(() => window.bitmaps.made - window.bitmaps.closed);
      const [count, before] = await counts();
      await inside(page, ({ stage }) => stage.go({ spot: { x: -5000, y: 6000 }, zoom: 0 }));
      same('届いたら、次を頼む', await until(async () => (await counts())[0] > count + 8, true));
      /** これから頼む絵を、やめるまで届かなくして、1枚は頼むまで待つ（届く絵のままだと、ちょうど1枚も取りかけていない間がある）。 */
      const stuck = async (go) => {
        await pace(60_000);
        const [so] = await counts();
        await go?.();
        await until(async () => (await counts())[0] > so, true);
      };
      await stuck();
      // 一覧に無い地図へ。
      const last = await inside(page, ({ stage, maps }) => (stage.show('99'), maps.asked.length));
      same('地図を替えると、取りかけの絵を、やめる', await until(async () => (await counts())[1] > before, true));
      await calm(page);
      same('残りの絵も、頼まない', (await counts())[0], last);
      await pace(0);
      await inside(page, ({ stage }) => stage.show('2'));
      await calm(page);
      same('出ているあいだは、解いた絵を持つ', (await held()) > 0);
      // 取りかけがあるうちに外す。残りを、やめる。
      const [, stopped] = await counts();
      await stuck(() => inside(page, ({ stage }) => stage.show('3'))); // まだ見ていない地図
      await away();
      await until(async () => (await counts())[1] > stopped, true);
      const left = await until(held, 0);
      // 解いている途中で外す。あとから解けた絵も、残らない。
      await pace(0);
      await inside(page, ({ show }) => {
        window.gate = new Promise((done) => { window.open_gate = done; });
        show(true);
      });
      const solving = () => page.evaluate(() => window.bitmaps.held);
      await until(async () => (await solving()) > 0, true);
      await away();
      await page.evaluate(() => window.open_gate());
      await until(solving, 0);
      same('外すと、解いた絵が、1枚も残らない', [left, await until(held, 0)], [0, 0]);
      // しまってある所に出しても、見えるまでは、頼まない（大きさだけが 0 の所は、ブラウザが、見えていると言う）。
      const hidden = (css) =>
        inside(page, async ({ maps, show }, rule) => {
          const nap = (ms) => new Promise((done) => setTimeout(done, ms));
          const sheet = new CSSStyleSheet();
          sheet.replaceSync(`[data-map] { ${rule} }`);
          document.adoptedStyleSheets.push(sheet);
          const from = maps.asked.length;
          show(true);
          await nap(300);
          const asked = maps.asked.length - from;
          document.adoptedStyleSheets.pop();
          for (const end = Date.now() + 30_000; maps.asked.length === from && Date.now() < end; ) await nap(50);
          return [asked, maps.asked.length > from];
        }, css).finally(away);
      same('しまってある所に出したときは、出てくるまで、絵を頼まない', await hidden('display: none !important'), [0, true]);
      same('大きさが 0 の所に出したときも', await hidden('width: 0 !important; height: 0 !important'), [0, true]);
      await inside(page, ({ show }) => show(true));
      await until(() => stateOf(page), 'ready');
      await calm(page);
      same('もう1度出すと、前に見ていた地図', (await look(page)).map, '3');
      const had = await held();
      await inside(page, ({ maps }) => maps.tell('stopped'));
      same('止めたら、解いた絵を、1枚も持たない', [had > 0, await until(held, 0)], [true, 0]);
      same('エラーが無い', page.troubles, []);
    },

    async '地図：取れない絵'(browser) {
      const page = await start(browser);
      const fine = () => inside(page, ({ maps }) => maps.asked.filter((path) => path.includes('/0/')).length);
      await inside(page, ({ stage, maps }) => {
        maps.loses = (path) => path.includes('/0/');
        stage.go({ spot: { x: 0, y: 2000 }, zoom: 0 });
      });
      same('細かい絵を頼む', await until(async () => (await fine()) > 0, true));
      await calm(page);
      const asked = await fine();
      await inside(page, ({ stage }) => {
        for (let i = 0; i < 5; i++) stage.go({ spot: { x: i, y: 2000 } });
      });
      await calm(page);
      same('取れなかった絵は、頼み直さない。粗い絵のまま、使える', [await fine(), await stateOf(page)], [asked, 'ready']);
      await inside(page, ({ maps }) => {
        maps.loses = () => false;
        maps.tell();
      });
      same('知らせが来たら、頼み直す', await until(async () => (await fine()) >= 2 * asked, true));

      // 一覧はあるが、粗い絵が、1枚も取れない。
      const bare = await start(browser);
      await inside(bare, ({ stage, maps }) => {
        maps.loses = () => true;
        stage.show('3');
      });
      same('地図の絵が、1枚も取れなければ、届かないと言う', await until(() => stateOf(bare), 'offline'), 'offline');
      await inside(bare, ({ maps }) => void (maps.loses = () => false));
      await bare.getByRole('button', { name: 'もう一度' }).click();
      same('「もう一度」で、出る', await until(() => stateOf(bare), 'ready'), 'ready');
      await calm(bare);
      same('そのあと、焦点は、地図の中に残る', await bare.evaluate(() => document.activeElement?.closest('[data-map]') !== null));
      same('エラーが無い', [...page.troubles, ...bare.troubles], []);
    },

    async '地図：出せないとき'(browser) {
      const page = await start(browser, '&glass');
      await inside(page, ({ stage }) => (stage.show('2'), stage.go({ spot: { x: 500, y: 700 }, zoom: -1 })));
      await calm(page);
      const seen = await look(page);
      // 台を持ったまま、外して、出し直す（そのあとも、言うことが、板に隠れない）。
      await inside(page, ({ show }) => show(false));
      await until(() => page.locator('[data-map]').count(), 0);
      await inside(page, ({ show }) => show(true));
      await calm(page);
      await page.getByRole('combobox', { name: '地図' }).focus();
      const says = page.locator('[data-map] [role=status]');
      for (const [state, text] of [['stopped', '地図は、メンテナンス中です'], ['offline', '地図を読み込めませんでした'], ['waiting', '読み込み中']]) {
        await inside(page, ({ maps }, to) => maps.tell(to), state);
        same(`${state}：言うこと`, await until(async () => (await says.textContent()).replace('もう一度', ''), text), text);
        same(`${state}：使っていた道具が消えても、焦点は、地図の中に残る`, await until(() => page.evaluate(() => document.activeElement.closest('[data-map]') !== null), true));
        const bar = await page.getByTestId('board').boundingBox();
        const said = await says.locator('p, span').first().boundingBox();
        same(`${state}：場所に留めた部品も、出さない`, await page.getByTestId('pin').isVisible(), false);
        same(`${state}：板に隠れていない所の、真ん中で言う`, Math.abs(said.x + said.width / 2 - (bar.x + bar.width + 1440) / 2) <= 1);
        same(`${state}：地図の絵を、見せない`, await page.evaluate(() => document.elementFromPoint(900, 300).closest('[role=application]') === null || getComputedStyle(document.querySelector('[data-map] [role=status] > div')).backgroundColor !== 'rgba(0, 0, 0, 0)'));
        await page.getByTestId('board').locator('section').evaluate((el) => (el.scrollTop = 40));
      }
      await inside(page, ({ maps }) => maps.tell('ready'));
      same('戻ったら、また出る', await until(() => stateOf(page), 'ready'), 'ready');
      await calm(page);
      same('止まる前に見ていた所', await look(page), seen);
      await inside(page, ({ stage }) => stage.show('99'));
      same('一覧に無い地図', await until(() => says.textContent(), 'この地図は、いまありません'), 'この地図は、いまありません');
      await page.getByRole('combobox', { name: '地図' }).selectOption('2');
      same('ほかの地図を選ぶと、出る', await until(() => stateOf(page), 'ready'), 'ready');
      same('エラーが無い', page.troubles, []);
    },

    async '地図：移った所が、描いてある'(browser) {
      // 動きを減らす設定と、次のこまの前に離したときは、動いている途中のこまが無い。
      for (const [name, reducedMotion] of [['', 'no-preference'], ['動きを減らす設定で、', 'reduce']]) {
        const page = await start(browser, '', { reducedMotion });
        if (reducedMotion === 'reduce') {
          const jumped = await inside(page, ({ stage }) => {
            stage.go({ spot: { x: 5000, y: 5000 }, zoom: 0 });
            const { x, zoom } = stage.look();
            stage.zoom(-1);
            return [x, zoom, stage.look().zoom];
          });
          same(`${name}途中を見せずに移る`, jumped, [5000, 0, -1]);
        }
        await watchPaint(page);
        await inside(page, ({ stage }) => stage.whole());
        await calm(page);
        const { mouse, keyboard } = page;
        const button = (label) => page.getByRole('button', { name: label, exact: true });
        const acts = {
          拡大: () => button('拡大').click(),
          'もう一度、拡大': () => button('拡大').click(),
          矢印: () => page.locator(FIELD).press('ArrowRight'),
          車輪: () => mouse.move(500, 300).then(() => mouse.wheel(0, 100)),
          '2度押し': () => mouse.dblclick(500, 300),
          止めてから少し動かして離す: async () => {
            await mouse.down();
            await mouse.move(400, 350, { steps: 4 });
            await page.waitForTimeout(250);
            await mouse.move(370, 350);
            await mouse.up();
          },
          全体: () => keyboard.press('0'),
        };
        for (const [what, act] of Object.entries(acts)) {
          const before = JSON.stringify(await eyeOf(page));
          await act();
          same(`${name}${what}：見ている所が替わる`, await until(async () => JSON.stringify(await eyeOf(page)) !== before, true));
          await calm(page);
          same(`${name}${what}：その所が、描いてある`, await paintOf(page), await eyeOf(page));
        }
        await inside(page, ({ stage }) => stage.go({ spot: { x: 1e6, y: 1e6 } }));
        await calm(page);
        const edge = await eyeOf(page);
        await mouse.move(700, 450);
        await mouse.down();
        await mouse.move(400, 300, { steps: 4 });
        same(`${name}端の外へ引っ張ると、付いてくる`, await until(async () => (await eyeOf(page))[0] > edge[0], true));
        await drawn(page);
        await mouse.up();
        same(`${name}離すと、端へ戻る`, await until(() => eyeOf(page), edge), edge);
        await calm(page);
        same(`${name}端へ戻った所が、描いてある`, await paintOf(page), edge);
        await inside(page, ({ stage }) => stage.zoom(99));
        same(`${name}いちばん寄ると、拡大の道具も、そう言う`, await until(() => button('拡大').getAttribute('aria-disabled'), 'true'), 'true');
        same('エラーが無い', page.troubles, []);
        await page.context().close();
      }
    },

    async '地図：大きさ・細かさ・でたらめ'(browser) {
      for (const [ratio, want] of [[1, 1], [1.5, 1.5], [3, 2]]) {
        const page = await start(browser, '', { width: 801, height: 601, deviceScaleFactor: ratio });
        const size = () => page.evaluate(() => [document.querySelector('canvas').width, document.querySelector('canvas').height]);
        same(`細かさ ${ratio}：画素の数`, await size(), [Math.round(801 * want), Math.round(601 * want)]);
        // 上の層は、3倍の端末でも、その細かさで描く。2倍までなら、面を分けない。
        same(`細かさ ${ratio}：層の画素の数`, await page.locator('canvas').nth(1).evaluate((el) => [el.width, el.hidden]), ratio > 2 ? [801 * ratio, false] : [0, true]);
        // しまって、出す（全体を収めてあるときも、見ている所が替わったと、知らせない）。大きさを替える。
        const root = page.locator('[data-map]');
        const hide = async (display) => {
          await root.evaluate((el, to) => (el.parentElement.style.display = to), display);
          await page.waitForTimeout(150);
        };
        await inside(page, ({ stage }) => ((window.rests = []), stage.onRest(({ zoom }) => window.rests.push(zoom)), stage.whole()));
        await hide('none');
        await hide('');
        same(`細かさ ${ratio}：しまっても、動いたことにしない`, await page.evaluate(() => window.rests), []);
        await inside(page, ({ stage }) => stage.go({ spot: { x: -100, y: 250 }, zoom: -1 }));
        await calm(page);
        await inside(page, ({ stage }) => stage.pick('11'));
        await calm(page);
        const seen = await look(page);
        await hide('none');
        await hide('');
        await page.setViewportSize({ width: 500, height: 700 });
        same(`細かさ ${ratio}：大きさが替わると、描く面も替わる`, await until(size, [500 * want, 700 * want]), [500 * want, 700 * want]);
        await calm(page);
        same(`細かさ ${ratio}：しまっても、大きさが替わっても、見ていた所と階は、同じ`, await look(page), seen);
        // 何も起きなければ、描かない。
        const idle = await page.evaluate(async () => {
          let count = 0;
          const drawImage = Reflect.get(CanvasRenderingContext2D.prototype, 'drawImage');
          CanvasRenderingContext2D.prototype.drawImage = function (...all) {
            count++;
            return drawImage.apply(this, all);
          };
          await new Promise((done) => setTimeout(done, 500));
          return count;
        });
        same(`細かさ ${ratio}：何も変わらなければ、描かない`, idle, 0);
        same('エラーが無い', page.troubles, []);
        await page.context().close();
      }
      // でたらめに触っても、形が崩れない。
      const slow = await start(browser, '', { reducedMotion: 'reduce' });
      await watchPaint(slow);
      const { mouse } = slow;
      let seed = 7;
      const next = (n) => (seed = (seed * 48271) % 2147483647) % n;
      for (let i = 0; i < 120; i++) {
        const point = [next(1100) + 20, next(860) + 20];
        await [() => mouse.move(...point), () => mouse.down(), () => mouse.up(), () => mouse.wheel(0, next(600) - 300), () => inside(slow, ({ stage }, id) => stage.show(id), String(next(7) + 1)), () => inside(slow, ({ stage }) => stage.whole()), () => slow.keyboard.press('ArrowUp')][next(7)]();
      }
      await mouse.up();
      await calm(slow);
      const { zoom, ...rest } = await look(slow);
      same('でたらめに触ったあとも、見ている所が、数になっている', [zoom, rest.x, rest.y].every(Number.isFinite));
      same('そのあとも、出ている', await stateOf(slow), 'ready');
      same('見ている所が、描いてある', await paintOf(slow), await eyeOf(slow));
      same('エラーが無い', slow.troubles, []);
    },
  };
}

/** React の id（コロンや、囲みの字が入る）を、選び方に使える形にする。 */
const CSS_ID = (id) => id.replace(/[^\w-]/g, (c) => `\\${c}`);
