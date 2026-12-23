// 公式の地図のデータを読んで、配る形に直す（DK-0110〜DK-0112・DK-0114。TIME-DEC-0020・0025@r2・0027）。
//
// - 使う欄だけを読む。ほかの欄（印を登録した人の名前・時刻など）は、ここで捨てて、どこにも残さない。
// - 形が違えば、`PartError`。前の版との比べも、ここ。比べるのは、数でなく、中身（番号と場所）。
import { MAP_DEPTHS, MAP_TILE_SIDE, type MapEnemies, type MapFloors, type MapTiles, type MapWarps } from '@eliterundb/domain';
import { z } from 'zod';
import { isPictureUrl, PartError } from './official.ts';

/** 形を確かめて読む。 */
function parse<T>(schema: z.ZodType<T>, value: unknown, what: string): T {
  const read = schema.safeParse(value);
  if (read.success) return read.data;
  const issue = read.error.issues[0];
  throw new PartError(`${what}の形が、違う（${issue?.path.join('.') ?? ''} ${issue?.code ?? ''}）`);
}

const id = z.int().min(0).max(999_999_999);
const place = z.number().min(-200_000).max(200_000);

/** 小数を、`digits` 桁までにする（-0 は、0）。 */
const round = (value: number, digits: number): number => Math.round(value * 10 ** digits) / 10 ** digits + 0;
const byId = <T extends { readonly id: number }>(items: readonly T[]): T[] => items.toSorted((a, b) => a.id - b.id);

// ---- 地図の一覧

/** 公式が出している地図は、この番号の下に並ぶ（ほかは、試験用・終わったもの）。 */
const ROOT = 1;
interface Node {
  readonly id: number;
  readonly parent_id: number;
  readonly children: readonly Node[];
}
const nodeSchema: z.ZodType<Node> = z.lazy(() => z.object({ id, parent_id: id, children: z.array(nodeSchema) }));

/** 公式が出している地図の番号。公式の並び。 */
export function readMaps(data: unknown): readonly string[] {
  const nodes: Node[] = [];
  const walk = (some: readonly Node[]): void => some.forEach((node) => (nodes.push(node), walk(node.children)));
  walk(parse(z.object({ all_map_list: z.array(nodeSchema) }), data, '地図の一覧').all_map_list);
  const maps = nodes.filter((node) => node.parent_id === ROOT).map((node) => String(node.id));
  if (maps.length === 0 || new Set(maps).size !== maps.length) throw new PartError('地図の一覧に、地図が無いか、同じ番号が、重なっている');
  return maps;
}

/** 地図1枚の、タイルのもと。 */
export interface Sheet {
  readonly name: string;
  /** 公式の、タイルの版。 */
  readonly version: string;
  readonly origin: MapTiles['origin'];
  readonly size: MapTiles['size'];
  readonly zooms: MapTiles['zooms'];
}
/** 1つの地図の、タイルの数の上限（段の全部で。今のいちばん多いテイワットは、24,552）。 */
const TILES_MAX = 80_000;

export function readSheet(data: unknown, map: string): Sheet {
  const pair = z.tuple([z.number(), z.number()]);
  const { info } = parse(
    z.object({ info: z.object({ id, parent_id: id, name: z.string().min(1).max(40), detail_v2: z.object({ total_size: pair, origin: pair, map_version: z.string().regex(/^[0-9a-f]{32}$/), min_zoom: z.int().min(-8).max(0), max_zoom: z.int().min(0).max(4) }) }) }),
    data,
    '地図の大きさ',
  );
  const { total_size: size, origin, map_version: version, min_zoom, max_zoom } = info.detail_v2;
  if (String(info.id) !== map || info.parent_id !== ROOT) throw new PartError('ほかの地図の答え');
  if (size.some((side) => !Number.isInteger(side) || side < MAP_TILE_SIDE || side % MAP_TILE_SIDE !== 0)) throw new PartError(`大きさが、おかしい（${size.join('×')}）`);
  let count = 0;
  for (let zoom = min_zoom; zoom <= max_zoom; zoom++) count += Math.ceil((size[0] * 2 ** zoom) / MAP_TILE_SIDE) * Math.ceil((size[1] * 2 ** zoom) / MAP_TILE_SIDE);
  if (count > TILES_MAX) throw new PartError(`タイルが、多すぎる（${count}）`);
  return { name: info.name, version, origin, size, zooms: [min_zoom, max_zoom] };
}

// ---- 階

/** 階のまとまり。絵は、まだ公式の場所のまま。 */
export type SourceFloors = readonly { readonly id: string; readonly floors: readonly (Omit<MapFloors['groups'][number]['floors'][number], 'picture' | 'id'> & { readonly id: string; readonly url: string | null; readonly pixels: readonly [number, number] })[] }[];

export function readFloors(data: unknown, map: string): SourceFloors {
  const overlay = z.object({ url: z.string(), l_x: place, l_y: place, r_x: place, r_y: place, width: id, height: id });
  const { list } = parse(z.object({ list: z.array(z.object({ id, map_id: id, floors: z.array(z.object({ id, floor_name: z.string().max(80), floor_name_short: z.string().max(20), overlay: overlay.nullable() })) })) }), data, '階の一覧');
  if (list.some((group) => String(group.map_id) !== map)) throw new PartError('ほかの地図の、階が、混ざっている');
  const groups = byId(list).map((group) => ({
    id: String(group.id),
    // 番号 0 の階は、階ではない（名前も絵も無い、入れ物だけのもの）。
    floors: group.floors
      .filter((floor) => floor.id !== 0)
      .map(({ id: floor, floor_name, floor_name_short, overlay: at }) => {
        const drawn = at !== null && at.url !== '';
        if (drawn && (!isPictureUrl(at.url) || at.r_x <= at.l_x || at.r_y <= at.l_y)) throw new PartError(`階の絵の、場所か枠が、おかしい（${floor}）`);
        return { id: String(floor), name: floor_name, short: floor_name_short, box: drawn ? ([at.l_x, at.l_y, at.r_x, at.r_y] as [number, number, number, number]) : null, url: drawn ? at.url : null, pixels: [at?.width ?? 0, at?.height ?? 0] as const };
      }),
  }));
  const floors = groups.flatMap((group) => group.floors.map((floor) => floor.id));
  if (new Set(floors).size !== floors.length) throw new PartError('階の番号が、重なっている');
  return groups.filter((group) => group.floors.length > 0);
}

// ---- 地点（ワープと、敵の印）

const pointsSchema = z.object({
  point_list: z.array(z.object({ id, label_id: id, x_pos: place, y_pos: place, icon_sign: z.int(), point_group: z.object({ floor_id: id }).nullable(), ext_attrs_map: z.record(z.string(), z.number()) })),
  label_list: z.array(z.object({ id, name: z.string().max(80), icon: z.string() })),
});
type Points = z.infer<typeof pointsSchema>;
type Point = Points['point_list'][number];

/** 深さ。知らない番号は、地上として出す（印が、1つも出なくなるより、よい）。 */
const depthOf = ({ icon_sign }: Point): number => (icon_sign in MAP_DEPTHS ? icon_sign : 0);
const floorOf = ({ point_group }: Point, floors: ReadonlySet<string>): string | null => (point_group !== null && floors.has(String(point_group.floor_id)) ? String(point_group.floor_id) : null);

/** ワープの分類の番号と、公式の名前（番号が、ほかの分類に付け替わったら、気づけるように、名前も見る）。 */
const WARP_LABELS: ReadonlyMap<number, { readonly kind: MapWarps['warps'][number]['kind']; readonly name: string }> = new Map([
  [3, { kind: 'waypoint', name: 'ワープポイント' }],
  [2, { kind: 'statue', name: '七天神像' }],
  [154, { kind: 'domain', name: '秘境' }],
]);
/** 地点の、大きな分類の番号（ワープ・敵）。 */
export const POINT_LABELS = { warps: '1', enemies: '50' } as const;

interface Anchor {
  readonly name: string;
  readonly l_x: number;
  readonly l_y: number;
  readonly r_x: number;
  readonly r_y: number;
  readonly children: readonly Anchor[];
}
const anchorSchema: z.ZodType<Anchor> = z.lazy(() => z.object({ name: z.string().max(80), l_x: place, l_y: place, r_x: place, r_y: place, children: z.array(anchorSchema) }));

export function readWarps(data: unknown, anchors: unknown, floors: ReadonlySet<string>): MapWarps {
  const { point_list, label_list } = parse(pointsSchema, data, 'ワープの一覧');
  const boxes: Anchor[] = [];
  const walk = (some: readonly Anchor[]): void => some.forEach((anchor) => (boxes.push(anchor), walk(anchor.children)));
  walk(parse(z.object({ list: z.array(anchorSchema) }), anchors, '地名の一覧').list);
  const area = (box: Anchor): number => (box.r_x - box.l_x) * (box.r_y - box.l_y);
  // 狭い順。初めに当たったものが、いちばん狭い。
  const named = boxes.filter((box) => box.name !== '' && area(box) > 0).toSorted((a, b) => area(a) - area(b));
  for (const [label, { name }] of WARP_LABELS) {
    const said = label_list.find((one) => one.id === label);
    if (said !== undefined && said.name !== name) throw new PartError(`ワープの分類が、付け替わっている（${label}）`);
  }
  const warps = byId(point_list).flatMap((point) => {
    const label = WARP_LABELS.get(point.label_id);
    if (label === undefined) return [];
    const { x_pos: x, y_pos: y } = point;
    const here = named.find((box) => x >= box.l_x && x <= box.r_x && y >= box.l_y && y <= box.r_y);
    return [{ id: String(point.id), kind: label.kind, x: round(x, 2), y: round(y, 2), depth: MAP_DEPTHS[depthOf(point)] as (typeof MAP_DEPTHS)[number], floor: floorOf(point, floors), place: here?.name ?? null }];
  });
  if (warps.length === 0) throw new PartError('ワープが、1つも無い');
  if (new Set(warps.map((warp) => warp.id)).size !== warps.length) throw new PartError('ワープの番号が、重なっている');
  return { warps } as MapWarps;
}

// ---- 敵の印

/** 敵の種類の区分。 */
export type EnemyClass = 'elite' | 'normal' | 'boss';
const CLASS_NAMES: ReadonlyMap<string, EnemyClass> = new Map([
  ['敵', 'normal'],
  ['敵（精鋭）', 'elite'],
  ['敵（BOSS）', 'boss'],
]);

/** 印に付いている区分の、読み方：欄の番号と、値 → 区分。公式の、区分の名前から作る（番号を、決め打ちしない）。 */
export interface EnemyClasses {
  readonly field: string;
  readonly of: ReadonlyMap<number, EnemyClass>;
}

export function readEnemyClasses(data: unknown): EnemyClasses {
  const { tree } = parse(z.object({ tree: z.array(z.object({ id, ext_attr_list: z.array(z.object({ id, children: z.array(z.object({ id, name: z.string() })) })).nullish() })) }), data, '分類の一覧');
  for (const { id: field, children } of tree.find((node) => String(node.id) === POINT_LABELS.enemies)?.ext_attr_list ?? []) {
    const known = new Map(children.flatMap(({ id: value, name }) => (CLASS_NAMES.has(name) ? [[value, CLASS_NAMES.get(name) as EnemyClass] as const] : [])));
    if (new Set(known.values()).size === CLASS_NAMES.size) return { field: String(field), of: known };
  }
  throw new PartError('敵の区分の、読み方が、変わった');
}

/** 1つの種類。絵は、まだ公式の場所のまま。 */
export type SourceEnemies = readonly (Omit<MapEnemies['kinds'][number], 'picture'> & { readonly url: string | null })[];

/** 種類ごとの区分（区分の無い種類は、入らない）と、地図ごとの、出す印。 */
export interface EnemiesRead {
  readonly classes: ReadonlyMap<string, EnemyClass>;
  readonly maps: ReadonlyMap<string, SourceEnemies>;
}

/**
 * 敵の印を、地図の全部をまとめて読む。
 * - 種類の区分は、全部の地図の印を見て決める（地図ごとに決めると、小さな地図で、普通の敵が出る）。公式の区分が無い種類は、`extra`（管理者が
 *   承認した、追加の分類）を見る。どちらにも無い種類は、全部出す。普通とボスの種類は、出さない。
 */
export function readEnemies(lists: ReadonlyMap<string, { readonly data: unknown; readonly floors: ReadonlySet<string> }>, how: EnemyClasses, extra: ReadonlyMap<string, EnemyClass>): EnemiesRead {
  const read = [...lists].map(([map, { data, floors }]) => ({ map, floors, points: parse(pointsSchema, data, '敵の印の一覧') }));
  const seen = new Map<string, Set<EnemyClass>>();
  for (const { points } of read) {
    for (const { label_id, ext_attrs_map } of points.point_list) {
      const said = how.of.get(ext_attrs_map[how.field] ?? -1);
      if (said !== undefined) seen.set(String(label_id), (seen.get(String(label_id)) ?? new Set()).add(said));
    }
  }
  const official = [...seen].map(([kind, said]) => [kind, (['elite', 'boss', 'normal'] as const).find((one) => said.has(one)) as EnemyClass] as const);
  const classes = new Map([...extra, ...official]);
  if (!official.some(([, said]) => said === 'elite') || !official.some(([, said]) => said === 'normal')) throw new PartError('敵の印に、区分が付いていない');
  const maps = read.map(({ map, floors, points }) => {
    const labels = new Map(points.label_list.map((label) => [label.id, label]));
    const kinds = Map.groupBy(points.point_list, (point) => point.label_id);
    const shown = [...kinds].filter(([kind]) => !['normal', 'boss'].includes(classes.get(String(kind)) ?? '')).toSorted(([a], [b]) => a - b);
    return [
      map,
      shown.map(([kind, some]) => {
        const icon = labels.get(kind)?.icon ?? '';
        const marks = byId(some).map((point): MapEnemies['kinds'][number]['marks'][number] => {
          const [x, y, depth, floor] = [round(point.x_pos, 1), round(point.y_pos, 1), depthOf(point), floorOf(point, floors)];
          return depth === 0 && floor === null ? [x, y] : [x, y, depth, floor as never];
        });
        return { id: String(kind), name: labels.get(kind)?.name ?? '', elite: classes.get(String(kind)) === 'elite', url: isPictureUrl(icon) ? icon : null, marks };
      }),
    ] as const;
  });
  return { classes, maps: new Map(maps) };
}

// ---- 前の版との比べ
//
// 境目の訳（DK-0114）：公式の、10 週の変わり方は、ワープと階で 0 件、敵の印で 0.04%（12,610 のうち 5）。その何十倍も変わるのは、
// ゲームの更新でなく、取得元の不調か、形の変わり。1つ2つの直しは、通す。

/** `all` のうち、`share` までか、`few` 個までなら、よい。 */
const within = (count: number, all: number, share: number, few: number): boolean => count <= Math.max(few, all * share);
/** 同じ番号のワープが、これより離れたら、「動いた」（ゲームの座標）。 */
const MOVED = 50;

/** ワープの、消えたもの・動いたもの（番号）。多すぎれば、`PartError`。 */
export function compareWarps(before: MapWarps, after: MapWarps): { readonly lost: readonly string[]; readonly moved: readonly string[] } {
  const now = new Map(after.warps.map((warp) => [warp.id, warp]));
  const lost = before.warps.filter((warp) => !now.has(warp.id)).map((warp) => warp.id);
  const moved = before.warps.filter((warp) => { const to = now.get(warp.id); return to !== undefined && Math.hypot(to.x - warp.x, to.y - warp.y) > MOVED; }).map((warp) => warp.id);
  const all = before.warps.length;
  if (!within(lost.length, all, 0.03, 2)) throw new PartError(`前にあったワープが、消えすぎている（${all} のうち ${lost.length}）`);
  if (!within(moved.length, all, 0.03, 2)) throw new PartError(`前にあったワープが、動きすぎている（${all} のうち ${moved.length}）`);
  if (after.warps.length > all * 2 + 20) throw new PartError(`ワープが、増えすぎている（${all} → ${after.warps.length}）`);
  return { lost, moved };
}

/** 階の、消えたもの（番号）。多すぎれば、`PartError`。 */
export function compareFloors(before: MapFloors, after: SourceFloors): readonly string[] {
  const now = new Set(after.flatMap((group) => group.floors.map((floor) => floor.id)));
  const all = before.groups.flatMap((group) => group.floors.map((floor) => floor.id as string));
  const lost = all.filter((floor) => !now.has(floor));
  if (!within(lost.length, all.length, 0.05, 2)) throw new PartError(`前にあった階が、消えすぎている（${all.length} のうち ${lost.length}）`);
  return lost;
}

/** 敵の印を、前の版（地図 → 中身）と比べる。おかしければ、`PartError`。 */
export function compareEnemies(before: ReadonlyMap<string, MapEnemies>, { classes, maps }: EnemiesRead): void {
  const elites = new Set([...before.values()].flatMap(({ kinds }) => kinds.filter((kind) => kind.elite).map((kind) => kind.id)));
  const turned = [...elites].filter((kind) => classes.get(kind) !== 'elite');
  if (!within(turned.length, elites.size, 0.1, 1)) throw new PartError(`精鋭の種類が、外れすぎている（${elites.size} のうち ${turned.length}）`);
  const spots = (kinds: readonly { readonly marks: MapEnemies['kinds'][number]['marks'] }[]): string[] => kinds.flatMap(({ marks }) => marks.map(([x, y]) => `${x},${y}`));
  let [all, now] = [0, 0];
  for (const [map, { kinds }] of before) {
    // 区分が付いて、出さなくなった種類は、消えたと数えない。
    const was = spots(kinds.filter((kind) => !['normal', 'boss'].includes(classes.get(kind.id) ?? '')));
    const is = new Set(spots(maps.get(map) ?? []));
    const lost = was.filter((spot) => !is.has(spot)).length;
    if (!within(lost, was.length, 0.05, 5)) throw new PartError(`前にあった敵の印が、消えすぎている（地図 ${map} の ${was.length} のうち ${lost}）`);
    all += was.length;
    now += spots(maps.get(map) ?? []).length;
  }
  if (now > all * 2 + 500) throw new PartError(`敵の印が、増えすぎている（${all} → ${now}）`);
}
