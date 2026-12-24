// 公式の地図の、作り物（試験だけが使う）。小さな地図を、場所ごとの決まった色で描いて、本物と同じ形の、データとタイルを返す。
import sharp from 'sharp';

/** 登録した人の名前など、本物の答えに入っている、要らない欄の値。どこにも残らないことを、見る。 */
export const NOISE = 'someone-who-registered';

export interface FakePoint {
  readonly id: number;
  readonly label: number;
  readonly x: number;
  readonly y: number;
  readonly sign?: number;
  readonly floor?: number;
  /** 敵の区分の値（47 普通・48 精鋭・49 ボス）。 */
  readonly type?: number;
}
export interface FakeMap {
  name: string;
  parent: number;
  version: string;
  origin: [number, number];
  size: [number, number];
  zooms: [number, number];
  warps: FakePoint[];
  enemies: FakePoint[];
  /** 種類の名前を、差し替える。 */
  names: Record<number, string>;
  groups: { id: number; floors: { id: number; name: string; short: string; url: string; box: [number, number, number, number] }[] }[];
  anchors: { name: string; box: [number, number, number, number]; children: FakeMap['anchors'] }[];
  /** 絵を描く色（ゲームの座標 → 赤・緑・青・濃さ）。 */
  art: (x: number, y: number) => readonly [number, number, number, number];
}

export const SEA = [41, 104, 115, 255] as const;
/** 左が陸（8 ごとに、でたらめに見える明るさ）、右が海（1色）、いちばん下が、地図の外。 */
export const land = (x: number, y: number): readonly [number, number, number, number] => {
  if (y >= 400) return [0, 0, 0, 0];
  if (x >= 200) return SEA;
  const mix = Math.imul(Math.floor(x / 8) * 73_856_093 ^ Math.floor(y / 8) * 19_349_663, 0x9e3779b1) >>> 24;
  return [60 + mix / 2, 90 + mix / 3, 50 + mix / 4, 255];
};

export const versionOf = (n: number): string => n.toString(16).padStart(32, '0');
export const pictureUrl = (name: string): string => `https://act-upload.hoyoverse.com/map_manage/20261104/${name}.png`;

export function fakeMap(over: Partial<FakeMap> = {}): FakeMap {
  return {
    name: '試験の地図', parent: 1, version: versionOf(1), origin: [56, 112], size: [512, 512], zooms: [-1, 0], art: land,
    warps: [
      { id: 3, label: 3, x: 10.123_456, y: 20 }, { id: 12, label: 2, x: -20, y: 60, sign: 1, floor: 372 }, { id: 40, label: 154, x: 150, y: 150, sign: 2 }, { id: 41, label: 790, x: 0, y: 0 },
      ...Array.from({ length: 30 }, (_, i) => ({ id: 100 + i, label: 3, x: i * 5, y: 200 })),
    ],
    enemies: [
      ...Array.from({ length: 40 }, (_, i) => ({ id: 1000 + i, label: 149, x: i * 3, y: 100, ...(i < 5 ? { type: 48 } : {}) })),
      ...Array.from({ length: 6 }, (_, i) => ({ id: 1100 + i, label: 55, x: i, y: 120, ...(i < 3 ? { type: 47 } : {}) })),
      { id: 1200, label: 700, x: 5, y: 130, type: 49 },
      ...Array.from({ length: 4 }, (_, i) => ({ id: 1300 + i, label: 878, x: 7.26, y: 140 + i, sign: 1, floor: 372 })),
    ],
    names: {},
    groups: [{ id: 248, floors: [{ id: 372, name: '試験の駅_B1', short: 'B1', url: pictureUrl('floor-372'), box: [-10, -20, 40, 30] }, { id: 0, name: '', short: '', url: '', box: [0, 0, 0, 0] }, { id: 373, name: '試験の駅_B2', short: '', url: '', box: [0, 0, 0, 0] }] }],
    anchors: [{ name: '広い所', box: [-50, -100, 180, 300], children: [{ name: '狭い所', box: [0, 0, 50, 50], children: [] }] }],
    ...over,
  };
}

/** 種類 `label` の印から、区分を外したもの。 */
export const untagged = (points: readonly FakePoint[], label: number): FakePoint[] => points.map(({ type, ...point }) => (type === undefined || point.label === label ? point : { ...point, type }));

/** 1度描いたものを、覚えておく（同じ絵を、何度も描かない）。 */
const drawn = new Map<string, Promise<Buffer>>();
function once(name: string, draw: () => Promise<Buffer>): Promise<Buffer> {
  const made = drawn.get(name) ?? draw();
  drawn.set(name, made);
  return made;
}

/** 地図の全部を、段ごとに描いて、タイルに切る。`key`：描き方ごとの名前。 */
export function drawTile({ art, origin, size }: FakeMap, zoom: number, x: number, y: number, key: string): Promise<Buffer> {
  const [width, height] = size;
  const sheet = once(`${key}/${zoom}`, () => {
    const pixels = Buffer.alloc(width * height * 4);
    for (let py = 0; py < height; py++) for (let px = 0; px < width; px++) pixels.set(art(px - origin[0], py - origin[1]).map(Math.round), (py * width + px) * 4);
    return sharp(pixels, { raw: { width, height, channels: 4 } }).resize({ width: width * 2 ** zoom, height: height * 2 ** zoom, kernel: 'linear' }).raw().toBuffer();
  });
  return once(`${key}/${zoom}/${x}_${y}`, async () => sharp(await sheet, { raw: { width: width * 2 ** zoom, height: height * 2 ** zoom, channels: 4 } }).extract({ left: x * 256, top: y * 256, width: 256, height: 256 }).webp({ lossless: true }).toBuffer());
}

/** 絵（PNG）。真ん中に、四角を描く。 */
export const drawPicture = (width: number, height: number, shade = 200): Promise<Buffer> =>
  once(`picture ${width} ${height} ${shade}`, () =>
    sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: Math.ceil(width / 2), height: Math.ceil(height / 2), channels: 4, background: { r: shade, g: 120, b: 40, alpha: 1 } } }, gravity: 'centre' }])
      .png()
      .toBuffer(),
  );

const kindIcon = (label: number): string => `https://act-webstatic.hoyoverse.com/map_manage/20240726/kind-${label}.png`;
const KIND_NAMES: Record<number, string> = { 149: 'ヒルチャール試験', 55: '普通の試験', 700: 'ボスの試験', 878: '' };
/** 敵の種類の、公式の名前。 */
export const kindName = (label: number): string => KIND_NAMES[label] ?? `種類${label}`;
const WARP_NAMES: Record<number, string> = { 2: '七天神像', 3: 'ワープポイント', 154: '秘境', 790: 'メモリーコア' };

/** 公式の答え（道 → `data`）。 */
export function answerOf(maps: ReadonlyMap<string, FakeMap>, path: string, query: URLSearchParams): unknown {
  const id = query.get('map_id') ?? '';
  const map = maps.get(id);
  const label = query.get('label_ids');
  const points = (some: readonly FakePoint[], names: Record<number, string>) => ({
    point_list: some.map(({ id: point, label: kind, x, y, sign = 0, floor, type }) => ({ id: point, label_id: kind, x_pos: x, y_pos: y, author_name: NOISE, ctime: NOISE, display_state: 1, ext_attrs_map: type === undefined ? {} : { 2: type }, z_level: 0, icon_sign: sign, point_group: floor === undefined ? null : { group_id: 1, floor_id: floor } })),
    label_list: [...new Set(some.map((point) => point.label))].map((kind) => ({ id: kind, name: names[kind] ?? `種類${kind}`, icon: kindIcon(kind), tips: NOISE })),
  });
  const anchorOf = ({ name, box, children }: FakeMap['anchors'][number]): object => ({ id: '1', name, l_x: box[0], l_y: box[1], r_x: box[2], r_y: box[3], map_id: id, children: children.map(anchorOf) });
  switch (path) {
    case 'v1/map/list':
      return { all_map_list: [{ id: 1, name: 'root', parent_id: 0, children: [] }, { id: 3, name: 'for test', parent_id: 0, children: [] }, ...[...maps].map(([one, { parent }]) => ({ id: Number(one), name: '中文', parent_id: parent, children: [] }))] };
    case 'v2/map/label/tree':
      return { tree: [{ id: 1, ext_attr_list: null }, { id: 50, ext_attr_list: [{ id: 9, name: 'ほかの欄', children: [] }, { id: 2, name: '敵タイプ', children: [{ id: 47, name: '敵' }, { id: 48, name: '敵（精鋭）' }, { id: 49, name: '敵（BOSS）' }, { id: 0, name: '' }] }] }] };
    case 'v3/map/info':
      return map && { info: { id: Number(id), name: map.name, parent_id: map.parent, detail_v2: { total_size: map.size, padding: [0, 0], origin: map.origin, map_version: map.version, min_zoom: map.zooms[0], max_zoom: map.zooms[1], original_map_size: map.size } } };
    case 'v2/map/point_group':
      return map && { list: map.groups.map((group) => ({ id: group.id, map_id: Number(id), name: NOISE, floors: group.floors.map(({ id: floor, name, short, url, box }) => ({ id: floor, floor_name: name, floor_name_short: short, point_ids: [1], overlay: { url, l_x: box[0], l_y: box[1], r_x: box[2], r_y: box[3], width: Math.abs(box[2] - box[0]) * 2, height: Math.abs(box[3] - box[1]) * 2 } })) })) };
    case 'v3/map/point/list':
      return map && points(label === '1' ? map.warps : map.enemies, label === '1' ? WARP_NAMES : { ...KIND_NAMES, ...map.names });
    case 'v1/map/map_anchor/list':
      return map && { list: map.anchors.map(anchorOf) };
    default:
      return undefined;
  }
}

/** 公式の、ふつうの答え（タイル・絵・データ）。タイルは、今の版のものだけがある。 */
export async function officialAnswer(maps: ReadonlyMap<string, FakeMap>, at: URL): Promise<Response> {
  const body = (data: Uint8Array): Uint8Array<ArrayBuffer> => new Uint8Array(data);
  const tile = /^\/map_manage\/map\/(\d+)\/([0-9a-f]+)\/(\d+)_(\d+)_([NP])(\d)\.webp$/.exec(at.pathname);
  if (tile !== null) {
    const [, id = '', version, x, y, sign, zoom] = tile;
    const map = maps.get(id);
    return map !== undefined && map.version === version ? new Response(body(await drawTile(map, sign === 'N' ? -Number(zoom) : Number(zoom), Number(x), Number(y), `${id}-${version}-${map.origin.join()}`))) : new Response(null, { status: 404 });
  }
  const shade = Number(/(\d+)\.png$/.exec(at.pathname)?.[1] ?? 0) % 200;
  if (at.pathname.endsWith('.png')) return new Response(body(at.pathname.includes('floor') ? await drawPicture(at.pathname.includes('wide') ? 120 : 100, 100, shade) : await drawPicture(200, 200, shade)));
  const data = answerOf(maps, at.pathname.replace('/common/map_user/ys_obc/', ''), at.searchParams);
  return data === undefined ? Response.json({ retcode: -1, message: 'error', data: null }) : Response.json({ retcode: 0, message: 'OK', data });
}
