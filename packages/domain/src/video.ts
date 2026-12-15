// 動画の指し方（DK-0046。REC-DEC-0005・MEAS-DEC-0008・MOD-DEC-0002・DATA-DEC-0011@r3）。
//
// - 持つのは、YouTube の動画の番号だけ。貼られた URL は、そのまま持たない（どこへ飛ぶか分からない URL を、画面に出さないため）。
// - 動画の中の、タイマーが始まった位置（`startMs`）は、確かめられたときだけ持つ。分からなければ null（位置を作らない）。
// - 端末の中の動画の場所（パス）は、ここの形に入れない。サーバーにも、AIにも、渡さない。
import { z } from 'zod';
import { durationMsSchema } from './time.ts';

// 番号の形（11 文字）。形を書くのは、ここだけ。
const ID_FORM = '[A-Za-z0-9_-]{11}';
const ID = new RegExp(`^${ID_FORM}$`);

/** YouTube の動画の番号（11 文字）。 */
export const youtubeIdSchema = z.string().regex(ID).brand<'YoutubeId'>();
export type YoutubeId = z.infer<typeof youtubeIdSchema>;

// URL を、場所・道・問い合わせに分ける。空白を含むもの、https・http でないものは、合わない。
// 道は、`/` で始まる形だけにする（場所と道が、同じ文字を取り合うと、合わない長い入力で、戻ってやり直す回数が、長さの2乗になる）。
const PARTS = /^https?:\/\/([^/?#\s]*)(\/[^?#\s]*)?(?:\?([^#\s]*))?(?:#\S*)?$/i;
const WATCH_HOSTS: readonly string[] = ['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'];
const PATH_HOSTS: readonly string[] = ['youtube.com', 'www.youtube.com', 'm.youtube.com'];
const VIDEO_PATH = new RegExp(`^/(?:shorts|live)/(${ID_FORM})/?$`);
const SHORT_HOST = 'youtu.be';
const SHORT_PATH = new RegExp(`^/(${ID_FORM})/?$`);

/**
 * 問い合わせの中の、`v` の値の並び。名前に `%` を含むものがあれば null
 * （`%76` は、ブラウザには `v` と読める。どれが動画の番号か、1つに決まらない）。
 */
function videoParams(query: string | undefined): string[] | null {
  const values: string[] = [];
  for (const pair of query === undefined ? [] : query.split('&')) {
    const cut = pair.indexOf('=');
    const name = cut === -1 ? pair : pair.slice(0, cut);
    if (name.includes('%')) return null;
    if (name === 'v') values.push(cut === -1 ? '' : pair.slice(cut + 1));
  }
  return values;
}

/**
 * 貼られた文字から、YouTube の動画の番号を読む。その URL が開く動画が、1つに決まるときだけ、読む。そうでなければ null。
 * - 読むのは、`youtube.com`（`www.`・`m.`・`music.`）の `watch?v=`、`youtube.com`（`www.`・`m.`）の `shorts/`・`live/`、`youtu.be/`。
 * - 場所は、この一覧と、ちょうど同じもの（利用者名・ポート・ほかの下位の名前が付いたものは、読まない）。
 * - 道は、この形と、ちょうど同じもの（`..` などで、ほかの道へ行く形は、読まない）。
 * - `watch` は、`v` が、ちょうど1つ。ほかの形は、`v` が無いこと。
 * - `embed/` は、読まない（番号の所に、動画でないもの（再生リストなど）を指す言葉が入る）。
 * - 前後の空白は、落とす。番号そのもの（11 文字）も、通す。
 */
export function youtubeIdOf(text: string): YoutubeId | null {
  const trimmed = text.trim();
  if (ID.test(trimmed)) return trimmed as YoutubeId;
  const parts = PARTS.exec(trimmed);
  if (parts === null) return null;
  const host = (parts[1] as string).toLowerCase();
  const path = parts[2] ?? '';
  const params = videoParams(parts[3]);
  if (params === null) return null;
  if (path === '/watch') {
    const [value, ...others] = params;
    const one = WATCH_HOSTS.includes(host) && value !== undefined && others.length === 0 && ID.test(value);
    return one ? (value as YoutubeId) : null;
  }
  if (params.length > 0) return null;
  const form = host === SHORT_HOST ? SHORT_PATH : PATH_HOSTS.includes(host) ? VIDEO_PATH : null;
  const id = form?.exec(path)?.[1];
  return id === undefined ? null : (id as YoutubeId);
}

/** 動画を開く URL。`atMs` を渡すと、その位置から（秒に切り捨てる）。 */
export function youtubeUrl(id: YoutubeId, atMs: number | null = null): string {
  const base = `https://www.youtube.com/watch?v=${id}`;
  return atMs === null ? base : `${base}&t=${Math.floor(atMs / 1000)}s`;
}

/**
 * YouTube の動画への参照。
 * - `startMs`：動画の中で、タイマーが始まった位置。確かめていなければ null。
 */
export const youtubeRefSchema = z.strictObject({
  id: youtubeIdSchema,
  startMs: durationMsSchema.nullable(),
});
export type YoutubeRef = z.infer<typeof youtubeRefSchema>;

/** 実走の中の時点（タイマーを始めた時からの長さ）に当たる、動画の位置。動画の位置が確かめられていなければ null。 */
export function videoPositionMs(ref: YoutubeRef, atMs: number): number | null {
  return ref.startMs === null ? null : ref.startMs + atMs;
}
