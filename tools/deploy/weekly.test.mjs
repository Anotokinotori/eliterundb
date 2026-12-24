// 毎週の実行（weekly.mjs と .github/workflows/weekly.yml。DK-0123）の試験。GitHub は、作り物。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { HOSTING_ACCOUNT } from '../../packages/domain/src/neighbor.ts';
import { itemsOf, JOBS, main, QUIET_MS, titleOf, toldIn, WORKFLOW } from './weekly.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DAY = 86_400_000;
const START = Date.parse('2027-01-07T21:23:00Z');

/** ふつうに済んだ週の、ジョブの答え。`pictures`・`mapdata`：違う所（result のほかは、outputs に入る）。 */
const needsOf = ({ pictures = {}, mapdata = {}, plan = {} } = {}) => {
  const job = (outputs, { result = 'success', ...over }) => ({ result, outputs: { ...outputs, ...over } });
  return {
    plan: job({ ready: 'true' }, plan),
    pictures: job({ key: 'ok', state: 'same', failed: '0', failed_mark: '' }, pictures),
    mapdata: job({ key: 'ok', state: 'same', failed: '0', failed_mark: '', waiting: '0', waiting_mark: '', news: '0' }, mapdata),
  };
};
const texts = (over) => itemsOf(needsOf(over)).map((item) => (item.always ? `！${item.text}` : item.text));

test('知らせることの一覧：何も無い週は、空。1つずつの訳', () => {
  assert.deepEqual(texts(), []);
  assert.deepEqual(texts({ pictures: { state: 'changed' }, mapdata: { state: 'changed' } }), []);
  const cases = [
    [{ pictures: { state: 'held', failed: '', failed_mark: '' } }, ['絵：保留のまま']],
    [{ mapdata: { state: 'stopped' } }, ['地図：止めたまま']],
    [{ pictures: { failed: '3', failed_mark: 'a1b2c3' } }, ['絵：取れないもの 3 #a1b2c3']],
    [{ mapdata: { state: 'changed', failed: '1', failed_mark: 'a1b2c3', waiting: '2', waiting_mark: 'ffffff', news: '4' } }, ['！地図：新しいこと 4', '地図：取れないもの 1 #a1b2c3', '地図：片付けを待つもの 2 #ffffff']],
    [{ mapdata: { waiting: '1', waiting_mark: 'ffffff' } }, ['地図：片付けを待つもの 1 #ffffff']],
    [{ pictures: { result: 'cancelled' } }, ['！絵：途中で切れた']],
    [{ pictures: { key: 'soon' } }, ['鍵：期限が近い']],
    [{ pictures: { key: 'soon' }, mapdata: { key: 'soon', state: 'held' } }, ['鍵：期限が近い', '地図：保留のまま']],
    // 落ちたジョブは、自分の赤で知らせる。もう片方の知らせは、出る。
    [{ pictures: { result: 'failure', key: 'soon' }, mapdata: { news: '1' } }, ['！地図：新しいこと 1']],
    // 載せ終えたあとで落ちた・切れた週も、「新しいこと」は、出る（置き場所の記録は、もう進んでいるので、次の週には出ない）。続いていることは、次の週に出る。
    [{ mapdata: { result: 'failure', state: 'changed', failed: '1', failed_mark: 'a1b2c3', news: '2' } }, ['！地図：新しいこと 2']],
    [{ mapdata: { result: 'cancelled', state: 'changed', waiting: '1', waiting_mark: 'ffffff', news: '2' } }, ['！地図：途中で切れた', '！地図：新しいこと 2']],
    // 作り終える前に落ちた・切れた（答えが、まだ無い）。
    [{ mapdata: { result: 'failure', state: '', failed: '', waiting: '', news: '' } }, []],
    [{ mapdata: { result: 'cancelled', state: undefined, failed: undefined, waiting: undefined, news: undefined } }, ['！地図：途中で切れた']],
    // 始めてよいかのジョブが、落ちた・まだ始めないと決めた・時間で切れた・読めない。
    [{ plan: { result: 'failure', ready: '' }, pictures: { result: 'skipped' }, mapdata: { result: 'skipped' } }, []],
    [{ plan: { ready: 'false' }, pictures: { result: 'skipped' }, mapdata: { result: 'skipped' } }, []],
    [{ plan: { result: 'cancelled', ready: '' }, pictures: { result: 'skipped' }, mapdata: { result: 'skipped' } }, ['！始めてよいか：途中で切れた']],
    [{ plan: { result: 'cancelled', ready: 'false' }, pictures: { result: 'skipped' }, mapdata: { result: 'skipped' } }, ['！始めてよいか：途中で切れた']],
    [{ plan: { ready: '' }, pictures: { result: 'skipped' }, mapdata: { result: 'skipped' } }, ['！始めてよいか：結果が読めない']],
    [{ plan: { result: 'skipped' }, pictures: { result: 'skipped' }, mapdata: { result: 'skipped' } }, ['！始めてよいか：結果が読めない']],
  ];
  for (const [over, want] of cases) assert.deepEqual(texts(over), want, JSON.stringify(over));
});

test('答えの形が違えば、「結果が読めない」（どの欄でも、黙って通さない）。外から来た字は、知らせに混ざらない', () => {
  const odd = ['', undefined, '-1', '1.5', '1e3', ' 1', 'x', '1234567', '1\n2'];
  const bad = [];
  for (const failed of odd) bad.push({ pictures: { failed } });
  for (const field of ['failed', 'waiting', 'news']) for (const value of odd) bad.push({ mapdata: { [field]: value } });
  for (const mark of ['a1b2c', 'A1B2C3', 'a1b2c3｜知らせ', 'zzzzzz']) bad.push({ pictures: { failed: '1', failed_mark: mark } }, { mapdata: { waiting: '1', waiting_mark: mark } });
  for (const state of ['', undefined, 'false', 'done', 'toString']) bad.push({ pictures: { state } });
  for (const key of ['', undefined, 'late']) bad.push({ pictures: { key } });
  for (const result of ['skipped', '', undefined, 'neutral']) bad.push({ pictures: { result: result ?? null } });
  for (const over of bad) assert.deepEqual(texts(over), [`！${'pictures' in over ? '絵' : '地図'}：結果が読めない`], JSON.stringify(over));
  assert.deepEqual(itemsOf({ plan: { result: 'success', outputs: { ready: 'true' } } }).map((item) => item.text), ['絵：結果が読めない', '地図：結果が読めない']);
  for (const none of [{}, null]) assert.deepEqual(itemsOf(none).map((item) => item.text), ['始めてよいか：結果が読めない']);
  // 落ちたジョブの「新しいこと」が、決めた形でなければ、足さない（ジョブは、もう赤い）。
  for (const news of odd) assert.deepEqual(texts({ mapdata: { result: 'failure', news } }), [], String(news));
});

test('知らせのジョブの名前と、そこから読む、知らせたこと', () => {
  const all = ['絵：取れないもの 3 #a1b2c3', '地図：止めたまま'];
  assert.equal(titleOf(all), '知らせ｜絵：取れないもの 3 #a1b2c3｜地図：止めたまま');
  assert.deepEqual(toldIn(titleOf(all)), all);
  for (const name of ['絵を、作って載せる', '知らせることを、まとめる（鍵なし）', '知らせること｜絵：保留のまま', '知らせ', '', undefined, null, 5]) assert.deepEqual(toldIn(name), []);
});

/**
 * 作り物の GitHub。`runs`：前の実行（{ id, at, names, branch, conclusion }）。`fail`：道に当たる要求を、差し替える。
 */
function github(runs, fail = () => null) {
  const asked = [];
  const fetchFn = async (url, init) => {
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.headers.authorization, 'Bearer t');
    assert.equal(init.redirect, 'error');
    const { pathname, searchParams } = new URL(url);
    asked.push(pathname);
    const swapped = fail(pathname);
    if (swapped === 'down') throw new TypeError('fetch failed');
    if (swapped) return swapped;
    if (pathname === `/repos/o/r/actions/workflows/${WORKFLOW}/runs`) {
      assert.equal(searchParams.get('branch'), 'main');
      const from = Date.parse(searchParams.get('created').replace('>=', ''));
      const listed = runs.filter((run) => run.at >= from).toSorted((a, b) => b.at - a.at).slice(0, Number(searchParams.get('per_page')));
      return Response.json({ total_count: listed.length, workflow_runs: listed.map(({ id, at, branch = 'main' }) => ({ id, head_branch: branch, created_at: new Date(at).toISOString() })) });
    }
    const id = /^\/repos\/o\/r\/actions\/runs\/(\d+)\/jobs$/.exec(pathname)?.[1];
    const run = runs.find((one) => String(one.id) === id);
    assert.ok(run, pathname);
    assert.equal(searchParams.get('filter'), 'all');
    return Response.json({ jobs: [{ name: '始めてよいか（鍵なし）', conclusion: 'success' }, ...run.names.map((name) => ({ name, conclusion: run.conclusion ?? 'failure' }))] });
  };
  return { fetchFn, asked };
}
/** まとめる命令を、作り物で動かす。 */
async function tally(needs, { runs = [], now = START, fail, env = {} } = {}) {
  const [out, written] = [[], []];
  const { fetchFn, asked } = github(runs, fail);
  const code = await main(['tally'], { env: { NEEDS: JSON.stringify(needs), GITHUB_REPOSITORY: 'o/r', GITHUB_API_URL: 'https://api.example', GITHUB_TOKEN: 't', GITHUB_RUN_ID: '999', GITHUB_OUTPUT: 'OUT', GITHUB_STEP_SUMMARY: 'SUM', ...env }, now, fetchFn, log: (line) => out.push(line), error: (line) => out.push(line), append: (file, text) => written.push([file, text]) });
  const output = written.filter(([file]) => file === 'OUT').map(([, text]) => text).join('');
  const title = /^title=(.*)$/m.exec(output)?.[1];
  return { code, out, asked, output, notify: /^notify=(.*)$/m.exec(output)?.[1], title };
}

test('まとめる：何も無ければ、知らせない（前の実行も、読まない）。あれば、名前を作る', async () => {
  const none = await tally(needsOf());
  assert.deepEqual([none.code, none.output, none.asked], [0, 'notify=false\ntitle=知らせ｜無し\n', []]);
  const some = await tally(needsOf({ mapdata: { state: 'stopped' }, pictures: { failed: '2', failed_mark: 'a1b2c3' } }));
  assert.deepEqual([some.notify, some.title], ['true', '知らせ｜絵：取れないもの 2 #a1b2c3｜地図：止めたまま']);
});

test('続いていることは、前に知らせてから、決めた長さがたつまで、知らせない。中身の印か数が変われば、すぐ知らせる', async () => {
  const held = needsOf({ pictures: { state: 'held' } });
  const at = (ago, names = ['知らせ｜絵：保留のまま'], more = {}) => ({ now: START, runs: [{ id: 1, at: START - ago, names, ...more }] });
  assert.equal((await tally(held, at(7 * DAY))).notify, 'false');
  assert.equal((await tally(held, at(21 * DAY))).notify, 'false');
  assert.equal((await tally(held, at(QUIET_MS - 1000))).notify, 'false');
  assert.equal((await tally(held, at(QUIET_MS))).notify, 'true');
  // 4週めの実行が、数時間早く始まっても、出る。
  assert.equal((await tally(held, at(28 * DAY - DAY / 4))).notify, 'true');
  // 数えないもの：成功した（落ちていない）知らせ・ほかの枝の実行・今の実行・ほかの知らせ。
  assert.equal((await tally(held, at(DAY, undefined, { conclusion: 'success' }))).notify, 'true');
  assert.equal((await tally(held, at(DAY, undefined, { branch: 'dev' }))).notify, 'true');
  assert.equal((await tally(held, at(0, undefined, { id: 999 }))).notify, 'true');
  assert.equal((await tally(held, at(DAY, ['知らせ｜地図：保留のまま', '絵：保留のまま']))).notify, 'true');
  // やり直した実行（同じ番号の中に、前の分もある）。
  assert.equal((await tally(held, at(DAY, ['絵を、作って載せる', '知らせ｜地図：止めたまま｜絵：保留のまま']))).notify, 'false');
  const failed = (count, mark) => needsOf({ pictures: { failed: count, failed_mark: mark } });
  const told = at(DAY, ['知らせ｜絵：取れないもの 2 #a1b2c3']);
  assert.deepEqual([(await tally(failed('2', 'a1b2c3'), told)).notify, (await tally(failed('2', 'd4e5f6'), told)).notify, (await tally(failed('3', 'a1b2c3'), told)).notify], ['false', 'true', 'true']);
  // 知らせてある分は、名前に入れない。その回だけのことは、いつも入れる。
  const mixed = await tally(needsOf({ pictures: { state: 'held' }, mapdata: { news: '1' } }), at(DAY, ['知らせ｜絵：保留のまま｜地図：新しいこと 1']));
  assert.deepEqual([mixed.notify, mixed.title], ['true', '知らせ｜地図：新しいこと 1']);
  assert.match(mixed.out.join(), /絵：保留のまま（4週のうちに、知らせてある）/);
});

test('前の実行を読めなければ、知らせる側に倒す（一覧・ジョブの、どちらでも）', async () => {
  const held = needsOf({ pictures: { state: 'held' } });
  const runs = [{ id: 1, at: START - DAY, names: ['知らせ｜絵：保留のまま'] }];
  for (const answer of [() => 'down', () => new Response(null, { status: 500 }), () => new Response('x'), () => Response.json({}), () => Response.json({ workflow_runs: 5, jobs: 5 })]) {
    for (const part of ['/runs', '/jobs']) {
      const r = await tally(held, { runs, fail: (path) => (path.endsWith(part) ? answer() : null) });
      assert.deepEqual([r.code, r.notify, r.title], [0, 'true', '知らせ｜絵：保留のまま'], part);
      assert.match(r.out.join(), /前の実行を、読めない/);
    }
  }
});

test('ジョブの答えを受け取れなければ、1。使い方が違えば、2', async () => {
  for (const NEEDS of [undefined, '', 'x']) assert.equal((await tally({}, { env: { NEEDS } })).code, 1);
  for (const args of [[], ['x'], ['tally', 'x']]) assert.equal(await main(args, { error: () => {} }), 2);
});

/** 決まった種から、同じ並びの、でたらめな数（0 以上 1 未満）を出す。 */
const randomOf = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
};

test('でたらめな週を続けても：新しいことは、その週に必ず知らせ、続いていることは、4週のうちに2度は知らせず、4週を越えて黙らない', async () => {
  let weeks = 0;
  let notices = 0;
  for (let seed = 1; seed <= 40; seed++) {
    const random = randomOf(seed);
    const pick = (...values) => values[Math.floor(random() * values.length)];
    const runs = [];
    /** 知らせること → 前に知らせた時刻。 */
    const last = new Map();
    let now = START;
    for (let week = 0; week < 60; week++) {
      // ふつうは1週。ときどき、続けて手で走らせる・実行が飛ぶ・数時間ずれる。
      now += pick(7, 7, 7, 7, 7, 14, 0.1) * DAY + (random() - 0.5) * 0.05 * DAY;
      const job = (more) => pick({}, {}, { state: 'held' }, { state: 'stopped' }, { result: 'failure' }, { result: 'cancelled' }, { failed: '1', failed_mark: pick('aaaaaa', 'bbbbbb') }, { key: 'soon' }, ...more);
      const needs = needsOf({ pictures: job([]), mapdata: job([{ news: '2', state: 'changed' }, { result: pick('failure', 'cancelled'), news: '2', state: 'changed' }, { waiting: '1', waiting_mark: 'cccccc' }]) });
      const { notify, title } = await tally(needs, { runs, now, env: { GITHUB_RUN_ID: String(1000 + week) } });
      const told = notify === 'true' ? toldIn(title) : [];
      for (const { text, always } of itemsOf(needs)) {
        const before = last.get(text) ?? -Infinity;
        assert.equal(told.includes(text), always || now - before >= QUIET_MS, `種 ${seed}・${week} 週め・${text}`);
      }
      assert.ok(told.every((text) => itemsOf(needs).some((item) => item.text === text)));
      // 新しいことは、ジョブが済んでも、落ちても、切れても、その週に出る。
      assert.equal(told.includes('地図：新しいこと 2'), needs.mapdata.outputs.news === '2', `種 ${seed}・${week} 週め`);
      for (const text of told) last.set(text, now);
      runs.push({ id: 1000 + week, at: now, names: notify === 'true' ? [title] : [] });
      weeks++;
      notices += told.length;
    }
  }
  assert.equal(weeks, 2400);
  assert.ok(notices > 500, String(notices));
});

test('命令 named：置き場所のアカウントの名前が、決まっているか', async () => {
  const run = async (over) => {
    const written = [];
    const code = await main(['named'], { env: { GITHUB_OUTPUT: 'OUT' }, log: () => {}, append: (file, text) => written.push([file, text]), ...over });
    return [code, written];
  };
  assert.deepEqual(await run({ hosting: 'example' }), [0, [['OUT', 'named=true\n']]]);
  assert.deepEqual(await run({ hosting: null }), [0, [['OUT', 'named=false\n']]]);
  assert.deepEqual(await run(), [0, [['OUT', `named=${HOSTING_ACCOUNT !== null}\n`]]]);
});

// ---- ワークフローの形

const yaml = readFileSync(join(root, '.github', 'workflows', WORKFLOW), 'utf8').replace(/\r\n/g, '\n');
/** 注釈だけの行を外したもの。 */
const plain = yaml.split('\n').filter((line) => !/^\s*#/.test(line)).join('\n');
/** ジョブ id → 中身。 */
const jobs = Object.fromEntries([...plain.slice(plain.indexOf('\njobs:\n') + 7).matchAll(/^ {2}([a-z]+):\n((?: {4}.*\n|\n)+)/gm)].map(([, id, body]) => [id, body]));
/** ジョブの中の、手順（名前か uses → 中身）。 */
const stepsOf = (id) => jobs[id].slice(jobs[id].indexOf('    steps:\n')).split(/^ {6}- /m).slice(1);

test('ワークフロー：ジョブと、つながり', () => {
  assert.match(jobs.plan, /^ {6}ready: \$\{\{ steps\.environment\.outputs\.ready == 'true' && steps\.named\.outputs\.named == 'true' \}\}$/m);
  assert.deepEqual(Object.keys(jobs), ['plan', 'pictures', 'mapdata', 'tally', 'notice']);
  assert.deepEqual(Object.keys(JOBS), ['pictures', 'mapdata']);
  for (const id of Object.keys(JOBS)) {
    assert.match(jobs[id], /^ {4}needs: \[plan\]\n {4}if: needs\.plan\.outputs\.ready == 'true'$/m);
    assert.match(jobs[id], /^ {4}environment: hosting$/m);
    assert.match(jobs[id], new RegExp(`^ {4}concurrency:\\n {6}group: hosting-${id}\\n {6}queue: max$`, 'm'));
    assert.match(jobs[id], new RegExp(`--worker ${id}`));
    assert.ok(!jobs[id].includes(id === 'pictures' ? 'mapdata' : 'pictures'), '2つのジョブの名前が、混ざっていない');
    // 答えは、まとめる道具が読む欄と、同じ。
    const outputs = [...jobs[id].slice(jobs[id].indexOf('    outputs:\n'), jobs[id].indexOf('    steps:\n')).matchAll(/^ {6}(\w+):/gm)].map(([, name]) => name);
    assert.deepEqual(outputs, Object.keys(needsOf()[id].outputs));
  }
  assert.match(jobs.tally, /^ {4}needs: \[plan, pictures, mapdata\]\n {4}if: \$\{\{ !cancelled\(\) \}\}$/m);
  assert.match(jobs.notice, /^ {4}name: \$\{\{ needs\.tally\.outputs\.title \}\}\n {4}needs: \[tally\]\n {4}if: \$\{\{ !cancelled\(\) && needs\.tally\.outputs\.notify == 'true' \}\}$/m);
  assert.match(jobs.notice, /^ {8}run: exit 1$/m);
  // 時間の上限（分）。絵と地図は、全部を取る回（はじめの1度）でも、足りる長さ。
  assert.deepEqual(Object.entries(jobs).map(([id, body]) => [id, ...body.matchAll(/^ {4}timeout-minutes: (\d+)$/gm).map(([, minutes]) => Number(minutes))]), [['plan', 5], ['pictures', 40], ['mapdata', 90], ['tally', 5], ['notice', 5]]);
  // 環境を持つのは、載せる2つだけ。秘密も、その中だけ。
  for (const id of ['plan', 'tally', 'notice']) assert.doesNotMatch(jobs[id], /environment: |secrets/);
  assert.doesNotMatch(plain, /cancel-in-progress|continue-on-error|always\(\)/);
});

test('ワークフロー：鍵は、確かめる手順と、載せる手順だけに渡す。成果物も、控えも、作らない', () => {
  for (const id of Object.keys(JOBS)) {
    const steps = stepsOf(id);
    const keyed = steps.filter((step) => step.includes('CLOUDFLARE_API_TOKEN')).map((step) => /hosting\.mjs (\w+)/.exec(step)?.[1]);
    assert.deepEqual(keyed, ['key', 'deploy'], id);
    const at = (word) => steps.findIndex((step) => step.includes(word));
    // 順番：鍵の確かめ → 部品の確かめ → 入れる → 作る → 載せる → 見る。鍵の確かめだけは、保留のあいだも、する。
    const order = ['hosting.mjs key', 'tools/deps/check.mjs', 'npm ci --ignore-scripts', `apps/${id}/src/main.ts`, 'hosting.mjs deploy', 'hosting.mjs check'].map(at);
    assert.deepEqual(order, order.toSorted((a, b) => a - b));
    assert.ok(order.every((index) => index >= 0));
    assert.doesNotMatch(steps[order[0]], /^ {8}if:/m);
    const hold = `HOLD_${id.toUpperCase()}`;
    for (const index of order.slice(1, 4)) assert.match(steps[index], new RegExp(`^ {8}if: vars\\.${hold} == ''$`, 'm'));
    for (const index of order.slice(4)) assert.match(steps[index], /^ {8}if: steps\.make\.outputs\.state == 'changed'$/m);
    assert.match(steps[at('state=held')], new RegExp(`^ {8}if: vars\\.${hold} != ''$`, 'm'));
  }
  assert.doesNotMatch(plain, /upload-artifact|actions\/cache|\bcache:/);
  assert.deepEqual([...new Set(plain.match(/secrets\.\w+/g))].toSorted(), ['secrets.CLOUDFLARE_API_TOKEN', 'secrets.SITE_URL']);
  assert.match(plain, /^permissions:\n {2}contents: read$/m);
  assert.doesNotMatch(plain, /: write/);
});

test('ワークフロー：使う Action は、載せるワークフロー（deploy.yml）と、同じ固定。取り出したあとに、鍵を残さない', () => {
  const uses = (text) => new Set(text.match(/uses: .+$/gm));
  const known = uses(readFileSync(join(root, '.github', 'workflows', 'deploy.yml'), 'utf8').replace(/\r\n/g, '\n'));
  for (const one of uses(plain)) {
    assert.ok(known.has(one), one);
    assert.match(one, /@[0-9a-f]{40} # v/);
  }
  assert.equal(plain.match(/actions\/checkout@/g).length, plain.match(/persist-credentials: false/g).length);
});

test('ワークフロー：はじめの1度が済む前の形か、済んだあとの形の、どちらか1つ（混ざらない）', () => {
  const first = /^ {6}first:$/m.test(plain);
  const passes = plain.includes('--first');
  const soft = /environment\.mjs --environment hosting --soft$/m.test(plain);
  const required = /environment\.mjs --environment hosting --required$/m.test(plain);
  assert.deepEqual([first, passes, soft, required], first ? [true, true, true, false] : [false, false, false, true]);
  // 済んだあとは、名前が決まっている。
  if (!first) assert.notEqual(HOSTING_ACCOUNT, null);
});

test('ワークフロー：手で走らせるときの入力は、名前・形・はじめの値の、どれも決めたとおり（触らなければ、ふつうの週と同じ）', () => {
  const [, block] = /^ {4}inputs:\n((?: {6,}\S.*\n)+)/m.exec(plain);
  const inputs = block.split(/^(?= {6}\S)/m).map((one) => one.trimEnd().split('\n').map((line) => line.trim()).filter((line) => !line.startsWith('description: ')));
  const flag = ['type: boolean', 'default: false'];
  const names = ['type: string', "default: ''"];
  const first = /^ {6}first:$/m.test(plain) ? [['first:', ...flag]] : [];
  assert.deepEqual(inputs, [...first, ['republish:', ...flag], ['again_pictures:', ...names], ['again_mapdata:', ...names]]);
});

test('ワークフロー：毎週1度、自動で動く。自動の実行では、はじめて・載せ直す・取り直す、を付けない', () => {
  assert.deepEqual(plain.match(/cron: .*/g), ["cron: '23 21 * * 4'"]);
  assert.match(plain, /^on:\n {2}schedule:\n {4}- cron: .*\n {2}workflow_dispatch:$/m);
  // 入力は、「作る」に、環境変数で渡す（文の中に、じかに入れない）。2つのジョブの、どちらにも。
  const first = /^ {6}first:$/m.test(plain) ? ['FIRST: ${{ inputs.first }}'] : [];
  for (const id of Object.keys(JOBS)) {
    const step = stepsOf(id).find((one) => one.includes(`apps/${id}/src/main.ts`));
    assert.deepEqual(step.match(/^ {10}[A-Z_]+: .*$/gm).map((line) => line.trim()), ['SITE_URL: ${{ secrets.SITE_URL }}', ...first, 'REPUBLISH: ${{ inputs.republish }}', `AGAIN: \${{ inputs.again_${id} }}`]);
  }
  assert.doesNotMatch(plain.replace(/^ {10}(?:FIRST|REPUBLISH|AGAIN): .*$/gm, ''), /\binputs\./);
});

// 「作る」の文を、実際に bash で動かす。bash が無い・環境の値が渡らない所（Windows の一部）では飛ばす。CI では飛ばさない。
const probe = spawnSync('bash', ['-c', 'echo "$PROBE"'], { env: { ...process.env, PROBE: 'ok' }, encoding: 'utf8' });
const hasBash = process.env.CI ? true : probe.status === 0 && probe.stdout.trim() === 'ok';

test('「作る」の文：渡す引数（自動・手で・はじめて・載せ直す・取り直す）。* を、ファイルの名前に広げない', { skip: hasBash ? false : 'bash が使えない' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'erd-weekly-'));
  try {
    writeFileSync(join(dir, 'node'), '#!/usr/bin/env bash\nprintf "%s\\n" "$@" > "$SEEN"\nexit "${CODE:-0}"\n');
    chmodSync(join(dir, 'node'), 0o755);
    for (const id of Object.keys(JOBS)) {
      const step = stepsOf(id).find((one) => one.includes(`apps/${id}/src/main.ts`));
      const script = step.slice(step.indexOf('run: |\n') + 7).split('\n').map((line) => line.slice(10)).join('\n');
      const seen = join(dir, 'seen');
      const run = (env, code = '0') => {
        const { status, stderr } = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', `PATH="$(cd "$FAKE" && pwd):$PATH"\n${script}`], { cwd: dir, encoding: 'utf8', env: { ...process.env, FAKE: dir, SEEN: seen, CODE: code, RUNNER_TEMP: '/work', SITE_URL: 'https://site.example', FIRST: '', REPUBLISH: '', AGAIN: '', ...env } });
        assert.equal(status, Number(code), stderr);
        return readFileSync(seen, 'utf8').trimEnd().split('\n');
      };
      const base = [`apps/${id}/src/main.ts`, '--site', 'https://site.example', ...(id === 'mapdata' ? ['--work', '/work/mapdata'] : [])];
      assert.deepEqual(run({}), base);
      assert.deepEqual(run({ FIRST: 'false', REPUBLISH: 'false' }), base);
      if (script.includes('--first')) assert.deepEqual(run({ FIRST: 'true' }), [...base, '--first']);
      assert.deepEqual(run({ REPUBLISH: 'true' }), [...base, '--republish']);
      assert.deepEqual(run({ AGAIN: 'tiles-2  enemies' }), [...base, '--again', 'tiles-2', '--again', 'enemies']);
      assert.deepEqual(run({ AGAIN: '* --first' }), [...base, '--again', '*', '--again', '--first']);
      run({}, '1');
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
