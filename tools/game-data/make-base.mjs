// はじめの表（packages/domain/src/catalogBase.ts）を、公開の一覧から作る（DK-0097）。手元の PC で、人（か、開発のAI）が走らせる。
//
// 使い方（リポジトリの根で）：
//   node tools/game-data/make-base.mjs <4つのファイルを置いたフォルダ>
//     avatars.json・weapons.json・relics.json・locs.json（取り方は、apps/server/src/catalog/watch.ts の `SOURCE_URL` と同じ所から）。
//   書き出したあと、★5 の、キャラと武器の一覧を、画面に出す（区分を、目で確かめるため）。
//
// - ふだんの新しいものは、この道具では足さない（サーバーが見つけて、管理者が承認する。DK-0099）。はじめの表を作り直すのは、承認した分が
//   増えて、端末に配る差が、大きくなったとき。作り直しても、サーバーが持つ承認が勝つ（はじめの表は、その下に敷くだけ）。
// - 限定か、恒常かは、取得元に無い。下の一覧（`STANDARD5`・`OUTSIDE_WISHES`）に書いたもののほかの ★5 は、限定として書く。
//   元は、ゲームの公開の事実（いつでも引ける祈願「奔走世間」の品ぞろえ。2026-12-23 に、有志の事典の一覧で確かめた）。
//   新しい ★5 が増えたら、出てきた一覧で、確かめる。
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readSource, SOURCE_FILES } from '../../apps/server/src/catalog/source.ts'

export const BASE_FILE = fileURLToPath(new URL('../../packages/domain/src/catalogBase.ts', import.meta.url))

/** 恒常の ★5（いつでも引ける祈願から出るもの）。 */
export const STANDARD5 = {
  // ジン・ディルック・七七・モナ・刻晴・ティナリ・ディシア・夢見月瑞希
  character: ['10000003', '10000016', '10000035', '10000041', '10000042', '10000069', '10000079', '10000109'],
  // 風鷹剣・天空の刃・天空の傲・狼の末路・天空の脊・和璞鳶・天空の巻・四風原典・天空の翼・アモスの弓
  weapon: ['11501', '11502', '12501', '12502', '13502', '13505', '14501', '14502', '15501', '15502'],
}

/** 祈願から出ない ★5（金数に数えない）。元素ごとに分かれるものは、枝番の無い番号で書く。 */
export const OUTSIDE_WISHES = {
  // 旅人（男・女）・アーロイ・ドール（男・女）
  character: ['10000005', '10000007', '10000062', '10000117', '10000118'],
  // 星鋒の剣（任務の配布）
  weapon: ['11521'],
}

/**
 * 取得元に載っていて、まだ、ゲームに出ていないもの（2026-12-23）。はじめの表に入れない（サーバーが見つけて、確認待ちに並べる）。
 * 美玉魚・炎烈獅牙・昆吾の堕龍・高価なオーブ。
 */
export const NOT_YET = { weapon: ['12505', '12438', '15504', '15505'] }

const listed = (list, { kind, key }) => (list[kind] ?? []).includes(key.split('-')[0])

/** 金数の分け。 */
export function costOf(facts) {
  if (facts.rarity !== 5 || listed(OUTSIDE_WISHES, facts)) return 'other'
  return listed(STANDARD5, facts) ? 'standard5' : 'limited5'
}

const literal = (value) => (typeof value === 'string' ? `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'` : String(value))
const rowOf = (values) => `  [${values.map(literal).join(', ')}],`

/** はじめの表の、ファイルの中身。`facts` は、読んだもの（取得元の並び）。 */
export function baseText(facts) {
  const rows = facts.filter((entry) => !listed(NOT_YET, entry)).sort((a, b) => (a.key < b.key ? -1 : 1))
  const of = (kind) => rows.filter((entry) => entry.kind === kind)
  // ★4 以下の分けは、いつも `other` なので、書かない。
  const cost = (entry) => (entry.rarity === 5 ? [costOf(entry)] : [])
  return `// はじめの表（DK-0097）。tools/game-data/make-base.mjs が作る。手で直さない（直すのは、管理者の承認。表の上に重なる）。
//
// ゲームの中の名前は、ゲームの権利者のもの（LICENSING.md の「外の素材」）。このリポジトリのライセンスの対象ではない。
import type { CatalogEntry, Element, WeaponType } from './catalog.ts';
import type { CostClass } from './cost.ts';

type Cost = readonly [cost?: CostClass];
type CharacterRow = readonly [key: string, ja: string, en: string, element: Element | null, weaponType: WeaponType | null, icon: string, rarity: 4 | 5, ...Cost];
type WeaponRow = readonly [key: string, ja: string, en: string, weaponType: WeaponType, icon: string, rarity: 1 | 2 | 3 | 4 | 5, ...Cost];
type ArtifactSetRow = readonly [key: string, ja: string, en: string, icon: string];

const CHARACTERS: readonly CharacterRow[] = [
${of('character').map((entry) => rowOf([entry.key, entry.name.ja, entry.name.en, entry.element, entry.weaponType, entry.icon, entry.rarity, ...cost(entry)])).join('\n')}
];

const WEAPONS: readonly WeaponRow[] = [
${of('weapon').map((entry) => rowOf([entry.key, entry.name.ja, entry.name.en, entry.weaponType, entry.icon, entry.rarity, ...cost(entry)])).join('\n')}
];

const ARTIFACT_SETS: readonly ArtifactSetRow[] = [
${of('artifactSet').map((entry) => rowOf([entry.key, entry.name.ja, entry.name.en, entry.icon])).join('\n')}
];

/** はじめの表。形は、\`catalogEntrySchema\` のとおり（試験が、1行ずつ通す）。 */
export const CATALOG_BASE = [
  ...CHARACTERS.map(([key, ja, en, element, weaponType, icon, rarity, cost = 'other']) => ({ kind: 'character', key, name: { ja, en }, rarity, element, weaponType, icon, cost })),
  ...WEAPONS.map(([key, ja, en, weaponType, icon, rarity, cost = 'other']) => ({ kind: 'weapon', key, name: { ja, en }, rarity, weaponType, icon, cost })),
  ...ARTIFACT_SETS.map(([key, ja, en, icon]) => ({ kind: 'artifactSet', key, name: { ja, en }, icon })),
] as readonly unknown[] as readonly CatalogEntry[];
`
}

const NAMES = { limited5: '限定', standard5: '恒常', other: '数えない' }

/** ★5 の一覧（区分を、目で確かめるため）。元素ごとに分かれるものは、1行にまとめる。 */
export function fiveStars(facts) {
  const rows = facts.filter((entry) => entry.rarity === 5 && !entry.key.includes('-') && !listed(NOT_YET, entry))
  return ['character', 'weapon'].flatMap((kind) => ['standard5', 'other', 'limited5'].map((cost) => {
    const names = rows.filter((entry) => entry.kind === kind && costOf(entry) === cost).map((entry) => entry.name.ja)
    return `${kind === 'character' ? 'キャラ' : '武器'}・${NAMES[cost]}（${names.length}）：${names.join('、')}`
  }))
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const folder = process.argv[2]
  if (folder === undefined) {
    console.error('4つのファイル（avatars・weapons・relics・locs の .json）を置いた、フォルダを渡してください。')
    process.exit(2)
  }
  const read = readSource(Object.fromEntries(SOURCE_FILES.map((file) => [file, JSON.parse(readFileSync(join(folder, `${file}.json`), 'utf8'))])))
  if (read === null || read.unreadable.length > 0) {
    console.error('読めないものがあるので、書き出しません。', read?.unreadable ?? '上の作りが、違います。')
    process.exit(1)
  }
  writeFileSync(BASE_FILE, baseText(read.facts))
  console.log(fiveStars(read.facts).join('\n'))
}
