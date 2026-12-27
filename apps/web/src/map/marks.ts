// 地図の印の計算（DK-0178・DK-0179・DK-0180）。DOM を知らない、ただの関数。
//
// - 寄り方の数え方は、view.ts と同じ（0 で、ゲームの1が 1px）。`scale` は、ゲームの1あたりの px。
// - まとめ方・並べ方は、寄り方の 1/4 段ごとに決める（少し動かすたびに替わると、ちらつく）。段は、引いた側に丸めるので、その段で重ならない
//   ものは、どの寄り方でも重ならない。
// - 印の全部（数千）を1度に並べると、1こまに収まらない。並べる計算は、途中で止めて、次のこまで続けられる（`Slowly`）。
import { MAP_DEPTHS, type MapDepth, type MapEnemies, type MapWarpKind } from '@eliterundb/domain';
import { type Box, isInside, scaleOf, type Spot } from './view.ts';

/** 出し始める寄り方。これより引いたら、出さない。`icons`：敵の数の丸が、1つずつの絵に替わる所。 */
export const FROM = { statue: -3.7, domain: -2.6, waypoint: -2.3, enemies: -2.6, icons: -1.25, places: -2.6 } as const satisfies Record<MapWarpKind | 'enemies' | 'icons' | 'places', number>;
const [STEP, EDGE] = [1 / 4, 1e-6];
export const isFrom = (zoom: number, from: number): boolean => zoom >= from - EDGE;
/** まとめ方を決める段。 */
export const stepOf = (zoom: number): number => Math.floor(zoom / STEP + EDGE) * STEP;

// ---- 少しずつ進める

/** 途中で何度も休める計算。 */
export type Slowly<T> = Generator<undefined, T>;
/** これだけ進むごとに、休む。 */
const REST = 32;
/** 1つずつ見て、ときどき休む。見ているあいだに、`Set` の終わりに足したものも、見る。 */
function* each<T>(items: Iterable<T>, see: (item: T, at: number) => void): Slowly<void> {
  let at = 0;
  for (const item of items) {
    if (at % REST === 0) yield;
    see(item, at++);
  }
}
/** 休まずに、終わりまで進める。 */
export function finish<T>(work: Slowly<T>): T {
  for (;;) {
    const { done, value } = work.next();
    if (done === true) return value;
  }
}

/** 段ごとの結果を、少しずつ作って、覚えておく。 */
export class Steps<T> {
  readonly #make: (step: number) => Slowly<T>;
  readonly #made = new Map<number, T>();
  #making: { readonly step: number; readonly work: Slowly<T> } | null = null;

  constructor(make: (step: number) => Slowly<T>) {
    this.#make = make;
  }
  /** 段 `step` のもの。まだ無ければ、`hasTime` のあいだだけ作り、終わらなければ null（次のこまで、また聞く）。 */
  at(step: number, hasTime: () => boolean): T | null {
    for (;;) {
      const made = this.#made.get(step);
      if (made !== undefined || !hasTime()) return made ?? null;
      // ほかの段を作りかけなら、先に終わらせる（続けて寄せたときに、どれも出来上がらないことが無いように）。
      this.#making ??= { step, work: this.#make(step) };
      const { done, value } = this.#making.work.next();
      if (done !== true) continue;
      this.#made.set(this.#making.step, value);
      this.#making = null;
    }
  }
}

// ---- 場所から引く

/** 場所で引く升目。端から数えずに、近くのものだけを見る。数でない場所のものは、入れない。 */
export class Grid<T extends Spot> {
  readonly #items: T[] = [];
  readonly #side: number;
  readonly #cells = new Map<number, number[]>();

  constructor(items: Iterable<T>, side: number) {
    this.#side = side;
    for (const item of items) this.add(item);
  }
  /** `reach`：場所から、左右と上下に、これだけ広がったもの。 */
  add(item: T, [across, down]: readonly [number, number] = [0, 0]): void {
    const { x, y } = item;
    if (!Number.isFinite(x + y)) return;
    const at = this.#items.push(item) - 1;
    this.#visit(x - across, y - down, x + across, y + down, (key) => {
      const cell = this.#cells.get(key);
      if (cell === undefined) this.#cells.set(key, [at]);
      else cell.push(at);
    });
  }
  /** 範囲にかかる升にあるもの（範囲の外のものも、混ざる。広がったものは、2度以上来ることがある）。 */
  near([left, top, right, bottom]: Box, see: (item: T, at: number) => void): void {
    const all = (cell: readonly number[] | undefined): void => {
      if (cell !== undefined) for (const at of cell) see(this.#items[at] as T, at);
    };
    // 升目より、広く見るときは、物のある升だけを回る。
    if (((right - left) / this.#side + 1) * ((bottom - top) / this.#side + 1) > this.#cells.size) this.#cells.forEach(all);
    else this.#visit(left, top, right, bottom, (key) => all(this.#cells.get(key)));
  }
  /** 範囲の中にある、場所。入れた順。 */
  inside(box: Box): T[] {
    const found: number[] = [];
    this.near(box, (item, at) => {
      if (isInside(box, item)) found.push(at);
    });
    return found.sort((a, b) => a - b).map((at) => this.#items[at] as T);
  }
  #visit(left: number, top: number, right: number, bottom: number, see: (key: number) => void): void {
    const [x0, y0, x1, y1] = [Math.floor(left / this.#side), Math.floor(top / this.#side), Math.floor(right / this.#side), Math.floor(bottom / this.#side)];
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) see((x + 2 ** 25) * 2 ** 26 + y + 2 ** 25);
  }
}
const around = ({ x, y }: Spot, reach: number): Box => [x - reach, y - reach, x + reach, y + reach];

/** 点 `spot` を真ん中にした四角（`reach` は、その半分）の中で、いちばん近いもの。同じ近さなら、後のもの（上に描くほう）。 */
export function nearest<T extends Spot>(grid: Grid<T>, spot: Spot, reach: number, passes: (item: T) => boolean): T | null {
  let best: { readonly item: T; readonly far: number } | null = null;
  for (const item of grid.inside(around(spot, reach))) {
    const far = Math.hypot(item.x - spot.x, item.y - spot.y);
    if (passes(item) && far <= (best?.far ?? Infinity)) best = { item, far };
  }
  return best?.item ?? null;
}

/** 近いものどうしの組。並びの順に種を選び、種から `reach` までにある、まだ残っているものを、1つの組にする（種が先頭、ほかは並びの順）。 */
export function* bunches<T extends Spot>(items: readonly T[], reach: number): Slowly<T[][]> {
  const grid = new Grid<Spot & { readonly at: number }>([], reach);
  yield* each(items, ({ x, y }, at) => grid.add({ x, y, at }));
  const used = new Uint8Array(items.length);
  const all: T[][] = [];
  yield* each(items, (seed, at) => {
    if (used[at] === 1) return;
    used[at] = 1;
    const more: number[] = [];
    grid.near(around(seed, reach), ({ x, y, at: other }) => {
      if (used[other] === 1 || (x - seed.x) ** 2 + (y - seed.y) ** 2 > reach ** 2) return;
      used[other] = 1;
      more.push(other);
    });
    all.push([seed, ...more.sort((a, b) => a - b).map((other) => items[other] as T)]);
  });
  return all;
}

// ---- 公式の敵の印

/** 印1つ。`picture`：種類の絵の道（無ければ null）。 */
export interface Mark extends Spot {
  readonly picture: string | null;
  readonly depth: MapDepth;
  readonly floor: string | null;
}
export const marksOf = ({ kinds }: MapEnemies): Mark[] => kinds.flatMap(({ marks, picture }) => marks.map(([x, y, depth = 0, floor = null]) => ({ x, y, picture, depth: MAP_DEPTHS[depth] ?? 'surface', floor })));

/** 選んでいる階で、出すものか。階を選んでいるあいだは、その階のものだけ。地上（null）では、地下のものも、全部。 */
export const isOnFloor = (item: { readonly floor: string | null }, floor: string | null): boolean => floor === null || item.floor === floor;

/** 置いたもの1つ。場所は、`x`・`y` から、画面で `dx`・`dy`（px）ずれた所。 */
export interface Put extends Spot {
  readonly dx: number;
  readonly dy: number;
}
/** 敵の印：数の丸（`mark` が null）か、絵。 */
export interface Placed extends Put {
  readonly count: number;
  readonly mark: Mark | null;
}
/** 丸にまとめる近さ・丸どうしの、少なくともあける間・絵1つの升（どれも px）。 */
export const PLACING = { reach: 56, apart: 36, cell: 34 } as const;

const circleOf = (bunch: readonly Placed[]): Placed => {
  const count = bunch.reduce((sum, one) => sum + one.count, 0);
  const mean = (at: 'x' | 'y'): number => bunch.reduce((sum, one) => sum + one[at] * one.count, 0) / count;
  return { x: mean('x'), y: mean('y'), dx: 0, dy: 0, count, mark: null };
};

/**
 * 数の丸。`finer`：1つ細かい段の丸（いちばん細かい段では、印1つずつの丸）。引くと丸どうしがくっつくだけで、組み替わらない。くっつかなかった丸は、
 * 同じ物のまま返す（段が替わっても、描き替えない）。
 */
export function* circlesOf(finer: readonly Placed[], scale: number): Slowly<readonly Placed[]> {
  let all = finer;
  // まとめた真ん中どうしが、近くなることがある。離れるまで、まとめる。
  for (let reach: number = PLACING.reach; ; reach = PLACING.apart) {
    const next: Placed[] = [];
    yield* each(yield* bunches(all, reach / scale), (bunch) => next.push(bunch.length === 1 ? (bunch[0] as Placed) : circleOf(bunch)));
    if (reach === PLACING.apart && next.length === all.length) return next;
    all = next;
  }
}

interface Pile extends Spot {
  readonly marks: readonly Mark[];
  /** 絵を升目に並べた大きさの、半分（px）。 */
  readonly half: readonly [number, number];
  readonly columns: number;
}
const pileOf = (marks: readonly Mark[]): Pile => {
  const count = marks.length;
  const columns = count <= 3 ? count : Math.ceil(Math.sqrt(count));
  let [x, y] = [0, 0];
  for (const mark of marks) [x, y] = [x + mark.x / count, y + mark.y / count];
  return { x, y, marks, columns, half: [(columns * PLACING.cell) / 2, (Math.ceil(count / columns) * PLACING.cell) / 2] };
};

/** 画面で重なる印を、組にする。組は、真ん中のまわりに、升目に並べる。並べた所が、隣の組と重なるなら、それも、1つの組にする。 */
export function* pilesOf(marks: readonly Mark[], scale: number): Slowly<ReadonlySet<Pile>> {
  const piles = new Set<Pile>();
  const grid = new Grid<Pile>([], (PLACING.cell * 2) / scale);
  const put = (pile: Pile): void => {
    piles.add(pile);
    grid.add(pile, [pile.half[0] / scale, pile.half[1] / scale]);
  };
  yield* each(yield* bunches(marks, PLACING.cell / scale), (bunch) => put(pileOf(bunch)));
  // まとめた組は、終わりに足して、また見る。
  yield* each(piles, (pile) => {
    const { x, y, half: [across, down] } = pile;
    const near = new Set<Pile>();
    grid.near([x - across / scale, y - down / scale, x + across / scale, y + down / scale], (one) => {
      if (one !== pile && piles.has(one) && Math.abs(one.x - x) * scale < one.half[0] + across - EDGE && Math.abs(one.y - y) * scale < one.half[1] + down - EDGE) near.add(one);
    });
    if (near.size === 0) return;
    for (const one of near.add(pile)) piles.delete(one);
    put(pileOf([...near].flatMap((one) => one.marks)));
  });
  return piles;
}
const placedIn = ({ x, y, marks, columns, half }: Pile): Placed[] =>
  marks.map((mark, at) => {
    const row = Math.floor(at / columns);
    const inRow = Math.min(columns, marks.length - row * columns);
    return { x, y, dx: ((at % columns) - (inRow - 1) / 2) * PLACING.cell, dy: (row + 0.5) * PLACING.cell - half[1], count: 1, mark };
  });

/** 1つの段で置いたものの全部。`reach`：場所からの、ずれのいちばん大きいもの（px）。 */
export interface Layout<T extends Put> {
  readonly placed: Grid<T>;
  readonly reach: number;
}
/** 見る範囲を引く升目の大きさ（px）。 */
const LOOK = 128;

/** 引いた所の置き方と、寄った所の置き方。それぞれ、段ごと。 */
export interface Placing<T extends Put> {
  readonly far: Steps<Layout<T>>;
  readonly near: Steps<Layout<T>>;
}
function* layoutOf<T extends Put>(all: readonly T[], step: number): Slowly<Layout<T>> {
  const placed = new Grid<T>([], LOOK / scaleOf(step));
  let reach = 0;
  yield* each(all, (one) => {
    placed.add(one);
    reach = Math.max(reach, Math.abs(one.dx), Math.abs(one.dy));
  });
  return { placed, reach };
}

/** 公式の敵の印：引いた所では、数の丸。寄った所では、1つずつの絵。 */
export function placeEnemies(all: readonly Mark[]): Placing<Placed> {
  const marks = all.filter(({ x, y }) => Number.isFinite(x + y));
  const circles = new Map<number, readonly Placed[]>();
  function* circlesAt(step: number): Slowly<readonly Placed[]> {
    const known = circles.get(step);
    if (known !== undefined) return known;
    const finer = step + STEP < FROM.icons ? yield* circlesAt(step + STEP) : marks.map(({ x, y }): Placed => ({ x, y, dx: 0, dy: 0, count: 1, mark: null }));
    const made = yield* circlesOf(finer, scaleOf(step));
    circles.set(step, made);
    return made;
  }
  /** 前に並べた組（先頭の印から引く）。中身が同じ組は、段が替わっても、同じ物を返す（描き替えない）。 */
  const known = new Map<Mark | undefined, { readonly marks: readonly Mark[]; readonly placed: readonly Placed[] }[]>();
  const iconsOf = (pile: Pile): readonly Placed[] => {
    const same = known.get(pile.marks[0]) ?? [];
    const found = same.find((one) => one.marks.length === pile.marks.length && one.marks.every((mark, at) => mark === pile.marks[at])) ?? { marks: pile.marks, placed: placedIn(pile) };
    if (!same.includes(found)) known.set(pile.marks[0], [...same, found]);
    return found.placed;
  };
  return {
    far: new Steps(function* (step) {
      return yield* layoutOf(yield* circlesAt(step), step);
    }),
    near: new Steps(function* (step) {
      const icons: Placed[] = [];
      yield* each(yield* pilesOf(marks, scaleOf(step)), (pile) => icons.push(...iconsOf(pile)));
      return yield* layoutOf(icons, step);
    }),
  };
}

// ---- 使っている人の割合

/** 段の境目（使っている人の割合。ここから上）。 */
export const USE_LEVELS = [0, 0.1, 0.25, 0.5] as const;
export type UseLevel = 0 | 1 | 2 | 3;
/** 割合を、出す字のとおりの、整数の%にする。 */
const percentOf = (share: number): number => Math.round(Math.min(1, share) * 100);
/** 段は、字で決める（「10%」と書いて、「10%未満」の色にしない）。 */
export const levelOf = (share: number): UseLevel => Math.max(0, USE_LEVELS.findLastIndex((from) => percentOf(share) >= percentOf(from))) as UseLevel;
/** 割合の字。0 でないものを、0% と言わない。 */
export const shareText = (share: number): string => (share >= 0.01 ? `${percentOf(share)}%` : '1%未満');
export const levelText = (level: UseLevel): string => (level === 0 ? `${USE_LEVELS[1] * 100}%未満` : `${USE_LEVELS[level] * 100}%以上`);

/** 割合の付いた場所。 */
export interface Use extends Spot {
  readonly floor: string | null;
  readonly share: number;
}
/** みんなの敵群の印。`isTag`：割合の字の札（印とは別に、出入りする）。 */
export interface PlacedUse extends Put {
  readonly share: number;
  readonly isTag: boolean;
}
/** これより近くに、もっと使われている場所があれば、出さない間（px）：印と、字の札。 */
export const APART = { mark: 30, tag: 46 } as const;
/** それぞれの、自分より前に並ぶもののうち、いちばん近いものまでの長さ（ゲームの長さ。`most` より近くに無ければ Infinity）。 */
export function* aloneOf(items: readonly Spot[], most: number): Slowly<number[]> {
  const before = new Grid<Spot>([], most);
  const all: number[] = [];
  yield* each(items, (item) => {
    let far = Infinity;
    before.near(around(item, most), ({ x, y }) => (far = Math.min(far, Math.hypot(x - item.x, y - item.y))));
    before.add(item);
    all.push(far);
  });
  return all;
}
/**
 * みんなの敵群。重なる所では、いちばん使われているものだけを出す（場所をまたいだ割合は、足せない）。割合の字は、寄った所だけ。
 * 出すかどうかは、もっと使われている場所までの長さだけで決まる。寄るほど、離れて見えるので、増えるだけで、減らない。
 */
export function placeUses(all: readonly Use[]): Placing<PlacedUse> {
  const uses = all.toSorted((a, b) => b.share - a.share);
  // 段が替わっても、同じ物のまま（出し直すと、薄くなって見える）。
  const [marks, tags] = [false, true].map((isTag) => uses.map(({ x, y, share }): PlacedUse => ({ x, y, dx: 0, dy: 0, share, isTag }))) as [PlacedUse[], PlacedUse[]];
  let alone: readonly number[] | null = null;
  const placed = (hasTags: boolean) =>
    new Steps<Layout<PlacedUse>>(function* (step) {
      // 字を2倍にした画面では、段が、寄り方より 1 引いた所になる。
      const far = (alone ??= yield* aloneOf(uses, APART.mark / scaleOf(stepOf(FROM.places - 1))));
      const out = (puts: readonly PlacedUse[], apart: number): PlacedUse[] => puts.filter((_, at) => (far[at] as number) * scaleOf(step) >= apart).reverse();
      // 重なれば、使われているほうが上。字は、どの印よりも上。
      return yield* layoutOf([...out(marks, APART.mark), ...(hasTags ? out(tags, APART.tag) : [])], step);
    });
  return { far: placed(false), near: placed(true) };
}
