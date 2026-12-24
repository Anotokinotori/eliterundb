import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { clearWork, eachOf, type Get, isPictureUrl, openOfficial, PartError, tileUrl } from './official.ts';

// 公式の地図への行き方（DK-0114）。通信は、作り物。

const URL_1 = 'https://act-webstatic.hoyoverse.com/map_manage/map/2/0/0_0_P0.webp';
let work = '';
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'mapdata-work-'));
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

/** `answers` の順に答える（尽きたら、さいごのもの）。 */
function bench(...answers: (() => Response)[]) {
  const asked: { url: string; init: Parameters<Get>[1] }[] = [];
  const slept: number[] = [];
  const official = openOfficial({
    work,
    get: async (url, init) => {
      asked.push({ url, init });
      return (answers[Math.min(asked.length, answers.length) - 1] as () => Response)();
    },
    sleep: async (ms) => void slept.push(ms),
  });
  return { official, asked, slept };
}
const ok = (body = 'picture') => () => new Response(body);
const status = (code: number) => () => new Response('x', { status: code });
const down = () => {
  throw new TypeError('fetch failed');
};
const textOf = async (data: Uint8Array): Promise<string> => {
  const text = new TextDecoder().decode(data);
  if (text !== 'picture') throw new PartError(`壊れている（${text}）`);
  return text;
};

describe('データ', () => {
  test('決まった場所へ、決まった名乗りだけで、間をあけて頼む', async () => {
    const { official, asked, slept } = bench(() => Response.json({ retcode: 0, data: { a: 1 } }));
    expect(await official.data('v3/map/point/list', '2', '50')).toStrictEqual({ a: 1 });
    expect(asked[0]?.url).toBe('https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc/v3/map/point/list?map_id=2&app_sn=ys_obc&lang=ja-jp&label_ids=50');
    expect(asked[0]?.init).toMatchObject({ headers: { Accept: 'application/json', 'User-Agent': 'game-map-check/1.0' }, redirect: 'error' });
    expect(slept).toStrictEqual([300]);
  });

  test('1回の要求は、20 秒まで（画像も）', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    try {
      const { official, asked } = bench(() => Response.json({ retcode: 0, data: {} }), ok());
      await official.data('v1/map/list', '2');
      await official.image(URL_1, textOf, false);
      expect(timeout.mock.calls).toStrictEqual([[20_000], [20_000]]);
      expect(asked.map(({ init }) => init.signal)).toStrictEqual(timeout.mock.results.map(({ value }) => value as AbortSignal));
    } finally {
      timeout.mockRestore();
    }
  });

  test('断られた・データでない答えは、PartError', async () => {
    for (const answer of [() => Response.json({ retcode: -1, data: {} }), () => Response.json({ data: {} }), () => Response.json(null), ok('<!doctype html>')]) await expect(bench(answer).official.data('v1/map/list', '2')).rejects.toBeInstanceOf(PartError);
  });

  test('入れ子の深すぎる答えは、PartError（並びでも、名前つきの入れ物でも、どんなに深くても）。32 段までは、読む', async () => {
    for (const [open, inner, close] of [['[', '[]', ']'], ['{"a":', '{}', '}']] as const) {
      const nested = (depth: number) => () => new Response(`{"retcode":0,"data":${open.repeat(depth - 1)}${inner}${close.repeat(depth - 1)}}`);
      expect(Object.keys((await bench(nested(32)).official.data('v1/map/list', '2')) as object)).toHaveLength(1);
      for (const depth of [33, 1_000_000]) await expect(bench(nested(depth)).official.data('v1/map/list', '2')).rejects.toThrow(new PartError('答えの入れ子が、深すぎる（v1/map/list）'));
    }
  });
});

describe('画像', () => {
  test('届かなければ、間をあけて、もう1度だけ。無い、と答えたら、くり返さない', async () => {
    const twice = bench(down, ok());
    expect([await twice.official.image(URL_1, textOf, false), twice.asked.length, twice.slept]).toStrictEqual(['picture', 2, [3000, 100]]);
    rmSync(work, { recursive: true });
    for (const [answers, count] of [[[status(404)], 1], [[status(500)], 2], [[status(302)], 2], [[() => new Response('x', { headers: { 'content-length': '12000001' } })], 2], [[() => new Response(new Uint8Array(12_000_001))], 2]] as const) {
      const { official, asked } = bench(...answers);
      await expect(official.image(URL_1, textOf, false)).rejects.toBeInstanceOf(PartError);
      expect(asked).toHaveLength(count);
    }
  });

  test('大きさを名乗らない答えも、上限を越えたら、そこで受け取りをやめる', async () => {
    const million = new Uint8Array(1_000_000);
    let [sent, stopped] = [0, 0];
    const endless = () => new Response(new ReadableStream({ pull: (to) => (sent++, to.enqueue(million)), cancel: () => { stopped++; } }));
    await expect(bench(endless).official.image(URL_1, textOf, false)).rejects.toBeInstanceOf(PartError);
    // 1200 万まで。1回につき、越えた分と、先に用意される分だけ（2回試す）。
    expect(sent).toBeLessThanOrEqual(2 * 15);
    expect(stopped).toBe(2);
    const just = new Response(new ReadableStream({ start: (to) => (Array.from({ length: 12 }, () => to.enqueue(million)), to.close()) }), { headers: { 'content-length': '12000000' } });
    expect(await bench(() => just).official.image(URL_1, async (data) => data.length, false)).toBe(12_000_000);
  });

  test('読めたものだけを、置いておく。2度めは、頼まない。壊れた残りと、again は、取り直す', async () => {
    await expect(bench(ok('broken')).official.image(URL_1, textOf, false)).rejects.toThrow('壊れている');
    expect(readdirSync(work)).toStrictEqual([]);
    await bench(ok()).official.image(URL_1, textOf, false);
    const held = bench(ok());
    await held.official.image(URL_1, textOf, false);
    expect(held.asked).toHaveLength(0);
    await held.official.image(URL_1, textOf, true);
    expect(held.asked).toHaveLength(1);
    const [name] = readdirSync(work, { recursive: true, encoding: 'utf8' }).filter((path) => path.length > 40);
    writeFileSync(join(work, name ?? ''), 'pic');
    await held.official.image(URL_1, textOf, false);
    expect(held.asked).toHaveLength(2);
    // 読む側の誤り（この PC の不調など）は、取り直しで、ごまかさない。
    await expect(held.official.image(URL_1, () => Promise.reject(new RangeError('memory')), false)).rejects.toThrow(RangeError);
    expect(held.asked).toHaveLength(2);
  });

  test('続けて5つ届かなければ、もう頼まない。無い、と答えたものは、数えない', async () => {
    const { official, asked } = bench(...Array.from({ length: 8 }, () => down), status(404), down);
    const fails = async (count: number) => { for (let i = 0; i < count; i++) await expect(official.image(URL_1, textOf, false)).rejects.toBeInstanceOf(PartError); };
    await fails(4);
    await fails(1); // 404 で、数え直す
    await fails(5);
    expect(asked).toHaveLength(8 + 1 + 10);
    await expect(official.data('v1/map/list', '2')).rejects.toThrow('落ちている');
    expect(asked).toHaveLength(19);
  });
});

test('絵の場所は、公式の3つの所の、PNG だけ。タイルの場所は、段の数で決まる', () => {
  for (const host of ['act-upload', 'act-webstatic', 'act']) expect(isPictureUrl(`https://${host}.hoyoverse.com/map_manage/20240726/4cca_19.png`)).toBe(true);
  for (const url of ['', 'https://act.hoyoverse.com.evil.example/map_manage/a.png', 'https://act.hoyoverse.com/other/a.png', 'https://act.hoyoverse.com/map_manage/a.png?x=1', 'https://act.hoyoverse.com/map_manage/a.svg']) expect(isPictureUrl(url), url).toBe(false);
  expect([tileUrl('2', 'ab', 0, 3, 4), tileUrl('2', 'ab', -4, 3, 4), tileUrl('2', 'ab', 1, 3, 4)].map((url) => url.split('/').at(-1))).toStrictEqual(['3_4_P0.webp', '3_4_N4.webp', '3_4_P1.webp']);
});

test('同時に頼むのは、決めた数まで。1つが投げたら、残りは、始めない', async () => {
  let [now, most] = [0, 0];
  const done: number[] = [];
  const work_ = async (item: number) => {
    most = Math.max(most, ++now);
    await new Promise((next) => setImmediate(next));
    now -= 1;
    if (item === 5) throw new Error('five');
    done.push(item);
  };
  await eachOf([1, 2, 3, 4], 2, work_);
  expect([most, done]).toStrictEqual([2, [1, 2, 3, 4]]);
  done.length = 0;
  await expect(eachOf([5, 6, 7, 8, 9], 2, work_)).rejects.toThrow('five');
  expect(done).toStrictEqual([6]);
  expect(now).toBe(0);
});

test('片付けは、この道具の置いたものだけ。忘れるのは、名指ししたものだけ（置いていなくても、よい）', async () => {
  const held = () => readdirSync(work, { recursive: true, encoding: 'utf8' }).filter((path) => path.length > 40).length;
  const { official } = bench(ok(), ok());
  for (const url of [URL_1, `${URL_1}?2`]) await official.image(url, textOf, false);
  await official.forget([URL_1, `${URL_1}?3`]);
  expect(held()).toBe(1);
  writeFileSync(join(work, 'mine.txt'), 'x');
  await clearWork(work);
  expect([existsSync(join(work, 'mine.txt')), held()]).toStrictEqual([true, 0]);
  await clearWork(join(work, 'none'));
});
