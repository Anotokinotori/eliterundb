// 指とマウスの動きを、視点に渡す物（DK-0174）。DOM を知らない：点は、地図の左上からの px、時刻はミリ秒。
//
// - 押したのか、引っ張ったのか：指が `slop` より動くまでは、押したものとして待つ。動いたら、そこから先は、離すまで引っ張ったもの。待った分
//   （`slop`）だけは、絵が遅れる（動き始めに、跳ねない）。
// - 指が増える・減るたびに、そのとき指の下にある場所を持ち直す（増えた瞬間・減った瞬間に、絵が跳ねない）。
// - 動いている地図に触ったときは、止めるだけで、押したことにしない。
// - 引っ張り始めた点に、動かせる物があれば（`take`）、地図の代わりに、それを動かす。指が増えた・取り上げられた・Esc（`letGo`）なら、離したことに
//   しないで、やめる。
import type { Camera } from './camera.ts';
import type { Point, Spot } from './view.ts';

/** 勢いを数える、離す前の長さ（ミリ秒）と、指を止めてから離したとみる長さ。 */
const RECENT_MS = 100;
const RESTED_MS = 50;
/** 続けて2度押したとみる、間（ミリ秒）と、ずれ（px）。 */
const AGAIN = { ms: 320, px: 28 } as const;

/** 引っ張って動かしている物。`end`：離した。`isDropped` が false なら、途中でやめた（元へ戻す）。 */
export interface Carry {
  move(point: Point): void;
  end(isDropped: boolean): void;
}

interface Grip {
  /** 指の下（2本なら、その真ん中）にある場所。 */
  readonly spot: Spot;
  /** 2本の指の間（1本なら 0）と、そのときの寄り方。 */
  readonly spread: number;
  readonly zoom: number;
}

export class Hands {
  readonly #camera: Camera;
  readonly #pressed: (point: Point, isAgain: boolean, isTouch: boolean) => void;
  readonly #take: (point: Point, isTouch: boolean) => Carry | null;
  readonly #fingers = new Map<number, Point>();
  #grip: Grip | null = null;
  /** はじめに触った点と、そこから動いたとみる長さ。押したことに、もうならないなら null。 */
  #start: { readonly point: Point; readonly slop: number } | null = null;
  #isDragging = false;
  /** 動かしている物。`over`：途中でやめて、指が離れるのを待っている（地図も、動かさない）。 */
  #carry: Carry | 'over' | null = null;
  /** さいごに触ったのが、マウスでないか（押した所の、当て方が替わる）。 */
  #isTouch = false;
  #trail: { readonly point: Point; readonly time: number }[] = [];
  #last: { readonly point: Point; readonly time: number } | null = null;

  constructor(camera: Camera, pressed: (point: Point, isAgain: boolean, isTouch: boolean) => void, take: (point: Point, isTouch: boolean) => Carry | null = () => null) {
    [this.#camera, this.#pressed, this.#take] = [camera, pressed, take];
  }

  /** 引っ張っている（か、2本の指で寄せている）途中か。 */
  get isDragging(): boolean {
    return this.#isDragging;
  }
  has(id: number): boolean {
    return this.#fingers.has(id);
  }
  get count(): number {
    return this.#fingers.size;
  }

  down(id: number, point: Point, slop: number, isTouch = false): void {
    this.#isTouch = isTouch;
    const isFirst = this.#fingers.size === 0;
    const wasMoving = isFirst && this.#camera.grab();
    this.#fingers.set(id, point);
    if (isFirst) this.#start = wasMoving ? null : { point, slop };
    else {
      this.#start = null;
      this.#isDragging = true;
      this.#endCarry(false);
    }
    // 止めるために触ったときは、ほんの少し動いただけで、引っ張り始める。
    if (wasMoving) this.#isDragging = true;
    this.#regrip();
  }

  move(id: number, point: Point, time: number): void {
    if (!this.#fingers.has(id)) return;
    this.#fingers.set(id, point);
    if (!this.#isDragging) {
      const start = this.#start;
      if (start === null) return;
      const [x, y] = [point.x - start.point.x, point.y - start.point.y];
      const part = start.slop / Math.hypot(x, y);
      if (!(part <= 1)) return;
      this.#start = null;
      this.#isDragging = true;
      this.#carry = this.#take(start.point, this.#isTouch);
      this.#fingers.set(id, { x: start.point.x + x * part, y: start.point.y + y * part });
      this.#regrip();
      this.#fingers.set(id, point);
    }
    if (this.#carry !== null) {
      if (this.#carry !== 'over') this.#carry.move(point);
      return;
    }
    const { middle, spread } = this.#held();
    if (this.#grip === null) return;
    const wider = this.#grip.spread > 0 && spread > 0 ? Math.log2(spread / this.#grip.spread) : 0;
    this.#camera.hold(this.#grip.spot, middle, this.#grip.zoom + wider);
    this.#trail = [...this.#trail.filter((one) => time - one.time <= RECENT_MS), { point: middle, time }];
  }

  up(id: number, time: number): void {
    const point = this.#fingers.get(id);
    if (point === undefined) return;
    this.#fingers.delete(id);
    if (this.#fingers.size > 0) return this.#regrip();
    this.#endCarry(true);
    const isPress = this.#start !== null;
    this.#end(isPress ? null : this.#speed(time));
    if (!isPress) return;
    const last = this.#last;
    const isAgain = last !== null && time - last.time < AGAIN.ms && Math.hypot(point.x - last.point.x, point.y - last.point.y) < AGAIN.px;
    // 3度めは、また1度めから数える。
    this.#last = isAgain ? null : { point, time };
    this.#pressed(point, isAgain, this.#isTouch);
  }

  /** 途中で取り上げられた（ページの送りになった・窓が替わった）。押したことにも、勢いにも、しない。 */
  cancel(id: number): void {
    if (!this.#fingers.delete(id)) return;
    if (this.#fingers.size > 0) this.#regrip();
    else this.#end(null);
  }

  /** 動かしている物があれば、元へ戻す。返すもの：戻したか。 */
  letGo(): boolean {
    if (this.#carry === null || this.#carry === 'over') return false;
    this.#endCarry(false);
    this.#carry = 'over';
    return true;
  }

  /** 触っている指を、全部忘れる（地図を替えた・外した）。 */
  clear(): void {
    if (this.#fingers.size === 0) return;
    this.#fingers.clear();
    this.#end(null);
  }

  #endCarry(isDropped: boolean): void {
    const carry = this.#carry;
    this.#carry = null;
    if (carry !== null && carry !== 'over') carry.end(isDropped);
  }

  #end(speed: Point | null): void {
    this.#endCarry(false);
    this.#start = null;
    this.#isDragging = false;
    this.#grip = null;
    this.#trail = [];
    this.#camera.release(speed);
  }

  /** はじめの2本の指の、真ん中と、間。 */
  #held(): { readonly middle: Point; readonly spread: number } {
    const [a, b] = [...this.#fingers.values()];
    if (a === undefined) return { middle: { x: 0, y: 0 }, spread: 0 };
    return b === undefined ? { middle: a, spread: 0 } : { middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, spread: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)) };
  }

  #regrip(): void {
    const { middle, spread } = this.#held();
    this.#grip = { spot: this.#camera.spotUnder(middle), spread, zoom: this.#camera.view.zoom };
    this.#trail = [];
  }

  /** 離したときの速さ。遅ければ、止めてから離したとみて、null。 */
  #speed(time: number): Point | null {
    const [from, to] = [this.#trail[0], this.#trail.at(-1)];
    if (from === undefined || to === undefined || time - to.time > RESTED_MS || to.time - from.time < 8) return null;
    const speed = { x: (to.point.x - from.point.x) / (to.time - from.time), y: (to.point.y - from.point.y) / (to.time - from.time) };
    return Math.hypot(speed.x, speed.y) < 0.15 ? null : speed;
  }
}
