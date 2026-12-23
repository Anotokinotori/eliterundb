// 地図の敵の種類の、追加の分類（DK-0116。TIME-DEC-0025@r2・TIME-DEC-0027・MOD-DEC-0015）。道は、api.ts。
//
// - 案（@eliterundb/domain/enemyProposals）は、コードの中にある（AI が調べて、PR で入る）。そのままでは、効かない。
// - 管理者は、並んでいるものの全部を、1度に決める（`decideKinds`）：種類ごとに、精鋭・普通・ボス・分けない（null）。案のとおりでなくてもよい。
//   決めた中身は、共有のデータに、名前ごと写す。あとで案が変わっても、決め直すまで、前に決めたもののまま。
// - 決めるのは、見た中身（`stamp`）に対して：見たあとに、案が変わったか、もう決めてあれば、何も変えずに false（見直してもらう）。
// - 決めるたびに、1行足す。効くのは、いちばん新しい行。取り消すのも、前の中身（`before`）で、もう1度決める。
// - 案のとおりに決めなかったものも、決めたことになる（案が変わるまで、確認待ちに、出ない）。
// - 何かを変えるときは、同じ取引で、操作の履歴に、1行入れる（admin/log.ts）。
import { type ApprovedKinds, type EnemyClass, enemyClassSchema } from '@eliterundb/domain';
import { ENEMY_PROPOSALS, type EnemyProposal } from '@eliterundb/domain/enemyProposals';
import { z } from 'zod';
import type { Admin } from '../login/admin.ts';
import type { SharedDb } from '../shared/db.ts';
import { logItemSql, rowsOf } from './log.ts';

/** 種類1つ。 */
export type EnemyKindItem = {
  /** 公式の種類の番号と、名前（案にあれば、案の名前）。 */
  readonly id: string;
  readonly name: string;
  /** 今、決めてあるもの（まだなら、null。名前は、決めたときのもの）。`class` が null なら、分けないと決めた。 */
  readonly now: { readonly name: string; readonly class: EnemyClass | null } | null;
  /** 今の案（案から消えたものは、決めたときの案）。 */
  readonly proposed: EnemyClass | null;
  /** 確認待ちか（決めたあとに、案が変わったか、増えた）。 */
  readonly waiting: boolean;
};

export type EnemyKindReview = {
  /** 見た中身の印。決めるときに、そのまま渡す。 */
  readonly stamp: string;
  /** さいごに決めた時刻（ミリ秒。まだなら、null）。 */
  readonly at: number | null;
  /** 番号の順。 */
  readonly items: readonly EnemyKindItem[];
  readonly waitingTotal: number;
  /** その前に決めてあったもの（種類の番号 → 区分）。1度しか決めていなければ、空（どれも、分けていなかった）。1度も決めていなければ、null。 */
  readonly before: Readonly<Record<string, EnemyClass | null>> | null;
};

const decidedSchema = z.record(z.string(), z.object({ name: z.string(), class: enemyClassSchema.nullable(), proposed: enemyClassSchema.nullable() }));
type Decided = z.infer<typeof decidedSchema>;
type SetRow = { id: number; decided_at: number; kinds: string };

const LATEST = `SELECT id, decided_at, kinds FROM enemy_kind_sets ORDER BY id DESC LIMIT 2`;
// 決めてある行が、見たときのまま。
const STILL = `WHERE (SELECT MAX(id) FROM enemy_kind_sets) IS`;
const DECIDE_LOG = logItemSql('map-kinds', `${STILL} ?4`);
const DECIDE = `INSERT INTO enemy_kind_sets (id, decided_at, kinds) SELECT ?1, ?2, ?3 ${STILL} ?4 RETURNING id`;

/** 決めた中身を、読む。読めない（新しい版のコードが書いた、知らない形）なら、null。 */
function decidedOf(row: SetRow | undefined): Decided | null {
  if (row === undefined) return null;
  try {
    return decidedSchema.safeParse(JSON.parse(row.kinds)).data ?? null;
  } catch {
    return null;
  }
}
const latest = async (db: SharedDb): Promise<readonly SetRow[]> => (await db.prepare(LATEST).all<SetRow>()).results;

/**
 * 地図のデータを作る道具に答える、承認した分の全部（分けないと決めたものは、入らない）。いちばん新しい行が読めなければ、1度も決めていない
 * のと同じに答える（道具は、前に反映した分を使い続けて、知らせる。apps/mapdata/src/make.ts）。
 */
export async function approvedKinds(db: SharedDb): Promise<ApprovedKinds> {
  const [row] = await latest(db);
  const decided = decidedOf(row);
  if (row === undefined || decided === null) return { at: null, kinds: {} };
  return { at: row.decided_at, kinds: Object.fromEntries(Object.entries(decided).flatMap(([id, { name, class: said }]) => (said === null ? [] : [[id, { name, class: said }]]))) };
}

const STAMP_LENGTH = 16;
async function stampOf(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, STAMP_LENGTH);
}

async function reviewOf([row, earlier]: readonly SetRow[], proposals: readonly EnemyProposal[]): Promise<EnemyKindReview> {
  const decided = decidedOf(row) ?? {};
  const proposed = new Map(proposals.map((one) => [one.id, one]));
  const ids = [...new Set([...proposed.keys(), ...Object.keys(decided)])].sort((a, b) => Number(a) - Number(b));
  const items = ids.map((id): EnemyKindItem => {
    const [is, was] = [proposed.get(id), decided[id]];
    const waiting = is !== undefined && (was === undefined || was.name !== is.name || was.proposed !== is.class);
    return { id, name: is?.name ?? was?.name ?? '', now: was === undefined ? null : { name: was.name, class: was.class }, proposed: is === undefined ? (was?.proposed ?? null) : is.class, waiting };
  });
  return {
    stamp: await stampOf([row?.id ?? null, row?.decided_at ?? null, items]),
    at: row?.decided_at ?? null,
    items,
    waitingTotal: items.filter((one) => one.waiting).length,
    before: row === undefined ? null : Object.fromEntries(Object.entries(decidedOf(earlier) ?? {}).map(([id, one]) => [id, one.class])),
  };
}

/** 決めるものの全部（案と、今、決めてあるもの）。 */
export async function reviewKinds(db: SharedDb, _by: Admin, proposals: readonly EnemyProposal[] = ENEMY_PROPOSALS): Promise<EnemyKindReview> {
  return reviewOf(await latest(db), proposals);
}

/**
 * 並んでいるものの全部を、1度に決める。`classes` は、種類の番号 → 区分（null なら、分けない＝出したまま）。
 * 見たときの中身（`stamp`）が、もう無ければ（案が変わった・もう決めた）、false。`classes` が、並んでいるものの全部でなければ、`kinds`。
 */
export async function decideKinds(db: SharedDb, by: Admin, stamp: string, classes: Readonly<Record<string, EnemyClass | null>>, now: number, proposals: readonly EnemyProposal[] = ENEMY_PROPOSALS): Promise<boolean | 'kinds'> {
  const rows = await latest(db);
  const seen = await reviewOf(rows, proposals);
  if (seen.stamp !== stamp) return false;
  if (Object.keys(classes).length !== seen.items.length || !seen.items.every(({ id }) => Object.hasOwn(classes, id))) return 'kinds';
  const kinds: Decided = Object.fromEntries(seen.items.map(({ id, name, proposed }) => [id, { name, class: classes[id] ?? null, proposed }]));
  const last = rows[0]?.id ?? null;
  const id = (last ?? 0) + 1;
  // 時刻は、前の行より、必ず大きくする（時計が戻っていても。道具が、新しいほうを、時刻で見分ける）。
  const at = Math.max(now, (rows[0]?.decided_at ?? 0) + 1);
  const results = await db.batch([db.prepare(DECIDE_LOG).bind(now, by.account, String(id), last), db.prepare(DECIDE).bind(id, at, JSON.stringify(kinds), last)]);
  return rowsOf(results[1]).length > 0;
}
