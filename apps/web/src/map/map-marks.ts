// 地図の印（DK-0180〜DK-0184）：ワープ・公式の敵の印・みんなの敵群・使っている人の割合の色。
//
// - 画面は、`new MapMarks(stage, maps, はじめに出すもの)` を1つ作って持つ。`useMapMarks`（mark-tools.tsx）に渡すと、台に載る。
// - 見るためのもの。押せるのは、ワープだけで、`onWarp` で聞いている者がいるときだけ。
// - データも絵も、出すときにだけ引く。引けなかったものは、`Maps` の知らせが来たら、引き直す。台から外したとき・配信が止まったときは、手元のもの
//   （描きかけも）を、全部手放す。外しているあいだの知らせは、聞いていないので、載せ直したら、はじめから引く（読んだものは、`Maps` が覚えている）。
import { type Computed, MAP_WARP_KINDS, type MapEnemies, type MapPosition, type MapWarp, type MapWarpKind, type MapWarps, type Uses, type WarpPointId } from '@eliterundb/domain';
import type { Maps } from '../sync/maps.ts';
import { decode } from './decode.ts';
import { Fader } from './fader.ts';
import { FROM, Grid, isFrom, isOnFloor, type Layout, levelOf, type Mark, marksOf, nearest, type Placed, type PlacedUse, placeEnemies, placeUses, type Placing, type Put, shareText, stepOf, type Use } from './marks.ts';
import { FADE_MS } from './paint.ts';
import { Pulled } from './pulled.ts';
import { Shelf } from './shelf.ts';
import { CHOSEN, ENEMY_SIDE, paintBelow, paintChosen, paintCount, paintDot, paintEnemy, paintFigure, paintRing, paintShare, paintUse, paintWarp, type Sprite, Sprites, USES, WARP_SIDE } from './sprites.ts';
import type { MapFrame, MapLayer, MapStage } from './stage.ts';
import { type Box, type Point, scaleOf } from './view.ts';

export type MarkSource = Pick<Maps, 'shown' | 'subscribe' | 'warps' | 'enemies' | 'picture'>;
/** 出すもの。ワープの種類ごと・`enemies`：公式の敵の印・`places`：みんなの敵群・`uses`：ワープの、使っている人の割合の色。 */
export type MarkShow = Readonly<Record<MapWarpKind | 'enemies' | 'places' | 'uses', boolean>>;
/** 地図1枚の、使っている人の割合。domain の `warpTrend`・`placeTrend` の答えを、そのまま渡す。 */
export interface MapUses {
  readonly map: string;
  readonly warps: Computed<Uses<WarpPointId>, 'few'>;
  readonly places: Computed<Uses<MapPosition>, 'few'>;
}
export interface MarksShown {
  readonly show: MarkShow;
  readonly uses: MapUses | null;
  /** 強く出しているワープの番号。 */
  readonly chosen: string | null;
  /** 出すことになっている印の、データが届いていない（つながったら、引き直す）。 */
  readonly isLost: boolean;
}

const ALL: MarkShow = { waypoint: true, statue: true, domain: true, enemies: true, places: false, uses: false };
/** 1こまの中で、印を並べる計算に使ってよい長さ（ミリ秒。層の全部で）。越えたら、次のこまで続ける。 */
const WORK_MS = 2;
/** 絵の、縦横の限り（画素）と、解いた絵の全部で使ってよい場所（バイト）。 */
const [PICTURE_SIDE, PICTURE_BYTES] = [96, 12_000_000];
/** 指で押すときに受ける大きさ（px）。 */
const TOUCH = 44;
/** 画面の端で切れる物を、描き落とさない幅（px）。いちばん大きいのは、ひし形の上の札（場所から 52）。 */
const MARGIN = 52;
/** 重なりの順。ルートの線は、この上。 */
export const MARK_ORDER = { enemies: 20, places: 22, warps: 24 } as const;
/** 下から描く順。数の多いワープポイントが、いちばん下。 */
const STACK: Readonly<Record<MapWarpKind, number>> = { waypoint: 0, domain: 1, statue: 2 };

/** 印の層。`clear`：描きかけの控えを、手放す。 */
interface MarkLayer extends MapLayer {
  clear(): void;
}

export class MapMarks {
  readonly stage: MapStage;
  readonly #maps: MarkSource;
  readonly #shelf: Shelf<ImageBitmap>;
  readonly #sprites: Sprites;
  readonly #watchers = new Set<() => void>();
  readonly #pressed = new Set<(warp: MapWarp) => void>();
  /** 1度でも要った絵。はじめに要った順。 */
  readonly #wanted = new Map<string, { readonly key: string; readonly path: string; readonly side: number }>();
  readonly #warps = new Pulled(({ warps, pictures }: MapWarps) => ({ grid: new Grid(warps.toSorted((a, b) => STACK[a.kind] - STACK[b.kind]), 256), pictures }), () => this.#set({}));
  readonly #enemies = new Pulled((data: MapEnemies) => marksOf(data), () => this.#set({}));
  readonly #warpLayer = new WarpLayer(this);
  readonly #layers: readonly MarkLayer[] = [
    new PutLayer<Placed, Mark>(this, MARK_ORDER.enemies, FROM.enemies, placeEnemies, (frame) => this.#enemiesOn(frame), (...all) => this.#paintEnemy(...all)),
    new PutLayer<PlacedUse, Use>(this, MARK_ORDER.places, FROM.places, placeUses, ({ map }) => (this.#shown.show.places && this.#shown.uses?.map === map.id ? this.#uses.places : null), (...all) => this.#paintUse(...all)),
    this.#warpLayer,
  ];
  #uses: { readonly warps: ReadonlyMap<string, number>; readonly places: readonly Use[] } = { warps: new Map(), places: [] };
  #shown: MarksShown;
  /** いまのこまで、並べる計算に使った長さ。 */
  #work = { now: -1, spent: 0 };

  constructor(stage: MapStage, maps: MarkSource, show: Partial<MarkShow> = {}) {
    this.stage = stage;
    this.#maps = maps;
    this.#shown = { show: { ...ALL, ...show }, uses: null, chosen: null, isLost: false };
    const redraw = (): void => stage.redraw();
    this.#shelf = new Shelf({ picture: maps.picture, decode, changed: redraw, most: PICTURE_BYTES });
    this.#sprites = new Sprites(redraw);
  }

  // ---- 画面が使う口 ----

  readonly shown = (): MarksShown => this.#shown;
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#watchers.add(heard);
    return () => void this.#watchers.delete(heard);
  };
  /** 出す・消す。 */
  show(show: Partial<MarkShow>): void {
    this.#set({ show: { ...this.#shown.show, ...show } });
  }
  /** 使っている人の割合を渡す（出すのは、`show` の `places` と `uses`）。 */
  use(uses: MapUses | null): void {
    if (uses === this.#shown.uses) return;
    this.#uses = {
      warps: new Map(uses?.warps.has === true ? uses.warps.value.uses.map(({ what, share }) => [what, share]) : []),
      places: uses?.places.has === true ? uses.places.value.uses.flatMap(({ what: { map, floor, x, y }, share }) => (map === uses.map ? [{ x, y, floor, share }] : [])) : [],
    };
    this.#set({ uses });
  }
  /** このワープを、強く出す。引いた所でも、種類を消していても、出る（階を選んでいるあいだは、その階のワープなら）。null で、やめる。 */
  choose(warp: string | null): void {
    this.#set({ chosen: warp });
  }
  /** ワープを押したときに呼ぶ。聞いている者がいるあいだだけ、ワープが押せる。返す関数で、やめる。 */
  onWarp(heard: (warp: MapWarp) => void): () => void {
    this.#pressed.add(heard);
    // 乗せてあるマウスの形も、すぐ替わる。
    this.stage.redraw();
    return () => {
      this.#pressed.delete(heard);
      this.stage.redraw();
    };
  }
  /** いま見えている（板に隠れていない）ワープ。真ん中に近い順。読み上げとキーのための一覧に使う。 */
  inSight(): readonly MapWarp[] {
    const look = this.stage.look();
    if (look === null) return [];
    const far = ({ x, y }: MapWarp): number => Math.hypot(x - look.x, y - look.y);
    return (this.#warps.of(look.map)?.grid.inside(look.box) ?? []).filter((warp) => this.isOut(warp, look.zoom, look.floor)).sort((a, b) => far(a) - far(b));
  }
  /** 台に載せる。返す関数で、外す。 */
  attach(): () => void {
    const stops = [
      ...this.#layers.map((layer) => this.stage.add(layer)),
      this.#maps.subscribe(() => this.#heard()),
      this.stage.subscribe(() => this.#note()),
      this.stage.onPress(({ hit }) => {
        if (hit !== null && hit.layer === this.#warpLayer) for (const heard of this.#pressed) heard(hit.what as MapWarp);
      }),
    ];
    return () => {
      for (const stop of stops) stop();
      this.#forget();
    };
  }

  // ---- 層が使う口 ----

  /** 並べる計算を、このこまで使ってよい長さのあいだだけ、進める。 */
  timed<T>(now: number, run: (hasTime: () => boolean) => T): T {
    if (this.#work.now !== now) this.#work = { now, spent: 0 };
    const from = performance.now() - this.#work.spent;
    const got = run(() => performance.now() - from < WORK_MS);
    this.#work = { now, spent: performance.now() - from };
    return got;
  }
  get canPress(): boolean {
    return this.#pressed.size > 0;
  }
  /** この寄り方と階で、出すワープか。 */
  isOut(warp: MapWarp, zoom: number, floor: string | null): boolean {
    return isOnFloor(warp, floor) && (warp.id === this.#shown.chosen || this.isKindOut(warp.kind, zoom));
  }
  isKindOut(kind: MapWarpKind, zoom: number): boolean {
    return this.#shown.show[kind] && isFrom(zoom, FROM[kind]);
  }
  /** いまの地図のワープ。まだ無ければ、引いて null。 */
  warpsOn({ map }: MapFrame): Grid<MapWarp> | null {
    if (!this.#wantsWarps()) return null;
    const got = this.#warps.want(map.id, map.warps, () => this.#maps.warps(map));
    this.#note();
    return got?.grid ?? null;
  }
  paintWarps(pen: CanvasRenderingContext2D, frame: MapFrame, warps: readonly (readonly [MapWarp, number])[]): void {
    const { show, uses, chosen } = this.#shown;
    const shares = show.uses && uses?.map === frame.map.id ? this.#uses.warps : null;
    const pictures = this.#warps.of(frame.map.id)?.pictures;
    // 輪は、どの絵よりも下、字は、どの絵よりも上。
    for (const [warp, alpha] of warps) {
      const share = shares?.get(warp.id);
      if (warp.id === chosen) this.#stamp(pen, frame, this.#sprite('chosen', CHOSEN.ring * 2 + 8, frame, paintChosen), warp, 0, 0, alpha);
      if (share === undefined) continue;
      const level = levelOf(share);
      this.#stamp(pen, frame, this.#sprite(`ring ${level}`, USES[level].ring + 2, frame, paintRing(level)), warp, 0, 0, alpha);
    }
    for (const [warp, alpha] of warps) {
      const side = warp.id === chosen ? CHOSEN.side : WARP_SIDE;
      const picture = this.#picture(pictures?.[warp.kind] ?? null, frame);
      // 絵が届くまでと、無いときは、自作の形。
      if (picture === null || picture.age < 1) this.#stamp(pen, frame, this.#sprite(`figure ${warp.kind} ${side}`, side + 8, frame, paintFigure(warp.kind, side)), warp, 0, 0, alpha * (1 - (picture?.age ?? 0)));
      if (picture !== null) this.#stamp(pen, frame, this.#sprite(`warp ${picture.key} ${side}`, side + 8, frame, paintWarp(picture.bitmap, side)), warp, 0, 0, alpha * picture.age);
      if (warp.depth !== 'surface') this.#stamp(pen, frame, this.#below(frame), warp, side * 0.32, side * 0.32, alpha);
    }
    if (shares === null || !isFrom(frame.view.zoom, FROM.icons)) return;
    for (const [warp, alpha] of warps) {
      const share = shares.get(warp.id);
      if (share !== undefined) this.#stamp(pen, frame, this.#tag(share, frame), warp, 0, USES[levelOf(share)].ring / 2 + 7, alpha);
    }
  }

  // ---- 中 ----

  #set(change: Partial<MarksShown>): void {
    this.#shown = { ...this.#shown, ...change };
    this.#shown = { ...this.#shown, isLost: this.#lost() };
    this.stage.redraw();
    for (const heard of this.#watchers) heard();
  }
  #wantsWarps(): boolean {
    const { show, chosen } = this.#shown;
    return chosen !== null || MAP_WARP_KINDS.some((kind) => show[kind]);
  }
  #lost(): boolean {
    const map = this.stage.shown().map?.id;
    if (map === undefined) return false;
    return (this.#wantsWarps() && this.#warps.isLostOn(map)) || (this.#shown.show.enemies && this.#enemies.isLostOn(map));
  }
  /** 地図が替わって、届かないものが、替わったかもしれない。 */
  #note(): void {
    if (this.#lost() !== this.#shown.isLost) this.#set({});
  }
  /** 地図のデータの側の知らせ。 */
  #heard(): void {
    if (this.#maps.shown().state === 'stopped') return this.#forget();
    this.#warps.retry();
    this.#enemies.retry();
    this.#shelf.retry();
    this.stage.redraw();
  }
  /** 手元のものを、全部手放す。 */
  #forget(): void {
    for (const one of [this.#warps, this.#enemies, this.#wanted, this.#shelf, this.#sprites, ...this.#layers]) one.clear();
    this.#set({});
  }
  #enemiesOn({ map }: MapFrame): readonly Mark[] | null {
    if (!this.#shown.show.enemies) return null;
    const got = this.#enemies.want(map.id, map.enemies, () => this.#maps.enemies(map));
    this.#note();
    return got;
  }

  /** 解いた絵と、入れ替わりの進み（0〜1）。まだなら null（1度だけ、頼む）。 */
  #picture(path: string | null, { now, isStill }: MapFrame): { readonly key: string; readonly bitmap: ImageBitmap; readonly age: number } | null {
    if (path === null) return null;
    if (!this.#wanted.has(path)) {
      this.#wanted.set(path, { key: path, path, side: PICTURE_SIDE });
      this.#shelf.want([...this.#wanted.values()]);
    }
    const got = this.#shelf.take(path, now);
    if (got === null) return null;
    const age = isStill ? 1 : Math.min(1, got.age / FADE_MS);
    if (age < 1) this.stage.redraw();
    return { key: path, bitmap: got.bitmap, age };
  }
  #sprite(key: string, side: number, { ratio, unit }: MapFrame, paint: (pen: CanvasRenderingContext2D) => void): Sprite {
    return this.#sprites.get(key, side, ratio * unit, paint);
  }
  #below(frame: MapFrame): Sprite {
    return this.#sprite('below', 16, frame, paintBelow);
  }
  #tag(share: number, frame: MapFrame): Sprite {
    const text = shareText(share);
    return this.#sprite(`share ${text}`, 48, frame, paintShare(text));
  }
  /** 小さな絵を貼る。`dx`・`dy`：場所からの、ずれ（px）。画素にそろえる（ずれると、にじむ）。 */
  #stamp(pen: CanvasRenderingContext2D, { place, ratio, unit }: MapFrame, { image, half }: Sprite, spot: Put | MapWarp, dx: number, dy: number, alpha: number): void {
    const { x, y } = place(spot);
    const [left, top] = [x + dx * unit, y + dy * unit].map((at) => Math.round((at - half * unit) * ratio) / ratio) as [number, number];
    pen.globalAlpha = alpha;
    pen.drawImage(image, left, top, half * 2 * unit, half * 2 * unit);
  }

  #paintEnemy(pen: CanvasRenderingContext2D, frame: MapFrame, one: Placed, alpha: number): void {
    const { count, mark, dx, dy } = one;
    const stamp = (sprite: Sprite, deep: number, x = 0, y = 0): void => this.#stamp(pen, frame, sprite, one, dx + x, dy + y, deep);
    if (mark === null) return stamp(this.#sprite(`count ${Math.min(count, 1000)}`, 36, frame, paintCount(count)), alpha);
    const picture = this.#picture(mark.picture, frame);
    if (picture === null || picture.age < 1) stamp(this.#sprite('dot', 12, frame, paintDot), alpha * (1 - (picture?.age ?? 0)));
    if (picture !== null) stamp(this.#sprite(`enemy ${picture.key}`, ENEMY_SIDE + 24, frame, paintEnemy(picture.bitmap)), alpha * picture.age);
    if (mark.depth !== 'surface') stamp(this.#below(frame), alpha, picture === null ? 6 : ENEMY_SIDE / 2 - 4, picture === null ? 6 : ENEMY_SIDE / 2 - 4);
  }
  #paintUse(pen: CanvasRenderingContext2D, frame: MapFrame, one: PlacedUse, alpha: number): void {
    const level = levelOf(one.share);
    // 下の角が、場所を指す（同じ所にある、敵の印と数の丸を、隠しきらない）。
    const half = USES[level].mark / 2;
    if (one.isTag) this.#stamp(pen, frame, this.#tag(one.share, frame), one, 0, -half * 2 - 8, alpha);
    else this.#stamp(pen, frame, this.#sprite(`use ${level}`, USES[level].mark + 10, frame, paintUse(level)), one, 0, -half, alpha);
  }
}

/** 見える範囲より、`px` だけ広い範囲。 */
const wider = ([left, top, right, bottom]: Box, px: number, zoom: number): Box => {
  const more = px / scaleOf(zoom);
  return [left - more, top - more, right + more, bottom + more];
};

/** 段ごとに置き方の替わる印（敵の印・みんなの敵群）を描く層。 */
class PutLayer<T extends Put, Item extends { readonly floor: string | null }> implements MarkLayer {
  readonly order: number;
  readonly #marks: MapMarks;
  readonly #from: number;
  readonly #make: (items: readonly Item[]) => Placing<T>;
  readonly #items: (frame: MapFrame) => readonly Item[] | null;
  readonly #paint: (pen: CanvasRenderingContext2D, frame: MapFrame, one: T, alpha: number) => void;
  readonly #fader = new Fader<T>();
  /** いまの、もとのもの・階と、その置き方。 */
  #set: { readonly items: readonly Item[]; readonly floor: string | null; readonly placing: Placing<T> } | null = null;
  /** さいごに出した置き方と、そのもとのもの。 */
  #laid: { readonly items: readonly Item[]; readonly layout: Layout<T> } | null = null;
  #map = '';

  constructor(marks: MapMarks, order: number, from: number, make: (items: readonly Item[]) => Placing<T>, items: (frame: MapFrame) => readonly Item[] | null, paint: (pen: CanvasRenderingContext2D, frame: MapFrame, one: T, alpha: number) => void) {
    [this.#marks, this.order, this.#from, this.#make, this.#items, this.#paint] = [marks, order, from, make, items, paint];
  }

  clear(): void {
    this.#fader.clear();
    [this.#set, this.#laid] = [null, null];
  }
  draw(pen: CanvasRenderingContext2D, frame: MapFrame): void {
    const { map, view: { zoom }, box, size, unit, now, isStill } = frame;
    // ほかの地図のものは、重ねて消さない（場所が、違う）。
    if (map.id !== this.#map) this.clear();
    this.#map = map.id;
    const had = this.#laid;
    const items = isFrom(zoom, this.#from) ? this.#items(frame) : null;
    if (items === null) this.#laid = null;
    else {
      const layout = this.#layoutAt(items, frame);
      // 並べ終わるまでは、前のまま。
      if (layout === null) frame.again();
      else this.#laid = { items, layout };
    }
    const { layout } = this.#laid ?? {};
    // 新しい版に替わっただけなら、重ねずに、入れ替える。
    const isSwapped = had !== null && this.#laid !== null && had.items !== this.#laid.items;
    if (isSwapped) this.#fader.clear();
    const isInView = (one: T): boolean => {
      const { x, y } = frame.place(one);
      const [left, top] = [x + one.dx * unit, y + one.dy * unit];
      return left > -MARGIN * unit && top > -MARGIN * unit && left < size.width + MARGIN * unit && top < size.height + MARGIN * unit;
    };
    const shown = layout?.placed.inside(wider(box, (layout.reach + MARGIN) * unit, zoom)).filter(isInView) ?? [];
    if (this.#fader.step(shown, !isSwapped && layout !== had?.layout, now, isStill ? 0 : FADE_MS)) frame.again();
    for (const one of [...this.#fader.leaving(), ...shown]) this.#paint(pen, frame, one, this.#fader.alphaOf(one));
  }

  /** いまの寄り方の置き方。まだ並べ終わっていなければ null。 */
  #layoutAt(items: readonly Item[], { floor, view: { zoom }, unit, now }: MapFrame): Layout<T> | null {
    const id = floor?.id ?? null;
    if (this.#set?.items !== items || this.#set.floor !== id) this.#set = { items, floor: id, placing: this.#make(items.filter((item) => isOnFloor(item, id))) };
    const { near, far } = this.#set.placing;
    return this.#marks.timed(now, (hasTime) => (isFrom(zoom, FROM.icons) ? near : far).at(stepOf(zoom - Math.log2(unit)), hasTime));
  }
}

/** ワープの層。出すかどうかは、種類ごとに、寄り方で決まる。 */
class WarpLayer implements MarkLayer {
  readonly order = MARK_ORDER.warps;
  readonly #marks: MapMarks;
  readonly #fader = new Fader<MapWarp>();
  /** 前のこまの、データと地図と、出すものの決まり（選んだもの・階・種類）。 */
  #before: { readonly grid: Grid<MapWarp> | null; readonly map: string; readonly rule: string } = { grid: null, map: '', rule: '' };

  constructor(marks: MapMarks) {
    this.#marks = marks;
  }
  clear(): void {
    this.#fader.clear();
    this.#before = { grid: null, map: '', rule: '' };
  }
  draw(pen: CanvasRenderingContext2D, frame: MapFrame): void {
    const { map, view: { zoom }, box, unit, now, isStill } = frame;
    // ほかの地図のものは、重ねて消さない（場所が、違う）。
    if (map.id !== this.#before.map) this.clear();
    const grid = this.#marks.warpsOn(frame);
    const { chosen } = this.#marks.shown();
    const floor = frame.floor?.id ?? null;
    const rule = [chosen, floor, ...MAP_WARP_KINDS.filter((kind) => this.#marks.isKindOut(kind, zoom))].join();
    const had = this.#before;
    this.#before = { grid, map: map.id, rule };
    // 新しい版に替わっただけなら、重ねずに、入れ替える。
    const isSwapped = grid !== null && had.grid !== null && grid !== had.grid;
    if (isSwapped) this.#fader.clear();
    const shown = (grid?.inside(wider(box, MARGIN * unit, zoom)) ?? []).filter((warp) => this.#marks.isOut(warp, zoom, floor)).sort((a, b) => Number(a.id === chosen) - Number(b.id === chosen));
    if (this.#fader.step(shown, !isSwapped && (grid !== had.grid || rule !== had.rule), now, isStill ? 0 : FADE_MS)) frame.again();
    this.#marks.paintWarps(pen, frame, [...this.#fader.leaving(), ...shown].map((warp) => [warp, this.#fader.alphaOf(warp)]));
  }
  at(point: Point, frame: MapFrame, isTouch: boolean): MapWarp | null {
    if (!this.#marks.canPress) return null;
    const { box: [left, top], view: { zoom }, floor, unit } = frame;
    const scale = scaleOf(zoom);
    const side = isTouch ? Math.max(TOUCH, WARP_SIDE * unit) : WARP_SIDE * unit;
    const grid = this.#marks.warpsOn(frame);
    return grid && nearest(grid, { x: left + point.x / scale, y: top + point.y / scale }, side / 2 / scale, (warp) => this.#marks.isOut(warp, zoom, floor?.id ?? null));
  }
}
