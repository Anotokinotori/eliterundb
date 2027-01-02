// 敵の種類の分けを、いまの地図と見くらべる行の計算（MOD-DEC-0015。DK-0116・DK-0225）。地図に出るかの決め方は、地図のデータを作る道具（apps/mapdata/src/read.ts の `readEnemies`）と同じ。
import { ENEMY_CLASSES, type EnemyClass, type MapEnemies } from '@eliterundb/domain';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';

/** サーバーの答え。 */
export type Review = OkBody<Awaited<ReturnType<ApiClient['api']['admin']['map']['kinds']['$get']>>>;
type Item = Review['items'][number];
/** 分け。null は、分けない。 */
export type Said = EnemyClass | null;

export const SAID: readonly { readonly said: Said; readonly name: string; readonly isShown: boolean }[] = [
  { said: 'elite', name: '精鋭', isShown: true },
  { said: 'normal', name: '普通', isShown: false },
  { said: 'boss', name: 'ボス', isShown: false },
  { said: null, name: '分けない', isShown: true },
];
const choiceOf = (said: Said) => SAID.find((one) => one.said === said) ?? { said: null, name: '分けない', isShown: true };
export const nameOf = (said: Said) => choiceOf(said).name;
/** 「普通（外す）」。 */
export const wordOf = (said: Said) => `${nameOf(said)}（${choiceOf(said).isShown ? '出す' : '外す'}）`;

/** いまの地図に出ている種類。marks：どの地図の分も合わせた、印の数。 */
export type OnMap = { readonly id: string; readonly name: string; readonly elite: boolean; readonly picture: string | null; readonly marks: number };
/** 地図のデータを作る道具の記録のうち、使う分。classes：さいごに見た、公式の区分。lapsed：そのうち、いまは付いていないもの。used：いまの地図に使った、決めた分け（記録が読めなければ、null）。 */
export type MakeRecord = { readonly classes: ReadonlyMap<string, EnemyClass>; readonly lapsed: ReadonlySet<string>; readonly used: { readonly at: number | null; readonly classes: ReadonlyMap<string, EnemyClass> } | null };
export type Live = { readonly kinds: ReadonlyMap<string, OnMap>; readonly record: MakeRecord };

/** 何枚もの地図の種類を、1つに合わせる。 */
export function onMaps(lists: readonly MapEnemies[]): ReadonlyMap<string, OnMap> {
  const all = new Map<string, OnMap>();
  for (const { id, name, elite, picture, marks } of lists.flatMap(({ kinds }) => kinds)) {
    const was = all.get(id);
    // 名前は、地図ごとに欠けることがある。道具（readEnemies）と同じに、はじめの、空でないもの。
    all.set(id, { id, name: was?.name || name, elite, picture: was?.picture ?? picture, marks: (was?.marks ?? 0) + marks.length });
  }
  return all;
}
const isObject = (one: unknown): one is Readonly<Record<string, unknown>> => typeof one === 'object' && one !== null;
/** 道具の記録を読む。形の違う所は、無いものとして扱う。 */
export function recordOf(given: unknown): MakeRecord {
  const classesIn = (some: unknown, of: (one: unknown) => unknown = (one) => one) =>
    new Map(Object.entries(isObject(some) ? some : {}).flatMap(([id, one]) => ENEMY_CLASSES.filter((said) => said === of(one)).map((said) => [id, said] as const)));
  const record = isObject(given) ? given : null;
  const extra = isObject(record?.extra) ? record.extra : {};
  return {
    classes: classesIn(record?.classes),
    lapsed: new Set(Array.isArray(record?.lapsed) ? record.lapsed : []),
    used: record && { at: typeof extra.at === 'number' ? extra.at : null, classes: classesIn(extra.kinds, (one) => (isObject(one) ? one.class : null)) },
  };
}

/** 見くらべる1行。left：いまの様子。isShown：いま、地図に出ているか。choice：選べるもの（無ければ、そのまま）。first：はじめの選び。shownAs：そう決めたら、地図に出るか。isAbsent：いまの地図のデータに無い。 */
export type Row = {
  readonly id: string;
  readonly name: string;
  readonly on: OnMap | null;
  readonly left: string;
  readonly notes: readonly string[];
  readonly isShown: boolean;
  readonly isAbsent: boolean;
  readonly choice: { readonly first: Said; readonly proposed: Said; readonly shownAs: (said: Said) => boolean } | null;
};
export type Group = { readonly title: string; readonly rows: readonly Row[] };

const leftOf = ({ elite }: OnMap) => `出ている（${elite ? '精鋭' : '区分なし'}）`;
function rowOf({ id, name, now, proposed, waiting }: Item, live: Live | null): Row {
  const on = live?.kinds.get(id) ?? null;
  // さいごに見た、公式の区分と、いまも付いているか。
  const past = live?.record.classes.get(id) ?? null;
  const official = past === null || live?.record.lapsed.has(id) ? null : past;
  const isRenamed = on !== null && on.name !== name;
  // いまの地図で、外してある訳：公式の区分か、いまの地図に使った分け（記録が読めなければ、さいごに決めたもの）。公式の区分が付いていれば、それだけで決まる。
  const used = live?.record.used ? live.record.used.classes.get(id) : now?.class;
  const hidden = (official === null ? [used, past] : [official]).find((said) => said === 'normal' || said === 'boss');
  // 出ても、外してもいない：公式の地図から無くなったか、まだ取り込んでいない。
  const isAbsent = live !== null && on === null && hidden === undefined;
  const left = on !== null ? leftOf(on) : live === null ? (now === null ? 'まだ決めていない（出ている）' : wordOf(now.class)) : hidden === undefined ? '出ていない' : `外してある（${nameOf(hidden)}）`;
  const notes = [
    isRenamed && `公式の名前が「${on.name}」に変わっています。ここで決めても、効きません。`,
    official !== null && `公式の区分は、${nameOf(official)}。付いているあいだは、公式のとおりになります。`,
    official === null && past !== null && `公式の区分が、外れています（前は、${nameOf(past)}）。「分けない」にすると、前の区分のままになります。`,
    waiting && now !== null && `前に決めたのは、${nameOf(now.class)}。`,
  ].filter((note) => note !== false);
  const shownAs = (said: Said) => !isAbsent && choiceOf(official ?? (isRenamed ? null : said) ?? past).isShown;
  return { id, name, on, left, notes, isShown: live === null ? now === null || choiceOf(now.class).isShown : on !== null, isAbsent, choice: { first: waiting ? proposed : (now?.class ?? null), proposed, shownAs } };
}

/** 並び：今回決めるもの（案の、普通・ボス・精鋭・決められなかったもの）・前に決めたもの・まだ調べていないもの・公式が精鋭としているもの。live：いまの地図（読めなければ、null）。 */
export function groupsOf(seen: Pick<Review, 'items'>, live: Live | null): readonly Group[] {
  const ORDER: readonly Said[] = ['normal', 'boss', 'elite', null];
  const known = new Set(seen.items.map(({ id }) => id));
  const sorted = (items: readonly Item[]) => items.toSorted((a, b) => ORDER.indexOf(a.proposed) - ORDER.indexOf(b.proposed) || Number(a.id) - Number(b.id)).map((item) => rowOf(item, live));
  const others = (isElite: boolean) =>
    [...(live?.kinds.values() ?? [])]
      .filter(({ id, elite }) => !known.has(id) && elite === isElite)
      .sort((a, b) => Number(a.id) - Number(b.id))
      .map((on): Row => ({ id: on.id, name: on.name, on, left: leftOf(on), notes: [], isShown: true, isAbsent: false, choice: null }));
  const waiting = (said: Said) => sorted(seen.items.filter((one) => one.waiting && one.proposed === said));
  return [
    { title: '案は、普通（外す）', rows: waiting('normal') },
    { title: '案は、ボス（外す）', rows: waiting('boss') },
    { title: '案は、精鋭（出す）', rows: waiting('elite') },
    { title: '案を、決められなかったもの（出す）', rows: waiting(null) },
    { title: '前に決めたもの', rows: sorted(seen.items.filter((one) => !one.waiting)) },
    { title: 'まだ調べていないもの（出したまま）', rows: others(false) },
    { title: '公式が、精鋭としているもの', rows: others(true) },
  ].filter(({ rows }) => rows.length > 0);
}

/** 決めると、どうなるか。leaves：外れる。returns：また出る。 */
export type Fate = 'leaves' | 'returns' | 'stays';
export const fateOf = ({ isShown, choice }: Row, said: Said): Fate => {
  const will = choice === null ? isShown : choice.shownAs(said);
  return isShown === will ? 'stays' : will ? 'returns' : 'leaves';
};
/** 合わせた数。kinds・marks：いま → 決めたあと。また出る種類の印の数は、いまの地図のデータに無いので、marks に入らない（少なくとも、の数になる）。 */
export function totalsOf(rows: readonly Row[], saidOf: (row: Row) => Said) {
  const fates = rows.map((row) => ({ row, fate: fateOf(row, saidOf(row)) }));
  const marks = (all: readonly { readonly row: Row }[]) => all.reduce((sum, { row }) => sum + (row.on?.marks ?? 0), 0);
  const [now, gone, back] = [fates.filter(({ row }) => row.on !== null), fates.filter(({ fate }) => fate === 'leaves'), fates.filter(({ fate }) => fate === 'returns')];
  return { leaves: gone.length, returns: back.length, kinds: [now.length, now.length - gone.length + back.length], marks: [marks(now), marks(now) - marks(gone)] } as const;
}
