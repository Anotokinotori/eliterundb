// YouTube の埋め込みの頁と、文をやりとりする形。外のスクリプトは読まず、枠（iframe）に、じかに話しかける。
import type { YoutubeId } from '@eliterundb/domain';

/** 枠の中の頁の、出どころ。応答のヘッダー（public/_headers）の frame-src と、同じ。 */
export const PLACE = 'https://www.youtube-nocookie.com';

/** 枠に開く住所。音を消して、from 秒から、自動で始める（音つきの自動の再生は、ブラウザが止める）。 */
export function frameUrl(id: YoutubeId, from: number, origin: string): string {
  const query = new URLSearchParams({ autoplay: '1', mute: '1', start: String(from), playsinline: '1', rel: '0', hl: 'ja', enablejsapi: '1', origin });
  return `${PLACE}/embed/${id}?${query}`;
}

/** 頼めること。 */
type Ask = 'playVideo' | 'pauseVideo' | 'seekTo' | 'setPlaybackRate' | 'mute' | 'unMute' | 'addEventListener';
const CHANNEL = { id: 1, channel: 'widget' } as const;
/** 聞いていることを伝える文。頁が答えるまで、くり返し送る。 */
export const LISTENING = JSON.stringify({ event: 'listening', ...CHANNEL });
export const asking = (func: Ask, ...args: (string | number | boolean)[]) => JSON.stringify({ event: 'command', func, args, ...CHANNEL });

/** 頁から聞いた、動画の今。届いた分だけ。 */
export type Heard = {
  /** いまの位置と、全部の長さ（秒）。 */
  seconds?: number;
  length?: number;
  playing?: boolean;
  rate?: number;
  muted?: boolean;
  /** 再生できない訳の番号。 */
  error?: number;
};
/** 再生しているか（読み込みを待っているあいだも）。 */
const GOING = [1, 3];

/** 届いた文を読む。frame：出した枠の窓。ほかの所・ほかの窓から来た文と、読めない文は、null。 */
export function hear({ origin, source, data }: Pick<MessageEvent<unknown>, 'origin' | 'source' | 'data'>, frame: unknown): Heard | null {
  if (origin !== PLACE || frame === null || source !== frame || typeof data !== 'string') return null;
  let said: unknown;
  try {
    said = JSON.parse(data);
  } catch {
    return null;
  }
  const { event, info } = (said ?? {}) as { event?: unknown; info?: unknown };
  if (typeof event !== 'string') return null;
  if (event === 'onError') return { error: Number(info) };
  const now = (event === 'onStateChange' ? { playerState: info } : event === 'initialDelivery' || event === 'infoDelivery' ? info : null) as Record<string, unknown> | null;
  const { currentTime, duration, playerState, playbackRate, muted } = now ?? {};
  return {
    ...(typeof currentTime === 'number' && { seconds: currentTime }),
    ...(typeof duration === 'number' && duration > 0 && { length: duration }),
    ...(typeof playerState === 'number' && { playing: GOING.includes(playerState) }),
    ...(typeof playbackRate === 'number' && { rate: playbackRate }),
    ...(typeof muted === 'boolean' && { muted }),
  };
}

/** 再生できない訳。分かることだけを言う。 */
export function whyNot(error: number): string {
  if (error === 100) return '消されたか、非公開の動画です。';
  if (error === 101 || error === 150) return 'ほかのサイトでは出せない動画です（年齢の確かめが要る動画も）。YouTube では、見られることがあります。';
  if (error === 2) return '動画の番号が、正しくありません。';
  return `ここでは再生できませんでした（${error}）。動画があるかは、分かりません。`;
}
