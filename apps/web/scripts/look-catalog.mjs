// 確認待ちの、ゲームの表と、敵の種類（DK-0224・DK-0225）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物。サーバーと、地図のデータの置き場所は、作り物。名前と絵も、作り物。
import { catalogFactsSchema, catalogId, mapIndexSchema } from '@eliterundb/domain';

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

export function catalogChecks({ admin, same, until, quiet, json }) {
  const { Desk, enter, button, card, carded, did, rest, focused, told, fails, keep, calm, twice } = admin;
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
  const said = (page, name) => page.desk.said.filter(([what]) => what === name).map(([, body]) => body);
  const ready = async (page, name) => { await until(async () => (await button(page, name).getAttribute('aria-disabled')) === 'true', false); await calm(page); };
  const item = ({ found: { kind, key }, foundAt }, more = {}) => ({ kind, key, foundAt, ...more });
  const open = (page) => page.locator('[data-open]');
  /** 操作の、置き場所。 */
  const places = (page) => page.evaluate(() => [...document.querySelectorAll('[data-open] button')].filter((el) => el.checkVisibility()).map((el) => { const r = el.getBoundingClientRect(); return [el.getAttribute('aria-label') ?? el.textContent, ...[r.left, r.top + scrollY, r.width, r.height].map(Math.round)]; }));
  const facts = (page) => open(page).evaluate((el) => Object.fromEntries([...el.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent.replaceAll(/前：|後：/g, '')])));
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
  };
}
