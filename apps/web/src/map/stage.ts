// 地図の台（DK-0174〜DK-0177）。canvas に、地面の絵と、上に載せる層を描き、操作を受ける。
//
// - 画面は、`new MapStage(maps, はじめに見せる所)` を1つ作って持ち、`<MapView stage={…}>` に渡す。React が描き直しても、canvas は、作り直さない。
//   一覧から動かすときも、この台に言う（`go`・`show`）。2つの地図を並べるなら、台を2つ作る。
// - 描くのは、変わったときだけ。動いているあいだと、絵が入れ替わる途中だけ、次のこまを頼む。見えない所にあるときと、裏のタブでは、休む。
// - 絵は、いまの動きが終わったときに見える所の分だけを頼む。取れなかった絵は、`Maps` の知らせが来たら、頼み直す。
import type { MapEntry } from '@eliterundb/domain';
import type { Maps } from '../sync/maps.ts';
import { watchSize } from '../ui/size.ts';
import { Camera } from './camera.ts';
import { cellsIn, levelFor, picturesIn, type Wanted, wantedFor } from './cells.ts';
import { decode } from './decode.ts';
import { FADE_MS, OUTSIDE, paintFloor, paintGround } from './paint.ts';
import { type FloorPlace, type MapFloor, placeNear, placesOf } from './floors.ts';
import { type Carry, Hands } from './hands.ts';
import { listen } from './listen.ts';
import { Shelf } from './shelf.ts';
import { type Aim, type Box, boxOf, clamp, type Ground, groundOf, middleOf, overlaps, type Point, pointOf, sidesOf, type Size, type Spot, spotOf, type View } from './view.ts';

/** 台が使う、地図のデータの口。 */
export type MapSource = Pick<Maps, 'open' | 'shown' | 'subscribe' | 'floors' | 'picture'>;
/**
 * はじめに見せる所。`map` を省けば、一覧のはじめの地図（一覧に無い番号なら、`none` になる）。`aim` を省けば、全体。
 * `waits`：`show`・`go`・`whole` で言われるまで、何も出さない（ルートなどのデータを待つあいだ、別の所を1度見せて、飛ばないように）。
 */
export interface MapStart {
  readonly map?: string;
  readonly aim?: Aim;
  readonly waits?: boolean;
}

/** 層が描くときに見る、いまの視点。点は、地図の左上からの px。 */
export interface MapFrame {
  readonly map: MapEntry;
  readonly floor: MapFloor | null;
  readonly view: View;
  /** 画面に出ている範囲（板の下も含む）と、その大きさ。 */
  readonly box: Box;
  readonly size: Size;
  readonly now: number;
  /** 1px に入る画素の数（小さな絵を、前もって描く細かさ）。 */
  readonly ratio: number;
  /** 印と字の大きさの倍率。ブラウザで字を大きくしている人には、字と同じだけ大きくする（2倍まで）。 */
  readonly unit: number;
  /** 動きを減らす設定か。 */
  readonly isStill: boolean;
  readonly place: (spot: Spot) => Point;
  /** 次のこまも描く（層の中で、何かが動いている途中）。 */
  readonly again: () => void;
}
/** 地面の上に載せるもの（印・線など）。筆の単位は px で、端末の細かさ（3倍まで）で描かれる。描いたあとの筆の設定は、台が戻す。 */
export interface MapLayer {
  /** 重なりの順。大きいほど、上。 */
  readonly order: number;
  readonly draw: (pen: CanvasRenderingContext2D, frame: MapFrame) => void;
  /** 押した点にある物。無ければ null。マウスを動かすたびにも聞く。`isTouch`：指（とペン）で触った（44px まで受ける）。 */
  readonly at?: (point: Point, frame: MapFrame, isTouch: boolean) => unknown;
  /** 引っ張り始めた点に、動かせる物があれば、それを動かす口。null なら、下の層に聞き、だれも無ければ、地図を動かす。 */
  readonly grab?: (point: Point, frame: MapFrame, isTouch: boolean) => MapDrag | null;
  /** 物の上と、それを引っ張っているあいだの、マウスの形。省けば、指の形と、つかむ形。 */
  readonly cursor?: string;
}
/** 引っ張って動かしている物。値は、離すまで決まらない。 */
export interface MapDrag {
  /** 指の下の場所。板の下と、画面の外には、ならない（地図の絵の外には、なる）。動かしたら、`redraw` する。 */
  readonly move: (spot: Spot) => void;
  /** 離した。`isDropped` が false なら、途中でやめた（Esc・取り上げられた・2本めの指・地図が替わった）。 */
  readonly end: (isDropped: boolean) => void;
}
export interface MapPress {
  readonly spot: Spot;
  readonly point: Point;
  /** いちばん上の層の、そこにある物。地面なら null。 */
  readonly hit: { readonly layer: MapLayer; readonly what: unknown } | null;
}

/** 道具と、読み上げが見る、いまの様子。`waiting`：待っている。`offline`：届かない。`stopped`：止めている。`none`：その地図が、無い。 */
export interface MapShown {
  readonly state: 'waiting' | 'offline' | 'stopped' | 'none' | 'ready';
  readonly maps: readonly MapEntry[];
  readonly map: MapEntry | null;
  /** 階を選べる場所と、選んだ階（地上なら null）。 */
  readonly place: FloorPlace | null;
  readonly floor: MapFloor | null;
  readonly canZoomIn: boolean;
  readonly canZoomOut: boolean;
}
/** いま見ている所。 */
export interface MapLook extends View {
  readonly map: string;
  readonly floor: string | null;
  /** 板に隠れていない範囲。 */
  readonly box: Box;
}

/** canvas の画素の数の限り（4K の画面1枚分）。 */
const PIXELS = 3840 * 2160;
/**
 * 細かさ（1px に入る画素の数）の限り。地面は2倍まで：絵も2倍までしか取らないので、それより細かく塗っても、細かく見えず、塗る仕事だけが
 * 増える。層の線と字は、3倍の端末でもくっきり見えるように、3倍まで。2つが違うときだけ、層を、上の別の canvas に描く。
 */
const RATIO = { ground: 2, layers: 3 } as const;
/** 階の絵の、長いほうの限り（画素）。 */
const FLOOR_SIDE = 2048;

/** 階の絵。無い階（と、地上）なら null。 */
const pictureOf = (floor: MapFloor | null): (Wanted & { readonly box: Box }) | null => (floor === null || floor.picture === null || floor.box === null ? null : { key: floor.picture, path: floor.picture, side: FLOOR_SIDE, box: floor.box });

/** ページの左上からの、置いた所（ずらして見せている分は、数えない）。 */
function placeIn(el: HTMLElement): Point {
  let [x, y] = [0, 0];
  for (let at: Element | null = el; at instanceof HTMLElement; at = at.offsetParent) [x, y] = [x + at.offsetLeft, y + at.offsetTop];
  return { x, y };
}

/** 物を引っ張って、見えている所の端（`band` px より内）まで来たら、地図を送る。いちばん端で、`speed`（px／ミリ秒）。物は、端から `inset` より外へ出ない。 */
const EDGE = { band: 48, speed: 0.9, inset: 14 } as const;

const EMPTY: MapShown = { state: 'waiting', maps: [], map: null, place: null, floor: null, canZoomIn: false, canZoomOut: false };

export class MapStage {
  readonly #maps: MapSource;
  readonly #still = typeof matchMedia === 'undefined' ? null : matchMedia('(prefers-reduced-motion: reduce)');
  readonly #camera = new Camera(() => this.#still?.matches ?? false);
  readonly #hands = new Hands(this.#camera, (point, isAgain, isTouch) => this.#press(point, isAgain, isTouch), (point, isTouch) => this.#take(point, isTouch));
  readonly #shelf: Shelf<ImageBitmap>;
  readonly #layers: MapLayer[] = [];
  readonly #pins = new Map<HTMLElement, Spot>();
  readonly #covers = new Map<HTMLElement, 'top' | 'right' | 'bottom' | 'left'>();
  readonly #watchers = new Set<() => void>();
  readonly #pressed = new Set<(press: MapPress) => void>();
  readonly #rested = new Set<(look: MapLook) => void>();
  /** 前に見ていた所と、選んでいた階（地図ごと）。 */
  readonly #before = new Map<string, { readonly view: View; readonly floor: string | null }>();
  /** これから出す地図。一覧が届くまで、覚えておく。 */
  #next: { readonly map: string | undefined; readonly aim: Aim | null; readonly waits?: boolean } | null;
  #map: MapEntry | null = null;
  /** 引っ張って動かしている物。`bands`：地図を送り始める、端からの長さ（左・上・右・下）。`insets`：それより端へは、出ない長さ。`spot`：さいごに伝えた場所。 */
  #held: { readonly layer: MapLayer; readonly drag: MapDrag; readonly bands: Box; readonly insets: Box; point: Point; spot: Spot | null; time: number | null } | null = null;
  /** いまの地図の、いちばん粗い段の絵の全部。 */
  #coarse: readonly string[] = [];
  #isMissing = false;
  #places: readonly FloorPlace[] = [];
  /** 階を読み終えた版。 */
  #placesOf: MapEntry | null = null;
  /** 選んだ階。場所が見えていないあいだは、出さない（`#floor`）。 */
  #picked: { readonly place: FloorPlace; readonly floor: MapFloor } | null = null;
  /** 階のデータが届く前に、その地図で選ばれた階。届いたら、選ぶ。 */
  #owed: { readonly map: string | undefined; readonly floor: string } | null = null;
  #shown: MapShown = EMPTY;
  /** `pen` は地面、`top` は層の筆。 */
  #el: { readonly field: HTMLElement; readonly pen: CanvasRenderingContext2D; readonly top: CanvasRenderingContext2D } | null = null;
  #ratio = { ground: 1, layers: 1 };
  #unit = 1;
  /** 層の canvas に、何か描いてあるか（層が無いのに、毎こま消さない）。 */
  #isTopUsed = false;
  /** 乗っているマウスの点。 */
  #mouse: Point | null = null;
  #turn: number | null = null;
  #isDirty = false;
  /** さいごに描いたときの視点。動きを減らしている人では、途中の1こまも無く、これだけが替わる。 */
  #drawn: { readonly view: View; readonly middle: Point } | null = null;
  #isSeen = true;
  /** しまってある（大きさが 0）。 */
  #isShut = false;
  /** いまの地図の絵を、1度でも描いたか（描くまでは、動きを見せずに合わせる）。 */
  #isPainted = false;
  #wanted = '';
  /** さいごに `onRest` で知らせた所。 */
  #told = '';

  constructor(maps: MapSource, start: MapStart = {}) {
    this.#maps = maps;
    this.#next = { map: start.map, aim: start.aim ?? null, waits: start.waits ?? false };
    this.#shelf = new Shelf({ picture: maps.picture, decode, changed: () => this.#changed() });
  }

  // ---- 画面と道具が使う口 ----

  /** 道具と読み上げが見る様子。`useSyncExternalStore` に渡せる。 */
  readonly shown = (): MapShown => this.#shown;
  readonly subscribe = (heard: () => void): (() => void) => this.#listen(this.#watchers, heard);
  /** 押した（引っ張ったのでない）ときに呼ぶ。返す関数で、やめる。 */
  readonly onPress = (heard: (press: MapPress) => void): (() => void) => this.#listen(this.#pressed, heard);
  /** 動きが止まるたびに呼ぶ（いま見ている所を、住所などに書くとき）。 */
  readonly onRest = (heard: (look: MapLook) => void): (() => void) => this.#listen(this.#rested, heard);

  /** いま見ている所。まだ地図が無ければ null。`isGoal`：動いている途中なら、着く先。 */
  look(isGoal = false): MapLook | null {
    if (this.#map === null) return null;
    const view = isGoal ? this.#camera.goal : this.#camera.view;
    const box = this.#open(view);
    return { ...view, map: this.#map.id, floor: this.#floor(box)?.id ?? this.#owed?.floor ?? null, box };
  }

  /** 地図を替える。`aim` を省けば、前に見ていた所と、選んでいた階（はじめてなら、全体と地上）。 */
  show(map: string, aim?: Aim): void {
    if (map === this.#map?.id) {
      if (aim !== undefined) this.go(aim);
      return;
    }
    this.#next = { map, aim: aim ?? null };
    this.#read();
  }
  /** 見せたい所へ動く。 */
  go(aim: Aim): void {
    if (this.#map === null) {
      this.#next = { map: this.#next?.map, aim };
      this.#read();
      return;
    }
    this.#camera.go(aim, !this.#isPainted);
    this.#ask();
  }
  whole(): void {
    if (this.#map !== null) this.go({ fit: groundOf(this.#map.tiles).whole });
    else if (this.#next?.waits) {
      this.#next = { map: this.#next.map, aim: null };
      this.#read();
    }
  }
  /** 寄る（正の数）・引く。1 で、2倍。`point` を省けば、見える所の真ん中を中心に。 */
  zoom(by: number, point?: Point): void {
    this.#camera.zoom(by, point);
    this.#ask();
  }
  /** 階を選ぶ。null で、地上。階のデータが届く前なら、届いたときに選ぶ。 */
  pick(floor: string | null): void {
    const isRead = this.#map !== null && this.#placesOf === this.#map;
    this.#owed = isRead || floor === null ? null : { map: this.#map?.id ?? this.#next?.map, floor };
    const place = this.#places.find(({ floors }) => floors.some(({ id }) => id === floor));
    const found = place?.floors.find(({ id }) => id === floor);
    this.#picked = place === undefined || found === undefined ? null : { place, floor: found };
    this.redraw();
    this.#tell();
  }
  /** 「もう一度」。一覧と、取れなかった絵を、頼み直す。 */
  async retry(): Promise<void> {
    await this.#maps.open();
    this.#shelf.retry();
  }

  /** 引っ張っている物を、途中でやめる（元へ戻る）。指が離れるまで、地図も動かない。引っ張れなくなったときに、層が呼ぶ。 */
  letGo(): void {
    this.#hands.letGo();
  }
  /** 層を載せる。返す関数で、外す。 */
  add(layer: MapLayer): () => void {
    this.#layers.push(layer);
    this.#layers.sort((a, b) => a.order - b.order);
    this.redraw();
    return () => {
      const at = this.#layers.indexOf(layer);
      if (at >= 0) this.#layers.splice(at, 1);
      this.redraw();
    };
  }
  /** 層の中身が替わった。 */
  redraw(): void {
    this.#isDirty = true;
    this.#ask();
  }
  /** 画面の部品を、場所に留める（左上の角が、その場所に来る）。返す関数で、外す。 */
  pin(el: HTMLElement, spot: Spot): () => void {
    this.#pins.set(el, spot);
    this.redraw();
    return () => void this.#pins.delete(el);
  }
  /** 地図の端を隠す板（`side` の端に付いているもの）。地図の外に置いた、上に重なる板でもよい。大きさが替わるたびに、測り直す。返す関数で、外す。 */
  cover(el: HTMLElement, side: 'top' | 'right' | 'bottom' | 'left'): () => void {
    this.#covers.set(el, side);
    const stop = watchSize([el], () => this.#measure());
    this.#measure();
    return () => {
      stop();
      this.#covers.delete(el);
      this.#measure();
    };
  }

  /** 画面に出す。`field` の中の canvas は、地面と、層の2枚。`inPage`：ページの一部（1本の指と、ただの車輪は、ページの送りに譲る）。返す関数で、外す。 */
  attach(field: HTMLElement, inPage: boolean): () => void {
    const [canvas, over] = field.querySelectorAll('canvas');
    const [pen, top] = [canvas?.getContext('2d', { alpha: false }), over?.getContext('2d')];
    if (!canvas || !pen || !top) throw new Error('canvas に描けません。');
    this.#el = { field, pen, top };
    field.style.backgroundColor = OUTSIDE; // 描く前と、描き終わっていない所
    const stop = new AbortController();
    const { signal } = stop;
    const redraw = (): void => this.redraw();
    listen(field, { camera: this.#camera, hands: this.#hands, inPage, signal, moved: () => this.#ask(), whole: () => this.whole(), over: (point) => this.#over(point) });
    // 規格外：大きさは、見張りの中で、すぐに合わせて描く（1こま待つと、伸びた絵が見える）。渡された大きさだけを使い、ほかを測るのは、次のこまの前。
    const size = new ResizeObserver(([entry]) => {
      if (entry !== undefined) this.#fit(entry.contentRect);
    });
    size.observe(field);
    const measured = watchSize([field], () => this.#measure());
    const seen = new IntersectionObserver(([entry]) => {
      this.#isSeen = entry?.isIntersecting ?? true;
      this.redraw();
    });
    seen.observe(field);
    // 別の細かさの画面へ移した・ページの倍率を替えた。
    const watchRatio = (): void => {
      if (signal.aborted) return;
      const changed = (): void => {
        if (!this.#isShut) this.#fit(this.#camera.size);
        watchRatio();
      };
      matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', changed, { once: true, signal });
    };
    watchRatio();
    for (const one of [canvas, top.canvas]) one.addEventListener('contextrestored', redraw, { signal });
    document.addEventListener('visibilitychange', redraw, { signal });
    const forget = this.#maps.subscribe(() => {
      this.#read();
      this.#shelf.retry();
    });
    const { clientWidth: width, clientHeight: height } = field;
    this.#isSeen = true;
    this.#fit({ width, height });
    this.#measure();
    this.#read();
    void this.#maps.open();
    return () => {
      stop.abort();
      size.disconnect();
      measured();
      seen.disconnect();
      forget();
      if (this.#turn !== null) cancelAnimationFrame(this.#turn);
      this.#turn = null;
      this.#hands.clear();
      this.#empty();
      [this.#el, this.#mouse] = [null, null];
    };
  }

  // ---- 中 ----

  #listen<T>(all: Set<T>, one: T): () => void {
    all.add(one);
    return () => void all.delete(one);
  }

  /** 板に隠れずに、見えている範囲。 */
  #open(view = this.#camera.view): Box {
    const { size, sides } = this.#camera;
    return boxOf(view, middleOf(size, sides), size, sides);
  }
  /** いま出している階。選んだ場所が、少しも見えていなければ、地上（null）。 */
  #floor(open = this.#open()): MapFloor | null {
    return this.#picked !== null && overlaps(this.#picked.place.box, open) ? this.#picked.floor : null;
  }

  /** 一覧を見て、出す地図を決める。 */
  #read(): void {
    const shown = this.#maps.shown();
    if (shown.state !== 'ready') {
      // 止めたら、描いた絵も持たない。戻ったら、見ていた所から。
      if (shown.state === 'stopped' && this.#map !== null) {
        const { id } = this.#map;
        this.#leave();
        this.#next ??= { map: id, aim: null };
        this.#empty();
      }
      return this.#tell();
    }
    const next = this.#next;
    if (next?.waits) return this.#tell();
    const id = next === null ? this.#map?.id : next.map;
    const map = shown.maps.find((one) => one.id === id) ?? (id === undefined ? shown.maps[0] : undefined);
    this.#isMissing = map === undefined;
    if (map === undefined) {
      this.#leave();
      this.#next = { map: id, aim: next?.aim ?? null };
    } else if (next !== null) {
      this.#leave();
      this.#next = null;
      const before = next.aim === null ? this.#before.get(map.id) : undefined;
      if (this.#owed?.map !== next.map) this.#owed = null;
      if (this.#owed === null && before?.floor) this.#owed = { map: map.id, floor: before.floor };
      const ground = this.#use(map);
      this.#camera.open(ground, next.aim ?? before?.view ?? { fit: ground.whole });
    } else if (map !== this.#map) {
      // 同じ地図の、新しい版。
      this.#camera.reground(this.#use(map));
    } else if (this.#placesOf !== map) void this.#readFloors(map);
    this.redraw();
    this.#tell();
  }

  /** 持っている絵を、全部捨てる。 */
  #empty(): void {
    this.#shelf.clear();
    this.#wanted = '';
    this.#isPainted = false;
  }

  /** 出す地図を決める。返すもの：動ける広さ。 */
  #use(map: MapEntry): Ground {
    const { tiles } = map;
    this.#map = map;
    this.#coarse = picturesIn(tiles, cellsIn(tiles, tiles.zooms[0], [-Infinity, -Infinity, Infinity, Infinity]));
    void this.#readFloors(map);
    return groundOf(tiles);
  }

  /** いまの地図を離れる。 */
  #leave(): void {
    if (this.#map === null) return;
    this.#hands.clear();
    this.#before.set(this.#map.id, { view: this.#camera.goal, floor: this.look(true)?.floor ?? null });
    this.#map = null;
    this.#places = [];
    this.#placesOf = null;
    this.#picked = null;
    this.#isPainted = false;
    // 取りかけの絵を、やめる。
    this.#wanted = '';
    this.#shelf.want([]);
    this.redraw();
  }

  async #readFloors(map: MapEntry): Promise<void> {
    const got = await this.#maps.floors(map);
    if (got.type !== 'ok' || this.#map !== map) return;
    this.#places = placesOf(got.value);
    this.#placesOf = map;
    // 階の番号は、版が替わっても、同じ。
    const floor = this.#owed?.floor ?? this.#picked?.floor.id;
    if (floor !== undefined) this.pick(floor);
    this.#tell();
  }

  #fit({ width, height }: Size): void {
    // しまってあるあいだは、前の大きさのまま、休む（見えているかの見張りは、大きさが 0 でも、見えていると言うことがある）。
    this.#isShut = width === 0 || height === 0;
    if (this.#el === null || this.#isShut) return;
    const most = Math.min(devicePixelRatio, Math.sqrt(PIXELS / (width * height)));
    this.#ratio = { ground: Math.min(most, RATIO.ground), layers: Math.min(most, RATIO.layers) };
    const isApart = this.#ratio.layers > this.#ratio.ground;
    for (const [{ canvas }, ratio] of [[this.#el.pen, this.#ratio.ground], [this.#el.top, isApart ? this.#ratio.layers : 0]] as const) {
      const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
      if (canvas.width !== w || canvas.height !== h) [canvas.width, canvas.height] = [w, h];
    }
    this.#el.top.canvas.hidden = !isApart;
    const { size } = this.#camera;
    if (size.width !== width || size.height !== height) this.#camera.resize({ width, height });
    this.#draw(performance.now());
    this.redraw();
  }

  /** 板に隠れる分を測る（CSS からも、`--map-left` などで見える）。動いて出てくる板でも、置き終わった所で数える（offset は、ずらした分を数えない）。 */
  #measure(): void {
    const root = this.#el?.field.offsetParent;
    if (this.#el === null || !root) return;
    const { size, sides: was } = this.#camera;
    const { width, height } = size;
    const hiding = { top: 0, right: 0, bottom: 0, left: 0 };
    const from = placeIn(root as HTMLElement);
    for (const [el, side] of this.#covers) {
      if (el.offsetWidth === 0 || el.offsetHeight === 0) continue;
      const at = placeIn(el);
      const [left, top] = [at.x - from.x, at.y - from.y];
      const hidden = { top: top + el.offsetHeight, right: width - left, bottom: height - top, left: left + el.offsetWidth };
      hiding[side] = Math.max(hiding[side], hidden[side]);
    }
    const sides = sidesOf(hiding, was, size);
    // 数が同じでも、書く（台を持ったまま、付け直した所には、まだ無い）。
    for (const [side, px] of Object.entries(sides)) (root as HTMLElement).style.setProperty(`--map-${side}`, `${px}px`);
    if (was.top === sides.top && was.right === sides.right && was.bottom === sides.bottom && was.left === sides.left) return;
    this.#camera.hide(sides, !this.#isPainted);
    this.redraw();
  }

  #ask(): void {
    if (this.#el !== null && this.#isSeen && !this.#isShut) this.#turn ??= requestAnimationFrame((now) => this.#step(now));
  }
  #step(now: number): void {
    this.#turn = null;
    const wasMoving = this.#camera.isMoving;
    const goesOn = this.#camera.step(now);
    this.#pull(now);
    // 場所の見えない所で止まったら、選んだ階を忘れる（戻っても、地上から）。
    if (!this.#camera.isMoving && this.#floor() === null) this.#picked = null;
    if (wasMoving || this.#isDirty || this.#drawn?.view !== this.#camera.view || this.#drawn.middle !== this.#camera.middle) {
      this.#draw(now);
      this.#tell();
      // 乗せたままのマウスの下で、物が替わったかもしれない。
      if (this.#mouse !== null) this.#over(this.#mouse);
    }
    if (goesOn) this.#ask();
    else if (!this.#camera.isMoving) {
      const look = this.look();
      const told = look === null ? '' : [look.map, look.x, look.y, look.zoom, look.floor].join(' ');
      if (look === null || told === this.#told) return;
      this.#told = told;
      for (const heard of this.#rested) heard(look);
    }
  }

  /** 絵が届いた・取れなかった。 */
  #changed(): void {
    this.redraw();
    this.#tell();
  }

  #frame(map: MapEntry, now: number): MapFrame {
    const { view, middle, size } = this.#camera;
    return { map, floor: this.#floor(), view, box: boxOf(view, middle, size), size, now, ratio: this.#ratio.layers, unit: this.#unit, isStill: this.#still?.matches ?? false, place: (spot) => pointOf(view, middle, spot), again: () => this.redraw() };
  }

  #draw(now: number): void {
    if (this.#el === null || this.#camera.size.width === 0) return;
    const { view, middle } = this.#camera;
    this.#isDirty = false;
    this.#drawn = { view, middle };
    const { pen, top } = this.#el;
    pen.fillStyle = OUTSIDE;
    pen.fillRect(0, 0, pen.canvas.width, pen.canvas.height);
    const isApart = !top.canvas.hidden;
    if (isApart && this.#isTopUsed) top.clearRect(0, 0, top.canvas.width, top.canvas.height);
    this.#isTopUsed = this.#layers.length > 0;
    const map = this.#map;
    if (map === null) return;
    const { ground: ratio, layers: fine } = this.#ratio;
    this.#want(map);
    this.#unit = Math.min(2, Math.max(1, parseFloat(getComputedStyle(document.documentElement).fontSize) / 16)) || 1;
    const frame = this.#frame(map, now);
    const ground = { tiles: map.tiles, shelf: this.#shelf, view, middle, ratio, level: levelFor(map.tiles, view.zoom, ratio), box: frame.box, now, fade: frame.isStill ? 0 : FADE_MS };
    let isFading = paintGround(pen, ground);
    const floor = pictureOf(frame.floor);
    if (floor !== null) isFading = paintFloor(pen, ground, floor.key, floor.box) || isFading;
    this.#isPainted ||= this.#coarse.length === 0 || this.#shelf.stateOf(this.#coarse) === 'ready';
    const brush = isApart ? top : pen;
    for (const layer of this.#layers) {
      brush.save();
      brush.scale(fine, fine);
      layer.draw(brush, frame);
      brush.restore();
    }
    for (const [el, spot] of this.#pins) {
      const { x, y } = frame.place(spot);
      el.style.transform = `translate(${Math.round(x * fine) / fine}px, ${Math.round(y * fine) / fine}px)`;
    }
    if (isFading) this.redraw();
  }

  /** 要る絵を、棚に伝える。段・マスの範囲・階が、替わったときだけ。 */
  #want(map: MapEntry): void {
    const { goal, size, sides } = this.#camera;
    const box = boxOf(goal, middleOf(size, sides), size);
    const level = levelFor(map.tiles, goal.zoom, this.#ratio.ground);
    const { left, top, right, bottom } = cellsIn(map.tiles, level, box);
    // 選んだ階の絵は、その場所へ向かっている途中から、頼んでおく。
    const floor = pictureOf(this.#picked !== null && overlaps(this.#picked.place.box, box) ? this.#picked.floor : null);
    const key = [map.tiles.set, level, left, top, right, bottom, floor?.key].join(' ');
    if (key === this.#wanted) return;
    this.#wanted = key;
    this.#shelf.want(wantedFor(map.tiles, box, level, floor));
  }

  #press(point: Point, isAgain: boolean, isTouch: boolean): void {
    if (this.#map === null) return;
    const hit = this.#hit(point, isTouch);
    // 何も無い所を、続けて2度押すと、そこへ寄る。1度めは、待たずに知らせてある。
    if (isAgain) {
      if (hit === null) this.zoom(1, point);
      return;
    }
    const spot = spotOf(this.#camera.view, this.#camera.middle, point);
    for (const heard of this.#pressed) heard({ spot, point, hit });
  }
  #hit(point: Point, isTouch = false): MapPress['hit'] {
    if (this.#map === null) return null;
    const frame = this.#frame(this.#map, performance.now());
    for (const layer of this.#layers.toReversed()) {
      const what = layer.at?.(point, frame, isTouch) ?? null;
      if (what !== null) return { layer, what };
    }
    return null;
  }
  /** 引っ張り始めた点の、動かせる物。 */
  #take(from: Point, isTouch: boolean): Carry | null {
    if (this.#map === null) return null;
    const frame = this.#frame(this.#map, performance.now());
    for (const layer of this.#layers.toReversed()) {
      const drag = layer.grab?.(from, frame, isTouch) ?? null;
      if (drag === null) continue;
      // 端の近くにあった物は、そこより端へ寄せたときに、送り始める。置ける所も、もとの所まで（動かし始めに、中へ跳ねない）。
      const [bands, insets] = [this.#edges(from).map((far) => clamp(far, 1, EDGE.band)), this.#edges(from).map((far) => clamp(far, 0, EDGE.inset))] as unknown as [Box, Box];
      const held = (this.#held = { layer, drag, bands, insets, point: from, spot: null, time: null });
      return {
        move: (point) => void (held.point = point),
        end: (isDropped) => {
          if (isDropped) this.#pull(null);
          this.#held = null;
          drag.end(isDropped);
          this.redraw();
        },
      };
    }
    return null;
  }
  /** 点から、見えている所の端までの長さ（左・上・右・下。px）。 */
  #edges({ x, y }: Point): Box {
    const { size: { width, height }, sides } = this.#camera;
    return [x - sides.left, y - sides.top, width - sides.right - x, height - sides.bottom - y];
  }
  /** 引っ張っている物に、いまの場所を伝える。端では、地図を送る（`now` が null なら、送らない）。送れば場所が替わり、物が描き直しを頼むので、次のこまも続く。 */
  #pull(now: number | null): void {
    const held = this.#held;
    if (held === null) return;
    const past = now === null ? 0 : Math.min(50, now - (held.time ?? now));
    held.time = now;
    const [left, top, right, bottom] = this.#edges(held.point).map((far, at) => clamp(1 - far / (held.bands[at] as number), 0, 1)) as unknown as Box;
    if (past > 0 && left + top + right + bottom > 0) this.#camera.nudge((right - left) * EDGE.speed * past, (bottom - top) * EDGE.speed * past);
    const { view, middle, size: { width, height }, sides } = this.#camera;
    const [l, t, r, b] = held.insets;
    const spot = spotOf(view, middle, { x: clamp(held.point.x, sides.left + l, width - sides.right - r), y: clamp(held.point.y, sides.top + t, height - sides.bottom - b) });
    if (spot.x !== held.spot?.x || spot.y !== held.spot.y) held.drag.move((held.spot = spot));
  }
  /** マウスを乗せている点（外なら null）。押せる物の上では、指の形にする。 */
  #over(point: Point | null): void {
    this.#mouse = point;
    if (this.#el === null) return;
    const { style } = this.#el.pen.canvas;
    const under = this.#hands.isDragging || point === null ? null : this.#hit(point);
    const cursor = this.#hands.isDragging ? (this.#held?.layer.cursor ?? 'grabbing') : under === null ? '' : (under.layer.cursor ?? 'pointer');
    if (style.cursor !== cursor) style.cursor = cursor;
  }

  /** 様子が替わっていれば、知らせる。 */
  #tell(): void {
    const list = this.#maps.shown();
    const maps = list.state === 'ready' ? list.maps : [];
    const { view, goal, limits, size } = this.#camera;
    const place = this.#map === null || size.width === 0 ? null : placeNear(this.#places, view, this.#open(), this.#picked?.place ?? null);
    const next: MapShown = {
      state: list.state !== 'ready' ? list.state : this.#isMissing ? 'none' : this.#map === null ? 'waiting' : this.#isPainted ? 'ready' : this.#shelf.stateOf(this.#coarse) === 'lost' ? 'offline' : 'waiting',
      maps,
      map: this.#map,
      place,
      floor: this.#floor(),
      canZoomIn: this.#map !== null && goal.zoom < limits.max - 1e-6,
      canZoomOut: this.#map !== null && goal.zoom > limits.min + 1e-6,
    };
    if ((Object.keys(next) as (keyof MapShown)[]).every((key) => key === 'maps' ? next.maps.length === this.#shown.maps.length && next.maps.every((map, i) => map === this.#shown.maps[i]) : next[key] === this.#shown[key])) return;
    this.#shown = next;
    for (const heard of this.#watchers) heard();
  }
}
