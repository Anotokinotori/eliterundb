// 地図の視点を持ち、動かす物（DK-0174）。DOM と時計を知らない：時刻は `step` に渡す。
//
// - 手で持っているあいだ（`hold`）は、指の下の場所を、指の下に置き続ける。離したら（`release`）、勢いで滑るか、端の内へ戻る。
// - 「範囲を収める」で動いたあとは、手で動かすまで、大きさや板が替わるたびに、収め直す。
// - 動きを減らす設定（`isStill`）では、どの動きも、途中を見せずに移る。
import { type Flight, flightOf, type Glide, glideOf, settle, STEP_MS } from './flight.ts';
import { type Aim, aimed, clamp, type Ground, kept, limitsOf, middleOf, NO_SIDES, openOf, type Point, scaleOf, type Sides, type Size, type Spot, spotOf, stretched, type View, viewWith } from './view.ts';

/** 回して寄る動きが、行き先に近づく速さ（ミリ秒で 1/e）。 */
const WHEEL_MS = 70;
/** 動き始めのこまを、この分だけ進んだ所から描く（ミリ秒。操作のあとの、はじめのこまで、もう動いている）。 */
const HEAD_MS = 16;
/** 行き先まで、これだけも残っていなければ、もう止まっているとみる（px・段）。 */
const REST = { px: 8, zoom: 0.05 } as const;

type Move =
  | { readonly kind: 'fly'; readonly flight: Flight; from: number | null }
  | { readonly kind: 'glide'; readonly glide: Glide; readonly view: View; from: number | null }
  | { readonly kind: 'wheel'; readonly spot: Spot; readonly point: Point; readonly zoom: number; from: number | null };

const same = (a: View, b: View): boolean => a.x === b.x && a.y === b.y && a.zoom === b.zoom;

export class Camera {
  readonly #isStill: () => boolean;
  #ground: Ground = { whole: [0, 0, 1, 1], max: 0 };
  #size: Size = { width: 0, height: 0 };
  #sides: Sides = NO_SIDES;
  #view: View = { x: 0, y: 0, zoom: 0 };
  #middle: Point = { x: 0, y: 0 };
  #move: Move | null = null;
  /** 板が開いた・閉じたあと、真ん中が動いている途中。 */
  #slide: { readonly from: Point; since: number | null } | null = null;
  #aim: Aim | null = null;
  #isHeld = false;
  /** 持っているあいだの、端の手応えを付ける前の視点。 */
  #raw: View | null = null;

  constructor(isStill: () => boolean) {
    this.#isStill = isStill;
  }

  get view(): View {
    return this.#view;
  }
  /** 視点の場所が来る、画面の点。 */
  get middle(): Point {
    return this.#middle;
  }
  get size(): Size {
    return this.#size;
  }
  get sides(): Sides {
    return this.#sides;
  }
  get limits(): { readonly min: number; readonly max: number } {
    return limitsOf(this.#ground, this.#size, this.#sides);
  }
  get isMoving(): boolean {
    return this.#isHeld || this.#move !== null || this.#slide !== null;
  }
  /** いまの動きが終わったときの視点。動いていなければ、今の視点。 */
  get goal(): View {
    const move = this.#move;
    if (move === null) return this.#view;
    if (move.kind === 'fly') return move.flight.to;
    if (move.kind === 'glide') return this.#kept(this.#slid(move, Infinity));
    return this.#kept(viewWith(move.spot, move.point, move.zoom, middleOf(this.#size, this.#sides)));
  }

  /** 地図を替える。`aim`：はじめに見せる所（View なら、前に見ていた所）。 */
  open(ground: Ground, aim: Aim | View): void {
    this.#ground = ground;
    this.#move = null;
    this.#aim = null;
    this.#isHeld = false;
    if ('zoom' in aim && 'x' in aim) this.#view = this.#kept(aim);
    else this.go(aim, true);
  }

  /** 同じ地図の、新しい版。見ていた所と、いまの動きは、そのまま。広さが替わって、外に出る分だけ、収め直す。 */
  reground(ground: Ground): void {
    this.#ground = ground;
    this.#again(false);
  }

  resize(size: Size): void {
    this.#size = size;
    if (this.#isHeld) return this.#recenter();
    this.#slide = null;
    this.#middle = middleOf(size, this.#sides);
    this.#again(true);
  }

  /** 板に隠れる分が替わった。`now`：動きを見せずに合わせる（まだ何も見せていないとき）。 */
  hide(sides: Sides, now: boolean): void {
    this.#sides = sides;
    const to = middleOf(this.#size, sides);
    if (to.x === this.#middle.x && to.y === this.#middle.y) return this.#again(now);
    if (this.#isHeld) this.#recenter();
    else if (now || this.#isStill()) {
      this.#slide = null;
      this.#middle = to;
    } else this.#slide = { from: this.#middle, since: null };
    this.#again(now);
  }

  /** 見せたい所へ動く。`now`：すぐ移る。手で持っているあいだは、手に従う（動かない）。 */
  go(aim: Aim, now = false, ms?: number): void {
    if (this.#isHeld) return;
    this.#aim = 'spot' in aim && !('fill' in aim) ? null : aim;
    this.#fly(aimed(aim, this.goal, this.#ground, this.#size, this.#sides), now, ms);
  }

  /** 寄る・引く。続けて押した分は、足していく。`point`：動かさない、画面の点（省けば、見える所の真ん中）。 */
  zoom(by: number, point?: Point): void {
    if (this.#isHeld) return;
    const goal = this.goal;
    const { min, max } = this.limits;
    const middle = middleOf(this.#size, this.#sides);
    const zoom = clamp(goal.zoom + by, min, max);
    this.#aim = null;
    this.#fly(this.#kept(viewWith(spotOf(goal, middle, point ?? middle), point ?? middle, zoom, middle)), false);
  }

  /** 横へ、縦へ、画面の px だけ動く。 */
  pan(x: number, y: number): void {
    if (this.#isHeld) return;
    const goal = this.goal;
    this.#aim = null;
    this.#fly(this.#kept({ ...spotOf(goal, { x: 0, y: 0 }, { x, y }), zoom: goal.zoom }), false);
  }

  /** 車輪を回した。`point` の下の場所は、動かさない。 */
  wheel(by: number, point: Point): void {
    if (this.#isHeld) return;
    const { min, max } = this.limits;
    const last = this.#move?.kind === 'wheel' ? this.#move : null;
    this.#recenter();
    this.#aim = null;
    this.#move = { kind: 'wheel', spot: spotOf(this.#view, this.#middle, point), point, zoom: clamp((last?.zoom ?? this.#view.zoom) + by, min, max), from: last?.from ?? null };
    if (this.#isStill()) this.#rest(this.goal);
  }

  /** 触った。動いていれば、そこで止まる。返すもの：目に見えて動いていたか。 */
  grab(): boolean {
    const { goal } = this;
    const left = Math.hypot(goal.x - this.#view.x, goal.y - this.#view.y) * scaleOf(this.#view.zoom);
    const wasMoving = left > REST.px || Math.abs(goal.zoom - this.#view.zoom) > REST.zoom;
    this.#recenter();
    this.#move = null;
    this.#isHeld = true;
    this.#raw = null;
    return wasMoving;
  }

  /** 画面の点の下の、持つ場所。端の外へ引っ張っている途中でも、持ち直したときに、絵が跳ねない。 */
  spotUnder(point: Point): Spot {
    return spotOf(this.#raw ?? this.#view, this.#middle, point);
  }

  /** 持っている場所 `spot` を、指の下 `point` に置く。`zoom` は、2本の指の開きで替わる。 */
  hold(spot: Spot, point: Point, zoom: number): void {
    const { min, max } = this.limits;
    this.#aim = null;
    this.#raw = viewWith(spot, point, clamp(zoom, min, max), this.#middle);
    this.#view = stretched(this.#raw, this.#ground, this.#size, this.#sides);
  }

  /** 持っているあいだに、画面の px だけ、ずらす。端で止まる。 */
  nudge(x: number, y: number): void {
    [this.#aim, this.#raw] = [null, null];
    this.#view = this.#kept({ ...spotOf(this.#view, { x: 0, y: 0 }, { x, y }), zoom: this.#view.zoom });
  }

  /** 離した。`speed`：そのときの速さ（px／ミリ秒）。 */
  release(speed: Point | null): void {
    this.#isHeld = false;
    this.#raw = null;
    const home = this.#kept(this.#view);
    if (!same(home, this.#view)) this.#fly(home, false);
    else if (speed !== null && !this.#isStill()) this.#move = { kind: 'glide', glide: glideOf(speed), view: this.#view, from: null };
  }

  /** 時刻 `now`（ミリ秒）まで進める。返すもの：次のこまも要るか（指で持っているだけなら、要らない）。 */
  step(now: number): boolean {
    const slide = this.#slide;
    if (slide !== null) {
      slide.since ??= now - HEAD_MS;
      const part = settle((now - slide.since) / STEP_MS);
      const to = middleOf(this.#size, this.#sides);
      this.#middle = { x: slide.from.x + (to.x - slide.from.x) * part, y: slide.from.y + (to.y - slide.from.y) * part };
      if (part >= 1) this.#slide = null;
    }
    const move = this.#move;
    if (move !== null) {
      const since = (move.from ??= now - HEAD_MS);
      if (move.kind === 'fly') {
        const time = move.flight.ms > 0 ? (now - since) / move.flight.ms : 1;
        this.#view = move.flight.at(time);
        if (time >= 1) this.#move = null;
      } else if (move.kind === 'glide') {
        const isDone = now - since >= move.glide.ms;
        // 端に当たったら、端に沿って滑る。
        this.#view = this.#kept(this.#slid(move, isDone ? Infinity : now - since));
        if (isDone) this.#move = null;
      } else {
        const left = (this.#view.zoom - move.zoom) * Math.exp(-Math.max(0, now - since) / WHEEL_MS);
        move.from = now;
        const isDone = Math.abs(left) < 0.002;
        this.#view = this.#kept(viewWith(move.spot, move.point, move.zoom + (isDone ? 0 : left), this.#middle));
        if (isDone) this.#move = null;
      }
    }
    return this.#move !== null || this.#slide !== null;
  }

  #kept(view: View): View {
    return kept(view, this.#ground, this.#size, this.#sides);
  }

  #slid({ glide, view }: { readonly glide: Glide; readonly view: View }, ms: number): View {
    const { x, y } = glide.at(ms);
    return { ...spotOf(view, { x: 0, y: 0 }, { x: -x, y: -y }), zoom: view.zoom };
  }

  #rest(view: View): void {
    this.#move = null;
    this.#view = view;
  }

  #fly(to: View, now: boolean, ms?: number): void {
    if (now || this.#isStill() || same(to, this.#view)) this.#rest(to);
    else this.#move = { kind: 'fly', flight: flightOf(this.#view, to, openOf(this.#size, this.#sides).width, ms), from: null };
  }

  /** 真ん中の数え方を、動き終わったあとのものに替える。見えている絵は、動かさない。 */
  #recenter(): void {
    const to = middleOf(this.#size, this.#sides);
    this.#view = { ...spotOf(this.#view, this.#middle, to), zoom: this.#view.zoom };
    if (this.#raw !== null) this.#raw = { ...spotOf(this.#raw, this.#middle, to), zoom: this.#raw.zoom };
    this.#middle = to;
    this.#slide = null;
  }

  /** 大きさ・板・動ける広さが替わった。収めた範囲があれば、収め直す。無ければ、限りの中に収めるだけ。 */
  #again(now: boolean): void {
    if (this.#isHeld) return;
    const to = this.#aim === null ? this.#kept(this.goal) : aimed(this.#aim, this.goal, this.#ground, this.#size, this.#sides);
    if (same(to, this.goal)) return;
    this.#fly(to, now, STEP_MS);
  }
}
