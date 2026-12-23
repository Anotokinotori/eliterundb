// はじめの表を作る道具（make-base.mjs。DK-0097）の試験。取得元のファイルは、置いていない（作り物の行と、今の、はじめの表で見る）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { CATALOG_BASE } from '../../packages/domain/src/catalogBase.ts'
import { BASE_FILE, baseText, costOf, fiveStars, NOT_YET, OUTSIDE_WISHES, STANDARD5 } from './make-base.mjs'

/** 取得元から読んだ形（金数の分けが無い）に戻す。 */
const factsOf = ({ cost: _cost, ...facts }) => facts
const FACTS = CATALOG_BASE.map(factsOf)
const nameOf = (kind) => (key) => CATALOG_BASE.find((entry) => entry.kind === kind && entry.key === key)?.name.ja

test('今の、はじめの表は、この道具が書いたまま（手で直していない）。並びが違っても、同じものを書く', () => {
  const now = readFileSync(BASE_FILE, 'utf8').replaceAll('\r\n', '\n')
  assert.equal(baseText(FACTS), now)
  assert.equal(baseText(FACTS.toReversed()), now)
})

test('引用符と、逆斜線のある名前を、そのまま読める形で書く', () => {
  const text = baseText([{ kind: 'artifactSet', key: '15999', name: { ja: "a'b\\c", en: "Wanderer's" }, icon: 'UI_RelicIcon_15999_4' }])
  assert.ok(text.includes(String.raw`  ['15999', 'a\'b\\c', 'Wanderer\'s', 'UI_RelicIcon_15999_4'],`))
})

test('★5 の分け：恒常と、祈願の外は、一覧のとおり。元素ごとに分かれるものも、同じ。ほかの ★5 は、限定。★4 以下は、数えない', () => {
  assert.deepEqual(STANDARD5.character.map(nameOf('character')), ['ジン', 'ディルック', '七七', 'モナ', '刻晴', 'ティナリ', 'ディシア', '夢見月瑞希'])
  assert.deepEqual(STANDARD5.weapon.map(nameOf('weapon')), ['風鷹剣', '天空の刃', '天空の傲', '狼の末路', '天空の脊', '和璞鳶', '天空の巻', '四風原典', '天空の翼', 'アモスの弓'])
  assert.deepEqual(OUTSIDE_WISHES.character.map(nameOf('character')), ['旅人', '旅人', 'アーロイ', 'ドール（男）', 'ドール（女）'])
  assert.deepEqual(OUTSIDE_WISHES.weapon.map(nameOf('weapon')), ['星鋒の剣'])
  for (const entry of CATALOG_BASE) if (entry.kind !== 'artifactSet') assert.equal(entry.cost, costOf(factsOf(entry)), entry.name.ja)
  assert.equal(costOf({ kind: 'character', key: '10000005-502', rarity: 5 }), 'other')
  // 同じ番号でも、種類が違えば、別のもの。
  assert.equal(costOf({ kind: 'weapon', key: '10000003', rarity: 5 }), 'limited5')
  assert.equal(costOf({ kind: 'weapon', key: '11501', rarity: 4 }), 'other')
})

test('まだ出ていないものは、書かない。一覧にも、出さない', () => {
  const later = NOT_YET.weapon.map((key) => ({ kind: 'weapon', key, name: { ja: `まだ${key}`, en: 'Later' }, rarity: 5, weaponType: 'sword', icon: 'UI_EquipIcon_Sword_Later' }))
  assert.equal(baseText([...FACTS, ...later]), baseText(FACTS))
  assert.deepEqual(fiveStars([...FACTS, ...later]), fiveStars(FACTS))
})

test('目で確かめる一覧：★5 の全部が、1度ずつ出る。元素ごとに分かれるものは、1行に', () => {
  const lines = fiveStars(FACTS)
  assert.deepEqual(lines.map((line) => line.split('：')[0]), ['キャラ・恒常（8）', 'キャラ・数えない（5）', 'キャラ・限定（63）', '武器・恒常（10）', '武器・数えない（1）', '武器・限定（67）'])
  const five = CATALOG_BASE.filter((entry) => entry.rarity === 5 && !entry.key.includes('-')).map((entry) => entry.name.ja)
  assert.deepEqual(lines.flatMap((line) => line.split('：')[1].split('、')).sort(), five.sort())
})
