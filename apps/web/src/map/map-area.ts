// 地図の上で、範囲を囲む（DK-0195）：囲む操作と、囲んだ範囲の枠。
//
// - 画面は、`new MapArea(stage)` を1つ作って持つ。`MapAreaTool`（area-tools.tsx）に渡すと、台に載る。
// - **値は持たない**（DK-0190 と同じ）：出す範囲も、囲んでいる途中かも、画面が `show` で渡す。囲んだら、`onDone` で返すだけ。
// - 囲んでいるあいだは、1本の指とマウスで囲み、地図は、2本の指・車輪・キーで動かす。ほかの層の物は、押せない。
import { areaOf, isArea, type MapAreaBox } from './area.ts';
import { ROUTE_ORDER } from './map-route.ts';
import { token } from './sprites.ts';
import type { MapDrag, MapFrame, MapLayer, MapStage } from './stage.ts';
import { type Box, groundOf, type Point, spotOf } from './view.ts';

export interface AreaShown {
  /** 枠を出す範囲。ほかの地図の範囲なら、出ない。 */
  readonly area: MapAreaBox | null;
  readonly isDrawing: boolean;
}

export class MapArea {
  readonly stage: MapStage;
  readonly #watchers = new Set<() => void>();
  readonly #done = new Set<(area: MapAreaBox | null) => void>();
  #shown: AreaShown = { area: null, isDrawing: false };
  /** 引っ張っている途中の範囲。 */
  #drawn: Box | null = null;
  #isHeld = false;
  readonly #layer: MapLayer = {
    order: ROUTE_ORDER + 6,
    cursor: 'crosshair',
    draw: (pen, frame) => this.#draw(pen, frame),
    // 囲んでいるあいだは、どこを押しても、ここが受ける（下の印や線を、選ばない）。
    at: () => (this.#shown.isDrawing ? true : null),
    grab: (point, frame) => this.#grab(point, frame),
  };

  constructor(stage: MapStage) {
    this.stage = stage;
  }

  readonly shown = (): AreaShown => this.#shown;
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#watchers.add(heard);
    return () => void this.#watchers.delete(heard);
  };
  show(change: Partial<AreaShown>): void {
    if (this.#isHeld && change.isDrawing === false) this.stage.letGo();
    this.#shown = { ...this.#shown, ...change };
    this.stage.redraw();
    for (const heard of this.#watchers) heard();
  }
  /** 囲み終わったときに呼ぶ。null なら、囲むのをやめた。どちらでも、`isDrawing` は、画面が下ろす。 */
  onDone(heard: (area: MapAreaBox | null) => void): () => void {
    this.#done.add(heard);
    return () => void this.#done.delete(heard);
  }
  /** いま見えている所を、範囲にする（引っ張れない人の囲み方）。 */
  takeSeen(): void {
    const [look, { map }] = [this.stage.look(), this.stage.shown()];
    if (look === null || map === null) return;
    const [left, top, right, bottom] = look.box;
    this.#say({ map: map.id, box: areaOf({ x: left, y: top }, { x: right, y: bottom }, groundOf(map.tiles).whole) });
  }
  stop(): void {
    this.#say(null);
  }
  attach(): () => void {
    const stop = this.stage.add(this.#layer);
    return () => {
      if (this.#isHeld) this.stage.letGo();
      stop();
    };
  }

  #say(area: MapAreaBox | null): void {
    for (const heard of this.#done) heard(area);
  }
  #grab(point: Point, { map, view, place }: MapFrame): MapDrag | null {
    if (!this.#shown.isDrawing) return null;
    const { whole } = groundOf(map.tiles);
    const from = spotOf(view, place(view), point); // `place(view)`：視点の真ん中の点
    this.#isHeld = true;
    return {
      move: (spot) => {
        this.#drawn = areaOf(from, spot, whole);
        this.stage.redraw();
      },
      end: (isDropped) => {
        const box = this.#drawn;
        [this.#isHeld, this.#drawn] = [false, null];
        const zoom = this.stage.look()?.zoom ?? view.zoom;
        if (isDropped && box !== null && isArea(box, zoom)) this.#say({ map: map.id, box });
      },
    };
  }
  #draw(pen: CanvasRenderingContext2D, { map, place, unit }: MapFrame): void {
    const { area } = this.#shown;
    const box = this.#drawn ?? (area?.map === map.id ? area.box : null);
    if (box === null) return;
    const [from, to] = [place({ x: box[0], y: box[1] }), place({ x: box[2], y: box[3] })];
    // 白い縁の黒い線。どんな地面の上でも、どちらかが見える（地図の絵は、暗くしない）。
    pen.lineJoin = 'round';
    for (const [color, width] of [['--color-sheet', 7], ['--color-ink', 3]] as const) {
      pen.strokeStyle = token(color);
      pen.lineWidth = width * unit;
      pen.strokeRect(from.x, from.y, to.x - from.x, to.y - from.y);
    }
  }
}
