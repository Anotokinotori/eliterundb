// 地図の印（src/map/map-marks.ts）の、見本の画面（sample/map-marks.tsx）での確かめ（DK-0178〜DK-0182）。look.mjs が、ほかの確かめと一緒に走らせる。
//
// 印の絵は、種類ごとに1色。「描いてある所」は、地図の面の色で見て、「言う所」は、台の `look()` から計算する。
import { calm, drawn, inside, PHONE, touching } from './look-map.mjs';

/** 見本の、決まった所にある印。 */
const [A, NEAR, B, C] = [{ x: -3000, y: 2000 }, { x: -2985, y: 2000 }, { x: -2700, y: 2000 }, { x: -3300, y: 2000 }];
const [ENEMY, CAVE_ENEMY, YARD_ENEMY] = [{ x: -3000, y: 2400 }, { x: -150, y: 300 }, { x: -150, y: 200 }];
const HERE = { x: -3000, y: 2200 };
const INKS = { ワープ: [38, 217, 217], 神像: [38, 128, 217], 秘境: [217, 89, 38], 敵: [217, 38, 38], 輪: [122, 13, 88] };
/** その色に、いちばん近い印の名前。どれからも遠ければ、暗い所か、地面。 */
const nameOf = (color) => {
  const far = ([r, g, b]) => Math.hypot(r - color[0], g - color[1], b - color[2]);
  const [name, ink] = Object.entries(INKS).sort((a, b) => far(a[1]) - far(b[1]))[0];
  return far(ink) < 60 ? name : Math.max(...color) < 62 ? '丸' : '地面';
};
/** 地図の面の、その点の色。層が、上の別の canvas にあれば、重ねた色。 */
const colorAt = (page, point) =>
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
const pointOf = (page, { x, y }) =>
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
const settled = async (page) => {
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

  return {
    async '印：描いてある所と、出し始める寄り方'(browser) {
      for (const { name, options } of [{ name: 'PC', options: {} }, { name: '細かい画面', options: { deviceScaleFactor: 2 } }, { name: 'スマホ', options: { ...PHONE, isMobile: engine() === 'firefox' ? undefined : true } }]) {
        const page = await start(browser, '&only=waypoint,statue,domain,enemies', options);
        for (const zoom of [-1, 0, 0.7]) {
          await go(page, HERE, zoom);
          same(`${name}：段 ${zoom} で、どの印も、その場所に描いてある`, [await seen(page, A), await seen(page, ENEMY, [9, 9])], ['ワープ', '敵']);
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
        same(`${name}：にじまない`, (await page.evaluate(() => window.step)) > 160, true);
        same(`${name}：エラーが無い`, page.troubles, []);
        await page.context().close();
      }
    },

    async '印：動かしているあいだも、場所に付いてくる'(browser) {
      const page = await start(browser, '&only=waypoint,statue,domain,enemies');
      await go(page, HERE, -0.5);
      // 描くたびに、その時の視点での、印の場所の色を見る。
      await inside(page, ({ stage }, spot) => {
        window.inks = [];
        stage.add({
          order: 97,
          draw: (pen, frame) => {
            const { x, y } = frame.place(spot);
            // 勢いで、画面の外へ出たあいだは、見ない。
            if (x < 1 || y < 1 || x > frame.size.width - 2 || y > frame.size.height - 2) return;
            window.inks.push([...pen.getImageData(Math.round(x * frame.ratio), Math.round(y * frame.ratio), 1, 1).data].slice(0, 3));
          },
        });
      }, A);
      await page.mouse.move(700, 450);
      await page.mouse.down();
      await page.mouse.move(820, 380, { steps: 10 });
      await page.mouse.up();
      await page.mouse.wheel(0, -240);
      await settled(page);
      await inside(page, ({ stage }, spot) => stage.go({ spot, zoom: -0.3 }), HERE);
      await settled(page);
      const inks = await page.evaluate(() => window.inks);
      same('引っ張っても、寄っても、滑っても、飛んでも、いつも場所の上', [inks.length > 5, [...new Set(inks.map(nameOf))]], [true, ['ワープ']]);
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
      same('キーで出せて、出したものだけ引く', [await chip('公式マップの敵').getAttribute('aria-pressed'), first.slice(0, 2), first[2] > 0, await seen(page, ENEMY, [9, 9])], ['true', [0, 1], true, '敵']);
      await chip('公式マップの敵').click();
      await settled(page);
      same('消えるまで見て、消えている', await seen(page, ENEMY, [9, 9]), '地面');
      await chip('公式マップの敵').click();
      await settled(page);
      same('出し直しても、引き直さない', await counts(), first);
      await chip('七天神像').click();
      await settled(page);
      same('選んだ種類だけが出る', [(await counts())[0], await seen(page, B), await seen(page, A), await seen(page, C)], [1, '神像', '地面', '地面']);
      await chip('ワープポイント').click();
      await chip('ワープの採用率').click();
      await settled(page);
      same('採用率の色は、絵の下に敷く', [await seen(page, A), await seen(page, A, [-20, 0])], ['ワープ', '輪']);
      await chip('ワープの採用率').click();
      await settled(page);
      same('採用率の色だけ、消せる', [await seen(page, A), await seen(page, A, [-20, 0])], ['ワープ', '地面']);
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
      same('戻れば、また出る', await seen(page, ENEMY, [9, 9]), '敵');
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
      same('聞いている者がいれば、指の形', [await hover(await at(HERE)), await hover(await at(A)), await hover(await at(ENEMY))], [rest, 'pointer', rest]);
      const presses = async (points) => {
        const got = [];
        for (const point of points) {
          await page.mouse.click(...point);
          await page.waitForTimeout(450);
          got.push((await heard(page))[0] ?? null);
        }
        return got;
      };
      same('マウスは、見た目どおり。重なれば、近いほう', await presses([await at(A), await at(A, [7, 0]), await at(A, [9, 0]), await at(NEAR), await at(B, [13, 0]), await at(B, [16, 0]), await at(ENEMY)]), ['a', 'a', 'near', 'near', 'b', null, null]);
      await go(page, HERE, -2.4);
      same('引いて、出ていないものには、当たらない', [await hover(await at(A)), await presses([await at(A), await at(B)])], [rest, [null, 'b']]);
      await inside(page, ({ marks }) => marks.show({ statue: false }));
      await settled(page);
      same('消した種類には、当たらない', await presses([await at(B)]), [null]);
      await go(page, HERE, 0);
      await page.evaluate(() => window.stopWarps());
      same('聞くのをやめれば、押せない', [await presses([await at(A)]), await hover(await at(A))], [[null], rest]);
      same('エラーが無い', page.troubles, []);
      if (engine() !== 'chromium') return;
      const small = await start(browser, '&only=waypoint,statue,domain', PHONE);
      await listen(small);
      await go(small, B, 0);
      const finger = await touching(small);
      const [x, y] = await pointOf(small, B);
      const taps = [];
      for (const [dx, dy] of [[0, 0], [21, 0], [0, -21], [21, 21], [24, 0], [0, 24]]) {
        await finger('touchStart', [[x + dx, y + dy]]);
        await finger('touchEnd', []);
        await small.waitForTimeout(450);
        taps.push((await heard(small))[0] ?? null);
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
      const page = await start(browser, '&only=waypoint,enemies');
      const view = { x: -150, y: 250 };
      await go(page, view, 0);
      const both = async () => [await seen(page, CAVE_ENEMY, [-9, 9]), await seen(page, YARD_ENEMY, [-9, 9])];
      same('地上を見ているあいだは、地下の印も、同じ濃さ', await both(), ['敵', '敵']);
      await page.getByRole('radio', { name: 'B1' }).check({ force: true });
      await settled(page);
      /** 印の濃さ（0〜1）。`bare`：印の無い、隣の地面。 */
      const depth = async (spot, bare) => {
        const [ink, ground] = [await colorOf(page, spot, [-9, 9]), await colorOf(page, bare)];
        return farOf(ink, ground) / farOf(INKS.敵, ground);
      };
      const [mine, other] = [await depth(CAVE_ENEMY, { x: -150, y: 340 }), await depth(YARD_ENEMY, { x: -150, y: 240 })];
      same('階を選ぶと、その階のものだけが濃く、ほかは、弱く残る', [mine > 0.95, other > 0.3 && other < 0.5], [true, true]);
      await page.getByRole('radio', { name: '地上' }).check({ force: true });
      await settled(page);
      same('地上に戻すと、戻る', await both(), ['敵', '敵']);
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
      same('届かないと、短く知らせる', [await note(), await seen(page, ENEMY)], ['印を読み込めませんでした。つながると、出ます。', '地面']);
      same('絵が届かなくても、ワープは、自作の形で、同じ場所に出る', farOf(await colorOf(page, A), await colorOf(page, A, [-20, 0])) > 60, true);
      await inside(page, ({ maps }) => {
        maps.loses = (path) => /pictures\/[a-z]/.test(path);
        maps.tell();
      });
      await settled(page);
      const [dot, ground] = [await colorOf(page, ENEMY), await colorOf(page, ENEMY, [9, 9])];
      same('つながったら引き直す。絵が無いあいだは、小さな点', [await note(), farOf(dot, ground) > 60, nameOf(ground)], ['', true, '地面']);
      await inside(page, ({ maps }) => {
        maps.loses = () => false;
        maps.tell();
      });
      await settled(page);
      same('絵も届けば、同じ場所で、絵に替わる', [await seen(page, ENEMY, [9, 9]), await seen(page, A)], ['敵', 'ワープ']);
      const show = async (map, spot) => {
        await inside(page, ({ stage }, [id, to]) => stage.show(id, { spot: to, zoom: 0 }), [map, spot]);
        await settled(page);
      };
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
      same('止まる前のものは、持っていない', [await note(), await seen(page, ENEMY, [9, 9]), await seen(page, A)], ['印を読み込めませんでした。つながると、出ます。', '地面', '地面']);
      await inside(page, ({ maps }) => {
        maps.loses = () => false;
      });
      await show('2', both);
      same('敵の印の無い地図へ移れば、敵が届かない知らせも、残らない', await note(), '');
      same('エラーが無い', page.troubles, []);
      const slow = await open(browser, { url: `${HOME}?map&marks&only=enemies&slow=700` });
      await until(() => slow.locator('[data-map]').getAttribute('data-map'), 'ready');
      await inside(slow, ({ stage }) => stage.go({ spot: { x: -3000, y: 2400 }, zoom: 0 }, { isInstant: true }));
      await inside(slow, ({ stage }, spot) => {
        window.inks = [];
        stage.add({ order: 97, draw: (pen, { place, ratio }) => window.inks.push([0, 9].map((by) => (({ x, y }) => [...pen.getImageData((x + by) * ratio, (y + by) * ratio, 1, 1).data].slice(0, 3))(place(spot)))) });
      }, ENEMY);
      await settled(slow);
      const isInk = ([r, g, b]) => r - g > 100 && r - b > 100;
      const inks = await slow.evaluate(() => window.inks);
      same('遅いときも、点が先に出て、あとから絵に替わる', [inks.some(([middle, side]) => !isInk(side) && farOf(middle, side) > 60), isInk(inks.at(-1)[1])], [true, true]);
    },

    async '印：動きを減らす設定と、出入り'(browser) {
      for (const [reducedMotion, name, isFaded] of [['reduce', '動きを減らす設定では、すぐ', false], ['no-preference', 'ふだんは、短く重ねて', true]]) {
        const page = await start(browser, '&only=statue', { reducedMotion });
        await go(page, HERE, -1);
        await inside(page, ({ marks }) => marks.show({ domain: true }));
        await settled(page);
        await inside(page, ({ stage, marks }, spot) => {
          marks.show({ domain: false });
          window.inks = [];
          stage.add({ order: 97, draw: (pen, { place, ratio }) => window.inks.push((({ x, y }) => [...pen.getImageData(x * ratio, y * ratio, 1, 1).data].slice(0, 3))(place(spot))) });
        }, C);
        await settled(page);
        await inside(page, ({ marks }) => marks.show({ domain: true }));
        await settled(page);
        const inks = await page.evaluate(() => window.inks);
        const kinds = new Set(inks.map((ink) => ink.join()));
        same(`${name}、消えて、また出る`, [kinds.size > 2, inks.map(nameOf).includes('地面'), nameOf(inks.at(-1))], [isFaded, true, '秘境']);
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
