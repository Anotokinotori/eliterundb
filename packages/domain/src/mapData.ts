// 地図のデータの形と、座標の決まり（DK-0110〜DK-0112。TIME-DEC-0019・0020・0025@r2・0027）。
//
// 地図の絵とデータは、サイトとは別の置き場所（apps/mapdata の Worker）から配る。作る道具・画面が、ここの同じ形を使う。
// - 入口は、地図の一覧（`MAP_INDEX_PATH`）の1つだけ。ほかのファイルの場所は、全部、一覧から分かる。ほかのファイルは、名前に中身の印が
//   入っていて、同じ名前の中身は、変わらない。
// - 形を変えるとき（欄を足すだけなら、前の画面は、読み飛ばす）は、一覧の名前も替えて、並べる（前の画面を開いたままの人にも、出続ける）。
// - 座標は、ゲームの座標（map.ts）。地図の絵の、段 0 の画素の数え方にするには、組ごとの原点を足す（`mapPixelOf`）。
import { z } from 'zod';
import { floorIdSchema, mapIdSchema, warpPointIdSchema } from './map.ts';
import { labelSchema } from './text.ts';

/** 地図の一覧の、置き場所の中の道。 */
export const MAP_INDEX_PATH = '/maps.json';
/** タイル1枚の、縦と横（画素）。 */
export const MAP_TILE_SIDE = 256;

const HASH = '[0-9a-f]{16}';
const fileSchema = (folder: string, extension: string) => z.string().regex(new RegExp(`^/${folder}/(?:\\d{1,9}-)?${HASH}\\.${extension}$`));
const pictureSchema = fileSchema('pictures', 'webp');

/**
 * 1つの地図の、名前の長さ（字）・座標（ゲームの座標。原点も）・数の上限（DK-0122）。越えたものは、形が違うものとして、読まない。
 * 今の7つの地図では、いちばん多い地図で、マス 24,552（全部の段で）・階 312・ワープ 822・敵の種類 74・敵の印 4,994。作る道具（apps/mapdata/src/read.ts）も、同じ数を使う。
 */
export const MAP_LIMITS = { mapName: 40, name: 80, shortName: 20, spot: 200_000, cells: 80_000, floors: 2_000, warps: 5_000, kinds: 1_000, marks: 50_000 } as const;
/** 一覧に入る地図の数の上限（今は 7）。 */
const MAPS_MAX = 50;

const spotSchema = z.number().min(-MAP_LIMITS.spot).max(MAP_LIMITS.spot);
const pairSchema = z.tuple([spotSchema, spotSchema]);
const nameSchema = labelSchema(MAP_LIMITS.name);
/** 公式の番号（まとまりと、敵の種類）。 */
const numberSchema = z.string().regex(/^\d{1,20}$/);
const total = <T>(items: readonly T[], countOf: (item: T) => number): number => items.reduce((sum, item) => sum + countOf(item), 0);

/** タイルの無いマス（地図の外。何も描かない）と、画像のあるマスの字。ほかの字は、1色のマス（`colors` の何番め）。 */
export const MAP_CELL = { nothing: ' ', picture: '.' } as const;
/** 1色のマスの字。`colors` の、同じ順の色を塗る。 */
export const MAP_COLOR_CELLS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** 段ごとの、マスの列と行の数。 */
const gridOf = (size: readonly [number, number], zoom: number): readonly [number, number] => [Math.ceil((size[0] * 2 ** zoom) / MAP_TILE_SIDE), Math.ceil((size[1] * 2 ** zoom) / MAP_TILE_SIDE)];

/**
 * 地図1枚の、タイルの組。
 * - `set`：組の名前（中身の印が入る）。
 * - `origin`：ゲームの座標に足すと、段 0 の画素になる数。`size`：段 0 の、全体の大きさ（画素）。どちらも、組が変わると、変わる。
 * - `zooms`：段の、はじめと終わり。段 0 は、ゲームの座標の1が、1画素。1つ下がるごとに、半分の大きさ。
 * - `cells`：段ごと（はじめの段から）の、マスの字を、左上から右へ、上から下へ並べたもの。
 */
export const mapTilesSchema = z
  .object({
    set: z.string().regex(new RegExp(`^\\d{1,9}-${HASH}$`)),
    origin: pairSchema,
    size: z.tuple([z.int().min(1).max(200_000), z.int().min(1).max(200_000)]),
    zooms: z.tuple([z.int().min(-8).max(4), z.int().min(-8).max(4)]).refine(([from, to]) => from <= to),
    colors: z.array(z.string().regex(/^#[0-9a-f]{6}$/)).max(MAP_COLOR_CELLS.length),
    cells: z.array(z.string()),
  })
  .refine(({ cells }) => total(cells, (row) => row.length) <= MAP_LIMITS.cells)
  .refine(({ size, zooms: [from, to], colors, cells }) => {
    const known = new Set<string>([...Object.values(MAP_CELL), ...MAP_COLOR_CELLS.slice(0, colors.length).split('')]);
    return cells.length === to - from + 1 && cells.every((row, i) => {
      const [columns, rows] = gridOf(size, from + i);
      return row.length === columns * rows && [...new Set(row)].every((cell) => known.has(cell));
    });
  });
export type MapTiles = z.infer<typeof mapTilesSchema>;

/** 地図1枚。`name` は、公式の日本語の名前。`enemies` は、敵の印をまだ1度も組めていなければ null（地図は、それだけで出す。TIME-DEC-0023）。 */
export const mapEntrySchema = z.object({
  id: mapIdSchema,
  name: labelSchema(MAP_LIMITS.mapName),
  tiles: mapTilesSchema,
  floors: fileSchema('floors', 'json'),
  warps: fileSchema('warps', 'json'),
  enemies: fileSchema('enemies', 'json').nullable(),
});
export type MapEntry = z.infer<typeof mapEntrySchema>;

/** 地図の一覧。並びは、公式の並び。 */
export const mapIndexSchema = z.object({ maps: z.array(mapEntrySchema).min(1).max(MAPS_MAX) });
export type MapIndex = z.infer<typeof mapIndexSchema>;

/**
 * 階（地下など）。1つの場所の階を、まとまり（`groups`）にする。選べる階は、まとまりの中の1つ（TIME-DEC-0027）。
 * - `name`・`short`：公式の名前と、短い名前（無ければ、空の文字）。
 * - `picture`・`box`：地形の絵と、それを置く所（ゲームの座標の、左・上・右・下）。絵の無い階は、どちらも null。
 */
export const mapFloorsSchema = z.object({
  groups: z
    .array(
      z.object({
        id: numberSchema,
        floors: z.array(z.object({ id: floorIdSchema, name: nameSchema.or(z.literal('')), short: labelSchema(MAP_LIMITS.shortName).or(z.literal('')), picture: pictureSchema.nullable(), box: z.tuple([spotSchema, spotSchema, spotSchema, spotSchema]).nullable() })).min(1),
      }),
    )
    .refine((groups) => total(groups, ({ floors }) => floors.length) <= MAP_LIMITS.floors),
});
export type MapFloors = z.infer<typeof mapFloorsSchema>;

/** 地点の、深さの印（公式の地図が、印に添えるもの）。地上・地下・水中・水の中の洞窟。 */
export const MAP_DEPTHS = ['surface', 'underground', 'underwater', 'cave'] as const;
const depthSchema = z.enum(MAP_DEPTHS);
export type MapDepth = (typeof MAP_DEPTHS)[number];

/** ワープできる地点の種類：ワープポイント・七天神像・秘境。どれを出すかは、使う画面が決める。 */
export const MAP_WARP_KINDS = ['waypoint', 'statue', 'domain'] as const;
export type MapWarpKind = (typeof MAP_WARP_KINDS)[number];

/**
 * ワープできる地点。
 * - `floor`：属する階（無い・どの階か分からなければ null）。
 * - `place`：公式の地名のうち、この地点を含む、いちばん狭いもの（無ければ null）。公式の地図は、地点ごとの名前を持たない。
 * - `pictures`：種類ごとの絵（取れていなければ null）。この欄が無かったころのデータも、読む。
 */
export const mapWarpsSchema = z.object({
  pictures: z.object({ waypoint: pictureSchema.nullable(), statue: pictureSchema.nullable(), domain: pictureSchema.nullable() } satisfies Record<MapWarpKind, unknown>).optional(),
  warps: z.array(z.object({ id: warpPointIdSchema, kind: z.enum(MAP_WARP_KINDS), x: spotSchema, y: spotSchema, depth: depthSchema, floor: floorIdSchema.nullable(), place: nameSchema.nullable() })).max(MAP_LIMITS.warps),
});
export type MapWarps = z.infer<typeof mapWarpsSchema>;
export type MapWarp = MapWarps['warps'][number];

/**
 * 公式の地図の、敵の印（見るための参考。TIME-DEC-0025@r2）。普通とボスの種類は、入っていない。
 * - `elite`：精鋭の種類なら true。false は、区分の分からない種類。
 * - `name`：公式の日本語の名前（付いていなければ、空の文字）。`picture`：種類の絵（取れていなければ null）。
 * - `marks`：場所。`[x, y]`か、地上でなければ `[x, y, 深さの番号, 階の名前か null]`。
 */
export const mapEnemiesSchema = z.object({
  kinds: z
    .array(
      z.object({
        id: numberSchema,
        name: nameSchema.or(z.literal('')),
        elite: z.boolean(),
        picture: pictureSchema.nullable(),
        marks: z.array(z.union([pairSchema, z.tuple([spotSchema, spotSchema, z.int().min(0).max(MAP_DEPTHS.length - 1), floorIdSchema.nullable()])])),
      }),
    )
    .max(MAP_LIMITS.kinds)
    .refine((kinds) => total(kinds, ({ marks }) => marks.length) <= MAP_LIMITS.marks),
});
export type MapEnemies = z.infer<typeof mapEnemiesSchema>;

/** 段ごとの、マスの列と行の数。無い段なら、null。 */
export const mapGridOf = ({ size, zooms: [from, to] }: Pick<MapTiles, 'size' | 'zooms'>, zoom: number): readonly [number, number] | null => (Number.isInteger(zoom) && zoom >= from && zoom <= to ? gridOf(size, zoom) : null);

/** タイル1枚の、置き場所の中の道。 */
export const mapTilePath = (set: string, zoom: number, x: number, y: number): string => `/tiles/${set}/${zoom}/${x}_${y}.webp`;

/** マス1つ：画像（置き場所の中の道）・塗る色・何も描かない（地図の外・無い段・範囲の外）。 */
export type MapCell = { readonly kind: 'picture'; readonly path: string } | { readonly kind: 'color'; readonly color: string } | null;

/** 段 `zoom` の、左から `x`・上から `y` 番め（0 から）のマス。 */
export function mapCellAt(tiles: MapTiles, zoom: number, x: number, y: number): MapCell {
  const grid = mapGridOf(tiles, zoom);
  if (grid === null || !Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= grid[0] || y >= grid[1]) return null;
  const cell = tiles.cells[zoom - tiles.zooms[0]]?.[y * grid[0] + x];
  if (cell === undefined || cell === MAP_CELL.nothing) return null;
  if (cell === MAP_CELL.picture) return { kind: 'picture', path: mapTilePath(tiles.set, zoom, x, y) };
  const color = tiles.colors[MAP_COLOR_CELLS.indexOf(cell)];
  return color === undefined ? null : { kind: 'color', color };
}

interface Spot {
  readonly x: number;
  readonly y: number;
}

/** ゲームの座標から、地図の絵の、段 0 の画素（左上が 0, 0）。段 z の画素は、これに 2 の z 乗を掛けたもの。 */
export const mapPixelOf = ({ origin }: Pick<MapTiles, 'origin'>, { x, y }: Spot): Spot => ({ x: x + origin[0], y: y + origin[1] });

/** 地図の絵の、段 0 の画素から、ゲームの座標。 */
export const mapSpotOf = ({ origin }: Pick<MapTiles, 'origin'>, { x, y }: Spot): Spot => ({ x: x - origin[0], y: y - origin[1] });
