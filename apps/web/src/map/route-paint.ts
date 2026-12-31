// ルートの線と地点を、canvas（2D）に描く（DK-0188〜DK-0190）。地図の層（map-route.ts）も、絵1枚（route-picture.ts）も、これで描く。
//
// - どの線も印も、青の外に白、その外に細い暗い線：どんな地面の上でも、どれかが見える。
// - 選んだ区間は太く、ほかの区間は細く薄く。色は、替えない。
// - 線は、強さごとに1つの道にまとめて描く（重なっても、濃くならない）。印と、飛ぶ線の点は、小さな絵を貼る。
import { arrowsOn, clipped, countSide, type Door, type Leg, type RouteShape, STEP_SIDE, type Stop, type Tone } from './route-shape.ts';
import { disc, edged, figure, type Paint, path, type Pen, shade, type Sprite, type Sprites, token } from './sprites.ts';
import type { Box, Point, Spot } from './view.ts';

/* 規格外：地図の上だけで使う、ルートの色（UI-DEC-0142）。公式の絵の金色・水色とも、採用率の赤紫とも、離れた青 */
export const ROUTE_COLOR = '#2456e6';
/** 太さ（px）：青・白い縁の片側・暗い縁の片側・飛ぶ線の点の、青い所の半径・向きの印の大きさ。 */
const LINES: Readonly<Record<Tone, { readonly core: number; readonly white: number; readonly dark: number; readonly dot: number; readonly arrow: number }>> = {
  dim: { core: 3, white: 1.5, dark: 0.75, dot: 1.75, arrow: 0.75 },
  plain: { core: 4.5, white: 2, dark: 1, dot: 2.5, arrow: 1 },
  strong: { core: 7, white: 2.5, dark: 1.25, dot: 3.25, arrow: 1.35 },
};
/** 飛ぶ線の、点の間（px）。 */
const GAP = 11;
/** 1枚の絵に、続けて並べておく、点の数。 */
const RUN = 16;
const paintRun = (dot: number, white: number, dark: number): Paint => (pen) => {
  for (let at = 0; at < RUN; at++) edged(pen, disc(dot, (at + 0.5 - RUN / 2) * GAP), ROUTE_COLOR, white, dark);
};
/** 向きの印の、角（前へ・横へ。px）。後ろを、へこませる。 */
const ARROW = [[9, 0], [-6, 6.5], [-3, 0], [-6, -6.5]] as const;
/** 弱く見せるもの（選んでいない区間・ほかの階）の濃さ。 */
const PALE = 0.7;
const DARK = 0.6;

/** 描くところ。`place`：場所から、画面の点（px）。`frame`：描く枠（px）。 */
export interface Scene {
  readonly place: (spot: Spot) => Point;
  readonly frame: Box;
  readonly ratio: number;
  /** 印と線の、大きさの倍率。 */
  readonly unit: number;
  readonly sprites: Sprites;
}
const alphaOf = ({ tone, isOff }: { readonly tone: Tone; readonly isOff: boolean }): number => (tone === 'dim' || isOff ? PALE : 1);

/** 枠の中にかかる線と、その画面での形。 */
interface Drawn {
  readonly a: Point;
  /** 向き（長さ1）と、長さ（px）。 */
  readonly way: Point;
  readonly length: number;
  /** 枠の中にある分（はじめからの px）。 */
  readonly span: readonly [number, number];
}
function drawnOf(leg: Leg, { place, frame: [left, top, right, bottom], unit }: Scene): Drawn | null {
  const [a, b] = [place(leg.from), place(leg.to)];
  const more = 12 * unit;
  const span = clipped(a, b, [left - more, top - more, right + more, bottom + more]);
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (span === null || length === 0) return null;
  return { a, way: { x: (b.x - a.x) / length, y: (b.y - a.y) / length }, length, span: [span[0] * length, span[1] * length] };
}
const along = ({ a, way }: Drawn, px: number): Point => ({ x: a.x + way.x * px, y: a.y + way.y * px });

function walkPath(pen: Pen, all: readonly Drawn[]): void {
  pen.beginPath();
  for (const one of all) {
    const [from, to] = [along(one, one.span[0]), along(one, one.span[1])];
    pen.moveTo(from.x, from.y);
    pen.lineTo(to.x, to.y);
  }
}
function strokes(pen: Pen, lines: readonly (readonly [color: string, width: number, alpha: number])[]): void {
  [pen.lineCap, pen.lineJoin] = ['round', 'round'];
  for (const [color, width, alpha] of lines) {
    [pen.strokeStyle, pen.lineWidth, pen.globalAlpha] = [color, width, alpha];
    pen.stroke();
  }
}

/** 線を、弱いものから順に描く。 */
export function paintLegs(pen: Pen, { legs }: RouteShape, scene: Scene): void {
  const { unit, sprites, ratio } = scene;
  const [ink, sheet] = [token('--color-ink'), token('--color-sheet')];
  for (const tone of ['dim', 'plain', 'strong'] as const) {
    const { core, white, dark, dot, arrow } = LINES[tone];
    for (const isOff of [true, false]) {
      const group = legs.filter((leg) => leg.tone === tone && leg.isOff === isOff);
      const drawn = (kind: Leg['kind']): Drawn[] => group.flatMap((leg) => (leg.kind === kind ? (drawnOf(leg, scene) ?? []) : []));
      const [walks, warps] = [drawn('walk'), drawn('warp')];
      const alpha = alphaOf({ tone, isOff });
      pen.globalAlpha = alpha;
      // 飛ぶ線の点は、続けて並べた1枚の絵を、線の向きに回して貼る（1つずつ貼ると、長い線の多いルートで、重い）。
      const high = (dot + white + dark) * 2 + 2;
      const { image } = sprites.get(`line dots ${tone}`, RUN * GAP, ratio * unit, paintRun(dot, white * 0.8, dark * 0.8));
      const [gap, fine] = [GAP * unit, ratio * unit];
      for (const { a, way, span: [from, to] } of warps) {
        const last = Math.floor(to / gap - 0.5);
        pen.save();
        pen.transform(way.x, way.y, -way.y, way.x, a.x, a.y);
        for (let at = Math.ceil(from / gap - 0.5); at <= last; at += RUN) {
          const count = Math.min(RUN, last - at + 1);
          pen.drawImage(image, image.width / 2 - (RUN / 2) * GAP * fine, image.height / 2 - (high / 2) * fine, count * GAP * fine, high * fine, at * gap, (-high / 2) * unit, count * gap, high * unit);
        }
        pen.restore();
      }
      walkPath(pen, walks);
      strokes(pen, [[ink, (core + (white + dark) * 2) * unit, alpha * DARK], [sheet, (core + white * 2) * unit, alpha], [ROUTE_COLOR, core * unit, alpha]]);
      // 向きの印：進む側へとがった、矢じり。
      pen.beginPath();
      for (const one of [...walks, ...warps]) {
        for (const at of arrowsOn(one.length / unit, [one.span[0] / unit, one.span[1] / unit])) {
          const { x, y } = along(one, at * unit);
          ARROW.forEach(([ahead, aside], corner) => {
            const [f, s] = [ahead * arrow * unit, aside * arrow * unit];
            const [px, py] = [x + one.way.x * f - one.way.y * s, y + one.way.y * f + one.way.x * s];
            if (corner === 0) pen.moveTo(px, py);
            else pen.lineTo(px, py);
          });
          pen.closePath();
        }
      }
      strokes(pen, [[ink, (white + dark) * 2 * unit, alpha * DARK], [sheet, white * 2 * unit, alpha]]);
      [pen.fillStyle, pen.globalAlpha] = [ROUTE_COLOR, alpha];
      pen.fill();
    }
  }
  pen.globalAlpha = 1;
}

/** くらべる線：白い下地に、細い黒い線。飛ぶ線は描かず、区間の始まりだけを、小さな菱形で示す。 */
export function paintOther(pen: Pen, { legs, stops }: RouteShape, scene: Scene): void {
  const { place, unit } = scene;
  const [ink, sheet] = [token('--color-ink'), token('--color-sheet')];
  walkPath(pen, legs.flatMap((leg) => (leg.kind === 'walk' ? (drawnOf(leg, scene) ?? []) : [])));
  strokes(pen, [[sheet, 5 * unit, 1], [ink, 1.75 * unit, 1]]);
  pen.beginPath();
  for (const { kind, x, y } of stops) {
    if (kind !== 'warp') continue;
    const at = place({ x, y });
    for (const [dx, dy] of [[0, -5], [5, 0], [0, 5], [-5, 0]] as const) {
      if (dy === -5) pen.moveTo(at.x, at.y + dy * unit);
      else pen.lineTo(at.x + dx * unit, at.y + dy * unit);
    }
    pen.closePath();
  }
  strokes(pen, [[sheet, 5 * unit, 1], [ink, 3 * unit, 1]]);
  pen.fillStyle = sheet;
  pen.fill();
}

// ---- 地点

/** 菱形の、真ん中から角まで（px）。 */
const STEP_HALF = Math.round(STEP_SIDE * Math.SQRT1_2);
const number = (pen: Pen, text: string, size: number, wide: number, color: string): void => {
  pen.font = figure(size);
  pen.fillStyle = color;
  pen.textAlign = 'center';
  pen.fillText(text, 0, size * 0.36, wide);
};
/** 印の、白と黒の縁の幅（px）。 */
const EDGE = 2.75;
/** 印の形と、影。 */
const plate = (pen: Pen, shape: Paint, fill: string): void => {
  pen.save();
  shade(pen, 1, 4, 0.6);
  shape(pen);
  [pen.lineWidth, pen.strokeStyle] = [EDGE * 2, token('--color-ink')];
  pen.stroke();
  pen.restore();
  edged(pen, shape, fill, 2, EDGE - 2);
};
/** 区間の番号。`isGone`：いまの地図に無いワープは、白い面に、青い字と、切れた縁。 */
export const paintStep = (text: string, isGone: boolean): Paint => (pen) => {
  const shape = path([0, -STEP_HALF], [STEP_HALF, 0], [0, STEP_HALF], [-STEP_HALF, 0]);
  plate(pen, shape, isGone ? token('--color-sheet') : ROUTE_COLOR);
  if (isGone) {
    shape(pen);
    pen.setLineDash([5, 3]);
    [pen.lineWidth, pen.strokeStyle] = [2.5, ROUTE_COLOR];
    pen.stroke();
    pen.setLineDash([]);
  }
  number(pen, text, text.length > 2 ? 13 : 17, 24, isGone ? ROUTE_COLOR : token('--color-sheet'));
};
export const paintGroup = (count: number): Paint => (pen) => {
  plate(pen, disc(countSide(count) / 2), ROUTE_COLOR);
  number(pen, `${count}`, 17, countSide(count) - 6, token('--color-sheet'));
};
/** 数を出さない敵地点と、通る所（白い点）。 */
const paintSmall = (isVia: boolean): Paint => (pen) => {
  edged(pen, disc(4), isVia ? token('--color-sheet') : ROUTE_COLOR, isVia ? 0 : 2, 1);
  if (!isVia) return;
  disc(4)(pen);
  [pen.lineWidth, pen.strokeStyle] = [2, ROUTE_COLOR];
  pen.stroke();
};
/** 選んだ地点を囲む輪。 */
const paintRound = (radius: number): Paint => (pen) => {
  disc(radius)(pen);
  strokes(pen, [[token('--color-sheet'), 6.5, 1], [token('--color-ink'), 3, 1]]);
};
/** 札の幅の限り（px）。長すぎる名前は、横に縮める。 */
const DOOR_SIDE = 260;
const doorFont = (): string => `700 12px ${token('--font-body')}`;
/** ほかの地図へ続く札。飛ぶ線の点が、地図の名前へ（から）続く。 */
const paintDoor = (name: string, isOut: boolean): Paint => (pen) => {
  pen.font = doorFont();
  const text = Math.min(pen.measureText(name).width, DOOR_SIDE - 60);
  const wide = text + 46;
  edged(pen, () => {
    pen.beginPath();
    pen.roundRect(-wide / 2, -10, wide, 20, 4);
  }, token('--color-sheet'), 0, 1);
  const from = isOut ? -wide / 2 + 10 : wide / 2 - 32;
  pen.fillStyle = ROUTE_COLOR;
  for (const x of [0, 7, 14]) {
    if (x < 14) disc(2, from + x, 0)(pen);
    else path([from + 12, -4.5], [from + 20, 0], [from + 12, 4.5])(pen);
    pen.fill();
  }
  pen.fillStyle = token('--color-ink');
  pen.textAlign = isOut ? 'right' : 'left';
  pen.fillText(name, isOut ? wide / 2 - 8 : -wide / 2 + 8, 4.5, text);
};

/** 地点の、真ん中からの長さ（px）。`isCounted`：数を出すか。 */
const halfOf = ({ kind, count }: Stop, isCounted: boolean): number => (kind === 'warp' ? STEP_HALF : kind === 'enemyGroup' && isCounted ? countSide(count) / 2 : 5);
/** 縁まで入れた、見えている形の、真ん中からの長さ（px）。菱形は、角まで。 */
export const reachOf = (stop: Stop, isCounted: boolean): number => halfOf(stop, isCounted) + (stop.kind === 'warp' ? EDGE * Math.SQRT2 : EDGE);
/** 小さな絵を貼る。画素にそろえる（ずれると、にじむ）。 */
export function stamp(pen: Pen, { image, half }: Sprite, { x, y }: Point, { ratio, unit }: Pick<Scene, 'ratio' | 'unit'>, alpha: number): void {
  const [left, top] = [x, y].map((at) => Math.round((at - half * unit) * ratio) / ratio) as [number, number];
  pen.globalAlpha = alpha;
  pen.drawImage(image, left, top, half * 2 * unit, half * 2 * unit);
}

export interface Shown {
  /** 数の丸の濃さ（0 なら、小さな点）。 */
  readonly countOf: (stop: Stop) => number;
  /** 通る所を出すか（直しているあいだだけ）。 */
  readonly hasVias: boolean;
  /** 区間の番号を出すか。小さな絵では、形だけ。 */
  readonly hasNumbers: boolean;
  /** 地図の名前。ほかの地図へ続く札に使う。null なら、札を出さない。 */
  readonly nameOf: ((map: string) => string) | null;
}
/** 地点を、下から描く。 */
export function paintStops(pen: Pen, { stops, doors }: RouteShape, scene: Scene, { countOf, hasVias, hasNumbers, nameOf }: Shown): void {
  const { place, unit, ratio, sprites, frame: [left, top, right, bottom] } = scene;
  const isIn = ({ x, y }: Point, more: number): boolean => x > left - more * unit && x < right + more * unit && y > top - more * unit && y < bottom + more * unit;
  const sprite = (key: string, side: number, paint: Paint): Sprite => sprites.get(key, side, ratio * unit, paint);
  // 札は、どの地点よりも下（混み合った所で、区間の番号を隠さない）。
  for (const door of nameOf === null ? [] : doors.toSorted((a, b) => alphaOf(a) - alphaOf(b))) {
    const at = place(door);
    if (!isIn(at, 160)) continue;
    const name = nameOf?.(door.map) ?? '';
    sprites.need(doorFont(), name);
    stamp(pen, sprite(`door ${name} ${door.isOut}`, DOOR_SIDE, paintDoor(name, door.isOut)), { x: at.x, y: at.y + doorSide(door) * unit }, scene, alphaOf(door));
  }
  for (const stop of stops) {
    const { x, y } = place(stop);
    const at = { x: x + stop.dx * unit, y };
    if (!isIn(at, 40)) continue;
    const { kind, count, isChosen, isGone, segment } = stop;
    const alpha = isChosen ? 1 : alphaOf(stop);
    const counted = countOf(stop);
    if (isChosen) stamp(pen, sprite(`round ${halfOf(stop, counted > 0)}`, 70, paintRound(halfOf(stop, counted > 0) + (kind === 'warp' ? 5 : 7))), at, scene, 1);
    if (kind === 'warp') {
      const text = hasNumbers ? `${segment + 1}` : '';
      stamp(pen, sprite(`step ${text} ${isGone}`, 56, paintStep(text, isGone)), at, scene, alpha);
    }
    else if (kind === 'enemyGroup') {
      if (counted < 1) stamp(pen, sprite('small', 16, paintSmall(false)), at, scene, alpha);
      if (counted > 0) stamp(pen, sprite(`group ${count}`, 50, paintGroup(count)), at, scene, alpha * counted);
    } else if (hasVias || isChosen) stamp(pen, sprite('via', 16, paintSmall(true)), at, scene, alpha);
  }
}
/** 札を、地点の下（出る）・上（入る）に置く。 */
const doorSide = ({ isOut }: Door): number => (isOut ? 32 : -32);
