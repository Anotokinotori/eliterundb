import { type ApprovedKinds, type EnemyClass, MAP_INDEX_PATH, mapEnemiesSchema, mapFloorsSchema, type MapIndex, mapIndexSchema, MAP_LIMITS, mapWarpsSchema } from '@eliterundb/domain';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'vitest';
import { answerOf, drawPicture, drawTile, type FakeMap, fakeMap, kindName, NOISE, officialAnswer, pictureUrl, untagged, versionOf } from './fake-official.ts';
import { make, type MakeOptions } from './make.ts';
import { hashOf } from './tiles.ts';

// 置き場所に載せるものを作る流れ（DK-0113・DK-0114）。サイト・置き場所・公式の地図は、作り物。画像は、本物の部品で直す。書く先は、一時の場所。

const SITE = 'https://www.some-name.workers.dev';
const STORE = 'https://mapdata.example.workers.dev';
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
const folder = (): string => {
  const made = mkdtempSync(join(tmpdir(), 'mapdata-'));
  folders.push(made);
  return made;
};
const filesIn = (out: string): string[] =>
  existsSync(out)
    ? readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(out.length).replaceAll('\\', '/'))
        .toSorted()
    : [];
const stop = (error: string) => () => Response.json({ error }, { status: 503 });

/** 作り物の世界：サイトの答え・置き場所に載っているもの・公式の地図。 */
function world() {
  const state = {
    /** サイトが答える、敵の種類の、追加の分類（か、答えそのもの）。 */
    kinds: { at: null, kinds: {} } as ApprovedKinds | (() => Response),
    /** 置き場所に、今、載っているもの（道 → 中身）。 */
    live: new Map<string, Uint8Array<ArrayBuffer>>(),
    maps: new Map<string, FakeMap>([['2', fakeMap()]]),
    /** 公式の答えを、差し替える（省けば、本物と同じ形の答え）。 */
    official: (_url: URL): Response | 'down' | null => null,
    /** 要求のたびに、先に呼ぶ（途中で、何かを起こす）。 */
    before: (_url: string): void => {},
  };
  const asked: string[] = [];
  const said: string[] = [];
  const slept: number[] = [];
  const get: MakeOptions['get'] = async (url, init) => {
    asked.push(url);
    state.before(url);
    expect(init.redirect).toBe('error');
    const at = new URL(url);
    if (at.origin === SITE) {
      expect(at.pathname).toBe('/api/map/kinds');
      return typeof state.kinds === 'function' ? state.kinds() : Response.json(state.kinds);
    }
    if (at.origin === STORE) {
      const data = state.live.get(at.pathname);
      return data === undefined ? new Response(null, { status: 404 }) : new Response(data);
    }
    // 公式には、名前の分かる User-Agent だけ（連絡先も、このリポジトリの名前も、送らない）。
    expect(init.headers['User-Agent']).toBe('game-map-check/1.0');
    const swapped = state.official(at);
    if (swapped === 'down') throw new TypeError('fetch failed');
    if (swapped !== null) return swapped;
    return officialAnswer(state.maps, at);
  };
  const run = async (over: Partial<MakeOptions> = {}) => {
    const out = over.out ?? folder();
    const work = over.work ?? folder();
    asked.length = 0;
    said.length = 0;
    const result = await make({ site: SITE, store: STORE, first: false, again: [], republish: false, out, work, headers: '/*\n', config: '{}', get, sleep: async (ms) => void slept.push(ms), say: (line) => void said.push(line), ...over });
    return { ...result, out, work, files: filesIn(out) };
  };
  /** 作ったものを、置き場所に載せる（載せる段の代わり。設定のファイルは、配られない）。 */
  const publish = (out: string) => {
    state.live = new Map(filesIn(out).filter((path) => path !== '/_headers').map((path) => [path, new Uint8Array(readFileSync(join(out, path)))]));
  };
  const textOf = (path: string): string => new TextDecoder().decode(state.live.get(path));
  const index = (): MapIndex => mapIndexSchema.parse(JSON.parse(textOf(MAP_INDEX_PATH)));
  const entry = (id = '2') => index().maps.find((map) => map.id === id);
  const change = (over: Partial<FakeMap>, id = '2'): void => void state.maps.set(id, { ...(state.maps.get(id) ?? fakeMap()), ...over });
  let at = 0;
  /** 管理者が、追加の分類を決める（種類 → 区分）。名前は、公式のとおり。 */
  const approve = (classes: Record<string, EnemyClass>): void => {
    at += 1000;
    state.kinds = { at, kinds: Object.fromEntries(Object.entries(classes).map(([id, said]) => [id, { name: kindName(Number(id)), class: said }])) };
  };
  /** 道具の記録。 */
  const record = () => JSON.parse(textOf('/make.json')) as { extra: ApprovedKinds; noticed: string[] | null; classes: Record<string, string>; lapsed: string[] };
  /** 公式に頼んだ画像の数。 */
  const images = () => asked.filter((url) => /\.(?:png|webp)$/.test(url) && !url.startsWith(STORE)).length;
  return { state, asked, said, slept, get, run, publish, textOf, index, entry, change, approve, record, images };
}
/** 地図1枚（か、`more` も）を、載せ終えた世界。`over`：地図 2 の、ふつうの作り物と違う所。 */
async function settled(more: readonly string[] | string = [], over: Partial<FakeMap> = {}) {
  const made = world();
  made.change(over);
  for (const id of [more].flat()) made.change({}, id);
  const { out, state, failed } = await made.run({ first: true });
  expect([state, failed]).toStrictEqual(['changed', []]);
  made.publish(out);
  return made;
}
/** 絵のある階だけのまとまり（絵の名前ごとに、1つ）。 */
const floorsAt = (names: readonly string[]): FakeMap['groups'] => [{ id: 248, floors: names.map((name, i) => ({ id: 372 + i, name: `試験の駅_B${i}`, short: `B${i}`, url: pictureUrl(name), box: [-10, -20, 40, 30] })) }];
const tilePaths = (paths: readonly string[], id = '2') => paths.filter((path) => path.startsWith(`/tiles/${id}-`));

describe('はじめて載せる', () => {
  test('一覧と、一覧が指すものと、道具の記録と、ヘッダーの設定だけが、出来る。続けて走らせると、することが無い', async () => {
    const { run, publish, entry, textOf, images, slept, state, said } = world();
    const { files, out, work, ...result } = await run({ first: true });
    expect(said.join()).not.toContain('道具の記録');
    expect(result).toStrictEqual({ state: 'changed', made: ['tiles-2', 'floors-2', 'warps-2', 'enemies-2'], added: [], gone: [], failed: [], dropped: [], told: [] });
    // タイル5枚・階の絵1枚・ワープの絵3枚・敵の絵2枚を、間をあけて。
    expect([images(), slept.filter((ms) => ms === 100).length]).toStrictEqual([11, 11]);
    publish(out);
    const map = entry();
    if (map?.enemies == null) throw new Error('empty');
    const floors = mapFloorsSchema.parse(JSON.parse(textOf(map.floors)));
    const enemies = mapEnemiesSchema.parse(JSON.parse(textOf(map.enemies)));
    const icons = Object.values(mapWarpsSchema.parse(JSON.parse(textOf(map.warps))).pictures ?? {});
    const pictures = [...[...floors.groups.flatMap((group) => group.floors), ...enemies.kinds].flatMap((one) => one.picture ?? []), ...icons.flatMap((icon) => icon ?? [])];
    expect(pictures).toHaveLength(6);
    expect(files).toStrictEqual(['/_headers', MAP_INDEX_PATH, '/make.json', map.floors, map.warps, map.enemies, ...pictures, ...[`-1/0_0`, `0/0_0`, `0/0_1`].map((key) => `/tiles/${map.tiles.set}/${key}.webp`)].toSorted());
    expect([map.name, map.tiles.origin, mapWarpsSchema.parse(JSON.parse(textOf(map.warps))).warps.length, enemies.kinds.map(({ name, elite }) => [name, elite])]).toStrictEqual(['試験の地図', [56, 112], 33, [['ヒルチャール試験', true], ['', false]]]);
    // 登録した人の名前などは、どのファイルにも残らない。
    for (const path of files.filter((name) => name.endsWith('.json'))) expect(textOf(path), path).not.toContain(NOISE);
    // 載せたあと：タイルも絵も、取りに行かない。取っておいた画像は、消す。
    expect(filesIn(work)).toHaveLength(11);
    writeFileSync(join(work, 'mine.txt'), 'keep');
    const again = await run({ work });
    expect([again.state, again.files, images(), filesIn(work)]).toStrictEqual(['same', [], 0, ['/mine.txt']]);
    expect(state.live.size).toBe(files.length - 1);
  });

  // 作ったばかりの Worker（ひな形の文を、どの道にも、200 で返す）。
  test.each(['Hello World!', '<!doctype html>', ''])('置き場所に、まだ、ほかの文しか無いとき（%j）：はじめて、と名乗れば、載せられる。名乗らなければ、止まる', async (text) => {
    const { state, run } = world();
    state.live.set(MAP_INDEX_PATH, new TextEncoder().encode(text));
    await expect(run()).rejects.toThrow('一覧');
    expect((await run({ first: true })).state).toBe('changed');
  });

  test('一覧が無いのに、はじめて、と名乗らなければ、何も作らない（配信を切ってある所へ、載せ直さない）。一覧が読めない・サイトが答えないときは、名乗っても', async () => {
    const { state, run, images } = world();
    const out = folder();
    await expect(run({ out })).rejects.toThrow('--first');
    for (const text of ['{}', '{"maps":[]}', '{"maps":[{']) {
      state.live.set(MAP_INDEX_PATH, new TextEncoder().encode(text));
      await expect(run({ out, first: true }), text).rejects.toThrow('一覧');
    }
    state.live.clear();
    for (const answer of [() => new Response('<!doctype html>'), () => new Response(null, { status: 404 }), stop('feature-resting'), () => Response.json({ kinds: { 5: 'elite' } }), () => Response.json({ kinds: { 5: { name: '種類5', class: 'other' } } }), () => Response.json({ at: 'x', kinds: {} }), () => Response.json({ at: 1 }), () => Response.json({ kinds: {} }, { status: 500 })]) {
      state.kinds = answer;
      await expect(run({ out, first: true })).rejects.toThrow('分類を答えません');
    }
    state.kinds = { at: null, kinds: {} };
    expect([filesIn(out), images()]).toStrictEqual([[], 0]);
  });

  test('作る所に、ほかのものがあれば、始めない（まちがった場所のものを、消さない）', async () => {
    const { run, asked } = world();
    const out = folder();
    mkdirSync(join(out, 'photos'));
    writeFileSync(join(out, 'photos', 'mine.webp'), 'x');
    await expect(run({ out, first: true })).rejects.toThrow('/photos/mine.webp');
    expect([asked, filesIn(out)]).toStrictEqual([[], ['/photos/mine.webp']]);
  });

  test('途中で落ちても、もう1度走らせれば、続きから。短く切れた残り・ほかの種類の残りは、取り直す', async () => {
    const { state, run, images } = world();
    const [out, work] = [folder(), folder()];
    let times = 0;
    state.before = (url) => {
      if (url.includes('/0_1_P0.webp') && times++ === 0) throw new RangeError('この PC の不調');
    };
    state.official = (url) => (url.pathname.includes('/0_1_P0.webp') ? 'down' : null);
    const first = await run({ out, work, first: true }).catch((error: unknown) => error);
    expect(first).toBeInstanceOf(Error);
    const held = filesIn(work);
    expect(held.length).toBeGreaterThan(2);
    state.before = () => {};
    state.official = () => null;
    const [cut, page] = held;
    if (cut === undefined || page === undefined) throw new Error('empty');
    writeFileSync(join(work, cut), readFileSync(join(work, cut)).subarray(0, 40));
    writeFileSync(join(work, page), '<!doctype html>');
    // 作る所に残った、書きかけのもの・もう要らないもの。
    mkdirSync(join(out, 'warps'));
    writeFileSync(join(out, 'warps', '2-0123456789abcdef.json.part'), 'half');
    writeFileSync(join(out, 'warps', '2-0123456789abcdef.json'), '{}');
    const result = await run({ out, work, first: true });
    expect([result.state, result.failed, images()]).toStrictEqual(['changed', [], 11 - held.length + 2]);
    expect(result.files.filter((path) => path.includes('0123456789abcdef') || path.endsWith('.part'))).toStrictEqual([]);
  });
});

test('作る所の残りが、壊れていれば、使わずに、置き場所から運ぶ。この PC の不調は、部品の失敗にせず、全部を止める', async () => {
  const { change, run, state } = await settled();
  change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
  const { out, files } = await run();
  for (const path of files.filter((name) => name !== '/_headers')) writeFileSync(join(out, path), 'broken');
  const next = await run({ out });
  expect([next.state, next.files]).toStrictEqual(['changed', files]);
  for (const path of files.filter((name) => name.startsWith('/tiles/') || name.startsWith('/pictures/'))) expect(readFileSync(join(out, path)).equals(state.live.get(path) ?? Buffer.alloc(0)), path).toBe(true);
  // 地図の一覧のあと、1つめの部品（階）を取っているとき。
  let times = 0;
  await expect(run({ sleep: () => (times++ === 0 ? Promise.resolve() : Promise.reject(new RangeError('この PC の不調'))) })).rejects.toThrow(RangeError);
});

test('サイトと置き場所が、1度だけ、届かない・途中で切れる・不調を返しても、もう1度頼んで、済む。2度続けば、済まない（「無い」と取り違えて、前の一覧の分を落としたり、全部を取り直したりしない）', async () => {
  const { change, run, get, images, slept } = await settled();
  change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
  const calm = await run();
  expect(slept).not.toContain(3000);
  /** サイトと置き場所の、`where` に当たるものが、どれも、はじめの `count` 回だけ、おかしい。 */
  const shaky = (trouble: () => Response | Promise<Response>, count: number, where = /./): MakeOptions['get'] => {
    const times = new Map<string, number>();
    return async (url, init) => {
      const time = (times.get(url) ?? 0) + 1;
      times.set(url, time);
      return time <= count && (url.startsWith(SITE) || url.startsWith(STORE)) && where.test(new URL(url).pathname) ? trouble() : get(url, init);
    };
  };
  const huge = new Uint8Array(12_000_001);
  const troubles: Record<string, () => Response | Promise<Response>> = {
    届かない: () => Promise.reject(new TypeError('fetch failed')),
    途中で切れる: () => new Response(new ReadableStream({ start: (body) => { body.enqueue(new Uint8Array(9)); body.error(new TypeError('terminated')); } })),
    不調: () => new Response(null, { status: 502 }),
    大きすぎる: () => new Response(huge),
  };
  for (const [name, trouble] of Object.entries(troubles)) {
    const { state, failed, files } = await run({ get: shaky(trouble, 1) });
    expect([state, failed, files, images()], name).toStrictEqual(['changed', [], calm.files, 0]);
    expect(slept.splice(0), name).toContain(3000);
    for (const where of [/kinds/, /maps\.json/, /make\.json/, /warps/, /tiles/]) await expect(run({ get: shaky(trouble, 2, where) }), `${name} ${where}`).rejects.toThrow(/届きません|答えません/);
  }
  // 断られた（4xx）のは、試し直さない。「無い」とも、取り違えない。
  slept.length = 0;
  for (const where of [/kinds/, /maps\.json/, /make\.json/, /warps/, /tiles/]) await expect(run({ get: shaky(() => new Response(null, { status: 403 }), 1, where) }), `断られる ${where}`).rejects.toThrow('答えません');
  expect(slept).not.toContain(3000);
});

describe('週ごとの載せ直し', () => {
  test('版が変わると、新しい組と、前の組が、並ぶ。その次に変わると、いちばん古い組が、消える。変わらない部品は、取り直さない', async () => {
    const { change, run, publish, entry, images } = await settled();
    const first = entry();
    change({ version: versionOf(2), origin: [156, 142], size: [1024, 1024] });
    const second = await run();
    expect([second.state, second.made, second.failed]).toStrictEqual(['changed', ['tiles-2'], []]);
    // 新しい組のタイルだけ（段 -1 が4枚・段 0 が16枚）。
    expect(images()).toBe(20);
    publish(second.out);
    expect(entry()).toMatchObject({ floors: first?.floors, warps: first?.warps, enemies: first?.enemies, tiles: { origin: [156, 142] } });
    const sets = () => new Set(tilePaths(second.files).map((path) => path.split('/')[2]));
    expect(sets()).toStrictEqual(new Set([first?.tiles.set, entry()?.tiles.set]));
    const { warps } = fakeMap();
    change({ warps: [...warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const third = await run();
    expect([third.made, images()]).toStrictEqual([['warps-2'], 0]);
    expect(new Set(tilePaths(third.files).map((path) => path.split('/')[2]))).toStrictEqual(new Set([entry()?.tiles.set]));
    expect(third.files.filter((path) => path.startsWith('/warps/'))).toHaveLength(2);
  });

  test('絵の場所が変わって、前の絵が、置き場所から落ちたあとに、もとの場所へ戻っても、取り直して、載せる', async () => {
    const groups = (name: string) => floorsAt([name, 'floor-374', 'floor-375']);
    const { change, run, publish, images } = await settled([], { groups: groups('floor-372') });
    for (const name of ['floor-401', 'floor-402', 'floor-372']) {
      change({ groups: groups(name) });
      const { state, made, failed, out } = await run();
      expect([state, made, failed, images()], name).toStrictEqual(['changed', ['floors-2'], [], 1]);
      publish(out);
    }
  });

  test('公式に増えた地図は、そろえば、足す。そろわなければ、知らせて、次の回に。消えた地図は、前のまま残して、知らせる', async () => {
    const { state, change, run, publish, index, images } = await settled('7');
    change({ version: versionOf(5) }, '41');
    state.official = (url) => (url.searchParams.get('map_id') === '41' && url.pathname.endsWith('point_group') ? new Response(null, { status: 500 }) : null);
    const half = await run();
    // 敵の印は、増えた地図の分も読めているが、載せるのは、地図がそろってから。
    expect([half.state, half.added, half.failed]).toStrictEqual(['same', [], ['floors-41：取れない（map/point_group）']]);
    // そろわない週が続いても、ほかが変わらなければ、載せ直さない。
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const other = await run();
    expect([other.state, other.made]).toStrictEqual(['changed', ['warps-2']]);
    publish(other.out);
    expect((await run()).state).toBe('same');
    state.official = () => null;
    state.maps.delete('7');
    // そろわなかった回に取れたタイルは、残してあるので、取り直さない。
    const full = await run({ work: half.work });
    expect([full.state, full.added, full.gone, full.failed, images()]).toStrictEqual(['changed', ['41'], ['7'], [], 0]);
    publish(full.out);
    expect(index().maps.map(({ id }) => id)).toStrictEqual(['2', '41', '7']);
    expect(tilePaths(full.files, '7')).not.toHaveLength(0);
    const calm = await run();
    expect([calm.state, calm.gone, images()]).toStrictEqual(['same', ['7'], 0]);
    // 戻ってきたら、前のもののまま（タイルも、取り直さない）。
    change({}, '7');
    const back = await run();
    expect([back.state, back.gone, back.failed, images()]).toStrictEqual(['same', [], [], 0]);
  });

  test('知っている地図が、1つも一覧に無ければ、済まない', async () => {
    const { state, run } = await settled();
    state.maps = new Map([['99', fakeMap()]]);
    await expect(run()).rejects.toThrow('1つもありません');
    state.official = () => Response.json({ retcode: 0, data: { all_map_list: [] } });
    await expect(run()).rejects.toThrow('一覧');
  });

  test('ヘッダーの設定だけが変わっても、載せ直す。前の一覧の分は、そのまま', async () => {
    const { change, run, publish, images } = await settled();
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const next = await run();
    publish(next.out);
    const { state, made, files } = await run({ headers: '/*\n  A: 1\n' });
    expect([state, made, images(), files]).toStrictEqual(['changed', [], 0, next.files]);
  });

  test('ファイルが多すぎれば、前の一覧の分を、残さない。今の分だけでも多すぎれば、済まない', async () => {
    const { change, run, said, state } = await settled();
    const count = state.live.size + 1;
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const { files, state: answer } = await run({ filesMax: count });
    expect([answer, files.length, files.filter((path) => path.startsWith('/warps/')).length]).toStrictEqual(['changed', count, 1]);
    expect(said.join()).toContain('前の一覧の分は、残しません');
    await expect(run({ filesMax: count - 1 })).rejects.toThrow('多すぎます');
  });
});

describe('公式が、おかしいとき：その部品だけ、前のまま', () => {
  /** 公式を壊して、走らせる。変わった部品と、作れなかった部品の名前。 */
  async function broken(harm: (made: Awaited<ReturnType<typeof settled>>) => void) {
    const made = await settled('7');
    const before = made.index();
    // どの回も、壊していない部品（地図 7 のワープ）が、1つ変わる。
    made.change({ warps: [...fakeMap().warps, { id: 9001, label: 3, x: 6, y: 6 }] }, '7');
    harm(made);
    const result = await made.run();
    made.publish(result.out);
    const after = made.index();
    expect([result.state, result.made], result.failed.join()).toStrictEqual(['changed', ['warps-7']]);
    expect(after.maps[0]).toStrictEqual(before.maps[0]);
    return result.failed;
  }
  const only = (part: string, change: (body: { data: Record<string, unknown> }) => unknown, id = '2') => ({ state }: Awaited<ReturnType<typeof settled>>) => {
    state.official = (url) => {
      if (url.searchParams.get('map_id') !== id || !`${url.pathname}?${url.searchParams.get('label_ids')}`.includes(part)) return null;
      const data = answerOf(state.maps, url.pathname.replace('/common/map_user/ys_obc/', ''), url.searchParams) as Record<string, unknown>;
      return Response.json(change({ data }));
    };
  };

  test('数の上限（MAP_LIMITS）を越えたら、その部品だけ、前のまま。敵の印では、知らせたことも、進めない', async () => {
    const { groups: [group], warps: [warp], enemies } = fakeMap();
    if (group === undefined || warp === undefined) throw new Error('empty');
    const drawn = (id: number) => ({ id, name: '', short: '', url: pictureUrl(`floor-${id}`), box: [0, 0, 100, 100] as [number, number, number, number] });
    const over = await settled();
    over.change({ groups: [{ ...group, floors: [...group.floors, ...Array.from({ length: MAP_LIMITS.floors }, (_, i) => drawn(5000 + i))] }] });
    expect(await over.run()).toMatchObject({ state: 'same', failed: [expect.stringMatching(/^floors-2：出来たものが、配る形に、合わない（groups）$/)] });
    // 合わないと分かったものの絵は、公式に、頼まない。
    expect(over.images()).toBe(0);
    over.change({ groups: fakeMap().groups, warps: [...fakeMap().warps, ...Array.from({ length: MAP_LIMITS.warps }, (_, i) => ({ ...warp, id: 5000 + i }))] });
    expect(await over.run({ again: ['warps-2'] })).toMatchObject({ failed: [expect.stringMatching(/^warps-2：出来たものが、配る形に、合わない（warps）$/)] });
    const kinds = (count: number) => Array.from({ length: count }, (_, i) => ({ id: 20_000 + i, label: 5000 + i, x: i, y: 1 }));
    over.change({ warps: fakeMap().warps, enemies: [...enemies, ...kinds(MAP_LIMITS.kinds)] });
    const before = over.record();
    expect(await over.run({ again: ['enemies'] })).toMatchObject({ failed: [expect.stringMatching(/^enemies：出来たものが、配る形に、合わない（kinds）$/)], told: [] });
    expect(over.images()).toBe(0);
    over.change({ enemies: [...enemies, ...kinds(1)] });
    const { out, told } = await over.run();
    expect(told).toStrictEqual([expect.stringContaining('5000')]);
    over.publish(out);
    expect(over.record().noticed).toStrictEqual([...(before.noticed ?? []), 'none:5000'].toSorted());
  });

  test('タイル：1枚でも欠けた・壊れた・大きさが違う・ほかの所の絵・原点のまちがい', async () => {
    const up = { version: versionOf(2) };
    const tileAt = (key: string, answer: () => Response | 'down') => ({ state, change }: Awaited<ReturnType<typeof settled>>) => {
      change(up);
      state.official = (url) => (url.pathname.endsWith(`/${versionOf(2)}/${key}.webp`) ? answer() : null);
    };
    expect(await broken(tileAt('1_1_P0', () => new Response(null, { status: 404 })))).toStrictEqual([`tiles-2：取得元に、無い（${versionOf(2)}/1_1_P0.webp）`]);
    expect(await broken(tileAt('0_0_P0', () => 'down'))).toStrictEqual([`tiles-2：取れない（${versionOf(2)}/0_0_P0.webp）`]);
    expect(await broken(tileAt('0_0_P0', () => new Response('<!doctype html>')))).toStrictEqual(['tiles-2：タイルが、WebP でない']);
    const whole = new Uint8Array(await drawTile(fakeMap(), 0, 0, 0, 'cut'));
    expect(await broken(tileAt('0_0_P0', () => new Response(whole.slice(0, whole.length / 2))))).toStrictEqual(['tiles-2：タイルが、壊れている']);
    const other = new Uint8Array(await drawTile(fakeMap(), 0, 0, 1, 'other'));
    expect((await broken(tileAt('0_0_P0', () => new Response(other))))[0]).toMatch(/^tiles-2：粗い段と細かい段の絵が、合わない/);
    // 新しい版の、絵は同じで、原点だけが、まちがっている。
    expect((await broken(({ change }) => {
      const { art } = fakeMap();
      change({ ...up, art: (x, y) => art(x + 24, y), origin: [80, 112] });
    }))[0]).toMatch(/^tiles-2：前の組と重ねると、絵が合わない/);
    expect((await broken(only('map/info', ({ data }) => ({ retcode: 0, data: { info: { ...(data.info as object), id: 7 } } }))))[0]).toBe('tiles-2：ほかの地図の答え');
  });

  test('ワープ・階：減った・形が変わった・断られた・落ちている・ほかの地図のもの', async () => {
    expect((await broken(({ change }) => change({ warps: fakeMap().warps.slice(0, 5) })))[0]).toMatch(/^warps-2：前にあったワープが、消えすぎ/);
    expect((await broken(only('point/list?1', () => ({ retcode: 0, data: { list: [] } }))))[0]).toMatch(/^warps-2：ワープの一覧の形が、違う/);
    expect((await broken(only('point/list?1', () => ({ retcode: -502, data: null }))))[0]).toBe('warps-2：取得元が、断った（v3/map/point/list。-502）');
    expect((await broken(only('point_group', () => ({ retcode: 0, data: { list: [{ id: 1, map_id: 7, floors: [] }] } }))))[0]).toMatch(/^floors-2：ほかの地図の、階/);
    expect((await broken(({ change }) => change({ groups: fakeMap().groups.map((group) => ({ ...group, floors: group.floors.map((floor) => ({ ...floor, url: floor.url === '' ? '' : pictureUrl('floor-wide') })) })) })))[0]).toMatch(/^floors-2：階の絵の大きさが、データと違う/);
  });

  test('前のままにした部品の、もとの印と、絵の控えは、残る（直った週に、タイルと絵を、取り直さない）', async () => {
    const { state, change, run, publish, images } = await settled();
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    state.official = (url) => (/map\/info|point_group/.test(url.pathname) ? new Response(null, { status: 500 }) : null);
    const half = await run();
    expect([half.made, half.failed.length]).toStrictEqual([['warps-2'], 2]);
    publish(half.out);
    state.official = () => null;
    const next = await run();
    expect([next.state, next.failed, images()]).toStrictEqual(['same', [], 0]);
  });

  test('答えの一部だけが、空になった（名前・地名・階の絵・階との結び）・地図の名前が変わった', async () => {
    const kinds = Array.from({ length: 4 }, (_, i) => ({ id: 6000 + i, label: 300 + i, x: i, y: 1 }));
    const floors = Array.from({ length: 4 }, (_, i) => ({ id: 500 + i, name: `階${i}`, short: '', url: pictureUrl(`floor-${i}`), box: [0, 0, 50, 50] as [number, number, number, number] }));
    const more = { enemies: [...fakeMap().enemies, ...kinds], groups: [{ id: 1, floors }], warps: fakeMap().warps.map((warp, i) => (i < 8 ? { ...warp, floor: 500 } : warp)) };
    const emptied = async (part: string, change: Parameters<typeof only>[1]) => {
      const made = await settled([], more);
      made.change({ version: versionOf(2) });
      only(part, change)(made);
      const { made: names, failed, out } = await made.run();
      const before = made.entry();
      made.publish(out);
      // ほかの部品（タイルの新しい版）は、進む。
      expect([names, made.entry()], part).toStrictEqual([[], before]);
      return failed;
    };
    const points = (over: object) => ({ data }: { data: Record<string, unknown> }) => ({ retcode: 0, data: { ...data, point_list: (data.point_list as object[]).map((point) => ({ ...point, ...over })) } });
    expect(await emptied('point/list?50', ({ data }) => ({ retcode: 0, data: { ...data, label_list: [] } }))).toStrictEqual(['enemies：名前か絵の無い敵の種類が、多すぎる（6 のうち 6）']);
    expect(await emptied('map_anchor', () => ({ retcode: 0, data: { list: [] } }))).toStrictEqual(['warps-2：ワープの地名が、消えすぎている（33 のうち 33）']);
    expect(await emptied('point/list?1', points({ point_group: null }))).toStrictEqual(['warps-2：ワープの階が、消えすぎている（7 のうち 7）']);
    expect(await emptied('point_group', ({ data }) => ({ retcode: 0, data: { list: (data.list as { floors: object[] }[]).map((group) => ({ ...group, floors: group.floors.map((floor) => ({ ...floor, overlay: null })) })) } }))).toStrictEqual(['floors-2：階の枠が、消えすぎている（4 のうち 4）']);
    const renamed = await settled();
    renamed.change({ name: '新しい名前' });
    const { state, failed } = await renamed.run();
    expect([state, failed]).toStrictEqual(['same', ['tiles-2：地図の名前が、変わった（試験の地図 → 新しい名前）']]);
    const { out } = await renamed.run({ again: ['tiles-2'] });
    renamed.publish(out);
    expect([renamed.entry()?.name, (await renamed.run()).state]).toStrictEqual(['新しい名前', 'same']);
  });

  test('少しの減りは、進めて、消えたものを、記録に出す（毎週、少しずつ減っても、気づける）', async () => {
    const { change, run, said, publish } = await settled();
    const { warps, enemies, groups } = fakeMap();
    change({ warps: warps.filter(({ id }) => id !== 100), enemies: enemies.filter(({ id }) => id !== 1030 && id !== 1031), groups: [{ id: 248, floors: groups[0]?.floors.slice(0, 1) ?? [] }] });
    const less = await run();
    expect([less.made, less.failed]).toStrictEqual([['floors-2', 'warps-2', 'enemies-2'], []]);
    expect(said.join('\n')).toMatch(/floors-2：公式から消えた階 373。[\s\S]*warps-2：公式から消えたワープ 100。動いたワープ なし。[\s\S]*enemies（地図 2）：前にあった 44 の印のうち、消えたもの 2。/);
    publish(less.out);
    expect((await run()).state).toBe('same');
    expect(said.join('\n')).not.toMatch(/消えた|動いた/);
  });

  test('隠している種類の、公式の区分が外れたら、隠したまま、知らせる。見た区分は、道具の記録に残る。管理者の分類か、人の取り直しで、知らせなくなる', async () => {
    const { approve, change, run, publish, said, textOf } = await settled();
    const { enemies } = fakeMap();
    const known = () => (JSON.parse(textOf('/make.json')) as { classes: object }).classes;
    const lapsed = () => (JSON.parse(textOf('/make.json')) as { lapsed: unknown }).lapsed;
    expect(known()).toStrictEqual({ 149: 'elite', 55: 'normal', 700: 'boss' });
    // 隠す種類が増えただけの週も、覚えるために、1度だけ、載せ直す。
    const more = [...enemies, ...Array.from({ length: 9 }, (_, i) => ({ id: 7000 + i, label: 56, x: i, y: 9, type: 47 }))];
    change({ enemies: more });
    const first = await run();
    expect([first.state, first.made]).toStrictEqual(['changed', []]);
    publish(first.out);
    expect((await run()).state).toBe('same');
    change({ enemies: enemies.filter((point) => point.label !== 700) });
    expect((await run()).state).toBe('same');
    change({ enemies: untagged(more, 56) });
    // 外れたことも、覚えるために、1度だけ、載せ直す（知らせは、毎週）。
    const untied = await run();
    expect(untied).toMatchObject({ state: 'changed', made: [], failed: [], dropped: ['56'] });
    publish(untied.out);
    expect(lapsed()).toStrictEqual(['56']);
    for (let week = 0; week < 2; week++) expect(await run()).toMatchObject({ state: 'same', failed: [], dropped: ['56'] });
    expect(said.join()).not.toContain('前の区分を忘れて');
    // ほかの印は、進む。
    change({ enemies: [...untagged(more, 56), { id: 8000, label: 878, x: 1, y: 2 }] });
    const next = await run();
    expect(next).toMatchObject({ state: 'changed', made: ['enemies-2'], failed: [], dropped: ['56'] });
    publish(next.out);
    expect(known()).toMatchObject({ 56: 'normal' });
    // 分類を承認すると、前の区分を、使わなくなる。印は同じでも、使った承認を、記録に進める。
    approve({ 56: 'normal' });
    const approved = await run();
    expect(approved).toMatchObject({ state: 'changed', made: [], failed: [], dropped: [] });
    publish(approved.out);
    expect(await run()).toMatchObject({ state: 'same', dropped: [] });
    approve({});
    const taken = await run({ again: ['enemies'] });
    expect(taken).toMatchObject({ made: ['enemies-2'], failed: [], dropped: [] });
    expect(said.join('\n')).toMatch(/前の区分を忘れて、区分の無い種類として出すもの：56（前は normal）。/);
    publish(taken.out);
    expect(known()).toStrictEqual({ 149: 'elite', 55: 'normal', 700: 'boss' });
    expect(await run()).toMatchObject({ state: 'same', dropped: [] });
  });

  test('1枚ずつは読めるが、合わせるとおかしいタイルは、置いておかない（公式が直ったら、同じ所で走らせても、直る）。取れなかっただけなら、取れた分は、置いておく', async () => {
    const { state, change, run, images } = await settled();
    const work = folder();
    change({ version: versionOf(2), warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const other = new Uint8Array(await drawTile(fakeMap(), 0, 0, 1, 'other'));
    state.official = (url) => (url.pathname.endsWith(`/${versionOf(2)}/0_0_P0.webp`) ? new Response(other) : null);
    expect((await run({ work })).failed).toHaveLength(1);
    expect(filesIn(work)).toStrictEqual([]);
    state.official = (url) => (url.pathname.endsWith(`/${versionOf(2)}/1_1_P0.webp`) ? new Response(null, { status: 404 }) : null);
    expect((await run({ work })).failed).toHaveLength(1);
    expect(filesIn(work)).toHaveLength(4);
    state.official = () => null;
    expect([(await run({ work })).failed, images()]).toStrictEqual([[], 1]);
  });

  test('敵の印：減った・区分が読めない。地図とワープは、進む', async () => {
    expect((await broken(({ change }) => change({ enemies: fakeMap().enemies.slice(6) })))[0]).toMatch(/^enemies：前にあった敵の印が、消えすぎ/);
    expect((await broken(only('label/tree', () => ({ retcode: 0, data: { tree: [] } }))))[0]).toBe('enemies：敵の区分の、読み方が、変わった');
  });

  test('階の絵か、敵の絵が、まとめて、ほかの絵に替わったら、前のまま。公式が直れば、同じ所で走らせても、直る。場所だけが替わって、絵が同じなら、通す', async () => {
    const { state, change, run, images } = await settled([], { groups: floorsAt(['floor-372', 'floor-373', 'floor-374']) });
    const work = folder();
    // 作り物の絵は、番号を 200 で割った余りで、色が決まる（1000 を足しても、同じ絵）。
    change({ groups: floorsAt(['floor-1372', 'floor-1373', 'floor-1374']) });
    const other = { floor: new Uint8Array(await drawPicture(100, 100, 7)), kind: new Uint8Array(await drawPicture(200, 200, 7)) };
    let odd = true;
    state.official = (url) => {
      if (odd && url.pathname.endsWith('.png')) return new Response(url.pathname.includes('floor') ? other.floor : other.kind);
      if (!url.pathname.endsWith('point/list') || url.searchParams.get('label_ids') !== '50') return null;
      const data = answerOf(state.maps, 'v3/map/point/list', url.searchParams) as { label_list: { icon: string }[] };
      return Response.json({ retcode: 0, data: { ...data, label_list: data.label_list.map((row) => ({ ...row, icon: row.icon.replace('kind-', 'kind-1') })) } });
    };
    const swapped = await run({ work });
    expect([swapped.state, swapped.failed]).toStrictEqual(['same', ['floors-2：階の絵が、変わりすぎている（3 のうち 3）', 'enemies：敵の種類の絵が、変わりすぎている（2 のうち 2）']]);
    odd = false;
    const mended = await run({ work });
    expect([mended.state, mended.failed, images()]).toStrictEqual(['same', [], 5]);
  });

  test('階の絵が取れなければ、階は、前のまま。敵の絵が取れなければ、絵の無いまま出して、次の回に、また取る', async () => {
    const { state, change, run, publish, entry, textOf } = await settled();
    const before = entry();
    const [group] = fakeMap().groups;
    const [floor] = group?.floors ?? [];
    if (group === undefined || floor === undefined) throw new Error('empty');
    change({
      groups: [group, { id: 300, floors: [{ ...floor, id: 400, url: pictureUrl('floor-400') }] }],
      enemies: [...fakeMap().enemies, { id: 5000, label: 999, x: 1, y: 1 }],
    });
    state.official = (url) => (/floor-400|kind-999/.test(url.pathname) ? new Response(null, { status: 404 }) : null);
    const { failed, made, out } = await run();
    expect([made, failed]).toStrictEqual([['enemies-2'], ['floors-2：取得元に、無い（20261104/floor-400.png）', '敵の絵（種類 999）：取得元に、無い（20240726/kind-999.png）']]);
    publish(out);
    const kinds = () => mapEnemiesSchema.parse(JSON.parse(textOf(entry()?.enemies ?? ''))).kinds.map(({ id, picture }) => [id, picture !== null]);
    expect([entry()?.floors, kinds()]).toStrictEqual([before?.floors, [['149', true], ['878', true], ['999', false]]]);
    state.official = () => null;
    const next = await run();
    publish(next.out);
    expect([next.made, next.failed, kinds().at(-1)]).toStrictEqual([['floors-2', 'enemies-2'], [], ['999', true]]);
    // 前に取れていた種類は、絵の場所が替わって、取れなくても、場所の形が変わっても、前の絵のまま。
    const drawn = entry()?.enemies;
    for (const icon of ['https://act-webstatic.hoyoverse.com/map_manage/20270101/kind-149.png', 'https://act-webstatic.hoyoverse.com/other/kind-149.png']) {
      state.official = (url) => {
        if (url.pathname.includes('20270101')) return new Response(null, { status: 404 });
        if (!url.pathname.endsWith('point/list') || url.searchParams.get('label_ids') !== '50') return null;
        const data = answerOf(state.maps, 'v3/map/point/list', url.searchParams) as { label_list: { id: number }[] };
        return Response.json({ retcode: 0, data: { ...data, label_list: data.label_list.map((row) => (row.id === 149 ? { ...row, icon } : row)) } });
      };
      const moved = await run();
      expect([moved.state, moved.failed.length, entry()?.enemies], icon).toStrictEqual(['same', icon.includes('2027') ? 1 : 0, drawn]);
    }
  });

  test('ワープの絵：取れない・無い・全部が入れ替わったときも、一覧は、進む（絵は、前のまま。前にも無ければ、無いまま）', async () => {
    const { state, change, run, publish, entry, textOf, images } = world();
    const pictures = () => mapWarpsSchema.parse(JSON.parse(textOf(entry()?.warps ?? ''))).pictures;
    state.official = (url) => (url.pathname.endsWith('kind-3.png') ? new Response(null, { status: 404 }) : null);
    const first = await run({ first: true });
    expect(first.failed).toStrictEqual(['ワープの絵（waypoint）：取得元に、無い（20240726/kind-3.png）']);
    publish(first.out);
    const icon = expect.stringMatching(/^\/pictures\//) as string;
    expect(pictures()).toStrictEqual({ waypoint: null, statue: icon, domain: icon });
    // 次の回に、また取る。
    state.official = () => null;
    const next = await run();
    expect([next.made, next.failed, images()]).toStrictEqual([['warps-2'], [], 1]);
    publish(next.out);
    const good = pictures();
    expect(good).toStrictEqual({ waypoint: icon, statue: icon, domain: icon });
    // 場所の全部が替わって、どれも、ほかの絵。ワープは、1つ増えた。
    const other = new Uint8Array(await drawPicture(200, 200, 7));
    const iconsFrom = (iconOf: (icon: string) => string) => (url: URL): Response | null => {
      if (url.pathname.includes('20270101')) return new Response(other);
      if (!url.pathname.endsWith('point/list') || url.searchParams.get('label_ids') !== '1') return null;
      const data = answerOf(state.maps, 'v3/map/point/list', url.searchParams) as { label_list: { icon: string }[] };
      return Response.json({ retcode: 0, data: { ...data, label_list: data.label_list.map((row) => ({ ...row, icon: iconOf(row.icon) })) } });
    };
    state.official = iconsFrom((from) => from.replace('20240726', '20270101'));
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const work = folder();
    const swapped = await run({ work });
    expect([swapped.made, swapped.failed]).toStrictEqual([['warps-2'], ['ワープの絵：ワープの種類の絵が、変わりすぎている（3 のうち 3）']]);
    publish(swapped.out);
    expect([pictures(), mapWarpsSchema.parse(JSON.parse(textOf(entry()?.warps ?? ''))).warps.length]).toStrictEqual([good, 34]);
    // 人が見て、合っていると分かったら、名指しで。
    const taken = await run({ again: ['warps-2'], work });
    expect([taken.made, taken.failed, images()]).toStrictEqual([['warps-2'], [], 3]);
    // 絵の場所が無い・よその場所：頼まずに、前のまま。
    for (const to of ['', 'https://evil.example/map_manage/x.png']) {
      state.official = iconsFrom(() => to);
      const none = await run();
      expect([none.state, none.failed, images()], to).toStrictEqual(['same', [], 0]);
    }
  });

  test('ワープの絵の欄が無かったころのものにも、足す', async () => {
    const { state, run, publish, entry, textOf } = await settled();
    const old = entry()?.warps ?? '';
    const { pictures, ...bare } = JSON.parse(textOf(old)) as { pictures: object };
    const data = new TextEncoder().encode(JSON.stringify(bare));
    const path = `/warps/2-${hashOf(data)}.json`;
    state.live.set(path, data);
    state.live.set(MAP_INDEX_PATH, new TextEncoder().encode(textOf(MAP_INDEX_PATH).replace(old, path)));
    const { made, failed, out } = await run();
    expect([made, failed]).toStrictEqual([['warps-2'], []]);
    publish(out);
    expect([entry()?.warps, mapWarpsSchema.parse(JSON.parse(textOf(old))).pictures]).toStrictEqual([old, pictures]);
  });

  test('公式が、全部落ちていれば、すぐにやめて、何も変えない。一覧だけ読めて、あとが落ちたときも', async () => {
    const { state, asked, run } = await settled('7');
    state.official = () => 'down';
    await expect(run()).rejects.toThrow('公式の地図の一覧を、読めません');
    state.official = (url) => (url.pathname.endsWith('map/list') ? null : 'down');
    const { state: answer, failed } = await run();
    expect([answer, failed.length]).toStrictEqual(['same', 7]);
    // 続けて5つ（それぞれ2度ずつ）届かなければ、残りは、頼まない。
    expect(asked.filter((url) => url.includes('/ys_obc/v')).length).toBe(1 + 10);
    expect(failed.at(-1)).toContain('取得元が落ちている');
  });
});

describe('名指しで取り直す（--again）', () => {
  test('その部品だけを、公式から取り直して、同じ中身でも、載せ直す。前の版と比べる確かめは、しない', async () => {
    const { change, run, publish, entry, images } = await settled();
    const same = await run({ again: ['tiles-2'] });
    expect([same.state, same.made, images()]).toStrictEqual(['changed', [], 5]);
    // 公式の、大きな変わり（確かめは、止める）を、人が、合っていると見た。
    change({ warps: fakeMap().warps.slice(0, 5) });
    expect((await run()).failed).toHaveLength(1);
    const { failed, made, out } = await run({ again: ['warps-2'] });
    expect([failed, made, images()]).toStrictEqual([[], ['warps-2'], 3]);
    publish(out);
    expect(entry()?.warps).toBeDefined();
    // 階は、絵も取り直す。1つ消えただけなら、通す。1つも残らなければ、止める。
    change({ groups: [{ id: 248, floors: fakeMap().groups[0]?.floors.slice(0, 1) ?? [] }] });
    expect((await run()).failed).toStrictEqual([]);
    change({ groups: [] });
    expect((await run()).failed).toStrictEqual(['floors-2：前にあった階が、消えすぎている（2 のうち 2）']);
    const many = Array.from({ length: 4 }, (_, i) => ({ id: 500 + i, name: '', short: '', url: '', box: [0, 0, 0, 0] as [number, number, number, number] }));
    change({ groups: [{ id: 248, floors: [...(fakeMap().groups[0]?.floors ?? []), ...many] }] });
    const floors = await run({ again: ['floors-2'] });
    expect([floors.failed, floors.made, images()]).toStrictEqual([[], ['floors-2'], 1]);
    publish(floors.out);
    change({ groups: [] });
    expect((await run()).failed[0]).toMatch(/^floors-2：前にあった階が、消えすぎ/);
    expect((await run({ again: ['floors-2'] })).failed).toStrictEqual([]);
    for (const name of ['tiles-99', 'warps', 'tiles-2 ']) await expect(run({ again: [name] }), name).rejects.toThrow('取り直す部品が、ありません');
  });

  // 前の版と比べないのと、前の絵を捨てるのは、別。
  test.each(['warps-2', 'enemies'])('絵を取り直せなければ、前の絵のまま（%s）。前の版が読めなければ、絵の無いまま', async (name) => {
    const { state, run, publish, entry, textOf } = await settled();
    const pathOf = (): string => (name === 'enemies' ? entry()?.enemies : entry()?.warps) ?? '';
    const drawn = (): (string | null)[] => (name === 'enemies' ? mapEnemiesSchema.parse(JSON.parse(textOf(pathOf()))).kinds.map(({ picture }) => picture) : Object.values(mapWarpsSchema.parse(JSON.parse(textOf(pathOf()))).pictures ?? {}));
    const had = drawn();
    const count = name === 'enemies' ? 2 : 3;
    expect([had.length, had.includes(null)]).toStrictEqual([count, false]);
    const gone = (url: URL): Response | null => (/\/kind-\d+\.png$/.test(url.pathname) ? new Response(null, { status: 404 }) : null);
    /** 公式が、1つの種類の、絵の場所を、言わない。 */
    const nowhere = (url: URL): Response | null => {
      if (!url.pathname.endsWith('point/list')) return null;
      const data = answerOf(state.maps, 'v3/map/point/list', url.searchParams) as { label_list: { id: number }[] };
      return Response.json({ retcode: 0, data: { ...data, label_list: data.label_list.map((row) => ([3, 878].includes(row.id) ? { ...row, icon: '' } : row)) } });
    };
    for (const [official, why, lost] of [[gone, '取得元に、無い', count], [nowhere, '絵の場所が無い', 1]] as const) {
      state.official = official;
      const { out, failed } = await run({ again: [name] });
      expect(failed).toStrictEqual(Array.from({ length: lost }, () => expect.stringContaining(why) as string));
      publish(out);
      expect(drawn()).toStrictEqual(had);
    }
    state.official = gone;
    state.live.set(pathOf(), new TextEncoder().encode('{}'));
    const { out, failed } = await run({ again: [name] });
    expect(failed).toHaveLength(count);
    publish(out);
    expect(drawn()).toStrictEqual(had.map(() => null));
  });

  test('一覧にあるのに、置き場所に無い・中身が違うときは、済まない。名指しすれば、直る', async () => {
    const { state, run, publish, entry, change } = await settled();
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    const tile = [...state.live.keys()].find((path) => path.startsWith('/tiles/')) ?? '';
    const picture = [...state.live.keys()].find((path) => path.startsWith('/pictures/')) ?? '';
    const good = new Map(state.live);
    for (const [path, harm] of [[tile, null], [tile, 'other'], [picture, null], [picture, 'other']] as const) {
      state.live = new Map(good);
      if (harm === null) state.live.delete(path);
      else state.live.set(path, new TextEncoder().encode(harm));
      await expect(run(), `${path} ${harm}`).rejects.toThrow(/置き場所(?:に|の).*--again/);
    }
    state.live = new Map(good);
    state.live.delete(tile);
    // 前の一覧の分も、同じタイルを指しているので、取り直したもので、そろう。
    const { out, files } = await run({ again: ['tiles-2'] });
    expect(files).toContain(tile);
    publish(out);
    expect([entry()?.tiles.set, (await run()).state]).toStrictEqual([tile.split('/')[2], 'same']);
  });
});

describe('中身が同じでも、載せ直す（--republish）', () => {
  test('置き場所にあるものを、そのまま、全部そろえる。公式の画像は、頼まない。前の版と比べる確かめも、1つ前の一覧も、ふだんどおり', async () => {
    const { state, change, run, publish, images } = await settled();
    const keeps = async () => {
      const good = new Map(state.live);
      const { out, ...result } = await run({ republish: true });
      expect(images()).toBe(0);
      publish(out);
      expect(state.live).toStrictEqual(good);
      return [result.state, result.made, result.failed];
    };
    expect(await keeps()).toStrictEqual(['changed', [], []]);
    // 1つ前の一覧と、その中身も、持ったまま。
    const was = state.live.size;
    change({ warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    publish((await run()).out);
    expect(state.live.size).toBe(was + 1);
    expect(await keeps()).toStrictEqual(['changed', [], []]);
    // 公式が、急に減らして返しても、入れない（名指しとは、違う）。
    change({ warps: fakeMap().warps.slice(0, 5) });
    expect(await keeps()).toStrictEqual(['changed', [], [expect.stringMatching(/^warps-2：/)]]);
  });

  test('置き場所に無いものがあれば、取り直し方を言って、済まない。止めている・一覧が無いときは、頼まれても、載せ直さない', async () => {
    const { state, run } = await settled();
    const good = new Map(state.live);
    state.live.delete([...good.keys()].find((path) => path.startsWith('/tiles/')) ?? '');
    expect((await run()).state).toBe('same');
    await expect(run({ republish: true })).rejects.toThrow(/置き場所(?:に|の).*--again/);
    state.live = new Map(good);
    state.kinds = stop('feature-stopped');
    expect(await run({ republish: true })).toMatchObject({ state: 'stopped', files: [] });
    state.kinds = { at: null, kinds: {} };
    state.live.clear();
    await expect(run({ republish: true })).rejects.toThrow('置き場所に、一覧がありません');
  });
});

describe('長くかかるあいだに、変わったら', () => {
  test('止められた・分類が変わった・ほかで載せられたなら、載せない', async () => {
    const { approve, state, change, run, publish } = await settled();
    change({ version: versionOf(2), warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    /** 公式のタイルを取り始めたら、1度だけ、何かを起こす。 */
    const during = (happen: () => void) => {
      let done = false;
      state.before = (url) => {
        if (done || !url.includes(versionOf(2))) return;
        done = true;
        happen();
      };
    };
    during(() => (state.kinds = stop('feature-stopped')));
    expect((await run()).state).toBe('stopped');
    approve({});
    during(() => approve({ 878: 'normal' }));
    await expect(run()).rejects.toThrow('変わりました');
    const other = await run();
    during(() => publish(other.out));
    await expect(run()).rejects.toThrow('変わりました');
  });

  test('始めから止めていれば（地図・サイト）、何も聞かず、何も書かない', async () => {
    const { state, asked, run } = await settled();
    for (const error of ['feature-stopped', 'maintenance']) {
      state.kinds = stop(error);
      const result = await run();
      expect([result.state, result.files, [...new Set(asked)]]).toStrictEqual(['stopped', [], [`${SITE}/api/map/kinds`]]);
    }
  });
});

test('作り方の番号が変わったら（道具の記録が、前の番号）、全部を、取り直して、作り直す', async () => {
  const { state, change, run, publish, images } = await settled();
  const record = JSON.parse(new TextDecoder().decode(state.live.get('/make.json'))) as { form: number };
  state.live.set('/make.json', new TextEncoder().encode(JSON.stringify({ ...record, form: record.form - 1 })));
  const { state: answer, made, out } = await run();
  expect([answer, made, images()]).toStrictEqual(['changed', [], 11]);
  // 隠している種類の区分は、番号が変わっても、覚えている。
  change({ enemies: [...untagged(fakeMap().enemies, 55), { id: 1, label: 56, x: 0, y: 0, type: 47 }] });
  expect(await run()).toMatchObject({ failed: [], dropped: ['55'] });
  change({ enemies: fakeMap().enemies });
  publish(out);
  expect([(await run()).state, images()]).toStrictEqual(['same', 0]);
});

test('作り方の番号が変わった回は、直した絵が、どれも変わるので、入れ替わったとは見ない', async () => {
  const { state, run } = await settled();
  const record = JSON.parse(new TextDecoder().decode(state.live.get('/make.json'))) as { form: number };
  state.live.set('/make.json', new TextEncoder().encode(JSON.stringify({ ...record, form: record.form - 1 })));
  const other = { floor: new Uint8Array(await drawPicture(100, 100, 7)), kind: new Uint8Array(await drawPicture(200, 200, 7)) };
  state.official = (url) => (url.pathname.endsWith('.png') ? new Response(url.pathname.includes('floor') ? other.floor : other.kind) : null);
  expect(await run()).toMatchObject({ state: 'changed', made: ['floors-2', 'warps-2', 'enemies-2'], failed: [] });
});

test('公式の版だけが上がって、絵が同じなら、1度だけ載せ直す（毎週、取り直さない）', async () => {
  const { change, run, publish, images } = await settled();
  change({ version: versionOf(2) });
  const { state: answer, made, failed, out } = await run();
  expect([answer, made, failed, images()]).toStrictEqual(['changed', [], [], 5]);
  publish(out);
  expect([(await run()).state, images()]).toStrictEqual(['same', 0]);
});

test('サイトの答えた分類が、敵の印に効く（普通と決めた種類は、出なくなる）', async () => {
  const { approve, run, publish, entry, textOf } = await settled();
  approve({ 878: 'normal' });
  const { made, out } = await run();
  publish(out);
  expect([made, mapEnemiesSchema.parse(JSON.parse(textOf(entry()?.enemies ?? ''))).kinds.map(({ id }) => id)]).toStrictEqual([['enemies-2'], ['149']]);
});

describe('追加の分類と、敵の種類の知らせ（DK-0117）', () => {
  const kindsOf = ({ textOf, entry }: ReturnType<typeof world>) => mapEnemiesSchema.parse(JSON.parse(textOf(entry()?.enemies ?? ''))).kinds.map(({ id, elite }) => [id, elite]);
  const many = [...fakeMap().enemies, ...Array.from({ length: 700 }, (_, i) => ({ id: 5000 + i, label: 901, x: i, y: 7 })), ...[902, 903, 904].map((label, i) => ({ id: 6000 + i, label, x: i, y: 9 }))];
  /** 走らせて、載せる。 */
  const week = async (made: ReturnType<typeof world>, over: Partial<MakeOptions> = {}) => {
    const { out, work: _work, files: _files, ...result } = await made.run(over);
    if (result.state === 'changed') made.publish(out);
    return result;
  };

  test('承認すると、隠れる。取り消すと、また出る（数百の印が戻っても、確かめで止まらない）。使った承認を、記録に残す', async () => {
    const made = await settled([], { enemies: many });
    const all = [['149', true], ['878', false], ['901', false], ['902', false], ['903', false], ['904', false]];
    expect(kindsOf(made)).toStrictEqual(all);
    made.approve({ 901: 'normal', 902: 'elite', 903: 'elite', 904: 'elite' });
    expect(await week(made)).toMatchObject({ state: 'changed', made: ['enemies-2'], failed: [], told: [] });
    expect([kindsOf(made), made.record().extra]).toStrictEqual([[['149', true], ['878', false], ['902', true], ['903', true], ['904', true]], made.state.kinds]);
    expect((await week(made)).state).toBe('same');
    made.approve({});
    expect(await week(made)).toMatchObject({ state: 'changed', failed: [], told: [expect.stringContaining('901「種類901」 印 700（地図 2 700）'), expect.stringContaining('902'), expect.stringContaining('903'), expect.stringContaining('904')] });
    expect(kindsOf(made)).toStrictEqual(all);
    expect((await week(made)).state).toBe('same');
  });

  test('サイトの答えが、前の回に使った承認より古ければ（前の版のサイト・前の時点に戻した共有のデータ）、前の回のものを使い続けて、1度だけ知らせる。決め直せば、新しいほう', async () => {
    const made = await settled([], { enemies: many });
    made.approve({ 901: 'normal' });
    const early = made.state.kinds;
    made.approve({ 901: 'normal', 902: 'elite' });
    const used = made.state.kinds;
    await week(made);
    for (const [i, answer] of [() => Response.json({ kinds: {} }), { at: null, kinds: {} }, early].entries()) {
      made.state.kinds = answer;
      const result = await week(made);
      expect([result.state, result.failed, result.told.map((line) => line.slice(0, 12))], String(i)).toStrictEqual(i === 0 ? ['changed', [], ['サイトの答えた追加の分類']] : ['same', [], []]);
      expect([kindsOf(made).map(([id]) => id), made.record().extra], String(i)).toStrictEqual([['149', '878', '902', '903', '904'], used]);
    }
    made.approve({});
    expect(await week(made)).toMatchObject({ state: 'changed', failed: [] });
    expect([kindsOf(made).length, made.record().extra.kinds]).toStrictEqual([6, {}]);
  });

  test('はじめて載せる回は、知らせない（全部が、新しい）。記録には出る', async () => {
    const made = world();
    expect(await week(made, { first: true })).toMatchObject({ failed: [], told: [] });
    expect(made.said.join('\n')).toContain('区分の無い種類（そのまま、出ます）：878（名前なし） 印 4（地図 2 4）。');
    expect(made.record().noticed).toStrictEqual(['none:878']);
  });

  test('隠していた普通の種類の番号が付け替わって、区分も無いとき、増えたことを、番号・名前・印の数・地図で知らせる。次の週は、もう知らせない', async () => {
    const made = await settled('7');
    const moved = fakeMap().enemies.map(({ type, ...point }) => (point.label === 55 ? { ...point, label: 955 } : type === undefined ? point : { ...point, type }));
    for (const id of ['2', '7']) made.change({ enemies: [...moved, { id: 7000, label: 57, x: 0, y: 1, type: 47 }] }, id);
    const { state, failed, told } = await week(made);
    expect([state, failed, told]).toStrictEqual(['changed', [], ['区分の無い種類（そのまま、出ます）：955「種類955」 印 12（地図 2 6・地図 7 6）']]);
    expect(await week(made)).toMatchObject({ state: 'same', told: [] });
    // 1つの種類が、増えて、消えて、また現れたら、また知らせる。
    const plain = made.state.maps.get('2')?.enemies ?? [];
    for (const [enemies, count] of [[[...plain, { id: 7001, label: 956, x: 0, y: 2 }], 1], [plain, 0], [[...plain, { id: 7001, label: 956, x: 0, y: 2 }], 1]] as const) {
      made.change({ enemies: [...enemies] });
      expect(await week(made)).toMatchObject({ state: 'changed', failed: [], told: Array.from({ length: count }, () => expect.stringContaining('956') as string) });
    }
  });

  test('公式の名前が変わったら、分類を使わずに出して、知らせる。公式が、あとから区分を付けたら、公式のとおりにして、違えば知らせる。公式から消えても、知らせる', async () => {
    const made = await settled([], { enemies: many });
    made.approve({ 901: 'normal', 902: 'elite', 903: 'elite', 904: 'boss' });
    await week(made);
    made.change({ names: { 901: '別の敵' } });
    const renamed = await week(made);
    // 数百の印が、1度に戻るなら、止めて、前のまま。わけは、記録に出る。新しい名前で承認し直せば、進む。
    expect([renamed.state, renamed.failed, renamed.told]).toStrictEqual(['same', ['enemies：敵の印が、増えすぎている（46 → 746）'], []]);
    expect(made.said.join('\n')).toContain('使っていない種類：901「別の敵」 印 700');
    made.state.kinds = { at: 5000, kinds: { ...(made.state.kinds as ApprovedKinds).kinds, 901: { name: '別の敵', class: 'elite' } } };
    expect([(await week(made)).failed, kindsOf(made)[2]]).toStrictEqual([[], ['901', true]]);
    made.state.kinds = { at: 6000, kinds: { ...(made.state.kinds as ApprovedKinds).kinds, 901: { name: '種類901', class: 'normal' } } };
    made.change({ names: {} });
    expect([(await week(made)).failed, kindsOf(made).length]).toStrictEqual([[], 4]);
    made.change({ names: { 902: '別の敵' } });
    const other = await week(made);
    expect([other.failed, other.told, kindsOf(made)]).toStrictEqual([[], ['公式の名前が変わったので、追加の分類（精鋭）を、使っていない種類：902「別の敵」 印 1（地図 2 1）。前の名前は、「種類902」'], [['149', true], ['878', false], ['902', false], ['903', true]]]);
    // また、ほかの名前になったら、また知らせる。
    made.change({ names: { 902: 'もっと別の敵' } });
    expect((await week(made)).told).toStrictEqual([expect.stringContaining('902「もっと別の敵」')]);
    // 903：同じ区分が付いた（知らせない）。904：違う区分が付いた。902：消えた。
    made.change({ names: {}, enemies: many.flatMap((point) => (point.label === 902 ? [] : point.label === 903 || point.label === 904 ? { ...point, type: 48 } : point)) });
    const later = await week(made);
    expect([later.failed, later.told]).toStrictEqual([[], ['公式の区分（精鋭。こちらを使います）が、追加の分類（ボス）と違う種類：904「種類904」 印 1（地図 2 1）', '追加の分類（精鋭）があるのに、公式から消えた種類：902「種類902」']]);
    expect(kindsOf(made)).toStrictEqual([['149', true], ['878', false], ['903', true], ['904', true]]);
    expect(await week(made)).toMatchObject({ state: 'same', told: [] });
    // 公式の区分が、また別の（追加の分類と違う）区分に変わったら、また知らせる。
    made.change({ enemies: many.flatMap((point) => (point.label === 902 ? [] : point.label === 903 ? { ...point, type: 48 } : point.label === 904 ? { ...point, type: 47 } : point)) });
    expect((await week(made)).told).toStrictEqual([expect.stringContaining('公式の区分（普通。こちらを使います）が、追加の分類（ボス）と違う種類：904')]);
  });

  test('名前だけを直して承認し直した種類（分けは同じ）は、前の版との比べで、数えないものにしない。印が増えすぎれば、止まる', async () => {
    const made = await settled([], { enemies: many });
    made.approve({ 901: 'normal', 902: 'elite' });
    await week(made);
    const { kinds } = made.state.kinds as ApprovedKinds;
    made.state.kinds = { at: 5000, kinds: { ...kinds, 902: { name: '別の敵', class: 'elite' } } };
    const more = Array.from({ length: 600 }, (_, i) => ({ id: 8000 + i, label: 902, x: i, y: 11 }));
    made.change({ names: { 902: '別の敵' }, enemies: [...many, ...more] });
    expect((await week(made)).failed).toStrictEqual(['enemies：敵の印が、増えすぎている（47 → 647）']);
    made.change({ names: { 902: '別の敵' }, enemies: many });
    expect([(await week(made)).failed, made.record().extra.kinds['902']]).toStrictEqual([[], { name: '別の敵', class: 'elite' }]);
  });

  test('敵の印を、前のままにした回は、使った承認も、知らせたことも、区分が外れた種類も、進めない', async () => {
    const made = await settled([], { enemies: many });
    made.approve({ 901: 'normal' });
    made.change({ enemies: [...untagged(many, 55), { id: 1, label: 56, x: 0, y: 0, type: 47 }] });
    await week(made);
    const before = made.record();
    made.approve({ 901: 'normal', 902: 'elite' });
    // 印が、ほとんど消えた。ワープは、進む。
    made.change({ enemies: fakeMap().enemies.filter((point) => point.label !== 149 || point.id < 1010), warps: [...fakeMap().warps, { id: 9000, label: 3, x: 5, y: 5 }] });
    expect(await week(made)).toMatchObject({ state: 'changed', made: ['warps-2'], failed: [expect.stringContaining('enemies：')], told: [] });
    expect([made.record().extra, made.record().noticed, made.record().lapsed, before.lapsed]).toStrictEqual([before.extra, before.noticed, ['55'], ['55']]);
  });

  test('記録に、区分が外れた種類・使った承認・知らせたことの欄が無い・読めないときも、ほかの欄は使う（絵とタイルを、取り直さない）。欄は、1度で書き直す', async () => {
    const made = await settled([], { enemies: many });
    made.approve({ 901: 'normal' });
    made.change({ enemies: [...untagged(many, 55), { id: 1, label: 56, x: 0, y: 0, type: 47 }] });
    await week(made);
    const right = made.record();
    expect([right.lapsed, right.extra, right.noticed?.length]).toStrictEqual([['55'], made.state.kinds, 4]);
    for (const [field, odd] of [['lapsed', [5, ['55', 7], null]], ['extra', [5, { at: 'x', kinds: {} }, null]], ['noticed', [5, [1]]]] as const) {
      for (const value of [undefined, ...odd]) {
        made.state.live.set('/make.json', new TextEncoder().encode(JSON.stringify({ ...right, [field]: value })));
        const again = await week(made);
        const which = `${field} ${JSON.stringify(value)}`;
        expect([again.state, again.made, again.failed, made.images(), made.said.join().includes('道具の記録が、読めません')], which).toStrictEqual(['changed', [], [], 0, false]);
        expect([made.record(), (await week(made)).state], which).toStrictEqual([right, 'same']);
      }
    }
  });

  test('記録に、この欄が無い・読めないときは、前に出していた種類かどうかで、新しいものを見分ける', async () => {
    const made = await settled([], { enemies: many });
    for (const noticed of [undefined, 5]) {
      const { extra: _extra, noticed: _noticed, ...rest } = made.record();
      made.state.live.set('/make.json', new TextEncoder().encode(JSON.stringify({ ...rest, ...(noticed === undefined ? {} : { noticed }) })));
      made.change({ enemies: [...many, { id: 7001, label: 905, x: 1, y: 2 }] });
      const { out: _out, told } = await made.run();
      expect(told, String(noticed)).toStrictEqual([expect.stringContaining('905')]);
    }
  });
});

test('道具の記録が読めなければ、全部を取り直して、直る。敵の種類の、前の区分が分からないことを、言う', async () => {
  const { state, run, publish, images, said } = await settled();
  const unknown = '前の回までの、敵の種類の区分が分からない';
  for (const lost of ['{}', null]) {
    if (lost === null) state.live.delete('/make.json');
    else state.live.set('/make.json', new TextEncoder().encode(lost));
    const { state: answer, made, out } = await run();
    expect([answer, made, images()]).toStrictEqual(['changed', [], 11]);
    expect(said.join()).toContain(unknown);
    publish(out);
    expect([(await run()).state, images()]).toStrictEqual(['same', 0]);
    expect(said.join()).not.toContain(unknown);
  }
});

test('道具の記録の、ほかの欄だけが読めないときは、敵の種類の、前の区分を、忘れない', async () => {
  const { state, change, run, textOf, said } = await settled();
  const { before: _, ...rest } = JSON.parse(textOf('/make.json')) as { before: unknown };
  state.live.set('/make.json', new TextEncoder().encode(JSON.stringify(rest)));
  change({ enemies: [...untagged(fakeMap().enemies, 55), { id: 1, label: 56, x: 0, y: 0, type: 47 }] });
  expect(await run()).toMatchObject({ failed: [], dropped: ['55'] });
  expect(said.join()).not.toContain('道具の記録が、読めません');
});
