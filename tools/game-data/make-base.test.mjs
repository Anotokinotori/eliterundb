// はじめの表に足す道具（make-base.mjs。DK-0099）の試験。取得元のファイルは、置いていない（作り物の行と、今の、はじめの表で見る）。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { CATALOG_BASE } from '../../packages/domain/src/catalogBase.ts'
import { BASE_FILE, baseText, differences, withPicks } from './make-base.mjs'

/** 取得元から読んだ形（金数の分けが無い）に戻す。 */
const factsOf = ({ cost: _cost, ...facts }) => facts
const FACTS = CATALOG_BASE.map(factsOf)
const PERSON = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test' }
const SWORD = { kind: 'weapon', key: '11999', name: { ja: '試験の剣', en: 'Test Sword' }, rarity: 4, weaponType: 'sword', icon: 'UI_EquipIcon_Sword_Test' }
const SET = { kind: 'artifactSet', key: '15999', name: { ja: '試験のセット', en: 'Test Set' }, icon: 'UI_RelicIcon_15999_4' }
const FURINA = { ...FACTS.find((entry) => entry.key === '10000089'), name: { ja: '別の名前', en: 'Furina' } }
/** はじめの表と同じ取得元に、新しいもの3つと、名前の変わったもの1つ。 */
const SOURCE = [...FACTS.filter((entry) => entry.key !== FURINA.key), FURINA, PERSON, SWORD, SET]
const added = (entries) => entries.filter((entry) => !CATALOG_BASE.includes(entry))

test('今の、はじめの表は、この道具が書いたまま（手で直していない）。並びが違っても、同じものを書く', () => {
  const now = readFileSync(BASE_FILE, 'utf8').replaceAll('\r\n', '\n')
  assert.equal(baseText(CATALOG_BASE), now)
  assert.equal(baseText(CATALOG_BASE.toReversed()), now)
})

test('引用符と、逆斜線のある名前を、そのまま読める形で書く。金数の分けは、★5 だけに書く', () => {
  const text = baseText([{ ...SET, name: { ja: "a'b\\c", en: "Wanderer's" } }, { ...PERSON, cost: 'limited5' }, { ...SWORD, cost: 'other' }])
  assert.ok(text.includes(String.raw`  ['15999', 'a\'b\\c', 'Wanderer\'s', 'UI_RelicIcon_15999_4'],`))
  assert.ok(text.includes("  ['10000999', '試験の人', 'Test Person', 'geo', 'polearm', 'UI_AvatarIcon_Test', 5, 'limited5'],\n"))
  assert.ok(text.includes("  ['11999', '試験の剣', 'Test Sword', 'sword', 'UI_EquipIcon_Sword_Test', 4],\n"))
})

test('足すのは、名指ししたものだけ。名指ししなければ、取得元に何があっても、表は変わらない', () => {
  assert.equal(baseText(withPicks(CATALOG_BASE, SOURCE, [])), baseText(CATALOG_BASE))
  assert.deepEqual(added(withPicks(CATALOG_BASE, SOURCE, ['weapon:11999'])), [{ ...SWORD, cost: 'other' }])
  assert.deepEqual(added(withPicks(CATALOG_BASE, SOURCE, ['character:10000999=standard5', 'artifactSet:15999'])), [{ ...PERSON, cost: 'standard5' }, SET])
})

test('表にあるものを直すときは、金数の分けは、省けば、今のまま。書けば、替わる', () => {
  const cost = CATALOG_BASE.find((entry) => entry.key === FURINA.key).cost
  assert.deepEqual(added(withPicks(CATALOG_BASE, SOURCE, ['character:10000089'])), [{ ...FURINA, cost }])
  assert.deepEqual(added(withPicks(CATALOG_BASE, SOURCE, ['character:10000089=other'])), [{ ...FURINA, cost: 'other' }])
  assert.equal(withPicks(CATALOG_BASE, SOURCE, ['character:10000089']).length, CATALOG_BASE.length)
})

test('できない名指しは、訳を投げる：取得元に無い・★5 に分けが無い・知らない分け・★4 以下やセットに分け', () => {
  const bad = [['weapon:11998', /取得元に、ありません：weapon:11998/], ['11999', /取得元に、ありません/], ['weapon:10000999', /取得元に、ありません/], ['character:10000999', /分けを付けます（character:10000999=limited5・/], ['character:10000999=限定', /分けを付けます/], ['weapon:11999=other', /★5 の、キャラと武器だけ/], ['artifactSet:15999=limited5', /★5 の、キャラと武器だけ/]]
  for (const [pick, reason] of bad) assert.throws(() => withPicks(CATALOG_BASE, SOURCE, ['weapon:11999', pick].slice(pick.includes('11999') ? 1 : 0)), reason, pick)
})

test('食い違う名指しは、どちらも採らずに、訳を投げる：同じものを2度・分けを2つ', () => {
  for (const picks of [['character:10000999=limited5', 'character:10000999=other'], ['weapon:11999', 'weapon:11999'], ['character:10000999=limited5=other']]) {
    assert.throws(() => withPicks(CATALOG_BASE, SOURCE, picks), /名指しは1度、分けは1つだけです：(character:10000999=|weapon:11999)/, picks.join(' '))
  }
})

test('表と違うままのものは、種類と ★ によらず、全部出る。足したものは、出ない', () => {
  assert.deepEqual(differences(CATALOG_BASE, FACTS), [])
  assert.deepEqual(differences(CATALOG_BASE, SOURCE), ['character:10000089 別の名前 ★5（中身が違う）', 'character:10000999 試験の人 ★5（表に無い）', 'weapon:11999 試験の剣 ★4（表に無い）', 'artifactSet:15999 試験のセット（表に無い）'])
  assert.deepEqual(differences(withPicks(CATALOG_BASE, SOURCE, ['character:10000089', 'character:10000999=limited5', 'artifactSet:15999']), SOURCE), ['weapon:11999 試験の剣 ★4（表に無い）'])
})
