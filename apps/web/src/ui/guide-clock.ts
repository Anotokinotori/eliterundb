// 使い方の説明の、時刻（DK-0116）。絵は、いつも時刻から決まる：同じ時刻なら、動いている途中でも、止めて移っても、同じ絵になる。
//
// - 動きは、ブラウザに先に全部渡す（Web Animations）。毎コマ、こちらの処理を走らせないので、ほかの操作を待たせない。
// - 字だけは、ブラウザに渡せないので、間を空けて書き替える（TEXT_EVERY）。

/** 物の姿。書かないものは、動かさない（はじめの値は、置いたとおり）。 */
export type Pose = {
  /** 置いた所からのずれ。数は px。割合や、枠の幅に対する長さ（'40cqi' など）も書ける。 */
  x?: number | string;
  y?: number | string;
  scale?: number;
  /** 横だけの伸び（0 から 1。棒が伸びる絵）。 */
  stretch?: number;
  /** 回す角度（度）。 */
  turn?: number;
  opacity?: number;
};

/** その時刻に、書いた姿へ動き始める。次に動くまでは、そのまま。 */
export type Move = Pose & {
  /** 場面の頭からの秒。 */
  at: number;
  /** 何番めの場面か（0 から）。省くと、During の中ではその場面、外では1つめの場面。 */
  scene?: number;
  /** 動く秒。省くと、画面のほかの物と同じ長さ。0 で、すぐ替わる。 */
  takes?: number;
  /** 同じ速さで動く（時間の進みを示す絵）。省くと、すっと動いて止まる。 */
  even?: boolean;
};

export type Plan = {
  /** 場面ごとの、始まる秒。 */
  starts: readonly number[];
  total: number;
};
export function plan(lengths: readonly number[]): Plan {
  let total = 0;
  const starts = lengths.map((length) => {
    const start = total;
    total += length;
    return start;
  });
  return { starts, total };
}
export const sceneAt = ({ starts }: Plan, at: number) => Math.max(0, starts.findLastIndex((start) => at >= start));

const length = (value: number | string) => (typeof value === 'number' ? `${value}px` : value);
function look({ x = 0, y = 0, scale = 1, stretch = 1, turn = 0, opacity }: Pose): Keyframe {
  const transform = `translate(${length(x)}, ${length(y)}) rotate(${turn}deg) scale(${scale * stretch}, ${scale})`;
  return opacity === undefined ? { transform } : { transform, opacity };
}

/** 時刻の計算の、端数。 */
const EPS = 1e-6;

/** 動きの並びを、ブラウザに渡す形にする。 */
export function framesOf(from: Pose, moves: readonly Move[], { starts, total }: Plan, own: number, timing: { ease: string; move: number }): Keyframe[] {
  const fades = from.opacity !== undefined || moves.some((m) => m.opacity !== undefined);
  let pose: Pose = fades ? { opacity: 1, ...from } : from;
  let free = 0;
  // 続けて書いた動きは、端数のせいで、前の動きの終わりより、わずかに前から始まることがある。ブラウザは、時刻が戻る並びを受けない（例外になる）。
  const offset = (time: number) => Math.min(Math.max(time, free) / total, 1);
  const frames: Keyframe[] = [{ offset: 0, ...look(pose) }];
  for (const { at, scene = own, takes = timing.move, even, ...next } of moves) {
    const start = (starts[scene] ?? Number.NaN) + at;
    const end = start + takes;
    if (!(start >= free - EPS && end <= total + EPS)) throw new Error(`使い方の説明の動きが、前の動きと重なっているか、場面の外にあります（場面 ${scene}・${at} 秒）。`);
    frames.push({ offset: offset(start), easing: even ? 'linear' : timing.ease, ...look(pose) });
    pose = { ...pose, ...next };
    frames.push({ offset: offset(end), ...look(pose) });
    free = Math.max(free, end);
  }
  return [...frames, { offset: 1, ...look(pose) }];
}

/** 字を書き替える間（ミリ秒）。 */
const TEXT_EVERY = 100;
const now = () => Number(document.timeline.currentTime);

/** 1つの説明の時計。中の動きの全部を、同じ時刻にそろえる。 */
export class Clock {
  readonly total: number;
  /** 止まっている時刻（秒）。 */
  #stopped: number;
  /** 動いているときの、0 秒だった時刻（ブラウザの時計。ミリ秒）。 */
  #zero: number | undefined;
  #every: ReturnType<typeof setInterval> | undefined;
  readonly #moves = new Set<Animation>();
  readonly #texts = new Set<(at: number) => void>();

  constructor(total: number, at = 0) {
    this.total = total;
    this.#stopped = at;
  }
  get at() {
    return this.#zero === undefined ? this.#stopped : ((now() - this.#zero) / 1000) % this.total;
  }
  go() {
    if (this.#zero !== undefined) return;
    this.#zero = now() - this.#stopped * 1000;
    this.#all();
  }
  stop() {
    this.#stopped = this.at;
    this.#zero = undefined;
    this.#all();
  }
  /** 動いているか、止まっているかは、そのままで、時刻だけを移す。 */
  seek(at: number) {
    this.#stopped = at;
    if (this.#zero !== undefined) this.#zero = now() - at * 1000;
    this.#all();
  }
  /** 動きを足す。返す関数で、外す。 */
  move(el: Element, frames: Keyframe[]) {
    const move = el.animate(frames, { duration: this.total * 1000, iterations: Number.POSITIVE_INFINITY, fill: 'both' });
    this.#set(move);
    this.#moves.add(move);
    return () => {
      this.#moves.delete(move);
      move.cancel();
    };
  }
  /** 時刻で替わる字を足す。返す関数で、外す。 */
  text(write: (at: number) => void) {
    this.#texts.add(write);
    this.#all();
    return () => {
      this.#texts.delete(write);
      this.#all();
    };
  }
  #set(move: Animation) {
    if (this.#zero !== undefined) {
      move.startTime = this.#zero;
      return;
    }
    move.pause();
    move.currentTime = this.#stopped * 1000;
  }
  #all() {
    for (const move of this.#moves) this.#set(move);
    const write = () => {
      const { at } = this;
      for (const text of this.#texts) text(at);
    };
    write();
    clearInterval(this.#every);
    this.#every = this.#zero !== undefined && this.#texts.size > 0 ? setInterval(write, TEXT_EVERY) : undefined;
  }
}
