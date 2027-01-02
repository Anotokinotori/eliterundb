// 地図のデータの置き場所に載せるもの（dist）を作る（DK-0113・DK-0114）。載せるのは、別の段（ここでは、Cloudflare に触らない）。
//
// 1. サイトに、敵の種類の、追加の分類を聞く（`GET /api/map/kinds`）。地図の配信を止めている・休んでいるなら、何もしない。
// 2. 今の置き場所の、一覧（`/maps.json`）と、道具の記録（`/make.json`）を読む。
// 3. 公式の地図から、部品ごとに作る：`tiles-<地図>`・`floors-<地図>`・`warps-<地図>`・`enemies`（全部の地図を、まとめて）。
//    確かめに通らなければ、その部品だけ、前のまま。タイルは、公式の版が同じなら、取りに行かない。
//    - 公式に増えた地図は、タイル・階・ワープがそろったら、足す（そろわなければ、次の回）。公式から消えた地図は、前のまま残して、知らせる。
// 4. 今の一覧と同じなら（道具の記録の、作り方の番号・設定・公式の版も）、載せ直さない（`republish` か、名指しで取り直したときのほか）。
//    載せ直すなら、一覧が指すものの全部と、前の一覧が指すもの（前の一覧を開いたままの画面のため）を、そろえる。
//    前からあるものは、今の置き場所から運ぶ。名前に入っている中身の印で、1つずつ確かめる。
// 5. 終わりに、もう1度、サイトと置き場所に聞く（長くかかるので、そのあいだに、止められた・分類が変わった・ほかで載せた、なら、載せない）。
import { type ApprovedKinds, approvedKindsSchema, ENEMY_CLASSES, type EnemyClass, MAP_INDEX_PATH, type MapEnemies, mapEnemiesSchema, type MapEntry, type MapFloors, mapFloorsSchema, type MapIndex, mapIndexSchema, MAP_WARP_KINDS, type MapTiles, type MapWarpKind, mapWarpsSchema } from '@eliterundb/domain';
import { readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { kindNotices } from './kinds.ts';
import { bytesWithin, clearWork, eachOf, type Get, MixedError, openOfficial, PartError, putFile, type Sleep, tileUrl } from './official.ts';
import { compareDrawn, compareEnemies, compareFloors, compareWarps, type Drawn, POINT_LABELS, readEnemies, readEnemyClasses, readFloors, readMaps, readSheet, readWarps, type Sheet, type SourceWarps } from './read.ts';
import { shrinkFloor, shrinkKind } from './shrink.ts';
import { buildTiles, compareTiles, hashOf, readTile, setNameOf, tilesOf } from './tiles.ts';

/** 作り方の番号。画像の直し方（形・圧縮・大きさ）か、欄を変えたら、上げる（全部を、取り直して、作り直す）。階・ワープ・敵の印のデータは、毎回、作り直すので、そこに欄を足すだけなら、上げない。 */
const FORM = 1;
/** 無料の Workers の、1つの版に入るファイルの数（2万）より、少し手前。 */
const FILES_MAX = 19_000;
/** 置き場所から運ぶときの、同時の数。 */
const CARRY_AT_ONCE = 8;
/** サイトと置き場所への、1回の時間の上限と、試し直すまでの間。 */
const [ANSWER_WAIT_MS, AGAIN_MS] = [30_000, 3_000];

const RECORD = '/make.json';
/** 作る所に、あってよいもの（書きかけも）。ほかのものがあれば、始めない（まちがった場所を指されて、そこのものを消さない）。 */
const OURS = /^\/(?:_headers|maps\.json|make\.json|tiles\/\d+-[0-9a-f]{16}\/-?\d+\/\d+_\d+\.webp|(?:floors|warps|enemies)\/\d+-[0-9a-f]{16}\.json|pictures\/[0-9a-f]{16}\.webp)(?:\.part)?$/;

/**
 * 道具だけが読む、記録。`tiles`：地図 → 今の組のもと（公式の版と、大きさ・原点）。`pictures`：公式の場所 → 直した絵の道。
 * `classes`：敵の種類 → さいごに見た、公式の区分（隠している種類は、配るデータに無い）。`lapsed`：そのうち、今の公式に、
 * 種類はあって、区分が無いもの（前の区分のまま扱う。管理者が見くらべる画面が、読む）。
 * `extra`：今の印に使った、追加の分類。`noticed`：もう知らせたことの、鍵（kinds.ts）。`before`：1つ前の一覧。
 * `lapsed`・`extra`・`noticed` は、無くても・読めなくても、ほかの欄を使う（それだけのために、全部を取り直さない）。
 */
const recordSchema = z.object({ form: z.int(), config: z.string(), tiles: z.record(z.string(), z.string()), pictures: z.record(z.string(), z.string()), classes: z.record(z.string(), z.enum(ENEMY_CLASSES)), lapsed: z.array(z.string()).catch([]), extra: approvedKindsSchema.catch({ at: null, kinds: {} }), noticed: z.array(z.string()).nullable().catch(null), before: mapIndexSchema.nullable() });
type MakeRecord = z.infer<typeof recordSchema>;

export interface MakeOptions {
  /** 止めているかと、承認した分を聞く、サイトの出どころ。 */
  readonly site: string;
  /** 置き場所の出どころ（neighbor.ts の `neighborOriginOf`）。 */
  readonly store: string;
  /** 置き場所に、まだ何も無い、はじめの回か。名乗らずに、一覧が無ければ、投げる（配信を切ってある所へ、載せ直さない）。 */
  readonly first: boolean;
  /** 公式から取り直す部品の、名前。前のものと比べる確かめも、しない（人が、公式の地図を見て、合っていると分かったとき）。 */
  readonly again: readonly string[];
  /** 中身が、置き場所と同じでも、載せ直す（載せたものが、置き場所でそろったかを、もう1度見るとき）。ほかは、何も変えない。 */
  readonly republish: boolean;
  /** 作る所（dist）と、公式から取った画像を置いておく所。 */
  readonly out: string;
  readonly work: string;
  /** 応答のヘッダー（_headers）と、Worker の設定（wrangler.jsonc）の、中身。 */
  readonly headers: string;
  readonly config: string;
  readonly get: Get;
  readonly sleep: Sleep;
  readonly say: (line: string) => void;
  /** ファイルの数の上限（試験が、小さくする）。 */
  readonly filesMax?: number;
}

export interface Made {
  /** `stopped`：配信を止めているので、何もしなかった。`same`：載せ直すものが、無い。`changed`：載せ直す。 */
  readonly state: 'stopped' | 'same' | 'changed';
  /** 中身が変わった部品の名前。 */
  readonly made: readonly string[];
  /** 公式に増えて、足した地図（はじめて載せる回は、空）・公式から消えた地図（前のまま、残してある）。 */
  readonly added: readonly string[];
  readonly gone: readonly string[];
  /** 作れなくて、前のままにした部品と、訳。 */
  readonly failed: readonly string[];
  /** 公式の区分が外れて、前の区分のまま扱っている、敵の種類（番号）。人が、追加の分類か、取り直しで、決めるまで続く。 */
  readonly dropped: readonly string[];
  /** 敵の種類について、今の版で、はじめて分かったこと（kinds.ts の `kindNotices`）。はじめて載せる回は、空。 */
  readonly told: readonly string[];
}

const text = (value: unknown): string => `${JSON.stringify(value)}\n`;
const bytesOf = (value: string): Uint8Array => new TextEncoder().encode(value);
/** 読めなければ、null。 */
const jsonOf = (data: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    return null;
  }
};
/**
 * 置き場所の一覧（どれも、`{` で始まる）らしい答えか。作ったばかりの Worker は、どの道にも、ひな形の文を 200 で返すので、はじめて載せる回
 * （`--first`）だけ、これで「まだ何も無い」と見分ける。壊れた一覧は、`{` で始まるので、はじめて、と名乗っても、止まる。
 */
const isOurs = (data: Uint8Array): boolean => data[0] === 0x7b;
/** 出来たものが、配る形か。合わなければ、その部品は、前のまま。 */
const shaped = <T>(schema: z.ZodType<T>, value: unknown): T => {
  const read = schema.safeParse(value);
  if (!read.success) throw new PartError(`出来たものが、配る形に、合わない（${read.error.issues[0]?.path.join('.') ?? ''}）`);
  return read.data;
};
const sameSheet = ({ version, origin, size, zooms }: Sheet): string => [version, ...origin, ...size, ...zooms].join(' ');

export async function make(options: MakeOptions): Promise<Made> {
  const { site, store, first, out, work, headers, get, sleep, say, filesMax = FILES_MAX } = options;
  const again = new Set(options.again);

  /**
   * サイトか、置き場所に頼んで、終わりまで読む。届かない・途中で切れた・大きすぎる・向こうの不調（5xx）は、間をあけて、もう1度だけ頼む
   * （載せ直す回は、置き場所から、数千のファイルを運ぶ。1つの切れで、その回の全部を、落とさない）。
   */
  const ask = async (url: string): Promise<{ readonly status: number; readonly data: Uint8Array }> => {
    const once = async () => {
      const response = await get(url, { headers: { Accept: 'application/json, image/webp' }, redirect: 'error', signal: AbortSignal.timeout(ANSWER_WAIT_MS) });
      const data = await bytesWithin(response);
      if (data === null) throw new Error('大きすぎる');
      return { status: response.status, data };
    };
    const first = await once().catch(() => null);
    if (first !== null && first.status < 500) return first;
    await sleep(AGAIN_MS);
    return once().catch(() => Promise.reject(new Error('サイトか、置き場所に、届きませんでした。')));
  };
  /** 置き場所から、1つ。無ければ（404）、null。ほかの答えは、置き場所の不調で、全部を止める（「無い」と取り違えると、前の版の分を落とす）。 */
  const fromStore = async (path: string): Promise<Uint8Array | null> => {
    const { status, data } = await ask(`${store}${path}`);
    if (status !== 200 && status !== 404) throw new Error(`置き場所が、答えませんでした（${path}。状態 ${status}）。`);
    return status === 200 ? data : null;
  };

  /** 敵の種類の、追加の分類。止めている・休んでいるなら、null。 */
  const extraKinds = async (): Promise<ApprovedKinds | null> => {
    const { status, data } = await ask(new URL('/api/map/kinds', site).href);
    const body = jsonOf(data);
    if (status === 503 && z.object({ error: z.enum(['feature-stopped', 'maintenance']) }).safeParse(body).success) return null;
    const read = approvedKindsSchema.safeParse(body);
    if (status !== 200 || !read.success) throw new Error(`サイトが、敵の種類の分類を答えませんでした（状態 ${status}）。`);
    return read.data;
  };
  /** 今の置き場所の一覧。無ければ、null。 */
  const liveIndex = async (): Promise<MapIndex | null> => {
    const data = await fromStore(MAP_INDEX_PATH);
    if (data === null || (first && !isOurs(data))) return null;
    const read = mapIndexSchema.safeParse(jsonOf(data));
    if (!read.success) throw new Error('置き場所の一覧を、読めませんでした。');
    return read.data;
  };

  const odd = (await pathsIn(out)).find((path) => !OURS.test(path));
  if (odd !== undefined) throw new Error(`作る所に、この道具のものでないものがあります（${odd}）。空の場所を、指してください。`);

  const answered = await extraKinds();
  const nothing = { made: [], added: [], gone: [], failed: [], dropped: [], told: [] };
  if (answered === null) return { state: 'stopped', ...nothing };
  const live = await liveIndex();
  if (live === null && !first) throw new Error('置き場所に、一覧がありません。はじめて載せるときだけ、--first を付けます。');
  const written = live === null ? null : await fromStore(RECORD);
  // 記録が無い・読めないときは、全部を取り直す。一覧と、比べる確かめは、そのまま使える（絵の入れ替わりだけは、見ない。`notSwapped`）。
  const kept = recordSchema.safeParse(written === null ? null : jsonOf(written)).data ?? null;
  const usable = kept?.form === FORM ? kept : null;
  // 敵の種類の、前の区分は、記録のほかの欄が読めなくても、使う（忘れると、出さないと決めた種類が、公式の区分の外れた週に、出てしまう）。
  const loose = written === null ? null : jsonOf(written);
  const classes = recordSchema.pick({ classes: true }).safeParse(loose).data?.classes ?? null;
  const hadLapsed = recordSchema.pick({ lapsed: true }).safeParse(loose).data?.lapsed ?? [];
  // 前の回に使った、追加の分類と、もう知らせたこと。
  const hadExtra = recordSchema.pick({ extra: true }).safeParse(loose).data?.extra ?? { at: null, kinds: {} };
  const hadNoticed = recordSchema.pick({ noticed: true }).safeParse(loose).data?.noticed ?? null;
  // サイトの答えが、前の回に使った承認より古い：サイトを前の版に戻した・共有のデータを前の時点に戻した。前の回のものを使い続ける（承認した分を、
  // 自動の更新で失わない）。管理者が外したときは、答えの時刻が、新しくなる。
  const isOld = hadExtra.at !== null && (answered.at === null || answered.at < hadExtra.at);
  const extra = isOld ? hadExtra : answered;
  if (live !== null && classes === null) say('道具の記録が、読めません。前の回までの、敵の種類の区分が分からないので、いま公式の区分が外れている種類は、区分の無い種類として出ます。');

  // ---- 中身を読む（いま作ったもの → 作る所にあるもの → 置き場所）。名前の印と、合わなければ、投げる。
  const fresh = new Map<string, Uint8Array>();
  const fileOf = (path: string): string => join(out, ...path.split('/'));
  const held = async (path: string): Promise<Uint8Array | null> => fresh.get(path) ?? readFile(fileOf(path)).catch(() => null);
  const fetched = async (path: string): Promise<Uint8Array> => {
    const data = await fromStore(path);
    if (data === null) throw new PartError(`置き場所に、一覧にあるものが無い（${path}）`);
    return data;
  };
  const isNamed = (path: string, data: Uint8Array): boolean => path.includes(`${hashOf(data)}.`);
  /** 名前に、自分の中身の印が入っているもの（タイルのほか）。 */
  const named = async (path: string): Promise<Uint8Array> => {
    const here = await held(path);
    if (here !== null && isNamed(path, here)) return here;
    const data = await fetched(path);
    if (!isNamed(path, data)) throw new PartError(`置き場所のものが、一覧と違う（${path}）`);
    return data;
  };
  const stored = async <T>(path: string, schema: z.ZodType<T>): Promise<T> => {
    const read = schema.safeParse(JSON.parse(new TextDecoder().decode(await named(path))));
    if (!read.success) throw new PartError(`前のものの形が、今の形と違う（${path}）`);
    return read.data;
  };
  /** 前の版。読めなければ null（そのことは、部品か、おわりにそろえる所が、知らせる）。 */
  const storedOrNull = <T>(path: string, schema: z.ZodType<T>): Promise<T | null> => stored(path, schema).catch((error: unknown) => (error instanceof PartError ? null : Promise.reject(error)));
  const putNew = (folder: string, map: string | null, extension: string, data: Uint8Array): string => {
    const path = `/${folder}/${map === null ? '' : `${map}-`}${hashOf(data)}.${extension}`;
    fresh.set(path, data);
    return path;
  };

  // ---- 部品を作る
  const official = openOfficial({ get, sleep, work });
  const failed: string[] = [];
  /** 部品1つ。作れなければ、訳を控えて、null（前のままにする）。 */
  const part = async <T>(name: string, build: () => Promise<T>): Promise<T | null> => {
    try {
      return await build();
    } catch (error) {
      if (!(error instanceof PartError)) throw error;
      failed.push(`${name}：${error.message}`);
      return null;
    }
  };
  const before = new Map((live?.maps ?? []).map((entry) => [entry.id as string, entry]));
  const ids = readMaps(await official.data('v1/map/list', '2').catch((error: unknown) => Promise.reject(error instanceof PartError ? new Error(`公式の地図の一覧を、読めませんでした（${error.message}）。`) : error)));
  const parts = new Set(['enemies', ...ids.flatMap((id) => [`tiles-${id}`, `floors-${id}`, `warps-${id}`])]);
  for (const name of again) if (!parts.has(name)) throw new Error(`取り直す部品が、ありません（${name}）。あるのは、${[...parts].join('・')}。`);
  if (before.size > 0 && !ids.some((id) => before.has(id))) throw new Error('公式の一覧に、知っている地図が、1つもありません。');

  const pictures: Record<string, string> = {};
  /** 絵を1枚、直した形にする。前に直したものがあれば、取りに行かない。 */
  const picture = async (url: string, shrink: (png: Uint8Array) => Promise<Uint8Array>, anew: boolean): Promise<string> => {
    const had = usable?.pictures[url];
    const path = anew || had === undefined ? putNew('pictures', null, 'webp', await official.image(url, shrink, anew)) : had;
    pictures[url] = path;
    return path;
  };
  /** 絵が、前と、まとめて入れ替わっていれば、`PartError`。置いてある画像も消す（公式が直っても、次に走らせたとき、同じものを読んで、また落ちるため）。 */
  const notSwapped = async (what: string, was: Drawn, is: Drawn, urls: Iterable<string>): Promise<void> => {
    // 直し方が変わった回は、同じ絵でも、中身の印が変わる。記録が無い・読めない回は、変わったかどうかが、分からない。
    if (usable === null) return;
    try {
      compareDrawn(what, was, is);
    } catch (error) {
      await official.forget(urls);
      throw error;
    }
  };

  /** 種類ごとの絵。取れないものは、前の絵のまま（前にも無ければ、絵の無いまま）。`isAgain`：公式から取り直し、前と比べない。 */
  const kindPictures = async (what: string, nameOf: (kind: string) => string, urls: ReadonlyMap<string, string | null>, was: Drawn, isAgain: boolean): Promise<Drawn> => {
    const drawn = new Map(was);
    for (const [kind, url] of urls) {
      // 名指しで取り直すのに、絵の場所が無ければ、前の絵のままにしたことを、知らせる。
      if (url === null && !(isAgain && (was.get(kind) ?? null) !== null)) continue;
      const path = await part(nameOf(kind), () => (url === null ? Promise.reject(new PartError('公式に、絵の場所が無い（前の絵のまま）')) : picture(url, shrinkKind, isAgain)));
      if (path !== null) drawn.set(kind, path);
    }
    if (!isAgain) await notSwapped(what, was, drawn, [...urls.values()].flatMap((url) => url ?? []));
    return drawn;
  };

  const sheets: Record<string, string> = {};
  const found = new Map<string, { readonly tiles: MapTiles | null; readonly name: string | null; readonly floors: string | null }>();
  /** 地図 → 今のワープ。絵は、全部の地図を読んでから、種類ごとに1度だけ、取る。 */
  const warpLists = new Map<string, SourceWarps>();
  const floorIds = new Map<string, ReadonlySet<string>>();
  for (const id of ids) {
    const had = before.get(id) ?? null;
    say(`地図 ${id}。`);
    const floors = await part(`floors-${id}`, async () => {
      const name = `floors-${id}`;
      const source = readFloors(await official.data('v2/map/point_group', id), id);
      const was: MapFloors = had === null || again.has(name) ? { groups: [] } : await stored(had.floors, mapFloorsSchema);
      for (const lost of compareFloors(was, source)) say(`${name}：公式から消えた階 ${lost}。`);
      // 数と形は、絵を取りに行く前に、絵の無い形で、1度見る（合わないものの絵を、公式に、何百枚も頼まない）。
      const dataWith = (pictures: Drawn): MapFloors => shaped(mapFloorsSchema, { groups: source.map((group) => ({ id: group.id, floors: group.floors.map(({ id: floor, name: full, short, box }) => ({ id: floor, name: full, short, picture: pictures.get(floor) ?? null, box })) })) });
      dataWith(new Map());
      const made = new Map<string, string>();
      const urls = source.flatMap((group) => group.floors).filter((floor) => floor.url !== null);
      await eachOf(urls, 4, async ({ id: floor, url, pixels, box }) => void made.set(floor, await picture(url as string, (png) => shrinkFloor(png, pixels, box as [number, number, number, number]), again.has(name))));
      await notSwapped('階', new Map(was.groups.flatMap((group) => group.floors.map((floor) => [floor.id, floor.picture]))), made, urls.map((floor) => floor.url as string));
      const data = dataWith(made);
      say(`${name}：${source.flatMap((group) => group.floors).length}（絵 ${made.size}）。`);
      return { path: putNew('floors', id, 'json', bytesOf(text(data))), data };
    });
    const floorData: MapFloors | null = floors?.data ?? (had === null ? null : await stored(had.floors, mapFloorsSchema));
    floorIds.set(id, new Set(floorData?.groups.flatMap((group) => group.floors.map((floor) => floor.id))));
    const warps = await part(`warps-${id}`, async () => {
      const name = `warps-${id}`;
      const data = readWarps(await official.data('v3/map/point/list', id, POINT_LABELS.warps), await official.data('v1/map/map_anchor/list', id), floorIds.get(id) as ReadonlySet<string>);
      if (had !== null && !again.has(name)) {
        const { lost, moved } = compareWarps(await stored(had.warps, mapWarpsSchema), data, floorIds.get(id) as ReadonlySet<string>);
        if (lost.length + moved.length > 0) say(`${name}：公式から消えたワープ ${lost.join('・') || 'なし'}。動いたワープ ${moved.join('・') || 'なし'}。`);
      }
      say(`${name}：${data.warps.length}（地名 ${data.warps.filter((warp) => warp.place !== null).length}・階 ${data.warps.filter((warp) => warp.floor !== null).length}）。`);
      shaped(mapWarpsSchema, { warps: data.warps });
      return data;
    });
    if (warps !== null) warpLists.set(id, warps);
    const drawn = await part(`tiles-${id}`, async () => {
      const name = `tiles-${id}`;
      const sheet = readSheet(await official.data('v3/map/info', id), id);
      const mark = sameSheet(sheet);
      if (had !== null && had.name !== sheet.name && !again.has(name)) throw new PartError(`地図の名前が、変わった（${had.name} → ${sheet.name}）`);
      if (had !== null && usable?.tiles[id] === mark && !again.has(name)) return { name: sheet.name, tiles: had.tiles, mark };
      const urls = new Set<string>();
      try {
        const { tiles, files } = await buildTiles(id, sheet, (zoom, x, y) => {
          const url = tileUrl(id, sheet.version, zoom, x, y);
          urls.add(url);
          return official.image(url, readTile, again.has(name));
        }, say);
        if (had !== null && !again.has(name)) await compareTiles(had.tiles, tiles, async (path) => files.get(path) ?? fetched(path));
        for (const [path, data] of files) fresh.set(path, data);
        return { name: sheet.name, tiles, mark };
      } catch (error) {
        // 置いたままにすると、公式が直っても、次に走らせたとき、同じものを読んで、また落ちる。
        if (error instanceof MixedError) await official.forget(urls);
        throw error;
      }
    });
    // 前のままにした組には、その組のもとの印を、残す（公式の版が違うままなら、次の回に、もう1度作る）。
    const mark = drawn?.mark ?? usable?.tiles[id];
    if (mark !== undefined) sheets[id] = mark;
    found.set(id, { tiles: drawn?.tiles ?? null, name: drawn?.name ?? null, floors: floors?.path ?? null });
  }
  // ワープの絵が取れない・まとめて入れ替わっているときも、一覧は、出す（絵は、前のまま。前にも無ければ、絵の無いまま）。
  const isIconAgain = [...warpLists.keys()].some((id) => again.has(`warps-${id}`));
  const hadIcons = new Map<string, string>();
  for (const { warps } of before.values()) {
    const had = await storedOrNull(warps, mapWarpsSchema);
    for (const [kind, path] of Object.entries(had?.pictures ?? {})) if (path !== null) hadIcons.set(kind, path);
  }
  const iconUrls = new Map([...warpLists.values()].flatMap((list) => [...list.urls]));
  const drawnIcons = await part('ワープの絵', () => kindPictures('ワープの種類', (kind) => `ワープの絵（${kind}）`, new Map(MAP_WARP_KINDS.map((kind) => [kind, iconUrls.get(kind) ?? null])), hadIcons, isIconAgain));
  const iconOf = (kind: MapWarpKind): string | null => (drawnIcons ?? hadIcons).get(kind) ?? null;
  const warpPaths = new Map([...warpLists].map(([id, { warps }]) => [id, putNew('warps', id, 'json', bytesOf(text(shaped(mapWarpsSchema, { warps, pictures: { waypoint: iconOf('waypoint'), statue: iconOf('statue'), domain: iconOf('domain') } }))))]));
  /** 敵の種類の、さいごに見た、公式の区分。消えた種類も、残す。取り直したときは、今の公式のとおりにする。 */
  let known: Readonly<Record<string, EnemyClass>> = classes ?? {};
  let lapsed = hadLapsed;
  let dropped: readonly string[] = [];
  /** 今の版の敵の印に使った、追加の分類と、敵の種類について、もう知らせたこと（前のままにしたら、どちらも、前のまま）。 */
  let used = hadExtra;
  let noticed = hadNoticed;
  let told: readonly string[] = [];
  const enemies = await part('enemies', async () => {
    const how = readEnemyClasses(await official.data('v2/map/label/tree', '2'));
    const lists = new Map<string, { data: unknown; floors: ReadonlySet<string> }>();
    for (const id of ids) lists.set(id, { data: await official.data('v3/map/point/list', id, POINT_LABELS.enemies), floors: floorIds.get(id) as ReadonlySet<string> });
    const forget = again.has('enemies');
    const past = forget ? {} : known;
    const read = readEnemies(lists, how, extra.kinds, new Map(Object.entries(known)), forget);
    // 隠していた印が、出ることがある。走らせた人が、気づけるように。
    if (forget && read.dropped.size > 0) say(`enemies：前の区分を忘れて、区分の無い種類として出すもの：${[...read.dropped].map(([kind, was]) => `${kind}（前は ${was}）`).join('・')}。`);
    const notices = new Map(kindNotices(read, extra.kinds));
    if (isOld) notices.set(`old:${hadExtra.at}`, 'サイトの答えた追加の分類が、前の回に使ったものより古いので、前のものを使っています。管理者が、もう1度、決めると、新しくなります');
    // 前の版と比べて止まっても、わけが分かるように、先に出す。
    for (const line of notices.values()) say(`enemies：${line}。`);
    const was = new Map<string, MapEnemies>();
    /** 絵が取れないときに、戻る先。 */
    const had = new Map<string, string | null>();
    for (const id of ids) {
      const path = before.get(id)?.enemies;
      if (!path) continue;
      const data = forget ? await storedOrNull(path, mapEnemiesSchema) : await stored(path, mapEnemiesSchema);
      for (const kind of data?.kinds ?? []) had.set(kind.id, kind.picture);
      // 名指しで取り直すときは、前の版と、比べない。
      if (data !== null && !forget) was.set(id, data);
    }
    if (was.size > 0) {
      const decided = new Set([...Object.keys(hadExtra.kinds), ...Object.keys(extra.kinds)].filter((kind) => hadExtra.kinds[kind]?.class !== extra.kinds[kind]?.class));
      for (const { map, all, lost } of compareEnemies({ maps: was, official: new Map(Object.entries(past)), decided }, read, floorIds)) if (lost > 0) say(`enemies（地図 ${map}）：前にあった ${all} の印のうち、消えたもの ${lost}。`);
    }
    const shapesWith = (pictures: Drawn) => new Map([...read.maps].map(([id, kinds]) => [id, shaped(mapEnemiesSchema, { kinds: kinds.map(({ id: kind, name, elite, marks }) => ({ id: kind, name, elite, picture: pictures.get(kind) ?? null, marks })) })] as const));
    // 階と同じに、絵を取りに行く前に、1度見る。
    shapesWith(new Map());
    // 絵が取れない種類は、前の絵のまま（前にも無ければ、絵の無いまま）出す（印は、場所と名前だけでも、使える）。次の回に、また取る。
    const drawn = await kindPictures('敵の種類', (kind) => `敵の絵（種類 ${kind}）`, new Map([...read.maps.values()].flatMap((kinds) => kinds.map(({ id, url }) => [id, url] as const))), had, forget);
    // ここより下は、投げない（敵の印を出せなかった回に、知らせたことと、使った分類だけを、進めない）。
    const shapes = shapesWith(drawn);
    known = { ...past, ...Object.fromEntries(read.official) };
    lapsed = Object.keys(known).filter((kind) => read.kinds.has(kind) && !read.official.has(kind));
    dropped = forget ? [] : [...read.dropped.keys()];
    used = extra;
    // 前の版に無かったものだけを、知らせる。記録が読めなければ、前に出していた種類かどうかで見る。
    const shownBefore = new Set([...was.values()].flatMap(({ kinds }) => kinds.map((kind) => `none:${kind.id}`)));
    told = live === null ? [] : [...notices].filter(([key]) => (hadNoticed === null ? !shownBefore.has(key) : !hadNoticed.includes(key))).map(([, line]) => line);
    noticed = [...notices.keys()].toSorted();
    return new Map([...shapes].map(([id, data]) => {
      say(`enemies（地図 ${id}）：種類 ${data.kinds.length}（精鋭 ${data.kinds.filter((kind) => kind.elite).length}・名前 ${data.kinds.filter((kind) => kind.name !== '').length}・絵 ${data.kinds.filter((kind) => kind.picture !== null).length}）、印 ${data.kinds.reduce((count, { marks }) => count + marks.length, 0)}。`);
      return [id, putNew('enemies', id, 'json', bytesOf(text(data)))] as const;
    }));
  });

  // ---- 一覧にまとめる
  const maps: MapEntry[] = [];
  const added: string[] = [];
  for (const id of ids) {
    const had = before.get(id);
    const now = found.get(id);
    const [tiles, floors, warps] = [now?.tiles ?? had?.tiles, now?.floors ?? had?.floors, warpPaths.get(id) ?? had?.warps];
    if (tiles === undefined || floors === undefined || warps === undefined) continue;
    maps.push({ id: id as MapEntry['id'], name: now?.name ?? had?.name ?? '', tiles, floors, warps, enemies: enemies?.get(id) ?? had?.enemies ?? null });
    if (had === undefined && live !== null) added.push(id);
  }
  const gone = [...before.keys()].filter((id) => !ids.includes(id));
  for (const id of gone) {
    maps.push(before.get(id) as MapEntry);
    if (usable?.tiles[id] !== undefined) sheets[id] = usable.tiles[id];
  }
  if (maps.length === 0) throw new Error(`地図を、1つも作れませんでした（${failed.join('。')}）。`);
  const index = mapIndexSchema.parse({ maps });
  const made = maps.flatMap(({ id, name, tiles, floors, warps, enemies: marks }) => {
    const had = before.get(id);
    return [...(text([name, tiles]) === text([had?.name, had?.tiles]) ? [] : [`tiles-${id}`]), ...(floors === had?.floors ? [] : [`floors-${id}`]), ...(warps === had?.warps ? [] : [`warps-${id}`]), ...(marks === (had?.enemies ?? null) ? [] : [`enemies-${id}`])];
  });
  const outcome = { made, added, gone, failed, dropped, told };
  const config = hashOf(text([headers, options.config]));
  const sameIndex = live !== null && text(index) === text(live);
  const marks = Object.fromEntries(maps.flatMap(({ id }) => (sheets[id] === undefined ? [] : [[id, sheets[id]]])));
  // 一覧が同じでも、載せ直すとき：そう頼まれた・名指しで取り直した（一覧にあるのに、置き場所に無いとき、一覧は同じになる）・ヘッダーか設定が変わった・
  // 作り方の番号か、公式の版か、隠している敵の種類か、区分が外れている種類か、知らせたことだけが変わった（記録を進めないと、毎週、同じ
  // タイルを取り直す・次に区分が外れても、分からない・見くらべる画面が、外れたことを知らない・同じ知らせを、くり返す）。
  if (sameIndex && again.size === 0 && !options.republish && usable?.config === config && isDeepStrictEqual([usable.tiles, usable.classes, usable.lapsed, usable.extra, usable.noticed], [marks, known, lapsed, used, noticed])) {
    // 作れなかった部品があれば、取れた分を、残しておく（次に走らせたとき、公式から、取り直さない）。
    if (failed.length === 0) await clearWork(work);
    return { state: 'same', ...outcome };
  }

  // ---- 一覧が指すもの（と、前の一覧が指すもの）を、そろえる
  /** 一覧が指すものの、中身の全部。置き場所に無い・印と違えば、`PartError`。 */
  const allOf = async ({ maps: some }: MapIndex, have: ReadonlyMap<string, Uint8Array>): Promise<Map<string, Uint8Array>> => {
    const files = new Map<string, Uint8Array>();
    for (const { id, tiles, floors, warps, enemies: marks } of some) {
      const cells = [...tilesOf(tiles)];
      const read = async (from: (path: string) => Promise<Uint8Array>): Promise<Map<string, Uint8Array>> => {
        const got = new Map<string, Uint8Array>();
        await eachOf(cells, CARRY_AT_ONCE, async ({ path }) => void got.set(path, await from(path)));
        return got;
      };
      const right = (got: ReadonlyMap<string, Uint8Array>): boolean => setNameOf(id, cells.map(({ key, path }) => [key, got.get(path) as Uint8Array] as const)) === tiles.set;
      let got = await read(async (path) => have.get(path) ?? (await held(path)) ?? fetched(path));
      // 作る所にあったものが、前に途中で落ちた残りで、壊れているかもしれない。
      if (!right(got)) got = await read(async (path) => fresh.get(path) ?? fetched(path));
      if (!right(got)) throw new PartError(`置き場所のタイルが、一覧と違う（tiles-${id}）`);
      for (const [path, data] of got) files.set(path, data);
      const linked = [...(await stored(floors, mapFloorsSchema)).groups.flatMap((group) => group.floors), ...(marks === null ? [] : (await stored(marks, mapEnemiesSchema)).kinds), ...Object.values((await stored(warps, mapWarpsSchema)).pictures ?? {}).map((picture) => ({ picture }))].flatMap((one) => one.picture ?? []);
      await eachOf(new Set([floors, warps, ...(marks === null ? [] : [marks]), ...linked]), CARRY_AT_ONCE, async (path) => void files.set(path, have.get(path) ?? (await named(path))));
    }
    return files;
  };
  say('一覧が指すものを、そろえます。');
  const files = await allOf(index, new Map()).catch((error: unknown) => Promise.reject(error instanceof PartError ? new Error(`${error.message}。--again で、その部品を取り直します。`) : error));
  if (files.size + 3 > filesMax) throw new Error(`ファイルが、多すぎます（${files.size}）。`);
  let past = sameIndex ? (kept?.before ?? null) : live;
  if (past !== null) {
    try {
      const more = await allOf(past, files);
      const count = new Set([...files.keys(), ...more.keys()]).size + 3;
      if (count > filesMax) throw new PartError(`ファイルが、多すぎる（${count}）`);
      for (const [path, data] of more) files.set(path, data);
    } catch (error) {
      if (!(error instanceof PartError)) throw error;
      say(`前の一覧の分は、残しません（${error.message}）。`);
      past = null;
    }
  }
  // 絵の控えは、載せるものに入っている絵の分だけ（前のままにした部品の絵も、次の回に、取り直さない）。
  const drawings = Object.entries({ ...usable?.pictures, ...pictures }).filter(([, path]) => files.has(path));
  const record: MakeRecord = { form: FORM, config, tiles: marks, pictures: Object.fromEntries(drawings), classes: known, lapsed, extra: used, noticed, before: past };
  files.set(MAP_INDEX_PATH, bytesOf(text(index)));
  files.set(RECORD, bytesOf(text(record)));
  files.set('/_headers', bytesOf(headers));
  say(`ファイル ${files.size}。書きます。`);
  await eachOf(files, CARRY_AT_ONCE, async ([path, data]) => putFile(fileOf(path), data));
  for (const path of await pathsIn(out)) if (!files.has(path)) await rm(fileOf(path));
  const left = await pathsIn(out);
  if (left.length !== files.size) throw new Error(`出来たものの数が、一覧と違います（${left.length} と ${files.size}）。`);
  for (const [path, data] of files) if (hashOf(await readFile(fileOf(path))) !== hashOf(data)) throw new Error(`書いたものが、違います（${path}）。`);

  // 取っているあいだに（はじめの回は、数十分かかる）、止められた・分類が変わった・ほかで載せられた、かもしれない。
  const now = await extraKinds();
  if (now === null) return { state: 'stopped', ...nothing };
  if (!isDeepStrictEqual(now, answered) || !isDeepStrictEqual(await liveIndex(), live)) throw new Error('作っているあいだに、敵の種類の分類か、置き場所の一覧が、変わりました。もう1度、走らせてください（取れた分は、取り直しません）。');
  return { state: 'changed', ...outcome };
}

/** 作る所にあるものの全部の、道（まだ無ければ、空）。 */
async function pathsIn(out: string): Promise<string[]> {
  const entries = await readdir(out, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name).slice(join(out).length).replaceAll('\\', '/'));
}
