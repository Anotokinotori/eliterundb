// 敵の種類の、人に知らせること（DK-0117）。毎週の道具（make.ts）と、未分類の種類を並べる命令（list-kinds.ts）が、同じ見分け方を使う。
import type { ApprovedKinds, EnemyClass } from '@eliterundb/domain';
import type { EnemyProposal } from '@eliterundb/domain/enemyProposals';
import type { Official } from './official.ts';
import { type EnemiesRead, type EnemyKind, POINT_LABELS, readEnemies, readEnemyClasses, readMaps, readSheet } from './read.ts';

export const CLASS_WORDS: Readonly<Record<EnemyClass, string>> = { elite: '精鋭', normal: '普通', boss: 'ボス' };

/** 種類1つを、1行で：番号・名前・印の数（地図ごと）。`nameOf`：地図の番号を、名前にする。 */
export function kindLine(id: string, { name, marks }: EnemyKind, nameOf: (map: string) => string = (map) => `地図 ${map}`): string {
  const all = [...marks.values()].reduce((sum, count) => sum + count, 0);
  return `${id}${name === '' ? '（名前なし）' : `「${name}」`} 印 ${all}（${[...marks].map(([map, count]) => `${nameOf(map)} ${count}`).join('・')}）`;
}

/**
 * 公式の今と、追加の分類（管理者が承認した分か、AI の案）を比べて、人が見るもの。鍵 → 文。鍵が同じなら、同じこと（前に知らせたかを、これで見る）。
 * - `none`：公式の区分も、追加の分類も無い（そのまま、地図に出る）。
 * - `renamed`：公式の名前が変わったので、追加の分類を、使っていない（ほかの敵に、付け替わったかもしれない）。
 * - `differs`：公式が区分を付けて、追加の分類と違う（公式のとおりに出る）。
 * - `gone`：追加の分類があるのに、公式から消えた。
 */
export function kindNotices({ kinds, official, classes }: Pick<EnemiesRead, 'kinds' | 'official' | 'classes'>, extra: ApprovedKinds['kinds'], nameOf?: (map: string) => string): ReadonlyMap<string, string> {
  const notices = new Map<string, string>();
  for (const [id, kind] of kinds) {
    const [said, own] = [official.get(id), extra[id]];
    if (said === undefined && own !== undefined && own.name !== kind.name) notices.set(`renamed:${id}:${kind.name}`, `公式の名前が変わったので、追加の分類（${CLASS_WORDS[own.class]}）を、使っていない種類：${kindLine(id, kind, nameOf)}。前の名前は、「${own.name}」`);
    else if (said === undefined && !classes.has(id)) notices.set(`none:${id}`, `区分の無い種類（そのまま、出ます）：${kindLine(id, kind, nameOf)}`);
    else if (said !== undefined && own !== undefined && own.name === kind.name && own.class !== said) notices.set(`differs:${id}:${said}`, `公式の区分（${CLASS_WORDS[said]}。こちらを使います）が、追加の分類（${CLASS_WORDS[own.class]}）と違う種類：${kindLine(id, kind, nameOf)}`);
  }
  for (const [id, own] of Object.entries(extra)) if (!kinds.has(id)) notices.set(`gone:${id}`, `追加の分類（${CLASS_WORDS[own.class]}）があるのに、公式から消えた種類：${id}「${own.name}」`);
  return notices;
}

/**
 * 公式の今と、AI の案（packages/domain/src/enemyProposals.ts）を比べて、次に調べるもの・直すものを、行で返す。公式のデータだけを見る
 * （サイトにも、置き場所にも、聞かない）。印の場所は、出さない。
 */
export async function listKinds(official: Pick<Official, 'data'>, proposals: readonly EnemyProposal[]): Promise<readonly string[]> {
  const how = readEnemyClasses(await official.data('v2/map/label/tree', '2'));
  const names = new Map<string, string>();
  const lists = new Map<string, { data: unknown; floors: ReadonlySet<string> }>();
  for (const id of readMaps(await official.data('v1/map/list', '2'))) {
    names.set(id, readSheet(await official.data('v3/map/info', id), id).name);
    lists.set(id, { data: await official.data('v3/map/point/list', id, POINT_LABELS.enemies), floors: new Set() });
  }
  const nameOf = (map: string): string => `${names.get(map)}`;
  const read = readEnemies(lists, how, {}, new Map());
  const proposed = new Map(proposals.map((one) => [one.id, one]));
  const without = [...read.kinds].filter(([id]) => !read.official.has(id));
  const lineOf = ([id, kind]: readonly [string, EnemyKind]): string => {
    const name = proposed.get(id)?.name;
    return `${kindLine(id, kind, nameOf)}${name === undefined || name === kind.name ? '' : `。案の名前は、「${name}」`} ${kind.url ?? '絵なし'}`;
  };
  const extra = Object.fromEntries(proposals.flatMap(({ id, name, class: said }) => (said === null ? [] : [[id, { name, class: said }]])));
  const notices = [...kindNotices(read, extra, nameOf)].flatMap(([key, line]) => (key.startsWith('none:') ? [] : [line]));
  const section = (title: string, lines: readonly string[]): readonly string[] => [`${title}（${lines.length}）${lines.length === 0 ? '' : '：'}`, ...lines.map((line) => `- ${line}`)];
  return [
    `公式の敵の種類 ${read.kinds.size}。公式の区分あり ${read.official.size}・なし ${without.length}。案 ${proposals.length}（うち、公式が、あとから区分を付けたもの ${proposals.filter(({ id }) => read.official.has(id)).length}）。`,
    ...section('まだ調べていない種類', without.filter(([id]) => !proposed.has(id)).map(lineOf)),
    ...section('調べて、分けずに残した種類', without.filter(([id]) => proposed.get(id)?.class === null).map(lineOf)),
    ...section('案と、公式の今が、合わない種類', notices),
  ];
}
