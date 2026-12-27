// ゲームの物の部品（src/game/）の、見本の画面での確かめ（DK-0089・DK-0127〜DK-0132）。look.mjs が、ほかの確かめと一緒に走らせる。
//
// 絵は、自作の図形（sample/art/）。本物の絵での見た目は、手元でだけ見る（sample/game.tsx の `pictures=real`）。

/** その中の、絵の代わりの字のうち、枠からはみ出しているか、12px より小さい物。と、見えている字の数。 */
const wrongLetters = (at) =>
  at.evaluate((root) => {
    const wrong = [];
    let seen = 0;
    for (const el of root.querySelectorAll('span[style*="--count"]')) {
      if (getComputedStyle(el).display === 'none') continue;
      seen++;
      const range = document.createRange();
      range.selectNodeContents(el);
      const [text, box] = [range, el.parentElement].map((n) => n.getBoundingClientRect());
      if (text.left < box.left - 0.5 || text.right > box.right + 0.5 || parseFloat(getComputedStyle(el).fontSize) < 12) wrong.push(`${el.textContent}：${Math.round(text.width)}/${Math.round(box.width)}`);
    }
    return { wrong, seen };
  });

/**
 * その中の節（data-part）の字のうち、後ろの面に対して薄い物（4.5:1 に足りない。大きい字は 3:1）。と、見た字の数。欄に出ている値と、
 * 案内の字も見る。面の色は、親の面を、下から重ねて出す。面が親でない字は、見られない：切替の札（面は、隣の input）・絵の上に載る字
 * （この見本には無い）。押せない物の字は、数えない。
 */
const faintTexts = (at) =>
  at.evaluate((root) => {
    const dot = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
    // 1度読んだ色は、覚えておく（字の数 × 親の数だけ読むと、PC が混んでいるとき、Firefox で 1 回に 10 秒を超えた）。
    const known = new Map();
    const read = (color) => {
      if (known.has(color)) return known.get(color);
      dot.clearRect(0, 0, 1, 1);
      dot.fillStyle = color;
      dot.fillRect(0, 0, 1, 1);
      const { data } = dot.getImageData(0, 0, 1, 1);
      known.set(color, data);
      return data;
    };
    const over = ([r, g, b, a], back, clear = 1) => [r, g, b].map((v, i) => back[i] + ((v - back[i]) * a * clear) / 255);
    const light = (color) => {
      const [r, g, b] = color.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const faint = [];
    let seen = 0;
    const judge = (el, style, text, clear = 1) => {
      seen++;
      let back = [255, 255, 255];
      const parents = [];
      for (let up = el; up; up = up.parentElement) parents.unshift(getComputedStyle(up));
      for (const { backgroundColor, opacity, filter } of parents) {
        back = over(read(backgroundColor), back);
        clear *= Number(opacity) * Number(/opacity\(([\d.]+)\)/.exec(filter)?.[1] ?? 1);
      }
      const [low, high] = [light(back), light(over(read(style.color), back, clear))].sort((a, b) => a - b);
      const size = parseFloat(style.fontSize);
      if ((high + 0.05) / (low + 0.05) < (size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5)) faint.push(`${text}：${((high + 0.05) / (low + 0.05)).toFixed(2)}`);
    };
    for (const el of root.querySelectorAll('[data-part] *')) {
      if (!el.getClientRects().length || el.closest('.sr-only, :disabled, label:has([type=radio])')) continue;
      const text = [...el.childNodes].flatMap((n) => (n.nodeType === 3 && n.data.trim() ? [n.data.trim()] : [])).join();
      if (text) judge(el, getComputedStyle(el), text);
      const before = getComputedStyle(el, '::before');
      if (before.content === '"?"') judge(el, before, '?', Number(before.opacity));
      if (!el.matches('select, input:not([type=checkbox])')) continue;
      const hint = el.matches(':placeholder-shown') ? getComputedStyle(el, '::placeholder') : null;
      if (hint) judge(el, hint, el.placeholder, Number(hint.opacity));
      else judge(el, getComputedStyle(el), el.selectedOptions?.[0]?.text ?? el.value);
    }
    return { faint, seen };
  });

/** 名前の語のうち、途中で折れているか、入れ物からはみ出している物。 */
const brokenWords = (names) =>
  names.evaluateAll((all) =>
    all.flatMap((el) => {
      const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const range = document.createRange();
      const box = el.getBoundingClientRect();
      const out = [];
      for (let text = walk.nextNode(); text; text = walk.nextNode()) {
        if (text.parentElement.closest('.sr-only')) continue;
        for (const m of text.data.matchAll(/[^\s\-（）・]+/g)) {
          range.setStart(text, m.index);
          range.setEnd(text, m.index + m[0].length);
          const rects = [...range.getClientRects()];
          if (new Set(rects.map((r) => Math.round(r.top))).size > 1 || rects.some((r) => r.right > box.right + 1 || r.left < box.left - 1)) out.push(m[0]);
        }
      }
      return out;
    }),
  );

export function gameChecks({ same, until, open, part, still, overflow, tooNarrow, shownOf, focusedName, changed, lights, engine, HOME, WIDTHS }) {
  const GAME = `${HOME}?game`;
  const at = (page, id) => page.getByTestId(id);
  /** 札を、まわりも一緒に撮る（印の枠と、焦点の輪は、札の外に出る）。 */
  const around = async (page, el) => {
    let box;
    // WebKit は、読み終わるときに、送った所を頭へ戻すことがある。写る所に来るまで、送り直す。
    await until(async () => {
      await el.evaluate((n) => n.scrollIntoView({ block: 'center' }));
      await still(page);
      box = await el.boundingBox();
      return box.y >= 12 && box.y + box.height + 12 <= page.viewportSize().height;
    }, true);
    return page.screenshot({ clip: { x: box.x - 12, y: box.y - 12, width: box.width + 24, height: box.height + 24 } });
  };
  const optionNames = (list) => list.evaluate((el) => [...el.querySelectorAll('[role=option]')].map((n) => n.lastElementChild.textContent));
  const chosen = (list) => list.evaluate((el) => [...el.querySelectorAll('[aria-selected=true]')].map((n) => n.lastElementChild.textContent));
  /**
   * 斜めの帯の端（絵が無いときに見る。席の面が、1色になる）。いつもの位置と、半分ずらした位置で、後ろの墨が線で見える端（`lines`）と、
   * 足りない席の点線が見えた回数（`dashes`）と、すき間の墨の線が3本でない帯（`seams`）。線：端の前後の1点が、すぐ外と、少し内の、どちらよりも
   * 暗い。点線：濃い所と薄い所が、両方ある。すき間の線は、字の無い、上の端の近くの段で数える。
   */
  const rims = async (page) => {
    const group = part(page, '編成の帯と顔の並び');
    const [lines, seams, dashes] = [[], [], { 右: 0, 上: 0, 下: 0 }];
    for (const shift of [0, 0.5]) {
      const boxes = await group.evaluate((el, by) => {
        el.scrollIntoView({ block: 'start' });
        const bands = [...el.querySelectorAll('[role=img]')].slice(0, 6);
        for (const band of bands) Object.assign(band.style, { position: 'relative', left: `${by}px`, top: `${by}px` });
        return bands.map((band) => { const { left, top, right, bottom } = band.getBoundingClientRect(); return { left, top, right, bottom }; });
      }, shift);
      const from = { x: Math.floor(Math.min(...boxes.map((b) => b.left))) - 8, y: Math.floor(Math.min(...boxes.map((b) => b.top))) - 8 };
      const dots = await lights(page, { ...from, width: Math.ceil(Math.max(...boxes.map((b) => b.right))) + 8 - from.x, height: Math.ceil(Math.max(...boxes.map((b) => b.bottom))) + 8 - from.y });
      const span = (a, b) => Array.from({ length: Math.round(b) - Math.round(a) }, (_, i) => Math.round(a) + i);
      const mean = (all) => all.reduce((sum, one) => sum + one, 0) / all.length;
      for (const [i, box] of boxes.entries()) {
        const [left, right, top, bottom] = [box.left - from.x, box.right - from.x, box.top - from.y, box.bottom - from.y];
        const [wide, high] = [right - left, bottom - top];
        const rows = span(top + high / 4, bottom - high / 4);
        const [first, last] = [span(left + 8, left + 8 + wide / 8), span(right - 8 - wide / 8, right - 8)];
        // 端から p だけ内の、1点の幅の筋。
        const sides = {
          左: (p) => rows.map((y) => dots[y][Math.round(left) + p]),
          右: (p) => rows.map((y) => dots[y][Math.round(right) - 1 - p]),
          上: (p) => [...first, ...last].map((x) => dots[Math.round(top) + p][x]),
          下: (p) => [...first, ...last].map((x) => dots[Math.round(bottom) - 1 - p][x]),
        };
        // 4人そろった帯は、四方。分からない人のいる帯は、左右だけ（白に近い面では、上下の端のぼかしも、少し暗く見える）。
        for (const side of i < 4 ? ['左', '右', '上', '下'] : i === 5 ? ['左', '右'] : []) {
          const dark = Math.min(...[-1, 0, 1].map((p) => mean(sides[side](p))));
          if (dark < 0.7 * Math.min(mean(sides[side](-4)), mean(sides[side](5)))) lines.push(`${i + 1}本めの${side}（${shift}）`);
        }
        if (i < 4) {
          const dark = dots[Math.round(top) + 3].slice(Math.round(left) + 4, Math.round(right) - 4).map((light) => light < 0.1);
          const count = dark.filter((now, x) => now && !dark[x - 1]).length;
          if (count !== 3) seams.push(`${i + 1}本め：${count}（${shift}）`);
        }
        if (i !== 4) continue;
        const frame = {
          右: (p) => span(top + 8, bottom - 8).map((y) => dots[y][Math.round(right) - 1 - p]),
          上: (p) => last.map((x) => dots[Math.round(top) + p][x]),
          下: (p) => last.map((x) => dots[Math.round(bottom) - 1 - p][x]),
        };
        for (const [side, at] of Object.entries(frame)) {
          const near = [-1, 0, 1].map(at);
          const strip = near[0].map((_, n) => Math.min(...near.map((one) => one[n])));
          if (Math.min(...strip) < 0.75 * Math.min(mean(at(-4)), Math.max(...strip))) dashes[side]++;
        }
      }
      await group.evaluate((el) => { for (const band of el.querySelectorAll('[role=img]')) Object.assign(band.style, { position: '', left: '', top: '' }); });
    }
    return { lines, seams, dashes };
  };
  /** その中を、上から下まで見せて、近づいた絵を、全部取りに行かせる。 */
  const showAll = (page) => page.evaluate(async () => {
    for (let y = 0; y < document.documentElement.scrollHeight; y += innerHeight / 2) {
      scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 40));
    }
    scrollTo(0, 0);
  });

  return {
    async 'ゲームの物：はみ出さない'(browser) {
      const page = await open(browser, { url: GAME });
      const settled = async () => {
        await page.evaluate(() => new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 50)));
        return until(() => overflow(page), 0);
      };
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: 800 });
        same(`ゲームの物：幅 ${width} で、横にはみ出さない`, await settled(), 0);
      }
      await page.evaluate(() => document.documentElement.style.setProperty('font-size', '200%'));
      for (const width of [320, 390, 1440]) {
        await page.setViewportSize({ width, height: 800 });
        same(`ゲームの物：字が2倍でも、幅 ${width} で、横にはみ出さない`, await settled(), 0);
        // 席の中の欄が、席の外に出ていないか（横に送らなくても、欠けて見える）。
        same(`ゲームの物：字が2倍で、幅 ${width} でも、編成の席から、欄がはみ出さない`, await page.evaluate(() => [...document.querySelectorAll('[data-seats] > *')].flatMap((seat) => {
          const box = seat.getBoundingClientRect();
          return [...seat.querySelectorAll('button, select')].filter((el) => { const r = el.getBoundingClientRect(); return r.right > box.right + 0.5 || r.left < box.left - 0.5 || r.width < 30; }).map((el) => el.getAttribute('aria-label') ?? el.textContent);
        })), []);
        const seated = page.locator('[data-seats] .voice-name, [data-seats] button[aria-haspopup=dialog] > :nth-last-child(2)');
        same(`ゲームの物：字が2倍で、幅 ${width} でも、編成の席の、人と武器の名前が、語の途中で折れない`, [await seated.count(), await brokenWords(seated)], [6, []]);
      }
      same('止められた物・エラー', page.troubles, []);
    },

    async 'ゲームの物：押せる物の名前と、焦点の輪'(browser) {
      const page = await open(browser, { url: GAME });
      const tree = await page.locator('body').ariaSnapshot();
      same('ゲームの物：名前の無い、押せる物・絵', tree.split('\n').filter((l) => /^\s*- (?:button|link|textbox|combobox|group|listbox|option|img|radio)(?:\s*\[|:|$)/.test(l)), []);
      same('ゲームの物：番号が、読み上げに出ない', tree.match(/1\d{7}|19999/g), null);
      const missing = [];
      let count = 0;
      for (const el of await page.$$('main :is(a, button, input, select):enabled')) {
        await page.keyboard.press('Shift');
        const ring = await el.evaluate((n) => {
          if (n.matches('[type=radio]')) return null; // 切替は、部品の見本で見る
          n.focus({ focusVisible: true });
          const s = getComputedStyle(n);
          return `${n.getAttribute('aria-label') ?? n.textContent}：${s.outlineStyle} ${s.outlineWidth}`;
        });
        if (ring === null) continue;
        count++;
        if (!ring.endsWith('：solid 2px')) missing.push(ring);
      }
      same('ゲームの物：焦点の輪が、2px で出ない物', missing, []);
      same('ゲームの物：焦点を見た物の数が 30 より多い', count > 30);
      // 選んである札は、太い枠が出ている。焦点が来たら、見た目が替わる。
      const plate = at(page, 'plates-pick').getByRole('button').first();
      const shot = () => around(page, plate);
      await page.mouse.move(0, 0);
      await page.evaluate(() => document.activeElement.blur());
      same('はじめから選んである札に、印がある', await plate.getAttribute('aria-pressed'), 'true');
      const off = await shot();
      await page.keyboard.press('Shift');
      await plate.evaluate((el) => el.focus({ focusVisible: true }));
      same('選んである札でも、焦点の輪が見える', (await changed(page, off, await shot())) > 80);
    },

    async 'ゲームの物：絵が無いとき'(browser) {
      // 絵が無いと、絵そのものの読み上げの箱が増えるので、外の枠だけを測る。
      const places = (page) => page.evaluate(() => ['[data-part="小さい絵"] [style*="width"]', '[data-part="人の札"] :is([role=img], button)', '[data-part="編成の帯と顔の並び"] [role=img]', '[data-part="編成の帯と顔の並び"] [role=img] > *'].flatMap((css) => [...document.querySelectorAll(css)].map((el) => { const r = el.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map((v) => Math.round(v + (v === r.top ? scrollY : 0))).join(); })));
      let whole;
      for (const [state, called] of [['', '絵があるとき'], ['&pictures=halt', '止めているとき'], ['&pictures=lost', '届かないとき']]) {
        const page = await open(browser, { width: 390, height: 844, url: 'about:blank' });
        const asked = [];
        page.on('request', (r) => { if (/\.(?:svg|webp)/.test(r.url())) asked.push(r.url()); });
        await page.goto(GAME + state);
        await page.locator('html[data-fonts=ready]').waitFor({ state: 'attached' });
        await showAll(page);
        const main = page.locator('main');
        // 薄くした人の、絵の代わりの字も、読める。絵が無いときは、代わりの字（880 ほど）が出そろってから見る。
        const least = state ? 1700 : 800;
        let read;
        await until(async () => {
          read = await faintTexts(main);
          if (read.seen <= least) await showAll(page); // 見える所へ来たときに取る絵が、流したときに、まだ無かった
          return read.seen > least;
        }, true);
        same(`${called}：画面の字は、どれも、後ろの面に対して 4.5:1 以上（${read.seen}）`, [read.faint, read.seen > least], [[], true]);
        if (!state) {
          whole = await places(page);
          same('絵があるときは、絵の代わりの字が出るのは、表に無い物だけ', await until(async () => (await part(page, '小さい絵').evaluate((el) => [...el.querySelectorAll('span[style*="--count"]')].filter((n) => getComputedStyle(n).display !== 'none').map((n) => n.textContent))), ['？', '？']), ['？', '？']);
          same('絵を、取りに行っている', asked.length > 30);
          await page.context().close();
          continue;
        }
        if (state.endsWith('halt')) same('止めているときは、絵を、1枚も取りに行かない', asked, []);
        const got = await until(async () => { const { wrong, seen } = await wrongLetters(part(page, '小さい絵')); return [wrong, seen]; }, [[], 27]);
        same(`${called}：小さい絵の全部に、字が、枠の中に、12px より大きく出る`, got, [[], 27]);
        await until(async () => (await wrongLetters(main)).seen > 300, true);
        const all = await wrongLetters(main);
        same(`${called}：画面のどの絵の代わりの字も、枠の中に収まる（${all.seen}）`, [all.wrong, all.seen > 300], [[], true]);
        same(`${called}：札・帯・並びの、場所と大きさは、絵があるときと同じ`, await places(page), whole);
        const list = at(page, 'pick-people').getByRole('listbox');
        await list.getByRole('option', { name: 'Nahida' }).click();
        const picked = ['Furina', 'Nahida', 'Traveler（Lumine・水）'];
        same(`${called}：名前で、選べる`, await until(() => chosen(list), picked), picked);
        await page.setViewportSize({ width: 1440, height: 900 });
        await showAll(page);
        same(`${called}：広い画面でも、字が枠の中に収まる`, (await wrongLetters(main)).wrong, []);
        const { lines, seams, dashes } = await rims(page);
        same(`${called}：斜めの帯の端に、後ろの墨が、線で見えない`, lines, []);
        same(`${called}：斜めの帯のすき間に、墨の線が、3本とも見える`, seams, []);
        // Firefox は、画素比 1 の半端な位置で、点線を、帯の切り抜きの外へ出すことがある。上と下は、どちらかの位置で見えればよい。
        same(`${called}：足りない席の点線が、隠れない`, [dashes.右, dashes.上 > 0, dashes.下 > 0], [2, true, true]);
        // 顔の並びは、次の丸が重なる。縮んでいない並びでは、字は、その手前に収まる。
        const under = await part(page, '編成の帯と顔の並び').evaluate((el) => [...el.querySelectorAll('[role=img][style*="--size"] > * + *')].flatMap((next) => {
          const letter = [...next.previousElementSibling.querySelectorAll('span[style*="--count"]')].find((n) => getComputedStyle(n).display !== 'none');
          if (!letter) return [];
          const range = document.createRange();
          range.selectNodeContents(letter);
          return [range.getBoundingClientRect().right > next.getBoundingClientRect().left + 0.5 ? letter.textContent : ''];
        }));
        same(`${called}：顔の並びの字が、次の丸に隠れない（${under.length}）`, [under.filter(Boolean), under.length > 20], [[], true]);
        same('止められた物・エラー', page.troubles, []);
        await page.context().close();
      }
    },

    async 'ゲームの物：全部の名前が、語の途中で折れない'(browser) {
      const page = await open(browser, { url: `${GAME}=all` });
      const names = page.locator('[data-part="全部の札"] .voice-name');
      for (const [width, size] of [[1440, '100%'], [390, '100%'], [390, '200%']]) {
        await page.setViewportSize({ width, height: 900 });
        await page.evaluate((s) => document.documentElement.style.setProperty('font-size', s), size);
        await page.waitForTimeout(100);
        // 字を 2倍 にした3列の札は、列の数を、画面が減らす。ここでは、1列にして見る。
        await page.evaluate((one) => { document.querySelector('[data-part="全部の札"] > div').style.gridTemplateColumns = one ? '1fr' : ''; }, size === '200%');
        same(`幅 ${width}・字 ${size}：全部の人の札で、名前が入り切る`, [await names.count(), await brokenWords(names)], [128, []]);
      }
      await page.goto(GAME);
      for (const width of [390, 1440]) {
        await page.setViewportSize({ width, height: 900 });
        for (const id of ['pick-people', 'pick-weapons']) {
          const found = at(page, id).locator('[role=option] > :last-child');
          await until(() => found.count(), id === 'pick-people' ? 128 : 255);
          same(`幅 ${width}：選ぶ格子（${id}）の、全部の名前が、語の途中で折れない`, [await found.count(), await brokenWords(found)], [id === 'pick-people' ? 128 : 255, []]);
        }
        await at(page, 'pick-weapon').getByRole('button').click();
        const box = page.getByRole('dialog');
        await box.waitFor();
        await still(page);
        const inside = box.locator('[role=option] > :last-child');
        await until(() => inside.count(), 59);
        same(`幅 ${width}：浮く板の中でも、武器の名前が、語の途中で折れない`, [await inside.count(), await brokenWords(inside)], [59, []]);
        await page.keyboard.press('Escape');
        await box.waitFor({ state: 'detached' });
      }
    },

    async 'ゲームの物：見える所の絵だけを、取りに行く'(browser) {
      const page = await open(browser, { width: 390, height: 844, url: 'about:blank' });
      const asked = new Set();
      page.on('request', (r) => { const m = /\/weapon[^/]*\.svg\?(.+)/.exec(r.url()); if (m) asked.add(m[1]); });
      await page.goto(GAME);
      await page.locator('html[data-fonts=ready]').waitFor({ state: 'attached' });
      // 長い一覧の残りは、あとから足される。WebKit は、送った位置を保たないので、足し終わる前に開くと、欄も浮く板も、画面の外へ押される。
      await until(() => page.getByTestId('pick-people').locator('[role=option]').count(), 128);
      await until(() => page.getByTestId('pick-weapons').locator('[role=option]').count(), 255);
      const field = at(page, 'pick-weapon').getByRole('button');
      await field.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      await page.waitForTimeout(500);
      const before = asked.size;
      await field.click();
      const box = page.getByRole('dialog');
      await box.waitFor();
      await still(page);
      await page.waitForTimeout(500);
      const opened = asked.size;
      same(`武器の一覧（59本）を開いても、全部は取りに行かない（${before}→${opened}）`, opened - before < 45);
      const last = box.getByRole('option').last();
      same('下まで送ると、そこの絵が届く', await until(async () => {
        await box.evaluate((el) => { el.scrollTop = el.scrollHeight; });
        return last.locator('img').evaluate((el) => el.complete && el.naturalWidth > 0);
      }, true));
      await page.keyboard.press('Escape');
      await box.waitFor({ state: 'detached' });
      const list = at(page, 'pick-weapons');
      await list.evaluate((el) => el.scrollIntoView());
      await page.waitForTimeout(500);
      same(`255本の一覧の頭を見ても、全部は取りに行かない（${asked.size}）`, asked.size < 200);
      same('止められた物・エラー', page.troubles, []);
    },

    async 'ゲームの物：人の札'(browser) {
      const page = await open(browser, { url: GAME });
      const picks = at(page, 'plates-pick');
      const pressed = () => picks.evaluate((el) => [...el.querySelectorAll('button')].map((n) => n.getAttribute('aria-pressed')));
      await picks.getByRole('button', { name: /^Raiden Shogun/ }).click();
      same('押すと、選ばれる', await until(pressed, ['true', 'true', 'false', 'false']), ['true', 'true', 'false', 'false']);
      await picks.getByRole('button', { name: /^Furina/ }).click();
      same('もう1度押すと、外れる', await until(pressed, ['false', 'true', 'false', 'false']), ['false', 'true', 'false', 'false']);
      same('薄くした札は、訳を、目でも読み上げでも伝える', [await picks.getByRole('button', { name: 'Sangonomiya Kokomi、持っていない' }).count(), await picks.getByText('持っていない').isVisible()], [1, true]);

      const opens = at(page, 'plates-open');
      await opens.scrollIntoViewIfNeeded();
      const plate = (name) => opens.getByRole('button', { name });
      await plate(/^Traveler（Lumine・水）/).click();
      const sheet = page.getByRole('dialog', { name: 'キャラの詳細' });
      await sheet.waitFor();
      await still(page);
      await plate(/^不明なキャラ/).click();
      const now = () => opens.evaluate((el) => [...el.querySelectorAll('[aria-current]')].map((n) => n.getAttribute('aria-label').split('、')[0]));
      same('開いたまま、別の札を押すと、印が移り、閉じない', [await until(now, ['不明なキャラ']), await sheet.count()], [['不明なキャラ'], 1]);
      await page.keyboard.press('Escape');
      await sheet.waitFor({ state: 'detached' });
      await opens.getByRole('button', { name: '編成に入れる' }).first().click();
      await page.waitForTimeout(300);
      same('角の操作を押しても、札は開かない', await sheet.count(), 0);
      // 絵が後ろの面を隠す人でも、色が見える：名札の上の帯に、その色の点がある。
      const strips = await picks.evaluate((el) => {
        const probe = document.createElement('i');
        el.append(probe);
        const names = Object.fromEntries(['hydro', 'electro', 'cryo', 'geo', 'rule'].map((name) => { probe.style.color = `var(--color-${name})`; return [getComputedStyle(probe).color, name]; }));
        probe.remove();
        return [...el.querySelectorAll('button')].map((n) => names[getComputedStyle(n.firstElementChild, '::after').backgroundColor] ?? '？');
      });
      same('名札の上の帯が、その人の元素の色になり、薄くした札では、沈む', strips, ['hydro', 'electro', 'cryo', 'rule']);
      same('止められた物・エラー', page.troubles, []);
    },

    async 'ゲームの物：キャラと武器を選ぶ'(browser) {
      const page = await open(browser, { url: GAME });
      const people = at(page, 'pick-people');
      const list = people.getByRole('listbox');
      const seats = () => people.getByRole('group', { name: '選んでいるもの' }).evaluate((el) => [...el.querySelectorAll('button')].map((n) => n.getAttribute('aria-label')));
      const element = (name) => people.getByRole('button', { name, exact: true });
      const travelers = () => list.evaluate((el) => [...el.querySelectorAll('[role=option]')].map((n) => n.lastElementChild.textContent).filter((n) => n.startsWith('Traveler')));
      same('旅人は、2人だけ並ぶ。選んである人は、その元素のまま', [await until(async () => (await optionNames(list)).length, 128), await travelers()], [128, ['Traveler（Lumine・水）', 'Traveler（Aether）']]);
      await element('炎').click();
      same('元素で絞ると、旅人は、その元素の人になる', await until(travelers, ['Traveler（Lumine・炎）', 'Traveler（Aether・炎）']), ['Traveler（Lumine・炎）', 'Traveler（Aether・炎）']);
      same('絞っている間も、選んである人は、席に見えている', await seats(), ['Furina を外す', 'Traveler（Lumine・水） を外す'].map((n) => n.replace(' を', 'を')));
      await element('雷').click();
      same('元素を2つで絞っても、選んである旅人は、その元素のまま並び、格子で外せる', await until(travelers, ['Traveler（Lumine・水）', 'Traveler（Aether）']), ['Traveler（Lumine・水）', 'Traveler（Aether）']);
      await element('雷').click();
      await element('炎').click();
      const owned = people.getByRole('button', { name: '持っているキャラから' });
      const clear = people.getByRole('button', { name: /^絞り込みを外す/ });
      await owned.click();
      await element('草').click();
      same('持っているキャラから、元素を1つで絞ると、選んである旅人も、その元素でなければ、並ばない（1人もいない）', await until(() => clear.count(), 1), 1);
      await element('草').click();
      await element('水').click();
      const wet = ['Furina', 'Kokomi', 'Traveler（Lumine・水）'];
      same('持っているキャラから、元素で絞ると、どちらにも当てはまる人だけが並ぶ', await until(() => optionNames(list), wet), wet);
      await element('水').click();
      await owned.click();
      await element('炎').click();
      await until(travelers, ['Traveler（Lumine・炎）', 'Traveler（Aether・炎）']);
      await list.getByRole('option', { name: 'Traveler（Lumine・炎）' }).click();
      same('元素の違う同じ旅人を選ぶと、席で入れ替わる（2人にならない）', await until(seats, ['Furinaを外す', 'Traveler（Lumine・炎）を外す']), ['Furinaを外す', 'Traveler（Lumine・炎）を外す']);
      await element('炎').click();
      await until(async () => (await optionNames(list)).length, 128);
      await owned.click();
      const mine = ['Furina', 'Wriothesley', 'Kokomi', 'Raiden', 'Traveler（Lumine・水）'];
      same('持っているキャラだけになり、旅人は、持っている元素で並ぶ', await until(() => optionNames(list), mine), mine);
      await element('草').click();
      same('当てはまる人がいないと、外したときの数を出す', await until(() => clear.textContent().catch(() => ''), '絞り込みを外す（5件）'), '絞り込みを外す（5件）');
      await clear.click();
      await owned.click();
      const find = people.getByRole('textbox', { name: '名前で探す' });
      for (const { typed, want } of [
        { typed: 'lumine', want: ['Traveler（Lumine・炎）'] },
        { typed: 'ふりーな', want: ['Furina'] },
        { typed: 'kamisato', want: ['Ayato', 'Ayaka'] },
        { typed: '旅人', want: ['Traveler（Lumine・炎）', 'Traveler（Aether）'] },
      ]) {
        await find.fill(typed);
        same(`「${typed}」で、見つかる`, await until(() => optionNames(list), want), want);
      }
      await find.fill('');

      const field = at(page, 'pick-weapon').getByRole('button');
      await field.click();
      const box = page.getByRole('dialog');
      await box.waitFor();
      await still(page);
      const arms = box.getByRole('listbox');
      same('種類を決めた一覧には、その種類だけが並び、種類で絞る札は出ない', [await until(() => arms.getByRole('option').count(), 59), await box.getByRole('group', { name: '種類で絞る' }).count(), await arms.getByRole('group').count()], [59, 0, 3]);
      await box.getByRole('textbox').fill('kokomiだれでもない');
      await box.getByText(/見つかりません/).waitFor();
      await box.getByRole('textbox').fill('jade');
      await until(() => arms.getByRole('option').count(), 1);
      await arms.getByRole('option', { name: 'Primordial Jade Cutter' }).click();
      await box.waitFor({ state: 'detached' });
      same('選ぶと閉じ、欄の名前が替わり、焦点が欄に戻る', await until(() => page.evaluate(() => document.activeElement.textContent), '武器：Primordial Jade Cutter'), '武器：Primordial Jade Cutter');

      const sides = at(page, 'pick-sides');
      await sides.getByRole('button', { name: '水', exact: true }).click();
      const whole = () => sides.getByRole('listbox').evaluate((el) => [...el.querySelectorAll('[role=option]')].map((n) => [n.dataset.pick, n.lastElementChild.textContent]).filter(([, n]) => /Traveler|Manekin/.test(n)));
      const everyone = [['10000118', 'Manekina'], ['10000117', 'Manekin'], ['10000007', 'Traveler（Lumine）'], ['10000005', 'Traveler（Aether）']];
      same('探す条件では、元素で絞っても、旅人とドールは、1人まるごとのまま', await until(whole, everyone), everyone);
      same('止められた物・エラー', page.troubles, []);
    },

    async 'ゲームの物：編成を選ぶ'(browser) {
      for (const width of [1440, 390]) {
        const page = await open(browser, { width, height: 900, url: GAME });
        const team = at(page, 'team-solo');
        const members = (of) => of.evaluate((el) => [...el.querySelectorAll('[data-seats] > [role=group]')].map((n) => n.getAttribute('aria-label')));
        const seat = (of, name) => of.getByRole('group', { name, exact: true });
        const values = (at) => at.evaluate((el) => [...[...el.querySelectorAll('select')].map((n) => n.selectedOptions[0].textContent), el.querySelector('button[aria-haspopup=dialog] > :nth-last-child(2)').textContent]);
        const list = team.getByRole('listbox');
        const [furina, traveler] = ['Furina', 'Traveler（Lumine・水）'];
        same(`幅 ${width}：はじめの編成`, [await members(team), await values(seat(team, furina)), await values(seat(team, traveler))], [[furina, traveler], ['2凸', 'R1', 'Light of Foliar Incision'], ['?凸', '水元素', 'R?', '"Ultimate Overlord\'s Mega Magic Sword"']]);
        await list.getByRole('option', { name: 'Raiden' }).click();
        await until(async () => (await members(team)).length, 3);
        same(`幅 ${width}：Solo で選ぶと、持っている状態が入る`, await values(seat(team, 'Raiden Shogun')), ['0凸', 'R1', 'Engulfing Lightning']);
        // 用が済むと消えるボタン。焦点が、同じ席に残る。
        const fill = seat(team, traveler).getByRole('button', { name: '持っている状態を入れる' });
        await fill.focus();
        await page.keyboard.press('Enter');
        await fill.waitFor({ state: 'detached' });
        same(`幅 ${width}：持っている状態を入れると、ボタンが消え、焦点は、同じ席に残る`, [await values(seat(team, traveler)), await until(() => seat(team, traveler).evaluate((el) => el.contains(document.activeElement)), true)], [['6凸', '水元素', 'R5', 'Favonius Sword'], true]);
        await seat(team, furina).getByRole('combobox', { name: 'Furina：凸' }).selectOption({ label: '?凸' });
        same(`幅 ${width}：分からないに戻せて、持っている状態と違うと、入れ直すボタンが出る`, [await until(async () => (await values(seat(team, furina)))[0], '?凸'), await until(() => seat(team, furina).getByRole('button', { name: '持っている状態を入れる' }).count(), 1)], ['?凸', 1]);
        // 武器を替えると、前の武器の精錬は残らない。
        await seat(team, furina).getByRole('button', { name: /^Furina：武器/ }).click();
        const box = page.getByRole('dialog');
        await box.waitFor();
        await still(page);
        await box.getByRole('textbox').fill('favonius');
        await until(() => box.getByRole('option').count(), 1);
        await box.getByRole('option').first().click();
        await box.waitFor({ state: 'detached' });
        same(`幅 ${width}：武器を替えると、精錬は「分からない」に戻る`, await until(() => values(seat(team, furina)), ['?凸', 'R?', 'Favonius Sword']), ['?凸', 'R?', 'Favonius Sword']);
        // 旅人の元素。格子で替えても、席の欄で替えても、手で替えた精錬は残る。
        const fire = 'Traveler（Lumine・炎）';
        await seat(team, traveler).getByRole('combobox', { name: /精錬$/ }).selectOption({ label: 'R2' });
        await team.getByRole('button', { name: '炎', exact: true }).click();
        await list.getByRole('option', { name: fire }).click();
        await seat(team, fire).waitFor();
        same(`幅 ${width}：旅人の元素を、格子で替えられて、武器と精錬は残る`, [await members(team), await values(seat(team, fire))], [[furina, fire, 'Raiden Shogun'], ['?凸', '炎元素', 'R2', 'Favonius Sword']]);
        await team.getByRole('button', { name: '炎', exact: true }).click();
        await seat(team, fire).getByRole('combobox', { name: /元素$/ }).selectOption({ label: '水元素' });
        await seat(team, traveler).waitFor();
        same(`幅 ${width}：旅人の元素を、席の欄で替えられて、持っている状態に、手で替えた精錬が残る`, [await members(team), await values(seat(team, traveler))], [[furina, traveler, 'Raiden Shogun'], ['6凸', '水元素', 'R2', 'Favonius Sword']]);
        // 外す。
        await seat(team, 'Raiden Shogun').getByRole('button', { name: 'Raiden Shogunを外す' }).focus();
        await page.keyboard.press('Enter');
        await until(async () => (await members(team)).length, 2);
        same(`幅 ${width}：さいごの席を外すと、焦点は、前の席に移る`, await until(() => team.locator('[data-seats]').evaluate((el) => el.contains(document.activeElement) && document.activeElement !== el), true));
        await seat(team, furina).getByRole('button', { name: 'Furinaを外す' }).click();
        await until(async () => (await members(team)).length, 1);
        await team.getByRole('button', { name: /を外す$/ }).focus();
        await page.keyboard.press('Enter');
        same(`幅 ${width}：全部外しても、焦点は、席の並びに残る`, [await until(() => members(team), []), await until(() => focusedName(page), '編成')], [[], '編成']);

        // Co-op：同じキャラが2人。
        const coop = at(page, 'team-coop');
        const grid = coop.getByRole('listbox');
        same(`幅 ${width}：Co-op の残りの席は「分からない人」`, await coop.locator('[data-seats]').getByText('分からない人').count(), 3);
        await coop.getByRole('button', { name: '同じキャラをもう1人' }).click();
        same(`幅 ${width}：同じキャラを、2人にできる。読み上げの名前は、分かれる`, await until(() => members(coop), ['Raiden Shogun', 'Raiden Shogun（2人め）']), ['Raiden Shogun', 'Raiden Shogun（2人め）']);
        await grid.getByRole('option', { name: 'Raiden' }).click();
        same(`幅 ${width}：格子で外すと、1人だけ外れる`, await until(() => members(coop), ['Raiden Shogun']), ['Raiden Shogun']);
        await grid.getByRole('option', { name: 'Furina' }).click();
        await until(async () => (await members(coop)).length, 2);
        same(`幅 ${width}：Co-op で選んだ人は、本人のキャラとは限らないので、状態を入れない`, await values(seat(coop, 'Furina')), ['?凸', 'R?', '武器を選ぶ']);
        // 旅人は、だれかだけを選んで、元素は、あとから席で決めることが多い。
        const element = () => coop.getByRole('group', { name: /^Traveler/ }).getByRole('combobox', { name: /元素$/ });
        await grid.getByRole('option', { name: 'Traveler（Lumine）' }).click();
        await until(async () => (await members(coop)).length, 3);
        await element().selectOption({ label: '水元素' });
        await seat(coop, traveler).waitFor();
        same(`幅 ${width}：Co-op の席で、旅人の元素を決めても、本人の状態は入らない`, await values(seat(coop, traveler)), ['?凸', '水元素', 'R?', '武器を選ぶ']);
        await coop.getByRole('button', { name: '持っているキャラから' }).click();
        await until(() => grid.getByRole('option').count(), 5);
        await element().selectOption({ label: '炎元素' });
        await seat(coop, 'Traveler（Lumine・炎）').waitFor();
        await element().selectOption({ label: '水元素' });
        await seat(coop, traveler).waitFor();
        same(`幅 ${width}：持っているキャラから選んでいる間は、旅人の元素を決めると、状態が入る`, await values(seat(coop, traveler)), ['6凸', '水元素', 'R5', 'Favonius Sword']);
        await coop.getByRole('button', { name: `${traveler}を外す` }).click();
        await until(async () => (await members(coop)).length, 2);
        await grid.getByRole('option', { name: 'Wriothesley' }).click();
        await until(async () => (await members(coop)).length, 3);
        same(`幅 ${width}：持っているキャラから選んだ人には、状態が入る`, await values(seat(coop, 'Wriothesley')), ['1凸', 'R1', 'Cashflow Supervision']);
        // 矢印で移った物が、上に留まる欄に隠れない。
        await coop.getByRole('button', { name: '持っているキャラから' }).click();
        await until(() => grid.getByRole('option').count(), 128);
        await grid.getByRole('option').nth(100).focus();
        const views = [];
        for (let i = 0; i < 5; i++) { await page.keyboard.press('ArrowUp'); views.push(await shownOf(page)); }
        same(`幅 ${width}：矢印で移った人が、留まった欄に隠れない`, views.every((seen) => seen > 0.97));
        same(`幅 ${width}：止められた物・エラー`, page.troubles, []);
        await page.context().close();
      }
    },

    async 'ゲームの物：指・動き・色の設定'(browser) {
      const calm = await open(browser, { reducedMotion: 'reduce', url: GAME });
      same('ゲームの物：動きを減らす設定で、動く長さが残らない', await calm.evaluate(() => [...document.querySelectorAll('main *')].filter((el) => getComputedStyle(el).transitionDuration.split(',').some((d) => parseFloat(d) > 0)).length), 0);
      const forced = await open(browser, { forcedColors: 'active', url: GAME });
      if (await forced.evaluate(() => matchMedia('(forced-colors: active)').matches)) {
        const border = (sel) => forced.evaluate((s) => [...document.querySelectorAll(s)].filter((el) => { const c = getComputedStyle(el); return !(parseFloat(c.borderTopWidth) >= 1 && c.borderTopStyle !== 'none' && c.borderTopColor !== getComputedStyle(document.body).backgroundColor); }).length, sel);
        same('ゲームの物：面の色が消えても、札・帯・丸の形が、線で残る', [await border('[data-testid^=plates] > div > div > :first-child'), await border('[role=img][style*="--high"] > *, [role=img][style*="--size"] > * > *'), await border('[aria-label="元素で絞る"] button')], [0, 0, 0]);
        const plate = at(forced, 'plates-pick').getByRole('button').nth(1);
        const shot = async () => { await forced.mouse.move(2, 2); await forced.evaluate(() => document.activeElement.blur()); return around(forced, plate); };
        const off = await shot();
        await plate.click();
        same('ゲームの物：色をまとめて替える設定でも、選んだ札の印が見える', (await changed(forced, off, await shot())) > 150);
      }
      if (engine() === 'firefox') return; // Firefox は、指の画面をまねられない
      const page = await open(browser, { width: 390, height: 844, hasTouch: true, isMobile: true, url: GAME });
      for (const name of ['人の札', '編成を選ぶ']) same(`指で押すとき、44px に足りない物（${name}）`, await tooNarrow(page, `[data-part="${name}"]`), []);
      same('指で押すとき、44px に足りない物（元素の札）', await tooNarrow(page, '[data-testid=pick-people]'), []);
    },
  };
}
