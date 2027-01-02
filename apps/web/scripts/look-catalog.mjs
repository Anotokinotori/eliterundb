// 確認待ちの、ゲームの表と、敵の種類（DK-0224・DK-0225）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物。サーバーと、地図のデータの置き場所は、作り物。名前と絵も、作り物。
import { catalogFactsSchema, catalogId, mapIndexSchema } from '@eliterundb/domain';
import { asked, Book, PAGE, TUBE } from './look-requests.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();
const STORE = 'http://localhost:8282';
const HASH = '0123456789abcdef';

/** 見つけた物1つ。at：何分めに見つけたか。 */
const KINDS = { character: { rarity: 5, element: 'pyro', weaponType: 'sword' }, weapon: { rarity: 4, weaponType: 'bow' }, artifactSet: {} };
const thing = (n, { kind = 'character', at = n, current = null, ...more } = {}) => ({
  found: catalogFactsSchema.parse({ kind, key: `${kind === 'character' ? 19999 : 99}${String(n).padStart(3, '0')}`, name: { ja: `試験の物${n}`, en: `Test Thing ${n}` }, icon: `UI_Test_${n}`, ...KINDS[kind], ...more }),
  foundAt: NOW - DAY + at * MINUTE, current, declined: false,
});

/** 作り物の、ゲームの表の入れ物。答えの形は、サーバーの admin/catalog.ts。size：一度に答える数。 */
class Things {
  constructor(all = [], missing = [], size = 200) {
    Object.assign(this, { all, missing, size, asked: [], lost: new Set() });
  }
  find({ kind, key }) {
    return this.all.find((one) => one.found.kind === kind && one.found.key === key);
  }
  /** 取得元で、中身が変わった。 */
  amend(one, more) {
    Object.assign(one, { found: { ...one.found, ...more }, foundAt: NOW, declined: false });
  }
  does(json) {
    const row = ({ found, foundAt, current }) => ({ found, foundAt, current });
    const fits = (body) => { const one = this.find(body); return one?.found && one.foundAt === body.foundAt ? one : null; };
    return {
      catalog: () => {
        const [waiting, declined] = [false, true].map((which) => this.all.filter((one) => one.foundAt !== null && one.declined === which).sort((a, b) => a.foundAt - b.foundAt).map(row));
        return json(200, { waiting: waiting.slice(0, this.size), waitingTotal: waiting.length, declined, declinedTotal: declined.length, approved: [], approvedTotal: 0, fiveStars: [], source: { checkedAt: NOW, late: false, failure: null, failedAt: null, missing: this.missing, unreadable: [] } });
      },
      'catalog/approve': (body) => {
        const one = fits(body);
        if (one === null) return json(200, { approved: false });
        if ((one.found.kind !== 'artifactSet' && one.found.rarity === 5) !== (body.cost !== null)) return json(400, { error: 'bad-request' });
        Object.assign(one, { was: one.found, foundAt: null, declined: false });
        return json(200, { approved: true });
      },
      'catalog/decline': (body) => {
        const one = fits(body);
        const declined = one !== null && !one.declined;
        if (declined) one.declined = true;
        return json(200, { declined });
      },
      'catalog/withdraw': (body) => {
        const one = this.find(body);
        const withdrawn = one?.foundAt === null;
        if (withdrawn) one.foundAt = NOW;
        return json(200, { withdrawn });
      },
      'catalog/picture': (_, query) => {
        const key = query.get('key');
        this.asked.push(key);
        return this.lost.has(key) ? json(404, { error: 'not-found' }) : { status: 200, contentType: 'image/svg+xml', headers: { 'cache-control': 'no-store' }, body: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><circle cx="128" cy="128" r="110" fill="#${key.slice(-3)}"/></svg>` };
      },
    };
  }
}

/** 1色の絵（WebP の、劣化の無い形）。色で、どの種類の絵かが分かる。 */
function picture([red, green, blue], side = 64) {
  let bits = '';
  const put = (value, length) => { for (let i = 0; i < length; i++) bits += (value >> i) & 1; };
  put(0x2f, 8); put(side - 1, 14); put(side - 1, 14); put(0, 4); put(0, 3);
  for (const symbol of [green, red, blue, 255, 0]) { put(0b101, 3); put(symbol, 8); } // どの値も、1つだけ
  const body = Buffer.from((bits.padEnd(Math.ceil(bits.length / 16) * 16, '0').match(/.{8}/g) ?? []).map((byte) => parseInt(byte.split('').reverse().join(''), 2)));
  const head = Buffer.from('RIFF....WEBPVP8L....');
  head.writeUInt32LE(body.length + 12, 4);
  head.writeUInt32LE(body.length, 16);
  return Buffer.concat([head, body]);
}
const colorOf = (id) => [(Number(id) * 37) % 200 + 30, (Number(id) * 91) % 200 + 30, (Number(id) * 53) % 200 + 30];
const CLASSES = ['normal', 'normal', 'normal', 'boss', 'elite', 'elite', null];
const kindName = (n) => (n % 9 === 0 ? `試験の、とても長い名前の敵・その${n}` : `試験の敵${n}`);
const kindItem = (n, more = {}) => ({ id: String(n), name: kindName(n), now: null, proposed: CLASSES[n % CLASSES.length], waiting: true, ...more });
const marksOf = (n) => (n % 13) + 1;
/** 作り物の、敵の種類の分け（サーバーの admin/enemyKinds.ts）と、いまの地図。absent：いまの地図に無い種類。elites・fresh：並びに無くて、地図にだけある種類の数。 */
class Kinds {
  constructor(items = [], { absent = [], elites = 3, fresh = 2, at = null, before = null, record = { classes: {}, lapsed: [], extra: { at: null, kinds: {} } } } = {}) {
    Object.assign(this, { items, at, before, turn: 1, record, asked: [], lost: new Set(), held: null, isOn: true });
    const shown = items.filter(({ id }) => !absent.includes(id)).map(({ id, name }) => ({ id, name, elite: false }));
    const more = Array.from({ length: elites + fresh }, (_, i) => ({ id: String(900 + i), name: `地図だけの敵${i}`, elite: i < elites }));
    this.onMap = [...shown, ...more].map((one) => ({ ...one, picture: `/pictures/${one.id}-${HASH}.webp`, marks: Array.from({ length: marksOf(Number(one.id)) }, (_, i) => [i, 1]) }));
  }
  get stamp() {
    return String(this.turn).padStart(16, '0');
  }
  /** 案が変わった。 */
  propose(id, proposed) {
    this.turn++;
    this.items = this.items.map((one) => (one.id === id ? { ...one, proposed, waiting: true } : one));
  }
  decide(classes) {
    this.turn++;
    this.before = Object.fromEntries(this.items.map(({ id, now }) => [id, now?.class ?? null]));
    this.at = NOW;
    this.items = this.items.map((one) => ({ ...one, now: { name: one.name, class: classes[one.id] }, waiting: false }));
  }
  does(json) {
    const all = ({ classes }) => Object.keys(classes).length === this.items.length && this.items.every(({ id }) => id in classes);
    return {
      'map/kinds': (body) => {
        if (body === null) return json(200, { stamp: this.stamp, at: this.at, items: this.items, waitingTotal: this.items.filter(({ waiting }) => waiting).length, before: this.before });
        if (body.stamp !== this.stamp) return json(200, { decided: false });
        if (!all(body)) return json(400, { error: 'bad-request' });
        this.decide(body.classes);
        return json(200, { decided: true });
      },
    };
  }
  /** 置き場所の答え。lost：無い道。held：答える前に待つ物。 */
  async store(route) {
    const { pathname } = new URL(route.request().url());
    this.asked.push(pathname);
    await this.held?.(pathname);
    const headers = { 'access-control-allow-origin': '*' };
    const half = Math.ceil(this.onMap.length / 2);
    const mapOf = (id) => ({ id, name: `試験の地図${id}`, tiles: { set: `${id}-${HASH}`, origin: [100, 100], size: [512, 256], zooms: [0, 0], colors: ['#296873'], cells: ['.a'] }, floors: `/floors/${id}-${HASH}.json`, warps: `/warps/${id}-${HASH}.json`, enemies: `/enemies/${id}-${HASH}.json` });
    const index = { maps: [mapOf('2'), mapOf('7')] };
    mapIndexSchema.parse(index);
    // 2枚めの地図にも、1枚めの種類の1つを置く（印は、合わせた数になる）。
    const answers = { '/maps.json': index, '/make.json': this.record, [`/enemies/2-${HASH}.json`]: { kinds: this.onMap.slice(0, half) }, [`/enemies/7-${HASH}.json`]: { kinds: [...this.onMap.slice(half), ...this.onMap.slice(0, 1)] } };
    const id = /pictures\/(\d+)-/.exec(pathname)?.[1];
    if (this.lost.has(pathname) || this.lost.has(id)) return route.fulfill({ status: 404, headers }).catch(() => {});
    return (id ? route.fulfill({ status: 200, headers, contentType: 'image/webp', body: picture(colorOf(id)) }) : route.fulfill({ status: 200, headers, contentType: 'application/json', body: JSON.stringify(answers[pathname]) })).catch(() => {});
  }
}

export function catalogChecks({ admin, same, until, still, quiet, overflow, json }) {
  const { Desk, someone, enter, button, card, carded, did, rest, focused, told, fails, keep, calm, twice, lost, SIZES } = admin;
  /** 本番の、読んでよい所（_headers の connect-src）に、作り物の置き場所を足す。 */
  const opened = async (route) => {
    const response = await route.fetch();
    const { 'content-security-policy': rule, ...headers } = response.headers();
    await route.fulfill({ response, headers: { ...headers, 'content-security-policy': rule.replace("connect-src 'self'", `connect-src 'self' ${STORE}`) } });
  };
  async function look(browser, { things = [], missing, size, kinds = null, desk: more = {}, before, ...options } = {}) {
    const shelf = new Things(things, missing, size);
    const book = kinds ?? new Kinds();
    const desk = new Desk({ until: NOW + 60 * MINUTE, ...more, does: { ...shelf.does(json), ...book.does(json), ...more.does } });
    const page = await enter(browser, '/admin/queue', { desk, api: { pictures: json(200, { on: false, map: book.isOn }) }, ...options, before: async (p, context) => { await context.route(`${STORE}/**`, (route) => book.store(route)); await context.route((url) => url.pathname === '/admin/queue', opened); await before?.(p, context); } });
    return Object.assign(page, { shelf, book });
  }
  /** 2分たって、画面に戻る（読み直す）。 */
  const comeBack = async (page) => { page.desk.skew += 2 * MINUTE; await page.evaluate(() => { const now = Date.now; Date.now = () => now() + 120_000; document.dispatchEvent(new Event('visibilitychange')); }); };
  const said = (page, name) => page.desk.said.filter(([what]) => what === name).map(([, body]) => body);
  const ready = async (page, name) => { await until(async () => (await button(page, name).getAttribute('aria-disabled')) === 'true', false); await calm(page); };
  const item = ({ found: { kind, key }, foundAt }, more = {}) => ({ kind, key, foundAt, ...more });
  const open = (page) => page.locator('[data-open]');
  /** 操作の、置き場所。 */
  const places = (page) => page.evaluate(() => [...document.querySelectorAll('[data-open] button')].filter((el) => el.checkVisibility()).map((el) => { const r = el.getBoundingClientRect(); return [el.getAttribute('aria-label') ?? el.textContent, ...[r.left, r.top + scrollY, r.width, r.height].map(Math.round)]; }));
  const facts = (page) => open(page).evaluate((el) => Object.fromEntries([...el.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent.replaceAll(/前：|後：/g, '')])));
  /** 敵の種類の、数の前と後（左・右の見出しの下）。 */
  const sums = (page) => open(page).evaluate((el) => { const ul = el.querySelector('ul'); return [...(ul.closest('section').parentElement.firstElementChild.children)].map((one) => [...one.children].slice(1).map((p) => p.textContent).join('／')); });
  const title = (page) => page.getByRole('heading', { level: 1 }).textContent();

  return {
    async 'ゲームの表：1件ずつ、承認する・載せない'(browser) {
      const things = [
        thing(1), thing(2, { kind: 'weapon' }), thing(3, { kind: 'artifactSet' }),
        thing(4, { current: { ...thing(4).found, name: { ja: '試験の物4', en: 'Old Thing' }, element: null, cost: 'standard5' } }), thing(5),
      ];
      const page = await look(browser, { things, missing: [catalogId(things[1].found)] });
      await carded(page, '試験の物1');
      same('古い順に、1件を開いておく', [await rest(page), await title(page)], [[2, 3, 4, 5].map((n) => `試験の物${n}`), '確認待ち5件']);
      await until(() => open(page).getByRole('img', { name: '試験の物1の絵' }).evaluate((el) => el.complete && el.naturalWidth), 256);
      same('種類・★・元素・武器の種類。番号', [await open(page).getByText('キャラ・★5・炎・片手剣').count(), (await facts(page)).番号], [1, '19999001']);
      const first = await places(page);
      same('★5 は、分けのボタンが、承認のボタンになる', first.map(([name]) => name), ['前K', '次J', '後回しH', '後回しを戻す', '承認する（限定）', '承認する（恒常）', '承認する（数えない）', '載せないR']);
      await button(page, '承認する（恒常）').dblclick();
      await carded(page, '試験の物2');
      same('1度押すと、その分けで、見ていた1件だけを承認する', [said(page, 'catalog/approve'), await did(page)], [[item(things[0], { foundAt: NOW - DAY + MINUTE, cost: 'standard5' })], '済ませた1件：試験の物1を、承認しました（恒常）']);
      const second = await places(page);
      same('★4 は、承認のボタンが1つ。「載せない」の場所は、同じ', [second.map(([name]) => name).slice(4), second.at(-1)], [['承認するA', '載せないR'], first.at(-1)]);
      same('取得元から消えていれば、そう言う', await open(page).getByText('取得元から、消えています').count(), 1);

      await button(page, '試験の物1の承認を取り消す').click();
      await carded(page, '試験の物1');
      same('済ませた1件は、取り消せる。確認待ちに戻って、開く', [said(page, 'catalog/withdraw'), await title(page), await did(page), await focused(page)], [[{ kind: 'character', key: '19999001' }], '確認待ち5件', '', '試験の物1']);
      await page.keyboard.press('3');
      await carded(page, '試験の物2');
      same('戻した1件は、新しい番号で送る。キーでも、分けを選べる', said(page, 'catalog/approve').at(-1), item(things[0], { foundAt: NOW, cost: 'other' }));
      await page.keyboard.press('a');
      await carded(page, '試験の物3');
      same('★4 は、分けを送らない', said(page, 'catalog/approve').at(-1), { kind: 'weapon', key: '99002', foundAt: NOW - DAY + 2 * MINUTE, cost: null });
      await page.keyboard.press('r');
      await carded(page, '試験の物4');
      same('載せない。確かめの窓は、出ない', [said(page, 'catalog/decline'), await did(page)], [[item(things[2])], '済ませた1件：試験の物3を、載せないことにしました']);
      same('いまの表と違う所だけを、前と後で', await facts(page), { 英語の名前: 'Old Thing → Test Thing 4', 元素: '決まっていない → 炎', いまの分け: '恒常', 番号: '19999004', 見つけた: (await facts(page)).見つけた });
      await button(page, '試験の物3を決め直す').click();
      await carded(page, '試験の物3');
      same('載せないと決めた物も、決め直せる。数には、入らない', [await title(page), (await places(page)).map(([name]) => name).slice(4)], ['確認待ち2件', ['承認するA', '載せないままにする']]);
      await button(page, '載せないままにする').click();
      await carded(page, '試験の物4');
      same('やめれば、何も送らない', [said(page, 'catalog/decline').length, await rest(page)], [1, ['試験の物5']]);
      const sent = said(page, 'catalog/approve').length;
      await twice(button(page, '承認する（限定）'), '[data-open][aria-label="試験の物5"]', '承認する（限定）');
      await calm(page);
      same('次の1件が出たすぐあとの押しは、受けない', [await card(page), said(page, 'catalog/approve').length - sent], ['試験の物5', 1]);
      same('前の中身のある物は、取り消しても前に戻らないことがあるので、出さない', await page.getByRole('button', { name: /取り消す|決め直す/ }).count(), 0);
      quiet(page, '1件ずつ');
      await page.context().close();
    },

    async 'ゲームの表：操作が替わる所で、キーを続けても、ほかの操作に当たらない'(browser) {
      for (const { what, kinds: [first, next], name, key } of [
        { what: '★5 のあとに、そうでない物', kinds: ['character', 'weapon'], name: '承認する（限定）', key: 'Enter' },
        { what: 'そうでない物のあとに、★5', kinds: ['weapon', 'character'], name: '承認する', key: 'Space' },
      ]) {
        const page = await look(browser, { things: [thing(1, { kind: first }), thing(2, { kind: first }), ...[3, 4, 5].map((n) => thing(n, { kind: next }))] });
        await carded(page, '試験の物1');
        await calm(page);
        await button(page, name).focus();
        for (const n of [2, 3]) {
          await page.keyboard.press(key);
          await carded(page, `試験の物${n}`);
          await calm(page);
        }
        same(`${what}：同じ操作のあいだは、続けて押せる。替わったら、焦点は、1件の面へ`, [said(page, 'catalog/approve').length, await until(() => focused(page), '試験の物3')], [2, '試験の物3']);
        for (const _ of [1, 2, 3]) { await page.keyboard.press(key); await calm(page); }
        same(`${what}：続けて押しても、何も送らない`, [said(page, 'catalog/approve').length, said(page, 'catalog/decline').length, await card(page)], [2, 0, '試験の物3']);
        quiet(page, what);
        await page.context().close();
      }
      // 「載せないままにする」と「もう一度」のあと。
      const page = await look(browser, { things: [thing(1), thing(2), thing(3)] });
      await carded(page, '試験の物1');
      await calm(page);
      await page.keyboard.press('r');
      await carded(page, '試験の物2');
      await calm(page);
      await button(page, '試験の物1を決め直す').click();
      await carded(page, '試験の物1');
      await calm(page);
      await button(page, '載せないままにする').focus();
      await page.keyboard.press('Enter');
      await carded(page, '試験の物2');
      await calm(page);
      page.shelf.lost.add(page.shelf.all[2].found.key);
      await page.keyboard.press('Enter');
      await calm(page);
      same('決め直すのをやめたあとも、次の1件の「載せない」には、当たらない', [await card(page), said(page, 'catalog/decline').length, await focused(page)], ['試験の物2', 1, '試験の物2']);
      await button(page, '試験の物3を開く').click();
      await button(page, 'もう一度').waitFor();
      await calm(page);
      await button(page, 'もう一度').focus();
      page.shelf.lost.clear();
      await page.keyboard.press('Enter');
      await until(() => focused(page), '試験の物3');
      await page.keyboard.press('Enter');
      await calm(page);
      same('絵を頼み直したあとも、承認には当たらない', [await card(page), said(page, 'catalog/approve').length], ['試験の物3', 0]);
      quiet(page, 'やめる・もう一度');
      await page.context().close();
    },

    async 'ゲームの表：戻す操作が、ほかの端末や、届かない答えとぶつかる'(browser) {
      const page = await look(browser, { things: [thing(1), thing(2), thing(3)] });
      const { shelf, desk } = page;
      await carded(page, '試験の物1');
      await calm(page);
      await button(page, '承認する（限定）').click();
      await carded(page, '試験の物2');
      await calm(page);
      const real = desk.does.catalog;
      desk.does.catalog = () => null; // 取り消しは届いて、一覧の答えだけが来ない
      await button(page, '試験の物1の承認を取り消す').click();
      same('一覧が読めなくても、取り消したことを言う', [await until(() => did(page), '済ませた1件：試験の物1の承認を、取り消しました'), await card(page), said(page, 'catalog/withdraw').length], ['済ませた1件：試験の物1の承認を、取り消しました', '試験の物2', 1]);
      desk.does.catalog = real;
      await calm(page);
      await button(page, '載せない').click();
      await carded(page, '試験の物3');
      Object.assign(shelf.all[1], { foundAt: null, declined: false }); // ほかの端末で、承認した
      await comeBack(page);
      await until(() => title(page), '確認待ち2件');
      await calm(page);
      const word = '済ませた1件：試験の物2は、いま決め直せる分に、もうありません。ほかの端末で済んだのかもしれません';
      await button(page, '試験の物2を決め直す').click();
      same('ほかの端末で済んでいれば、そう言って、開いている1件は、そのまま', [await until(() => did(page), word), await card(page), await page.getByRole('button', { name: /決め直す$/ }).count()], [word, '試験の物3', 0]);
      await page.context().close();
    },

    async 'ゲームの表：見ているあいだに、替わる'(browser) {
      const things = [1, 2, 3, 4, 5, 6].map((n) => thing(n));
      const page = await look(browser, { things });
      const { shelf, desk } = page;
      await carded(page, '試験の物1');
      shelf.amend(things[0], { rarity: 4 });
      await button(page, '承認する（限定）').click();
      await told(page, '試験の物1は、中身が変わりました。もう1度見てから、押してください。');
      await ready(page, '承認する');
      same('見たあとに変わっていれば、承認しない。開いたまま、新しい中身になる', [await card(page), things[0].declined, (await places(page)).length], ['試験の物1', false, 6]);
      await button(page, '承認する').click();
      await carded(page, '試験の物2');
      same('見直して押すと、新しい中身の番号で送る', said(page, 'catalog/approve').at(-1), item(things[0], { foundAt: NOW, cost: null }));

      things[1].foundAt = null; // ほかの端末で、済んだ
      await button(page, '承認する（限定）').click();
      await until(() => did(page), '済ませた1件：試験の物2は、もう確認待ちにありませんでした');
      await carded(page, '試験の物3');

      const real = desk.does['catalog/approve'];
      desk.does['catalog/approve'] = (body) => { real(body); return null; }; // 届いたが、答えが来ない
      await button(page, '承認する（数えない）').click();
      await until(() => did(page), '済ませた1件：試験の物3は、もう確認待ちにありません。承認が届いたか、ほかの端末で済んでいます');
      desk.does['catalog/approve'] = real;
      await carded(page, '試験の物4');
      desk.early['catalog/approve'] = null; // 届いていない
      await button(page, '承認する（数えない）').click();
      await told(page, '試験の物4を承認できたか、分かりません。答えが来ませんでした。もう一度、押してください。');
      await ready(page, '承認する（限定）');
      const let_go = keep(desk, 'catalog/approve');
      await button(page, '承認する（限定）').click();
      await until(() => fails(page), []);
      same('答えを待つあいだは、ほかの1件を開けず、ほかの操作も受けない', [await button(page, '載せない').getAttribute('aria-disabled'), await button(page, '試験の物5を開く').getAttribute('aria-disabled')], ['true', 'true']);
      let_go();
      await carded(page, '試験の物5');
      same('もう一度で、済む', said(page, 'catalog/approve').at(-1), item(things[3], { foundAt: NOW - DAY + 4 * MINUTE, cost: 'limited5' }));

      // 取り消せない：もう外れている。
      desk.early['catalog/withdraw'] = json(200, { withdrawn: false });
      await button(page, '試験の物4の承認を取り消す').click();
      await told(page, '試験の物4の承認を、取り消せませんでした。');
      same('取り消せなければ、そう言って、開いている1件はそのまま', [await card(page), await button(page, '試験の物4の承認を取り消す').count()], ['試験の物5', 1]);

      // 絵：届かなければ、そう言って、頼み直せる。枠の大きさは同じ。
      const shot = () => open(page).locator('img, p:has-text("絵を")').first().locator('..').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.width, r.height].map(Math.round); });
      const was = await shot();
      shelf.lost.add(things[5].found.key);
      await button(page, '載せない').click();
      await carded(page, '試験の物6');
      await open(page).getByText('絵を取れません').waitFor();
      same('絵が届かなくても、枠は同じ。決めることはできる', [await shot(), await button(page, '承認する（限定）').getAttribute('aria-disabled')], [was, 'false']);
      shelf.lost.clear();
      await calm(page); // 「もう一度」が、出たばかり
      await button(page, 'もう一度').click();
      await until(() => open(page).getByRole('img', { name: '試験の物6の絵' }).evaluate((el) => el.naturalWidth).catch(() => 0), 256);
      quiet(page, '替わる');
      await page.context().close();

      // 一度に出しきれない数のとき。
      const long = [1, 2, 3, 4].map((n) => thing(n));
      const other = await look(browser, { things: long, size: 2 });
      await carded(other, '試験の物1');
      same('出している数と、続きがあることを言う', [await title(other), await other.getByText('古い順に、2件まで出しています').count()], ['確認待ち4件', 1]);
      other.shelf.amend(long[0], { rarity: 4 });
      await button(other, '承認する（限定）').click();
      same('中身が変わって後ろに回ったなら、「もうありませんでした」とは言わない', await until(() => did(other), '済ませた1件：試験の物1は、いま出している分に、もうありません。ほかの端末で済んだか、中身が変わって、後ろに回っています'), '済ませた1件：試験の物1は、いま出している分に、もうありません。ほかの端末で済んだか、中身が変わって、後ろに回っています');
      for (const n of [2, 3, 4]) {
        await carded(other, `試験の物${n}`);
        await button(other, '承認する（限定）').click();
      }
      await carded(other, '試験の物1');
      same('済ませると、続きが出る。後ろに回った1件も', [await title(other), (await places(other)).map(([name]) => name).slice(4)], ['確認待ち1件', ['承認するA', '載せないR']]);
      quiet(other, '続き');
      await other.context().close();
    },

    async '敵の種類：左にいま、右に決めたあと'(browser) {
      const items = Array.from({ length: 54 }, (_, i) => kindItem(i + 1));
      const page = await look(browser, { kinds: new Kinds(items, { absent: ['54'] }), things: [thing(1, { kind: 'weapon' })] });
      const { book } = page;
      await carded(page, '試験の物1');
      same('いつも、並びの後ろに、1件だけ', [await rest(page), await title(page)], [['地図に出す敵の種類'], '確認待ち2件']);
      await button(page, '承認する').click();
      await carded(page, '地図に出す敵の種類');
      await button(page, 'この分けに決める').waitFor();
      await calm(page);
      const shown = book.onMap.length;
      const sumOf = (out) => book.onMap.reduce((sum, { id, marks }) => sum + (out.includes(id) ? 0 : marks.length), 0) + (out.includes('1') ? 0 : book.onMap[0].marks.length); // 1 は、2枚の地図にある
      const gone = items.filter(({ id, proposed }) => id !== '54' && ['normal', 'boss'].includes(proposed)).map(({ id }) => id);
      const total = (n) => n.toLocaleString('ja-JP');
      const counts = (out) => [`${shown}種類・印 ${total(sumOf([]))}`, `${shown - out.length}種類・印 ${total(sumOf(out))}／外れる ${out.length}・また出る 0`];
      same('出ている種類と、印の数', await sums(page), counts(gone));
      /** 画面の字から読む：番号 → 分けと、行き先。 */
      const pairs = () => open(page).evaluate((el) => [...el.querySelectorAll('li')].map((li) => [li.querySelector('p').textContent, li.querySelector('select')?.selectedOptions[0].textContent ?? 'そのまま', li.lastElementChild.querySelector('b')?.textContent ?? '']));
      const WORDS = { normal: '普通（外す）', boss: 'ボス（外す）', elite: '精鋭（出す）', null: '分けない（出す）' };
      const list = (said) => items.filter(({ proposed }) => proposed === said).map(({ id, name }) => [name, WORDS[said], gone.includes(id) ? '外れる' : '']);
      const others = [3, 4, 0, 1, 2].map((i) => [`地図だけの敵${i}`, 'そのまま', '']);
      same('並びは、案の、普通・ボス・精鋭・なし、地図だけにあるもの', await pairs(), [...list('normal'), ...list('boss'), ...list('elite'), ...list(null), ...others]);
      /** 左と右の絵の色と、場所（同じ段か・左は左に、右は右に、まとまっているか）。 */
      const faces = () => open(page).evaluate((el) => [...el.querySelectorAll('li')].map((li) => { const [a, b] = [...li.children].map((one) => { const canvas = one.querySelector('canvas'); const r = one.getBoundingClientRect(); return { color: canvas.width > 1 ? [...canvas.getContext('2d').getImageData(20, 20, 1, 1).data].slice(0, 3) : null, top: Math.round(r.top), left: r.left, right: r.right }; }); const middle = el.querySelector('ul').getBoundingClientRect(); return [li.querySelector('p').textContent, a.color, b.color, a.top === b.top && a.right <= middle.left + middle.width / 2 && b.left >= middle.left + middle.width / 2]; }));
      const idOf = Object.fromEntries([...items, ...book.onMap].map(({ id, name }) => [name, id]));
      const near = (got, want) => got !== null && got.every((value, i) => Math.abs(value - want[i]) <= 2);
      await until(async () => (await faces()).filter(([, a]) => a === null).length, 1);
      same('どの種類も、その種類の絵が、左右の同じ段に', (await faces()).filter(([name, a, b, isSide]) => !isSide || (idOf[name] !== '54' && !(near(a, colorOf(idOf[name])) && near(b, colorOf(idOf[name]))))), []);
      same('絵は、1度ずつ頼む', new Set(book.asked).size, book.asked.length);

      const box = (n) => page.getByRole('combobox', { name: `${kindName(n)}の分け`, exact: true });
      await box(1).selectOption('精鋭（出す）'); // 案は、普通
      await box(5).selectOption('普通（外す）'); // 案は、精鋭
      await box(8).selectOption('分けない（出す）'); // 案は、普通
      const now = [...gone.filter((id) => id !== '1' && id !== '8'), '5'];
      same('選び直すと、数も、行き先も替わる', await until(() => sums(page), counts(now)), counts(now));
      const onScreen = Object.fromEntries((await pairs()).filter(([, word]) => word !== 'そのまま').map(([name, word]) => [idOf[name], Object.entries(WORDS).find(([, one]) => one === word)[0]]));
      await button(page, 'この分けに決める').dblclick();
      await page.getByText('確認待ちは、ありません').waitFor();
      same('送ったのは、画面の字のとおりの全部と、見ていた印。1度だけ', said(page, 'map/kinds'), [{ stamp: '1'.padStart(16, '0'), classes: Object.fromEntries(Object.entries(onScreen).map(([id, word]) => [id, word === 'null' ? null : word])) }]);
      same('地図に出るのは、次の更新だと言う', [await did(page), await title(page)], ['済ませた1件：敵の種類の分けを、決めました。地図には、次の更新（毎週）で出ます', '確認待ち0件']);

      await until(() => page.getByText(/地図に出す敵の種類は、.*に決めました。/).count(), 1);
      await calm(page);
      await button(page, '敵の種類を決め直す').click();
      await carded(page, '地図に出す敵の種類');
      await button(page, 'この分けに決める').waitFor();
      same('いつでも、決め直せる。まだ地図に出ていないことも、言う', [(await pairs()).find(([name]) => name === kindName(1)), await open(page).getByText('さいごに決めたものは、まだ地図に出ていません').count(), await title(page)], [[kindName(1), '精鋭（出す）', ''], 1, '確認待ち0件']);
      await calm(page);
      await button(page, '1つ前の決め方に、選び直す').click();
      await until(() => sums(page), counts([]));
      await button(page, 'この分けに決める').click();
      await page.getByText('確認待ちは、ありません').waitFor();
      same('1つ前の決め方に戻す', [Object.values(said(page, 'map/kinds').at(-1).classes).every((one) => one === null), said(page, 'map/kinds').at(-1).stamp], [true, '2'.padStart(16, '0')]);
      await until(() => page.getByText(/地図に出す敵の種類は、.*に決めました。/).count(), 1);
      await calm(page);
      await button(page, '敵の種類を決め直す').click();
      await button(page, '決め直すのをやめる').click({ delay: 20, timeout: 5000 });
      quiet(page, '左右');
      await page.context().close();
    },

    async '敵の種類：決めるあいだに、替わる'(browser) {
      const items = Array.from({ length: 200 }, (_, i) => kindItem(i + 1));
      const kinds = new Kinds(items);
      let bring = () => {};
      const coming = new Promise((done) => { bring = done; });
      kinds.held = (path) => (path.startsWith('/pictures/') ? coming : null);
      kinds.lost.add('7');
      const page = await look(browser, { kinds });
      const { book, desk } = page;
      await carded(page, '地図に出す敵の種類');
      const go = button(page, 'この分けに決める');
      await go.waitFor();
      await calm(page);
      const spots = () => open(page).evaluate((el) => [...el.querySelectorAll('li > *, button')].map((one) => { const r = one.getBoundingClientRect(); return [r.left, r.top + scrollY, r.width, r.height].map(Math.round).join(); }));
      const was = await spots();
      bring();
      await until(() => open(page).evaluate((el) => [...el.querySelectorAll('canvas')].filter((one) => one.width === 1).length), 2);
      same('絵が1枚ずつ届いても、取れなくても、行も操作も動かない', [was.length > 400, (await spots()).filter((one, i) => one !== was[i])], [true, []]);
      const box = (n) => page.getByRole('combobox', { name: `${kindName(n)}の分け`, exact: true });
      const word = (n) => box(n).evaluate((el) => el.selectedOptions[0].textContent);
      await box(3).selectOption('分けない（出す）');
      await button(page, '案のとおりに、選び直す').click(); // 案のままの分は、選び直したことにならない
      await box(1).selectOption('精鋭（出す）');
      await box(2).selectOption('ボス（外す）');
      book.propose('3', 'normal');
      await twice(go, `[data-open]:has(section[aria-label^="案は、普通"] select[aria-label="${kindName(3)}の分け"])`, 'この分けに決める'); // 替わったすぐあとの押しも（知らせを待つと、重い機械で、受けない間を過ぎる）
      await calm(page);
      await told(page, '敵の種類の案か、決めてあるものが、変わりました。');
      same('案が変わっていれば、決めない。選び直した分は残り、変わった案が入る', [book.at, await word(1), await word(2), await word(3)], [null, '精鋭（出す）', 'ボス（外す）', '普通（外す）']);
      await calm(page);
      desk.early['map/kinds'] = [null]; // 届いていない
      await go.click();
      await told(page, '敵の種類の分けを決めることができたか、分かりません。答えが来ませんでした。');
      await ready(page, 'この分けに決める');
      const real = desk.does['map/kinds'];
      desk.does['map/kinds'] = (body) => { const answer = real(body); return body === null ? answer : null; }; // 届いたが、答えが来ない
      await go.click();
      await page.getByText('確認待ちは、ありません').waitFor();
      await until(() => did(page), '済ませた1件：敵の種類の分けを、決めました。地図には、次の更新（毎週）で出ます'); // 並びが空になる、すぐあと
      same('答えだけが来なかったら、読み直して、決まったと言う', [said(page, 'map/kinds').at(-1).stamp, [1, 2, 3].map((n) => said(page, 'map/kinds').at(-1).classes[n])], ['2'.padStart(16, '0'), ['elite', 'boss', 'normal']]);
      desk.does['map/kinds'] = real;
      quiet(page, '替わる');
      await page.context().close();

      const other = await look(browser, { kinds: new Kinds(items.slice(0, 8)) });
      await carded(other, '地図に出す敵の種類');
      await button(other, 'この分けに決める').waitFor();
      await calm(other);
      await other.getByRole('combobox', { name: `${kindName(1)}の分け`, exact: true }).selectOption('精鋭（出す）');
      other.book.decide(Object.fromEntries(items.slice(0, 8).map(({ id }) => [id, 'boss'])));
      await button(other, 'この分けに決める').click();
      await until(() => did(other), '済ませた1件：敵の種類の分けは、ほかの端末で、もう決まっていました');
      same('ほかの端末で決まっていれば、そう言って、外れる', [await title(other), other.book.items.every(({ now }) => now.class === 'boss')], ['確認待ち0件', true]);
      const box1 = () => other.getByRole('combobox', { name: `${kindName(1)}の分け`, exact: true });
      const reopened = async (id) => {
        other.book.propose(id, 'elite');
        await comeBack(other);
        await carded(other, '地図に出す敵の種類');
        await button(other, 'この分けに決める').waitFor();
        return other.getByRole('combobox').evaluateAll((all) => all.map((el) => el.selectedOptions[0].textContent));
      };
      const fresh = ['精鋭（出す）', ...Array.from({ length: 7 }, () => 'ボス（外す）')];
      same('新しい案で、もう1度開いたとき、前に選び直した分は、残っていない', await reopened('2'), fresh);
      await box1().selectOption('普通（外す）');
      other.book.decide(Object.fromEntries(items.slice(0, 8).map(({ id }) => [id, 'boss'])));
      await comeBack(other); // 押さずに、読み直しで閉じる
      await other.getByText('確認待ちは、ありません').waitFor();
      same('押さないうちに、ほかの端末で決まって閉じたときも、残っていない', await reopened('3'), fresh);
      quiet(other, 'ほかの端末');
      await other.context().close();
    },

    async '敵の種類：見ていないあいだに、替わる。また出る分'(browser) {
      // 1〜6 は、前に「普通」と決めて、もう地図から外してある。1つ前は、どれも分けない。
      const out = ['1', '2', '3', '4', '5', '6'];
      const items = Array.from({ length: 10 }, (_, i) => kindItem(i + 1, out.includes(String(i + 1)) ? { now: { name: kindName(i + 1), class: 'normal' }, proposed: 'normal', waiting: false } : { now: { name: kindName(i + 1), class: null }, proposed: null, waiting: false }));
      const kinds = new Kinds(items, { absent: out, at: NOW - DAY, before: Object.fromEntries(items.map(({ id }) => [id, null])), record: { classes: {}, lapsed: [], extra: { at: NOW - DAY, kinds: Object.fromEntries(out.map((id) => [id, { name: kindName(Number(id)), class: 'normal' }])) } } });
      const page = await look(browser, { kinds, things: [thing(1, { kind: 'weapon' })] });
      const { book } = page;
      await carded(page, '試験の物1');
      await calm(page);
      await button(page, '敵の種類を決め直す').click();
      const go = button(page, 'この分けに決める');
      await go.waitFor();
      await calm(page);
      const marks = book.onMap.reduce((sum, one) => sum + one.marks.length, 0) + book.onMap[0].marks.length;
      const shown = book.onMap.length;
      same('前に決めたとおりなら、数は替わらない', await sums(page), [`${shown}種類・印 ${marks}`, `${shown}種類・印 ${marks}／外れる 0・また出る 0`]);
      await button(page, '1つ前の決め方に、選び直す').click();
      const more = `${shown + out.length}種類・印 ${marks} 以上／外れる 0・また出る ${out.length}`;
      same('また出る種類も、数に入る。印の数は、いまの地図のデータに無いので、少なくとも、と言う', [(await until(async () => (await sums(page))[1], more))], [more]);

      const box = (n) => page.getByRole('combobox', { name: `${kindName(n)}の分け`, exact: true });
      const WORD = '敵の種類の案か、決めてあるものが、変わりました。';
      // ほかの1件を開いているあいだに、案が替わる。
      await button(page, '試験の物1を開く').click();
      await carded(page, '試験の物1');
      book.propose('7', 'normal');
      await comeBack(page);
      await until(() => page.getByText('新しく決めるもの 1種類').count(), 1);
      same('見ていないあいだは、言わない', await fails(page), []);
      await calm(page);
      await button(page, '地図に出す敵の種類を開く').click();
      await told(page, WORD);
      await go.waitFor();
      await calm(page);
      same('ほかの1件を開いているあいだに替わったら、開いたときに言う（出たままにする）。選び直した分は、残る', [(await fails(page)).length, await box(1).evaluate((el) => el.selectedOptions[0].textContent), said(page, 'map/kinds').length], [1, '分けない（出す）', 0]);
      // 地図を読み直すあいだに、案が替わる。
      book.lost.add('/maps.json');
      await calm(page);
      await button(page, '試験の物1を開く').click();
      await carded(page, '試験の物1');
      await until(() => fails(page), []);
      await calm(page);
      await button(page, '地図に出す敵の種類を開く').click();
      await button(page, '地図を読み直す').waitFor();
      same('替わっていなければ、開き直しても、言わない', await fails(page), []);
      await calm(page);
      let on = () => {};
      const coming = new Promise((done) => { on = done; });
      book.held = (path) => (path === '/maps.json' ? coming : null);
      book.lost.clear();
      await button(page, '地図を読み直す').click();
      await open(page).getByText('いまの地図を読んでいます').waitFor();
      book.propose('8', 'boss');
      await comeBack(page);
      await until(() => page.getByText('新しく決めるもの 2種類').count(), 1);
      same('地図を読んでいて、まだ見せていないあいだは、言わない', await fails(page), []);
      on();
      await told(page, WORD);
      await go.waitFor();
      same('地図を読み直すあいだに替わっても、見せたときに言う', (await fails(page)).length, 1);
      quiet(page, '見ていないあいだ');
      await page.context().close();

      // 決め直して、答えだけが来ない。自分の送った分で、中身が進んだだけ：「変わりました」とは、一瞬も言わない。
      const mine = await look(browser, { kinds: new Kinds(items, { absent: out, at: NOW - DAY, record: kinds.record }), things: [thing(1, { kind: 'weapon' })] });
      await carded(mine, '試験の物1');
      await calm(mine);
      await button(mine, '敵の種類を決め直す').click();
      await button(mine, 'この分けに決める').waitFor();
      await calm(mine);
      const real = mine.desk.does['map/kinds'];
      mine.desk.does['map/kinds'] = (body) => { const answer = real(body); return body === null ? answer : null; };
      const heard = await mine.evaluateHandle((word) => {
        const all = [];
        new MutationObserver(() => all.push(document.body.textContent.includes(word))).observe(document.body, { subtree: true, childList: true, characterData: true });
        return all;
      }, WORD);
      await button(mine, 'この分けに決める').click();
      await until(() => did(mine), '済ませた1件：敵の種類の分けを、決めました。地図には、次の更新（毎週）で出ます');
      same('決め直して、答えだけが来なかったら、決まったとだけ言う', await heard.evaluate((all) => [all.length > 0, all.includes(true)]), [true, false]);
      quiet(mine, '決め直して、答えだけが来ない');
      await mine.context().close();
    },

    async '敵の種類：地図が読めない'(browser) {
      const items = Array.from({ length: 12 }, (_, i) => kindItem(i + 1));
      const gone = items.filter(({ proposed }) => ['normal', 'boss'].includes(proposed)).length;
      for (const { what, set, words } of [
        { what: '止めている', set: (book) => { book.isOn = false; }, words: '地図の配信を止めているので、絵と印の数は、出ません。' },
        { what: '届かない', set: (book) => { book.lost.add('/maps.json'); }, words: '地図のデータを読めなかったので、絵と印の数は、出ません。' },
        { what: '敵の印だけ無い', set: (book) => { book.lost.add(`/enemies/7-${HASH}.json`); }, words: '地図のデータを読めなかったので、絵と印の数は、出ません。' },
      ]) {
        const kinds = new Kinds(items);
        set(kinds);
        const page = await look(browser, { kinds });
        await carded(page, '地図に出す敵の種類');
        await button(page, 'この分けに決める').waitFor();
        same(`${what}：そう言って、名前だけで見くらべる`, [await open(page).getByText(words).count(), await sums(page), await open(page).locator('canvas').count()], [1, ['', `外れる ${gone}・また出る 0`], 0]);
        await calm(page);
        if (what === '届かない') {
          await page.getByRole('combobox', { name: `${kindName(1)}の分け`, exact: true }).selectOption('精鋭（出す）');
          kinds.lost.clear();
          await button(page, '地図を読み直す').click();
          await until(() => open(page).locator('canvas').count(), 2 * kinds.onMap.length);
          same('読み直すと、絵も出る。選び直した分は、残る', (await sums(page))[1].split('／')[1], `外れる ${gone - 1}・また出る 0`);
          await calm(page);
        }
        await button(page, 'この分けに決める').click();
        await page.getByText('確認待ちは、ありません').waitFor();
        same(`${what}：決められる`, Object.keys(said(page, 'map/kinds')[0].classes).length, items.length);
        quiet(page, what);
        await page.context().close();
      }
      const torn = new Kinds(items, { at: NOW - DAY });
      for (const path of ['/make.json', '3', '4']) torn.lost.add(path);
      const page = await look(browser, { kinds: torn });
      await carded(page, '地図に出す敵の種類');
      await until(() => open(page).getByText('絵が届かず').count(), 4);
      same('絵が2枚と、道具の記録だけが無い：ほかの絵と数は出て、分からないことを言う', [(await sums(page))[1].split('・')[0], await open(page).getByText('道具の記録が、読めませんでした').count(), await open(page).getByText('まだ地図に出ていません').count()], [`${torn.onMap.length - gone}種類`, 1, 0]);
      quiet(page, '一部だけ');
      await page.context().close();

      // 面の束が、届かない。
      let isCut = true;
      const far = await look(browser, { kinds: new Kinds(items), things: [thing(1, { kind: 'weapon' }), thing(2, { kind: 'weapon' })], before: (_, context) => context.route(/\/assets\/kinds-card-[\w-]+\.js$/, (route) => (isCut ? route.abort() : route.fallback())) });
      await carded(far, '試験の物1');
      same('次の1件になるまで、面の束も、地図も、読まない', [far.got.filter((url) => url.includes('kinds-card')).length, far.book.asked.length], [0, 0]);
      await button(far, '地図に出す敵の種類を開く').click();
      await until(() => far.evaluate(() => performance.getEntriesByType('navigation')[0].type).catch(() => null), 'reload'); // 新しい版かもしれないので、1度だけ、読み込み直す
      await carded(far, '試験の物1');
      await button(far, '地図に出す敵の種類を開く').click();
      await open(far).getByText('見くらべる所を、読み込めませんでした。').waitFor();
      // 何も見せないうちに、案が替わる。
      const reads = far.desk.count('map/kinds');
      far.book.propose('7', 'normal');
      await comeBack(far);
      await until(() => far.desk.count('map/kinds') > reads, true);
      await still(far);
      isCut = false;
      await calm(far);
      await button(far, 'もう一度').click();
      await button(far, 'この分けに決める').waitFor();
      await still(far);
      same('まだ何も見せていないあいだに替わっても、「変わりました」とは言わない', await fails(far), []);
      await far.context().close();
    },

    async '確認待ち：4つの種類を混ぜて、続けて済ませる'(browser) {
      const KIND = ['character', 'weapon', 'artifactSet'];
      const things = Array.from({ length: 20 }, (_, i) => thing(i + 1, { kind: KIND[i % 3], at: (i + 1) * 2, ...(i % 3 === 2 ? {} : { rarity: i % 2 ? 5 : 4 }) }));
      const people = [3, 11, 31].map((at, i) => someone(i + 1, { appliedAt: NOW - DAY + at * MINUTE }));
      const requests = [1, 13, 15, 27, 39].map((at, i) => asked(i + 1, { at }));
      const book = new Book([...requests]);
      const page = await look(browser, { things, kinds: new Kinds([kindItem(1), kindItem(2)]), desk: { applications: [...people], does: book.does(json) }, before: (_, context) => context.route(`${TUBE}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })) });
      const done = [];
      const first = things.map((one) => ({ ...one }));
      const all = [...first.map(({ found, foundAt }) => [foundAt, found.name.ja]), ...people.map((one) => [one.appliedAt, one.discordName]), ...requests.map((one) => [one.askedAt, one.owner.runner.name.ja])].sort(([a], [b]) => a - b).map(([, name]) => name);
      for (let i = 0; i < all.length; i++) {
        const name = await until(async () => { const now = await card(page); return now !== null && now !== '確認待ち' && now !== done.at(-1)?.[0]; }, true).then(() => card(page));
        await calm(page);
        if (name.startsWith('走者')) {
          for (const key of ['a', 'r', '1']) await page.keyboard.press(key); // 入室の申請には、効かない
          await button(page, '許可する').click();
          done.push([name, 'grant']);
          continue;
        }
        if (name.startsWith('走る人')) {
          for (const key of ['1', '2', '3']) await page.keyboard.press(key); // 記録の申請には、効かない
          await ready(page, '承認する');
          await (i % 2 ? page.keyboard.press('a') : button(page, '承認する').dblclick());
          done.push([name, 'record']);
          continue;
        }
        const buttons = (await places(page)).map(([label]) => label).slice(4);
        const number = (await facts(page)).番号;
        const isCounted = buttons.length === 4;
        const way = i % 5 === 4 ? 'decline' : isCounted ? ['limited5', 'standard5', 'other'][i % 3] : 'approve';
        const [key, label] = { decline: ['r', '載せない'], approve: ['a', '承認する'], limited5: ['1', '承認する（限定）'], standard5: ['2', '承認する（恒常）'], other: ['3', '承認する（数えない）'] }[way];
        await (i % 2 ? page.keyboard.press(key) : button(page, label).dblclick());
        done.push([name, way, number]);
      }
      await carded(page, '地図に出す敵の種類');
      const sent = page.desk.said.filter(([name]) => name.startsWith('catalog/')).map(([name, body]) => [body.key, name === 'catalog/decline' ? 'decline' : (body.cost ?? 'approve'), body.foundAt]);
      same('送ったのは、見えていた1件の番号と、押した分けと、その1件の時刻。1度ずつ', sent, done.filter(([, , number]) => number).map(([name, way, number]) => [number, way, first.find(({ found }) => found.name.ja === name).foundAt]));
      same('古い順（どの種類も、混ざる）。敵の種類は、さいご', done.map(([name]) => name), all);
      same('許可したのは、ボタンを押した人だけ。記録の申請も、見えていた順', [said(page, 'applications/grant').length, said(page, 'records/approve').map(({ id }) => id)], [people.length, requests.map(({ id }) => id)]);
      for (const key of ['a', 'r', '1', '2', '3']) await page.keyboard.press(key);
      await calm(page);
      same('続けてキーを押しても、敵の種類は決まらない', [said(page, 'map/kinds').length, await card(page)], [0, '地図に出す敵の種類']);
      quiet(page, '混ぜて');
      await page.context().close();
    },

    async '確認待ち：敵の種類の答えは、待たない。ほかの種類は、待つ'(browser) {
      const desk = { held: {} };
      let go = () => {};
      desk.held['map/kinds'] = new Promise((done) => { go = done; });
      const page = await look(browser, { things: [thing(1), thing(2)], kinds: new Kinds([kindItem(1)]), desk });
      await carded(page, '試験の物1');
      same('敵の種類の答えの前に、はじめの1件が開く。数は、まだ言わない', await title(page), '確認待ち');
      await still(page);
      const was = await places(page);
      go();
      await until(() => title(page), '確認待ち3件');
      same('あとから届いても、開いている1件も、操作の場所も、そのまま', [await card(page), await places(page)], ['試験の物1', was]);
      quiet(page, '待たない');
      await page.context().close();
      const held = {};
      held.catalog = new Promise((done) => { go = done; });
      const other = await look(browser, { things: [thing(1)], kinds: new Kinds([kindItem(1)]), desk: { held } });
      await until(() => other.desk.count('map/kinds'), 1);
      await calm(other);
      same('ゲームの表の答えが来るまでは、並べない', await card(other), '確認待ち');
      go();
      await carded(other, '試験の物1');
      await other.context().close();
    },

    async '確認待ち：新しい種類も、押すまぎわに動いたら、受けない'(browser) {
      const page = await look(browser, { things: [thing(1), thing(2)], kinds: new Kinds([kindItem(1), kindItem(2)]), width: 390, height: 664, hasTouch: true });
      await carded(page, '試験の物1');
      await page.locator('header').first().waitFor(); // 頭は、あとから読む
      await still(page);
      const above = (px) => page.evaluate((px) => { document.documentElement.style.overflowAnchor = 'none'; document.querySelector('header').style.paddingBottom = `${px}px`; }, px);
      const middle = async (name) => { const { x, y, width, height } = await button(page, name).boundingBox(); return [x + width / 2, y + height / 2]; };
      const tap = async (name) => page.touchscreen.tap(...(await middle(name)));
      const sent = () => page.desk.said.filter(([name]) => /^catalog|^map/.test(name)).length;
      for (const px of [30, 0]) {
        await above(px);
        for (const name of ['承認する（限定）', '載せない']) await tap(name);
        same(`上が ${px}px に：承認も、載せないのも、受けない`, sent(), 0);
        await calm(page);
      }
      // 置いた指の下で、中身だけが替わる。
      await page.mouse.move(...(await middle('承認する（限定）')));
      await page.mouse.down();
      page.shelf.amend(page.shelf.all[0], { name: { ja: '試験の物1', en: 'Changed' } });
      await comeBack(page);
      await open(page).getByText('Changed').waitFor();
      await calm(page);
      await page.mouse.up();
      same('置いた指の下で、中身だけが替わったら、受けない', sent(), 0);
      await calm(page);
      await tap('承認する（限定）');
      await carded(page, '試験の物2');
      same('落ち着けば、受ける', [sent(), said(page, 'catalog/approve')[0].foundAt], [1, NOW]);
      await above(20);
      await tap('試験の物1の承認を取り消す');
      same('動いた直後は、取り消すのも、受けない', [sent(), await card(page)], [1, '試験の物2']);
      await calm(page);
      await calm(page); // 1件の側の見張りは、次のこまで気づく（--slow frame では、0.15 秒あと）
      await tap('載せない');
      await carded(page, '地図に出す敵の種類');
      await button(page, 'この分けに決める').waitFor();
      await button(page, 'この分けに決める').scrollIntoViewIfNeeded();
      await calm(page);
      await above(50);
      await tap('この分けに決める');
      same('敵の種類も、受けない', said(page, 'map/kinds').length, 0);
      await calm(page);
      await tap('この分けに決める');
      await page.getByText('確認待ちは、ありません').waitFor();
      quiet(page, '押すまぎわ');
      await page.context().close();
    },

    async '確認待ち：新しい種類の、幅・字の大きさ・低い画面'(browser) {
      const NAME = { ja: 'とても長い名前の、切れ目の無い試験の物'.repeat(4), en: 'AVeryLongNameWithoutAnyBreaks'.repeat(2) };
      for (const [width, height, size] of SIZES) {
        const what = `${width}×${height}・字${size}%`;
        const things = [thing(1, { name: NAME, current: { ...thing(1).found, icon: `UI_${'Old'.repeat(20)}`, cost: 'limited5' } }), thing(2, { kind: 'artifactSet' })];
        const page = await look(browser, { things, missing: [catalogId(things[0].found)], kinds: new Kinds(Array.from({ length: 20 }, (_, i) => kindItem(i + 1)), { absent: ['3'] }), width, height });
        await page.evaluate((to) => { document.documentElement.style.fontSize = `${to}%`; }, size);
        const fit = async (where) => { await still(page); same(`${what}：${where}`, [await until(() => overflow(page), 0), await lost(page.getByRole('main'))], [0, []]); };
        await carded(page, NAME.ja);
        await fit('★5');
        same(`${what}：分けの字が、はみ出さない`, await page.evaluate(() => [...document.querySelectorAll('[role=group] button > *')].filter((el) => el.checkVisibility()).filter((el) => { const [a, b] = [el.getBoundingClientRect(), el.parentElement.getBoundingClientRect()]; return a.left < b.left - 0.5 || a.right > b.right + 0.5 || a.bottom > b.bottom + 0.5; }).length), 0);
        await calm(page);
        await page.keyboard.press('1');
        await carded(page, '試験の物2');
        await fit('聖遺物のセット');
        await page.keyboard.press('r');
        await carded(page, '地図に出す敵の種類');
        await button(page, 'この分けに決める').waitFor();
        await fit('敵の種類');
        same(`${what}：左と右が、同じ段に並ぶ`, await open(page).evaluate((el) => [...el.querySelectorAll('li')].filter((li) => { const [a, b] = [...li.children].map((one) => one.getBoundingClientRect()); return Math.abs(a.top - b.top) > 1 || Math.abs(a.bottom - b.bottom) > 1 || a.right > b.left; }).length), 0);
        same(`${what}：組のあいだに、空きが無い`, await open(page).evaluate((el) => [...el.querySelectorAll('ul')].filter((ul) => { const all = [...ul.children].map(({ firstElementChild: one }) => one.getBoundingClientRect()); const many = (side) => new Set(all.map((one) => Math.round(one[side]))).size; return many('top') !== Math.ceil(all.length / many('left')); }).length), 0);
        quiet(page, what);
        await page.context().close();
      }
    },
  };
}
