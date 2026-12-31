// 公式の地図のデータを読んで、配る形に直す（DK-0110〜DK-0112・DK-0114。TIME-DEC-0020・0025@r2・0027）。
//
// - 使う欄だけを読む。ほかの欄（印を登録した人の名前・時刻など）は、ここで捨てて、どこにも残さない。
// - 形が違えば、`PartError`。前の版との比べも、ここ。比べるのは、数でなく、中身（番号・場所と、配る欄の全部）。
import { type ApprovedKinds, type EnemyClass, labelSchema, MAP_DEPTHS, MAP_LIMITS, MAP_TILE_SIDE, type MapEnemies, type MapFloors, type MapTiles, type MapWarpKind, type MapWarps } from '@eliterundb/domain';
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
const place = z.number().min(-MAP_LIMITS.spot).max(MAP_LIMITS.spot);
/** 公式の名前。通す文字は、このサイトで付ける短い名前と同じ（制御の文字・文字の向きを変える印などは、断る）。名前の無いものは、空。 */
const named = (max: number) => labelSchema(max).or(z.literal(''));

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

export function readSheet(data: unknown, map: string): Sheet {
  const pair = z.tuple([place, place]);
  const { info } = parse(
    z.object({ info: z.object({ id, parent_id: id, name: labelSchema(MAP_LIMITS.mapName), detail_v2: z.object({ total_size: pair, origin: pair, map_version: z.string().regex(/^[0-9a-f]{32}$/), min_zoom: z.int().min(-8).max(0), max_zoom: z.int().min(0).max(4) }) }) }),
    data,
    '地図の大きさ',
  );
  const { total_size: size, origin, map_version: version, min_zoom, max_zoom } = info.detail_v2;
  if (String(info.id) !== map || info.parent_id !== ROOT) throw new PartError('ほかの地図の答え');
  if (size.some((side) => !Number.isInteger(side) || side < MAP_TILE_SIDE || side % MAP_TILE_SIDE !== 0)) throw new PartError(`大きさが、おかしい（${size.join('×')}）`);
  let count = 0;
  for (let zoom = min_zoom; zoom <= max_zoom; zoom++) count += Math.ceil((size[0] * 2 ** zoom) / MAP_TILE_SIDE) * Math.ceil((size[1] * 2 ** zoom) / MAP_TILE_SIDE);
  if (count > MAP_LIMITS.cells) throw new PartError(`タイルが、多すぎる（${count}）`);
  return { name: info.name, version, origin, size, zooms: [min_zoom, max_zoom] };
}

// ---- 階

/** 階のまとまり。絵は、まだ公式の場所のまま。 */
export type SourceFloors = readonly { readonly id: string; readonly floors: readonly (Omit<MapFloors['groups'][number]['floors'][number], 'picture' | 'id'> & { readonly id: string; readonly url: string | null; readonly pixels: readonly [number, number] })[] }[];

export function readFloors(data: unknown, map: string): SourceFloors {
  const overlay = z.object({ url: z.string(), l_x: place, l_y: place, r_x: place, r_y: place, width: id, height: id });
  const { list } = parse(z.object({ list: z.array(z.object({ id, map_id: id, floors: z.array(z.object({ id, floor_name: named(MAP_LIMITS.name), floor_name_short: named(MAP_LIMITS.shortName), overlay: overlay.nullable() })) })) }), data, '階の一覧');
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
  label_list: z.array(z.object({ id, name: named(MAP_LIMITS.name), icon: z.string() })),
});
type Points = z.infer<typeof pointsSchema>;
type Point = Points['point_list'][number];

/** 深さ。知らない番号は、地上として出す（印が、1つも出なくなるより、よい）。 */
const depthOf = ({ icon_sign }: Point): number => (icon_sign in MAP_DEPTHS ? icon_sign : 0);
const floorOf = ({ point_group }: Point, floors: ReadonlySet<string>): string | null => (point_group !== null && floors.has(String(point_group.floor_id)) ? String(point_group.floor_id) : null);

/** ワープの分類の番号と、公式の名前（番号が、ほかの分類に付け替わったら、気づけるように、名前も見る）。 */
const WARP_LABELS: ReadonlyMap<number, { readonly kind: MapWarpKind; readonly name: string }> = new Map([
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
const anchorSchema: z.ZodType<Anchor> = z.lazy(() => z.object({ name: named(MAP_LIMITS.name), l_x: place, l_y: place, r_x: place, r_y: place, children: z.array(anchorSchema) }));

/** 地図1枚のワープと、種類ごとの絵の、公式の場所（無いか、知らない形の場所なら、入らない）。 */
export type SourceWarps = Pick<MapWarps, 'warps'> & { readonly urls: ReadonlyMap<MapWarpKind, string> };

export function readWarps(data: unknown, anchors: unknown, floors: ReadonlySet<string>): SourceWarps {
  const { point_list, label_list } = parse(pointsSchema, data, 'ワープの一覧');
  const boxes: Anchor[] = [];
  const walk = (some: readonly Anchor[]): void => some.forEach((anchor) => (boxes.push(anchor), walk(anchor.children)));
  walk(parse(z.object({ list: z.array(anchorSchema) }), anchors, '地名の一覧').list);
  const area = (box: Anchor): number => (box.r_x - box.l_x) * (box.r_y - box.l_y);
  // 狭い順。初めに当たったものが、いちばん狭い。
  const named = boxes.filter((box) => box.name !== '' && area(box) > 0).toSorted((a, b) => area(a) - area(b));
  for (const [label, { name }] of WARP_LABELS) {
    if (point_list.some((point) => point.label_id === label) && label_list.find((one) => one.id === label)?.name !== name) throw new PartError(`ワープの分類が、付け替わっている（${label}）`);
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
  const urls = new Map(label_list.flatMap(({ id: label, icon }) => { const kind = WARP_LABELS.get(label)?.kind; return kind !== undefined && isPictureUrl(icon) ? [[kind, icon] as const] : []; }));
  return { warps: warps as MapWarps['warps'], urls };
}

// ---- 敵の印

/** 出さない区分か（区分の分からない種類は、出す）。 */
const hides = (said: EnemyClass | undefined): boolean => said === 'normal' || said === 'boss';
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

/** 公式にある種類、1つ（出さないものも）。 */
export interface EnemyKind {
  readonly name: string;
  readonly url: string | null;
  /** 地図 → 印の数（0 の地図は、入らない）。 */
  readonly marks: ReadonlyMap<string, number>;
}

export interface EnemiesRead {
  /** 公式にある種類の全部。番号の順。 */
  readonly kinds: ReadonlyMap<string, EnemyKind>;
  /** 種類 → 今の、公式の区分。 */
  readonly official: ReadonlyMap<string, EnemyClass>;
  /** 前は付いていた公式の区分が、1つも無くなった種類（管理者の追加の分類も無いもの） → 前の区分。前の区分のまま扱う。 */
  readonly dropped: ReadonlyMap<string, EnemyClass>;
  /** 種類 → 出すかを決める区分（公式、追加の分類、前の区分の順に見る）。どれも無い種類は、入らない。 */
  readonly classes: ReadonlyMap<string, EnemyClass>;
  /** 地図ごとの、出す印。 */
  readonly maps: ReadonlyMap<string, SourceEnemies>;
}

/**
 * 敵の印を、地図の全部をまとめて読む。
 * - 種類の区分は、全部の地図の印から読む（区分の付いた印が、ほかの地図にしか無い種類がある）。公式の区分が無ければ、`approved`（管理者が
 *   承認した、追加の分類）を見る。どちらも無ければ、出す。隠すのは、普通とボス。
 * - 公式の名前が、承認したときと違う種類には、追加の分類を使わない（番号が、ほかの敵に付け替わったのなら、精鋭を隠しかねない。DK-0117）。
 * - `forget`：`past` で分けない（`dropped` に、どれかを返すだけ）。
 * - `past`：種類 → さいごに見た、公式の区分。どの印にも、区分が付いていない種類は、これのまま扱う（ボスの種類は、どれも印が1つで、公式がそれを
 *   置き直すだけで、外れうる。人が決めるまで、隠していたものを、出さない）。
 */
export function readEnemies(lists: ReadonlyMap<string, { readonly data: unknown; readonly floors: ReadonlySet<string> }>, how: EnemyClasses, approved: ApprovedKinds['kinds'], past: ReadonlyMap<string, EnemyClass>, forget = false): EnemiesRead {
  const read = [...lists].map(([map, { data, floors }]) => ({ map, floors, points: parse(pointsSchema, data, '敵の印の一覧') }));
  const seen = new Map<string, Set<EnemyClass>>();
  for (const { points } of read) {
    for (const { label_id, ext_attrs_map } of points.point_list) {
      const said = how.of.get(ext_attrs_map[how.field] ?? -1);
      if (said !== undefined) seen.set(String(label_id), (seen.get(String(label_id)) ?? new Set()).add(said));
    }
  }
  const official = new Map([...seen].map(([kind, said]) => [kind, (['elite', 'boss', 'normal'] as const).find((one) => said.has(one)) as EnemyClass] as const));
  const found = new Map<string, { name: string; url: string | null; marks: Map<string, number> }>();
  for (const { map, points } of read) {
    const labels = new Map(points.label_list.map((label) => [label.id, label]));
    for (const { label_id } of points.point_list) {
      const label = labels.get(label_id);
      const icon = label?.icon ?? '';
      const kind = found.get(String(label_id)) ?? { name: '', url: null, marks: new Map<string, number>() };
      kind.name ||= label?.name ?? '';
      kind.url ??= isPictureUrl(icon) ? icon : null;
      kind.marks.set(map, (kind.marks.get(map) ?? 0) + 1);
      found.set(String(label_id), kind);
    }
  }
  const all: EnemiesRead['kinds'] = new Map([...found].toSorted(([a], [b]) => Number(a) - Number(b)));
  const extra = new Map(Object.entries(approved).flatMap(([kind, one]) => (all.get(kind)?.name === one.name ? [[kind, one.class] as const] : [])));
  const dropped = new Map([...past].filter(([kind]) => all.has(kind) && !official.has(kind) && !extra.has(kind)));
  const classes = new Map([...(forget ? [] : dropped), ...extra, ...official]);
  if (![...official.values()].includes('elite') || ![...official.values()].includes('normal')) throw new PartError('敵の印に、区分が付いていない');
  const maps = read.map(({ map, floors, points }) => {
    const labels = new Map(points.label_list.map((label) => [label.id, label]));
    const kinds = Map.groupBy(points.point_list, (point) => point.label_id);
    const shown = [...kinds].filter(([kind]) => !hides(classes.get(String(kind)))).toSorted(([a], [b]) => a - b);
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
  // はじめの回は、前の版と比べられないので、ここで見る（今の公式では、76 種類のうち、名前の無いものが1つだけ）。
  const kinds = [...new Map(maps.flatMap(([, some]) => some.map((kind) => [kind.id, kind] as const))).values()];
  const bare = kinds.filter((kind) => kind.name === '' || kind.url === null).length;
  if (!within(bare, kinds.length, 0.5, 2)) throw new PartError(`名前か絵の無い敵の種類が、多すぎる（${kinds.length} のうち ${bare}）`);
  return { kinds: all, official, dropped, classes, maps: new Map(maps) };
}

// ---- 前の版との比べ
//
// 境目の訳（DK-0114）：公式の、10 週の変わり方は、ワープで 0 件、敵の印で 0.04%（12,610 のうち 5）。階と、名前・絵・枠は、13 日で 0 件。
// その何十倍も変わるのは、ゲームの更新でなく、取得元の不調か、形の変わり。1つ2つの直しは、通す。

/** `all` のうち、`share` までか、`few` 個までなら、よい。ただし、全部なら、数が少なくても、よくない（ものが少ない地図で、1つも残らないのを、通さない）。 */
const within = (count: number, all: number, share: number, few: number): boolean => count <= Math.max(Math.min(few, all - 1), all * share);
/** 同じ番号のワープが、これより離れたら、「動いた」（ゲームの座標）。 */
const MOVED = 50;

/** もの（番号か、場所）ごとの、欄の値。無い（空）か、ふつうの値（地上）なら、null。 */
type Rows = ReadonlyMap<string, readonly (string | null)[]>;

/**
 * 前と今の両方にあるものの、欄を比べる。どれかの欄の値が、多く消えたか、多く変わっていれば、`PartError`。
 * 番号と場所がそのままでも、名前や絵だけが、全部空になる・ほかの言葉になることがある。
 */
function compareFields(what: string, fields: readonly string[], before: Rows, after: Rows): void {
  const both = [...before].flatMap(([key, was]) => {
    const is = after.get(key);
    return is === undefined ? [] : [{ was, is }];
  });
  for (const [i, field] of fields.entries()) {
    const had = both.filter(({ was }) => was[i] !== null);
    const lost = had.filter(({ is }) => is[i] === null).length;
    const changed = had.filter(({ was, is }) => is[i] !== null && is[i] !== was[i]).length;
    if (!within(lost, had.length, 0.05, 2)) throw new PartError(`${what}の${field}が、消えすぎている（${had.length} のうち ${lost}）`);
    if (!within(changed, had.length, 0.3, 2)) throw new PartError(`${what}の${field}が、変わりすぎている（${had.length} のうち ${changed}）`);
  }
}

/** 番号 → 直した絵の道（道に、中身の印が入っているので、同じ絵なら、同じ道）。 */
export type Drawn = ReadonlyMap<string, string | null>;
/** 前と今の両方にあるものの、絵を比べる。ほかの絵に、まとめて入れ替わっていれば、`PartError`。 */
export const compareDrawn = (what: string, before: Drawn, after: Drawn): void => {
  const rows = (drawn: Drawn): Rows => new Map([...drawn].map(([key, path]) => [key, [path]]));
  compareFields(what, ['絵'], rows(before), rows(after));
};

/** 今もある階だけ。消えた階を指していたものは、階が「消えた」と数えない（階そのものの消えすぎは、`compareFloors` が見る）。 */
const still = (floor: string | null | undefined, floors: ReadonlySet<string> | undefined): string | null => (floor != null && floors?.has(floor) === true ? floor : null);

/** ワープの、消えたもの・動いたもの（番号）。多すぎれば、`PartError`。`floors` は、今ある階。 */
export function compareWarps(before: Pick<MapWarps, 'warps'>, after: Pick<MapWarps, 'warps'>, floors: ReadonlySet<string>): { readonly lost: readonly string[]; readonly moved: readonly string[] } {
  const now = new Map(after.warps.map((warp) => [warp.id, warp]));
  const lost = before.warps.filter((warp) => !now.has(warp.id)).map((warp) => warp.id);
  const moved = before.warps.filter((warp) => { const to = now.get(warp.id); return to !== undefined && Math.hypot(to.x - warp.x, to.y - warp.y) > MOVED; }).map((warp) => warp.id);
  const all = before.warps.length;
  if (!within(lost.length, all, 0.03, 2)) throw new PartError(`前にあったワープが、消えすぎている（${all} のうち ${lost.length}）`);
  if (!within(moved.length, all, 0.03, 2)) throw new PartError(`前にあったワープが、動きすぎている（${all} のうち ${moved.length}）`);
  if (after.warps.length > all * 2 + 20) throw new PartError(`ワープが、増えすぎている（${all} → ${after.warps.length}）`);
  // 像と秘境は、ワープポイントより、ずっと少ないので、種類ごとに見る。
  const labels = [...WARP_LABELS.values()];
  const rows = ({ warps }: Pick<MapWarps, 'warps'>): Rows => new Map(warps.map(({ id: warp, kind, x, y, depth, floor, place: name }) => [warp, [`${x} ${y}`, depth === 'surface' ? null : depth, still(floor, floors), name, ...labels.map((label) => (label.kind === kind ? 'ある' : null))]]));
  // 場所は、少し動いただけでも、数える（座標の決め方が少し変わると、`MOVED` より近くへ、全部が動く）。
  compareFields('ワープ', ['場所', '深さ', '階', '地名', ...labels.map((label) => label.name)], rows(before), rows(after));
  return { lost, moved };
}

/** 階の、消えたもの（番号）。多すぎれば、`PartError`。 */
export function compareFloors(before: MapFloors, after: SourceFloors): readonly string[] {
  const now = new Set(after.flatMap((group) => group.floors.map((floor) => floor.id)));
  const all = before.groups.flatMap((group) => group.floors.map((floor) => floor.id as string));
  const lost = all.filter((floor) => !now.has(floor));
  if (!within(lost.length, all.length, 0.05, 2)) throw new PartError(`前にあった階が、消えすぎている（${all.length} のうち ${lost.length}）`);
  // 枠の無い階は、絵も無い（readFloors）ので、絵が消えたことも、枠で分かる。
  const rows = (groups: readonly { readonly id: string; readonly floors: readonly { readonly id: string; readonly name: string; readonly short: string; readonly box: readonly number[] | null }[] }[]): Rows =>
    new Map(groups.flatMap((group) => group.floors.map(({ id: floor, name, short, box }) => [floor, [name || null, short || null, box?.join(' ') ?? null, group.id]] as const)));
  compareFields('階', ['名前', '短い名前', '枠', 'まとまり'], rows(before.groups), rows(after));
  return lost;
}

/** 前の版（`picture`）と、今の公式（`url`）の、どちらも。 */
type Kinds = readonly { readonly id: string; readonly name: string; readonly picture?: string | null; readonly url?: string | null; readonly marks: MapEnemies['kinds'][number]['marks'] }[];
const marksIn = (kinds: Kinds): number => kinds.reduce((count, { marks }) => count + marks.length, 0);

/** 前の版の敵の印（地図 → 中身）と、前の回までに見た、公式の区分（種類 → さいごに付いていた区分）。隠している種類は、配るデータに無い。 */
export interface EnemiesBefore {
  readonly maps: ReadonlyMap<string, MapEnemies>;
  readonly official: ReadonlyMap<string, EnemyClass>;
  /** 前の版のあとで、管理者が、追加の分類を替えた種類（外した・付けた・取り消した）。人が決めた変わりは、多くても、おかしくない。 */
  readonly decided: ReadonlySet<string>;
}

/** 敵の印の、前の版からの減り（地図ごとの、前にあった数と、消えた数）。おかしければ、`PartError`。`floors` は、地図ごとの、今ある階。 */
export function compareEnemies(before: EnemiesBefore, { official, classes, maps }: EnemiesRead, floors: ReadonlyMap<string, ReadonlySet<string>>): readonly { readonly map: string; readonly all: number; readonly lost: number }[] {
  const past = [...before.maps.values()].flatMap(({ kinds }) => kinds);
  const elites = new Set(past.filter((kind) => kind.elite).map((kind) => kind.id));
  // 管理者が、ほかの区分に決めたものは、数えない。
  const turned = [...elites].filter((kind) => !before.decided.has(kind) && classes.get(kind) !== 'elite' && (official.has(kind) || !classes.has(kind)));
  if (!within(turned.length, elites.size, 0.1, 1)) throw new PartError(`精鋭の種類が、外れすぎている（${elites.size} のうち ${turned.length}）`);
  // 普通だった種類の、印の1つに、精鋭の区分が付くと、隠していた印が、何百と出てくる。
  const back = [...maps.values()].flat().filter((kind) => official.has(kind.id) && hides(before.official.get(kind.id)));
  if (marksIn(back) > 5) throw new PartError(`前は出さなかった敵の印が、出てくる（種類 ${[...new Set(back.map((kind) => kind.id))].join('・')} の ${marksIn(back)}）`);
  // 逆に、ふつうの区分が、どの印にも付くと、区分の分からない種類が、全部消える。
  const hidden = past.filter((kind) => hides(official.get(kind.id)));
  if (!within(marksIn(hidden), marksIn(past), 0.1, 5)) throw new PartError(`前に出した敵の印が、区分で隠れすぎている（${marksIn(past)} のうち ${marksIn(hidden)}）`);

  const spots = (kinds: Kinds): string[] => kinds.flatMap(({ marks }) => marks.map(([x, y]) => `${x},${y}`));
  let [all, now] = [0, 0];
  const fallen: { map: string; all: number; lost: number }[] = [];
  for (const [map, { kinds }] of before.maps) {
    // 区分が付いて、出さなくなった種類は、消えたと数えない。
    const was = kinds.filter((kind) => !hides(classes.get(kind.id)));
    const is = maps.get(map) ?? [];
    const here = new Set(spots(is));
    const lost = spots(was).filter((spot) => !here.has(spot)).length;
    if (!within(lost, marksIn(was), 0.05, 5)) throw new PartError(`前にあった敵の印が、消えすぎている（地図 ${map} の ${marksIn(was)} のうち ${lost}）`);
    fallen.push({ map, all: marksIn(was), lost });
    all += marksIn(was);
    // 管理者が、また出すことにした種類は、増えたと数えない（1度に、数千、戻ることがある）。
    now += marksIn(is.filter((kind) => !before.decided.has(kind.id)));
    const places = (some: Kinds): Rows => new Map(some.flatMap(({ marks }) => marks.map(([x, y, depth, floor]) => [`${x},${y}`, [depth ? String(depth) : null, still(floor, floors.get(map))]] as const)));
    compareFields(`敵の印（地図 ${map}）`, ['深さ', '階'], places(was), places(is));
  }
  if (now > all * 2 + 500) throw new PartError(`敵の印が、増えすぎている（${all} → ${now}）`);
  const looks = (kinds: Kinds): Rows => new Map(kinds.map(({ id: kind, name, picture, url }) => [kind, [name || null, (picture ?? url ?? null) === null ? null : 'ある']]));
  compareFields('敵の種類', ['名前', '絵'], looks(past), looks([...maps.values()].flat()));
  return fallen;
}
