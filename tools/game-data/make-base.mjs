// はじめの表（packages/domain/src/catalogBase.ts）に、公開の一覧から、名指ししたものを、足す・直す（DK-0099）。手元の PC で、人（か、開発のAI）が走らせる。
//
// 使い方（リポジトリの根で）：
//   node tools/game-data/make-base.mjs <4つのファイルを置いたフォルダ> [<種類>:<番号>[=<分け>] …]
//     4つのファイル：avatars.json・weapons.json・relics.json・locs.json（取り方は、apps/server/src/catalog/watch.ts の `SOURCE_URL` と同じ所から）。
//     名指し：`weapon:11401`・`character:10000089=limited5`・`artifactSet:15001`。★5 の、キャラと武器には、金数の分け（limited5・standard5・other）を
//     付ける（表にあるものを直すときは、省けば、今のまま）。
//   名指しが無ければ、何も書かない。どちらのときも、表と違うままのものを、種類と ★ によらず、全部出す。
//
// - 名指ししないものは、書かない：取得元には、まだゲームに出ていないものも、載っている。
// - ふだんの新しいものは、この道具では足さない（サーバーが見つけて、管理者が承認する。DK-0101）。
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CATALOG_BASE } from '../../packages/domain/src/catalogBase.ts'

export const BASE_FILE = fileURLToPath(new URL('../../packages/domain/src/catalogBase.ts', import.meta.url))

const COSTS = ['limited5', 'standard5', 'other']
const idOf = ({ kind, key }) => `${kind}:${key}`

const literal = (value) => (typeof value === 'string' ? `'${value.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'` : String(value))
/** 表のファイルの1行の、中身。金数の分けは、★5 だけに書く（★4 以下は、いつも `other`）。 */
function rowOf({ kind, key, name, element, weaponType, icon, rarity }, cost) {
  const middle = { character: [element, weaponType, icon, rarity], weapon: [weaponType, icon, rarity], artifactSet: [icon] }[kind]
  return `[${[key, name.ja, name.en, ...middle, ...(rarity === 5 && cost !== undefined ? [cost] : [])].map(literal).join(', ')}]`
}

/** はじめの表の、ファイルの中身。 */
export function baseText(entries) {
  const rows = [...entries].sort((a, b) => (a.key < b.key ? -1 : 1))
  const of = (kind) => rows.filter((entry) => entry.kind === kind).map((entry) => `  ${rowOf(entry, entry.cost)},`).join('\n')
  return `// はじめの表（DK-0099）。tools/game-data/make-base.mjs が書く。手で直さない（直すのは、管理者の承認。表の上に重なる）。
//
// ゲームの中の名前は、ゲームの権利者のもの（LICENSING.md の「外の素材」）。このリポジトリのライセンスの対象ではない。
import type { CatalogEntry, Element, WeaponType } from './catalog.ts';
import type { CostClass } from './cost.ts';

type Cost = readonly [cost?: CostClass];
type CharacterRow = readonly [key: string, ja: string, en: string, element: Element | null, weaponType: WeaponType | null, icon: string, rarity: 4 | 5, ...Cost];
type WeaponRow = readonly [key: string, ja: string, en: string, weaponType: WeaponType, icon: string, rarity: 1 | 2 | 3 | 4 | 5, ...Cost];
type ArtifactSetRow = readonly [key: string, ja: string, en: string, icon: string];

const CHARACTERS: readonly CharacterRow[] = [
${of('character')}
];

const WEAPONS: readonly WeaponRow[] = [
${of('weapon')}
];

const ARTIFACT_SETS: readonly ArtifactSetRow[] = [
${of('artifactSet')}
];

/** はじめの表。形は、\`catalogEntrySchema\` のとおり（試験が、1行ずつ通す）。 */
export const CATALOG_BASE = [
  ...CHARACTERS.map(([key, ja, en, element, weaponType, icon, rarity, cost = 'other']) => ({ kind: 'character', key, name: { ja, en }, rarity, element, weaponType, icon, cost })),
  ...WEAPONS.map(([key, ja, en, weaponType, icon, rarity, cost = 'other']) => ({ kind: 'weapon', key, name: { ja, en }, rarity, weaponType, icon, cost })),
  ...ARTIFACT_SETS.map(([key, ja, en, icon]) => ({ kind: 'artifactSet', key, name: { ja, en }, icon })),
] as readonly unknown[] as readonly CatalogEntry[];
`
}

/**
 * 名指ししたものだけを、足す・差し替える。`entries`：今の表。`facts`：取得元から読んだもの（金数の分けは、無い）。`picks`：`<種類>:<番号>[=<分け>]` の並び。
 * できないものが1つでもあれば、訳を投げる。
 */
export function withPicks(entries, facts, picks) {
  const source = new Map(facts.map((entry) => [idOf(entry), entry]))
  const table = new Map(entries.map((entry) => [idOf(entry), entry]))
  const named = new Set()
  for (const pick of picks) {
    const [id, given, ...more] = pick.split('=')
    if (named.has(id) || more.length > 0) throw new Error(`1つのものに、名指しは1度、分けは1つだけです：${pick}`)
    named.add(id)
    const entry = source.get(id)
    if (entry === undefined) throw new Error(`取得元に、ありません：${id}`)
    if (entry.rarity !== 5 && given !== undefined) throw new Error(`金数の分けを付けられるのは、★5 の、キャラと武器だけです：${id}`)
    const cost = entry.rarity === 5 ? (given ?? table.get(id)?.cost) : 'other'
    if (!COSTS.includes(cost)) throw new Error(`★5 には、金数の分けを付けます（${COSTS.map((one) => `${id}=${one}`).join('・')}）`)
    table.set(id, entry.kind === 'artifactSet' ? entry : { ...entry, cost })
  }
  return [...table.values()]
}

/** 取得元にあって、表と違うもの（無いもの・中身の違うもの）を、1つずつ、1行で。 */
export function differences(entries, facts) {
  const table = new Map(entries.map((entry) => [idOf(entry), rowOf(entry)]))
  return facts.filter((entry) => table.get(idOf(entry)) !== rowOf(entry)).map((entry) => `${idOf(entry)} ${entry.name.ja}${entry.rarity === undefined ? '' : ` ★${entry.rarity}`}${table.has(idOf(entry)) ? '（中身が違う）' : '（表に無い）'}`)
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [folder, ...picks] = process.argv.slice(2)
  if (folder === undefined) {
    console.error('4つのファイル（avatars・weapons・relics・locs の .json）を置いた、フォルダを渡してください。')
    process.exit(2)
  }
  // 取得元の読み方は、ここで読み込む。頭で読み込むと、部品（node_modules）が要り、この道具の試験が、部品を入れない CI のジョブで落ちる。
  const { readSource, SOURCE_FILES } = await import('../../apps/server/src/catalog/source.ts')
  const read = readSource(Object.fromEntries(SOURCE_FILES.map((file) => [file, JSON.parse(readFileSync(join(folder, `${file}.json`), 'utf8'))])))
  if (read === null) {
    console.error('取得元の、上の作りが違うので、読めません。')
    process.exit(1)
  }
  const next = withPicks(CATALOG_BASE, read.facts, picks)
  if (picks.length > 0) writeFileSync(BASE_FILE, baseText(next))
  const rest = differences(next, read.facts)
  console.log([`書いたもの：${picks.length}`, `表と違うままのもの：${rest.length}`, ...rest, `読めないもの：${read.unreadable.length}`, ...read.unreadable].join('\n'))
}
