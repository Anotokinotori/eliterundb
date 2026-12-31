// 地図の上の、ルート（DK-0188〜DK-0192）：線・地点・くらべる線・選んだ姿と、押す・引っ張る・数を直す口。
//
// - 画面は、`new MapRoute(stage, maps)` を1つ作って持つ。`useMapRoute`（route-tools.tsx）に渡すと、台に載る。
// - **値は持たない**：点の列も、選んだ所も、画面が `show` で渡す。直した値は、`onEdit` で返すだけ（渡し直されるまで、絵は、前のまま）。
// - 引っ張っているあいだは、線も付いてくる。離すまで、値を返さない。
import type { MapPosition, MapWarps, RouteStop } from '@eliterundb/domain';
import type { Maps } from '../sync/maps.ts';
import { Fader } from './fader.ts';
import { MARK_ORDER } from './map-marks.ts';
import { stepOf } from './marks.ts';
import { FADE_MS } from './paint.ts';
import { Pulled } from './pulled.ts';
import { halfOf, paintLegs, paintOther, paintStops, type Scene } from './route-paint.ts';
import { countedIn, isMovable, legAt, movedTo, type RouteHit, type RouteRange, type RouteShape, shapeOf, stopAt, stopName, type Stop } from './route-shape.ts';
import { Sprites } from './sprites.ts';
import type { MapDrag, MapFrame, MapLayer, MapStage } from './stage.ts';
import { type Box, clamp, groundOf, isInside, type Point, scaleOf, type Spot } from './view.ts';

export type RouteSource = Pick<Maps, 'shown' | 'subscribe' | 'warps'>;
/** 画面が渡すもの。 */
export interface RouteLook {
  readonly stops: readonly RouteStop[];
  /** 強く見せる、続いた区間。ほかの区間は、弱く見せる。null なら、どれも同じ。 */
  readonly range: RouteRange | null;
  /** 走っているときの、次の区間。弱くしない。`range` に、いまの区間を渡して使う。 */
  readonly next: number | null;
  /** 選んだ地点（点の列の番号）。 */
  readonly chosen: number | null;
  /** くらべる線。自分のルートの下に、細く描く。 */
  readonly others: readonly (readonly RouteStop[])[];
  /**
   * - `look`：見るだけ。
   * - `edit`：直す。通る所（via）が出て、敵地点と通る所を、引っ張って動かせる。
   * - `place`：続けて置く。`edit` に加えて、線を押しても、線ではなく、そこの地面を押したことになる。
   */
  readonly mode: 'look' | 'edit' | 'place';
}
export interface RouteShown extends RouteLook {
  /** 引っ張っている途中の点。 */
  readonly moving: number | null;
}
/** 直した値。`stop`：点の列の番号。 */
export type RouteEdit = { readonly kind: 'move'; readonly stop: number; readonly at: MapPosition } | { readonly kind: 'count'; readonly stop: number; readonly count: number };

/** 計算した形と、そのもと。 */
interface Made {
  readonly from: readonly unknown[];
  readonly shape: RouteShape;
  readonly others: readonly RouteShape[];
}

/** 重なりの順。印（MARK_ORDER）の、どれよりも上。 */
export const ROUTE_ORDER = MARK_ORDER.warps + 6;
const MOST = 999;
/** 矢印のキーで動く長さ（px）。Shift で、大きく。 */
const STEP = { small: 8, large: 40 } as const;

const within = ([left, top, right, bottom]: Box, { x, y }: Spot): Spot => ({ x: clamp(x, left, right), y: clamp(y, top, bottom) });

export class MapRoute {
  readonly stage: MapStage;
  readonly #maps: RouteSource;
  readonly #sprites: Sprites;
  readonly #watchers = new Set<() => void>();
  readonly #pressed = new Set<(hit: RouteHit) => void>();
  readonly #edited = new Set<(edit: RouteEdit) => void>();
  readonly #warps = new Pulled(({ warps }: MapWarps): ReadonlyMap<string, Spot> => new Map(warps.map((warp) => [warp.id, warp])), () => this.#set({}));
  /** 数を出す・消すを、短く重ねる。中身は、点の列の番号。 */
  readonly #fader = new Fader<number>();
  readonly #layer: MapLayer = {
    order: ROUTE_ORDER,
    draw: (pen, frame) => this.#draw(pen, frame),
    at: (point, frame, isTouch) => this.#hit(point, frame, isTouch),
    grab: (point, frame, isTouch) => this.#grab(point, frame, isTouch),
  };
  #shown: RouteShown = { stops: [], range: null, next: null, chosen: null, others: [], mode: 'look', moving: null };
  /** 台が、この層の点を引っ張っているか。はじめて動くまでは、`#moved` が無い。 */
  #isHeld = false;
  #moved: { readonly stop: number; readonly spot: Spot } | null = null;
  /** さいごに計算した形。 */
  #made: Made | null = null;
  #counted: { readonly shape: RouteShape; readonly step: number; readonly unit: number; readonly stops: ReadonlySet<number> } | null = null;

  constructor(stage: MapStage, maps: RouteSource) {
    [this.stage, this.#maps] = [stage, maps];
    this.#sprites = new Sprites(() => stage.redraw());
  }

  // ---- 画面が使う口 ----

  readonly shown = (): RouteShown => this.#shown;
  readonly subscribe = (heard: () => void): (() => void) => this.#listen(this.#watchers, heard);
  /** 出すものを渡す。点の列が替わった・見るだけになったら、引っ張っている途中の物は、元へ戻る。 */
  show(look: Partial<RouteLook>): void {
    if (this.#isHeld && ((look.stops !== undefined && look.stops !== this.#shown.stops) || look.mode === 'look')) this.stage.letGo();
    this.#set(look);
  }
  /** 地点か線を押したときに呼ぶ。聞いている者がいるあいだだけ、押せる。返す関数で、やめる。 */
  onPress(heard: (hit: RouteHit) => void): () => void {
    const stop = this.#listen(this.#pressed, heard);
    this.stage.redraw();
    return () => {
      stop();
      this.stage.redraw();
    };
  }
  /** 値を直したときに呼ぶ（離したとき・キーで動かしたとき・数を変えたとき）。 */
  readonly onEdit = (heard: (edit: RouteEdit) => void): (() => void) => this.#listen(this.#edited, heard);
  /** 地点を押したことにする（キーで決めたとき）。 */
  press(stop: number): void {
    const one = this.#stopOf(stop);
    if (one !== null) this.#say({ kind: 'stop', at: stop, segment: one.segment });
  }
  /** 予定敵数を、足す・引く。 */
  count(stop: number, by: number): void {
    const one = this.#shown.stops[stop];
    if (one?.kind !== 'enemyGroup') return;
    const count = clamp(one.plannedCount + by, 0, MOST);
    if (count !== one.plannedCount) this.#edit({ kind: 'count', stop, count });
  }
  /** 地点を、画面の上下左右へ、1歩動かす（キーで）。見えている所から出たら、地図が付いてくる。 */
  step(stop: number, right: number, down: number, isLarge: boolean): void {
    const [one, look, { map }] = [this.#shown.stops[stop], this.stage.look(), this.stage.shown()];
    if (one === undefined || !isMovable(one) || look === null || map === null || one.at.map !== map.id) return;
    const px = (isLarge ? STEP.large : STEP.small) / scaleOf(look.zoom);
    const spot = within(groundOf(map.tiles).whole, { x: one.at.x + right * px, y: one.at.y + down * px });
    this.#move(stop, spot);
    if (!isInside(look.box, spot)) this.stage.go({ spot });
  }
  /** 読み上げで呼ぶ、地点の名前。 */
  nameOf(stop: number): string {
    const name = stopName(this.#shown.stops, stop);
    return this.#stopOf(stop)?.isGone === true ? `${name}（いまの地図に、ありません）` : name;
  }
  /** 地点の、いまの場所。 */
  spotOf(stop: number): MapPosition | null {
    const [one, now] = [this.#shown.stops[stop], this.#stopOf(stop)];
    return one === undefined || now === null ? null : { ...one.at, x: now.x, y: now.y };
  }
  /** 同じ場所のワープに並べるため、印を、場所より右へずらして描いている長さ（px。字が、ふつうの大きさのとき）。 */
  besideOf(stop: number): number {
    return this.#stopOf(stop)?.dx ?? 0;
  }
  /** 台に載せる。返す関数で、外す。 */
  attach(): () => void {
    const stops = [
      this.stage.add(this.#layer),
      this.#maps.subscribe(() => {
        if (this.#maps.shown().state === 'stopped') this.#warps.clear();
        else this.#warps.retry();
        this.stage.redraw();
      }),
      this.stage.onPress(({ hit }) => {
        if (hit?.layer === this.#layer) this.#say(hit.what as RouteHit);
      }),
    ];
    return () => {
      if (this.#isHeld) this.stage.letGo();
      for (const stop of stops) stop();
      this.#warps.clear();
      this.#sprites.clear();
      [this.#moved, this.#made, this.#counted] = [null, null, null];
      this.#fader.clear();
    };
  }

  // ---- 中 ----

  #listen<T>(all: Set<T>, one: T): () => void {
    all.add(one);
    return () => void all.delete(one);
  }
  #say(hit: RouteHit): void {
    for (const heard of this.#pressed) heard(hit);
  }
  #edit(edit: RouteEdit): void {
    for (const heard of this.#edited) heard(edit);
  }
  /** 動かした先を返す。同じ場所なら、返さない。 */
  #move(stop: number, to: Spot): void {
    const one = this.#shown.stops[stop];
    if (one === undefined) return;
    const at = movedTo(one, to);
    if (at.x !== one.at.x || at.y !== one.at.y) this.#edit({ kind: 'move', stop, at });
  }
  #set(change: Partial<RouteLook>): void {
    this.#shown = { ...this.#shown, ...change, moving: this.#moved?.stop ?? null };
    this.stage.redraw();
    for (const heard of this.#watchers) heard();
  }
  /** いま渡されているものと、届いているワープでの、その点。描いてある形（`#made`）は、次のこままで、前のもののことがある。 */
  #stopOf(stop: number): Stop | null {
    const { stops } = this.#shown;
    const map = stops[stop]?.at.map;
    if (map === undefined) return null;
    const { stops: all } = shapeOf({ stops, map, floor: null, range: null, next: null, chosen: null, warps: this.#warps.of(map), moved: this.#moved });
    return all.find(({ at }) => at === stop) ?? null;
  }

  /** いまの地図・階での形。もとが替わったときだけ、計算し直す。 */
  #shapeOn({ map, floor }: MapFrame): Made {
    const { stops, range, next, chosen, others } = this.#shown;
    const hasWarp = [stops, ...others].some((all) => all.some(({ kind, at }) => kind === 'warp' && at.map === map.id));
    const warps = hasWarp ? this.#warps.want(map.id, map.warps, () => this.#maps.warps(map)) : null;
    const from = [stops, range, next, chosen, others, warps, this.#moved, map.id, floor?.id ?? null];
    if (this.#made !== null && from.every((one, at) => one === this.#made?.from[at])) return this.#made;
    const at = { map: map.id, floor: floor?.id ?? null, warps };
    // 点の列か地図が替わったら、数の出入りは、重ねない（はじめから、濃く出す）。
    if (this.#made?.from[0] !== stops || this.#made.from[7] !== map.id) this.#counted = null;
    return (this.#made = { from, shape: shapeOf({ ...at, stops, range, next, chosen, moved: this.#moved }), others: others.map((one) => shapeOf({ ...at, stops: one, range: null, next: null, chosen: null })) });
  }
  #countedOn(shape: RouteShape, zoom: number, unit: number): ReadonlySet<number> {
    const step = stepOf(zoom - Math.log2(unit));
    const had = this.#counted;
    if (had === null || had.shape !== shape || had.step !== step || had.unit !== unit) this.#counted = { shape, step, unit, stops: countedIn(shape, zoom, unit) };
    return this.#counted?.stops ?? new Set();
  }
  #draw(pen: CanvasRenderingContext2D, frame: MapFrame): void {
    const { shape, others } = this.#shapeOn(frame);
    const { place, size: { width, height }, ratio, unit, view: { zoom }, now, isStill } = frame;
    const had = this.#counted?.stops;
    const counted = this.#countedOn(shape, zoom, unit);
    // 引っ張っているあいだは、まわりの数が、ちらつかないように、すぐ替える。
    if (this.#fader.step(counted, had !== undefined && had !== counted && this.#moved === null, now, isStill ? 0 : FADE_MS)) frame.again();
    const scene: Scene = { place, frame: [0, 0, width, height], ratio, unit, sprites: this.#sprites };
    for (const other of others) paintOther(pen, other, scene);
    paintLegs(pen, shape, scene);
    const names = new Map(this.stage.shown().maps.map(({ id, name }) => [id as string, name]));
    paintStops(pen, shape, scene, { countOf: ({ at }) => this.#fader.alphaOf(at), hasVias: this.#shown.mode !== 'look', hasNumbers: true, nameOf: (map) => names.get(map) ?? 'ほかの地図' });
  }
  #stopAt(point: Point, frame: MapFrame, isTouch: boolean): Stop | null {
    const { shape } = this.#shapeOn(frame);
    const counted = this.#countedOn(shape, frame.view.zoom, frame.unit);
    const isEditing = this.#shown.mode !== 'look';
    return stopAt(shape, point, frame.place, frame.unit, isTouch, (stop) => (stop.kind === 'via' && !isEditing ? 0 : halfOf(stop, counted.has(stop.at)) + 1));
  }
  #hit(point: Point, frame: MapFrame, isTouch: boolean): RouteHit | null {
    if (this.#pressed.size === 0 || this.#shown.stops.length === 0) return null;
    const stop = this.#stopAt(point, frame, isTouch);
    if (stop !== null) return { kind: 'stop', at: stop.at, segment: stop.segment };
    if (this.#shown.mode === 'place') return null;
    const leg = legAt(this.#shapeOn(frame).shape, point, frame.place, frame.unit, isTouch);
    return leg && { kind: 'leg', at: leg.after, segment: leg.segment };
  }
  #grab(point: Point, frame: MapFrame, isTouch: boolean): MapDrag | null {
    if (this.#shown.mode === 'look' || this.#edited.size === 0) return null;
    const { stops } = this.#shown;
    const stop = this.#stopAt(point, frame, isTouch);
    const one = stop === null ? undefined : stops[stop.at];
    if (stop === null || one === undefined || !isMovable(one)) return null;
    // つかんだ所と、点の真ん中の、ずれ。指の下で、跳ねない。
    const { x, y } = frame.place(stop);
    const scale = scaleOf(frame.view.zoom);
    const [dx, dy] = [(x - point.x) / scale, (y - point.y) / scale];
    const { whole } = groundOf(frame.map.tiles);
    this.#isHeld = true;
    return {
      move: (spot) => {
        const isFirst = this.#moved === null;
        this.#moved = { stop: stop.at, spot: within(whole, { x: spot.x + dx, y: spot.y + dy }) };
        if (isFirst) this.#set({});
        else this.stage.redraw();
      },
      end: (isDropped) => {
        const last = this.#moved;
        [this.#isHeld, this.#moved] = [false, null];
        if (last === null) return;
        if (isDropped) this.#move(last.stop, last.spot);
        this.#set({});
      },
    };
  }
}
