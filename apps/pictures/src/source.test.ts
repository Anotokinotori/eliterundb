import { expect, test } from 'vitest';
import { type Get, getSource } from './source.ts';

// 取得元から、1枚取る（DK-0105）。取得元は、作り物。

const [ENKA, SPARE] = ['https://enka.network/ui/UI_AvatarIcon_Xx.png', 'https://gi.yatta.moe/assets/UI/UI_AvatarIcon_Xx.png'];
const png = (size = 3) => new Response(new Uint8Array(size), { headers: { 'content-type': 'image/png' } });
const none = () => new Response(null, { status: 404 });

/** 取得元の答えの並びを決めて、1枚取る。 */
async function run(answers: Readonly<Record<string, readonly (() => Response | Promise<Response>)[]>>) {
  const left = new Map(Object.entries(answers).map(([url, list]) => [url, [...list]]));
  const asked: { readonly url: string; readonly init: Parameters<Get>[1] }[] = [];
  const slept: number[] = [];
  const get: Get = async (url, init) => {
    asked.push({ url, init });
    const next = left.get(url)?.shift();
    if (next === undefined) throw new Error(`unexpected ${url}`);
    return next();
  };
  const got = await getSource(get, async (ms) => void slept.push(ms), 'UI_AvatarIcon_Xx');
  return { got: typeof got === 'string' ? got : `${got.length} バイト`, asked, urls: asked.map(({ url }) => url), slept };
}

test('1つめの取得元にあれば、それだけ。送るのは、決まった User-Agent だけ', async () => {
  const { got, asked, slept } = await run({ [ENKA]: [() => png(5)] });
  expect(got).toBe('5 バイト');
  expect(slept).toStrictEqual([]);
  expect(asked).toHaveLength(1);
  expect(asked[0]?.init).toMatchObject({ headers: { Accept: 'image/png', 'User-Agent': 'game-picture-check/1.0' }, redirect: 'error' });
  expect(Object.keys(asked[0]?.init.headers ?? {})).toHaveLength(2);
});

test('無ければ（404）、すぐ予備へ。どちらにも無ければ、absent', async () => {
  expect(await run({ [ENKA]: [none], [SPARE]: [() => png()] })).toMatchObject({ got: '3 バイト', urls: [ENKA, SPARE], slept: [] });
  expect(await run({ [ENKA]: [none], [SPARE]: [none] })).toMatchObject({ got: 'absent', slept: [] });
});

test('届かない・おかしな答えは、少し待って、もう1度だけ試してから、予備へ。それでも取れなければ、failed（片方が、無い、と答えていても）', async () => {
  const offline = () => Promise.reject(new TypeError('fetch failed'));
  expect(await run({ [ENKA]: [offline, () => png()] })).toMatchObject({ got: '3 バイト', urls: [ENKA, ENKA], slept: [3000] });
  for (const [name, bad] of Object.entries({
    届かない: offline,
    落ちている: () => new Response('error', { status: 503, headers: { 'content-type': 'image/png' } }),
    画像でない: () => new Response('<!doctype html>', { headers: { 'content-type': 'text/html' } }),
    大きすぎる: () => png(2_000_001),
    大きすぎると名乗る: () => new Response(new Uint8Array(3), { headers: { 'content-type': 'image/png', 'content-length': '2000001' } }),
  })) {
    expect(await run({ [ENKA]: [bad, bad], [SPARE]: [bad, bad] }), name).toMatchObject({ got: 'failed', urls: [ENKA, ENKA, SPARE, SPARE], slept: [3000, 3000] });
    expect(await run({ [ENKA]: [bad, bad], [SPARE]: [none] }), name).toMatchObject({ got: 'failed' });
    expect(await run({ [ENKA]: [bad, bad], [SPARE]: [() => png()] }), name).toMatchObject({ got: '3 バイト' });
  }
});

test('上限と同じ大きさまでは、受け取る（名乗りも、中身も）', async () => {
  const just = () => new Response(new Uint8Array(2_000_000), { headers: { 'content-type': 'image/png', 'content-length': '2000000' } });
  expect(await run({ [ENKA]: [just] })).toMatchObject({ got: '2000000 バイト', urls: [ENKA] });
});

test('大きさを名乗らない答えも、上限を越えたら、そこで受け取りをやめる', async () => {
  let [sent, stopped] = [0, 0];
  const endless = () => new Response(new ReadableStream({ pull: (to) => (sent++, to.enqueue(new Uint8Array(500_000))), cancel: () => { stopped++; } }), { headers: { 'content-type': 'image/png' } });
  expect(await run({ [ENKA]: [endless, endless], [SPARE]: [() => png()] })).toMatchObject({ got: '3 バイト', urls: [ENKA, ENKA, SPARE] });
  // 200 万まで。1回につき、越えた分と、先に用意される分だけ。
  expect(sent).toBeLessThanOrEqual(2 * 7);
  expect(stopped).toBe(2);
});
