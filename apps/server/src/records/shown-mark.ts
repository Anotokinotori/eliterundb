// 記録の一覧が、変わっていないことの印（DK-0144）。
//
// - 表 `shown_mark` の1行が、でたらめな値を1つ持つ。一覧か、集計に使う分の文が読む表のどれかの行が、足される・書き換わる・消えるたびに、
//   引き金（shared/db.ts の版 12・19）が、同じ取引の中で、値を作り直す。同じ値なら、一覧も、集計に使う分も、同じ。
// - 値そのものは、答えにも、見出しにも、出さない。出すのは、値から作った要約（SHA-256 の、はじめの 128 ビット）だけ。
// - 行が無ければ、null（決まった値で代えない）。
import { recordIdSchema } from '@eliterundb/domain';
import type { SharedDb } from '../shared/db.ts';

export const MARK = `SELECT mark FROM shown_mark`;
export type MarkRow = { readonly mark: string };

/** 今の印。 */
export const readMark = async (db: SharedDb): Promise<string | null> => (await db.prepare(MARK).first<MarkRow>())?.mark ?? null;

async function digestOf(...parts: readonly string[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(parts)));
  return Array.from(new Uint8Array(digest, 0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/**
 * 答えに付ける `ETag`（弱い形）。載せた版（`commit`）と、印から作る。どちらかが無ければ、付けない。
 * 答えは、コード（はじめの表・組み立て方）でも変わるので、載せた版が変われば、別の値になる。
 */
export const tagOf = async (commit: string | null, mark: string | null): Promise<string | null> => (commit === null || mark === null ? null : `W/"${await digestOf('tag', commit, mark)}"`);

/** 送られてきた `If-None-Match` に、その `ETag` があるか。 */
export const holds = (sent: string | null, tag: string): boolean => sent?.split(',').some((one) => one.trim().replace(/^(?!W\/)/, 'W/') === tag) ?? false;

/** 続きの場所：ここまでに出した、最後の記録。 */
export type Place = { readonly publishedAt: number; readonly id: string };

const textOf = ({ publishedAt, id }: Place): string => `${publishedAt}.${id}`;
/** 続きを聞くときの値：場所と、印と場所から作った要約。印が無ければ、要約は空。 */
export const nextOf = async (mark: string | null, place: Place): Promise<string> => `${textOf(place)}.${mark === null ? '' : await digestOf('next', mark, textOf(place))}`;

const NEXT = /^(0|[1-9]\d{0,14})\.([^.]+)\.(?:[0-9a-f]{32})?$/;
/** 送られてきた、続きの値から、場所を読む（形だけを見る）。読めなければ null。 */
export function placeOf(next: string): Place | null {
  const [, publishedAt, id] = NEXT.exec(next) ?? [];
  return publishedAt === undefined || !recordIdSchema.safeParse(id).success ? null : { publishedAt: Number(publishedAt), id: id ?? '' };
}
