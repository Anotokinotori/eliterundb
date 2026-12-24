// 公式の Web マップ（HoYoLAB）への行き方（DK-0114。TIME-DEC-0019・DATA-DEC-0029）。
//
// - 送るのは、決まったアドレスと、決まった User-Agent だけ（連絡先も、このリポジトリの名前も、送らない）。
// - データは、1つずつ、間をあけて。画像は、同時に `AT_ONCE` 本まで、1枚ごとに、間をあける。届かなければ、もう1度だけ試す。
// - 続けて `GIVE_UP` 個、届かなければ、取得元が落ちていると見て、その回は、もう取りに行かない（「無い」とはっきり答えたものは、数えない）。
// - 取った画像は、`work` に置く（途中で落ちても、続きから）。使う前に、終わりまで読めるかを、必ず見る（`read` が投げたら、取り直す）。
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const API = 'https://sg-public-api-static.hoyolab.com/common/map_user/ys_obc';
const TILES = 'https://act-webstatic.hoyoverse.com/map_manage/map';
/** 階の絵と、敵の絵の場所の形。ほかの所へは、行かない（データに書いてある場所を、そのまま信じない）。 */
const PICTURE = /^https:\/\/(?:act-upload|act-webstatic|act)\.hoyoverse\.com\/map_manage\/[A-Za-z0-9_/-]+\.png$/;

const USER_AGENT = 'game-map-check/1.0';
const WAIT_MS = 20_000;
const AGAIN_MS = 3_000;
const GIVE_UP = 5;
const [DATA_GAP_MS, IMAGE_GAP_MS] = [300, 100];
/** 1つの答えの、大きさの上限（バイト）。今の、いちばん大きいもの（データ 330 万・階の絵 380 万）の、3倍ほど。 */
const MAX_BYTES = 12_000_000;
/** データの、入れ子の深さの上限。今の公式の答えは、8 段まで。深すぎるものは、読む側（read.ts）が、たどりきれずに落ちる。 */
const MAX_DEPTH = 32;
/** 画像を取りに行く、同時の数。 */
export const AT_ONCE = 4;

export type Get = (url: string, init: { headers: Record<string, string>; redirect: 'error'; signal: AbortSignal }) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;

/** 部品1つを、作れなかった訳。その部品だけ、前のままにする（ほかの投げ方は、道具の誤りか、この PC の不調で、全部を止める）。 */
export class PartError extends Error {}
/** 1枚ずつは読めるが、合わせると、おかしい（ほかの所のもの・別の版が、混ざった）。どれがおかしいかは、分からない。 */
export class MixedError extends PartError {}

/** 地図のデータの、道の名前。 */
export type DataPath = 'v1/map/list' | 'v3/map/info' | 'v2/map/point_group' | 'v3/map/point/list' | 'v1/map/map_anchor/list' | 'v2/map/label/tree';

export interface Official {
  /** データを1つ。`map` は、どの地図か。中身の形は、読む側（read.ts）が確かめる。 */
  readonly data: (path: DataPath, map: string, labels?: string) => Promise<unknown>;
  /** 画像を1枚取って、`read` に通す。`again` なら、置いてあるものを使わない。 */
  readonly image: <T>(url: string, read: (data: Uint8Array) => Promise<T>, again: boolean) => Promise<T>;
  /** 置いてある画像を、消す（次に、取り直す）。 */
  readonly forget: (urls: Iterable<string>) => Promise<void>;
}

/** タイル1枚の場所。段は、0 が P0、-1 が N1。 */
export const tileUrl = (map: string, version: string, zoom: number, x: number, y: number): string => `${TILES}/${map}/${version}/${x}_${y}_${zoom < 0 ? 'N' : 'P'}${Math.abs(zoom)}.webp`;

export const isPictureUrl = (url: string): boolean => PICTURE.test(url);

/** `work` の中の、この道具のファイル。 */
const HELD = /^[0-9a-f]{2}[\\/][0-9a-f]{40}(?:\.part)?$/;

/** 置いてある画像を、消す（この道具のものだけ）。 */
export async function clearWork(work: string): Promise<void> {
  const names = await readdir(work, { recursive: true }).catch(() => []);
  for (const name of names) if (HELD.test(name)) await rm(join(work, name));
}

/** 途中で落ちても、書きかけのものが、その名前で残らないように、別の名前で書いてから、付け替える。 */
export async function putFile(file: string, data: Uint8Array | string): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(`${file}.part`, data);
  await rename(`${file}.part`, file);
}

/** 答えの中身。数えながら読み、`MAX_BYTES` を越えたら、そこで受け取りをやめて、null（大きさの名乗りが、無くても、違っていても）。 */
export async function bytesWithin(response: Response): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > MAX_BYTES) return null;
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}

/** 入れ子が、`MAX_DEPTH` 段までか。1段ずつ、横に見る（関数の呼び出しでたどると、この確かめが、先に落ちる）。 */
function isShallow(value: unknown): boolean {
  let level = [value];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth === MAX_DEPTH) return false;
    level = level.flatMap((one) => (typeof one === 'object' && one !== null ? Object.values(one) : []));
  }
  return true;
}

export function openOfficial({ get, sleep, work }: { readonly get: Get; readonly sleep: Sleep; readonly work: string }): Official {
  let misses = 0;
  const heldAt = (url: string): string => {
    const name = createHash('sha1').update(url).digest('hex');
    return join(work, name.slice(0, 2), name);
  };

  const once = async (url: string, accept: string): Promise<Uint8Array | 'absent' | 'failed'> => {
    try {
      const response = await get(url, { headers: { Accept: accept, 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) });
      if (response.status === 404) return 'absent';
      if (response.status !== 200 || Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) return 'failed';
      return (await bytesWithin(response)) ?? 'failed';
    } catch {
      return 'failed';
    }
  };

  const take = async (url: string, accept: string, gap: number): Promise<Uint8Array> => {
    if (misses >= GIVE_UP) throw new PartError('取得元が落ちていると見て、取りに行っていない');
    let got = await once(url, accept);
    if (got === 'failed') {
      await sleep(AGAIN_MS);
      got = await once(url, accept);
    }
    misses = got === 'failed' ? misses + 1 : 0;
    if (typeof got === 'string') throw new PartError(`${got === 'absent' ? '取得元に、無い' : '取れない'}（${new URL(url).pathname.split('/').slice(-2).join('/')}）`);
    await sleep(gap);
    return got;
  };

  return {
    data: async (path, map, labels) => {
      const query = new URLSearchParams({ map_id: map, app_sn: 'ys_obc', lang: 'ja-jp', ...(labels === undefined ? {} : { label_ids: labels }) });
      const text = new TextDecoder().decode(await take(`${API}/${path}?${query.toString()}`, 'application/json', DATA_GAP_MS));
      let body: unknown;
      try {
        body = JSON.parse(text);
      } catch {
        throw new PartError(`答えが、データでない（${path}）`);
      }
      const { retcode, data } = (body ?? {}) as { readonly retcode?: unknown; readonly data?: unknown };
      if (retcode !== 0) throw new PartError(`取得元が、断った（${path}。${typeof retcode === 'number' ? retcode : '番号なし'}）`);
      if (!isShallow(data)) throw new PartError(`答えの入れ子が、深すぎる（${path}）`);
      return data;
    },
    image: async (url, read, again) => {
      const file = heldAt(url);
      const held = again ? null : await readFile(file).catch(() => null);
      if (held !== null) {
        try {
          return await read(held);
        } catch (error) {
          if (!(error instanceof PartError)) throw error;
          // 短く切れた・壊れた残り。取り直す。
        }
      }
      const data = await take(url, 'image/webp, image/png', IMAGE_GAP_MS);
      const made = await read(data);
      await putFile(file, data);
      return made;
    },
    forget: (urls) => eachOf(urls, AT_ONCE, (url) => rm(heldAt(url), { force: true })),
  };
}

/** `items` を、同時に `count` 個ずつ。1つが投げたら、残りは、始めない。 */
export async function eachOf<T>(items: Iterable<T>, count: number, work: (item: T) => Promise<void>): Promise<void> {
  const queue = items[Symbol.iterator]();
  let stop = false;
  const lane = async (): Promise<void> => {
    for (let next = queue.next(); next.done !== true && !stop; next = queue.next()) {
      try {
        await work(next.value);
      } catch (error) {
        stop = true;
        throw error;
      }
    }
  };
  const ends = await Promise.allSettled(Array.from({ length: count }, lane));
  for (const end of ends) if (end.status === 'rejected') throw end.reason;
}
