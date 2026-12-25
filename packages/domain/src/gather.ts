// 地図の上の点を、近いものどうし、1つの場所にまとめる（DK-0170。使うのは、trend.ts）。
//
// - 点には、持ち主（ルートの版）があり、持ち主には、重みがある。
// - まわり（`radius` まで）にいる持ち主の重みの合計が、いちばん大きい中心から順に、そのまわりの、まだ場所に入っていない点を、1つの場所に
//   する。合計は、残っている点だけで、数え直す。1人の持ち主は、点がいくつあっても、1回だけ足す。
// - 中心の候補は、`radius` の半分のマスごとに1つ（はじめに入っていた点の、重みの付いた平均）。どの点も、自分のマスの候補のまわりに入る
//   ので、残る点は無い。
// - 座標と重みは、整数。足し算に端数が出ないので、渡す順では、答えが変わらない。

/** 点。`of` は、持ち主の番号（0 から）。 */
export type Mark = { readonly x: number; readonly y: number; readonly of: number };
/** 場所。`x`・`y` は、入った点の、重みの付いた平均（整数に丸める）。`of` は、入った点の持ち主。 */
export type Gathered = { readonly x: number; readonly y: number; readonly of: readonly number[] };

type Point = Mark & { taken: boolean };
type Cell = { readonly points: Point[]; readonly near: Cell[]; x: number; y: number; weight: number };

/** 先に場所にする順：重みの合計が大きい → 西 → 北。 */
const inOrder = (a: Cell, b: Cell): number => b.weight - a.weight || a.x - b.x || a.y - b.y;

/** 重みの付いた平均。`from` からの差で足す（大きな数にしない）。 */
function middleOf(points: readonly Mark[], weights: readonly number[], from: Mark): { readonly x: number; readonly y: number } {
  let [x, y, all] = [0, 0, 0];
  for (const point of points) {
    const weight = weights[point.of] ?? 0;
    x += weight * (point.x - from.x);
    y += weight * (point.y - from.y);
    all += weight;
  }
  return { x: from.x + x / all, y: from.y + y / all };
}

/** 点を、場所にまとめる。`weights` は、持ち主ごとの重み（1 以上の整数）。返す順は、場所にした順。 */
export function gather(marks: readonly Mark[], weights: readonly number[], radius: number): readonly Gathered[] {
  const side = radius / 2;
  const cells = new Map<number, Cell>();
  // マスの名前。座標は、1千万まで（map.ts）。
  const nameOf = (column: number, row: number): number => (column + 2 ** 24) * 2 ** 26 + row + 2 ** 24;
  for (const { x, y, of } of marks) {
    const name = nameOf(Math.floor(x / side), Math.floor(y / side));
    const cell = cells.get(name) ?? { points: [], near: [], x: 0, y: 0, weight: 0 };
    cell.points.push({ x, y, of, taken: false });
    cells.set(name, cell);
  }
  for (const cell of cells.values()) {
    const [first] = cell.points;
    if (first === undefined) continue;
    const [column, row] = [Math.floor(first.x / side), Math.floor(first.y / side)];
    for (let across = -2; across <= 2; across++) {
      for (let down = -2; down <= 2; down++) {
        const one = cells.get(nameOf(column + across, row + down));
        if (one !== undefined) cell.near.push(one);
      }
    }
    ({ x: cell.x, y: cell.y } = middleOf(cell.points, weights, { x: Math.round(column * side), y: Math.round(row * side), of: 0 }));
  }

  /** `cell` の候補のまわりの、まだ場所に入っていない点。 */
  const around = ({ near, x, y }: Cell): Point[] => {
    const found: Point[] = [];
    for (const { points } of near) for (const point of points) if (!point.taken && (point.x - x) ** 2 + (point.y - y) ** 2 <= radius ** 2) found.push(point);
    return found;
  };
  const counted = new Int32Array(weights.length);
  let round = 0;
  const weigh = (cell: Cell): void => {
    round++;
    cell.weight = 0;
    for (const { of } of around(cell)) {
      if (counted[of] === round) continue;
      counted[of] = round;
      cell.weight += weights[of] ?? 0;
    }
  };

  // 並びの終わりから取る。合計は、減ることしかないので、取り出したときに数え直して、まだ先頭なら、それが、いちばん大きい。
  const queue = [...cells.values()];
  queue.forEach(weigh);
  queue.sort((a, b) => inOrder(b, a));
  const places: Gathered[] = [];
  for (let cell = queue.pop(); cell !== undefined; cell = queue.pop()) {
    weigh(cell);
    if (cell.weight === 0) continue;
    const next = queue.at(-1);
    if (next !== undefined && inOrder(cell, next) > 0) {
      let [low, high] = [0, queue.length];
      while (low < high) {
        const middle = (low + high) >> 1;
        if (inOrder(queue[middle] as Cell, cell) > 0) low = middle + 1;
        else high = middle;
      }
      queue.splice(low, 0, cell);
      continue;
    }
    const points = around(cell);
    for (const point of points) point.taken = true;
    const { x, y } = middleOf(points, weights, { x: Math.round(cell.x), y: Math.round(cell.y), of: 0 });
    // 足す 0 は、-0 を 0 にする。
    places.push({ x: Math.round(x) + 0, y: Math.round(y) + 0, of: [...new Set(points.map((point) => point.of))] });
  }
  return places;
}
