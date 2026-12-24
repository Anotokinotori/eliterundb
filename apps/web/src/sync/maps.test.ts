import { type MapEntry, mapCellAt, type MapTiles } from '@eliterundb/domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeClock, tick } from './fakes.ts';
import { type MapGot, Maps, MAPS_GAP_MS, MAPS_MAX_BYTES, type MapsOptions, MAPS_PICTURE_SIDE, MAPS_STALE_MS, MAPS_TIMEOUT_MS } from './maps.ts';

// 地図の絵とデータの、画面の側（DK-0113・DK-0115・DK-0122）。置き場所・時計・止めているかは、にせもの。

const START = 1_800_000_000_000;
const PLACE = 'https://mapdata.some-name.workers.dev';
const HASH = '0123456789abcdef';
const TILES: MapTiles = { set: `2-${HASH}`, origin: [100, 100], size: [512, 256], zooms: [0, 0], colors: ['#296873'], cells: ['.a'] };
const entryOf = (id: string, over: object = {}) => ({ id, name: `地図${id}`, tiles: { ...TILES, set: `${id}-${HASH}` }, floors: `/floors/${id}-${HASH}.json`, warps: `/warps/${id}-${HASH}.json`, enemies: `/enemies/${id}-${HASH}.json`, ...over }) as unknown as MapEntry;
const WARPS = { warps: [{ id: '3', kind: 'waypoint', x: 1, y: 2, depth: 'surface', floor: null, place: null }] };
const FLOORS = { groups: [{ id: '1', floors: [{ id: '10', name: '試験_B1', short: 'B1', picture: null, box: null }] }] };
const ENEMIES = { kinds: [{ id: '149', name: '試験の敵', elite: true, picture: null, marks: [[1, 2]] }] };

/** 縦横だけを書いた、にせの WebP（VP8L の頭と、`body`）。中は、解けない。 */
function webp(width: number, height: number, body = 'picture', length = 25 + body.length): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(length);
  data.set(new TextEncoder().encode('RIFF....WEBPVP8L....'));
  data.set(new TextEncoder().encode(body), 25);
  const view = new DataView(data.buffer);
  view.setUint32(4, length - 8, true);
  view.setUint8(20, 0x2f);
  view.setUint32(21, (width - 1) | ((height - 1) << 14), true);
  return data;
}
const TILE = webp(256, 256);

function bench({ origin: place = PLACE }: { readonly origin?: string | null } = {}) {
  const clock = new FakeClock(START);
  const asked: { readonly path: string; readonly cache: RequestCache | undefined; readonly signal: AbortSignal }[] = [];
  /** 置き場所にあるもの（道 → 答え）。 */
  const store = new Map<string, () => Response | Promise<Response>>();
  const network = { down: false, before: (_path: string): void => {} };
  /** ブラウザの控え（一覧だけ）。 */
  const kept = { index: null as string | null };
  const switches = { on: true, heard: new Set<() => void>() };
  /** 端末の覚え。`broken` なら、触るたびに投げる（使わせないブラウザ）。 */
  const memory = { kept: new Map<string, string>(), broken: false };
  const touch = <T>(work: () => T): T => {
    if (memory.broken) throw new DOMException('denied', 'SecurityError');
    return work();
  };
  const publish = (...maps: MapEntry[]): void => {
    store.set('/maps.json', () => Response.json({ maps }));
    for (const { floors, warps, enemies } of maps) {
      store.set(floors, () => Response.json(FLOORS));
      store.set(warps, () => Response.json(WARPS));
      if (enemies !== null) store.set(enemies, () => Response.json(ENEMIES));
    }
  };
  const options: MapsOptions = {
    clock,
    origin: place,
    memory: {
      getItem: (name) => touch(() => memory.kept.get(name) ?? null),
      setItem: (name, value) => touch(() => void memory.kept.set(name, value)),
      removeItem: (name) => touch(() => void memory.kept.delete(name)),
    },
    materials: {
      on: () => switches.on,
      subscribe: (heard) => {
        switches.heard.add(heard);
        return () => void switches.heard.delete(heard);
      },
    },
    fetch: async (url, init) => {
      const { origin, pathname } = new URL(url);
      expect(origin).toBe(PLACE);
      expect(init).toMatchObject({ credentials: 'omit', redirect: 'error' });
      asked.push({ path: pathname, cache: init.cache, signal: init.signal as AbortSignal });
      network.before(pathname);
      if (init.cache === 'force-cache' && kept.index !== null) return new Response(kept.index);
      if (network.down) throw new TypeError('Failed to fetch');
      return (store.get(pathname) ?? (() => new Response(null, { status: 404 })))();
    },
  };
  /** 同じ端末で、もう1つ開いた画面。 */
  const tab = (over: Partial<MapsOptions> = {}) => new Maps({ ...options, ...over });
  const maps = tab();
  const turn = (on: boolean): void => {
    switches.on = on;
    for (const heard of switches.heard) heard();
  };
  const paths = () => asked.splice(0).map(({ path, cache }) => (cache === 'default' ? path : `${path} ${cache}`));
  return { clock, asked, store, network, kept, memory, publish, maps, tab, turn, paths };
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await tick();
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('地図の一覧', () => {
  it('使い始めるまでは、要求を出さない。使い始めると、取って、知らせる。変わるまで、同じ値を返す', async () => {
    const { maps, publish, paths } = bench();
    publish(entryOf('2'), entryOf('7'));
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.wake();
    expect([paths(), maps.shown()]).toStrictEqual([[], { state: 'waiting' }]);
    await Promise.all([maps.open(), maps.open()]);
    expect([paths(), heard.mock.calls.length]).toStrictEqual([['/maps.json'], 1]);
    const shown = maps.shown();
    if (shown.state !== 'ready') throw new Error(shown.state);
    expect(shown.maps.map(({ id, name }) => [id, name])).toStrictEqual([['2', '地図2'], ['7', '地図7']]);
    expect(maps.shown()).toBe(shown);
    const [first] = shown.maps;
    expect(first && mapCellAt(first.tiles, 0, 0, 0)).toStrictEqual({ kind: 'picture', path: `/tiles/2-${HASH}/0/0_0.webp` });
  });

  it('古くなるまでは、聞き直さない。古くなれば、画面に戻ったときに。中身が同じなら、知らせない。変われば、新しいもの', async () => {
    const { clock, maps, publish, paths } = bench();
    publish(entryOf('2'));
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.open();
    const shown = maps.shown();
    clock.set(START + MAPS_STALE_MS - 1);
    await maps.wake();
    await maps.open();
    expect(paths()).toHaveLength(1);
    clock.set(START + MAPS_STALE_MS);
    await maps.wake();
    expect([paths(), heard.mock.calls.length, maps.shown() === shown]).toStrictEqual([['/maps.json'], 1, true]);
    publish(entryOf('2'), entryOf('7'));
    clock.set(START + MAPS_STALE_MS * 2);
    await maps.wake();
    expect([paths().length, heard.mock.calls.length, maps.shown()]).toMatchObject([1, 2, { state: 'ready', maps: [{ id: '2' }, { id: '7' }] }]);
    // 端末の時計が、戻っても、聞く。
    clock.set(START - 1);
    await maps.wake();
    expect(paths()).toHaveLength(1);
  });

  it('届かなければ、ブラウザの控えから。控えも無ければ、offline。つながったら、すぐ取り直す', async () => {
    const { maps, network, kept, publish, paths } = bench();
    publish(entryOf('2'));
    network.down = true;
    await maps.open();
    expect([paths(), maps.shown()]).toStrictEqual([['/maps.json', '/maps.json force-cache'], { state: 'offline' }]);
    kept.index = JSON.stringify({ maps: [entryOf('9')] });
    await maps.wake();
    expect(maps.shown()).toMatchObject({ state: 'ready', maps: [{ id: '9' }] });
    paths();
    network.down = false;
    await maps.wake();
    expect([paths(), maps.shown()]).toMatchObject([['/maps.json'], { state: 'ready', maps: [{ id: '2' }] }]);
  });

  it('おかしな答え（別のページ・形の違うもの・無い・不調）では、前の一覧のまま。はじめてなら、offline', async () => {
    const answers = [() => new Response('<!doctype html>'), () => Response.json({ maps: [] }), () => Response.json(null), () => new Response(null, { status: 404 }), () => new Response(null, { status: 503 })];
    for (const [i, answer] of answers.entries()) {
      const { clock, maps, store, publish } = bench();
      store.set('/maps.json', answer);
      await maps.open();
      expect(maps.shown(), `${i}`).toStrictEqual({ state: 'offline' });
      publish(entryOf('2'));
      await maps.wake();
      const shown = maps.shown();
      expect(shown.state, `${i}`).toBe('ready');
      store.set('/maps.json', answer);
      clock.set(START + MAPS_STALE_MS);
      await maps.wake();
      expect(maps.shown(), `${i}`).toBe(shown);
    }
  });

  it('置き場所が分からなければ、要求を出さずに、offline', async () => {
    const { maps, asked } = bench({ origin: null });
    await maps.open();
    expect([maps.shown(), await maps.warps(entryOf('2')), await maps.picture('/pictures/x.webp'), asked.length]).toStrictEqual([{ state: 'offline' }, { type: 'offline' }, { type: 'offline' }, 0]);
  });
});

describe('階・ワープ・敵の印', () => {
  it('一覧の1枚から引く。2度めは、通信しない。敵の印をまだ組めていない地図では、空', async () => {
    const { maps, publish, paths } = bench();
    const [teyvat, bare] = [entryOf('2'), entryOf('7', { enemies: null })];
    publish(teyvat, bare);
    for (let i = 0; i < 2; i++) expect([await maps.floors(teyvat), await maps.warps(teyvat), await maps.enemies(teyvat), await maps.enemies(bare)]).toStrictEqual([{ type: 'ok', value: FLOORS }, { type: 'ok', value: WARPS }, { type: 'ok', value: ENEMIES }, { type: 'ok', value: { kinds: [] } }]);
    expect(paths()).toStrictEqual([teyvat.floors, teyvat.warps, teyvat.enemies]);
  });

  it('届かない・途中の何かが代わりに答えた、は、offline。覚えないので、次は、取れる', async () => {
    const { clock, maps, store, network, publish } = bench();
    const map = entryOf('2');
    publish(map);
    await maps.open();
    network.down = true;
    expect(await maps.warps(map)).toStrictEqual({ type: 'offline' });
    network.down = false;
    for (const answer of [() => new Response('<!doctype html>'), () => Response.json({ warps: [{ id: 3 }] }), () => new Response(null, { status: 500 })]) {
      store.set(map.warps, answer);
      // どの答えのあとも、引き直せるように、知らせる予定が入る。
      await maps.wake();
      expect(clock.planned()).toStrictEqual([]);
      expect([await maps.warps(map), clock.planned()]).toStrictEqual([{ type: 'offline' }, [START + MAPS_GAP_MS]]);
    }
    publish(map);
    expect(await maps.warps(map)).toStrictEqual({ type: 'ok', value: WARPS });
  });
});

describe('絵', () => {
  const PATH = `/tiles/2-${HASH}/0/0_0.webp`;
  const bytes = async (got: MapGot<Blob>) => (got.type === 'ok' ? (await got.value.text()).slice(25) : got.type);

  it('無い、と返ってきたら、控えを使わずに、もう1度。あれば、それを返す（ブラウザが、載せた直後の 404 を、控えている）', async () => {
    const { maps, store, publish, paths } = bench();
    publish(entryOf('2'));
    let times = 0;
    store.set(PATH, () => (times++ === 0 ? new Response(null, { status: 404 }) : new Response(TILE)));
    expect(await bytes(await maps.picture(PATH))).toBe('picture');
    expect(paths()).toStrictEqual([PATH, `${PATH} reload`]);
  });

  it('2度とも無ければ、missing。一覧を取り直す（続けて会っても、間をあける）', async () => {
    const { clock, maps, publish, paths } = bench();
    publish(entryOf('2'));
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.open();
    publish(entryOf('2'), entryOf('7'));
    paths();
    clock.set(START + MAPS_GAP_MS);
    expect((await Promise.all([maps.picture(PATH), maps.picture(PATH)])).map(({ type }) => type)).toStrictEqual(['missing', 'missing']);
    await settle();
    expect([paths().filter((path) => path === '/maps.json').length, heard.mock.calls.length]).toStrictEqual([1, 2]);
    expect(maps.shown()).toMatchObject({ maps: [{ id: '2' }, { id: '7' }] });
    await maps.picture(PATH);
    await settle();
    expect(paths()).toStrictEqual([PATH, `${PATH} reload`]);
  });

  it('開いたばかりに会ったら、間があくまで待って、1度だけ取り直す。一覧が同じでも、知らせるので、引き直せる（載せた直後の、短い 404 で、穴が残らない）', async () => {
    const { clock, maps, store, publish, paths } = bench();
    publish(entryOf('2'));
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.open();
    clock.set(START + 1000);
    for (let i = 0; i < 2; i++) expect((await Promise.all([maps.picture(PATH), maps.picture(PATH)])).map(({ type }) => type)).toStrictEqual(['missing', 'missing']);
    await settle();
    expect([paths().filter((path) => path === '/maps.json').length, heard.mock.calls.length, clock.planned()]).toStrictEqual([1, 1, [START + MAPS_GAP_MS]]);
    const wait = async (now: number): Promise<void> => {
      clock.set(now);
      clock.due(now)?.run();
      await settle();
    };
    await wait(START + MAPS_GAP_MS);
    expect([paths(), heard.mock.calls.length, clock.planned()]).toStrictEqual([['/maps.json'], 2, []]);
    // まだ無ければ、また、前の2倍の間をあけて。
    expect(await bytes(await maps.picture(PATH))).toBe('missing');
    store.set(PATH, () => new Response(TILE));
    paths();
    await wait(START + 3 * MAPS_GAP_MS);
    expect([paths(), heard.mock.calls.length]).toStrictEqual([['/maps.json'], 3]);
    expect([await bytes(await maps.picture(PATH)), clock.planned()]).toStrictEqual(['picture', []]);
  });

  it('届かなかったあとも、間をあけて、知らせる（引き直せる）。画面に戻った・つながったときは、待たずに。引けなかったものが無ければ、知らせない', async () => {
    const { clock, maps, network, store, publish, paths } = bench();
    publish(entryOf('2'));
    store.set(PATH, () => new Response(TILE));
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.wake();
    await maps.open();
    network.down = true;
    expect((await Promise.all([maps.picture(PATH), maps.picture(PATH)])).map(({ type }) => type)).toStrictEqual(['offline', 'offline']);
    expect([heard.mock.calls.length, clock.planned()]).toStrictEqual([1, [START + MAPS_GAP_MS]]);
    network.down = false;
    paths();
    await maps.wake();
    expect([heard.mock.calls.length, clock.planned(), paths()]).toStrictEqual([2, [], []]);
    expect(await bytes(await maps.picture(PATH))).toBe('picture');
    await maps.wake();
    expect(heard).toHaveBeenCalledTimes(2);
    // つながったと、ブラウザが知らせないとき（一覧も、まだ届かない）。
    network.down = true;
    await maps.picture(PATH);
    paths();
    clock.set(START + MAPS_GAP_MS);
    clock.due(START + MAPS_GAP_MS)?.run();
    await settle();
    expect([paths(), heard.mock.calls.length, clock.planned(), maps.shown().state]).toStrictEqual([['/maps.json'], 3, [], 'ready']);
    // 画面に戻って知らせるのと、取り直しが重なっても、1度だけ。
    await maps.picture(PATH);
    clock.set(START + 3 * MAPS_GAP_MS);
    clock.due(START + 3 * MAPS_GAP_MS)?.run();
    await maps.wake();
    await settle();
    expect(heard).toHaveBeenCalledTimes(4);
  });

  it('渡すのは、WebP だけ。タイルは 256 四方、ほかの絵は 6000 画素まで。違えば、offline（引き直せる）', async () => {
    const other = '/pictures/0123456789abcdef.webp';
    const cases: [string, string, Uint8Array<ArrayBuffer> | string, string][] = [
      ['タイル', PATH, TILE, 'picture'],
      ['横が足りない', PATH, webp(255, 256), 'offline'],
      ['縦が大きい', PATH, webp(256, 257), 'offline'],
      ['ほかの絵', other, webp(MAPS_PICTURE_SIDE, 1), 'picture'],
      ['横が大きすぎる', other, webp(MAPS_PICTURE_SIDE + 1, 1), 'offline'],
      ['縦が大きすぎる', other, webp(1, MAPS_PICTURE_SIDE + 1), 'offline'],
      ['SVG', other, '<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"></svg>', 'offline'],
      ['空', other, '', 'offline'],
    ];
    for (const [what, path, body, want] of cases) {
      const { clock, maps, store } = bench();
      store.set(path, () => new Response(body, { headers: { 'content-type': 'image/svg+xml' } }));
      const got = await maps.picture(path);
      expect(await bytes(got), what).toBe(want);
      if (got.type === 'ok') expect(got.value.type, what).toBe('image/webp');
      else await vi.waitFor(() => expect(clock.planned().length + Number(maps.shown().state === 'offline'), what).toBeGreaterThan(0));
    }
  });

  it('大きさの上限：ちょうどまでは読み、1バイト越えたら、そこで受け取りをやめて、通信を切る（種類ごと）', async () => {
    const map = entryOf('2');
    const other = '/pictures/0123456789abcdef.webp';
    const spaces = (text: string, length: number): Uint8Array<ArrayBuffer> => {
      const data = new Uint8Array(length).fill(32);
      data.set(new TextEncoder().encode(text));
      return data;
    };
    const cases: [string, string, number, (length: number) => Uint8Array<ArrayBuffer>, (maps: Maps) => Promise<string>][] = [
      ['一覧', '/maps.json', MAPS_MAX_BYTES.index, (length) => spaces(JSON.stringify({ maps: [map] }), length), async (maps) => (await maps.open(), maps.shown().state)],
      ['データ', map.warps, MAPS_MAX_BYTES.data, (length) => spaces(JSON.stringify(WARPS), length), async (maps) => (await maps.warps(map)).type],
      ['タイル', PATH, MAPS_MAX_BYTES.tile, (length) => webp(256, 256, '', length), async (maps) => (await maps.picture(PATH)).type],
      ['ほかの絵', other, MAPS_MAX_BYTES.picture, (length) => webp(300, 200, '', length), async (maps) => (await maps.picture(other)).type],
    ];
    for (const [what, path, max, bodyOf, read] of cases) {
      const exact = bench();
      exact.store.set(path, () => new Response(bodyOf(max)));
      expect(['ok', 'ready'], what).toContain(await read(exact.maps));
      const over = bench();
      let sent = 0;
      // 終わらない答え。64 KiB ずつ、頼まれたぶんだけ送る（一覧は、控えからも読むので、1回ごとに数える）。
      over.store.set(path, () => ((sent = 0), new Response(new ReadableStream<Uint8Array<ArrayBuffer>>({ pull: (to) => (sent++, to.enqueue(spaces('', 65_536))) }), { headers: { 'content-length': '10' } })));
      expect(await read(over.maps), what).toBe('offline');
      expect(sent * 65_536, what).toBeLessThan(max + 4 * 65_536);
      expect(over.asked.find((one) => one.path === path)?.signal.aborted, what).toBe(true);
      const one = bench();
      one.store.set(path, () => new Response(bodyOf(max + 1)));
      expect(await read(one.maps), what).toBe('offline');
    }
  });

  it('無いままなら、一覧を取り直す間を、2倍ずつあける（1時間まで）。一覧が変われば、はじめの間に戻す', async () => {
    const { clock, maps, publish } = bench();
    publish(entryOf('2'));
    await maps.open();
    let at = START;
    /** 会って、待って、取り直す。返すのは、前からあけた間（分）。 */
    const next = async (): Promise<number> => {
      await maps.picture(PATH);
      const [when = 0, ...more] = clock.planned();
      expect(more).toStrictEqual([]);
      const gap = when - at;
      at = when;
      clock.set(at);
      clock.due(at)?.run();
      await settle();
      return gap / 60_000;
    };
    const gaps: number[] = [];
    for (let i = 0; i < 8; i++) gaps.push(await next());
    expect(gaps).toStrictEqual([1, 2, 4, 8, 16, 32, 60, 60]);
    // はじめの間が過ぎていても、いまの間があくまで、待つ。
    clock.set(at + MAPS_GAP_MS);
    publish(entryOf('9'));
    expect([await next(), await next(), await next()]).toStrictEqual([60, 1, 2]);
  });

  /** 引けないまま、4回、取り直す（次の間は、16 分になる）。 */
  const tryFourTimes = async ({ clock, maps }: Pick<ReturnType<typeof bench>, 'clock' | 'maps'>): Promise<void> => {
    for (let i = 0; i < 4; i++) {
      await maps.picture(PATH);
      const [at = 0] = clock.planned();
      clock.set(at);
      clock.due(at)?.run();
      await settle();
    }
  };

  it('長くなった間は、画面に戻った・開き直したときと、引けないものが無くなったときに、はじめに戻す', async () => {
    const { clock, maps, store, publish } = bench();
    publish(entryOf('2'));
    await maps.open();
    for (const back of [maps.wake, maps.open]) {
      await tryFourTimes({ clock, maps });
      await back();
      await maps.picture(PATH);
      expect(clock.planned()).toStrictEqual([clock.now() + MAPS_GAP_MS]);
    }
    // ほかの絵が、先に引けても、あとから引けても、引けないものが残っていれば、戻さない。
    const arrive: ((response: Response) => void)[] = [];
    store.set('/pictures/quick.webp', () => new Response(TILE));
    store.set('/pictures/slow.webp', () => new Promise((done) => void arrive.push(done)));
    await tryFourTimes({ clock, maps });
    const quick = maps.picture('/pictures/quick.webp');
    const slow = maps.picture('/pictures/slow.webp');
    store.set(PATH, () => quick.then(() => new Response(null, { status: 404 })));
    expect((await maps.picture(PATH)).type).toBe('missing');
    arrive[0]?.(new Response(TILE));
    expect([(await quick).type, (await slow).type, clock.planned()]).toStrictEqual(['ok', 'ok', [clock.now() + 16 * MAPS_GAP_MS]]);
    clock.set(clock.now() + 16 * MAPS_GAP_MS);
    clock.due(clock.now())?.run();
    await settle();
    store.set(PATH, () => new Response(TILE));
    expect((await maps.picture(PATH)).type).toBe('ok');
    store.delete(PATH);
    await maps.picture(PATH);
    expect(clock.planned()).toStrictEqual([clock.now() + MAPS_GAP_MS]);
    // 前の取り直しから、間がたっていれば、すぐに取り直す。それでも引けなければ、はじめの間から（すぐの1回は、数えない）。
    await maps.wake();
    clock.set(clock.now() + MAPS_GAP_MS);
    await maps.picture(PATH);
    await settle();
    expect(clock.planned()).toStrictEqual([]);
    await maps.picture(PATH);
    expect(clock.planned()).toStrictEqual([clock.now() + MAPS_GAP_MS]);
  });

  it('読めないままのものも、間を、2倍ずつあける', async () => {
    const { clock, maps, store, publish } = bench();
    const map = entryOf('2');
    publish(map);
    store.set(map.warps, () => Response.json({ warps: [{ id: 3 }] }));
    await maps.open();
    const gaps: number[] = [];
    for (let i = 0; i < 4; i++) {
      expect(await maps.warps(map)).toStrictEqual({ type: 'offline' });
      const [at = 0] = clock.planned();
      gaps.push((at - clock.now()) / MAPS_GAP_MS);
      clock.set(at);
      clock.due(at)?.run();
      await settle();
    }
    expect(gaps).toStrictEqual([1, 2, 4, 8]);
  });

  it('つながる前に出した一覧の要求が、届かずに終わったら、もう1度だけ聞く', async () => {
    const { maps, store, publish, turn, paths } = bench();
    const fail: ((reason: Error) => void)[] = [];
    store.set('/maps.json', () => new Promise((_, reject) => void fail.push(reject)));
    turn(false);
    await maps.open();
    turn(true);
    await settle();
    // つながった。前の要求は、まだ返らない（止まっていたので、控えの一覧も、使えない）。
    const waking = Promise.all([maps.wake(), maps.wake()]);
    publish(entryOf('2'));
    fail[0]?.(new TypeError('network changed'));
    await waking;
    expect([maps.shown().state, paths()]).toStrictEqual(['ready', ['/maps.json', '/maps.json']]);
  });

  it('一覧が新しければ、画面に戻ったとき、返っていない要求を待たずに、知らせる', async () => {
    const { clock, maps, store, publish, paths } = bench();
    publish(entryOf('2'));
    await maps.open();
    store.set('/maps.json', () => new Promise(() => {}));
    clock.set(START + MAPS_GAP_MS);
    paths();
    await maps.picture(PATH);
    const heard = vi.fn();
    maps.subscribe(heard);
    void maps.wake();
    await settle();
    expect([paths().at(-1), heard.mock.calls.length]).toStrictEqual(['/maps.json', 1]);
  });

  it('画面に戻ったとき、一覧が古ければ、取り直してから、1度だけ知らせる（前の一覧の道で、引き直させない）。開き直したときも、待たずに知らせる', async () => {
    const { clock, maps, publish, paths } = bench();
    publish(entryOf('2'));
    await maps.open();
    clock.set(START + MAPS_STALE_MS - 1);
    await maps.picture(PATH);
    await settle();
    await maps.picture(PATH);
    const heard: unknown[] = [];
    maps.subscribe(() => heard.push(maps.shown()));
    await maps.open();
    expect([heard.length, clock.planned()]).toStrictEqual([1, []]);
    await maps.picture(PATH);
    publish(entryOf('9'));
    clock.set(START + 2 * MAPS_STALE_MS);
    heard.length = 0;
    paths();
    await maps.wake();
    expect([heard, clock.planned(), paths()]).toStrictEqual([[maps.shown()], [], ['/maps.json']]);
    expect(maps.shown()).toMatchObject({ maps: [{ id: '9' }] });
  });

  it('長く無いあとに、止めて、直して、戻したら、前の長い予定を、持ちこさない', async () => {
    const { clock, maps, publish, turn } = bench();
    publish(entryOf('2'));
    await maps.open();
    await tryFourTimes({ clock, maps });
    await maps.picture(PATH);
    expect(clock.planned()).toStrictEqual([clock.now() + 16 * MAPS_GAP_MS]);
    turn(false);
    expect(clock.planned()).toStrictEqual([]);
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.wake();
    expect(heard).not.toHaveBeenCalled();
    publish(entryOf('9'));
    turn(true);
    await settle();
    await maps.picture(PATH);
    expect(clock.planned()).toStrictEqual([clock.now() + MAPS_GAP_MS]);
  });

  it('待っているあいだに止まったら、取り直さない。戻ったあとに会っても、また取り直す', async () => {
    const { clock, maps, publish, turn, paths } = bench();
    publish(entryOf('2'));
    await maps.open();
    await maps.picture(PATH);
    turn(false);
    paths();
    clock.set(START + MAPS_GAP_MS);
    clock.due(START + MAPS_GAP_MS)?.run();
    await settle();
    expect(paths()).toStrictEqual([]);
    turn(true);
    await settle();
    await maps.picture(PATH);
    expect([paths(), clock.planned()]).toStrictEqual([['/maps.json', PATH, `${PATH} reload`], [START + 2 * MAPS_GAP_MS]]);
  });

  it('呼んだ側がやめれば、cancelled。返らない答えは、時間で切って、offline。届かないときは、2度は頼まない', async () => {
    const { clock, asked, maps, store, network, publish, paths } = bench();
    publish(entryOf('2'));
    await maps.open();
    asked.length = 0;
    store.set(PATH, () => new Promise((_, reject) => { const { signal } = asked.at(-1) as { signal: AbortSignal }; signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); }));
    const caller = new AbortController();
    const first = maps.picture(PATH, caller.signal);
    await settle();
    caller.abort();
    // やめたものは、知らせる予定に入れない。
    expect([await first, await maps.picture(PATH, caller.signal), asked.length, clock.planned()]).toStrictEqual([{ type: 'cancelled' }, { type: 'cancelled' }, 1, []]);
    const second = maps.picture(PATH);
    await settle();
    const task = clock.due(START + MAPS_TIMEOUT_MS);
    expect(task?.at).toBe(START + MAPS_TIMEOUT_MS);
    task?.run();
    // 届かなかったものは、入れる。
    expect([await second, clock.planned()]).toStrictEqual([{ type: 'offline' }, [START + MAPS_GAP_MS]]);
    paths();
    network.down = true;
    expect([await maps.picture(PATH), paths()]).toStrictEqual([{ type: 'offline' }, [PATH]]);
  });
});

describe('まとめて止める', () => {
  it('止めていれば、要求を出さず、手元にあるものも、返さない。待っているあいだに止まっても。戻すと、一覧も中身も、取り直して、引ける', async () => {
    const { maps, network, publish, turn, paths } = bench();
    const map = entryOf('2');
    publish(map);
    const heard = vi.fn();
    maps.subscribe(heard);
    await maps.open();
    await maps.warps(map);
    paths();
    turn(false);
    expect([maps.shown(), heard.mock.calls.length]).toStrictEqual([{ state: 'stopped' }, 2]);
    await maps.open();
    expect([await maps.warps(map), await maps.floors(map), await maps.enemies(map), await maps.enemies(entryOf('7', { enemies: null })), await maps.picture('/pictures/x.webp'), paths()]).toStrictEqual([...Array.from({ length: 5 }, () => ({ type: 'stopped' })), []]);
    // 止めているあいだに、載せ直した。戻った瞬間から、前の一覧は、見せない。
    publish(entryOf('9'));
    turn(true);
    expect(maps.shown()).toStrictEqual({ state: 'waiting' });
    await settle();
    expect([paths(), maps.shown()]).toStrictEqual([['/maps.json'], { state: 'ready', maps: [entryOf('9')] }]);
    expect([await maps.warps(map), paths()]).toStrictEqual([{ type: 'ok', value: WARPS }, [map.warps]]);
    network.before = (path) => path === map.floors && turn(false);
    expect(await maps.floors(map)).toStrictEqual({ type: 'stopped' });
  });

  it('止まっているあいだに使い始めて、その瞬間に戻っても、一覧を取りに行く', async () => {
    const { maps, publish, turn, paths } = bench();
    publish(entryOf('2'));
    turn(false);
    const opening = maps.open();
    turn(true);
    await opening;
    await settle();
    expect([paths(), maps.shown().state]).toStrictEqual([['/maps.json'], 'ready']);
  });

  it('止める前に頼んだ一覧は、戻したあとに届いても、使わない。聞いている画面が無くても、同じ', async () => {
    const { maps, store, publish, turn, paths } = bench();
    const answers: ((value: Response) => void)[] = [];
    store.set('/maps.json', () => new Promise((done) => void answers.push(done)));
    void maps.open();
    await settle();
    turn(false);
    turn(true);
    await settle();
    expect([paths(), answers.length]).toStrictEqual([['/maps.json', '/maps.json'], 2]);
    answers[1]?.(Response.json({ maps: [entryOf('9')] }));
    await settle();
    answers[0]?.(Response.json({ maps: [entryOf('2')] }));
    await settle();
    expect(maps.shown()).toStrictEqual({ state: 'ready', maps: [entryOf('9')] });
    // 前の問いが終わっても、次の問いを、2つ重ねない。
    publish(entryOf('9'));
    paths();
    turn(false);
    turn(true);
    await Promise.all([maps.open(), maps.open()]);
    expect(paths()).toStrictEqual(['/maps.json']);
  });

  it('止める前の問いが、先に終わっても、いま待っている問いに、もう1つ重ねない', async () => {
    const { maps, store, turn, paths } = bench();
    const answers: ((value: Response) => void)[] = [];
    store.set('/maps.json', () => new Promise((done) => void answers.push(done)));
    void maps.open();
    await settle();
    turn(false);
    turn(true);
    await settle();
    answers[0]?.(Response.json({ maps: [entryOf('2')] }));
    await settle();
    void maps.open();
    await settle();
    expect([paths(), maps.shown().state]).toStrictEqual([['/maps.json', '/maps.json'], 'waiting']);
    answers[1]?.(Response.json({ maps: [entryOf('9')] }));
    await settle();
    expect(maps.shown()).toStrictEqual({ state: 'ready', maps: [entryOf('9')] });
  });

  it('戻ったときに、届かなければ、次に画面に戻ったとき、待たずに、取り直す', async () => {
    const { maps, network, kept, publish, turn, paths } = bench();
    publish(entryOf('2'));
    await maps.open();
    turn(false);
    network.down = true;
    turn(true);
    await settle();
    expect(maps.shown().state).toBe('offline');
    // 届かないまま、もう1度、止めて、戻した：前の「届かない」は、忘れる。
    turn(false);
    turn(true);
    expect(maps.shown().state).toBe('waiting');
    await settle();
    network.down = false;
    paths();
    await maps.wake();
    expect([paths(), maps.shown().state, kept.index]).toStrictEqual([['/maps.json'], 'ready', null]);
  });

  it('戻ったあとも、新しい一覧が届くまでは、控えのもの（一覧も絵も、直す前のものかもしれない）を、出さない。開いたままの画面でも、開き直した画面でも', async () => {
    const { maps, network, kept, memory, publish, tab, turn, paths } = bench();
    const old = entryOf('2');
    publish(old);
    kept.index = JSON.stringify({ maps: [old] });
    await maps.open();
    // 画像だけが、止まって、戻った（地図は、止まっていない）。
    turn(true);
    expect(memory.kept.size).toBe(0);
    turn(false);
    network.down = true;
    turn(true);
    await settle();
    paths();
    const again = tab();
    for (const one of [maps, again]) {
      await one.open();
      expect([paths(), one.shown()]).toStrictEqual([['/maps.json'], { state: 'offline' }]);
      // 前の一覧の道で引いても、同じ。頼みもしない。
      expect([await one.picture('/pictures/x.webp'), await one.warps(old), paths()]).toStrictEqual([{ type: 'offline' }, { type: 'offline' }, []]);
    }
    const fixed = entryOf('9');
    publish(fixed);
    network.down = false;
    for (const one of [maps, again]) {
      await one.wake();
      expect([one.shown(), await one.warps(fixed), memory.kept.size]).toStrictEqual([{ state: 'ready', maps: [fixed] }, { type: 'ok', value: WARPS }, 0]);
    }
    // 届いたあとは、また、控えから。
    kept.index = JSON.stringify({ maps: [fixed] });
    network.down = true;
    const later = tab();
    await later.open();
    expect(later.shown()).toStrictEqual({ state: 'ready', maps: [fixed] });
  });

  it('一覧の覚えが無くても、前の画面が見た「止まっている」が残っていれば、新しい一覧が届くまで、控えのものを出さない。届く前に閉じても、続く', async () => {
    const { network, kept, memory, publish, tab, turn } = bench();
    const old = entryOf('2');
    publish(old);
    kept.index = JSON.stringify({ maps: [old] });
    turn(false);
    // 戻ったのを見たほかのタブが、一覧の覚えを消したあと、また止まった。その間に、開き直した。
    memory.kept.clear();
    const again = tab();
    network.down = true;
    turn(true);
    await again.open();
    expect([again.shown(), await again.warps(old), [...memory.kept.keys()]]).toStrictEqual([{ state: 'offline' }, { type: 'offline' }, ['eliterundb:map-list']]);
    const later = tab();
    await later.open();
    expect(later.shown()).toStrictEqual({ state: 'offline' });
    const fixed = entryOf('9');
    publish(fixed);
    network.down = false;
    await later.wake();
    expect([later.shown(), memory.kept.size]).toStrictEqual([{ state: 'ready', maps: [fixed] }, 0]);
  });

  it('止まっているのを知らないタブが、前の一覧を取っても、端末の覚えは、消えない', async () => {
    const { network, kept, memory, publish, tab, turn } = bench();
    const old = entryOf('2');
    publish(old);
    kept.index = JSON.stringify({ maps: [old] });
    const unaware = tab({ materials: { on: () => true, subscribe: () => () => {} } });
    turn(false);
    await unaware.open();
    // 消えていないことは、戻す前に見る（戻すと、止まっているのを知っている画面が、書き直す）。
    expect([unaware.shown().state, [...memory.kept.keys()]]).toStrictEqual(['ready', ['eliterundb:map-list']]);
    turn(true);
    network.down = true;
    const again = tab();
    await again.open();
    expect(again.shown()).toStrictEqual({ state: 'offline' });
  });

  it('待っているあいだに、止めて、戻したら、その答えは、使わない', async () => {
    const { maps, store, publish, turn } = bench();
    const old = entryOf('2');
    publish(old);
    await maps.open();
    let answer: (value: Response) => void = () => {};
    store.set(old.warps, () => new Promise((done) => void (answer = done)));
    store.set('/maps.json', () => new Promise(() => {}));
    const got = maps.warps(old);
    await settle();
    turn(false);
    turn(true);
    answer(Response.json(WARPS));
    expect(await got).toStrictEqual({ type: 'offline' });
  });

  it('覚える所が使えなくても、そのタブでは、効く', async () => {
    const { maps, network, kept, memory, publish, tab, turn } = bench();
    memory.broken = true;
    publish(entryOf('2'));
    kept.index = JSON.stringify({ maps: [entryOf('2')] });
    const other = tab({ memory: null });
    for (const one of [maps, other]) await one.open();
    network.down = true;
    turn(false);
    turn(true);
    await settle();
    expect([maps.shown(), other.shown()]).toStrictEqual([{ state: 'offline' }, { state: 'offline' }]);
  });

  it('止まっているときに使い始めたら、戻ったときに、取りに行く。使い始めていなければ、行かない', async () => {
    for (const opened of [true, false]) {
      const { maps, publish, turn, paths } = bench();
      publish(entryOf('2'));
      turn(false);
      maps.subscribe(() => {});
      if (opened) await maps.open();
      expect(paths()).toStrictEqual([]);
      turn(true);
      await settle();
      expect([paths(), maps.shown().state]).toStrictEqual(opened ? [['/maps.json'], 'ready'] : [[], 'waiting']);
    }
  });
});

it('聞き手の誤りで、ほかの聞き手は、止まらない。やめた聞き手は、呼ばない', async () => {
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  const { maps, publish } = bench();
  publish(entryOf('2'));
  const [heard, left] = [vi.fn(), vi.fn()];
  maps.subscribe(() => {
    throw new Error('broken');
  });
  maps.subscribe(heard);
  maps.subscribe(left)();
  await maps.open();
  expect([heard.mock.calls.length, left.mock.calls.length, report.mock.calls.length]).toStrictEqual([1, 0, 1]);
});
