// 印の、小さな絵（DK-0180・DK-0183）。毎こま描くと重いので、見た目ごとに1度だけ、小さな canvas に描いておき、地図には、それを貼る。
//
// - 描く関数（`paint…`）は、真ん中が原点で、単位は px。`Sprites` が、端末の細かさに合わせる。
// - 公式の絵は、色も形も変えない。使っている人の割合は、絵の下に敷く輪で示す。
import type { MapWarpKind } from '@eliterundb/domain';
import type { UseLevel } from './marks.ts';

export type Pen = CanvasRenderingContext2D;
export type Paint = (pen: Pen) => void;
export interface Sprite {
  readonly image: HTMLCanvasElement;
  /** 縦横の半分（px）。 */
  readonly half: number;
}

export const token = (name: string): string => getComputedStyle(document.documentElement).getPropertyValue(name).trim();
export const figure = (px: number): string => `${px}px ${token('--font-figure')}`;
/** 小さな絵を、覚えておく数の限り。 */
const MOST = 1200;

/** canvas いっぱいに、1つ描く。返すもの：縦横の半分（画素）。 */
export function paintInto(image: HTMLCanvasElement, side: number, fine: number, paint: Paint): number {
  const half = Math.ceil((side * fine) / 2);
  image.width = image.height = half * 2;
  const pen = image.getContext('2d');
  pen?.translate(half, half);
  pen?.scale(fine, fine);
  if (pen) paint(pen);
  return half;
}

export class Sprites {
  readonly #made = new Map<string, Sprite>();
  readonly #changed: () => void;
  readonly #fonts = new Set<string>();
  #fine = 0;

  /** `changed`：書体が届いた（描き直す）。 */
  constructor(changed: () => void) {
    this.#changed = changed;
    this.need(figure(16));
  }
  /** 書体を、1度だけ頼む。日本語の書体は、字ごとに分かれているので、`text` も渡す。 */
  need(font: string, text = ' '): void {
    const key = font + text;
    if (this.#fonts.has(key)) return;
    this.#fonts.add(key);
    void document.fonts.load(font, text).then(() => {
      this.clear();
      this.#changed();
    }, () => undefined);
  }
  /** `side`：縦横（px）。`fine`：1px に入る画素の数。 */
  get(key: string, side: number, fine: number, paint: Paint): Sprite {
    // 細かさが替わった（別の画面へ移した・字の大きさを替えた）・増えすぎた。
    if (fine !== this.#fine || this.#made.size > MOST) this.clear();
    this.#fine = fine;
    let made = this.#made.get(key);
    if (made === undefined) {
      const image = document.createElement('canvas');
      made = { image, half: paintInto(image, side, fine, paint) / fine };
      this.#made.set(key, made);
    }
    return made;
  }
  clear(): void {
    this.#made.clear();
  }
}

/** 影。ずれとぼかしは、筆の拡大が効かないので、細かさを掛ける。 */
export function shade(pen: Pen, down: number, blur: number, alpha: number): void {
  const fine = pen.getTransform().a;
  pen.shadowColor = `rgb(0 0 0 / ${alpha})`; /* 規格外：公式の絵の上の影。地図の面の影より、濃く、狭い */
  pen.shadowOffsetY = down * fine;
  pen.shadowBlur = blur * fine;
}
/** 縁：外に黒、内に白の、2重。どんな地面の上でも、どちらかが見える。 */
export function edged(pen: Pen, shape: Paint, fill: string, white = 2, black = 1): void {
  pen.lineJoin = 'round';
  shape(pen);
  pen.lineWidth = (white + black) * 2;
  pen.strokeStyle = token('--color-ink');
  pen.stroke();
  pen.lineWidth = white * 2;
  pen.strokeStyle = token('--color-sheet');
  pen.stroke();
  pen.fillStyle = fill;
  pen.fill();
}
export const disc = (radius: number, x = 0, y = 0): Paint => (pen) => {
  pen.beginPath();
  pen.arc(x, y, radius, 0, Math.PI * 2);
};
export const path = (...points: readonly (readonly [number, number])[]): Paint => (pen) => {
  pen.beginPath();
  for (const [x, y] of points) pen.lineTo(x, y);
  pen.closePath();
};

// ---- 公式の敵の印

export const ENEMY_SIDE = 30;
/** 数の丸の直径。多いほど、少し大きい。 */
export const circleSide = (count: number): number => Math.round(Math.min(32, Math.max(20, 20 + 3 * Math.log2(count))));
/** 数の丸。参考の印なので、影も白い縁も付けない、平らな、透けた丸（ルートの点は、色の面に、太い白い縁）。 */
export const paintCount = (count: number): Paint => (pen) => {
  const side = circleSide(count);
  disc(side / 2)(pen);
  pen.globalAlpha = 0.8;
  pen.fillStyle = token('--color-ink');
  pen.fill();
  // 暗い地面の上でも、丸の形が分かる、細い線。
  pen.globalAlpha = 0.55;
  disc(side / 2 - 0.5)(pen);
  pen.strokeStyle = token('--color-sheet');
  pen.stroke();
  pen.globalAlpha = 1;
  const size = Math.max(13, Math.round(side * 0.62));
  pen.font = figure(size);
  pen.fillStyle = token('--color-sheet');
  pen.textAlign = 'center';
  pen.fillText(count > 999 ? '999+' : `${count}`, 0, size * 0.35, side - 5);
};
/** 場所だけの、小さな点（絵が無い・まだ届かない）。 */
export const paintDot: Paint = (pen) => edged(pen, disc(3), token('--color-ink'), 1.5, 0);
export const paintEnemy = (picture: ImageBitmap): Paint => (pen) => {
  const plate = (side: number, inset: number): void => {
    pen.beginPath();
    pen.roundRect(-side / 2, -side / 2, side, side, [3 - inset, 12 - inset, 3 - inset, 3 - inset]);
  };
  pen.save();
  shade(pen, 2, 8, 0.4);
  plate(ENEMY_SIDE, 0);
  pen.fillStyle = token('--color-sheet');
  pen.fill();
  pen.restore();
  const side = ENEMY_SIDE - 4;
  plate(side, 2);
  pen.clip();
  drawWhole(pen, picture, side);
};
/** 縦横の割合を変えずに、`side` 四方に収める。 */
function drawWhole(pen: Pen, picture: ImageBitmap, side: number): void {
  const part = side / Math.max(picture.width, picture.height);
  const [width, height] = [picture.width * part, picture.height * part];
  pen.imageSmoothingQuality = 'high';
  pen.drawImage(picture, -width / 2, -height / 2, width, height);
}
/** 地上に無い印の右下に付ける、下向きの印。 */
export const paintBelow: Paint = (pen) => {
  edged(pen, disc(5.5), token('--color-ink'), 1.5, 0);
  pen.beginPath();
  for (const [x, y] of [[-2.5, -1], [0, 1.75], [2.5, -1]] as const) pen.lineTo(x, y);
  pen.lineWidth = 1.75;
  pen.lineCap = 'round';
  pen.strokeStyle = token('--color-sheet');
  pen.stroke();
};

// ---- ワープ

export const WARP_SIDE = 28;
export const paintWarp = (picture: ImageBitmap, side: number): Paint => (pen) => {
  shade(pen, 1, 2, 0.55);
  drawWhole(pen, picture, side);
};
/** 絵が無いときの、自作の形：ワープポイントは縦長のひし形・七天神像は人の形・秘境は戸口。 */
const FIGURES: Readonly<Record<MapWarpKind, readonly [body: Paint, hole: Paint]>> = {
  waypoint: [path([0, -12], [7.5, -1], [0, 12], [-7.5, -1]), path([0, -5], [3, -1], [0, 4], [-3, -1])],
  statue: [
    (pen) => {
      pen.beginPath();
      pen.arc(0, -6.5, 5, Math.PI * 0.75, Math.PI * 2.25);
      for (const [x, y] of [[9, 11], [-9, 11]] as const) pen.lineTo(x, y);
      pen.closePath();
    },
    disc(2, 0, -6.5),
  ],
  domain: [
    (pen) => {
      pen.beginPath();
      pen.roundRect(-9.5, -11, 19, 22, [9.5, 9.5, 1, 1]);
    },
    (pen) => {
      pen.beginPath();
      pen.roundRect(-4, -4, 8, 15, [4, 4, 0, 0]);
    },
  ],
};
export const paintFigure = (kind: MapWarpKind, side: number): Paint => (pen) => {
  pen.scale(side / WARP_SIDE, side / WARP_SIDE);
  const [body, hole] = FIGURES[kind];
  edged(pen, body, token('--color-ink'), 1.75, 0);
  hole(pen);
  pen.fillStyle = token('--color-sheet');
  pen.fill();
};
/** 選んだワープを囲む輪。 */
export const CHOSEN = { side: 34, ring: 24 } as const;
export const paintChosen: Paint = (pen) => {
  const line = (color: string, width: number): void => {
    disc(CHOSEN.ring)(pen);
    pen.lineWidth = width;
    pen.strokeStyle = token(color);
    pen.stroke();
  };
  line('--color-sheet', 7);
  line('--color-ink', 3);
};

// ---- 使っている人の割合

/** 割合の段の色と、輪・ひし形の大きさ（直径・対角線。px）。段が上がるほど、濃く、大きい。 */
export const USES: Readonly<Record<UseLevel, { readonly color: string; readonly ring: number; readonly mark: number }>> = {
  /* 規格外：地図の上だけで使う、割合の色。良い悪い・順位の色（赤と緑・金銀銅）と、ルートの青を避ける */
  0: { color: '#f3c9e4', ring: 34, mark: 16 },
  1: { color: '#e27fc0', ring: 39, mark: 21 } /* 規格外：同じ */,
  2: { color: '#c0308f', ring: 45, mark: 27 } /* 規格外：同じ */,
  3: { color: '#7a0d58', ring: 52, mark: 34 } /* 規格外：同じ */,
};
/** ワープの絵の下に敷く輪。 */
export const paintRing = (level: UseLevel): Paint => (pen) => edged(pen, disc(USES[level].ring / 2 - 2.5), USES[level].color, 1.5);
/** みんなの敵群の、場所の印。数の丸とも、公式の絵とも、形で見分ける。 */
export const paintUse = (level: UseLevel): Paint => (pen) => {
  const half = USES[level].mark / 2;
  edged(pen, path([0, -half], [half, 0], [0, half], [-half, 0]), USES[level].color, 1.5);
};
const TAG = { size: 14, height: 16, pad: 4 } as const;
/** 割合の字の札。幅は、字で決まる。 */
export const paintShare = (text: string): Paint => (pen) => {
  pen.font = figure(TAG.size);
  const width = pen.measureText(text).width + TAG.pad * 2;
  edged(pen, () => {
    pen.beginPath();
    pen.roundRect(-width / 2, -TAG.height / 2, width, TAG.height, 4);
  }, token('--color-sheet'), 0, 1);
  pen.fillStyle = token('--color-ink');
  pen.textAlign = 'center';
  pen.fillText(text, 0, TAG.size * 0.36);
};
