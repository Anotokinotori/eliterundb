// 地図の印（src/map/map-marks.ts）の、見本の画面（sample/map-marks.tsx）での確かめ（DK-0180〜DK-0184）。look.mjs が、ほかの確かめと一緒に走らせる。
//
// 印の絵は、種類ごとに1色。「描いてある所」は、地図の面の色で見て、「言う所」は、台の `look()` から計算する。
import { calm, drawn, inside, PHONE, touching } from './look-map.mjs';

/** 見本の、決まった所にある印。 */
const [A, NEAR, B, C] = [{ x: -3000, y: 2000 }, { x: -2985, y: 2000 }, { x: -2700, y: 2000 }, { x: -3300, y: 2000 }];
const [ENEMY, CAVE_ENEMY, YARD_ENEMY] = [{ x: -3000, y: 2400 }, { x: -150, y: 300 }, { x: -150, y: 200 }];
/** 地下の階の、ワープとみんなの敵群と、その近くの、地上のもの。 */
const [CAVE, YARD, CAVE_PLACE, YARD_PLACE] = [{ x: -100, y: 250 }, { x: -250, y: 200 }, { x: -20, y: 330 }, { x: -250, y: 330 }];
/** 神像・敵の印・みんなの敵群が、重なる所。新しい版で増える敵。同じ場所にある、7つの敵。 */
const [PILE, NEW_ENEMY, SEVEN] = [{ x: -2600, y: 2800 }, { x: -3200, y: 2400 }, { x: -2200, y: 1300 }];
/** 真ん中からの、見る所：敵の絵の、字の無い角・ひし形の中・割合の輪・地下の札の、敵の印とワープでの場所。 */
const [CORNER, DIAMOND, RING, BADGE, WARP_BADGE] = [[9, 9], [0, -10], [-20, 0], [11, 7.5], [9, 5.5]];
const HERE = { x: -3000, y: 2200 };
const INKS = { ワープ: [38, 217, 217], 神像: [38, 128, 217], 秘境: [217, 89, 38], 敵: [217, 38, 38], 輪: [122, 13, 88], 新しい敵: [128, 38, 217] };
/** その色に、いちばん近い印の名前。どれからも遠ければ、暗い所か、地面。 */
const nameOf = (color) => {
  const far = ([r, g, b]) => Math.hypot(r - color[0], g - color[1], b - color[2]);
  const [name, ink] = Object.entries(INKS).sort((a, b) => far(a[1]) - far(b[1]))[0];
  return far(ink) < 60 ? name : Math.max(...color) < 62 ? '丸' : '地面';
};
/** 地図の面の、その点の色。層が、上の別の canvas にあれば、重ねた色。 */
export const colorAt = (page, point) =>
  page.evaluate(([x, y]) => {
    let color = [0, 0, 0];
    for (const canvas of document.querySelectorAll('[role=application] canvas')) {
      if (canvas.hidden) continue;
      const ratio = canvas.width / canvas.clientWidth;
      const [r, g, b, a] = canvas.getContext('2d').getImageData(x * ratio, y * ratio, 1, 1).data;
      color = [r, g, b].map((v, at) => (v * a + color[at] * (255 - a)) / 255);
    }
    return color;
  }, point);
const farOf = (a, b) => Math.hypot(...a.map((v, at) => v - b[at]));
/** ゲームの場所の、地図の面での点。 */
export const pointOf = (page, { x, y }) =>
  inside(page, ({ stage }, [toX, toY]) => {
    const { style } = document.querySelector('[data-map]');
    const hidden = (side) => parseFloat(style.getPropertyValue(`--map-${side}`)) || 0;
    const { box, zoom } = stage.look();
    return [hidden('left') + (toX - box[0]) * 2 ** zoom, hidden('top') + (toY - box[1]) * 2 ** zoom];
  }, [x, y]);
const colorOf = async (page, spot, [dx, dy] = [0, 0]) => {
  const [x, y] = await pointOf(page, spot);
  return colorAt(page, [x + dx, y + dy]);
};
const seen = async (page, spot, by) => nameOf(await colorOf(page, spot, by));
/** 印を並べ終わり、出入りも終わって、描くのが止まるまで待つ。 */
export const settled = async (page) => {
  await calm(page);
  await inside(page, async ({ stage }) => {
    if (window.paints === undefined) {
      window.paints = 0;
      stage.add({ order: 98, draw: () => {
        window.paints++;
      } });
    }
    const end = Date.now() + 60_000;
    for (let still = 0, last = -1; still < 12; ) {
      if (Date.now() > end) throw new Error('1分たっても、描き終わりません');
      await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 10)));
      still = window.paints === last ? still + 1 : 0;
      last = window.paints;
    }
  });
};
/** 毎こま、描いたあとに、これらの点の色を見て、こまの時刻と一緒に控える（点は、場所とずれ。画面の外なら null）。返す関数で、控えたものを受け取って、空にする。 */
export const record = async (page, spots) => {
  await inside(page, ({ stage }, all) => {
    window.stopInks?.();
    window.inks = [];
    window.stopInks = stage.add({ order: 97, draw: (pen, { map, place, ratio, size, now }) => {
      window.inks.push({ map: map.id, now, inks: all.map(([spot, [dx, dy]]) => {
        const [x, y] = [place(spot).x + dx, place(spot).y + dy];
        return x < 1 || y < 1 || x > size.width - 2 || y > size.height - 2 ? null : [...pen.getImageData(Math.round(x * ratio), Math.round(y * ratio), 1, 1).data].slice(0, 3);
      }) });
    } });
  }, spots);
  return () => page.evaluate(() => window.inks.splice(0));
};
/** 控えたうち、`at` 番めの点に見えた、印の名前（重ねず、はじめに見えた順）。 */
const namesIn = (frames, at) => [...new Set(frames.flatMap(({ inks }) => (inks[at] === null ? [] : [nameOf(inks[at])])))];
/** 並べる計算を、細切れにする（1こまに、数百個だけ）。速い機械でも、並べ終わるまでに、何こまも掛かる。 */
const crawl = (page) =>
  page.evaluate(() => {
    const real = performance.now.bind(performance);
    let more = 0;
    performance.now = () => real() + (more += 0.2);
    const next = () => {
      more = 0;
      requestAnimationFrame(next);
    };
    next();
  });
/** 絵の時計を、`by` 分の1の速さにする。遅い機械でも、出入りの途中を、何こまも描く（出入りは 160 ミリ秒。遅い機械では、1こまで過ぎる）。機械が長く止まっても、1こまでは、`MOST` までしか進めない。 */
export const stretch = (page, by) =>
  page.evaluate((n) => {
    const MOST = 20;
    const [real, ask] = [performance.now.bind(performance), requestAnimationFrame.bind(globalThis)];
    let [last, clock] = [real(), real()];
    const now = (at) => clock + Math.min(MOST, Math.max(0, at - last) / n);
    performance.now = () => now(real());
    globalThis.requestAnimationFrame = (run) =>
      ask((at) => {
        [clock, last] = [now(at), Math.max(last, at)];
        run(clock);
      });
  }, by);
/** 見本の頼みを、`free` を呼ぶまで、握っておく（道が `test` に当たり、`nth` 度めまでのもの）。 */
const hold = (page, test, nth = Infinity) =>
  inside(page, ({ maps }, [pattern, most]) => {
    const wait = new Promise((done) => (window.free = done));
    maps.waits = (path, at) => (new RegExp(pattern).test(path) && at <= (most ?? Infinity) ? wait : null);
  }, [test, nth]);
const free = (page) =>
  inside(page, ({ maps }) => {
    maps.waits = () => null;
    window.free();
  });
const LOST = '印を読み込めませんでした。つながると、出ます。';
const go = async (page, spot, zoom) => {
  await inside(page, ({ stage }, to) => stage.go(to, { isInstant: true }), { spot, zoom });
  await settled(page);
};
const sight = (page) => inside(page, ({ marks }) => marks.inSight().map(({ id }) => id));
const asked = (page, start) => inside(page, ({ maps }, from) => maps.asked.filter((path) => path.startsWith(from)).length, start);

export function markChecks({ same, until, open, engine, HOME, overflow }) {
  const start = async (browser, query = '', options = {}) => {
    const page = await open(browser, { url: `${HOME}?map&marks${query}`, ...options });
    await until(() => page.locator('[data-map]').getAttribute('data-map'), 'ready');
    await settled(page);
    return page;
  };
  const listen = (page) =>
    inside(page, ({ marks }) => {
      window.warps = [];
      window.stopWarps = marks.onWarp(({ id }) => window.warps.push(id));
    });
  const heard = (page) => page.evaluate(() => window.warps.splice(0));
  /** 押したあとに、知らされたもの。知らされるはず（want が null でない）なら、来るまで待つ。どちらでも、続けて2度押したとみる間（src/map/hands.ts）は、空ける。 */
  const told = async (page, want) => {
    await page.waitForTimeout(450);
    if (want !== null) await until(() => page.evaluate(() => window.warps.length > 0), true);
    return (await heard(page))[0] ?? null;
  };

  return {
    async '印：描いてある所と、出し始める寄り方'(browser) {
      for (const { name, options } of [{ name: 'PC', options: {} }, { name: '細かい画面', options: { deviceScaleFactor: 2 } }, { name: 'スマホ', options: { ...PHONE, isMobile: engine() === 'firefox' ? undefined : true } }]) {
        const page = await start(browser, '&only=waypoint,statue,domain,enemies', options);
        for (const zoom of [-1, 0, 0.7]) {
          await go(page, HERE, zoom);
          same(`${name}：段 ${zoom} で、どの印も、その場所に描いてある`, [await seen(page, A), await seen(page, ENEMY, CORNER)], ['ワープ', '敵']);
        }
        await go(page, HERE, -0.8);
        same(`${name}：種類ごとの絵`, [await seen(page, B), await seen(page, C)], ['神像', '秘境']);
        const steps = [];
        for (const zoom of [-3.75, -3.7, -2.65, -2.6, -2.35, -2.3, -1.3, -1.25]) {
          await go(page, HERE, zoom);
          steps.push([zoom, await seen(page, B), await seen(page, C), await seen(page, A), await seen(page, ENEMY, zoom < -1.25 ? [-6, 0] : [9, 9])].join(' '));
        }
        same(`${name}：寄るごとに、神像・秘境と数の丸・ワープポイント・敵の絵の順に出る`, steps, ['-3.75 地面 地面 地面 地面', '-3.7 神像 地面 地面 地面', '-2.65 神像 地面 地面 地面', '-2.6 神像 秘境 地面 丸', '-2.35 神像 秘境 地面 丸', '-2.3 神像 秘境 ワープ 丸', '-1.3 神像 秘境 ワープ 丸', '-1.25 神像 秘境 ワープ 敵']);
        // 小さな絵を、画面の細かさで描いてあるか：引き伸ばしてあれば、隣の画素との差が、半分になる。
        await inside(page, ({ stage }) => {
          stage.add({ order: 97, draw: (pen, { place, ratio }) => {
            const { x, y } = place({ x: -2200, y: 1300 });
            const side = 40 * ratio;
            const { data } = pen.getImageData((x - 20) * ratio, (y - 20) * ratio, side, side);
            window.step = Math.max(...Array.from({ length: side * side }, (_, at) => (at % side === 0 ? 0 : Math.abs(data[at * 4] - data[at * 4 - 4]))));
          } });
        });
        await go(page, HERE, -2);
        const sharp = [await page.evaluate(() => window.step)];
        // 印の場所が、画素の、ちょうど真ん中に来る所でも。
        await go(page, { x: HERE.x + 2, y: HERE.y + 2 }, -2);
        sharp.push(await page.evaluate(() => window.step));
        same(`${name}：にじまない`, sharp.map((step) => step > 160), [true, true]);
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
    },

    async '印：動かしているあいだも、場所に付いてくる'(browser) {
      const page = await start(browser, '&only=waypoint,statue,domain,enemies');
      await go(page, HERE, -0.5);
      // 描くたびに、その時の視点での、印の場所の色を見る（勢いで、画面の外へ出たあいだは、見ない）。
      const seenInks = await record(page, [[A, [0, 0]]]);
      await page.mouse.move(700, 450);
      await page.mouse.down();
      await page.mouse.move(820, 380, { steps: 10 });
      await page.mouse.up();
      await page.mouse.wheel(0, -240);
      await settled(page);
      await inside(page, ({ stage }, spot) => stage.go({ spot, zoom: -0.3 }), HERE);
      await settled(page);
      const frames = await seenInks();
      same('引っ張っても、寄っても、滑っても、飛んでも、いつも場所の上', [frames.length > 5, namesIn(frames, 0)], [true, ['ワープ']]);
      same('止まったところでも、言う所に描いてある', await seen(page, A), 'ワープ');
      same('エラーが無い', page.troubles, []);
    },

    async '印：出す・消すと、データの引き方'(browser) {
      const page = await start(browser, '&only=none');
      await go(page, HERE, -1);
      const counts = async () => [await asked(page, '/warps/'), await asked(page, '/enemies/'), await asked(page, '/pictures/')];
      same('何も出さなければ、何も引かない', [await counts(), await seen(page, A)], [[0, 0, 0], '地面']);
      const chip = (name) => page.getByTestId('marks').getByRole('button', { name, exact: true });
      await chip('公式マップの敵').focus();
      await page.keyboard.press('Space');
      await settled(page);
      const first = await counts();
      same('キーで出せて、出したものだけ引く', [await chip('公式マップの敵').getAttribute('aria-pressed'), first.slice(0, 2), first[2] > 0, await seen(page, ENEMY, CORNER)], ['true', [0, 1], true, '敵']);
      await chip('公式マップの敵').click();
      await settled(page);
      same('消えるまで見て、消えている', await seen(page, ENEMY, CORNER), '地面');
      await chip('公式マップの敵').click();
      await settled(page);
      same('出し直しても、引き直さない', await counts(), first);
      await chip('七天神像').click();
      await settled(page);
      same('選んだ種類だけが出る', [(await counts())[0], await seen(page, B), await seen(page, A), await seen(page, C)], [1, '神像', '地面', '地面']);
      await chip('ワープポイント').click();
      await chip('ワープの採用率').click();
      await settled(page);
      same('採用率の色は、絵の下に敷く', [await seen(page, A), await seen(page, A, RING)], ['ワープ', '輪']);
      await chip('ワープの採用率').click();
      await settled(page);
      same('採用率の色だけ、消せる', [await seen(page, A), await seen(page, A, RING)], ['ワープ', '地面']);
      // あちこちを見て回っても、同じ絵は、1度だけ。
      for (const [x, y, zoom] of [[2000, 2000, -1], [5000, 6000, -0.5], [-3000, 2200, -1], [2000, 2000, 0], [0, 5000, -2]]) await go(page, { x, y }, zoom);
      const pictures = await inside(page, ({ maps }) => maps.asked.filter((path) => /pictures\/[a-z]/.test(path)));
      same('同じ絵を、2度頼まない', [pictures.length > 20, pictures.length - new Set(pictures).size], [true, 0]);
      // 敵の印の無い地図では、印も、引くことも無い。戻れば、また出る。
      const [, had] = await counts();
      await inside(page, ({ stage }) => stage.show('2'));
      await settled(page);
      same('敵の印の無い地図では、敵を引かない', [(await counts())[1] - had, await sight(page)], [0, []]);
      await inside(page, ({ stage }, spot) => stage.show('1', { spot, zoom: -1 }), HERE);
      await settled(page);
      same('戻れば、また出る', await seen(page, ENEMY, CORNER), '敵');
      same('エラーが無い', page.troubles, []);
    },

    async '印：押す'(browser) {
      const page = await start(browser, '&only=waypoint,statue,domain,enemies');
      await go(page, HERE, 0);
      const at = async (spot, [dx, dy] = [0, 0]) => {
        const [x, y] = await pointOf(page, spot);
        return [x + dx, y + dy];
      };
      const cursor = () => page.locator('canvas').first().evaluate((el) => el.style.cursor);
      const hover = async (point) => {
        await page.mouse.move(...point);
        await drawn(page);
        return cursor();
      };
      const rest = await hover(await at(HERE));
      same('聞いている者がいなければ、押せる形にならない', await hover(await at(A)), rest);
      await listen(page);
      same('聞き始めれば、マウスを動かさなくても、指の形', await until(cursor, 'pointer'), 'pointer');
      await inside(page, ({ marks }) => marks.show({ waypoint: false }));
      const hidden = await until(cursor, rest);
      await inside(page, ({ marks }) => marks.show({ waypoint: true }));
      same('下のものが消えれば、戻る。また出れば、指の形', [hidden, await until(cursor, 'pointer')], [rest, 'pointer']);
      same('聞いている者がいれば、指の形', [await hover(await at(HERE)), await hover(await at(A)), await hover(await at(ENEMY))], [rest, 'pointer', rest]);
      /** 1つずつ押して、知らされたもの。[押す所, はず] の並び。 */
      const presses = async (pairs) => {
        const got = [];
        for (const [point, want] of pairs) {
          await page.mouse.click(...point);
          got.push(await told(page, want));
        }
        return got;
      };
      same('マウスは、見た目どおり。重なれば、近いほう', await presses([[await at(A), 'a'], [await at(A, [7, 0]), 'a'], [await at(A, [9, 0]), 'near'], [await at(NEAR), 'near'], [await at(B, [13, 0]), 'b'], [await at(B, [16, 0]), null], [await at(ENEMY), null]]), ['a', 'a', 'near', 'near', 'b', null, null]);
      await go(page, HERE, -2.4);
      same('引いて、出ていないものには、当たらない', [await hover(await at(A)), await presses([[await at(A), null], [await at(B), 'b']])], [rest, [null, 'b']]);
      await inside(page, ({ marks }) => marks.show({ statue: false }));
      await settled(page);
      same('消した種類には、当たらない', await presses([[await at(B), null]]), [null]);
      await go(page, HERE, 0);
      await hover(await at(A));
      const over = await until(cursor, 'pointer');
      await page.evaluate(() => window.stopWarps());
      same('聞くのをやめれば、マウスを動かさなくても、戻る。もう、押せない', [over, await until(cursor, rest), await presses([[await at(A), null]])], ['pointer', rest, [null]]);
      same('エラーが無い', page.troubles, []);
      if (engine() !== 'chromium') return;
      const small = await start(browser, '&only=waypoint,statue,domain', PHONE);
      await listen(small);
      await go(small, B, 0);
      const finger = await touching(small);
      const [x, y] = await pointOf(small, B);
      const taps = [];
      for (const [dx, dy, want] of [[0, 0, 'b'], [21, 0, 'b'], [0, -21, 'b'], [21, 21, 'b'], [24, 0, null], [0, 24, null]]) {
        await finger('touchStart', [[x + dx, y + dy]]);
        await finger('touchEnd', []);
        taps.push(await told(small, want));
      }
      same('指では、44px の四角で受ける', taps, ['b', 'b', 'b', 'b', null, null]);
    },

    async '印：見えているワープの一覧と、選んだワープ'(browser) {
      const page = await start(browser, '&only=waypoint,statue,domain');
      await go(page, { x: -2980, y: 2000 }, 0);
      same('見えているワープを、真ん中に近い順に聞ける', await sight(page), ['near', 'a', 'b', 'c']);
      await go(page, { x: -2980, y: 2000 }, -2.4);
      same('引いて出ていないものは、入らない', (await sight(page)).filter((id) => ['a', 'near', 'b', 'c'].includes(id)), ['b', 'c']);
      await inside(page, ({ marks }) => marks.choose('a'));
      await settled(page);
      same('選んだワープは、引いた所でも出て、一覧にも入る', [await seen(page, A), (await sight(page))[0]], ['ワープ', 'a']);
      await inside(page, ({ marks }) => marks.show({ waypoint: false, statue: false, domain: false }));
      await settled(page);
      same('種類を消しても、選んだものは出る', [await seen(page, A), await sight(page), await seen(page, B)], ['ワープ', ['a'], '地面']);
      await inside(page, ({ marks }) => marks.choose(null));
      await settled(page);
      same('選ぶのをやめれば、消える', [await seen(page, A), await sight(page)], ['地面', []]);
      same('エラーが無い', page.troubles, []);
    },

    async '印：階を選んだとき'(browser) {
      const page = await start(browser, '&only=waypoint,enemies,places');
      await until(() => page.getByRole('region', { name: '採用率の凡例' }).count(), 1);
      await go(page, { x: -150, y: 250 }, 0);
      /** 地下の階のもの（敵の印・ワープ・みんなの敵群）と、地上のもの。 */
      const all = async () => {
        const got = [];
        for (const [spot, by] of [[CAVE_ENEMY, [-9, 9]], [CAVE], [CAVE_PLACE, DIAMOND], [YARD_ENEMY, [-9, 9]], [YARD], [YARD_PLACE, DIAMOND]]) got.push(await seen(page, spot, by));
        return got;
      };
      const both = ['敵', 'ワープ', '輪', '敵', 'ワープ', '輪'];
      const mine = ['敵', 'ワープ', '輪', '地面', '地面', '地面'];
      same('地上を見ているあいだは、地下のものも、全部出る', [await all(), (await sight(page)).filter((id) => ['below', 'yard'].includes(id))], [both, ['below', 'yard']]);
      same('地上に無い印には、右下に、下向きの札', [await seen(page, CAVE_ENEMY, BADGE), await seen(page, YARD_ENEMY, BADGE), await seen(page, CAVE, WARP_BADGE), await seen(page, YARD, WARP_BADGE)], ['丸', '敵', '丸', 'ワープ']);
      await listen(page);
      const press = async (spot, want) => {
        await page.mouse.click(...(await pointOf(page, spot)));
        return told(page, want);
      };
      same('地上では、どちらも押せる', [await press(CAVE, 'below'), await press(YARD, 'yard')], ['below', 'yard']);
      const pick = async (name) => {
        await page.getByRole('radio', { name }).check({ force: true });
        await settled(page);
      };
      await pick('B1');
      same('階を選ぶと、その階のものだけが出る', [await all(), await sight(page)], [mine, ['below']]);
      same('その階のワープだけが、押せる', [await press(CAVE, 'below'), await press(YARD, null)], ['below', null]);
      await inside(page, ({ marks }) => marks.choose('yard'));
      await settled(page);
      same('選んだワープも、ほかの階のものなら、出ない', [await seen(page, YARD), await sight(page)], ['地面', ['below']]);
      await inside(page, ({ marks }) => marks.choose(null));
      await pick('B2');
      same('ほかの階を選べば、どれも出ない', [await all(), await sight(page)], [Array(6).fill('地面'), []]);
      await pick('地上');
      same('地上に戻すと、戻る', await all(), both);
      same('エラーが無い', page.troubles, []);
    },

    async '印：重なりの順と、並べ終わるまで'(browser) {
      const page = await start(browser, '&only=statue,enemies,places');
      await until(() => page.getByRole('region', { name: '採用率の凡例' }).count(), 1);
      await go(page, { x: -2600, y: 2700 }, 0);
      const order = [await seen(page, PILE, DIAMOND)];
      for (const what of ['statue', 'places', 'enemies']) {
        await inside(page, ({ marks }, one) => marks.show({ [one]: false }), what);
        await settled(page);
        order.push(await seen(page, PILE, DIAMOND));
      }
      same('同じ場所では、上から、ワープ・みんなの敵群・敵の印', order, ['神像', '輪', '敵', '地面']);
      await inside(page, ({ marks }) => marks.show({ enemies: true }));
      await go(page, HERE, 0);
      await crawl(page);
      // ここまでに通りかかった寄り方の並びは、もう覚えている。新しい版にして、どれも、はじめから並べさせる。
      await inside(page, ({ maps }) => maps.renew());
      await settled(page);
      const inks = await record(page, [[ENEMY, CORNER]]);
      await inside(page, ({ stage }, spot) => stage.go({ spot, zoom: -1 }), HERE);
      await settled(page);
      const frames = await inks();
      same('寄り方が変わって、並べ直しているあいだも、前のものが出ている', [frames.length > 20, namesIn(frames, 0)], [true, ['敵']]);
      await go(page, HERE, -2);
      same('ほかに何も動かなくても、並べ終わるまで進んで、新しい並びになる', await seen(page, PILE, [-6, 0]), '丸');
      same('エラーが無い', page.troubles, []);
    },

    async '印：新しい版と、地図の替わり目'(browser) {
      const page = await start(browser, '&only=waypoint,statue,enemies,places,uses');
      const legend = page.getByRole('region', { name: '採用率の凡例' });
      await until(() => legend.count(), 1);
      await go(page, HERE, 0);
      await crawl(page);
      let inks = await record(page, [[A, [0, 0]], [ENEMY, CORNER], [NEW_ENEMY, CORNER]]);
      await inside(page, ({ maps }) => maps.renew());
      await settled(page);
      let frames = await inks();
      /** はじめのこまの色からの、いちばん大きい、ずれ（薄くなれば、地面の色が混ざる）。 */
      const drift = Math.max(...frames.flatMap(({ inks: now }) => [0, 1].map((at) => farOf(now[at], frames[0].inks[at]))));
      same('同じ地図の新しい版は、消えも、薄くも、ほかの絵にもならずに、入れ替わる', [namesIn(frames, 0), namesIn(frames, 1), drift < 8, nameOf(frames[0].inks[2]), nameOf(frames.at(-1).inks[2])], [['ワープ'], ['敵'], true, '地面', '新しい敵']);
      same('新しい版は、1度だけ引く', [await asked(page, '/warps/1-2'), await asked(page, '/enemies/1-2')], [1, 1]);
      // 地図3の割合は、まだ渡らない（割合を作る所だけが、敵の印の無い地図の、敵の印を聞く）。
      await hold(page, '^$');
      await go(page, { x: -2500, y: 1500 }, -1);
      const uses = async () => [await legend.count(), await seen(page, A), await seen(page, A, RING), await seen(page, { x: -3000, y: 1600 }, DIAMOND)];
      const first = await uses();
      inks = await record(page, [[B, [0, 0]], [SEVEN, CORNER]]);
      await inside(page, ({ stage }) => {
        stage.redraw();
        requestAnimationFrame(() => stage.show('3', { spot: { x: -2500, y: 1500 }, zoom: -1 }));
      });
      await settled(page);
      frames = await inks();
      const [had, after] = [frames.filter(({ map }) => map === '1'), frames.filter(({ map }) => map === '3')];
      same('地図を替えたら、はじめのこまから、前の地図の印は無い', [namesIn(had, 0), namesIn(had, 1), after.some(({ inks: [b] }) => b !== null), namesIn(after, 0).includes('神像'), namesIn(after, 1).includes('敵')], [['神像'], ['敵'], true, false, false]);
      const [count, warp, ring, place] = await uses();
      same('前の地図の割合は、凡例にも、同じ番号のワープにも、同じ場所にも、出ない', [first, [count, warp, ring === '輪', place === '輪']], [[1, 'ワープ', '輪', '輪'], [0, 'ワープ', false, false]]);
      await free(page);
      await until(() => legend.count(), 1);
      await settled(page);
      same('この地図の割合が渡れば、出る', (await uses()).slice(0, 3), [1, 'ワープ', '輪']);
      same('エラーが無い', page.troubles, []);
    },

    async '印：遅い・欠ける・止まる'(browser) {
      const page = await start(browser, '&only=none');
      await go(page, HERE, 0);
      const note = () => page.getByTestId('marks').getByRole('status').textContent();
      await inside(page, ({ maps, marks }) => {
        maps.loses = (path) => path.startsWith('/enemies/') || /pictures\/[a-z]/.test(path);
        marks.show({ enemies: true, waypoint: true });
      });
      await settled(page);
      same('届かないと、短く知らせる', [await note(), await seen(page, ENEMY)], [LOST, '地面']);
      const show = async (map, spot) => {
        await inside(page, ({ stage }, [id, to]) => stage.show(id, { spot: to, zoom: 0 }), [map, spot]);
        await settled(page);
      };
      // 読み上げが、同じ文を、何度も言わないように。
      await page.getByTestId('marks').getByRole('status').evaluate((el) => {
        window.notes = 0;
        new MutationObserver((all) => (window.notes += all.length)).observe(el, { childList: true, characterData: true, subtree: true });
      });
      for (let times = 0; times < 3; times++) {
        const had = await asked(page, '/enemies/');
        await inside(page, ({ maps }) => maps.tell());
        await until(async () => (await asked(page, '/enemies/')) > had, true);
        await settled(page);
      }
      same('引き直しても、まだ届かないあいだ、知らせは、そのまま', [await note(), await page.evaluate(() => window.notes)], [LOST, 0]);
      const toggle = (enemies) => inside(page, ({ marks }, is) => marks.show({ enemies: is }), enemies);
      await toggle(false);
      const hidden = await until(note, '');
      await toggle(true);
      same('届かない種類を消せば、知らせも消える', [hidden, await until(note, LOST)], ['', LOST]);
      // 敵の印だけを出しておく（ほかのデータが届くと、そのついでに、見直してしまう）。
      await inside(page, ({ marks }) => marks.show({ waypoint: false }));
      await show('3', HERE);
      const other = await note();
      await show('1', HERE);
      same('敵の印の無い地図では、知らせない。戻れば、また言う', [other, await note()], ['', LOST]);
      await inside(page, ({ marks }) => marks.show({ waypoint: true }));
      await settled(page);
      same('絵が届かなくても、ワープは、自作の形で、同じ場所に出る', farOf(await colorOf(page, A), await colorOf(page, A, RING)) > 60, true);
      await inside(page, ({ maps }) => {
        maps.loses = (path) => /pictures\/[a-z]/.test(path);
        maps.tell();
      });
      await settled(page);
      const [dot, ground] = [await colorOf(page, ENEMY), await colorOf(page, ENEMY, CORNER)];
      same('つながったら引き直す。絵が無いあいだは、小さな点', [await note(), farOf(dot, ground) > 60, nameOf(ground)], ['', true, '地面']);
      await inside(page, ({ maps }) => {
        maps.loses = () => false;
        maps.tell();
      });
      await settled(page);
      same('絵も届けば、同じ場所で、絵に替わる', [await seen(page, ENEMY, CORNER), await seen(page, A)], ['敵', 'ワープ']);
      const both = { x: -100, y: 250 };
      await show('1', both);
      const had = await seen(page, both);
      await inside(page, ({ maps }) => {
        maps.loses = (path) => path.startsWith('/warps/');
      });
      await show('3', both);
      same('ほかの地図のワープが届かないとき、前の地図のものを出さない', [had, await seen(page, both)], ['ワープ', '地面']);
      await show('1', HERE);
      await inside(page, ({ maps }) => maps.tell('stopped'));
      await page.waitForTimeout(300);
      const before = await inside(page, ({ maps }) => maps.asked.length);
      await page.waitForTimeout(500);
      same('止まったら、何度も頼まない', [(await inside(page, ({ maps }) => maps.asked.length)) - before, await sight(page)], [0, []]);
      await inside(page, ({ maps }) => {
        maps.loses = (path) => /^\/(warps|enemies)/.test(path);
        maps.tell('ready');
      });
      await settled(page);
      same('止まる前のものは、持っていない', [await note(), await seen(page, ENEMY, CORNER), await seen(page, A)], [LOST, '地面', '地面']);
      same('エラーが無い', page.troubles, []);
      const slow = await open(browser, { url: `${HOME}?map&marks&only=enemies&slow=700` });
      await until(() => slow.locator('[data-map]').getAttribute('data-map'), 'ready');
      await inside(slow, ({ stage }) => stage.go({ spot: { x: -3000, y: 2400 }, zoom: 0 }, { isInstant: true }));
      const inks = await record(slow, [[ENEMY, [0, 0]], [ENEMY, CORNER]]);
      const isInk = ([r, g, b]) => r - g > 100 && r - b > 100;
      const frames = [];
      const last = await until(async () => {
        frames.push(...(await inks()));
        return frames.length > 0 && isInk(frames.at(-1).inks[1]);
      }, true);
      same('遅いときも、点が先に出て、あとから絵に替わる', [frames.some(({ inks: [middle, side] }) => !isInk(side) && farOf(middle, side) > 60), last], [true, true]);
    },

    async '印：遅れて届く答えと、外しているあいだ'(browser) {
      const page = await start(browser, '&only=none');
      await go(page, HERE, 0);
      const note = () => page.getByTestId('marks').getByRole('status').textContent();
      const now = async () => [await note(), await seen(page, A), await seen(page, ENEMY, CORNER)];
      // 1回めの頼みを、握っておいて、止めて始めたあとに、失敗させる。
      await hold(page, '^/(warps|enemies)/', 1);
      await inside(page, ({ maps, marks }) => {
        maps.loses = (path, nth) => /^\/(warps|enemies)\//.test(path) && nth === 1;
        marks.show({ waypoint: true, enemies: true });
      });
      await until(() => asked(page, '/enemies/'), 1);
      await inside(page, ({ maps }) => {
        maps.tell('stopped');
        maps.tell('ready');
      });
      await until(async () => (await now())[2], '敵');
      await free(page);
      await page.waitForTimeout(100);
      await settled(page);
      same('止める前の頼みが、あとから失敗しても、届いているものは、そのまま。知らせも出ない', [await now(), await asked(page, '/enemies/')], [['', 'ワープ', '敵'], 2]);
      await inside(page, ({ maps }) => void (maps.loses = () => false));
      // 止めて、始める。次の答えが来るまで、前の印は、1こまも見えない。
      await hold(page, '^/(warps|enemies)/');
      const inks = await record(page, [[A, [0, 0]], [A, RING], [ENEMY, [0, 0]], [ENEMY, [-20, 0]]]);
      await inside(page, ({ maps }) => maps.tell('stopped'));
      await drawn(page);
      await inks();
      await inside(page, ({ maps }) => maps.tell('ready'));
      await until(() => asked(page, '/enemies/'), 3);
      await settled(page);
      const frames = await inks();
      // 絵の無いときの形でも気づくように、隣の地面と、同じ色かを見る。
      same('止めて、また始めたとき、前の印を見せない', [frames.length > 0, Math.max(...frames.map(({ inks: [warp, beside, enemy, near] }) => Math.max(farOf(warp, beside), farOf(enemy, near)))) < 20], [true, true]);
      await free(page);
      await settled(page);
      same('届けば、出る', await now(), ['', 'ワープ', '敵']);
      // 届くまえに、地図を行き来する。
      await inside(page, ({ maps }) => maps.renew());
      await settled(page);
      await inside(page, ({ maps }) => void (maps.asked.length = 0));
      await hold(page, '^/(warps|enemies)/');
      await inside(page, ({ maps }) => maps.renew());
      for (const map of ['3', '1', '3', '1']) {
        await drawn(page);
        await inside(page, ({ stage }, id) => stage.show(id), map);
      }
      await drawn(page);
      same('答えを待つあいだに、地図を行き来しても、同じものを、重ねて頼まない', [await asked(page, '/warps/1-'), await asked(page, '/warps/3-'), await asked(page, '/enemies/')], [1, 1, 1]);
      await free(page);
      await settled(page);
      same('届けば、見ている地図のものが出る', await now(), ['', 'ワープ', '敵']);
      // 届かないまま、地図を外す。外しているあいだに、つながる。
      const lose = (is) =>
        inside(page, ({ maps }, isLost) => {
          maps.loses = (path) => isLost && /^\/(warps|enemies)\//.test(path);
        }, is);
      const mount = async (is) => {
        await inside(page, ({ show }, isShown) => show(isShown), is);
        await until(() => page.locator('[data-map]').count(), is ? 1 : 0);
      };
      await lose(true);
      await inside(page, ({ maps }) => maps.renew());
      await until(note, LOST);
      await mount(false);
      await lose(false);
      await inside(page, ({ maps }) => maps.tell());
      await mount(true);
      await until(note, '');
      await settled(page);
      same('外しているあいだに、つながっていれば、載せ直したときに、引き直す', await now(), ['', 'ワープ', '敵']);
      await mount(false);
      await inside(page, ({ maps }) => maps.tell('stopped'));
      await lose(true);
      await inside(page, ({ maps }) => maps.tell('ready'));
      await mount(true);
      await until(note, LOST);
      await settled(page);
      same('外しているあいだに、止まっていれば、前のものは、持っていない', await now(), [LOST, '地面', '地面']);
      same('エラーが無い', page.troubles, []);
    },

    async '印：動きを減らす設定と、出入り'(browser) {
      for (const [reducedMotion, name, isFaded] of [['reduce', '動きを減らす設定では、すぐ', false], ['no-preference', 'ふだんは、短く重ねて', true]]) {
        const page = await start(browser, '&only=statue', { reducedMotion });
        await go(page, HERE, -1);
        await stretch(page, 10);
        const inks = await record(page, [[C, [0, 0]], [ENEMY, CORNER]]);
        const once = async (isOn) => {
          await inside(page, ({ marks }, on) => marks.show({ domain: on, enemies: on }), isOn);
          await settled(page);
          return inks();
        };
        const colorsIn = (frames, at) => new Set(frames.map(({ inks: all }) => all[at].join())).size;
        // 途中の色を見たか。見るはずで、見ていなければ、何こまあったか。
        const faded = (frames, at) => colorsIn(frames, at) > 2 || (isFaded && `${frames.length}こま`);
        // 秘境は、地面 → 自作の形の、白い戸口 → 絵。敵は、この点では、地面 → 絵。絵は、戸口が出終わってから届ける（同時だと、印が出る動きだけで、途中の色が出てしまう）。
        await hold(page, '^/pictures/');
        await inside(page, ({ marks }) => marks.show({ domain: true, enemies: true }));
        const white = [255, 255, 255];
        same(`${name}、絵が届くまでは、自作の形`, await until(async () => (await colorOf(page, C)).map(Math.round), white), white);
        await inks();
        await free(page);
        await settled(page);
        const first = await inks();
        same(`${name}、届いた絵に替わる`, [faded(first, 0), faded(first, 1), ...first.at(-1).inks.map(nameOf)], [isFaded, isFaded, '秘境', '敵']);
        const [gone, back] = [await once(false), await once(true)];
        for (const [at, what] of ['秘境', '敵'].entries()) {
          same(`${name}、消えて、また出る（${what}）`, [faded(gone, at), nameOf(gone.at(-1).inks[at]), faded(back, at), nameOf(back.at(-1).inks[at])], [isFaded, '地面', isFaded, what]);
          if (!isFaded) continue;
          // 消え始めたこま（まだ、濃いまま）から、消え終わったこままで。
          const over = gone.findIndex(({ inks: all }) => all[at].join() === gone.at(-1).inks[at].join());
          const ms = Math.round(gone[over].now - gone[0].now);
          same(`${what}が消える長さは、0.16 秒ほど（${ms} ミリ秒）`, ms >= 155 && ms <= 240);
        }
        await page.context().close();
      }
    },

    async '印：凡例と、狭い画面'(browser) {
      const page = await start(browser, '&only=waypoint');
      const legend = page.getByRole('region', { name: '採用率の凡例' });
      same('採用率を出していなければ、凡例は無い', await legend.count(), 0);
      await page.getByTestId('marks').getByRole('button', { name: 'ワープの採用率' }).click();
      await legend.waitFor();
      same('段と、もとにした人の数', [await legend.getByRole('listitem').allInnerTexts(), (await legend.innerText()).includes('42人から')], [['10%未満', '10%以上', '25%以上', '50%以上'], true]);
      same('段ごとの絵は、出しているものだけ', await legend.locator('canvas').count(), 4);
      await page.getByTestId('marks').getByRole('button', { name: 'みんなの敵群' }).click();
      same('両方を出せば、両方', await until(() => legend.locator('canvas').count(), 8), 8);
      for (const name of ['ワープの採用率', 'みんなの敵群']) await page.getByTestId('marks').getByRole('button', { name }).click();
      same('どちらも消せば、凡例も消える', await until(() => legend.count(), 0), 0);
      // 隠れているあいだに載っても、出したときに、絵がある（閉じた板の中など）。
      const hide = (display) => page.getByTestId('marks').evaluate((el, to) => (el.style.display = to), display);
      await hide('none');
      await inside(page, ({ marks }) => marks.show({ uses: true, places: true }));
      await until(() => page.getByTestId('marks').locator('canvas').count(), 8);
      await hide('');
      same('隠れているあいだに載った凡例にも、絵がある', await legend.locator('canvas').evaluateAll((all) => all.map((el) => el.width > 0 && el.getContext('2d').getImageData(el.width / 2, el.height / 2, 1, 1).data[3] === 255)), Array(8).fill(true));
      const few = await start(browser, '&few');
      same('人が少ないときは、段を出さず、そう言う', [await few.getByRole('region', { name: '採用率の凡例' }).getByRole('listitem').count(), (await few.getByRole('region', { name: '採用率の凡例' }).innerText()).includes('3人より少ない')], [0, true]);
      for (const { name, text, ...size } of [{ name: '320px', width: 320, height: 640, text: '' }, { name: '低い画面', width: 740, height: 360, text: '' }, { name: '字を2倍', width: 390, height: 844, text: '200%' }]) {
        const small = await start(browser, '', size);
        await small.evaluate((by) => (document.documentElement.style.fontSize = by), text);
        await settled(small);
        const board = small.getByTestId('marks');
        const cut = await board.evaluate((el) => [...el.querySelectorAll('p, li, label')].filter((n) => n.scrollWidth > n.clientWidth + 1 || n.getBoundingClientRect().right > innerWidth).map((n) => n.textContent));
        same(`${name}：横に、はみ出さない。字も、切れない`, [await overflow(small), cut], [0, []]);
        await small.context().close();
      }
      same('エラーが無い', [page.troubles, few.troubles], [[], []]);
    },
  };
}
