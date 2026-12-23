// 地図の上の場所の指し方（DK-0035。TIME-DEC-0020・0027）。
//
// 地図・階・ワープポイントの名前は、地図のデータ（自前で配るもの。mapData.ts）が付ける。ここでは、名前の中身を読まない
// （中身は、公式の地図の番号。DK-0110）。座標は、ゲームの座標（平面の2つの数。x は東へ、y は南へ増える）。地図の絵の版が
// 変わっても、同じ場所は、同じ数。絵に重ねるときの原点は、絵の側が持つ（mapData.ts の `mapPixelOf`）。
import { z } from 'zod';

/** 地図のデータが付けた名前（地図・階・ワープポイント）。 */
const mapDataNameSchema = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

/** 地図の名前。 */
export const mapIdSchema = mapDataNameSchema.brand<'MapId'>();
export type MapId = z.infer<typeof mapIdSchema>;

/** 階の名前。 */
export const floorIdSchema = mapDataNameSchema.brand<'FloorId'>();
export type FloorId = z.infer<typeof floorIdSchema>;

/** ワープポイントの名前（地図に実在する地点）。 */
export const warpPointIdSchema = mapDataNameSchema.brand<'WarpPointId'>();
export type WarpPointId = z.infer<typeof warpPointIdSchema>;

const coordinateSchema = z.number().min(-10_000_000).max(10_000_000);

/** 地図の上の場所。`floor` は、階のある所だけ（無い所は null）。 */
export const mapPositionSchema = z.strictObject({
  map: mapIdSchema,
  floor: floorIdSchema.nullable(),
  x: coordinateSchema,
  y: coordinateSchema,
});
export type MapPosition = z.infer<typeof mapPositionSchema>;
