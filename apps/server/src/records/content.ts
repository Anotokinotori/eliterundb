// 記録の中身を、共有のデータに置く形（DK-0125）。記録の表（`records`）と、申請の表（`record_requests`）は、同じ列で、中身を持つ。
//
// - 中身から、列の値を作るのは、`contentValues` だけ。引くための列（`board`・`total_ms`・`video`・`route_version`）も、ここで作る。
//   承認は、申請の行の列を、そのまま写す（approve.ts）。
// - 出す範囲を狭めるのは、行を読まずに、文の中でする（`narrowed`）。狭めたあとの中身は、domain の `withoutParts` と、同じ文字になる。
import { joinContent, RECORD_EXTRA_OF, RECORD_PARTS, rankingKey, type RecordContent, type RecordCore, type RecordExtras, type RecordPart, type RecordSource, type RecordSummary, splitContent } from '@eliterundb/domain';

/** 中身の列（`contentValues` と、同じ順）。 */
export const CONTENT_COLUMNS = 'core, extras, description, link, board, total_ms, video, route_version';
/** 中身の列に入れる値。中身を書く文は、`?1`〜`?8` を、これに使う。 */
export const CONTENT_VALUES = '?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8';

/** 中身の列の値。 */
export type ContentValues = readonly [core: string, extras: string, description: string | null, link: string | null, board: string | null, totalMs: number, video: string | null, routeVersion: string | null];

/** 中身から、列の値を作る。渡すのは、形の確かめを通した中身だけ。 */
export function contentValues(content: RecordContent): ContentValues {
  const { core, extras, description, link } = splitContent(content);
  return [JSON.stringify(core), JSON.stringify(extras), description, link, rankingKey(core.rules), core.totalMs, core.video.kind === 'youtube' ? core.video.id : null, extras.route?.version ?? null];
}

const bytesOf = (text: string | null): number => (text === null ? 0 : new TextEncoder().encode(text).length);
/** 中身と、添えたルートの大きさ（UTF-8 のバイト）。 */
export const sizeOf = ([core, extras, description, link]: ContentValues, route: string | null): number => [core, extras, description, link, route].reduce((sum, text) => sum + bytesOf(text), 0);

/** 中身を読み戻すのに要る列。 */
export type ContentRow = { readonly core: string; readonly extras: string; readonly description: string | null; readonly link: string | null };

/** 列から、中身を読み戻す。 */
export const contentOf = ({ core, extras, description, link }: ContentRow): RecordContent => joinContent({ core: JSON.parse(core) as RecordCore, extras: JSON.parse(extras) as RecordExtras, description, link });

/** その部分が、行 `row` に、出ているか（SQL の式。1 か 0）。 */
export const shows = (row: string, part: RecordPart): string => (part === 'description' ? `${row}.description IS NOT NULL` : `COALESCE(json_type(${row}.extras, '$.${RECORD_EXTRA_OF[part]}'), 'null') <> 'null'`);

/** 中身に、出ている部分。 */
export function partsIn(content: RecordContent): readonly RecordPart[] {
  const { extras, description } = splitContent(content);
  return RECORD_PARTS.filter((part) => (part === 'description' ? description : extras[RECORD_EXTRA_OF[part]]) !== null);
}

/** 行 `row` と行 `other` の、部分ごとの、中身が違うか（列。1 か 0）。 */
export const differenceColumns = (row: string, other: string): string =>
  RECORD_PARTS.map((part) => {
    const text = (from: string) => (part === 'description' ? `${from}.description` : `${from}.extras -> '$.${RECORD_EXTRA_OF[part]}'`);
    return `${text(row)} IS NOT ${text(other)} AS differs_${part}`;
  }).join(', ');
export type DifferenceRow = { readonly [Part in RecordPart as `differs_${Part}`]: number };
/** 列から、中身の違う部分の名前を読む。 */
export const differencesIn = (row: DifferenceRow): readonly RecordPart[] => RECORD_PARTS.filter((part) => row[`differs_${part}`] !== 0);

/** 一覧に出す形（`RecordSummary`）を作るのに要る列。`extras` は、送らない（区切りの多い記録では、大きい）。 */
export const summaryColumns = (row: string): string => [`${row}.core AS core`, ...RECORD_PARTS.map((part) => `${shows(row, part)} AS shows_${part}`)].join(', ');
export type SummaryRow = { readonly core: string } & { readonly [Part in RecordPart as `shows_${Part}`]: number };

/** 列から、一覧に出す形を作る。 */
export const summaryOf = (row: SummaryRow): RecordSummary => ({ ...(JSON.parse(row.core) as RecordCore), shows: Object.fromEntries(RECORD_PARTS.map((part) => [part, row[`shows_${part}`] !== 0])) as Record<RecordPart, boolean> });

/** いつも出すものの、欄の名前（`RecordCore` の全部。足りなければ、型の確かめが止める）。 */
const CORE_FIELDS = Object.keys({ rules: true, gameVersion: true, date: true, totalMs: true, video: true, team: true } satisfies Record<keyof RecordCore, true>);
/**
 * 一覧に出す形（`RecordSummary`）の JSON を、文の中で作る式。いちばん上の欄は、1つずつ、名前で選ぶ（置いてある字を、丸ごとは出さない）。
 * その中（`rules`・`video`・`team`）は、置いてあるまま出る：中に欄を足すと、一覧にも出る。
 */
export function summaryJson(row: string): string {
  const shown = RECORD_PARTS.map((part) => `'${part}', json(iif(${shows(row, part)}, 'true', 'false'))`);
  return `json_object(${CORE_FIELDS.map((field) => `'${field}', ${row}.core -> '$.${field}'`).join(', ')}, 'shows', json_object(${shown.join(', ')}))`;
}

/** 出どころの、欄の名前（`RecordSource` の全部。足りなければ、型の確かめが止める）。 */
const SOURCE_FIELDS = Object.keys({ site: true, id: true, low: true, mavuika: true } satisfies Record<keyof RecordSource, true>);
/** 行 `row` の出どころ（列 `source`。無ければ null）の JSON を、文の中で作る式。欄は、1つずつ、名前で選ぶ。 */
export const sourceJson = (row: string): string => `json(CASE WHEN ${row}.source IS NOT NULL THEN json_object(${SOURCE_FIELDS.map((field) => `'${field}', ${row}.source -> '$.${field}'`).join(', ')}) END)`;
/** 列 `sourceJson` から、出どころを読む。 */
export const sourceOf = (text: string | null): RecordSource | null => (text === null ? null : (JSON.parse(text) as RecordSource));

/**
 * 聖遺物の、セットごとの数（domain の `ListedParts` の `sets`）の JSON を、文の中で作る式。出していなければ NULL。部位ごとに置いたものは、
 * 数えてまとめる。中は、名前で選ぶ（部位・能力値は、出ない）。
 */
export const setsJson = (row: string): string =>
  `CASE WHEN ${shows(row, 'artifacts')} THEN (SELECT json_group_array(json(CASE WHEN b.value ->> '$.artifacts' IS NOT NULL THEN (SELECT json_group_array(json_object('set', s.name, 'count', s.count) ORDER BY s.name) FROM (SELECT a.value ->> '$.set' AS name, sum(COALESCE(a.value ->> '$.count', 1)) AS count FROM json_each(COALESCE(b.value -> '$.artifacts.pieces', b.value -> '$.artifacts.sets')) AS a GROUP BY name) AS s) END) ORDER BY b.key) FROM json_each(${row}.extras, '$.${RECORD_EXTRA_OF.artifacts}') AS b) END`;

/** 選んだ部分を引っ込める、書き換えの式。`some` は、その行に、引っ込めるものがあるか。`row` は、書き換える行の名前。 */
export function narrowed(row: string, parts: readonly RecordPart[]): { readonly extras: string; readonly description: string; readonly routeVersion: string; readonly some: string } {
  const paths = parts.flatMap((part) => (part === 'description' ? [] : [`'$.${RECORD_EXTRA_OF[part]}', NULL`]));
  return {
    extras: paths.length === 0 ? `${row}.extras` : `json_set(${row}.extras, ${paths.join(', ')})`,
    description: parts.includes('description') ? 'NULL' : `${row}.description`,
    routeVersion: parts.includes('route') ? 'NULL' : `${row}.route_version`,
    some: `(${['0', ...parts.map((part) => shows(row, part))].join(' OR ')})`,
  };
}
