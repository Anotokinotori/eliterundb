// 地図の敵の種類を、新旧で見比べて承認する、コンソール用の文（map-kinds-console.js。DK-0116）の試験。ブラウザも、サイトと置き場所の答えも、作り物。
// サーバーの側の動きは、apps/server/src/api-map-kinds.test.ts。ここでは、呼ぶ道・送る本文・表に出るもの・止まり方を見る。
// 管理の確かめ（パスキー）の中身は、passkey-check-console.js と同じ書き方で、そちらの試験が、署名まで見る。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { HOSTING_ACCOUNT } from '../../packages/domain/src/neighbor.ts';

const CODE = readFileSync(new URL('./map-kinds-console.js', import.meta.url), 'utf8').split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');
/** 文に書いてある、置き場所のアカウントの名前。試験では、サイトと違う、決まった名前に置き換えて走らせる（名前が決まる前も、決まったあとも、同じに見る）。 */
const HOSTING_LINE = /^ {2}const HOSTING = (null|'[a-z0-9-]+');$/gm;
const codeWith = (hosting) => CODE.replace(HOSTING_LINE, `  const HOSTING = ${JSON.stringify(hosting)};`);
const T = Date.UTC(2026, 11, 23, 3, 0);
const DISCORD_URL = 'https://discord.com/oauth2/authorize?state=abc';
const settle = async () => {
  for (let turn = 0; turn < 40; turn++) await new Promise((done) => setImmediate(done));
};

/** 部品の作り物。 */
class Part {
  constructor(tag) {
    Object.assign(this, { tag, style: {}, inside: [], on: {}, names: {}, value: '', disabled: false, held: false });
  }
  append(...parts) {
    this.inside.push(...parts);
  }
  set textContent(value) {
    this.inside = [value];
  }
  get textContent() {
    return this.inside.map((part) => (part instanceof Part ? part.textContent : part)).join('');
  }
  setAttribute(name, value) {
    this.names[name] = value;
  }
  addEventListener(event, handler) {
    this.on[event] = handler;
  }
  getContext() {
    return { drawImage: (image) => void (this.drawn = image) };
  }
  showModal() {
    this.isOpen = true;
  }
  close() {
    this.isOpen = false;
    this.on.close?.();
  }
  remove() {
    this.held = false;
  }
  all(tag) {
    return this.inside.flatMap((part) => (part instanceof Part ? [...(part.tag === tag ? [part] : []), ...part.all(tag)] : []));
  }
}

const item = (id, over = {}) => ({ id, name: `種類${id}`, now: null, proposed: 'normal', waiting: true, ...over });
const review = (items, over = {}) => ({ stamp: 'a'.repeat(16), at: null, items, waitingTotal: items.filter((one) => one.waiting).length, before: null, ...over });
const mark = [1, 2];
const kind = (id, count, over = {}) => ({ id, name: `種類${id}`, elite: false, picture: `/pictures/${id.padStart(16, '0')}.webp`, marks: Array.from({ length: count }, () => mark), ...over });
/** 置き場所に載っているもの。地図2枚に分けて置く。 */
const storeWith = (kinds, record = { classes: {}, extra: { at: null, kinds: {} } }) => ({
  '/maps.json': { maps: [{ enemies: '/enemies/2-a.json' }, { enemies: null }, { enemies: '/enemies/7-b.json' }] },
  '/make.json': record,
  '/enemies/2-a.json': { kinds },
  '/enemies/7-b.json': { kinds: kinds.slice(0, 1).map((one) => ({ ...one, marks: [mark] })) },
});

/** 文を、作り物のブラウザで走らせ、表が開くまで進める。`reviews`：一覧の答えの並び。`decides`：決めるときの答えの並び。`silent`：答えないままの道。 */
async function run({ reviews = [], decides = [], store = storeWith([]), map = true, hostname = 'www.some-name.workers.dev', session = 200, challenge = 200, verify = 200, typed = [], picture = true, silent = [], hosting = 'example' } = {}) {
  const seen = { calls: [], store: [], lines: [], errors: [], moved: [], listeners: [], dialogs: [], waits: [], ends: [] };
  const reply = (status, body) => ({ status, json: async () => structuredClone(body) });
  const fetch = async (path, init = {}) => {
    if (/^https?:/.test(path)) {
      const { signal, ...rest } = init;
      assert.deepEqual(rest, { credentials: 'omit', redirect: 'error' });
      seen.store.push(path);
      const at = new URL(path);
      if (silent.includes(at.pathname)) return new Promise((_, refuse) => signal.addEventListener('abort', () => refuse(signal.reason)));
      if (at.pathname.startsWith('/pictures/')) return picture ? { status: 200, blob: async () => at.pathname } : { status: 404 };
      const body = store?.[at.pathname];
      return body === undefined ? reply(404, null) : reply(200, body);
    }
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    seen.calls.push([`${init.method} ${path}`, body]);
    assert.equal(init.credentials, 'same-origin');
    if (path === '/api/session') return reply(session, session === 200 ? { id: 'acc-1' } : { error: 'signed-out' });
    if (path === '/api/login/discord') return reply(200, { url: DISCORD_URL, keyed: true });
    if (path === '/api/admin/passkey/challenge') return reply(challenge, challenge === 200 ? { challenge: 'AAAA', rpId: 'app.example', credentialIds: ['BBBB'], userVerification: 'required', timeoutMs: 1 } : { error: 'not-admin' });
    if (path === '/api/admin/passkey/verify') return reply(verify, verify === 200 ? { until: 1 } : { error: 'passkey-needed' });
    if (path === '/api/pictures') return reply(200, { on: true, map });
    assert.equal(path, '/api/admin/map/kinds');
    const next = (init.method === 'GET' ? reviews : decides).shift();
    assert.ok(next !== undefined, `答えを用意していない：${init.method}`);
    if (next instanceof Error) throw next;
    return next.error === undefined ? reply(200, next) : reply(next.status, { error: next.error });
  };
  const buffer = new Uint8Array([1, 2]).buffer;
  const navigator = { credentials: { get: async () => ({ rawId: buffer, response: { clientDataJSON: buffer, authenticatorData: buffer, signature: buffer } }) } };
  const document = {
    createElement: (tag) => new Part(tag),
    body: { append: (part) => void ((part.held = true), seen.dialogs.push(part)) },
    addEventListener: (event, handler, { signal }) => {
      if (!signal.aborted) seen.listeners.push(handler);
    },
  };
  const console = { log: (line) => void seen.lines.push(line), error: (line) => void (seen.lines.push(line), seen.errors.push(line)) };
  const location = { hostname, assign: (to) => void seen.moved.push(to) };
  const createImageBitmap = async (blob) => ({ width: 64, height: 60, blob });
  const AbortSignal = {
    timeout: (ms) => {
      const one = new AbortController();
      seen.waits.push(ms);
      seen.ends.push(() => one.abort(new Error('時間切れ')));
      return one.signal;
    },
  };
  const paste = async () => {
    new Function('fetch', 'navigator', 'document', 'console', 'location', 'prompt', 'createImageBitmap', 'PublicKeyCredential', 'isSecureContext', 'AbortSignal', codeWith(hosting))(fetch, navigator, document, console, location, () => typed.shift() ?? null, createImageBitmap, class {}, true, AbortSignal);
    await settle();
    seen.listeners.shift()?.();
    await settle();
  };
  await paste();
  const dialog = () => seen.dialogs.at(-1);
  /** 決めるものの行（見出しと、選べない行も）を、読める形で。 */
  const rows = () => dialog().all('tbody')[0].inside.map((line) => line.inside.map((cell) => (cell.all('select')[0] ? cell.all('select')[0].value : cell.textContent)));
  const select = async (id, value) => {
    const line = dialog().all('tr').find((one) => one.textContent.includes(`番号 ${id}`));
    const [box] = line.all('select');
    box.value = value;
    await box.on.change();
  };
  const press = async (label) => {
    const button = dialog().all('button').find((one) => one.textContent === label);
    assert.ok(button, `ボタンが無い：${label}`);
    if (!button.disabled) button.on.click();
    await settle();
  };
  const said = () => dialog().all('p').map((part) => part.textContent);
  const posts = () => seen.calls.filter(([line]) => line === 'POST /api/admin/map/kinds').map(([, body]) => body);
  /** 待つ長さが、過ぎた。 */
  const expire = async () => {
    for (const end of seen.ends.splice(0)) end();
    await settle();
  };
  return { seen, dialog, rows, select, press, said, posts, paste, expire };
}

/** 今の地図のデータに無い種類に、付く文。 */
const ABSENT = '今の地図のデータに、無い種類（公式の地図から無くなったか、まだ取り込んでいません）。選んでも、今の地図は変わりません。';
const KINDS = [kind('493', 10), kind('149', 5, { elite: true, name: '公式の精鋭' }), kind('495', 3), kind('844', 7), kind('900', 2, { name: '<b>新しい</b>' })];
const ITEMS = [item('493'), item('495', { proposed: 'elite' }), item('498', { proposed: 'boss' }), item('844', { proposed: null })];

test('左に今の地図、右に承認したあと。外れるものは、外れると出る。案が、はじめから選んである。絵・公式の名前・印の数・合わせた数', async () => {
  const { seen, dialog, rows, said } = await run({ reviews: [review(ITEMS)], store: storeWith(KINDS) });
  assert.deepEqual(rows(), [
    ['今回、決めるもの（4）'],
    ['', '種類493番号 493・印 11', '出ている（区分なし）', 'normal', '外れる'],
    ['絵なし', `種類498番号 498${ABSENT}`, '出ていない', 'boss', ''],
    ['', '種類495番号 495・印 3', '出ている（区分なし）', 'elite', ''],
    ['', '種類844番号 844・印 7AI が調べて、決められなかったもの。', '出ている（区分なし）', '', ''],
    ['まだ調べていないもの（1）'],
    ['', '<b>新しい</b>番号 900・印 2まだ調べていない種類。出したままです。', '出ている（区分なし）', 'そのまま', ''],
    ['公式が、精鋭としているもの（1）'],
    ['', '公式の精鋭番号 149・印 5', '出ている（精鋭）', 'そのまま', ''],
  ]);
  assert.equal(said()[0], 'まだ、1度も、決めていません。今回、決めるもの：4。');
  assert.equal(said()[1], '出ている種類 5 → 4、印 28 → 17（外れる種類 1）');
  assert.equal(dialog().isOpen, true);
  // 開いてすぐの Enter で、承認にならない。
  assert.deepEqual(dialog().all('button').filter((one) => one.autofocus).map((one) => one.textContent), ['閉じる']);
  // 絵は、置き場所から。外した行には、色が付く。
  assert.equal(dialog().all('canvas').length, 5);
  assert.deepEqual(dialog().all('canvas').map(({ width, height }) => [width, height])[0], [64, 60]);
  assert.ok(seen.store.every((url) => url.startsWith('https://mapdata.example.workers.dev/')));
  assert.deepEqual(dialog().all('tr').filter((line) => line.style.background).map((line) => line.textContent.includes('種類493')), [true]);
  // 選べるのは、4つ。
  assert.deepEqual(dialog().all('select')[0].all('option').map(({ value }) => value), ['elite', 'normal', 'boss', '']);
  assert.ok(dialog().all('select').every((box) => box.names['aria-label'].endsWith('を、どう分けるか')));
});

test('選び直すと、合わせた数が変わる。承認すると、並んでいるものの全部を、見た中身の印と一緒に送って、今の様子を開き直す', async () => {
  const after = review(ITEMS.map((one) => ({ ...one, now: { name: one.name, class: one.id === '844' ? 'normal' : one.id === '493' ? null : one.proposed }, waiting: false })), { stamp: 'b'.repeat(16), at: T, before: {} });
  const { seen, dialog, rows, select, press, said, posts } = await run({ reviews: [review(ITEMS), after], decides: [{ decided: true }], store: storeWith(KINDS) });
  await select('493', '');
  assert.match(said()[1], /印 28 → 28（外れる種類 0）/);
  await select('844', 'normal');
  assert.match(said()[1], /種類 5 → 4、印 28 → 21/);
  await press('承認する');
  assert.deepEqual(posts(), [{ stamp: 'a'.repeat(16), classes: { 493: null, 495: 'elite', 498: 'boss', 844: 'normal' } }]);
  assert.deepEqual([seen.dialogs.length, seen.dialogs[0].held, dialog().held], [2, false, true]);
  assert.match(said()[0], /^さいごに決めたのは、.*今回、決めるもの：0。さいごに決めたものは、まだ、地図に出ていません/);
  assert.match(said()[2], /^承認しました。地図に出るのは、次に/);
  // 決めたとおりに選んである。案と違うものは、案も出る。
  assert.deepEqual(rows().slice(1, 5).map(([, name, , right]) => [name.replace(/^種類\d+番号 \d+(・印 \d+)?/, ''), right]), [['AI の案は、普通。', ''], [ABSENT, 'boss'], ['', 'elite'], ['AI が調べて、決められなかったもの。', 'normal']]);
  assert.deepEqual(seen.errors, []);
});

test('前の決め方・AI の案に、選び直せる（押しただけでは、送らない）。前が無ければ、そのボタンも無い', async () => {
  const now = (said) => ({ name: 'x', class: said });
  const items = [item('493', { now: now('normal'), waiting: false }), item('495', { now: now('normal'), proposed: 'elite', waiting: false })];
  const { rows, press, posts, said } = await run({ reviews: [review(items, { at: T, before: { 495: 'boss' } })], store: storeWith([kind('149', 1, { elite: true })], { classes: { 149: 'elite' }, extra: { at: T, kinds: { 493: now('normal'), 495: now('normal') } } }) });
  const right = () => rows().slice(1, 3).map((cells) => cells.slice(2));
  assert.deepEqual(right(), [['外してある（普通）', 'normal', ''], ['外してある（普通）', 'normal', '']]);
  assert.doesNotMatch(said()[0], /まだ、地図に出ていません/);
  await press('AI の案のとおりに、選び直す');
  assert.deepEqual(right().map(([, ...rest]) => rest), [['normal', ''], ['elite', 'また出る']]);
  await press('前の決め方に、選び直す');
  assert.deepEqual(right().map(([, ...rest]) => rest), [['', 'また出る'], ['boss', '']]);
  assert.match(said()[1], /また出る種類 1$/);
  assert.deepEqual(posts(), []);
  const first = await run({ reviews: [review(ITEMS)] });
  assert.ok(!first.dialog().all('button').some((one) => one.textContent.startsWith('前の')));
});

test('公式の区分があるもの・公式の名前が変わったものは、そう出て、外れる数に入れない。前に決めたものと違う案は、確認待ちに出る', async () => {
  const items = [item('493', { now: { name: '種類493', class: null } }), item('495'), item('498')];
  const kinds = [kind('493', 4), kind('495', 3, { name: '別の敵' }), kind('498', 2, { elite: true })];
  const { rows, said } = await run({ reviews: [review(items, { at: T, before: {} })], store: storeWith(kinds, { classes: { 498: 'elite' }, extra: { at: T, kinds: {} } }) });
  const cells = rows();
  assert.match(cells[1][1], /前に決めたのは、分けない（出す）。/);
  assert.match(cells[2][1], /公式の名前が、「別の敵」に変わっています。ここで決めても、効きません/);
  assert.match(cells[3][1], /公式の区分は、精鋭。付いているあいだは/);
  assert.deepEqual(cells.slice(1, 4).map((one) => one.at(-1)), ['外れる', '', '']);
  assert.match(said()[1], /外れる種類 1/);
});

test('公式の区分が外れた種類：決めれば、そのとおりに数える。「分けない」は、前の区分のまま', async () => {
  // 563 は、前は精鋭で、出ている。564 は、前はボスで、外してある。498 は、今もボス。
  const items = [item('563', { proposed: 'elite' }), item('564', { proposed: 'boss' }), item('498', { proposed: 'boss' })];
  const record = { classes: { 498: 'boss', 563: 'elite', 564: 'boss' }, lapsed: ['563', '564'], extra: { at: null, kinds: {} } };
  const { rows, said, select } = await run({ reviews: [review(items)], store: storeWith([kind('563', 39, { elite: true })], record) });
  const cells = () => Object.fromEntries(rows().slice(1).map((one) => [/番号 (\d+)/.exec(one[1])[1], one]));
  assert.match(cells()[563][1], /公式の区分が、外れています（前は、精鋭）。「分けない」にすると、前の区分のままになります。/);
  assert.match(cells()[498][1], /公式の区分は、ボス。/);
  assert.deepEqual(['563', '564', '498'].map((id) => [cells()[id][2], cells()[id][4]]), [['出ている（精鋭）', ''], ['外してある（ボス）', ''], ['外してある（ボス）', '']]);
  await select('563', 'normal');
  assert.deepEqual([cells()[563][4], /印 40 → 0（外れる種類 1）$/.test(said()[1])], ['外れる', true]);
  // 前の区分のままなので、どちらも、変わらない。
  for (const id of ['563', '564']) await select(id, '');
  assert.deepEqual([cells()[563][4], cells()[564][4], /印 40 → 40（外れる種類 0）$/.test(said()[1])], ['', '', true]);
  await select('564', 'elite');
  // 今も付いているものは、何を選んでも、公式のとおり。
  await select('498', 'elite');
  assert.deepEqual([cells()[564][4], cells()[498][4]], ['また出る', '']);
});

test('今の地図のデータに無い種類は、何を選んでも「また出る」にしない。外してあるかは、決めた分けでなく、今の地図に使った分けで見る', async () => {
  const now = (said) => ({ name: 'x', class: said });
  // 493 は、精鋭と決めて、出ていたのに、公式から消えた。563 は、公式の区分が、精鋭のまま消えた。495 は、普通だったのを、精鋭に決め直して、まだ地図に出ていない。
  // 604 は、563 と同じで、ほかに、普通という分けも渡してあった（公式の区分があるので、効いていない）。
  const items = [item('493', { now: now('elite'), proposed: 'elite', waiting: false }), item('495', { now: now('elite'), proposed: 'elite', waiting: false }), item('563', { proposed: 'elite' }), item('604', { now: now('normal'), proposed: 'normal', waiting: false })];
  const record = { classes: { 563: 'elite', 604: 'elite' }, lapsed: [], extra: { at: T - 1, kinds: { 493: now('elite'), 495: now('normal'), 604: now('normal') } } };
  const { rows, said, select } = await run({ reviews: [review(items, { at: T, before: {} })], store: storeWith([kind('149', 1, { elite: true })], record) });
  const cells = () => Object.fromEntries(rows().filter((one) => one.length > 1).map((one) => [/番号 (\d+)/.exec(one[1])[1], one]));
  assert.deepEqual(['493', '495', '563', '604'].map((id) => [cells()[id][2], cells()[id][4], cells()[id][1].includes(ABSENT)]), [['出ていない', '', true], ['外してある（普通）', 'また出る', false], ['出ていない', '', true], ['出ていない', '', true]]);
  assert.match(said()[0], /まだ、地図に出ていません（左は、その前の様子）/);
  assert.match(said()[1], /また出る種類 1$/);
  for (const id of ['493', '563', '604']) for (const value of ['normal', 'boss', 'elite', '']) {
    await select(id, value);
    assert.equal(cells()[id][4], '', `${id} ${value}`);
  }
});

test('道具の記録だけが、おかしい・読めないときも、表は開いて、決められる。もう地図に出ているかは、分からないと言う', async () => {
  const items = [item('493'), item('498', { proposed: 'boss' }), item('495', { now: { name: '種類495', class: 'boss' }, proposed: 'boss', waiting: false })];
  const odd = [
    [{ classes: { 493: ['normal'], 495: 5, 498: 'elite' }, lapsed: 7, extra: { at: T, kinds: { 493: { class: ['boss'] }, 495: null } } }, false],
    [{ classes: { 493: '知らない区分' }, extra: { at: T, kinds: { 493: { class: 'Normal' } } } }, false],
    [{ classes: 'normal', extra: 7 }, false],
    [{ classes: null }, false],
    [[], false],
    [5, true],
    ['x', true],
    [null, true],
    [undefined, true],
  ];
  for (const [record, unread] of odd) {
    const { seen, rows, said, press, posts } = await run({ reviews: [review(items, { at: T, before: {} }), review([])], decides: [{ decided: true }], store: { ...storeWith([kind('493', 4)]), '/make.json': record } });
    assert.deepEqual([seen.dialogs.length, seen.errors, rows()[1].slice(2)], [1, [], ['出ている（区分なし）', 'normal', '外れる']], JSON.stringify(record));
    assert.equal(said()[0].includes('道具の記録が、読めませんでした'), unread, JSON.stringify(record));
    assert.ok(!(unread && said()[0].includes('まだ、地図に出ていません')));
    // 記録が読めなければ、外してある訳は、さいごに決めた分けで見る。決めていないものは、分からない。
    assert.deepEqual([rows()[2][2], rows()[2][1].includes('外してあるのかは、分かりません'), rows()[4][2]], ['出ていない', unread, unread ? '外してある（ボス）' : '出ていない'], JSON.stringify(record));
    await press('承認する');
    assert.equal(posts().length, 1);
  }
});

test('置き場所が、答えないままなら、待つのをやめて、名前で見比べる。答えの形が違うときも、同じ', async () => {
  for (const [silent, line] of [['/maps.json', '読めませんでした（時間切れ）'], ['/enemies/7-b.json', '読めませんでした（時間切れ）'], ['/make.json', null]]) {
    const { seen, said, rows, expire } = await run({ reviews: [review(ITEMS)], store: storeWith(KINDS), silent: [silent] });
    assert.deepEqual([seen.dialogs.length, seen.lines.at(-1)], [0, '地図のデータを、読んでいます。']);
    await expire();
    assert.equal(seen.dialogs.length, 1);
    assert.ok(seen.waits.every((ms) => ms === 20_000));
    // 道具の記録だけなら、絵と、印の数は出る。
    if (line === null) assert.deepEqual([/印 28 → 17/.test(said()[1]), said()[0].includes('道具の記録が、読めませんでした')], [true, true]);
    else assert.deepEqual([said()[0].includes(line), rows()[1][4]], [true, '外れる']);
  }
  const wrong = [{ marks: '4' }, { marks: 7 }, { id: '1e3' }, { id: 493 }, { name: null }, { elite: 'false' }, { picture: 5 }];
  for (const over of wrong) {
    const { said } = await run({ reviews: [review(ITEMS)], store: storeWith([...KINDS, { ...kind('901', 1), ...over }]) });
    assert.ok(said()[0].includes('読めませんでした（中身の形が、違う）'), JSON.stringify(over));
  }
});

test('地図を止めている・置き場所が無い・読めないときは、名前で見比べて、承認できる。絵だけが取れなくても、開く', async () => {
  const items = [item('493'), item('495', { now: { name: '種類495', class: 'boss' }, proposed: 'boss', waiting: false })];
  const nothing = [
    [{ map: false }, '地図の配信を、止めています。絵と'],
    [{ store: {} }, '地図のデータの置き場所を、読めませんでした（状態 404）。絵と'],
    [{ store: storeWith(KINDS), hosting: null }, '地図のデータの置き場所が、まだありません。絵と'],
    [{ store: storeWith([], undefined), hostname: 'localhost' }, null],
  ];
  for (const [how, line] of nothing.slice(0, 3)) {
    const { seen, rows, said, press, posts } = await run({ reviews: [review(items), review([])], decides: [{ decided: true }], ...how });
    assert.ok(said()[0].includes(line), said()[0]);
    assert.equal(said()[1], '外れる種類 1');
    assert.deepEqual([rows()[1], rows()[3]], [['絵なし', '種類493番号 493', 'まだ決めていない（出ている）', 'normal', '外れる'], ['絵なし', '種類495番号 495', 'ボス（外す）', 'boss', '']]);
    if (how.map === false || how.hosting === null) assert.deepEqual(seen.store, []);
    await press('承認する');
    assert.equal(posts().length, 1);
  }
  const local = await run({ reviews: [review(items)], ...nothing[3][0] });
  assert.ok(local.seen.store.every((url) => url.startsWith('http://localhost:8282/')));
  // 道具の記録だけが無い（はじめて載せる前の版）：絵と、印の数は出る。
  const { '/make.json': _record, ...older } = storeWith(KINDS);
  assert.match((await run({ reviews: [review(ITEMS)], store: older })).said()[1], /印 28 → 17/);
  const torn = await run({ reviews: [review(ITEMS)], store: storeWith(KINDS), picture: false });
  assert.equal(torn.rows()[1][0], '絵が、取れません');
});

test('見たあとに変わっていれば、変わらなかったと言って、開き直す。断られたら、そのまま残して、訳を出す。答えが返らなければ、今の様子を見る', async () => {
  const stale = await run({ reviews: [review(ITEMS), review(ITEMS)], decides: [{ decided: false }], store: storeWith(KINDS) });
  await stale.press('承認する');
  assert.equal(stale.seen.dialogs.length, 2);
  assert.match(stale.said()[2], /^変わりませんでした（見たあとに/);
  for (const [status, error, words] of [[403, 'passkey-needed', '切れています（passkey-needed）'], [400, 'bad-request', '合っていないようです'], [503, 'busy', 'もう1度、押して']]) {
    const refused = await run({ reviews: [review(ITEMS)], decides: [{ status, error }, { status, error }], store: storeWith(KINDS) });
    await refused.press('承認する');
    assert.deepEqual([refused.seen.dialogs.length, refused.dialog().isOpen], [1, true]);
    assert.ok(refused.said()[2].includes(words), refused.said()[2]);
    assert.equal(refused.seen.errors.length, 1);
    // 選んだものは残っていて、もう1度押せる。
    await refused.press('承認する');
    assert.equal(refused.posts().length, 2);
  }
  const lost = await run({ reviews: [review(ITEMS), review(ITEMS)], decides: [new TypeError('Failed to fetch')], store: storeWith(KINDS) });
  await lost.press('承認する');
  assert.match(lost.said()[2], /^答えが、返りませんでした。済んでいることが/);
});

test('2度押しても、送るのは、1度だけ。貼り直すと、前の表は、片付く', async () => {
  const twice = await run({ reviews: [review(ITEMS), review(ITEMS), review(ITEMS)], decides: [{ decided: true }], store: storeWith(KINDS) });
  const button = twice.dialog().all('button')[0];
  button.on.click();
  if (!button.disabled) button.on.click();
  await settle();
  assert.equal(twice.posts().length, 1);
  const again = await run({ reviews: [review(ITEMS), review(ITEMS)], store: storeWith(KINDS) });
  await again.paste();
  assert.deepEqual(again.seen.dialogs.map(({ held }) => held), [false, true]);
});

test('ログインしていなければ、Discord へ。管理者でなければ・確かめが通らなければ、一覧は、呼ばない', async () => {
  const out = await run({ session: 401, typed: ['key'] });
  assert.deepEqual([out.seen.calls.at(-1), out.seen.moved], [['POST /api/login/discord', { key: 'key' }], [DISCORD_URL]]);
  for (const how of [{ challenge: 403 }, { verify: 403 }]) {
    const other = await run(how);
    assert.ok(!other.seen.calls.some(([line]) => line.includes('/map/kinds')));
    assert.equal(other.seen.errors.length, 1);
  }
});

test('サーバーと、置き場所のコードと、食い違わない：道・区分・置き場所の住所', () => {
  const api = read('apps/server/src/api.ts');
  for (const method of ['get', 'post']) assert.ok(api.includes(`.${method}('/admin/map/kinds',`));
  assert.ok(api.includes(".get('/pictures',"));
  const classes = /export const ENEMY_CLASSES = \[([^\]]*)\]/.exec(read('packages/domain/src/enemyKinds.ts'))?.[1] ?? '';
  assert.deepEqual([.../const CLASSES = \{([^}]*)\}/.exec(CODE)[1].matchAll(/(\w+): '/g)].map(([, name]) => name).sort(), [...classes.matchAll(/'(\w+)'/g)].map(([, name]) => name).sort());
  const neighbor = read('packages/domain/src/neighbor.ts');
  assert.deepEqual([...CODE.matchAll(HOSTING_LINE)].map(([, name]) => name), [HOSTING_ACCOUNT === null ? 'null' : `'${HOSTING_ACCOUNT}'`]);
  const pattern = '/^www\\.[a-z0-9-]+\\.workers\\.dev$/';
  assert.ok(neighbor.includes(pattern) && CODE.includes(pattern));
  assert.match(neighbor, /mapdata: 8282\b/);
  assert.ok(read('packages/domain/src/mapData.ts').includes("MAP_INDEX_PATH = '/maps.json'") && read('apps/mapdata/src/make.ts').includes("RECORD = '/make.json'"));
});

test('文が送る先は、開いているサイトの /api/ の道だけ。置き場所からは、鍵を付けずに、読むだけ。中身を、部品として読み込まない', () => {
  assert.equal(CODE.match(/\bfetch\(/g)?.length, 2);
  assert.match(CODE, /const res = await fetch\(path, sent\);/);
  assert.match(CODE, /const res = await fetch\(`\$\{store\}\$\{path\}`, \{ credentials: 'omit', redirect: 'error', signal: AbortSignal\.timeout\(WAIT_MS\) \}\);/);
  for (const [, inside] of CODE.matchAll(/\bcall\(([^)]*)/g)) assert.ok(inside === 'method, path, body' || /^'(GET|POST)', (LOOK\b|'\/api\/)/.test(inside), inside);
  assert.deepEqual(CODE.match(/https?:[^'`\s]*/g), ['https://discord.com', 'http://localhost:8282', 'https://mapdata.${HOSTING}.workers.dev']);
  assert.doesNotMatch(CODE, /innerHTML|outerHTML|insertAdjacent|setAttribute\('style|XMLHttpRequest|sendBeacon|WebSocket|EventSource|import\s*\(|\.href|\.src|\.cookie|localStorage|sessionStorage|\bopen\('|credentials\.create/);
});
