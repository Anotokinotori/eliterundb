// ゲームの表の確認待ちを決める、コンソール用の文（catalog-console.js。DK-0101）の試験。ブラウザも、サイトの答えも、作り物。
// サーバーの側の動きは、apps/server/src/api-catalog.test.ts。ここでは、呼ぶ道・送る本文・答えの読み方・聞き方・止まり方を見る。
// 管理の確かめ（パスキー）の中身は、passkey-check-console.js と同じ書き方で、そちらの試験が、署名まで見る。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const SOURCE = readFileSync(new URL('./catalog-console.js', import.meta.url), 'utf8');
const CODE = SOURCE.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const T = Date.UTC(2026, 11, 20, 0, 23);
const when = (time) => new Date(time).toLocaleString('ja-JP');
const DISCORD_URL = 'https://discord.com/oauth2/authorize?state=abc';
const CHARACTER = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test' };
const WEAPON = { kind: 'weapon', key: '11999', name: { ja: '試験の剣', en: 'Test Sword' }, rarity: 4, weaponType: 'sword', icon: 'UI_EquipIcon_Sword_Test' };
const SET = { kind: 'artifactSet', key: '15999', name: { ja: '試験のセット', en: 'Test Set' }, icon: 'UI_RelicIcon_15999_4' };
const isNew = (found, foundAt = T) => ({ foundAt, found, current: null });
const FINE = { checkedAt: T, late: false, failure: null, failedAt: null, missing: [], unreadable: [] };
const listing = ({ waiting = [], declined = [], approved = [], fiveStars = [], source = FINE } = {}) => ({ waiting, waitingTotal: waiting.length, declined, declinedTotal: declined.length, approved, approvedTotal: approved.length, fiveStars, source });
const settle = async () => {
  for (let turn = 0; turn < 30; turn++) await new Promise((done) => setImmediate(done));
};
/**
 * 文を、作り物のブラウザで走らせ、管理の確かめまで進める。`answers`：道（`GET`・`approve` など）ごとの、答えの並び
 * （本文。`{ status, error }` なら断り。Error なら、返らない）。`typed`：聞かれたことへの答え。
 * `picture`：絵の場所を受け取って、絵が届くか。
 */
async function run({ picture = () => true, answers = {}, typed = [], session = 200, login = { url: DISCORD_URL, keyed: true }, challenge = 200, verify = 200, enter = true } = {}) {
  const seen = { calls: [], lines: [], errors: [], prompts: [], firsts: [], moved: [], listeners: [], pictures: [], told: [], shown: [], held: [], waits: [] };
  /** 絵が描かれるのを待つ所は、頼まれた間を覚えて、すぐ進める。 */
  const soon = (done, ms) => void (seen.waits.push([ms, seen.held.length]), setImmediate(done));
  const reply = (status, body) => ({ status, json: async () => body });
  const fetch = async (path, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    seen.calls.push([`${init.method} ${path}`, body]);
    assert.equal(init.credentials, 'same-origin');
    assert.deepEqual(init.headers, body === undefined ? undefined : { 'content-type': 'application/json' });
    if (path === '/api/session') return reply(session, session === 200 ? { id: 'acc-1' } : { error: 'signed-out' });
    if (path === '/api/login/discord') return reply(200, login);
    if (path === '/api/admin/passkey/challenge') return reply(challenge, challenge === 200 ? { challenge: 'AAAA', rpId: 'app.example', credentialIds: ['BBBB'], userVerification: 'required', timeoutMs: 1 } : { error: 'not-admin' });
    if (path === '/api/admin/passkey/verify') return reply(verify, verify === 200 ? { until: 1 } : { error: 'passkey-needed' });
    const next = answers[init.method === 'GET' ? 'GET' : path.replace('/api/admin/catalog/', '')]?.shift();
    assert.ok(next !== undefined, `答えを用意していない道：${path}`);
    if (next instanceof Error) throw next;
    return next.error === undefined ? reply(200, structuredClone(next)) : reply(next.status, { error: next.error });
  };
  const buffer = new Uint8Array([1, 2]).buffer;
  const navigator = { credentials: { get: async () => ({ rawId: buffer, response: { clientDataJSON: buffer, authenticatorData: buffer, signature: buffer } }) } };
  const document = {
    createElement: (tag) => {
      assert.equal(tag, 'img');
      const img = { style: {}, remove: () => void (seen.held = seen.held.filter((one) => one !== img)) };
      img.decode = async () => {
        seen.pictures.push(img.src);
        seen.told.push(seen.lines.at(-1));
        if (!picture(img.src)) throw new Error('EncodingError');
      };
      return img;
    },
    body: { append: (img) => void seen.held.push(img) },
    addEventListener: (event, handler, { signal, ...how }) => {
      if (signal.aborted) return;
      const waiting = { event, handler, how };
      seen.listeners.push(waiting);
      signal.addEventListener('abort', () => void seen.listeners.splice(seen.listeners.indexOf(waiting), 1));
    },
  };
  const console = { log: (line) => void seen.lines.push(line), error: (line) => void (seen.lines.push(line), seen.errors.push(line)) };
  const location = { assign: (to) => void seen.moved.push(to) };
  const prompt = (message, first) => (seen.prompts.push(message), seen.firsts.push(first), seen.shown.push(seen.held.map((img) => img.src)), typed.length === 0 ? null : typed.shift());
  /** 文を、同じページに、貼る。 */
  const paste = async () => {
    new Function('navigator', 'location', 'document', 'console', 'fetch', 'prompt', 'isSecureContext', 'PublicKeyCredential', 'setTimeout', SOURCE)(navigator, location, document, console, fetch, prompt, true, class {}, soon);
    await settle();
  };
  await paste();
  const press = async () => {
    const waiting = seen.listeners.shift();
    assert.ok(waiting !== undefined, '押されるのを、待っていない');
    assert.deepEqual([waiting.event, waiting.how], ['click', { once: true }]);
    waiting.handler();
    await settle();
  };
  if (enter) await press();
  /** 表の道の、呼び出し。 */
  const asked = () => seen.calls.filter(([route]) => route.includes('/catalog')).map(([route, body]) => [route.replace('/api/admin/catalog', ''), body]);
  return { seen, paste, press, asked };
}

test('貼る → 押す → 管理の確かめ → することを聞く。番号を入れないで終われば、表の道は、呼ばない', async () => {
  const { seen, asked } = await run();
  assert.deepEqual(seen.calls.map(([route]) => route), ['GET /api/session', 'POST /api/admin/passkey/challenge', 'POST /api/admin/passkey/verify']);
  assert.deepEqual(asked(), []);
  for (const label of ['1：見る', '2：確認待ちを', '3：載せないと決めたもの', '4：承認したものを外す', '5：今すぐ']) assert.ok(seen.prompts[0].includes(label), label);
  assert.deepEqual([seen.listeners, seen.errors], [[], []]);
});

test('同じページに、もう1度貼ると、前に貼った分は、もう待たない', async () => {
  const { seen, paste, press } = await run({ typed: ['99'] });
  assert.deepEqual(seen.errors, ['その番号は、ありません。']);
  await paste();
  assert.equal(seen.listeners.length, 1);
  await press();
  assert.deepEqual([seen.listeners.length, seen.prompts.length], [0, 2]);
});

test('見る：取得元の様子と、確認待ち（新しいもの・変わるところ）を、読める言葉で出す', async () => {
  const changed = { foundAt: T, found: { ...CHARACTER, name: { ja: '別の名前', en: 'Test Person' }, element: 'pyro' }, current: { ...CHARACTER, element: null, cost: 'standard5' } };
  const { seen, asked } = await run({ typed: ['１'], answers: { GET: [listing({ waiting: [isNew(WEAPON), changed], declined: [isNew(SET)], approved: [{ ...CHARACTER, cost: 'limited5' }] })] } });
  assert.deepEqual(asked(), [['GET ', undefined]]);
  assert.deepEqual(seen.lines.slice(1), [
    `取得元：${when(T)} に、見終えました（6時間ごとに、見ます）。`,
    '確認待ち：2',
    '1：武器 ★4 片手剣 「試験の剣」（Test Sword・11999）。新しいもの',
    '2：キャラ ★5 炎 長柄武器 「別の名前」（Test Person・10000999）。変わるところ：日本語の名前 試験の人 → 別の名前、元素 なし → 炎',
    '載せないと決めたもの：1',
    '1：聖遺物のセット 「試験のセット」（Test Set・15999）。新しいもの',
    '承認したもの：1（はじめの表にあって、そのままのものは、入りません）',
    '続けるときは、ページのどこかを、1回、押してください。',
  ]);
  assert.deepEqual(seen.errors, []);
});

test('見る：落ちている・遅れている・読めなかったものは、目立つ形（error）で出す', async () => {
  for (const failure of ['unreachable', 'broken', 'jump']) {
    const { seen } = await run({ typed: ['1'], answers: { GET: [listing({ source: { checkedAt: T, late: true, failure, failedAt: T + 1000, missing: ['weapon:1'], unreadable: ['weapon:2'] } })] } });
    assert.equal(seen.errors.length, 3);
    assert.ok(seen.errors[0].startsWith(`${when(T + 1000)} から、落ちています：取得元`) && !seen.errors[0].includes(failure), seen.errors[0]);
    assert.ok(seen.errors[2].endsWith('weapon:2'));
    assert.ok(seen.lines.some((line) => line.endsWith('：weapon:1')));
  }
  const never = await run({ typed: ['1'], answers: { GET: [listing({ source: { ...FINE, checkedAt: null, late: true } })] } });
  assert.deepEqual([never.seen.lines[1], never.seen.errors], ['取得元：まだ、1度も、見終えていません。', []]);
});

test('見る・決める：取得元から消えた確認待ちのものは、その行と、聞くときに、そう出る。表のものだけが、別の行に出る', async () => {
  const source = { ...FINE, missing: ['weapon:11999', 'artifactSet:15999', 'character:10000003'] };
  const { seen } = await run({ typed: ['2', '', ''], answers: { GET: [listing({ waiting: [isNew(WEAPON), isNew(CHARACTER)], declined: [isNew(SET)], source })] } });
  const GONE = '。取得元から、消えています（取り下げられたのかもしれません）';
  assert.deepEqual(seen.lines.slice(2, 8), [
    '表にあって、取得元に無いもの（表には、残してあります）：character:10000003',
    '確認待ち：2',
    `1：武器 ★4 片手剣 「試験の剣」（Test Sword・11999）。新しいもの${GONE}`,
    '2：キャラ ★5 岩 長柄武器 「試験の人」（Test Person・10000999）。新しいもの',
    '載せないと決めたもの：1',
    `1：聖遺物のセット 「試験のセット」（Test Set・15999）。新しいもの${GONE}`,
  ]);
  assert.deepEqual(seen.prompts.slice(1).map((prompt) => prompt.includes(GONE)), [true, false]);
  const none = await run({ typed: ['1'], answers: { GET: [listing({ waiting: [isNew(WEAPON)], source: { ...FINE, missing: ['weapon:11999'] } })] } });
  assert.ok(!none.seen.lines.some((line) => line.startsWith('表にあって')));
});

test('決める：★5 は分けを選んで、ほかは、そのまま承認する。空なら、あとで。番号が無ければ、そのまま次へ', async () => {
  const waiting = [isNew(CHARACTER, T + 1), isNew(WEAPON, T + 2), isNew(SET, T + 3), isNew({ ...WEAPON, key: '11998' }), isNew({ ...WEAPON, key: '11997' })];
  const { seen, asked } = await run({ typed: ['2', '１', '1', '2', '', '9'], answers: { GET: [listing({ waiting })], approve: [{ approved: true }, { approved: true }], decline: [{ declined: true }] } });
  assert.deepEqual(asked().slice(1), [
    ['POST /approve', { kind: 'character', key: '10000999', foundAt: T + 1, cost: 'limited5' }],
    ['POST /approve', { kind: 'weapon', key: '11999', foundAt: T + 2, cost: null }],
    ['POST /decline', { kind: 'artifactSet', key: '15999', foundAt: T + 3 }],
  ]);
  assert.ok(['1：承認する（限定）', '2：承認する（恒常）', '3：承認する（数えない）', '4：載せない'].every((line) => seen.prompts[1].includes(line)), seen.prompts[1]);
  assert.ok(seen.prompts[2].includes('\n1：承認する\n2：載せない\n'), seen.prompts[2]);
  assert.deepEqual(seen.firsts.slice(1, 3), ['', '']);
  assert.deepEqual(seen.errors, ['その番号は、ありません。「試験の剣」は、そのままにしました。']);
  assert.ok(seen.lines.includes('さいごまで、見ました。'));
});

test('決める：聞く前に、そのものの絵を、ページに出す。聞き終えたら、片付ける。取れなければ、そう言って、そのまま聞く', async () => {
  const waiting = [isNew(CHARACTER), isNew(WEAPON), isNew(SET)];
  const pathOf = ({ kind, key }) => `/api/admin/catalog/picture?kind=${kind}&key=${key}`;
  const { seen, asked } = await run({ typed: ['2', '1', '', ''], picture: (src) => !src.includes('weapon'), answers: { GET: [listing({ waiting })], approve: [{ approved: true }] } });
  assert.deepEqual(seen.pictures, waiting.map(({ found }) => pathOf(found)));
  // 届くのを待つ前に、取っていることを、言う。
  assert.deepEqual(seen.told, waiting.map(({ found }) => `「${found.name.ja}」の絵を、取っています（取得元が遅いと、16秒ほど、かかります）。`));
  // することを聞く窓・3つの窓。絵は、いつも、聞いているものの1枚だけ。
  assert.deepEqual(seen.shown, [[], [pathOf(CHARACTER)], [], [pathOf(SET)]]);
  assert.deepEqual(seen.prompts.slice(1).map((message) => /\n絵：(.*)\n/.exec(message)?.[1]), ['ページの右上', '取れませんでした（取得元に、まだ無いか、届きません）', 'ページの右上']);
  // 出した絵が、描かれるのを待ってから、聞く（聞く窓は、描き直しを止める）。
  assert.deepEqual(seen.waits, [[100, 1], [100, 1]]);
  assert.deepEqual([seen.held, seen.errors, asked().length], [[], [], 2]);
  // 見るだけ・直すだけなら、絵は、取らない。
  for (const typed of [['1'], ['4', '試験の人']]) assert.deepEqual((await run({ typed, answers: { GET: [listing({ waiting, approved: [{ ...CHARACTER, cost: 'limited5' }] })] } })).seen.pictures, []);
});

test('決める：表にあるものの変わりは、今の分けの番号が、はじめから入っている。恒常・数えないも、選べる', async () => {
  const changed = (cost) => ({ foundAt: T, found: { ...CHARACTER, name: { ja: '別の名前', en: 'Test Person' } }, current: { ...CHARACTER, cost } });
  const { seen, asked } = await run({ typed: ['2', '2', '3'], answers: { GET: [listing({ waiting: [changed('standard5'), changed('other')] })], approve: [{ approved: true }, { approved: true }] } });
  assert.deepEqual(seen.firsts.slice(1), ['2', '3']);
  assert.deepEqual(asked().slice(1).map(([, body]) => body.cost), ['standard5', 'other']);
});

test('決める：見たあとに変わっていたら、変わらなかったと言って、次へ。断られたら・キャンセルなら、そこで終わる', async () => {
  const waiting = [isNew(WEAPON), isNew(SET)];
  const stale = await run({ typed: ['2', '1', '2'], answers: { GET: [listing({ waiting })], approve: [{ approved: false }], decline: [{ declined: false }] } });
  assert.equal(stale.seen.errors.length, 2);
  assert.ok(stale.seen.errors.every((line) => line.startsWith('変わりませんでした')));
  const refused = await run({ typed: ['2', '1', '2'], answers: { GET: [listing({ waiting })], approve: [{ status: 403, error: 'passkey-needed' }] } });
  assert.deepEqual([refused.asked().length, refused.seen.errors.length], [2, 1]);
  assert.match(refused.seen.errors[0], /切れています（passkey-needed）/);
  const stopped = await run({ typed: ['2'], answers: { GET: [listing({ waiting })] } });
  assert.deepEqual([stopped.asked().length, stopped.seen.prompts.length, stopped.seen.errors], [1, 2, []]);
  assert.ok(!stopped.seen.lines.includes('さいごまで、見ました。'));
});

test('決め直す：載せないと決めたものから、選んで、承認できる。無ければ、そう言う', async () => {
  const { asked } = await run({ typed: ['3', '1'], answers: { GET: [listing({ waiting: [isNew(SET)], declined: [isNew(WEAPON)] })], approve: [{ approved: true }] } });
  assert.deepEqual(asked().at(-1), ['POST /approve', { kind: 'weapon', key: '11999', foundAt: T, cost: null }]);
  for (const [menu, line] of [['2', '確認待ちは、ありません。'], ['3', '載せないと決めたものは、ありません。']]) {
    const none = await run({ typed: [menu], answers: { GET: [listing()] } });
    assert.ok(none.seen.lines.includes(line));
  }
});

// 直せるもの：承認したもの3つ（1つは、★5 の一覧にも出る）と、はじめの表の ★5。
const FALCON = { kind: 'weapon', key: '11501', name: { ja: '風鷹剣', en: 'Aquila Favonia' }, rarity: 5, weaponType: 'sword', icon: 'UI_EquipIcon_Sword_Falcon', cost: 'standard5' };
const TRAVELER = { kind: 'character', key: '10000005', name: { ja: '旅人', en: 'Traveler' }, rarity: 5, element: null, weaponType: null, icon: 'UI_AvatarIcon_PlayerBoy', cost: 'other' };
const PYRO = { ...TRAVELER, key: '10000005-502', element: 'pyro', weaponType: 'sword' };
const APPROVED = [{ ...CHARACTER, cost: 'limited5' }, { ...WEAPON, cost: 'other' }, SET];
const MENDABLE = { approved: APPROVED, fiveStars: [TRAVELER, PYRO, APPROVED[0], FALCON] };

test('直す：名前（一部でも・英語でも・全角でも）か、番号で探す。1つに決まったら、名前と今の分けを見せて、できることだけを聞く', async () => {
  const cases = [
    [['試験の人', '1'], 'cost', { changed: true }, { kind: 'character', key: '10000999', cost: 'standard5' }],
    [['ｔｅｓｔ　ｐｅｒｓｏｎ', '2'], 'cost', { changed: true }, { kind: 'character', key: '10000999', cost: 'other' }],
    [['10000999', '3'], 'withdraw', { withdrawn: true }, { kind: 'character', key: '10000999' }],
    [['の剣', '1'], 'withdraw', { withdrawn: true }, { kind: 'weapon', key: '11999' }],
    [['「試験のセット」', '1'], 'withdraw', { withdrawn: true }, { kind: 'artifactSet', key: '15999' }],
    [['風鷹', '１'], 'cost', { changed: true }, { kind: 'weapon', key: '11501', cost: 'limited5' }],
    [['aquila', '2'], 'cost', { changed: true }, { kind: 'weapon', key: '11501', cost: 'other' }],
    [['10000005-502', '1'], 'cost', { changed: true }, { kind: 'character', key: '10000005-502', cost: 'limited5' }],
    [['weapon:11501', '1'], 'cost', { changed: true }, { kind: 'weapon', key: '11501', cost: 'limited5' }],
    [['artifactSet:15999', '1'], 'withdraw', { withdrawn: true }, { kind: 'artifactSet', key: '15999' }],
  ];
  for (const [typed, path, answer, body] of cases) {
    const { seen, asked } = await run({ typed: ['4', ...typed], answers: { GET: [listing(MENDABLE)], [path]: [answer] } });
    assert.deepEqual(asked().at(-1), [`POST /${path}`, body], typed.join());
    assert.deepEqual([seen.errors, seen.prompts.length], [[], 3], typed.join());
    assert.ok(seen.lines.at(-2).startsWith('直しました：'), seen.lines.at(-2));
  }
  const { seen } = await run({ typed: ['4', '風鷹剣'], answers: { GET: [listing(MENDABLE)] } });
  assert.equal(seen.prompts[2], '武器 ★5 片手剣 「風鷹剣」（Aquila Favonia・11501） 恒常\n\n1：分けを、「限定」にする\n2：分けを、「数えない」にする');
});

test('直す：2つ以上あれば、並べて選ばせる。そのままの名前があれば、それだけ。多すぎれば、はじめの 20 と、残りの数', async () => {
  const two = await run({ typed: ['4', '旅人', '2', '1'], answers: { GET: [listing(MENDABLE)], cost: [{ changed: true }] } });
  assert.equal(two.seen.prompts[2], 'どれですか。番号を、入れてください。\n1：キャラ ★5 「旅人」（Traveler・10000005） 数えない\n2：キャラ ★5 炎 片手剣 「旅人」（Traveler・10000005-502） 数えない');
  assert.deepEqual(two.asked().at(-1), ['POST /cost', { kind: 'character', key: '10000005-502', cost: 'limited5' }]);
  const longer = { ...FALCON, key: '11599', name: { ja: '風鷹剣・改', en: 'Aquila Favonia II' } };
  const exact = await run({ typed: ['4', '風鷹剣'], answers: { GET: [listing({ fiveStars: [longer, FALCON] })] } });
  assert.ok(exact.seen.prompts[2].startsWith('武器 ★5 片手剣 「風鷹剣」（Aquila Favonia・11501）'), exact.seen.prompts[2]);
  const fiveStars = Array.from({ length: 23 }, (_, i) => ({ ...FALCON, key: `${11600 + i}`, name: { ja: `剣の${i}`, en: `Blade ${i}` } }));
  const many = await run({ typed: ['4', '剣の', '21'], answers: { GET: [listing({ fiveStars })] } });
  assert.ok(many.seen.prompts[2].includes('\n20：武器 ★5 片手剣 「剣の19」') && !many.seen.prompts[2].includes('剣の20'));
  assert.ok(many.seen.prompts[2].endsWith('（ほかに、3。ここに無ければ、キャンセルして、名前を、もっと長く入れます）'));
  assert.equal(many.asked().length, 1);
});

test('直す：やめる・見つからない・無い番号では、何も送らない。変わらなければ、そう言う。通らない本文なら、同じことをくり返させない', async () => {
  // 種類の名前だけでは、その種類の全部を、並べない。
  const kind = await run({ typed: ['4', 'weapon'], answers: { GET: [listing(MENDABLE)] } });
  assert.deepEqual([kind.asked().length, kind.seen.prompts.length, kind.seen.errors.length], [1, 2, 1]);
  // 数は、出た問いの数（することを聞く問いを、入れる）。空や、記号だけなら、探さずに、やめる。
  for (const [prompts, ...typed] of [[2], [2, ''], [2, '・'], [3, '旅人'], [3, '旅人', '3'], [3, '試験の人'], [3, '試験の人', '9']]) {
    const { seen, asked } = await run({ typed: ['4', ...typed], answers: { GET: [listing(MENDABLE)] } });
    assert.deepEqual([asked().length, seen.prompts.length, seen.errors, seen.lines.at(-2)], [1, prompts, [], 'やめました。何も、変えていません。'], typed.join());
  }
  const none = await run({ typed: ['4', '白鉄の大剣'], answers: { GET: [listing(MENDABLE)] } });
  assert.deepEqual([none.asked().length, none.seen.prompts.length], [1, 2]);
  assert.match(none.seen.errors[0], /^「白鉄の大剣」は、直せるものの中に、ありません（★4 以下のものと、聖遺物のセットは、承認したものだけです）。何も、変えていません。$/);
  const same = await run({ typed: ['4', '風鷹剣', '1'], answers: { GET: [listing(MENDABLE)], cost: [{ changed: false }] } });
  assert.match(same.seen.errors[0], /^変わりませんでした（表に無いか/);
  const refused = await run({ typed: ['4', '風鷹剣', '1'], answers: { GET: [listing(MENDABLE)], cost: [{ status: 400, error: 'bad-request' }] } });
  assert.match(refused.seen.errors[0], /^できませんでした（bad-request）。.*何度しても、通りません。AI に伝えます。$/);
  const failed = await run({ typed: ['4', '風鷹剣', '1'], answers: { GET: [listing(MENDABLE)], cost: [{ status: 500, error: 'failed' }] } });
  assert.match(failed.seen.errors[0], /^できませんでした（failed）。「1」で、今の様子を見てから、同じことを、もう1度して、よいです。$/);
});

test('今すぐ見に行く：見に行ってから、一覧を出す。落ちたら、訳を出す。答えが返らなければ、見直すように言う', async () => {
  const fine = await run({ typed: ['5'], answers: { check: [{ failure: null }], GET: [listing({ waiting: [isNew(SET)] })] } });
  assert.deepEqual(fine.asked(), [['POST /check', undefined], ['GET ', undefined]]);
  assert.deepEqual(fine.seen.errors, []);
  const down = await run({ typed: ['5'], answers: { check: [{ failure: 'unreachable' }], GET: [listing()] } });
  assert.match(down.seen.errors[0], /届きませんでした。表は、前のまま/);
  const lost = await run({ typed: ['5'], answers: { check: [new TypeError('Failed to fetch')] } });
  assert.match(lost.seen.errors[0], /^答えが、返りませんでした/);
  assert.equal(lost.seen.listeners.length, 1);
});

test('ログインしていなければ、入口の鍵を聞いて、Discord へ移る。管理者でなければ・確かめが通らなければ、表の道は、呼ばない', async () => {
  const signedOut = await run({ session: 401, typed: ['key'], enter: false });
  assert.deepEqual(signedOut.seen.calls.at(-1), ['POST /api/login/discord', { key: 'key' }]);
  assert.deepEqual(signedOut.seen.moved, [DISCORD_URL]);
  const elsewhere = await run({ session: 401, typed: [''], enter: false, login: { url: 'https://discord.com.example/' } });
  assert.deepEqual([elsewhere.seen.moved, elsewhere.seen.errors.length], [[], 1]);
  const other = await run({ challenge: 403, enter: false });
  assert.deepEqual([other.seen.listeners, other.asked()], [[], []]);
  assert.match(other.seen.errors[0], /not-admin/);
  const failed = await run({ verify: 403, typed: ['1'] });
  assert.deepEqual([failed.asked(), failed.seen.prompts], [[], []]);
});

test('サーバーのコードと、食い違わない：呼ぶ道・分け・種類・元素・武器の種類・落ちた訳', () => {
  const api = read('apps/server/src/api.ts');
  const calls = [...CODE.matchAll(/'(GET|POST)', '(\/[a-z/]*)?'/g)].map(([, method, path = '']) => [method, path]).filter(([, path]) => !path.startsWith('/api/'));
  const paths = [...CODE.matchAll(/path: '(\/[a-z]+)'/g)].map(([, path]) => ['POST', path]);
  assert.deepEqual([...new Set([...calls, ...paths].map((one) => one.join(' ')))].sort(), ['GET ', 'POST /approve', 'POST /check', 'POST /cost', 'POST /decline', 'POST /withdraw']);
  for (const [method, path] of [...calls, ...paths]) assert.ok(api.includes(`.${method.toLowerCase()}('/admin/catalog${path}',`), path);
  const keysOf = (name) => [...(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`).exec(CODE)?.[1] ?? '').matchAll(/(\w+): '/g)].map(([, key]) => key);
  const listOf = (path, name) => [...(new RegExp(`export const ${name} = \\[([^\\]]*)\\]`).exec(read(path))?.[1] ?? '').matchAll(/'(\w+)'/g)].map(([, key]) => key);
  for (const [name, path, there] of [['KINDS', 'catalog.ts', 'CATALOG_KINDS'], ['ELEMENTS', 'catalog.ts', 'ELEMENTS'], ['WEAPON_TYPES', 'catalog.ts', 'WEAPON_TYPES'], ['COSTS', 'cost.ts', 'COST_CLASSES']]) {
    assert.ok(keysOf(name).length > 0);
    assert.deepEqual(keysOf(name).sort(), listOf(`packages/domain/src/${path}`, there).sort(), name);
  }
  const failures = /export type CatalogFailure = ([^;]*);/.exec(read('apps/server/src/catalog/watch.ts'))?.[1] ?? '';
  assert.deepEqual(keysOf('FAILURES').sort(), [...failures.matchAll(/'(\w+)'/g)].map(([, name]) => name).sort());
});

test('文が送る先は、開いているサイトの /api/ の道だけ。移る先は、Discord だけ', () => {
  assert.equal(CODE.match(/\bfetch\(/g)?.length, 1);
  assert.match(CODE, /const res = await fetch\(path, sent\);/);
  for (const [, inside] of CODE.matchAll(/\bcall\(([^)]*)/g)) assert.ok(inside === 'method, path, body' || /^('(GET|POST)'|method), ['`]\/api\//.test(inside), inside);
  assert.deepEqual(CODE.match(/https?:[^'`\s]*/g), ['https://discord.com']);
  assert.equal(CODE.match(/location\.assign\(/g)?.length, 1);
  assert.deepEqual(CODE.match(/.*\bsrc\b.*/g), ['    img.src = `/api/admin/catalog/picture?${new URLSearchParams(idOf(found))}`;']);
  assert.ok(read('apps/server/src/api.ts').includes(".get('/admin/catalog/picture',"));
  assert.doesNotMatch(CODE, /XMLHttpRequest|sendBeacon|WebSocket|EventSource|import\s*\(|\.href|\.cookie|localStorage|sessionStorage|\bopen\(|credentials\.create/);
});
