// 元の絵を、取得元から1枚取る（DK-0105。UI-DEC-0069・DATA-DEC-0029）。
//
// - 名前は、承認した表の絵の名前だけ（呼ぶ側が渡す）。取得元の一覧は、読まない。
// - 送るのは、決まったアドレスと、決まった User-Agent だけ（連絡先も、このリポジトリの名前も、送らない）。
import { pictureSourcesOf } from '@eliterundb/domain';

const USER_AGENT = 'game-picture-check/1.0';
const WAIT_MS = 15_000;
/** 1枚の、大きさの上限（バイト）。今の、いちばん大きい絵（約 66 万）の、3倍。 */
const MAX_BYTES = 2_000_000;
/** 届かなかったときに、もう1度試すまでの間（ミリ秒）。 */
const AGAIN_MS = 3_000;

export type Get = (url: string, init: { headers: Record<string, string>; redirect: 'error'; signal: AbortSignal }) => Promise<Response>;
export type Sleep = (ms: number) => Promise<void>;

/** 元の絵。`absent`：どの取得元にも、無い（404）。`failed`：届かない・おかしな答え。 */
export type Sourced = Uint8Array | 'absent' | 'failed';

/** 答えの中身。数えながら読み、`max` バイトを越えたら、そこで受け取りをやめて、null（大きさの名乗りが、無くても、違っていても）。 */
export async function bytesWithin(response: Response, max: number): Promise<Uint8Array | null> {
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.length;
    if (size > max) return null;
    parts.push(part);
  }
  return Buffer.concat(parts, size);
}

async function once(get: Get, url: string): Promise<Sourced> {
  try {
    const response = await get(url, { headers: { Accept: 'image/png', 'User-Agent': USER_AGENT }, redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) });
    if (response.status === 404) return 'absent';
    if (response.status !== 200 || !/^image\/png\b/i.test(response.headers.get('content-type') ?? '')) return 'failed';
    if (Number(response.headers.get('content-length') ?? 0) > MAX_BYTES) return 'failed';
    return (await bytesWithin(response, MAX_BYTES)) ?? 'failed';
  } catch {
    return 'failed';
  }
}

/** 1枚を取る。投げない。取得元ごとに、届かなければ、もう1度だけ試す。 */
export async function getSource(get: Get, sleep: Sleep, name: string): Promise<Sourced> {
  let answer: 'absent' | 'failed' = 'absent';
  for (const url of pictureSourcesOf(name)) {
    let got = await once(get, url);
    if (got === 'failed') {
      await sleep(AGAIN_MS);
      got = await once(get, url);
    }
    if (typeof got !== 'string') return got;
    if (got === 'failed') answer = 'failed';
  }
  return answer;
}
