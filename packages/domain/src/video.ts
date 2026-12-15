// 動画の指し方（DK-0046。REC-DEC-0005・MEAS-DEC-0008・MOD-DEC-0002・DATA-DEC-0011@r3）。
//
// - 持つのは、YouTube の動画の番号だけ。貼られた URL は、そのまま持たない（どこへ飛ぶか分からない URL を、画面に出さないため）。
// - 動画の中の、タイマーが始まった位置（`startMs`）は、確かめられたときだけ持つ。分からなければ null（位置を作らない）。
// - 端末の中の動画の場所（パス）は、ここの形に入れない。サーバーにも、AIにも、渡さない。
import { z } from 'zod';
import { durationMsSchema } from './time.ts';

/** YouTube の動画の番号（11 文字）。 */
export const youtubeIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9_-]{11}$/)
  .brand<'YoutubeId'>();
export type YoutubeId = z.infer<typeof youtubeIdSchema>;

const WATCH = /^https?:\/\/(?:www\.|m\.|music\.)?youtube\.com\/watch\?(?:[^#\s]*&)?v=([A-Za-z0-9_-]{11})(?:[&#][^\s]*)?$/;
const PATH = /^https?:\/\/(?:www\.|m\.)?youtube\.com\/(?:shorts|live|embed)\/([A-Za-z0-9_-]{11})(?:[?#/][^\s]*)?$/;
const SHORT = /^https?:\/\/youtu\.be\/([A-Za-z0-9_-]{11})(?:[?#][^\s]*)?$/;

/**
 * 貼られた文字から、YouTube の動画の番号を読む。YouTube の動画の URL でなければ null。
 * 読むのは、`youtube.com`（`www.`・`m.`・`music.`）の `watch?v=`・`shorts/`・`live/`・`embed/` と、`youtu.be/`。
 * 前後の空白は、落とす。番号そのもの（11 文字）も、通す。
 */
export function youtubeIdOf(text: string): YoutubeId | null {
  const trimmed = text.trim();
  const id = /^[A-Za-z0-9_-]{11}$/.test(trimmed) ? trimmed : (WATCH.exec(trimmed)?.[1] ?? PATH.exec(trimmed)?.[1] ?? SHORT.exec(trimmed)?.[1]);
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
