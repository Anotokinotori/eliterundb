import { expect, test } from 'vitest';
import type { ApiClient } from '../../api/client.ts';
import { FakeClock, tick } from '../../sync/fakes.ts';
import { KindMap, MAP_WAIT } from './kind-map.ts';

// いまの地図を読む口。置き場所・時計・止めているかは、作り物。
const HASH = '0123456789abcdef';
const mapOf = (id: string, enemies: string | null = `/enemies/${id}-${HASH}.json`) => ({ id, name: `地図${id}`, tiles: { set: `${id}-${HASH}`, origin: [100, 100], size: [512, 256], zooms: [0, 0], colors: ['#296873'], cells: ['.a'] }, floors: `/floors/${id}-${HASH}.json`, warps: `/warps/${id}-${HASH}.json`, enemies });
const enemies = (marks: number, over: object = {}) => ({ kinds: [{ id: '1', name: '試験の敵', elite: false, picture: `/pictures/1-${HASH}.webp`, marks: Array.from({ length: marks }, () => [1, 2]), ...over }] });
const SILENT = Symbol('答えない');
const store = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  '/maps.json': { maps: [mapOf('2'), mapOf('5', null), mapOf('7')] },
  '/make.json': { classes: { 1: 'boss' }, lapsed: ['1'], extra: { at: 5, kinds: {} } },
  [`/enemies/2-${HASH}.json`]: enemies(10),
  [`/enemies/7-${HASH}.json`]: enemies(1),
  ...over,
});
/** 1つ開いて、読み終わるまで待つ。ms：時計を進める分。 */
async function read(has: Record<string, unknown>, { isOn = true, hostname = 'www.some-name.workers.dev', ms = 0 } = {}) {
  const clock = new FakeClock(1_800_000_000_000);
  const asked: string[] = [];
  const client = { api: { pictures: { $get: async () => Response.json({ on: true, map: isOn }) } } } as unknown as ApiClient;
  const fetch = async (url: string, init: RequestInit) => {
    expect(init).toMatchObject({ credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' });
    const { origin, pathname } = new URL(url);
    asked.push(origin);
    if (has[pathname] === SILENT) return new Promise<Response>(() => {});
    return pathname in has ? Response.json(has[pathname]) : new Response(null, { status: 404 });
  };
  const map = new KindMap({ client, hostname, memory: null, clock, fetch });
  const coming = map.read();
  let isDone = false;
  void coming.then(() => (isDone = true));
  for (let i = 0; i < 20; i++) await tick();
  const early = isDone;
  clock.set(clock.now() + ms);
  for (let task = clock.due(clock.now()); ms > 0 && task !== undefined; task = clock.due(clock.now())) {
    task.run();
    await tick();
  }
  return { got: await coming, asked, early };
}

test('どの地図の分も合わせて読む。道具の記録も。別の置き場所から、鍵を付けずに', async () => {
  const { got, asked } = await read(store());
  expect(typeof got === 'string' ? got : [got.kinds.get('1')?.marks, got.record.classes.get('1'), got.record.used?.at]).toEqual([11, 'boss', 5]);
  expect(new Set(asked)).toEqual(new Set(['https://mapdata.eliterundb-assets.workers.dev']));
});

test('止めている・置き場所が無い・読めないときは、その訳。止めているときと、置き場所が無いときは、読みに行かない', async () => {
  for (const [has, how, why, asks] of [
    [store(), { isOn: false }, 'stopped', false],
    [store(), { hostname: 'example.com' }, 'nowhere', false],
    [{}, {}, 'unread', true],
    [store({ [`/enemies/7-${HASH}.json`]: enemies(1, { elite: 'false' }) }), {}, 'unread', true],
  ] as const) {
    const { got, asked } = await read(has, how);
    expect([got, asked.length > 0]).toEqual([why, asks]);
  }
});

test('道具の記録だけが無ければ、それだけを、分からないことにする', async () => {
  const { got } = await read(store({ '/make.json': 5 }));
  expect(typeof got === 'string' ? got : [got.kinds.size, got.record.used]).toEqual([1, null]);
});

test('答えないままなら、待つのをやめる。道具の記録だけなら、ほかは読める', async () => {
  const silent = await read(store({ '/maps.json': SILENT }), { ms: MAP_WAIT });
  expect([silent.early, silent.got]).toEqual([false, 'unread']);
  const part = await read(store({ '/make.json': SILENT }), { ms: MAP_WAIT / 2 });
  expect([part.early, typeof part.got === 'string' ? part.got : part.got.record.used]).toEqual([false, null]);
});
