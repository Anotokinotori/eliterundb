// 復元のための、コンソール用の文（recovery-console.js。DK-0091・DK-0092）の試験。ブラウザも、サイトの答えも、作り物。
// サーバーの側の動きは、apps/server/src/api-recovery-drill.test.ts。ここでは、呼ぶ道・送る本文・答えの読み方・聞き方・止まり方を見る。
// 管理の確かめ（パスキー）の中身は、passkey-check-console.js と同じ書き方で、そちらの試験が、署名まで見る。
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const SOURCE = readFileSync(new URL('./recovery-console.js', import.meta.url), 'utf8');
const CODE = SOURCE.split('\n').filter((line) => !line.trimStart().startsWith('//')).join('\n');
const server = (path) => readFileSync(new URL(`../../apps/server/src/${path}`, import.meta.url), 'utf8');
const API = server('api.ts');

const T = Date.UTC(2026, 11, 20, 0, 23);
const HOUR = 3_600_000;
const when = (time) => new Date(time).toLocaleString('ja-JP');
const DISCORD_URL = 'https://discord.com/oauth2/authorize?state=abc';
const NONE = { gone: [], goneTotal: 0, back: [], backTotal: 0 };
const SAME = { takenAt: T, accounts: NONE, members: NONE, applications: NONE, invitations: NONE, suspensions: NONE, withdrawals: NONE, records: NONE, hidden: NONE, links: NONE, numbers: { changed: [], total: 0 }, logGone: 0 };
const backup = (takenAt, rest = {}) => ({ takenAt, version: 6, byHand: false, tables: [{ name: 'accounts', rows: 3 }, { name: 'schema_versions', rows: 6 }], whole: true, usable: true, discarded: false, ...rest });
const LOOK = { halted: true, standing: 'level', pulseAt: T, restores: [], backups: [backup(T + HOUR), backup(T)], late: false, tables: [{ name: 'accounts', rows: 4 }, { name: 'admin_log', rows: 2 }, { name: 'later_table', rows: 9 }], differences: null };
const CHANGED = { revoke: 1, suspend: 2, withdraw: 3, stay: 4, erase: 5, 'copy-erase': 0, 'record-drop': 6, 'record-return': 7, 'record-erase': 8, 'record-hide': 9, 'record-narrow': 10, 'record-fix': 11, 'runner-erase': 12, 'runner-name': 13, 'number-detach': 14, 'runner-link': 15, 'runner-part': 16 };
const DETACHED = 'GET /api/admin/numbers/detached';
const off = (accountId, runner = null) => ({ accountId, runner, detachedAt: T, withdrawing: null });
const settle = async () => {
  for (let turn = 0; turn < 30; turn++) await new Promise((done) => setImmediate(done));
};

/**
 * 文を、作り物のブラウザで走らせ、管理の確かめまで進める。`answers`：道（`/api/admin/recovery/` などの後ろ）ごとの、答えの並び
 * （本文。`{ status, error }` なら断り。Error なら、返らない）。`typed`・`agreed`：聞かれたことへの答え。`unanswered`：端末が、はじめの
 * 何回、答えを返さないか（やめさせるまで、待つ）。
 */
async function run({ answers = {}, typed = [], agreed = [], session = 200, login = { url: DISCORD_URL, keyed: true }, challenge = 200, verify = 200, enter = true, unanswered = 0 } = {}) {
  const seen = { calls: [], lines: [], errors: [], prompts: [], firsts: [], confirms: [], moved: [], listeners: [] };
  const left = structuredClone(Object.fromEntries(Object.entries(answers).map(([name, list]) => [name, list.filter((one) => !(one instanceof Error))])));
  const lost = Object.fromEntries(Object.entries(answers).map(([name, list]) => [name, list.map((one) => one instanceof Error)]));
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
    const name = path.replace('/api/admin/', '').replace('recovery/', '');
    if (lost[name]?.shift()) throw new TypeError('Failed to fetch');
    // 番号の外れたアカウントの一覧は、答えを用意していなければ、空。
    const next = left[name]?.shift() ?? (name === 'numbers/detached' ? { detached: [], total: 0 } : undefined);
    assert.ok(next !== undefined, `答えを用意していない道：${path}`);
    return next.error === undefined ? reply(200, next) : reply(next.status, { error: next.error });
  };
  const buffer = new Uint8Array([1, 2]).buffer;
  const get = async ({ signal }) => {
    if (unanswered-- > 0) await new Promise((_, stop) => signal.addEventListener('abort', () => stop(signal.reason)));
    return { rawId: buffer, response: { clientDataJSON: buffer, authenticatorData: buffer, signature: buffer } };
  };
  const navigator = { credentials: { get } };
  const document = {
    addEventListener: (event, handler, { signal, ...how }) => {
      if (signal.aborted) return;
      const waiting = { event, handler, how };
      seen.listeners.push(waiting);
      signal.addEventListener('abort', () => void seen.listeners.splice(seen.listeners.indexOf(waiting), 1));
    },
  };
  const console = { log: (line) => void seen.lines.push(line), error: (line) => void (seen.lines.push(line), seen.errors.push(line)) };
  const location = { assign: (to) => void seen.moved.push(to) };
  const prompt = (message, first) => (seen.prompts.push(message), seen.firsts.push(first), typed.length === 0 ? null : typed.shift());
  const confirm = (message) => (seen.confirms.push(message), agreed.length === 0 ? false : agreed.shift());
  /** 文を、同じページに、貼る。 */
  const paste = async () => {
    new Function('navigator', 'location', 'document', 'console', 'fetch', 'prompt', 'confirm', 'isSecureContext', 'PublicKeyCredential', SOURCE)(navigator, location, document, console, fetch, prompt, confirm, true, class {});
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
  const admin = () => seen.calls.filter(([route]) => !/session|passkey|login/.test(route)).map(([route, body]) => [route.replace('POST /api/admin/', ''), body]);
  return { seen, paste, press, admin };
}

test('貼る → 押す → 管理の確かめ → することを聞く。番号を入れないで終われば、管理の操作の道は、呼ばない', async () => {
  const { seen, admin } = await run();
  assert.deepEqual(seen.calls.map(([route]) => route), ['GET /api/session', 'POST /api/admin/passkey/challenge', 'POST /api/admin/passkey/verify']);
  assert.deepEqual(admin(), []);
  assert.equal(seen.prompts.length, 1);
  for (const label of ['1：見る', '2：巻き戻す前の、支度', '3：当て直す', '4：写しから戻す', '5：違いを見て、直す', '6：今すぐ、写しを取る', '7：1人の、サーバーの写しを見る', '8：1人の写しを、前の時点に戻す', '9：1人の、同期の止めを外す', '10：1人の写しを、消す予約を置く']) assert.ok(seen.prompts[0].includes(label), label);
  assert.deepEqual([seen.listeners, seen.errors], [[], []]);
});

test('無い番号では、何も呼ばずに、もう1度、聞く。全角の数字も、読む', async () => {
  const { seen, press, admin } = await run({ typed: ['99', '１'], answers: { look: [LOOK] } });
  assert.deepEqual(seen.errors, ['その番号は、ありません。']);
  await press();
  assert.deepEqual(admin(), [['recovery/look', {}]]);
});

test('同じページに、もう1度貼ると、前に貼った分は、もう待たない（1回押して、聞かれるのは、1回）', async () => {
  const { seen, paste, press } = await run({ typed: ['99'] });
  assert.deepEqual([seen.listeners.length, seen.prompts.length], [1, 1]);
  await paste();
  assert.equal(seen.listeners.length, 1);
  await press();
  assert.deepEqual([seen.listeners.length, seen.prompts.length], [0, 2]);
});

test('端末の答えを待っているあいだに、もう1度貼ると、前の待ちを、黙ってやめる。貼り直したほうは、進む', async () => {
  const { seen, paste, press } = await run({ unanswered: 1 });
  assert.deepEqual([seen.listeners.length, seen.prompts.length], [0, 0]);
  await paste();
  assert.deepEqual([seen.listeners.length, seen.errors], [1, []]);
  await press();
  assert.deepEqual([seen.prompts.length, seen.errors], [1, []]);
});

test('見る：止めているか・戻ったままか・これまでの復元・写しの一覧（選べるか）・行の数を、読める言葉で出す', async () => {
  const restores = [{ to: T, at: T + 5 * HOUR, opened: true }];
  const backups = [backup(T + 2 * HOUR, { byHand: true }), backup(T + HOUR, { discarded: true }), backup(T, { usable: false, whole: false, tables: [] })];
  const { seen } = await run({ typed: ['1'], answers: { look: [{ ...LOOK, restores, backups }] } });
  assert.deepEqual(seen.lines.slice(1), [
    'サイト：HALT で、止めています',
    '共有のデータ：戻ったままでは、ありません。',
    `共有のデータの印：${when(T)}（時刻で動く処理が、1時間ごとに進めます。2時間より古ければ、動いていません）`,
    '今の行の数：アカウント 4・操作の履歴 2',
    `これまでの復元：${when(T)} の様子へ、${when(T + 5 * HOUR)} に戻した（開けたあと）`,
    `写し 1：${when(T + 2 * HOUR)}（手で取った）選べる。アカウント 3`,
    `写し 2：${when(T + HOUR)}（週ごと）選べない（前の復元で、捨てた期間）。アカウント 3`,
    `写し 3：${when(T)}（週ごと）選べない（古いか、壊れている）。`,
    'Discord の番号が、外れたままのアカウント：0',
    '続けるときは、ページのどこかを、1回、押してください。',
  ]);
});

test('見る：戻ったまま・中身が無い・写しが無い・遅れているときは、目立つ形（error）で出す。違いは、数と、相手の番号', async () => {
  const back = await run({ typed: ['1'], answers: { look: [{ ...LOOK, halted: false, standing: 'back', late: true, differences: { ...SAME, members: { ...NONE, gone: [{ accountId: 'acc-7', discordId: '77' }], goneTotal: 2 }, invitations: { ...NONE, back: [{ accountId: null, discordId: '88' }], backTotal: 1 }, records: { ...NONE, gone: [{ accountId: 'acc-7', discordId: '77', recordId: 'rec-1' }, { accountId: null, discordId: null, recordId: 'rec-2', run: 'run-2' }], goneTotal: 2 }, hidden: { ...NONE, back: [{ accountId: null, discordId: null, recordId: 'rec-2' }], backTotal: 1 }, links: { ...NONE, gone: [{ accountId: 'acc-7', discordId: '77', runnerId: 'run-p' }], goneTotal: 1 }, numbers: { changed: [{ accountId: 'acc-7', before: '77', now: null }, { accountId: 'acc-6', before: null, now: '66' }], total: 3 }, logGone: 3 } }] } });
  assert.deepEqual(back.seen.errors, [`共有のデータ：前の時点（${when(T)} から1時間のあいだの、どこか）に、戻ったままです。まだ、当て直していません。`, '写し：1週間より前のものしか、ありません（取れていません）。']);
  for (const line of ['サイト：HALT では、止めていません', '- 入室の許可：無くなった 2［acc-7 / Discord 77、ほか］・戻ってきた 0', '- 通す人の控え：無くなった 0・戻ってきた 1［— / Discord 88］', '- 公開の記録：無くなった 2［記録 rec-1：acc-7 / Discord 77、記録 rec-2（speedrun.com の run-2）：— / Discord —］・戻ってきた 0', '- 隠してある、公開の記録：前は隠れていて、今は見える 0・前は見えていて、今は隠れている 1［記録 rec-2：— / Discord —］', '- speedrun.com の走者の結び付き：無くなった 1［走者 run-p：acc-7 / Discord 77］・戻ってきた 0', '- Discord の番号：変わったアカウント 3［acc-7：前 77・今 —（外れている）、acc-6：前 —（外れていた）・今 66、ほか］', '- 操作の履歴：無くなった行 3']) assert.ok(back.seen.lines.includes(line), line);
  // 前の版のサーバーの答え（結び付きの違いが、無い）でも、ほかは、そのまま出る。
  const { links: _links, ...before } = SAME;
  const older = await run({ typed: ['1'], answers: { look: [{ ...LOOK, standing: 'back', differences: before }] } });
  assert.ok(older.seen.lines.includes('- 操作の履歴：無くなった行 0'));
  assert.ok(!older.seen.lines.some((line) => line.includes('結び付き')));
  // 進んでいない印は、出さない（動いているように、見せない）。
  assert.ok(!back.seen.lines.some((line) => line.startsWith('共有のデータの印')));
  const lost = await run({ typed: ['1'], answers: { look: [{ ...LOOK, standing: 'lost', pulseAt: null, backups: [] }] } });
  assert.deepEqual(lost.seen.errors, ['共有のデータ：中身が、ありません（空か、古すぎる時点に戻っています）。写しから戻します。', '写し：1つも、ありません。']);
});

test('支度：端末の時計の時刻を読んで送り、できたら、命令に使う数字（1970 年からの秒）を、1行で出す', async () => {
  const at = new Date(2026, 11, 20, 9, 5).getTime();
  for (const typed of ['2026-12-20 09:05', ' ２０２６/12/20　9:05 ', '2026-12-20T09:05']) {
    const { seen, admin } = await run({ typed: ['2', typed], answers: { prepare: [{ prepared: { noted: true, before: at + 1 } }] } });
    assert.deepEqual(admin(), [['recovery/prepare', { to: at }]], typed);
    assert.ok(seen.lines.includes(String(at / 1000)), typed);
    assert.deepEqual(seen.errors, []);
  }
  for (const typed of ['', 'きのう', '2026-02-30 09:05', '2026-12-20', '2026-12-20 25:00', '12/20 09:05']) {
    const { seen, admin } = await run({ typed: ['2', typed] });
    assert.deepEqual([admin(), seen.errors.length], [[], 1], typed);
  }
});

test('支度：そろわなければ、訳を出して聞き、それでも、と言われたときだけ、命令に使う数字を出す。止めていない・断られたときは、出さない', async () => {
  for (const [prepared, words] of [
    [{ noted: false, before: 5 }, ['切った人の記録に、足せませんでした']],
    [{ noted: true, before: null }, ['今の様子を、写せませんでした']],
    [{ noted: false, before: null }, ['足せませんでした', '写せませんでした']],
    [null, ['サイトが、止まっていません']],
    [{ refused: 'back' }, ['先に「当て直す」']],
    [{ refused: 'time' }, ['古すぎます']],
  ]) {
    const { seen } = await run({ typed: ['2', '2026-12-20 09:05'], answers: { prepare: [{ prepared }] } });
    assert.equal(seen.errors.length, words.length);
    words.forEach((word, i) => assert.ok(seen.errors[i].includes(word), word));
    assert.ok(!seen.lines.some((line) => /^\d+$/.test(line)));
    const asked = prepared !== null && 'noted' in prepared;
    assert.equal(seen.confirms.length, asked ? 1 : 0);
    const went = await run({ typed: ['2', '2026-12-20 09:05'], agreed: [true], answers: { prepare: [{ prepared }] } });
    assert.equal(went.seen.lines.some((line) => /^\d+$/.test(line)), asked);
  }
});

test('当て直す：聞いてから送り、変わった数と、入り直すことを出す。足し直せないと断られたら、訳を出して、それでも進むかを、もう1度聞く', async () => {
  const applied = { records: 9, changed: CHANGED, returned: 2, requests: 3 };
  const plain = await run({ typed: ['3'], agreed: [true], answers: { apply: [{ applied }] } });
  assert.deepEqual(plain.admin(), [['recovery/apply', { anyway: false }]]);
  assert.ok(plain.seen.lines.includes('記録 9 件を、当て直しました。変わった数：入室の取り消し 1・利用の停止 2・退会の予約 3・退会の取り消し 4・消し始めた人 5・Discord の番号を外したアカウント 14'));
  assert.ok(plain.seen.lines.includes('公開の記録の、変わった数：取り下げ 6・取り下げの取り消し 7・消した記録 8・隠した記録 9・範囲を狭めた記録 10・直す前の中身に戻ったので隠した記録 11・退会で消した名前 12・直す前の名前に戻ったので隠した記録 13・speedrun.com の走者の結び付き（そのために隠した記録も、数える） 31'));
  assert.ok(plain.seen.lines.some((line) => line.includes('足し直しました：2 人')));
  assert.ok(plain.seen.lines.some((line) => line.startsWith('記録の申請を、入れ直しました：3 件')));
  assert.ok(plain.seen.lines.some((line) => line.startsWith('全員のログインが、切れました。')));
  const refused = { applied: { refused: 'no-copy' } };
  const went = await run({ typed: ['3'], agreed: [true, true], answers: { apply: [refused, { applied: { ...applied, returned: null, requests: null } }] } });
  assert.deepEqual(went.admin(), [['recovery/apply', { anyway: false }], ['recovery/apply', { anyway: true }]]);
  assert.ok(!went.seen.lines.some((line) => /足し直しました|入れ直しました/.test(line)));
  const stopped = await run({ typed: ['3'], agreed: [true, false], answers: { apply: [refused] } });
  assert.deepEqual([stopped.admin().length, stopped.seen.errors.length], [1, 1]);
  // 進める前に、何が戻らないかを見せる。
  assert.ok(stopped.seen.confirms[1].includes('記録の申請は、全部、無くなり'));
  assert.deepEqual((await run({ typed: ['3'], agreed: [false] })).admin(), []);
  for (const answer of [null, { refused: 'lost' }, { refused: 'discarded' }]) {
    const { seen, admin } = await run({ typed: ['3'], agreed: [true, true], answers: { apply: [{ applied: answer }] } });
    assert.deepEqual([admin().length, seen.confirms.length, seen.errors.length], [1, 1, 1]);
  }
});

test('写しから戻す：選べる写しだけを、見せる。前に「見る」で出した番号のまま。聞いてから、送る。選べない番号・やめたときは、何も送らない', async () => {
  const backups = [backup(T + 2 * HOUR, { discarded: true }), backup(T + HOUR), backup(T, { usable: false })];
  const restored = { takenAt: T + HOUR, at: T + 9 * HOUR, applied: { records: 0, changed: CHANGED, returned: null, requests: null }, leftOut: [], peopleFrom: null, prepared: null };
  const { seen, press, admin } = await run({ typed: ['1', '4', '2'], agreed: [true], answers: { look: [{ ...LOOK, backups }], restore: [{ restored }] } });
  await press();
  assert.deepEqual(admin(), [['recovery/look', {}], ['recovery/restore', { takenAt: T + HOUR, anyway: false }]]);
  assert.equal(seen.prompts[2], `どの写しに、戻しますか。番号を入れてください。\n2：${when(T + HOUR)}\n`);
  assert.ok(seen.confirms[0].startsWith(`${when(T + HOUR)} の写しに、戻します。`));
  assert.ok(seen.lines.includes(`${when(T + HOUR)} の写しから、戻しました。`));
  assert.deepEqual(seen.errors, []);
  for (const typed of ['1', '3', '4', '0', 'x', '']) {
    const wrong = await run({ typed: ['4', typed], agreed: [true], answers: { look: [{ ...LOOK, backups }] } });
    assert.deepEqual([wrong.admin().length, wrong.seen.confirms.length], [1, 0], typed);
  }
  const no = await run({ typed: ['4', '2'], agreed: [false], answers: { look: [{ ...LOOK, backups }] } });
  assert.equal(no.admin().length, 1);
  // 支度が、そろわなければ、聞いてから、それでも、で送る。戻せなかった表は、目立つ形で出す。
  const anyway = await run({ typed: ['4', '2'], agreed: [true, true], answers: { look: [{ ...LOOK, backups }], restore: [{ restored: { refused: 'unready' } }, { restored: { ...restored, leftOut: ['later_table'] } }] } });
  assert.deepEqual(anyway.admin().slice(1).map(([, body]) => body.anyway), [false, true]);
  assert.ok(anyway.seen.errors[0].includes('later_table'));
  for (const answer of [null, { refused: 'gone' }, { refused: 'unusable' }, { refused: 'discarded' }]) {
    const failed = await run({ typed: ['4', '2'], agreed: [true, true], answers: { look: [{ ...LOOK, backups }], restore: [{ restored: answer }] } });
    assert.deepEqual([failed.admin().length, failed.seen.confirms.length, failed.seen.errors.length], [2, 1, 1]);
  }
});

test('違いを見て、直す：入室の許可が無くなった人・停止が戻った人・退会の予約が戻った人・控えが無くなった人を、1人ずつ聞いて、送る。戻ったままなら、しない', async () => {
  const differences = { ...SAME, members: { ...NONE, gone: [{ accountId: 'acc-7', discordId: '77' }, { accountId: 'acc-8', discordId: '78' }], goneTotal: 2 }, suspensions: { ...NONE, back: [{ accountId: null, discordId: '88' }], backTotal: 1 }, withdrawals: { gone: [{ accountId: 'acc-5', discordId: '75' }], goneTotal: 1, back: [{ accountId: 'acc-9', discordId: '79' }], backTotal: 1 }, invitations: { gone: [{ accountId: null, discordId: '90' }], goneTotal: 1, back: [{ accountId: null, discordId: '91' }], backTotal: 1 } };
  const { seen, admin } = await run({ typed: ['5'], agreed: [true, false, true, true, true], answers: { look: [{ ...LOOK, differences }], 'applications/grant': [{ granted: true }], 'suspensions/remove': [{ lifted: false }], 'withdrawals/cancel': [{ cancelled: true }], 'invitations/add': [{ added: true }] } });
  assert.deepEqual(admin().slice(1), [['applications/grant', { accountId: 'acc-7' }], ['suspensions/remove', { discordId: '88' }], ['withdrawals/cancel', { accountId: 'acc-9' }], ['invitations/add', { discordId: '90' }]]);
  assert.ok(seen.lines.includes('5 件のうち、3 件を、直しました。'));
  assert.equal(seen.errors.length, 1);
  // アカウントごと、いなくなった人は、通せないので、聞かない。
  const left = { ...SAME, accounts: { ...NONE, gone: [{ accountId: 'acc-7', discordId: '77' }], goneTotal: 1 }, members: { ...NONE, gone: [{ accountId: 'acc-7', discordId: '77' }], goneTotal: 1 } };
  for (const look of [{ ...LOOK, standing: 'back', differences }, { ...LOOK, differences: left }, { ...LOOK, differences: SAME }, LOOK]) assert.equal((await run({ typed: ['5'], agreed: [true, true, true], answers: { look: [look] } })).seen.confirms.length, 0);
  // 聞くことが無いとき：違いの中だけの話だと、言う（直すことが無い、とは言わない）。
  const none = await run({ typed: ['5'], answers: { look: [{ ...LOOK, differences: SAME }] } });
  const said = none.seen.lines.find((line) => line.includes('ここで直せるものが、ありません'));
  assert.ok(said.startsWith('上の「違い」の中には、') && said.includes(`${when(T)} の写しより後に変えた分は、元に戻っていても、「違い」に出ません`), said);
  assert.ok(!none.seen.lines.some((line) => line.includes('直すことは、ありません')));
});

test('違いを見て、直す：番号の外れたアカウントは、先に。戻す前に付いていた番号が分かれば、それでよいかを、分からなければ、番号を聞く。付かなければ、訳を出して、次へ', async () => {
  const restores = [{ to: T, at: T + 5 * HOUR, opened: false }];
  const aki = { id: 'r', name: { ja: '亜紀', romaji: 'Aki' } };
  const detached = { detached: [off('acc-1', aki), off('acc-2'), off('acc-3'), off('acc-4'), off('acc-5')], total: 5 };
  const differences = { ...SAME, numbers: { changed: [{ accountId: 'acc-1', before: '100000000000000001', now: null }, { accountId: 'acc-2', before: '100000000000000002', now: null }, { accountId: 'acc-9', before: null, now: '100000000000000009' }], total: 3 }, members: { ...NONE, gone: [{ accountId: 'acc-1', discordId: null }], goneTotal: 1 } };
  const answers = {
    look: [{ ...LOOK, restores, differences }], 'numbers/detached': [detached],
    'numbers/attach': [{ attached: { at: T, withdrawing: null } }, { attached: { at: T, withdrawing: { requestedAt: T, dueAt: T + HOUR } } }, { refused: 'suspended' }],
    'applications/grant': [{ granted: true }],
  };
  const { seen, admin } = await run({ typed: ['5', '１00000000000000003 ', '100000000000000004', ''], agreed: [true, false, true], answers });
  assert.deepEqual(admin().slice(1), [
    [DETACHED, undefined],
    ['numbers/attach', { accountId: 'acc-1', discordId: '100000000000000001' }],
    ['numbers/attach', { accountId: 'acc-3', discordId: '100000000000000003' }],
    ['numbers/attach', { accountId: 'acc-4', discordId: '100000000000000004' }],
    ['applications/grant', { accountId: 'acc-1' }],
  ]);
  assert.ok(seen.lines.some((line) => line.startsWith(`Discord の番号が、外れたままのアカウント：5［acc-1（亜紀 / Aki）、${when(T)}／acc-2（走者の名前は、まだ、ありません）、`)));
  assert.ok(seen.confirms[0].includes('acc-1（亜紀 / Aki）') && seen.confirms[0].includes('100000000000000001'));
  assert.ok(seen.prompts[1].includes('acc-3') && seen.prompts[1].includes(when(T)));
  assert.deepEqual(seen.errors, [`アカウント acc-3 には、退会の予約があります（${when(T + HOUR)} に消えます）。本人に、聞きます。`, '番号を、付けていません：その番号は、利用を止めています（外したときの、前の番号のことがあります）。アカウント acc-4']);
  assert.ok(seen.lines.includes('番号の外れたアカウント 5 のうち、2 に、付けました。'));
  assert.ok(seen.lines.includes('1 件のうち、1 件を、直しました。'));
  // 比べる写しが無くても、番号は、聞ける。形の違う番号は、送らない。
  const bare = await run({ typed: ['5', '12', '100000000000000002'], answers: { look: [{ ...LOOK, restores }], 'numbers/detached': [{ detached: [off('acc-1'), off('acc-2')], total: 300 }], 'numbers/attach': [{ refused: 'later' }] } });
  assert.deepEqual(bare.admin().slice(2), [['numbers/attach', { accountId: 'acc-2', discordId: '100000000000000002' }]]);
  assert.deepEqual(bare.seen.errors.slice(1).map((line) => line.split('。')[0]), ['番号の形では、ありません', '番号を、付けていません：断られました（later）', '比べる写しが無いので、番号のほかは、1人ずつは、聞けません']);
  assert.ok(bare.seen.lines.some((line) => line.endsWith('／ほか］')));
  // 道が通らなければ、そこで、やめる。一覧を読めなければ、訳を出して、ほかの違いへ進む。
  const cut = await run({ typed: ['5', '100000000000000001', '100000000000000002'], answers: { ...answers, 'numbers/attach': [{ status: 403, error: 'passkey-needed' }] }, agreed: [true] });
  assert.deepEqual([cut.admin().length, cut.seen.errors.length], [3, 1]);
  const unread = await run({ typed: ['5'], agreed: [true], answers: { ...answers, 'numbers/detached': [{ status: 500, error: 'failed' }] } });
  assert.ok(unread.seen.errors[0].startsWith('Discord の番号が外れたアカウントを、読めませんでした（failed）'));
  assert.deepEqual(unread.admin().slice(2), [['applications/grant', { accountId: 'acc-1' }]]);
  // 戻ったままのあいだ・戻したことが無いときは、読まない。
  for (const look of [{ ...LOOK, standing: 'back', restores }, LOOK]) assert.ok(!(await run({ typed: ['1'], answers: { look: [look] } })).admin().some(([route]) => route === DETACHED));
});

test('戻す前の写しが無ければ、直すことが無いとは言わない（見る・直すの、どちらも）。戻したことが無いとき・開けたあとに見るだけのときは、何も言わない', async () => {
  const restored = (opened) => [{ to: T, at: T + 5 * HOUR, opened }];
  const errorsOf = async (typed, look) => (await run({ typed: [typed], answers: { look: [{ ...LOOK, ...look }] } })).seen.errors.map((line) => line.split('。')[0]);
  // 戻したあとは、番号の外れたアカウントも読む。
  const [SEEN, MEND] = ['違い：戻す前の写しが、ありません（支度をせずに巻き戻したとき・写せないまま進めたとき・データベースを作り直したとき）', '比べる写しが無いので、番号のほかは、1人ずつは、聞けません'];
  assert.deepEqual(await errorsOf('1', { restores: restored(false) }), [SEEN]);
  assert.deepEqual((await errorsOf('1', { standing: 'back' })).slice(1), [SEEN]);
  assert.equal((await errorsOf('1', { standing: 'lost', restores: restored(false) })).includes(SEEN), false);
  assert.deepEqual(await errorsOf('5', { restores: restored(false) }), [SEEN, MEND]);
  assert.deepEqual(await errorsOf('5', { restores: restored(true) }), [MEND]);
  for (const look of [{ restores: restored(true) }, {}]) assert.deepEqual(await errorsOf('1', look), []);
  const never = await run({ typed: ['5'], answers: { look: [LOOK] } });
  assert.deepEqual([never.seen.errors, never.seen.lines.includes('戻したことが、ありません。比べるものは、ありません。')], [[], true]);
});

// 7〜10：利用者1人の、サーバーの写し（DK-0094）。
const LOOKED = 'sync/copy/look';
const COPY = {
  shape: { whole: true, kinds: { route: { live: 2, gone: 1, odd: 0 }, run: { live: 40, gone: 0, odd: 3 }, later: { live: 1, gone: 0, odd: 1 } }, bytes: 12_345, stray: 0, changedAt: T },
  devices: 2, erasing: null, heldSince: null, erasedAt: null, broken: false, last: null, restores: [], since: T - 5 * HOUR,
};
const rewound = (at, rest = {}) => ({ at, to: T - HOUR, outcome: 'landed', openedAt: null, undoable: true, ...rest });
const at = new Date(2026, 11, 20, 9, 5).getTime();

test('1人の写しを見る：数・最後に受けた時刻・端末の数・これまでの復元・戻せる範囲。知らない種類は、名前のまま。相手は、次も、はじめから入る', async () => {
  const restores = [rewound(T + 2 * HOUR), rewound(T + HOUR, { outcome: 'broken', openedAt: T + 90_000, undoable: false }), rewound(T, { outcome: null })];
  const { seen, press, admin } = await run({ typed: ['7', ' acc-5 ', '7'], answers: { [LOOKED]: [{ copy: { ...COPY, restores } }] } });
  assert.deepEqual(admin(), [[LOOKED, { accountId: 'acc-5' }]]);
  assert.deepEqual(seen.lines.slice(1), [
    'アカウント acc-5 の、サーバーの写し（今）',
    '中身：',
    '- ルート：2（ほかに、消した印 1）',
    '- 実走の記録：40（ほかに、消した印 0）。うち 3 は、このサイトの版では、読めない形です',
    '- later：1（ほかに、消した印 0）。うち 1 は、このサイトの版では、読めない形です',
    `最後に、端末から受けた時刻：${when(T)}。大きさ：13 KB。つないだ端末：2 台`,
    '同期：止めていません。',
    `復元 1：${when(T - HOUR)} の様子へ、${when(T + 2 * HOUR)} に戻した（戻った・止めは、外していない）。戻す前へ、戻れる`,
    `復元 2：${when(T - HOUR)} の様子へ、${when(T + HOUR)} に戻した（戻った先が、壊れていた・${when(T + 90_000)} に、止めを外した）。戻す前へは、戻れない`,
    `復元 3：${when(T - HOUR)} の様子へ、${when(T)} に戻した（結果は、まだ・止めは、外していない）。戻す前へ、戻れる`,
    `戻せる範囲：${when(T - 5 * HOUR)} より後`,
    '続けるときは、ページのどこかを、1回、押してください。',
  ]);
  await press();
  assert.deepEqual(seen.firsts.slice(-2), [undefined, 'acc-5']);
  const odd = await run({ typed: ['7', 'acc-5'], answers: { [LOOKED]: [{ copy: { ...COPY, shape: { ...COPY.shape, whole: false, kinds: {}, stray: 2, changedAt: null }, erasing: { requestedAt: T, dueAt: T + HOUR }, heldSince: T, broken: true } }] } });
  assert.deepEqual(odd.seen.errors, ['この写しは、壊れています（数は、読めた分だけ）。このままでは、同期の止めを外せません。「8」で、別の時刻か、戻す前へ、戻します。', `写しを消す予約があります（${when(T + HOUR)} に消えます）。`]);
  for (const line of ['中身：空です。', `同期：${when(T)} から、止めています。`, 'この人の復元：ありません']) assert.ok(odd.seen.lines.includes(line), line);
  // どこからも読まれない行：害は無い、と言うのは、写しが壊れていないときだけ。
  const strays = (seen) => seen.lines.filter((line) => line.startsWith('どこからも'));
  assert.deepEqual(strays(odd.seen), ['どこからも読まれない行が、2 つあります（AI に伝えます）。']);
  const whole = await run({ typed: ['7', 'acc-5'], answers: { [LOOKED]: [{ copy: { ...COPY, shape: { ...COPY.shape, stray: 2 } } }] } });
  assert.deepEqual([strays(whole.seen), whole.seen.errors], [['どこからも読まれない行が、2 つあります（害は、ありません。AI に伝えます）。'], []]);
});

test('相手：Discord の番号なら、入室を許可された人の一覧から、アカウントの番号を引く。いない・読めない・入れなければ、何も送らない', async () => {
  const members = { members: [{ accountId: 'acc-1', discordId: '100000000000000001', admittedAt: 1 }, { accountId: 'acc-2', discordId: '100000000000000002', admittedAt: 1 }], total: 2 };
  const found = await run({ typed: ['7', '１00000000000000002'], answers: { members: [members], [LOOKED]: [{ copy: COPY }] } });
  assert.deepEqual(found.admin(), [['GET /api/admin/members', undefined], [LOOKED, { accountId: 'acc-2' }]]);
  const none = await run({ typed: ['7', '100000000000000009'], answers: { members: [{ ...members, total: 300 }] } });
  assert.ok(none.seen.errors[0].includes('いません（一覧に、全員は出ていません'));
  assert.equal(none.admin().length, 1);
  // 一覧を読めない訳：確かめの切れ（端末をつなぐのを待つあいだに、30 分は、すぐに過ぎる）なら、貼り直す。
  for (const [status, error, words] of [[401, 'signed-out', '貼って、入り直して'], [403, 'passkey-needed', '貼って、入り直して'], [503, 'maintenance', '止まっています'], [500, 'failed', '一覧を、読めませんでした（failed）。もう1度するか、アカウントの番号を入れます。']]) {
    const { seen, admin } = await run({ typed: ['9', '100000000000000009'], answers: { members: [{ status, error }] } });
    assert.deepEqual([admin().length, seen.errors.length, seen.errors[0].includes(words), seen.errors[0].includes('アカウントの番号')], [1, 1, true, status === 500], error);
  }
  for (const typed of ['7', '8', '9', '10']) for (const name of ['', '  ']) assert.deepEqual((await run({ typed: [typed, name] })).admin(), []);
  for (const typed of ['7', '8', '9', '10']) {
    const { seen, admin } = await run({ typed: [typed, 'acc-none'], agreed: [true], answers: { [LOOKED]: [{ copy: null }] } });
    assert.deepEqual([admin().length, seen.confirms.length, seen.errors], [1, 0, ['そのアカウントは、ありません。番号を、見直します。']]);
  }
});

test('相手を Discord の番号で入れたら、様子にも、聞くときにも、その番号を出す。次に、アカウントの番号で始めても、同じ', async () => {
  const members = { members: [{ accountId: 'acc-2', discordId: '100000000000000002', admittedAt: 1 }], total: 1 };
  const NAMED = 'アカウント acc-2（Discord の番号 100000000000000002） の';
  const held = { ...COPY, heldSince: T };
  const { seen, press } = await run({ typed: ['8', '100000000000000002', '2026-12-20 09:05', '9', 'acc-2', '10', 'acc-2', '10', 'acc-2'], answers: { members: [members], [LOOKED]: [{ copy: COPY }, { copy: held }, { copy: COPY }, { copy: { ...COPY, erasing: { requestedAt: T, dueAt: T } } }] } });
  for (let turn = 0; turn < 3; turn++) await press();
  assert.equal(seen.lines.filter((line) => line === `${NAMED}、サーバーの写し（今）`).length, 4);
  assert.deepEqual(seen.confirms.map((message) => message.includes(NAMED)), [true, true, true, true]);
  assert.ok(!(await run({ typed: ['7', 'acc-2'], answers: { [LOOKED]: [{ copy: COPY }] } })).seen.lines.some((line) => line.includes('Discord')));
});

test('1人の写しを戻す：今の様子と、戻せる範囲を見せ、時刻を聞き、何が起きるかを出してから、送る。戻したあとの数と、次の段を出す', async () => {
  const state = { ...COPY, devices: 0, heldSince: T + 9 * HOUR, last: { at: T + 9 * HOUR, outcome: 'landed' }, shape: { ...COPY.shape, kinds: { route: { live: 3, gone: 0, odd: 0 } } } };
  const done = { restored: { at: T + 9 * HOUR, outcome: 'landed', state } };
  const { seen, admin } = await run({ typed: ['8', 'acc-5', '2026-12-20 09:05'], agreed: [true], answers: { [LOOKED]: [{ copy: COPY }], 'sync/copy/restore': [done] } });
  assert.deepEqual(admin(), [[LOOKED, { accountId: 'acc-5' }], ['sync/copy/restore', { accountId: 'acc-5', to: at }]]);
  assert.ok(seen.prompts[2].includes(`戻せる範囲：${when(T - 5 * HOUR)} より後`) && !seen.prompts[2].includes('番号'));
  for (const words of [`${when(at)}の様子に`, '同期は、止まります', '全部、外れます', '端末の中の記録と、ほかの人には、触りません']) assert.ok(seen.confirms[0].includes(words), words);
  assert.ok(seen.lines.includes(`${when(at)}の様子に、戻しました。この人の同期は、止まっています。`));
  assert.ok(seen.lines.includes('- ルート：3（ほかに、消した印 0）'));
  assert.ok(seen.lines.some((line) => line.startsWith('数が、思ったとおりかを、見ます。')));
  assert.deepEqual(seen.errors, []);
  // 壊れていた・戻らなかった・断られた・アカウントが消えていた：目立つ形で出す。次の段（止めを外す）へは、導かない。
  for (const [restored, words] of [
    [{ ...done.restored, outcome: 'broken', state: { ...state, broken: true } }, 'この写しは、壊れています'],
    [{ ...done.restored, outcome: 'stayed', state: COPY }, '戻りませんでした。写しは、前のまま'],
    [{ refused: 'discarded' }, '止めを外した時より前です'],
    [{ refused: 'later' }, '断られました（later）'],
    [null, 'そのアカウントは、ありません'],
  ]) {
    const other = await run({ typed: ['8', 'acc-5', '2026-12-20 09:05'], agreed: [true], answers: { [LOOKED]: [{ copy: COPY }], 'sync/copy/restore': [{ restored }] } });
    assert.ok(other.seen.errors.some((line) => line.includes(words)), words);
    assert.ok(!other.seen.lines.some((line) => line.includes('「9」')), words);
  }
});

test('1人の写しを戻す：番号なら、その復元の、戻す前へ戻る。戻れない番号・読めない時刻・やめたときは、何も送らない', async () => {
  const copy = { ...COPY, heldSince: T, devices: 0, restores: [rewound(T + 2 * HOUR), rewound(T + HOUR, { undoable: false })] };
  const { seen, admin } = await run({ typed: ['8', 'acc-5', '１'], agreed: [true], answers: { [LOOKED]: [{ copy }], 'sync/copy/restore': [{ restored: { at: T + 3 * HOUR, outcome: 'landed', state: copy } }] } });
  assert.deepEqual(admin()[1], ['sync/copy/restore', { accountId: 'acc-5', undo: T + 2 * HOUR }]);
  assert.ok(seen.prompts[2].endsWith(`戻す前に、戻ります。\n1：${when(T + 2 * HOUR)} に戻す前\n`));
  // 戻れる番号が2つ以上なら、いちばん前の姿が、どれかも言う。
  const twice = await run({ typed: ['8', 'acc-5'], answers: { [LOOKED]: [{ copy: { ...copy, restores: [rewound(T + 2 * HOUR), rewound(T + HOUR)] } }] } });
  assert.ok(twice.seen.prompts[2].includes('（何度か戻したなら、いちばん大きい番号が、いちばん前の姿です）'));
  assert.ok(seen.confirms[0].includes(`${when(T + 2 * HOUR)} に戻す前の様子に`));
  for (const typed of ['2', '3', '0', 'きのう', '2026-02-30 09:05', '']) {
    const wrong = await run({ typed: ['8', 'acc-5', typed], agreed: [true], answers: { [LOOKED]: [{ copy }] } });
    assert.deepEqual([wrong.admin().length, wrong.seen.confirms.length, wrong.seen.errors.length], [1, 0, typed === '' ? 0 : 1], typed);
  }
  assert.equal((await run({ typed: ['8', 'acc-5', '1'], agreed: [false], answers: { [LOOKED]: [{ copy }] } })).admin().length, 1);
});

test('止めを外す：外すと戻せなくなること・端末がまだ無いことを出して、聞く。使えない写しなら、外れていない、と出す。止まっていなければ、送らない', async () => {
  const held = { ...COPY, heldSince: T, restores: [rewound(T)] };
  const ask = async (copy, answer, agreed = true) => run({ typed: ['9', 'acc-5'], agreed: [agreed], answers: { [LOOKED]: [{ copy }], 'sync/release': [answer] } });
  const done = await ask(held, { released: true });
  assert.deepEqual(done.admin()[1], ['sync/release', { accountId: 'acc-5' }]);
  assert.ok(done.seen.confirms[0].includes('もう、戻せません') && done.seen.confirms[0].includes('壊れた中身を持ったままの端末') && !done.seen.confirms[0].includes('つないだ端末が、まだ'));
  assert.ok(done.seen.lines.some((line) => line.startsWith('止めを、外しました。')));
  assert.ok((await ask({ ...held, devices: 0 }, { released: true })).seen.confirms[0].startsWith('つないだ端末が、まだ、ありません。'));
  // 復元と関わりなく、止めてあっただけのとき。
  assert.ok(!(await ask({ ...held, restores: [rewound(T, { openedAt: T })] }, { released: true })).seen.confirms[0].includes('もう、戻せません'));
  assert.ok((await ask(held, { released: false, broken: true })).seen.errors[0].includes('止めを外していません'));
  assert.ok((await ask(held, { released: false })).seen.lines.includes('もう、外れています。'));
  assert.equal((await ask(held, {}, false)).admin().length, 1);
  assert.deepEqual([(await ask(COPY, {})).admin().length, (await ask(COPY, {})).seen.confirms.length], [1, 0]);
});

test('写しを消す予約：無ければ、聞いてから置く。あれば、聞いてから取り消す。聞かれて、やめれば、送らない', async () => {
  const erasing = { requestedAt: T, dueAt: T + 9 * HOUR };
  const ask = (copy, answers, agreed = true) => run({ typed: ['10', 'acc-5'], agreed: [agreed], answers: { [LOOKED]: [{ copy }], ...answers } });
  const put = await ask(COPY, { 'sync/copy/erase': [{ erasing }] });
  assert.deepEqual(put.admin()[1], ['sync/copy/erase', { accountId: 'acc-5' }]);
  assert.ok(put.seen.confirms[0].includes('7日たつと消えて、戻せません'));
  assert.ok(put.seen.lines.includes(`予約を置きました。${when(erasing.dueAt)} に、消えます。`));
  const kept = await ask({ ...COPY, erasing }, { 'sync/copy/keep': [{ kept: true }] });
  assert.deepEqual(kept.admin()[1], ['sync/copy/keep', { accountId: 'acc-5' }]);
  assert.ok(kept.seen.lines.includes('予約を、取り消しました。'));
  for (const copy of [COPY, { ...COPY, erasing }]) assert.equal((await ask(copy, {}, false)).admin().length, 1);
});

test('今すぐ写しを取る：取った時刻か、断られた訳を出す（本文は、送らない）', async () => {
  const { seen, admin } = await run({ typed: ['6'], answers: { take: [{ taken: { takenAt: T } }] } });
  assert.deepEqual(admin(), [['recovery/take', undefined]]);
  assert.ok(seen.lines.includes(`写しを取りました（${when(T)}）。`));
  assert.ok((await run({ typed: ['6'], answers: { take: [{ taken: { refused: 'full' } }] } })).seen.errors[0].includes('いっぱい'));
});

test('道が断ったら、訳を出して、また聞ける。答えが返らなければ、済んでいることがある、と出す', async () => {
  for (const [status, error, words] of [[401, 'signed-out', '入り直して'], [403, 'passkey-needed', '入り直して'], [503, 'maintenance', '止まっています'], [500, 'failed', 'もう1度して']]) {
    const { seen } = await run({ typed: ['3'], agreed: [true], answers: { apply: [{ status, error }] } });
    assert.equal(seen.errors.length, 1);
    assert.ok(seen.errors[0].includes(words) && seen.errors[0].includes(error), error);
    assert.equal(seen.listeners.length, 1);
  }
  const { seen } = await run({ typed: ['3'], agreed: [true], answers: { apply: [new Error('lost')] } });
  assert.ok(seen.errors[0].startsWith('答えが、返りませんでした（Failed to fetch）。済んでいることが、あります。'));
  assert.equal(seen.listeners.length, 1);
});

test('ログインしていなければ、入口の鍵を聞いて、Discord へ移る。鍵が合わなければ、移らない。管理者でなければ、止まる', async () => {
  const out = await run({ session: 401, typed: [' the-key '], enter: false });
  assert.deepEqual(out.seen.calls[1], ['POST /api/login/discord', { key: 'the-key' }]);
  assert.deepEqual([out.seen.moved, out.seen.errors], [[DISCORD_URL], []]);
  assert.ok(!out.seen.lines.join().includes('the-key'));
  const bare = await run({ session: 401, typed: [''], login: { url: DISCORD_URL, keyed: false }, enter: false });
  assert.deepEqual([bare.seen.calls[1][1], bare.seen.moved], [{}, [DISCORD_URL]]);
  const wrong = await run({ session: 401, typed: ['x'], login: { url: DISCORD_URL, keyed: false }, enter: false });
  assert.deepEqual([wrong.seen.moved, wrong.seen.errors.length], [[], 1]);
  assert.deepEqual((await run({ session: 401, typed: ['x'], login: { url: 'https://discord.com.example/', keyed: true }, enter: false })).seen.moved, []);
  for (const options of [{ session: 503 }, { challenge: 403 }]) {
    const { seen } = await run({ ...options, enter: false });
    assert.deepEqual([seen.errors.length, seen.listeners.length], [1, 0]);
  }
  // ログインの道まで止まっているのは、止める値が、広すぎるとき（アカウントの替えには、導かない）。
  assert.match((await run({ session: 503, enter: false })).seen.errors[0], /HALT.*site だけに直して/);
  const denied = await run({ verify: 403 });
  assert.deepEqual([denied.seen.errors.length, denied.seen.prompts.length], [1, 0]);
});

test('呼ぶ道は、サーバーに、その方法で、ある。断りの訳は、サーバーの断りの、全部にある。読む欄の名前も、サーバーと同じ', () => {
  const called = [...CODE.matchAll(/call\('(GET|POST)', '([^']+)'/g)].map(([, method, path]) => `${method} ${path}`);
  const admin = [...CODE.matchAll(/admin\('([^']+)'/g)].map(([, path]) => `POST /api/admin/${path}`);
  assert.deepEqual([...new Set(admin)], [...['look', 'prepare', 'apply', 'restore'].map((name) => `POST /api/admin/recovery/${name}`), 'POST /api/admin/numbers/attach', 'POST /api/admin/recovery/take', ...['copy/look', 'copy/restore', 'release', 'copy/keep', 'copy/erase'].map((name) => `POST /api/admin/sync/${name}`)]);
  // 直すときに呼ぶ道は、並びに、そのまま書いてある。
  const mending = ['applications/grant', 'suspensions/remove', 'withdrawals/cancel', 'invitations/add'];
  for (const path of mending) assert.ok(CODE.includes(`'${path}'`), path);
  for (const one of [...called, ...admin, ...mending.map((path) => `POST /api/admin/${path}`)]) {
    const [method, path] = one.split(' ');
    assert.ok(API.includes(`.${method.toLowerCase()}('${path.slice('/api'.length)}',`), one);
  }
  // 断りの名前（型に書いた `refused` の字）。
  const types = ['recovery/restore.ts', 'recovery/reapply.ts', 'recovery/backups.ts'].map(server).join('\n');
  const codes = new Set([...types.matchAll(/readonly refused: ((?:'[a-z-]+'(?: \| )?)+)/g)].flatMap(([, list]) => [...list.matchAll(/'([a-z-]+)'/g)].map(([, code]) => code)));
  const explained = [...(/const REFUSED = \{([\s\S]*?)\n {2}\};/.exec(CODE)?.[1] ?? '').matchAll(/^ {4}'?([a-z-]+)'?:/gm)].map(([, code]) => code);
  assert.deepEqual([...codes].sort(), explained.sort());
  // 1人の写しを戻すときの、断りの名前と、種類の名前。
  const refusals = [/export type CopyRestoreRefused = [^;]*;/.exec(server('admin/copies.ts'))?.[0], /export type RewindRefusal = [^;]*;/.exec(server('user/rewind.ts'))?.[0]].join();
  const keysOf = (name) => [...(new RegExp(`const ${name} = \\{([\\s\\S]*?)\\};`).exec(CODE)?.[1] ?? '').matchAll(/(\w+): '/g)].map(([, key]) => key).sort();
  assert.deepEqual(keysOf('COPY_REFUSED'), [...refusals.matchAll(/'([a-z-]+)'/g)].map(([, code]) => code).sort());
  const attaching = /export type NotAttached = [^;]*;/.exec(server('admin/numbers.ts'))?.[0] ?? '';
  assert.deepEqual([...(/const ATTACH_REFUSED = \{([\s\S]*?)\};/.exec(CODE)?.[1] ?? '').matchAll(/^ {4}'?([a-z-]+)'?:/gm)].map(([, code]) => code).sort(), [...attaching.matchAll(/'([a-z-]+)'/g)].map(([, code]) => code).sort());
  const kinds = /export const SYNC_KINDS = \{([\s\S]*?)\n\} as const/.exec(readFileSync(new URL('../../packages/sync/src/kinds.ts', import.meta.url), 'utf8'))?.[1] ?? '';
  assert.deepEqual(keysOf('KINDS'), [...kinds.matchAll(/^ {2}(\w+): /gm)].map(([, name]) => name).sort());
  // 行の数を出す表の名前は、サーバーが、写しに入れる表（版の表のほか）。
  const tables = [...(/const TABLES = \{([^}]*)\}/.exec(CODE)?.[1] ?? '').matchAll(/(\w+):/g)].map(([, name]) => name);
  const taken = [...(/SHARED_TABLES[^=]*= \{([\s\S]*?)\n\}/.exec(server('shared/db.ts'))?.[1] ?? '').matchAll(/^ {2}(\w+): 'take'/gm)].map(([, name]) => name);
  assert.deepEqual(tables.sort(), taken.filter((name) => name !== 'schema_versions').sort());
});

test('文が送る先は、開いているサイトの /api/ の道だけ。移る先は、Discord だけ', () => {
  assert.equal(CODE.match(/\bfetch\(/g)?.length, 1);
  assert.match(CODE, /const res = await fetch\(path, sent\);/);
  for (const [, inside] of CODE.matchAll(/\bcall\(([^)]*)/g)) assert.ok(inside === 'method, path, body' || /^'(GET|POST)', ['`]\/api\//.test(inside), inside);
  assert.deepEqual(CODE.match(/https?:[^'`\s]*/g), ['https://discord.com']);
  assert.equal(CODE.match(/location\.assign\(/g)?.length, 1);
  assert.doesNotMatch(CODE, /XMLHttpRequest|sendBeacon|WebSocket|EventSource|import\s*\(|\bsrc\b|\.href|\.cookie|localStorage|sessionStorage|\bopen\(|credentials\.create/);
});
