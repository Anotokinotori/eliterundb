// 地図の上のルート（src/map/map-route.ts）の、見本の画面（sample/map-route.tsx）での確かめ（DK-0188〜DK-0193）。look.mjs が、ほかの確かめと一緒に走らせる。
//
// 「描いてある所」は、地図の面の色で見て、「言う所」は、台の `look()` から計算する。
import { inside, look, PHONE, touching } from './look-map.mjs';
import { colorAt, pointOf, record, settled, stretch } from './look-marks.mjs';

/** 見本の点（番号は、点の列の順）。 */
const SPOTS = { 0: [-3000, 2000], 1: [-2820, 2200], 2: [-2700, 2380], 3: [-2480, 2300], 4: [-2700, 2000], 5: [-2400, 1820], 6: [-2250, 1600], 7: [-3300, 2000], 8: [-3520, 1700], 11: [-3700, 2700], 12: [-3500, 2500], 16: [-3150, 1600] };
const spotOf = (stop) => ({ x: SPOTS[stop][0], y: SPOTS[stop][1] });
const between = (a, b, part = 0.5) => ({ x: SPOTS[a][0] + (SPOTS[b][0] - SPOTS[a][0]) * part, y: SPOTS[a][1] + (SPOTS[b][1] - SPOTS[a][1]) * part });
const HERE = { x: -2950, y: 2050 };
const BLUE = [36, 86, 230];
const isNear = (color, to, far = 40) => Math.hypot(...color.map((v, at) => v - to[at])) < far;
const isBlue = (color) => isNear(color, BLUE);
/** 青か、白い縁か、それ以外か。 */
const inkOf = (color) => (isBlue(color) ? '青' : Math.min(...color) > 215 ? '白' : '地面');

export function routeChecks({ same, until, open, engine, HOME, overflow }) {
  const start = async (browser, query = '', options = {}) => {
    const page = await open(browser, { url: `${HOME}?map&route${query}`, ...options });
    await until(() => page.locator('[data-map]').getAttribute('data-map'), 'ready');
    await go(page, HERE, -0.6);
    return page;
  };
  const go = async (page, spot, zoom) => {
    await inside(page, ({ stage }, to) => stage.go(to), { spot, zoom });
    await settled(page);
  };
  const show = async (page, look_) => {
    await inside(page, ({ route }, to) => route.show(to), look_);
    await settled(page);
  };
  const at = async (page, spot, [dx, dy] = [0, 0]) => {
    const [x, y] = await pointOf(page, typeof spot === 'object' ? spot : spotOf(spot));
    return [x + dx, y + dy];
  };
  const ink = async (page, spot, by) => inkOf(await colorAt(page, await at(page, spot, by)));
  const said = (page) => page.getByTestId('said').innerText();
  const stopNow = (page, stop) => inside(page, ({ route }, n) => route.shown().stops[n], stop);
  const eyes = (page) => inside(page, ({ stage }) => JSON.stringify(stage.look()));
  /** 線を横切って見た、青い所の幅（px。細かさは 1/2）と、いちばん青い色。 */
  const across = async (page, a, b, part) => {
    const [[x, y], [ax, ay], [bx, by]] = [await at(page, between(a, b, part)), await at(page, a), await at(page, b)];
    const long = Math.hypot(bx - ax, by - ay);
    const colors = [];
    for (let far = -8; far <= 8; far += 0.5) colors.push(await colorAt(page, [x - ((by - ay) / long) * far, y + ((bx - ax) / long) * far]));
    return colors.filter(([r, , blue]) => blue - r > 90).length / 2;
  };

  return {
    async 'ルート：線と地点が、場所に描いてある'(browser) {
      for (const { name, options } of [{ name: 'PC', options: {} }, { name: '細かい画面', options: { deviceScaleFactor: 2 } }, { name: 'スマホ', options: { ...PHONE, isMobile: engine() === 'firefox' ? undefined : true } }]) {
        const page = await start(browser, '&mode=edit', options);
        for (const zoom of [-0.6, 0.4, -1.6]) {
          const near = async (spot, by) => {
            await go(page, spotOf(spot), zoom);
            return ink(page, spot, by);
          };
          // 歩く線は、つながった青（向きの印の無い所で）。飛ぶ線は、点と点のあいだに、地面が見える。ほかの地図へ飛ぶ所には、線が無い。
          const [walk, jump] = [[], []];
          await go(page, between(0, 1), zoom);
          for (let i = 0; i <= 9; i++) walk.push(await ink(page, between(0, 1, 0.3 + i * 0.01)));
          await go(page, between(3, 4), zoom);
          for (let i = 0; i <= 24; i++) jump.push(await ink(page, between(3, 4, 0.4 + i * 0.012)));
          same(`${name}：段 ${zoom} で、歩く線は続き、飛ぶ線は切れる`, [new Set(walk).size, walk[0], new Set(jump).has('青'), new Set(jump).has('地面')], [1, '青', true, true]);
          same(`${name}：段 ${zoom} で、区間の番号と、曲がり目`, [await near(0, [0, -13]), await near(4, [0, -13]), await near(2)], ['青', '青', '白']);
        }
        const wide = async (stop, by) => {
          await go(page, spotOf(stop), -0.6);
          return (await ink(page, stop, [by, 0])) === '青';
        };
        same(`${name}：敵地点の丸と、大きい3桁の丸`, [await wide(3, 9), await wide(3, 13.5), await wide(6, 13.5)], [true, false, true]);
        await go(page, between(8, 11), -0.6);
        same(`${name}：ほかの地図へ続く所は、線でつながず、札が付く。いまの地図に無いワープは、白い面`, [await ink(page, between(8, 11)), await ink(page, 8, [4, 38]), await ink(page, 11, [0, 11])], ['地面', '白', '白']);
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      const page = await start(browser);
      same('見ているだけのときは、曲がり目を出さない', await ink(page, 2), '青');
      /** 札を横に見た、線の色（線）と字の色（字）の、出てくる順。真ん中から、白い面が途切れるまでが、札。 */
      const label = async (spot, down) => {
        const half = async (way) => {
          const row = [];
          const isSheet = (color) => Math.min(...color) > 225;
          for (let x = 0, gap = 0; x < 160 && gap < 14; x++) {
            row.push(await colorAt(page, await at(page, spot, [x * way, down])));
            gap = isSheet(row.at(-1)) ? 0 : gap + 1;
          }
          return row.slice(0, row.findLastIndex(isSheet));
        };
        const row = [...(await half(-1)).reverse(), ...(await half(1))];
        const kinds = row.flatMap((color) => (Math.max(...color) < 90 ? ['字'] : isNear(color, BLUE, 60) ? ['線'] : []));
        return kinds.filter((kind, n) => kind !== kinds[n - 1]).join('');
      };
      await go(page, spotOf(8), -0.6);
      same('ほかの地図へ出る札は、線が、名前へ向かう', await label(8, 32), '線字');
      await inside(page, ({ stage }) => stage.show('3', { spot: { x: -2900, y: 2050 }, zoom: 0 }));
      await settled(page);
      same('ほかの地図から来る札は、線が、名前から来る', await label({ x: -3000, y: 2000 }, -32), '字線');
      same('ほかの地図では、その地図の分', [await ink(page, { x: -2900, y: 2050 }), await ink(page, { x: -3000, y: 2000 }, [0, -13]), await ink(page, { x: -2800, y: 2100 }, [9, 0])], ['青', '青', '青']);
      // 動かしているあいだも、場所に付いてくる。
      await inside(page, ({ stage }) => stage.show('1'));
      await go(page, HERE, -0.6);
      const inks = await record(page, [[spotOf(0), [0, -13]]]);
      await page.mouse.move(400, 700);
      await page.mouse.down();
      for (let i = 1; i <= 8; i++) {
        await page.mouse.move(400 + i * 15, 700 - i * 10);
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))); // こまの少ない機械でも、途中を描かせる
      }
      await page.mouse.up();
      await page.mouse.wheel(0, -200);
      await settled(page);
      const frames = (await inks()).filter(({ inks: [one] }) => one !== null);
      same('動かしているあいだも、場所の上', [frames.length > 5, frames.every(({ inks: [one] }) => isBlue(one))], [true, true]);
      same('エラーが無い', page.troubles, []);
    },

    async 'ルート：強さと、混み合ったとき'(browser) {
      const page = await start(browser);
      const plain = await across(page, 0, 1, 0.3);
      await show(page, { range: { first: 0, last: 0 } });
      const [strong, dim] = [await across(page, 0, 1, 0.3), await across(page, 4, 5, 0.3)];
      same(`選んだ区間は太く、ほかは細い（${plain}・${strong}・${dim}）`, [strong > plain + 1, dim < plain - 0.5, dim > 1], [true, true, true]);
      const paleAt = async (stop, by) => !isNear(await colorAt(page, await at(page, stop, by)), BLUE, 20);
      same('ほかの区間は、地点も薄い', [await paleAt(0, [0, -13]), await paleAt(4, [0, -13]), await paleAt(5, [9, 0])], [false, true, true]);
      await show(page, { range: { first: 0, last: 0 }, next: 1 });
      same('走っているときの、次の区間は、薄くしない', [await across(page, 4, 5, 0.3), await paleAt(4, [0, -13]), await paleAt(7, [0, -13])], [plain, false, true]);
      // 選んだ区間の線を、弱い線と、くらべる線が、直角に横切る。
      const [start_, end] = [spotOf(0), spotOf(1)];
      const crossed = (part, by) => {
        const { x, y } = between(0, 1, part);
        return { x: x + (end.y - start_.y) * by, y: y - (end.x - start_.x) * by };
      };
      const { stops: had } = await inside(page, ({ route }) => route.shown());
      await inside(page, ({ route }, [weak, under]) => {
        const { stops } = route.shown();
        const put = (one, to) => ({ ...one, at: { ...one.at, ...to } });
        route.show({ stops: stops.map((one, n) => (n === 11 || n === 12 ? put(one, weak[n - 11]) : one)), others: [under.map((to) => put(stops[12], to))], range: { first: 0, last: 0 }, next: null });
      }, [0.32, 0.38].map((part) => [crossed(part, 1), crossed(part, -1)]));
      await settled(page);
      const top = [];
      for (let i = 0; i <= 20; i++) top.push(await ink(page, between(0, 1, 0.29 + i * 0.006)));
      const pale = await colorAt(page, await at(page, crossed(0.32, 0.1)));
      const thin = [];
      for (let i = -4; i <= 4; i++) thin.push(Math.max(...(await colorAt(page, await at(page, crossed(0.38 + i * 0.003, 0.1))))));
      same('重なった所では、選んだ区間の線が、いちばん上', [[...new Set(top)], pale[2] - pale[0] > 60, Math.min(...thin) < 90], [['青'], true, true]);
      await show(page, { stops: had, others: [], range: null, chosen: 7 });
      same('選んだワープも、輪で囲む', Math.max(...(await colorAt(page, await at(page, 7, [16, -16])))) < 60, true);
      await show(page, { chosen: null });
      for (const [zoom, count, step] of [[-3.3, '地面', '青'], [-1, '青', '青']]) {
        await go(page, HERE, zoom);
        same(`段 ${zoom}：区間の番号は、いつも出る。敵地点の数は、寄ってから`, [await ink(page, 12, [10, 0]), await ink(page, 4, [0, -13])], [count, step]);
      }
      // 選んだ地点は、まわりに輪。引いていても、数が出る。
      await go(page, HERE, -3.3);
      await show(page, { chosen: 12 });
      same('選んだ地点は、引いても、数と輪が出る', [await ink(page, 12, [10, 0]), Math.max(...(await colorAt(page, await at(page, 12, [20, 0])))) < 60], ['青', true]);
      // 階を選ぶと、ほかの階の線が、薄くなる（消えない）。
      await show(page, { chosen: null });
      const cave = { x: -80, y: 290 };
      await go(page, cave, 1);
      const before = await colorAt(page, await at(page, { x: -80, y: 290 }));
      await inside(page, ({ stage }) => stage.pick('11'));
      await settled(page);
      const other = await colorAt(page, await at(page, { x: -80, y: 290 }));
      await inside(page, ({ stage }) => stage.pick('10'));
      await settled(page);
      same('ほかの階の線は、薄く残る。その階の線は、濃い', [isBlue(before), isBlue(other), other[2] - other[0] > 60, isBlue(await colorAt(page, await at(page, { x: -80, y: 290 })))], [true, false, true, true]);
      await inside(page, ({ stage }) => stage.pick(null));
      // くらべる線は、下に、細い黒。
      const compare = await start(browser, '&other');
      const other_ = { x: -2700, y: 2400 };
      same('くらべる線は、白い下地に、細い黒', [Math.max(...(await colorAt(compare, await at(compare, other_)))) < 60, await ink(compare, other_, [0.8, -1.5])], [true, '白']);
      same('エラーが無い', [page.troubles, compare.troubles], [[], []]);
    },

    async 'ルート：数の出入り'(browser) {
      for (const [reducedMotion, isFaded] of [['reduce', false], ['no-preference', true]]) {
        const page = await start(browser, '', { reducedMotion });
        await go(page, HERE, -3.2);
        await stretch(page, 10);
        const inks = await record(page, [[spotOf(12), [10, 0]]]);
        await show(page, { range: { first: 4, last: 4 } });
        const frames = await inks();
        const colors = new Set(frames.map(({ inks: [one] }) => one.join())).size;
        same(`${reducedMotion}：数の丸が、${isFaded ? '短く重ねて' : 'すぐ'}出る`, [colors > 2, isBlue(frames.at(-1).inks[0])], [isFaded, true]);
        await page.context().close();
      }
      // 数を1つ替えるだけでも、点の列は、まるごと替わる。
      const page = await start(browser, '&mode=edit');
      await stretch(page, 10);
      const inks = await record(page, [[spotOf(3), [9, 0]], [spotOf(5), [9, 0]]]);
      await inside(page, ({ route }) => route.show({ stops: route.shown().stops.map((one, n) => (n === 1 ? { ...one, plannedCount: 5 } : one)), chosen: 1 }));
      await settled(page);
      const frames = await inks();
      same('点の列が替わっても、ほかの地点の数は、点滅しない', [frames.length > 0, frames.filter(({ inks: all }) => !all.every(isBlue)).length], [true, 0]);
      // 途中に1つ足すと、あとの番号が、1つずつずれる。
      await inside(page, ({ route }) => route.show({ stops: route.shown().stops.toSpliced(2, 0, route.shown().stops[2]) }));
      await settled(page);
      const shifted = await inks();
      same('番号がずれても、点滅しない', [shifted.length > 0, shifted.filter(({ inks: all }) => !all.every(isBlue)).length], [true, 0]);
      const there = await record(page, [[{ x: -2800, y: 2100 }, [9, 0]]]);
      await inside(page, ({ stage }) => stage.show('3', { spot: { x: -2900, y: 2050 }, zoom: 0 }));
      await settled(page);
      const other = (await there()).filter(({ map }) => map === '3');
      same('ほかの地図へ移ったときの数は、はじめから濃い', [other.length > 0, other.filter(({ inks: [color] }) => color === null || !isBlue(color)).length], [true, 0]);
      same('エラーが無い', page.troubles, []);
    },

    async 'ルート：押す'(browser) {
      const page = await start(browser, '&marks&only=waypoint,statue,domain');
      const press = async (spot, by) => {
        await page.waitForTimeout(400);
        await page.mouse.click(...(await at(page, spot, by)));
        await settled(page);
        return said(page);
      };
      same('地点 → 線 → 地面の順に、当たる', [await press(1), await press(1, [10, 6]), await press(between(0, 1, 0.4), [4, -4]), await press(between(3, 4)), await press({ x: -2900, y: 2700 })], ['地点 1 区間1', '地点 1 区間1', '線 0 区間1', '線 3 区間2', '地面']);
      for (const [stop, dx, dy] of [[4, -10, 10], [5, -15, 0]]) {
        const [x, y] = await at(page, stop);
        const by = [Math.round(x) - x + dx, Math.round(y) - y + dy]; // 印は、画素にそろえて貼ってある
        same(`地点 ${stop}：印の、白い縁の上でも、当たる`, [await ink(page, stop, by), await press(stop, by)], ['白', `地点 ${stop} 区間2`]);
      }
      same('重なる所では、番号の小さい区間。横に並べた2つめも、押せる', [await press(0), await press(0, [30, 0])], ['地点 0 区間1', '地点 15 区間7']);
      const cursor = () => page.locator('canvas').first().evaluate((el) => el.style.cursor);
      await page.mouse.move(...(await at(page, 3)));
      same('押せる物の上では、指の形', await until(cursor, 'pointer'), 'pointer');
      // ワープの絵は、ルートの線と地点の下。線の無い所では、ワープに当たる。
      await inside(page, ({ marks }) => {
        window.warps = [];
        marks.onWarp(({ id }) => window.warps.push(id));
      });
      await press(4);
      same('地点の下のワープには、当たらない', await page.evaluate(() => window.warps), []);
      // 続けて置いているあいだは、線の上でも、地面。
      await show(page, { mode: 'place', chosen: null });
      const had = await inside(page, ({ route }) => route.shown().stops.length);
      same('置いているあいだは、線の上にも置ける', [await press(between(4, 5, 0.6)), await inside(page, ({ route }) => [route.shown().stops.length, route.shown().chosen])], ['地面', [had + 1, had]]);
      const put = await stopNow(page, had);
      const want = between(4, 5, 0.6);
      same('押した所に、そのまま置く（どこにも吸い付かない）', [Math.abs(put.at.x - want.x) <= 2, Math.abs(put.at.y - want.y) <= 2], [true, true]);
      same('エラーが無い', page.troubles, []);
      if (engine() !== 'chromium') return;
      const phone = await start(browser, '', PHONE);
      const touch = await touching(phone);
      const tap = async (spot, by) => {
        await phone.waitForTimeout(400);
        const point = await at(phone, spot, by);
        await touch('touchStart', [point]);
        await touch('touchEnd', []);
        await settled(phone);
        return said(phone);
      };
      same('指では、44px まで受ける', [await tap(1, [-19, 8]), await tap(between(1, 2), [15, -10]), await tap(1, [0, 60])], ['地点 1 区間1', '線 1 区間1', '地面']);
    },

    async 'ルート：引っ張って動かす'(browser) {
      const page = await start(browser, '&mode=edit');
      const { mouse } = page;
      await page.evaluate(() => {
        window.escapes = 0;
        document.addEventListener('keydown', ({ key }) => {
          if (key === 'Escape') window.escapes++;
        });
      });
      const eye = await eyes(page);
      const from = await at(page, 1, [6, 3]);
      await mouse.move(...from);
      await mouse.down();
      await mouse.move(from[0] + 60, from[1] - 50, { steps: 6 });
      await settled(page);
      const moved = { x: spotOf(1).x + 60 / 2 ** -0.6, y: spotOf(1).y - 50 / 2 ** -0.6 };
      same('引っ張っているあいだ、地点と線が付いてくる。地図は動かず、値も返さない', [await ink(page, moved, [9, 0]), await ink(page, { x: (moved.x + spotOf(0).x) / 2, y: (moved.y + spotOf(0).y) / 2 }), await ink(page, 1, [9, 0]), await eyes(page), await said(page), (await stopNow(page, 1)).at.x], ['青', '青', '地面', eye, 'まだ何もしていない', -2820]);
      same('つかんだ形', await page.locator('canvas').first().evaluate((el) => el.style.cursor), 'grabbing');
      await page.keyboard.press('Escape');
      await settled(page);
      same('Esc で、元へ戻る。Esc は、ほかへ届かない', [await ink(page, 1, [9, 0]), await ink(page, moved, [9, 0]), await page.evaluate(() => window.escapes)], ['青', '地面', 0]);
      await mouse.move(from[0] + 90, from[1] + 90, { steps: 3 });
      await mouse.up();
      await settled(page);
      same('そのあと動かして離しても、地図も、地点も、動かない', [await eyes(page), await said(page)], [eye, 'まだ何もしていない']);
      await page.keyboard.press('Escape');
      same('引っ張っていないときの Esc は、まわりへ届く', await page.evaluate(() => window.escapes), 1);
      await mouse.move(...from);
      await mouse.down();
      await mouse.move(from[0] + 60, from[1] - 50, { steps: 6 });
      await mouse.up();
      await settled(page);
      const { at: put } = await stopNow(page, 1);
      same('離すと、指した所へ（つかんだ所のずれは、保つ）', [Math.abs(put.x - moved.x) < 1, Math.abs(put.y - moved.y) < 1, (await said(page)).startsWith('動かした 1'), await inside(page, ({ route }) => [route.shown().chosen, route.shown().moving])], [true, true, true, [1, null]]);
      // 曲がり目は動かせて、ワープは動かせない（地図が動く）。
      const drag = async (stop, dx, dy) => {
        await page.waitForTimeout(400);
        const point = await at(page, stop);
        await mouse.move(...point);
        await mouse.down();
        await mouse.move(point[0] + dx, point[1] + dy, { steps: 5 });
        await page.waitForTimeout(120);
        await mouse.up();
        await settled(page);
      };
      await drag(2, 20, 40);
      same('曲がり目も、動く', [(await said(page)).startsWith('動かした 2'), await eyes(page)], [true, eye]);
      await drag(4, 20, 40);
      same('ワープからは、地図が動く', [(await stopNow(page, 4)).at.x, (await eyes(page)) === eye], [-2700, false]);
      await show(page, { mode: 'look' });
      const [seen, words] = [await eyes(page), await said(page)];
      await drag(3, 20, 40);
      same('見ているだけのときは、地図が動く', [(await stopNow(page, 3)).at.x, (await eyes(page)) === seen, await said(page)], [-2480, false, words]);
      // 引っ張っている途中に、点の列が替わった。
      await show(page, { mode: 'edit' });
      await go(page, HERE, -0.6);
      const point = await at(page, 3);
      await mouse.move(...point);
      await mouse.down();
      await mouse.move(point[0] + 40, point[1], { steps: 4 });
      await inside(page, ({ route }) => route.show({ stops: route.shown().stops.slice(0, 9) }));
      await mouse.move(point[0] + 80, point[1], { steps: 4 });
      await mouse.up();
      await settled(page);
      same('途中で点の列が替わったら、もう動かさない', [(await stopNow(page, 3)).at.x, await said(page)], [-2480, words]);
      // 1こまのあいだに起きたこと：動かして、すぐ離す・動かしてすぐ、点の列が替わる。
      const flick = async (stop, change) =>
        inside(page, async ({ route }, [[x, y], swap]) => {
          const field = document.querySelector('[role=application]');
          field.setPointerCapture = () => undefined;
          const send = (type, by) => field.dispatchEvent(new PointerEvent(type, { pointerId: 1, pointerType: 'mouse', button: type === 'pointermove' ? -1 : 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x + by, clientY: y, bubbles: true }));
          send('pointerdown', 0);
          send('pointermove', 10);
          send('pointermove', 50);
          if (swap === null) return send('pointerup', 50);
          route.show(swap === 'look' ? { mode: 'look' } : { stops: route.shown().stops.slice(0, 8) });
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
          const { moving } = route.shown();
          send('pointerup', 50);
          return moving;
        }, [await at(page, stop), change]);
      await flick(3, null);
      await settled(page);
      same('動かして、すぐ離しても、離した所へ', Math.abs((await stopNow(page, 3)).at.x - (-2480 + 50 / 2 ** -0.6)) < 1, true);
      same('動かしてすぐ、見るだけになったら、動かさない', [await flick(5, 'look'), (await stopNow(page, 5)).at.x], [null, -2400]);
      await show(page, { mode: 'edit' });
      same('動かしてすぐ替わった点の列は、動かさない', [await flick(5, 'stops'), (await stopNow(page, 5)).at.x], [null, -2400]);
      same('エラーが無い', page.troubles, []);
    },

    async 'ルート：端まで引っ張る'(browser) {
      const page = await start(browser, '&mode=edit&glass');
      const { mouse } = page;
      const board = await page.getByTestId('board').boundingBox();
      const edge = board.x + board.width;
      const before = await look(page);
      const point = await at(page, 1);
      await mouse.move(...point);
      await mouse.down();
      await mouse.move(edge - 60, point[1], { steps: 8 });
      // 板の下へは入らず、見えている端で止まって、地図が送られる。
      await until(async () => (await look(page)).x < before.x - 300, true);
      const { box } = await inside(page, ({ stage }) => stage.look());
      await mouse.move(point[0], point[1], { steps: 4 });
      await page.waitForTimeout(150);
      const rest = await eyes(page);
      await page.waitForTimeout(250);
      same('端から戻すと、送るのをやめる', await eyes(page), rest);
      await mouse.move(edge - 200, point[1] + 5, { steps: 4 });
      await page.waitForTimeout(200);
      await mouse.up();
      await settled(page);
      const { at: put } = await stopNow(page, 1);
      const now = await inside(page, ({ stage }) => stage.look());
      const inner = (put.x - now.box[0]) * 2 ** now.zoom;
      same(`板の下で離しても、見えている端の、印が切れない所に置く（${Math.round(inner)}px）`, [inner >= 13, inner < 40, box[0] < before.x], [true, true, true]);
      same('地図の外までは、送れない', await (async () => {
        const grab = await at(page, 1);
        await go(page, put, -0.6);
        const [x, y] = await at(page, put);
        await mouse.move(x, y);
        await mouse.down();
        await mouse.move(edge - 60, 4, { steps: 4 });
        await page.waitForTimeout(6000);
        await mouse.up();
        await settled(page);
        const { at: last } = await stopNow(page, 1);
        return [grab.length, last.x >= -8192, last.y >= -3584];
      })(), [2, true, true]);
      // 端のすぐ近く（6px）にあった地点は、まっすぐ下へ動かしても、横へ跳ねない。
      await show(page, { mode: 'edit' });
      await go(page, spotOf(5), -0.6);
      const [near] = await at(page, 5);
      await go(page, { x: spotOf(5).x + (near - edge - 6) / 2 ** -0.6, y: spotOf(5).y }, -0.6);
      const by = await at(page, 5);
      await mouse.move(...by);
      await mouse.down();
      await mouse.move(by[0], by[1] + 60, { steps: 6 });
      await mouse.up();
      await settled(page);
      const { at: straight } = await stopNow(page, 5);
      same('端のすぐ近くの地点は、動かし始めに、跳ねない', [Math.round(by[0] - edge), Math.abs(straight.x - spotOf(5).x) * 2 ** -0.6 <= 1, straight.y > spotOf(5).y], [6, true, true]);
      await show(page, { stops: await inside(page, ({ route }) => route.shown().stops.map((one, n) => (n === 5 ? { ...one, at: { ...one.at, x: -2400, y: 1820 } } : one))) });
      // 途中で、引っ張れなくなった。指を離す前に端へ寄せても、地図は動かない。
      for (const [what, to] of Object.entries({ '点の列が替わった': 'stops', '見るだけになった': 'look', 'ルートを外した': 'off' })) {
        await show(page, { mode: 'edit' });
        await go(page, spotOf(5), -0.6);
        const [x, y] = await at(page, 5);
        await mouse.move(x, y);
        await mouse.down();
        await mouse.move(x + 40, y, { steps: 4 });
        await settled(page);
        const held = await inside(page, ({ route }) => route.shown().moving);
        await inside(page, ({ route, showRoute }, way) => (way === 'off' ? showRoute(false) : route.show(way === 'look' ? { mode: way } : { stops: [...route.shown().stops] })), to);
        await settled(page);
        const still = await eyes(page);
        await mouse.move(edge - 60, y, { steps: 8 });
        await page.waitForTimeout(300);
        same(`${what}あとは、端へ寄せても、地図を送らない`, [held, await inside(page, ({ route }) => route.shown().moving), await eyes(page)], [5, null, still]);
        await mouse.up();
        await settled(page);
      }
      same('エラーが無い', page.troubles, []);
      if (engine() !== 'chromium') return;
      const phone = await start(browser, '&mode=edit', PHONE);
      const touch = await touching(phone);
      await go(phone, spotOf(1), -0.6);
      const eye = await eyes(phone);
      const finger = await at(phone, 1, [12, 12]);
      const to = (dx, dy) => [finger[0] + dx, finger[1] + dy];
      await touch('touchStart', [finger]);
      for (const by of [12, 30, 50]) await touch('touchMove', [to(by, by)]);
      await settled(phone);
      same('指でも、動かせる。地図は、動かない', [await inside(phone, ({ route }) => route.shown().moving), await eyes(phone)], [1, eye]);
      await touch('touchStart', [to(50, 50), [60, 600]]);
      for (const by of [0, 30, 60]) await touch('touchMove', [to(50 - by, 50), [60, 600 + by]]);
      await settled(phone);
      same('2本めの指が触ると、元へ戻って、寄り引きになる', [await inside(phone, ({ route }) => route.shown().moving), (await stopNow(phone, 1)).at.x, (await eyes(phone)) === eye], [null, -2820, false]);
      await touch('touchEnd', []);
      await go(phone, spotOf(1), -0.6);
      const again = await at(phone, 1);
      await touch('touchStart', [again]);
      for (const by of [12, 40]) await touch('touchMove', [[again[0] + by, again[1]]]);
      await touch('touchCancel', []);
      await settled(phone);
      same('途中で取り上げられたら、元へ戻る', [(await stopNow(phone, 1)).at.x, await said(phone)], [-2820, 'まだ何もしていない']);
      await touch('touchStart', [again]);
      for (const by of [12, 40]) await touch('touchMove', [[again[0] + by, again[1]]]);
      await touch('touchEnd', []);
      await settled(phone);
      same('離せば、動く', (await stopNow(phone, 1)).at.x > -2820, true);
    },

    async 'ルート：選んだ地点の、名前と数とキー'(browser) {
      for (const { name, text = '', ...options } of [{ name: 'PC' }, { name: 'スマホ', ...PHONE, isMobile: engine() === 'chromium' ? true : undefined }, { name: '320px', width: 320, height: 640 }, { name: '低い画面', width: 740, height: 360 }, { name: '字を2倍', width: 390, height: 844, text: '200%' }]) {
        const page = await start(browser, '&mode=edit', options);
        await page.evaluate((by) => (document.documentElement.style.fontSize = by), text);
        const tool = page.getByRole('group', { name: '選んだ地点' });
        same(`${name}：選んでいなければ、出ない`, await tool.count(), 0);
        await go(page, spotOf(1), -0.6);
        await show(page, { chosen: 1 });
        const mark = tool.getByRole('button', { name: '区間1の敵地点1：門の前（予定4体）' });
        const [box, [x, y]] = [await mark.boundingBox(), await at(page, 1)];
        same(`${name}：名前を持ち、印に重なる`, [Math.abs(box.x + box.width / 2 - x) <= 1, Math.abs(box.y + box.height / 2 - y) <= 1], [true, true]);
        const [less, more] = [tool.getByRole('button', { name: '1体減らす' }), tool.getByRole('button', { name: '1体増やす' })];
        await more.click();
        await more.click();
        await less.click();
        same(`${name}：押すと、1つずつ変わる`, [(await stopNow(page, 1)).plannedCount, await said(page), await tool.getByRole('status').textContent()], [5, '数 1 5', '予定5体']);
        await until(() => tool.evaluate((el) => el.getAnimations({ subtree: true }).length), 0); // 押して縮んだ形が、戻り終わるまで
        const boxes = [await less.boundingBox(), await more.boundingBox()];
        const side = options.hasTouch ? 44 : 32;
        same(`${name}：印の両どなりに出て、${side}px より小さくない。印は、隠さない`, [boxes.every(({ width, height }) => width >= side && height >= side), boxes[0].x + boxes[0].width <= x - 13, boxes[1].x >= x + 13, await overflow(page)], [true, true, true, 0]);
        // 横に並べた2つめのワープは、並べた所に。
        await show(page, { chosen: 15 });
        const second = await tool.getByRole('button').boundingBox();
        same(`${name}：同じ場所の2つめのワープは、横に並べた印に重なる`, Math.round(second.x + second.width / 2 - (await at(page, 0))[0]), text ? 52 : 26);
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
      const page = await start(browser, '&mode=edit');
      const tool = page.getByRole('group', { name: '選んだ地点' });
      await show(page, { chosen: 1 });
      const mark = tool.getByRole('button').nth(1);
      // マウスを乗せたあとの、地の色と、その濃さ（0〜255）。
      const plus = tool.getByRole('button', { name: '1体増やす' });
      const face = () => plus.evaluate(async (el) => {
        const color = () => getComputedStyle(el).backgroundColor;
        color();
        await Promise.all(el.getAnimations().map((one) => one.finished.catch(() => {})));
        const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d');
        pen.fillStyle = color();
        pen.fillRect(0, 0, 1, 1);
        return { color: color(), alpha: pen.getImageData(0, 0, 1, 1).data[3] };
      });
      const off = await face();
      await plus.hover();
      const on = await face();
      same('＋にマウスを乗せると、色が替わる。下の地図は、透けない', [on.color !== off.color, off.alpha, on.alpha], [true, 255, 255]);
      await page.mouse.move(2, 2);
      await mark.focus();
      const eye = await eyes(page);
      const px = 1 / 2 ** -0.6;
      await page.evaluate(() => {
        window.held = [];
        addEventListener('keydown', (event) => event.key.startsWith('Arrow') && window.held.push(event.defaultPrevented));
      });
      await page.keyboard.press('ArrowRight');
      await page.keyboard.press('Shift+ArrowUp');
      await page.keyboard.press('Alt+ArrowDown');
      same('矢印のキーで、ページは、送られない。ほかのキーと一緒なら、ブラウザに任せる', await page.evaluate(() => window.held), [true, true, false]);
      const { at: put } = await stopNow(page, 1);
      same('矢印のキーで動く。Shift で、大きく。地図は、動かない', [Math.abs(put.x - (-2820 + 8 * px)) < 0.2, Math.abs(put.y - (2200 - 40 * px)) < 0.2, await eyes(page)], [true, true, eye]);
      await page.keyboard.press('+');
      await page.keyboard.press('-');
      await page.keyboard.press('-');
      same('＋と−のキーで、数が変わる。焦点は、残る', [(await stopNow(page, 1)).plannedCount, await page.evaluate(() => document.activeElement.getAttribute('aria-label'))], [3, '区間1の敵地点1：門の前（予定3体）']);
      await page.keyboard.press('Enter');
      same('Enter は、押したのと同じ', await said(page), '地点 1 区間1');
      // 限り。焦点が無くならないように、押せる形のまま、変わらない。
      for (const [stop, name, count] of [[5, '1体減らす', 0], [6, '1体増やす', 999]]) {
        await show(page, { chosen: stop });
        const button = tool.getByRole('button', { name });
        await button.focus();
        await page.keyboard.press('Enter');
        same(`${count} で止まる`, [await button.getAttribute('aria-disabled'), (await stopNow(page, stop)).plannedCount], ['true', count]);
      }
      // 数のボタンが消えるとき、焦点は、その地点に残る。
      for (const { name, change } of [{ name: '見るだけになった', change: { mode: 'look' } }, { name: '数の無い地点に替わった', change: { chosen: 2 } }]) {
        await show(page, { chosen: 1, mode: 'edit' });
        await tool.getByRole('button', { name: '1体増やす' }).focus();
        await show(page, change);
        const held = () => page.evaluate(() => [document.activeElement.closest('[role=group]')?.getAttribute('aria-label'), document.activeElement.getAttribute('aria-label')?.slice(0, 3)].join());
        same(`${name}とき、「1体増やす」にあった焦点は、地点へ`, await until(held, '選んだ地点,区間1'), '選んだ地点,区間1');
      }
      // 地図の絵の端では、もう動かない。同じ場所を、値として返さない。はじめの1度は、外に置いた点が、端へ来る。
      await inside(page, ({ route }) => {
        window.edits = 0;
        route.onEdit(() => window.edits++);
        route.show({ stops: route.shown().stops.map((one, n) => (n === 12 ? { ...one, at: { ...one.at, x: -9000 } } : one)), chosen: 12, mode: 'edit' });
      });
      await settled(page);
      await tool.getByRole('button').nth(1).focus();
      const edits = [];
      for (const key of ['ArrowLeft', 'ArrowLeft', 'Shift+ArrowLeft', 'ArrowRight']) {
        await page.keyboard.press(key);
        edits.push(await page.evaluate(() => window.edits));
      }
      same('地図の端で、外へ動かしても、値を返さない', edits, [1, 1, 1, 2]);
      await go(page, HERE, -0.6);
      // 見えている所の外へ、キーで動かすと、地図が付いてくる。
      await show(page, { chosen: 3 });
      await tool.getByRole('button').nth(1).focus();
      for (let i = 0; i < 14; i++) await page.keyboard.press('Shift+ArrowDown');
      await settled(page);
      const { at: far } = await stopNow(page, 3);
      const { box } = await inside(page, ({ stage }) => stage.look());
      same('見えなくなる所まで動かすと、地図が付いてくる', [far.y > box[1] && far.y < box[3], (await eyes(page)) === eye], [true, false]);
      // 印と、そのまわりは、地図が受ける。
      await go(page, HERE, -0.6);
      await show(page, { chosen: 1, mode: 'place' });
      const [x, y] = await pointOf(page, put);
      await page.waitForTimeout(400);
      await page.mouse.click(x + 14, y + 36);
      await settled(page);
      same('選んだ地点のすぐ下にも、次の点を置ける', await inside(page, ({ route }) => route.shown().chosen), 17);
      await show(page, { chosen: 1, mode: 'edit' });
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 50, y, { steps: 4 });
      await settled(page);
      same('引っ張っているあいだは、ボタンを出さない', await tool.evaluate((el) => getComputedStyle(el).opacity), '0');
      await page.mouse.up();
      await settled(page);
      same('離すと、動かした先に出る', [await tool.evaluate((el) => getComputedStyle(el).opacity), Math.abs((await mark.boundingBox()).x + 23 - x - 50) <= 1], ['1', true]);
      await show(page, { chosen: 0 });
      same('ワープは、名前だけ', [await tool.getByRole('button').count(), await tool.getByRole('button').getAttribute('aria-label')], [1, '区間1の始まり：試験の広場']);
      const named = () => tool.getByRole('button').getAttribute('aria-label');
      await show(page, { chosen: 11 });
      same('いまの地図に無いワープは、そう言う', await named(), '区間5の始まり（いまの地図に、ありません）');
      // 地図を止めたら、前に届いたワープのデータも、使わない。戻ったら、取り直す。
      const called = () => inside(page, ({ route }) => route.nameOf(11));
      await inside(page, ({ maps }) => maps.tell('stopped'));
      const paused = await called();
      await inside(page, ({ maps }) => maps.tell('ready'));
      same('地図を止めているあいだは、無いと言わない。戻ったら、言い直す', [paused, await until(called, '区間5の始まり（いまの地図に、ありません）')], ['区間5の始まり', '区間5の始まり（いまの地図に、ありません）']);
      const swap = (stop, warp) => inside(page, ({ route }, [to, id]) => route.show({ stops: route.shown().stops.map((one, n) => (n === to ? { ...one, warp: id } : one)), chosen: to }), [stop, warp]);
      await swap(11, 'b');
      await settled(page);
      same('いまあるワープに替えたら、もう言わない', await named(), '区間5の始まり');
      // ワープのデータが、まだ届いていない地図。
      await swap(9, 'gone');
      await inside(page, ({ stage, maps }) => {
        const wait = new Promise((done) => (window.free = done));
        maps.waits = (path) => (path.startsWith('/warps/') ? wait : null);
        stage.show('3');
      });
      await settled(page);
      same('ワープのデータが届くまでは、無いと言わない', await until(named, '区間4の始まり：別の地図の広場'), '区間4の始まり：別の地図の広場');
      await page.evaluate(() => window.free());
      same('届いたら、言い直す', await until(named, '区間4の始まり：別の地図の広場（いまの地図に、ありません）'), '区間4の始まり：別の地図の広場（いまの地図に、ありません）');
      // 届かなかったワープのデータは、地図が届き直したときに、頼み直す。
      await inside(page, ({ maps }) => {
        maps.loses = (path) => path.startsWith('/warps/');
        maps.tell('stopped');
        maps.tell('ready');
      });
      await settled(page);
      const missed = await named();
      await inside(page, ({ maps }) => {
        maps.loses = () => false;
        maps.tell('ready');
      });
      same('ワープのデータが届かなければ、無いとは言わない。地図が届き直したら、頼み直して、言い直す', [missed, await until(named, '区間4の始まり：別の地図の広場（いまの地図に、ありません）')], ['区間4の始まり：別の地図の広場', '区間4の始まり：別の地図の広場（いまの地図に、ありません）']);
      await inside(page, ({ stage }) => stage.show('1'));
      await swap(11, 'gone');
      await settled(page);
      await tool.getByRole('button').focus();
      await show(page, { chosen: 9 });
      same('ほかの地図の地点は、出ない。焦点は、地図の中に残る', [await tool.count(), await until(() => page.evaluate(() => document.activeElement.closest('[data-map]') !== null), true)], [0, true]);
      same('エラーが無い', page.troubles, []);
    },

    async 'ルート：絵1枚に描く'(browser) {
      const list = async (query = '', options = {}) => {
        const page = await open(browser, { url: `${HOME}?map&pictures${query}`, ...options });
        await until(() => page.evaluate(() => window.sampleMap !== undefined), true);
        return page;
      };
      /** 絵ごとの、大きさ・青い画素の数・左上の角の色。描いていないものと、まだ載っていないもの（抜かすと、every が、1枚も無くても true になる）は、null。canvas が汚れていれば、ここで落ちる。 */
      const seen = (page, from = 0, to = 6) =>
        page.locator('canvas').evaluateAll((all, [a, b]) =>
          Array.from({ length: b - a }, (_, i) => {
            const canvas = all[a + i];
            if (canvas === undefined || (canvas.width === 300 && canvas.height === 150)) return null;
            const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
            let blue = 0;
            for (let i = 0; i < data.length; i += 4) if (Math.hypot(data[i] - 36, data[i + 1] - 86, data[i + 2] - 230) < 30) blue++;
            return { size: [canvas.width, canvas.height], blue, corner: Array.from(data.slice(0, 3)) };
          }), [from, to]);
      const isPainted = async (page, from, to) => (await seen(page, from, to)).every((one) => one !== null && one.blue > 60);
      const isGround = ({ corner: [r, g, b] }) => g > r + 15 && g > b;
      const asked = (page) => page.evaluate(() => window.sampleMap.maps.asked.length);
      /** 頼んだものが、全部届いて、描き終わるまで待つ。 */
      const quiet = (page) =>
        inside(page, async ({ maps }) => {
          for (let same = 0, last = -1; same < 15; last = maps.asked.length) {
            await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 20)));
            same = maps.flying === 0 && maps.asked.length === last ? same + 1 : 0;
          }
        });
      const page = await list('', { deviceScaleFactor: 2 });
      await until(() => isPainted(page), true);
      const first = await seen(page);
      const boxes = await page.locator('canvas').evaluateAll((all) => all.slice(0, 6).map((one) => [one.clientWidth * 2, one.clientHeight * 2]));
      same('画面の細かさで描き、地面と、線と地点がある', [first.map(({ size }) => size), first.every(isGround)], [boxes, true]);
      same('名前を持つ。隣に文のあるものは、読み上げない', [await page.getByRole('img').count(), await page.getByRole('img', { name: '区間1' }).count()], [2, 1]);
      same('見える所の近くだけを描く', (await seen(page, 45, 50)).every((one) => one === null), true);
      await page.locator('canvas').last().scrollIntoViewIfNeeded();
      await until(() => isPainted(page, 44, 50), true);
      await quiet(page);
      const count = await asked(page);
      same(`一覧の50枚で、同じマスを、2度頼まない（${count}）`, count, await page.evaluate(() => new Set(window.sampleMap.maps.asked).size));
      // 止めたら、線と地点だけで描き直し、戻ったら、地面も戻る。
      const corners = async () => (await seen(page, 46, 50)).map((one) => isGround(one));
      await page.evaluate(() => window.sampleMap.maps.tell('stopped'));
      await until(async () => JSON.stringify(await corners()), JSON.stringify([false, false, false, false]));
      same('地図を止めているあいだは、線と地点だけ', [await isPainted(page, 46, 50), await corners(), await asked(page)], [true, [false, false, false, false], count]);
      await page.evaluate(() => window.sampleMap.maps.tell('ready'));
      same('戻ったら、地面も戻る', await until(async () => JSON.stringify(await corners()), JSON.stringify([true, true, true, true])), JSON.stringify([true, true, true, true]));
      // 描いた絵の枠だけを写して、行に置く：広い行・狭めた行・大きさを決め忘れたとき。
      const fit = await page.locator('canvas').first().evaluate((el) => {
        const [row, copy] = [document.createElement('div'), el.cloneNode()];
        row.append(copy);
        el.parentElement.append(row);
        const widthIn = (room, own) => {
          [row.style.cssText, copy.style.cssText] = [`display: flex; width: ${room}px`, own];
          return copy.clientWidth;
        };
        copy.classList.remove('h-80', 'w-full');
        const widths = [widthIn(600, 'flex: 1; height: 50px'), widthIn(100, 'flex: 1; height: 50px'), widthIn(600, '')];
        row.remove();
        return widths;
      });
      same('描いた画素の数は、枠の大きさに効かない（効くと、描くたびに広がる）。狭い行では、縮む', fit, [600, 100, 0]);
      same('エラーが無い', page.troubles, []);

      // 遅い通信：同時に頼むのは8つまで。描く前に離れたものは、やめる。
      const slow = await list('&slow=1500');
      await until(() => slow.evaluate(() => window.sampleMap.maps.flying > 0), true);
      let most = 0;
      for (let i = 0; i < 10; i++) {
        most = Math.max(most, await slow.evaluate(() => window.sampleMap.maps.flying));
        await slow.waitForTimeout(30);
      }
      same('同時に頼むのは、8つまで', most <= 8, true);
      await slow.locator('canvas').last().scrollIntoViewIfNeeded();
      await until(() => slow.evaluate(() => window.sampleMap.maps.cancelled > 0), true);
      await until(() => isPainted(slow, 46, 50), true);
      same('送った先を描く。通り過ぎた所は、描かない', (await seen(slow, 14, 22)).every((one) => one === null), true);
      await slow.locator('canvas').first().scrollIntoViewIfNeeded();
      await until(() => slow.evaluate(() => window.sampleMap.maps.flying > 0), true);
      await inside(slow, ({ show: hide }) => hide(false));
      same('外したら、頼んだものも、やめる', await until(() => slow.evaluate(() => window.sampleMap.maps.flying), 0), 0);
      same('エラーが無い', slow.troubles, []);

      // 1枚ずつ、じかに頼む。`right`・`tall`：いちばん右と、上下の青い画素の、端からの長さ。`digits`：まん中の横1列の、いちばん左の菱形の中にある、白い画素の数。`sum`：絵が同じかを見る数。
      const one = await list();
      const paint = (width, height, stops, range = null) =>
        inside(one, async ({ pictures }, [size, all, some]) => {
          const canvas = document.createElement('canvas');
          const how = await Promise.race([pictures.paint(canvas, { ...size, stops: all, range: some, ratio: 1 }, new AbortController().signal), new Promise((done) => setTimeout(done, 20_000, '描き終わらない'))]);
          if (how !== 'ground') return { how };
          const { data } = canvas.getContext('2d').getImageData(0, 0, size.width, size.height);
          const isBlue = (i) => Math.hypot(data[i] - 36, data[i + 1] - 86, data[i + 2] - 230) < 30;
          let most = 0;
          const rows = [];
          for (let i = 0; i < data.length; i += 4) {
            if (!isBlue(i)) continue;
            most = Math.max(most, (i / 4) % size.width);
            rows.push(Math.floor(i / 4 / size.width));
          }
          const row = Array.from({ length: size.width }, (_, x) => (Math.floor(size.height / 2) * size.width + x) * 4);
          const step = row.slice(row.findIndex(isBlue)).slice(0, 26);
          return { how, right: size.width - 1 - most, tall: [rows[0], size.height - 1 - rows.at(-1)], digits: step.filter((i) => Math.min(data[i], data[i + 1], data[i + 2]) > 200).length, sum: data.reduce((sum, v) => (sum * 31 + v) | 0, 0) };
        }, [{ width, height }, stops, range]);
      const at_ = (x, y) => ({ map: '1', floor: null, x, y });
      const warp = (x, y) => ({ kind: 'warp', warp: 'a', at: at_(x, y), name: null });
      const group = (x, y) => ({ kind: 'enemyGroup', at: at_(x, y), name: null, plannedCount: 1 });
      const same3 = [-700, 0, 700].flatMap((y) => [warp(3000, 2000), group(-1000, 2000 + y)]);
      const [stacked, single] = [await paint(240, 160, same3), await paint(240, 160, same3, { first: 2, last: 2 })];
      const isClear = ({ right }) => right >= 2 && right <= 24;
      same(`右の端に並べた3つのワープが、切れない。1つの区間だけの絵では、ずらさない（${stacked.right}・${single.right}）`, [isClear(stacked), isClear(single)], [true, true]);
      same('1つの区間の絵は、その区間だけのルートの絵と、同じ', single.sum, (await paint(240, 160, same3.slice(4))).sum);
      // 縦に長いルートを、低い絵に入れる：上と下の端のワープの印が、切れない（枠に触れていない）。
      const { tall } = await paint(200, 60, [warp(1000, -1000), warp(1000, 5000)]);
      same(`縦に長いルートの、上と下の端の印が、切れない（${tall}）`, tall.every((far) => far >= 1 && far <= 12), true);
      const pair = [warp(-1000, 2000), group(3000, 2000)];
      same('小さな絵には、区間の番号を書かない。大きな絵には、書く', [(await paint(240, 160, pair)).digits, (await paint(480, 320, pair)).digits > 0], [0, true]);
      // 1枚に時間のかかる機械のまね：時計を、聞くたびに 10 ミリ秒進める。描いた回（setTimeout の番）が、1枚ごとに違う。
      await paint(240, 160, same3);
      const turns = await inside(one, async ({ pictures }, stops) => {
        const [real, later] = [performance.now.bind(performance), window.setTimeout.bind(window)];
        let [late, turn] = [0, 0];
        performance.now = () => real() + (late += 10);
        window.setTimeout = (act, ...more) => later(() => { turn++; act(); }, ...more);
        const drawn = [1, 2, 3].map(() => pictures.paint(document.createElement('canvas'), { width: 240, height: 160, ratio: 1, stops, range: null }, new AbortController().signal).then(() => turn));
        const got = await Promise.race([Promise.all(drawn), new Promise((done) => later(done, 10_000, null))]);
        delete performance.now;
        window.setTimeout = later;
        return got === null ? '描き終わらない' : new Set(got).size;
      }, same3);
      same('1枚に時間がかかれば、1度に1枚ずつ描く。止まったままにならない', turns, 3);
      same('とても大きな絵も、描き終わる（後ろの絵を、待たせたままにしない）', [(await paint(3840, 2160, [warp(-3000, 2000), group(2000, 4500)])).how, (await paint(240, 160, same3)).how], ['ground', 'ground']);

      // 閉じた箱の中で載せて、あとから開く。
      await inside(one, ({ show: put }) => put(false));
      await until(() => one.locator('canvas').count(), 0);
      await inside(one, ({ show: put }) => {
        document.body.style.width = '0';
        put(true);
      });
      await until(() => one.locator('canvas').count(), 50);
      await quiet(one);
      const shut = await seen(one, 0, 1);
      await one.evaluate(() => (document.body.style.width = ''));
      same('大きさの無い所に載せたものは、大きさが出来たら、描く', [shut, await until(() => isPainted(one, 0, 1), true)], [[null], true]);
      // 大きさを測る前に、開く：測ったときには、もう大きさがある。
      await inside(one, ({ show: put }) => put(false));
      await until(() => one.locator('canvas').count(), 0);
      await inside(one, async ({ show: put }) => {
        const [frame, held] = [window.requestAnimationFrame, []];
        window.requestAnimationFrame = (act) => -held.push(act);
        document.body.style.width = '0';
        put(true);
        await new Promise((done) => setTimeout(done, 600)); // 載って、見える所に近いと分かるまで（早すぎても、落ちはしない）
        document.body.style.width = '';
        window.requestAnimationFrame = frame;
        for (const act of held) frame(act);
      });
      same('大きさを測る前に開いても、描く', await until(() => isPainted(one, 0, 6), true), true);
      const fits = () => one.locator('canvas').evaluateAll((all) => all.slice(0, 6).map((canvas) => [canvas.clientWidth, canvas.width, canvas.height === canvas.clientHeight]));
      const wide = await fits();
      await one.evaluate(() => (document.body.style.width = '60%'));
      const isRedrawn = async () => (await fits()).every(([own, drawn, isAsTall]) => own === drawn && isAsTall) && (await isPainted(one, 0, 6));
      same('幅が替わったら、その大きさで描き直す', [await until(isRedrawn, true), (await fits()).map(([own], i) => own < wide[i][0])], [true, [true, false, true, true, true, true]]);
      await one.evaluate(() => (document.body.style.width = ''));
      await until(isRedrawn, true);
      await one.locator('canvas').first().evaluate((el) => (el.style.height = '160px'));
      same('高さだけが替わっても、描き直す', await until(isRedrawn, true), true);
      await one.locator('canvas').first().evaluate((el) => (el.style.height = ''));
      // 電波が無くなってから、大きさが替わる（スマホの向き）：ちょうどよい細かさのマスは、届かない。前に描いた細かさのマスで、描く。
      const kept = await inside(one, async ({ pictures, maps }, stops) => {
        const own = new pictures.constructor(maps);
        const drawn = async (width, height) => {
          const [canvas, asked] = [document.createElement('canvas'), maps.asked.length];
          const how = await Promise.race([own.paint(canvas, { stops, range: null, width, height, ratio: 1 }, new AbortController().signal), new Promise((done) => setTimeout(done, 20_000, '描き終わらない'))]);
          const { data } = canvas.getContext('2d').getImageData(0, 0, width, height);
          let green = 0;
          for (let i = 0; i < data.length; i += 4) if (data[i + 1] > data[i] + 15 && data[i + 1] > data[i + 2]) green++;
          return [how, green / (width * height) > 0.7, maps.asked.length > asked];
        };
        const first = await drawn(480, 320);
        maps.loses = () => true;
        const all = [first, await drawn(960, 640), await drawn(240, 160)];
        maps.loses = () => false;
        return all;
      }, same3);
      same('マスが届かなくても、前に描いた細かさのマスで、地面を描く', kept, [['ground', true, true], ['ground', true, true], ['ground', true, true]]);
      // もっと広い絵では、届いているマスが、一部だけ。まだ無い所は薄い面、地図の外だけが濃い色。
      const partly = await inside(one, async ({ pictures, maps }, [near, wide]) => {
        const own = new pictures.constructor(maps);
        const drawn = async (stops) => {
          const canvas = document.createElement('canvas');
          const how = await Promise.race([own.paint(canvas, { stops, range: null, width: 480, height: 320, ratio: 1 }, new AbortController().signal), new Promise((done) => setTimeout(done, 20_000, '描き終わらない'))]);
          const { data } = canvas.getContext('2d').getImageData(0, 0, 480, 320);
          const probe = Object.assign(document.createElement('i'), { style: 'color: var(--color-wash)' });
          document.body.append(probe);
          const wash = getComputedStyle(probe).color.match(/\d+/g).map(Number);
          probe.remove();
          const share = (is) => {
            let count = 0;
            for (let i = 0; i < data.length; i += 4) if (is(data[i], data[i + 1], data[i + 2])) count++;
            return count / (480 * 320);
          };
          const isLike = (to) => (r, g, b) => Math.hypot(r - to[0], g - to[1], b - to[2]) < 8;
          // 左の端の列は、地図の外。
          return { how, left: isLike([16, 23, 31])(...data.slice(160 * 480 * 4, 160 * 480 * 4 + 3)), dark: share(isLike([16, 23, 31])), wash: share(isLike(wash)), green: share((r, g, b) => g > r + 15 && g > b) };
        };
        await drawn(near);
        maps.loses = () => true;
        const got = await drawn(wide);
        maps.loses = () => false;
        return got;
      }, [same3, [warp(-8000, 3000), group(8000, 3000)]]);
      // 地図の外は、左右の端の、合わせて 14%。
      same(`マスが一部だけのときは、無い所を薄い面に、地図の外だけを濃い色にする（${partly.dark.toFixed(3)}）`, [partly.how, partly.left, Math.abs(partly.dark - 0.138) < 0.02, partly.wash > 0.6, partly.green > 0.05], ['ground', true, true, true, true]);
      const font = await inside(one, async ({ pictures, maps }, stops) => {
        const order = { stops, range: null, width: 240, height: 160, ratio: 1 };
        const drawn = async (own) => [await Promise.race([own.paint(document.createElement('canvas'), order, new AbortController().signal), new Promise((done) => setTimeout(done, 20_000, '描き終わらない'))]), own.turn()];
        const inTime = await drawn(new pictures.constructor(maps));
        const arrive = [];
        document.fonts.load = () => new Promise((done) => arrive.push(done));
        const own = new pictures.constructor(maps);
        const without = await drawn(own);
        delete document.fonts.load;
        for (const done of arrive) done([]);
        await new Promise((done) => setTimeout(done));
        return [inTime, without, own.turn()];
      }, same3);
      same('数字の書体が届かなくても、描く。遅れて届いたときだけ、描き直す', font, [['ground', 0], ['ground', 0], 1]);
      same('エラーが無い', one.troubles, []);

      // 画面の束の CSS を待つあいだに、一覧が出る：大きさの見張りの中で測ると、WebKit が注意を出す。
      const styled = await list();
      await styled.route('**/late.css', async (route) => {
        await new Promise((done) => setTimeout(done, 400));
        await route.fulfill({ contentType: 'text/css', body: '' }).catch(() => undefined);
      });
      await inside(styled, ({ show: put }) => put(false));
      await until(() => styled.locator('canvas').count(), 0);
      await inside(styled, ({ show: put }) => {
        window.loops = [];
        addEventListener('error', ({ message }) => window.loops.push(message));
        const link = Object.assign(document.createElement('link'), { rel: 'stylesheet', href: '/late.css', onload: () => (window.hasCss = true) });
        document.head.append(link);
        put(true);
      });
      await until(() => styled.evaluate(() => window.hasCss === true), true);
      await until(() => isPainted(styled), true);
      same('CSS を待つあいだに出しても、ブラウザが、注意を出さない', [await styled.evaluate(() => window.loops), styled.troubles], [[], []]);

      // 絵が、1枚も届かない。届くようになったら、描き直す。
      const lost = await list();
      await until(() => isPainted(lost, 0, 4), true);
      // 外し終わってから、出し直す（外す前に出すと、何も替わらなかったことになり、描いた絵が残る）。
      await inside(lost, ({ show: put }) => put(false));
      await until(() => lost.locator('canvas').count(), 0);
      await inside(lost, ({ maps, show: put }) => {
        maps.loses = () => true;
        put(true);
      });
      const flat = (one) => one !== null && !isGround(one);
      await until(async () => (await seen(lost, 0, 4)).every(flat), true);
      same('届かないときも、線と地点を描く', [await isPainted(lost, 0, 4), (await seen(lost, 0, 4)).every(flat)], [true, true]);
      await inside(lost, ({ maps }) => {
        maps.loses = () => false;
        maps.tell();
      });
      same('届くようになったら、地面も描く', await until(async () => (await seen(lost, 0, 4)).every((one) => one !== null && isGround(one)), true), true);
      same('エラーが無い', lost.troubles, []);
    },
  };
}
