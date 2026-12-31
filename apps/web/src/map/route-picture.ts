// ルートの絵を、1枚ずつ描く（DK-0193）：区間1つか、ルートの全体を、渡された canvas の大きさに。一覧の小さな絵と、小さな窓に使う。
//
// - 線と地点は、地図の上と同じ描き方（route-paint.ts）。地面は、同じ絵のマス。小さな絵では、数字を出さない。
// - 頼まれた順に、少しずつ描く。1度に取りかかるのは、`JOBS` 枚まで。やめたもの（`signal`）の分は、取りかけでも、やめる。
// - 地図の絵が届かない・止めているときは、線と地点だけを描く。描き終わるまで、canvas には触らない（前の絵のまま）。
// - 絵のマスは、`Maps` が中身（Blob）で返すものだけを使う。ほかの住所の画像を貼らないので、canvas の中身は、いつも読み出せる。
import { MAP_TILE_SIDE, type MapEntry, type RouteStop } from '@eliterundb/domain';
import type { Maps, MapsShown } from '../sync/maps.ts';
import { cellsIn, levelFor, picturesIn } from './cells.ts';
import { decode } from './decode.ts';
import { OUTSIDE, paintGround } from './paint.ts';
import { paintLegs, paintStops, type Scene } from './route-paint.ts';
import { countedIn, mainMap, routeBox, type RouteRange, type RouteShape, shapeOf } from './route-shape.ts';
import { Shelf } from './shelf.ts';
import { figure, Sprites, token } from './sprites.ts';
import { type Box, boxOf, clamp, fitZoom, middleSpot, type Point, pointOf, type Size, type View } from './view.ts';

export type PictureSource = Pick<Maps, 'open' | 'shown' | 'subscribe' | 'picture'>;
export interface PictureOrder {
  readonly stops: readonly RouteStop[];
  /** この区間だけを描く。null なら、全体。2つの地図にまたがるときは、点の多いほう。 */
  readonly range: RouteRange | null;
  /** 大きさ（px）と、1px に入る画素の数。 */
  readonly width: number;
  readonly height: number;
  readonly ratio: number;
}
/** `ground`：地図の絵の上に描いた。`bare`：線と地点だけ。`cancelled`：途中でやめた（何も描いていない）。 */
export type PictureDone = 'ground' | 'bare' | 'cancelled';

/** 1度に取りかかる、絵の数と、マスの数・解いたマスの全部で使ってよい場所（バイト）・続けて描いてよい長さ（ミリ秒）。 */
const [JOBS, TILES, BYTES, WORK_MS] = [8, 40, 48_000_000, 6];
/** 数字の書体を待つ長さ（ミリ秒）。過ぎたら、代わりの書体で描き、届いたときに、描き直す。 */
const FONT_MS = 3000;
/** 棚に入る、マスの数。 */
const MOST = Math.floor(BYTES / (4 * MAP_TILE_SIDE ** 2));
/** 縦横の短いほうが、この px より小さければ、印を小さくし、数字を出さない。 */
const SMALL = 200;
/** 近くだけの区間でも、これより狭くは寄らない（ゲームの座標での幅）。まわりの地形で、どこか分かるように。 */
const LEAST = 900;
/** 端の点の、印の分の余白（px）。 */
const EDGE = 14;
/** 印の大きさ（1 で、地図の上と同じ）。 */
const unitOf = ({ width, height }: Size): number => {
  const short = Math.min(width, height);
  return short < SMALL ? clamp(short / SMALL, 0.6, 0.8) : 1;
};

/** その段の、絵に掛かるマス。 */
const tilesOn = ({ tiles }: MapEntry, level: number, box: Box): string[] => picturesIn(tiles, cellsIn(tiles, level, box));

interface Job {
  readonly canvas: HTMLCanvasElement;
  readonly order: PictureOrder;
  readonly done: (how: PictureDone) => void;
  plan: Plan | null;
}
/** 描き方。`map` が null なら、地面は無い。 */
interface Plan {
  readonly map: MapEntry | null;
  readonly shape: RouteShape;
  readonly view: View;
  readonly middle: Point;
  readonly box: Box;
  readonly level: number;
  readonly tiles: readonly string[];
}

export class RoutePictures {
  readonly #maps: PictureSource;
  readonly #shelf: Shelf<ImageBitmap>;
  readonly #sprites = new Sprites(() => this.#ready === 'yes' && this.#again());
  readonly #watchers = new Set<() => void>();
  #jobs: Job[] = [];
  /** 一覧と、数字の書体が、そろったか。 */
  #ready: 'no' | 'asked' | 'yes' = 'no';
  /** このあと、仕事をする予定があるか。 */
  #isPlanned = false;
  /** さいごに見た、地図の一覧。 */
  #shown: MapsShown;
  /** 届かなかったマスのある絵を、描いたか。 */
  #hasHole = false;
  #turn = 0;
  #forget: (() => void) | null = null;

  constructor(maps: PictureSource) {
    this.#maps = maps;
    this.#shown = maps.shown();
    this.#shelf = new Shelf({ picture: maps.picture, decode, changed: () => this.#later(), most: BYTES });
  }

  /** 描き直すときが来るたびに、増える数（止まった・戻った・届くようになった・書体が遅れて届いた）。`useSyncExternalStore` に渡せる。 */
  readonly turn = (): number => this.#turn;
  readonly subscribe = (heard: () => void): (() => void) => {
    if (this.#watchers.size === 0) this.#forget = this.#maps.subscribe(() => this.#heard());
    this.#watchers.add(heard);
    return () => {
      this.#watchers.delete(heard);
      if (this.#watchers.size > 0) return;
      this.#forget?.();
      this.#forget = null;
      // もう、だれも使っていない。
      this.#shelf.clear();
      this.#sprites.clear();
      this.#later();
    };
  };

  /** 描く。描き終えたら（やめたら）、どうだったかを返す。 */
  paint(canvas: HTMLCanvasElement, order: PictureOrder, signal: AbortSignal): Promise<PictureDone> {
    return new Promise((resolve) => {
      const done = (how: PictureDone): void => {
        signal.removeEventListener('abort', stop);
        this.#jobs = this.#jobs.filter((one) => one !== job);
        resolve(how);
      };
      const stop = (): void => {
        done('cancelled');
        this.#later();
      };
      const job: Job = { canvas, order, done, plan: null };
      if (signal.aborted || order.width < 1 || order.height < 1) return resolve('cancelled');
      signal.addEventListener('abort', stop);
      this.#jobs.push(job);
      this.#later();
    });
  }

  #heard(): void {
    const shown = this.#maps.shown();
    if (shown.state === 'stopped') this.#shelf.clear();
    else this.#shelf.retry();
    if (shown === this.#shown && !this.#hasHole) return;
    [this.#shown, this.#hasHole] = [shown, false];
    this.#again();
  }
  /** 描いた絵を、描き直してもらう。 */
  #again(): void {
    this.#turn++;
    for (const heard of this.#watchers) heard();
    this.#later();
  }
  #later(): void {
    if (this.#isPlanned) return;
    this.#isPlanned = true;
    setTimeout(() => {
      this.#isPlanned = false;
      this.#work();
    });
  }
  /** 前のほうの絵のマスを頼み、そろったものから描く。 */
  #work(): void {
    if (this.#jobs.length === 0) return this.#shelf.want([]);
    if (this.#ready !== 'yes') {
      if (this.#ready === 'asked') return;
      this.#ready = 'asked';
      const late = new Promise((done) => setTimeout(done, FONT_MS));
      void Promise.allSettled([this.#maps.open(), Promise.race([document.fonts.load(figure(16)), late])]).then(() => {
        this.#ready = 'yes';
        this.#later();
      });
      return;
    }
    const wanted = new Set<string>();
    const front: [Job, Plan][] = [];
    for (const job of this.#jobs) {
      const plan = (job.plan ??= this.#planOf(job.order));
      if (front.length === JOBS || (front.length > 0 && wanted.size + plan.tiles.length > TILES)) break;
      for (const path of plan.tiles) wanted.add(path);
      front.push([job, plan]);
    }
    this.#shelf.want([...wanted].map((path) => ({ key: path, path })));
    const from = performance.now();
    for (const [job, plan] of front) {
      if (!this.#shelf.isSettled(plan.tiles)) continue;
      job.done(this.#paint(job, plan));
      // 長さは、描いたあとで見る：1枚も描かずにやめると、次を頼む所が、どこにも無くなる。
      if (performance.now() - from > WORK_MS) break;
    }
    // 描いた分だけ、次を頼む。
    if (front.some(([job]) => !this.#jobs.includes(job))) this.#later();
  }

  #planOf({ stops, range, width, height }: PictureOrder): Plan {
    const id = mainMap(stops, range) ?? '';
    const shown = this.#maps.shown();
    const map = (shown.state === 'ready' ? shown.maps : []).find((one) => one.id === id) ?? null;
    const shape = shapeOf({ stops, map: id, floor: null, range: null, next: null, chosen: null, warps: null, only: range });
    const around = routeBox(stops, id, range) ?? [0, 0, 0, 0];
    const size = { width, height };
    // 端の点の印と、右へ並べたワープの印が、切れないだけの、余白を取る。
    const unit = unitOf(size);
    const beside = Math.min(width / 3, Math.max(0, ...shape.stops.map(({ dx }) => dx)) * unit);
    const room = { width: Math.max(1, width - 2 * EDGE * unit - beside), height: Math.max(1, height - 2 * EDGE * unit) };
    const view = { ...middleSpot(around), zoom: Math.min(fitZoom(around, room), Math.log2(width / LEAST)) };
    const middle = { x: (width - beside) / 2, y: height / 2 };
    const box = boxOf(view, middle, size);
    if (map === null) return { map, shape, view, middle, box, level: 0, tiles: [] };
    // 小さな絵の地面は、細かい画面でも、1倍の絵で足りる。棚に入り切らないほど大きな絵は、粗い段にする（入り切らないと、いつまでも、そろわない）。
    let level = levelFor(map.tiles, view.zoom, 1);
    let tiles = tilesOn(map, level, box);
    while (tiles.length > MOST && level > map.tiles.zooms[0]) tiles = tilesOn(map, --level, box);
    return { map, shape, view, middle, box, level, tiles };
  }

  /** 地面を描けるか。その段が届かなくても、前に別の大きさで描いたときの、粗い段か、1つ細かい段があれば、描ける（電波の無い所で、スマホの向きを替えたとき）。 */
  #hasGround(map: MapEntry, level: number, box: Box): boolean {
    const [least, finest] = map.tiles.zooms;
    for (let one = Math.min(level + 1, finest); one >= least; one--) if (this.#shelf.stateOf(tilesOn(map, one, box)) === 'ready') return true;
    return false;
  }

  #paint({ canvas, order: { width, height, ratio } }: Job, { map, shape, view, middle, box, level, tiles }: Plan): PictureDone {
    [canvas.width, canvas.height] = [Math.round(width * ratio), Math.round(height * ratio)];
    const pen = canvas.getContext('2d');
    if (pen === null) return 'cancelled';
    const hasGround = map !== null && this.#hasGround(map, level, box);
    // 絵の無い所は、薄い面。マスが一部だけのとき、濃い色は、地図の外だけ。
    const blank = token('--color-wash');
    pen.fillStyle = hasGround ? OUTSIDE : blank;
    pen.fillRect(0, 0, canvas.width, canvas.height);
    if (hasGround) paintGround(pen, { tiles: map.tiles, shelf: this.#shelf, view, middle, ratio, level, box, now: performance.now(), fade: 0, blank });
    this.#hasHole ||= !hasGround || tiles.some((path) => this.#shelf.stateOf([path]) === 'lost');
    const unit = unitOf({ width, height });
    const isSmall = unit < 1;
    const scene: Scene = { place: (spot) => pointOf(view, middle, spot), frame: [0, 0, width, height], ratio, unit, sprites: this.#sprites };
    pen.save();
    pen.scale(ratio, ratio);
    const counted = isSmall ? new Set<number>() : countedIn(shape, view.zoom, unit);
    paintLegs(pen, shape, scene);
    paintStops(pen, shape, scene, { countOf: ({ at }) => (counted.has(at) ? 1 : 0), hasVias: false, hasNumbers: !isSmall, nameOf: null });
    pen.restore();
    return hasGround ? 'ground' : 'bare';
  }
}
