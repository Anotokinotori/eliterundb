// ゲームの中のものの画像の、サーバーの側（DK-0104・DK-0106）。画像そのものは、別の置き場所（apps/pictures）が配る。ここは、置かない。
//
// - 止める切り替え（`HALT`）に `pictures`（か `all`・読めない値）があれば、画像を出さない（`picturesOn`）。画面は、これを聞いて、文字だけになる。
// - 置き場所に載せるものを作る道具（apps/pictures/src/make.ts）に、承認した分の絵の名前を答える（`approvedIcons`）。
// - 承認の前の絵は、置き場所に無い（だれでも開ける所に、置かない）。確かめる管理者にだけ、取得元から、その場で取って見せる（`foundPicture`）。
import { pictureSourcesOf } from '@eliterundb/domain';
import type { CatalogItem } from '../admin/catalog.ts';
import { readBytes } from '../body.ts';
import { haltOf } from '../halt.ts';
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';
import { approvedCatalog, factsOf } from './entries.ts';
import type { Get } from './watch.ts';

/** 画像を出してよいか。全部を止めている・切り替えが読めないときも、出さない（止めたつもりで、出ている、を作らない）。 */
export function picturesOn(env: { readonly HALT?: unknown } | undefined): boolean {
  const { all, features } = haltOf(env);
  return !all && !features.includes('pictures');
}

/** 承認した分（はじめの表と違うもの）の、絵の名前。 */
export async function approvedIcons(db: SharedDb): Promise<{ readonly icons: readonly string[] }> {
  const { entries } = await approvedCatalog(db);
  return { icons: [...new Set(entries.map(({ icon }) => icon))] };
}

const FOUND = `SELECT found FROM catalog_entries WHERE kind = ?1 AND key = ?2`;
const USER_AGENT = 'game-picture-check/1.0';
/** 取得元の答えを待つ、いちばん長い時間（ミリ秒。1つの取得元ごと）。 */
const WAIT_MS = 8_000;
/** 絵の、大きさの上限（バイト）。見せる絵は、今の、いちばん大きいもので 18 万ほど。 */
const MAX_BYTES = 1_000_000;
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

async function fetchPng(get: Get, url: string): Promise<Uint8Array<ArrayBuffer> | null> {
  try {
    const response = await get(url, { headers: { Accept: 'image/png', 'User-Agent': USER_AGENT }, redirect: 'manual', signal: AbortSignal.timeout(WAIT_MS) });
    if (response.status !== 200) return null;
    const bytes = await readBytes(response.body, MAX_BYTES);
    return bytes !== null && PNG.every((byte, i) => bytes[i] === byte) ? bytes : null;
  } catch {
    return null;
  }
}

/** 確認待ち（か、載せないと決めたもの）の、絵（PNG）。並んでいない・取得元に無い・届かない、なら null。 */
export async function foundPicture(db: SharedDb, _by: Admin, { kind, key }: CatalogItem, get: Get): Promise<Uint8Array<ArrayBuffer> | null> {
  const row = await db.prepare(FOUND).bind(kind, key).first<{ found: string | null }>();
  const facts = factsOf(row?.found ?? null);
  if (facts === null) return null;
  for (const url of pictureSourcesOf(facts.icon)) {
    const png = await fetchPng(get, url);
    if (png !== null) return png;
  }
  return null;
}
