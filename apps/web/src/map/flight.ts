// 視点の動き方（DK-0174）。時刻から視点を出す、ただの関数。
//
// - 近い所へは、そのまま動く（寄り方も替わるなら、画面のどこか1点を中心に、寄る・引く形になる）。
// - 遠い所へは、少し引いて、横へ動き、寄る。画面に見える流れの速さがそろう、いちばん短い道（van Wijk と Nuij の式）。
// - どれも、はじめが速く、終わりへ向かって静かに止まる。途中で行き先が替わっても、つなぎ目が目立たない。遠い所へは、引くところも目で
//   追えるように、ゆるい曲線にする。
import { clamp, type Point, scaleOf, type View } from './view.ts';

export interface Flight {
  readonly to: View;
  readonly ms: number;
  /** 0（はじめ）〜1（終わり）の時刻の、視点。 */
  readonly at: (time: number) => View;
}

/** 隣へ動く・板の開閉に合わせる長さと、遠くへ飛ぶ長さの限り（ミリ秒）。 */
export const STEP_MS = 360;
const FAR_MS = [600, 1100] as const;
/** 送った勢いが、1/e になるまで（ミリ秒）と、いちばん速い送り（px／ミリ秒）。 */
const GLIDE_MS = 300;
const GLIDE_MAX = 4;
/** 引く・寄るの強さ。大きいほど、よく引く。 */
const RHO = Math.SQRT2;

/** 時刻の進め方。サイトの動きの規格（--ease-settle）と、ほぼ同じ曲線。 */
export const settle = (time: number): number => (time <= 0 ? 0 : time >= 1 ? 1 : (1 - 2 ** (-10 * time)) / (1 - 2 ** -10));

/** 遠い所へ飛ぶときの、時刻の進め方。 */
const cruise = (time: number): number => 1 - (1 - clamp(time, 0, 1)) ** 3;

/** `room`：隠れていない所の幅（px）。 */
export function flightOf(from: View, to: View, room: number, ms?: number): Flight {
  const [dx, dy] = [to.x - from.x, to.y - from.y];
  const far = Math.hypot(dx, dy);
  const [start, end] = [scaleOf(from.zoom), scaleOf(to.zoom)];
  const along = (way: (time: number) => readonly [part: number, zoom: number], length: number, pace = settle): Flight => ({
    to,
    ms: length,
    at: (time) => {
      if (time >= 1) return to;
      const [part, zoom] = way(pace(time));
      return { x: from.x + dx * part, y: from.y + dy * part, zoom };
    },
  });
  if (far * Math.min(start, end) <= room) {
    const isStill = Math.abs(to.zoom - from.zoom) < 1e-6;
    return along((time) => {
      const zoom = from.zoom + (to.zoom - from.zoom) * time;
      return [isStill ? time : (1 / start - 1 / scaleOf(zoom)) / (1 / start - 1 / end), zoom];
    }, ms ?? STEP_MS);
  }
  // 見える幅（ゲームの座標で）を、はじめ w0・終わり w1 とする。
  const [w0, w1] = [room / start, room / end];
  const bend = (w: number, sign: number): number => {
    const b = (w1 ** 2 - w0 ** 2 + sign * RHO ** 4 * far ** 2) / (2 * w * RHO ** 2 * far);
    return -Math.asinh(b);
  };
  const [r0, r1] = [bend(w0, 1), bend(w1, -1)];
  const length = (r1 - r0) / RHO;
  return along((time) => {
    const r = r0 + RHO * length * time;
    const part = (w0 * (Math.cosh(r0) * Math.tanh(r) - Math.sinh(r0))) / (RHO ** 2 * far);
    return [part, Math.log2((room * Math.cosh(r)) / (w0 * Math.cosh(r0)))];
  }, ms ?? clamp(420 + 130 * length, ...FAR_MS), cruise);
}

export interface Glide {
  readonly ms: number;
  /** `ms` ミリ秒たったときの、動いた分（px）。 */
  readonly at: (ms: number) => Point;
}

/** 指を離したあとの、送った勢い。`speed`：離したときの速さ（px／ミリ秒）。 */
export function glideOf(speed: Point): Glide {
  const fast = Math.hypot(speed.x, speed.y);
  const reach = Math.min(1, GLIDE_MAX / Math.max(fast, 1e-9)) * GLIDE_MS;
  return {
    // 残りが 0.5px になるまで。
    ms: GLIDE_MS * Math.log(Math.max(1, (fast * reach) / 0.5)),
    at: (ms) => {
      const part = reach * (1 - Math.exp(-ms / GLIDE_MS));
      return { x: speed.x * part, y: speed.y * part };
    },
  };
}
