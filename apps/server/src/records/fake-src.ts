// 試験のための、speedrun.com の作り物（DK-0163）。走りの番号・名前・動画は、どれも作り物（本物の写しは、リポジトリに置かない）。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import type { Get } from '../catalog/watch.ts';
import { SRC_GAME } from './src-rules.ts';
import { SRC_RUNS_URL } from './src-read.ts';

/** 1つの区分（番号）と、変数の値の組。はじめは、WL9 の NPuI・地脈なし・加護なし・マーヴィカなし。 */
export const NPUI = 'zd316jy2';
export const EVERY = { ylpk2jk8: 'lr3wmn0l', ylqx1mm8: 'qkem0pkq', gnx6xvjn: 'qznxeo8q' } as const;
export const NPUI_VALUES = { ...EVERY, gnx6xrjn: 'qvveo26q', ylqx1km8: '12vkx3dq' } as const;
/** WL9 の低凸（NPuI・地脈なし・飯なし）。 */
export const LOW = 'w207wqvk';
export const LOW_VALUES = { ...EVERY, jlzpz5xn: '1928ye8q', '0nwy9w58': 'ln89jwnl', '68k19dql': 'qznxez8q', '5lyvopjl': '14o7grvq' } as const;

export const userLike = (id: string, name: string) => ({ rel: 'user', id, names: { international: name, japanese: null }, country: 'x' });
export const guestLike = (name: string) => ({ rel: 'guest', name });

type Times = { readonly realtime_t: number; readonly realtime_noloads_t: number };
/** 走り1つの、答えの形。 */
export type FakeRun = Record<string, unknown> & { readonly id: string; status: { status: string; examiner: string; 'verify-date': string }; players: { data: unknown[] } };
/** `n` から、番号・動画・人が決まる走り。`at` は、確かめられた時刻（ミリ秒。秒まで。走った日は、その前の日）。`more` は、上書きする欄。 */
export function runLike(n: number, at: number, { times, ...more }: { readonly times?: Partial<Times>; readonly [field: string]: unknown } = {}): FakeRun {
  const id = `r${String(n).padStart(7, '0')}`;
  return {
    id,
    weblink: `https://www.speedrun.com/gi_EE/run/${id}`,
    game: SRC_GAME,
    level: null,
    category: NPUI,
    videos: { links: [{ uri: `https://youtu.be/vid${String(n).padStart(8, '0')}` }] },
    comment: '使わない一言',
    status: { status: 'verified', examiner: 'someone0', 'verify-date': new Date(at).toISOString().replace('.000Z', 'Z') },
    players: { data: [userLike(`u${String(n % 5).padStart(7, '0')}`, `Runner ${n % 5}`)] },
    date: new Date(at - 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    submitted: new Date(at).toISOString(),
    times: { primary_t: 600 + n, realtime_t: 600 + n, realtime_noloads_t: 0, ingame_t: 0, ...times },
    values: NPUI_VALUES,
    ...more,
  };
}

/** 作り物の場所。`runs` は、確かめられた順の並び（試験が、書き換える）。`odd` が答えを返せば、それを返す。 */
export function fakeSrc(runs: FakeRun[], odd: (url: URL) => Response | Promise<Response> | null = () => null) {
  const asked: { readonly url: string; readonly init: Parameters<Get>[1] }[] = [];
  const answer = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
  const get: Get = async (address, init) => {
    asked.push({ url: address, init });
    const url = new URL(address);
    const other = odd(url);
    if (other !== null) return other;
    if (!address.startsWith(SRC_RUNS_URL)) throw new Error('fake src: unexpected request');
    const id = url.pathname.slice(new URL(SRC_RUNS_URL).pathname.length + 1);
    if (id !== '') {
      const run = runs.find((one) => one.id === id);
      return run === undefined ? answer({ status: 404, message: 'none' }, 404) : answer({ data: run });
    }
    const [offset, max] = [Number(url.searchParams.get('offset')), Number(url.searchParams.get('max'))];
    const data = runs.slice(offset, offset + max);
    return answer({ data, pagination: { offset, max, size: data.length, links: [] } });
  };
  return { runs, asked, get };
}
