import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { catalogId } from '@eliterundb/domain';
import { describe, expect, test } from 'vitest';
import { factsText } from './entries.ts';
import { type FakeData, fakeData } from './fake-source.ts';
import { readSource, type SourceData } from './source.ts';

// 取得元の中身を、表の形に読む（DK-0101）。取得元は、作り物（fake-source.ts）。本物を読むのは、tools/game-data/make-base.mjs（手元で走らせる）。

const FURINA = '10000089';
const SWORD = '11512';
const SET = '15001';
const textMap = (data: FakeData, lang: string) => data.locs[lang] as Record<string, unknown>;

/** 作り物を1か所直して、読む。 */
function readAfter(change: (data: FakeData) => void) {
  const data = fakeData();
  change(data);
  const read = readSource(data as SourceData);
  if (read === null) throw new Error('not readable');
  return { ...read, ids: new Set(read.facts.map(catalogId)) };
}
const rowOf = (data: FakeData, id: string): Record<string, unknown> => (id === SET ? data.relics.Sets : id === SWORD ? data.weapons : data.avatars)[id] ?? {};

test('はじめの表と同じ中身の取得元は、全部の行が、はじめの表のとおりに読める', () => {
  const { facts, unreadable } = readAfter(() => undefined);
  expect(unreadable).toStrictEqual([]);
  expect(facts.map(factsText).sort()).toStrictEqual(CATALOG_BASE.map(factsText).sort());
});

describe('1つだけ、形が違う：その1つだけが、読めないものに並び、ほかは、読める', () => {
  const broken: readonly (readonly [string, string, (row: Record<string, unknown>, data: FakeData) => void])[] = [
    ['キャラの名前の番号が無い', `character:${FURINA}`, (row) => delete row['NameTextMapHash']],
    ['日本語の名前が無い', `character:${FURINA}`, (row, data) => delete textMap(data, 'ja')[String(row['NameTextMapHash'])]],
    ['英語の名前が無い', `character:${FURINA}`, (row, data) => delete textMap(data, 'en')[String(row['NameTextMapHash'])]],
    ['名前が空', `character:${FURINA}`, (row, data) => (textMap(data, 'ja')[String(row['NameTextMapHash'])] = '')],
    ['名前が文字でない', `character:${FURINA}`, (row, data) => (textMap(data, 'ja')[String(row['NameTextMapHash'])] = 5)],
    ['名前の番号が、どの物にもある名前', `character:${FURINA}`, (row) => (row['NameTextMapHash'] = 'constructor')],
    ['知らない元素', `character:${FURINA}`, (row) => (row['Element'] = 'Light')],
    ['元素の欄が無い', `character:${FURINA}`, (row) => delete row['Element']],
    ['元素があるのに、武器の種類が無い', `character:${FURINA}`, (row) => delete row['WeaponType']],
    ['知らない武器の種類', `character:${FURINA}`, (row) => (row['WeaponType'] = 'WEAPON_GUN')],
    ['知らないレア度', `character:${FURINA}`, (row) => (row['QualityType'] = 'QUALITY_BLUE')],
    ['絵の場所が、違う形', `character:${FURINA}`, (row) => (row['SideIconName'] = 'https://example.com/UI_AvatarIcon_Side_Furina.png')],
    ['横顔でない絵の名前', `character:${FURINA}`, (row) => (row['SideIconName'] = '/ui/UI_AvatarIcon_Furina.png')],
    ['武器の種類の数が、知らないもの', `weapon:${SWORD}`, (row) => (row['WeaponType'] = 9)],
    ['武器のレア度が無い', `weapon:${SWORD}`, (row) => delete row['Rarity']],
    ['武器の絵が無い', `weapon:${SWORD}`, (row) => delete row['Icon']],
    ['セットの名前が無い', `artifactSet:${SET}`, (row) => delete row['Name']],
    ['セットの聖遺物が無い（絵が、分からない）', `artifactSet:${SET}`, (_row, data) => (delete data.relics.Items[`${SET}1`], delete data.relics.Items[`${SET}2`])],
  ];
  test.each(broken)('%s', (_name, id, change) => {
    const { facts, ids, unreadable } = readAfter((data) => change(rowOf(data, id.split(':')[1] ?? ''), data));
    expect(unreadable).toStrictEqual([id]);
    expect(ids.has(id)).toBe(false);
    expect(facts).toHaveLength(CATALOG_BASE.length - 1);
  });

  test('枝番の付くはずのないキャラの枝番・番号でない鍵・物でない行は、読めない', () => {
    const { facts, unreadable } = readAfter((data) => {
      data.avatars['10000089-8902'] = { ...data.avatars[FURINA] };
      data.avatars['x'.repeat(80)] = { ...data.avatars[FURINA] };
      data.weapons['11999'] = null as never;
      data.relics.Sets['15999'] = [] as never;
    });
    expect(unreadable).toStrictEqual(['character:10000089-8902', `character:${'x'.repeat(32)}`, 'weapon:11999', 'artifactSet:15999']);
    expect(facts).toHaveLength(CATALOG_BASE.length);
  });

  test('番号の形でない鍵は、ほかの欄がそろっていても、どの種類でも、読めない。様子に出す番号に、改行や記号は、残らない', () => {
    const odd = [['999', '999'], ['111111111', '111111111'], ['011512', '011512'], ['abc-DEF_9', 'abc-DEF_9'], ['11512 ', '11512?'], ['11512-502', '11512-502'], ['1\n確認待ち：0', '1??????0']] as const;
    const { facts, unreadable } = readAfter((data) => {
      for (const [i, [id]] of odd.entries()) {
        data.avatars[id] = { ...data.avatars[FURINA] };
        data.weapons[id] = { ...data.weapons[SWORD] };
        data.relics.Sets[id] = { ...data.relics.Sets[SET] };
        data.relics.Items[`9${i}`] = { SetId: id, EquipType: 4, Icon: '/ui/UI_RelicIcon_15001_4.png' };
      }
    });
    expect(facts).toHaveLength(CATALOG_BASE.length);
    expect(unreadable).toStrictEqual(['character', 'weapon', 'artifactSet'].flatMap((kind) => odd.map(([, shown]) => `${kind}:${shown}`)));
  });

  test('キャラの番号も、うしろの番号も、先頭に 0 が付いた形は、読めない', () => {
    const { facts, unreadable } = readAfter(({ avatars }) => {
      for (const id of ['00000089', '10000005-0502', '10000005-0', '10000005-']) avatars[id] = { ...avatars['10000005-502'] };
    });
    expect([facts.length, unreadable]).toStrictEqual([CATALOG_BASE.length, ['character:00000089', 'character:10000005-0502', 'character:10000005-0', 'character:10000005-']]);
  });

  test('番号の桁が、今より1つ少なくても・多くても、読める', () => {
    const { ids, unreadable } = readAfter((data) => {
      for (const id of ['9999', '100001', '99999999']) data.weapons[id] = { ...data.weapons[SWORD] };
    });
    expect([ids.has('weapon:9999'), ids.has('weapon:100001'), ids.has('weapon:99999999'), unreadable]).toStrictEqual([true, true, true, []]);
  });
});

test('旅人の、枝番の無い行と、元素の無い枝番の行は、同じ1つになる', () => {
  const { facts } = readAfter((data) => {
    data.avatars['10000005-501'] = { ...data.avatars['10000005'] };
  });
  expect(facts.filter(({ key }) => key.startsWith('10000005'))).toHaveLength(8);
});

test('セットの絵は、花。花の無いセットは、部位の順で、はじめにあるもの。表に無いセットの聖遺物は、見ない', () => {
  const { facts, unreadable } = readAfter((data) => {
    delete data.relics.Items['150012'];
    data.relics.Items['1'] = { SetId: 0, EquipType: 0, Rarity: 1, Icon: '/ui/UI_RelicIcon_0_4.png' };
    data.relics.Items['2'] = { SetId: 15000, EquipType: 0, Rarity: 1, Icon: '/ui/UI_RelicIcon_15000_4.png' };
    data.relics.Items['3'] = null as never;
  });
  const icons = new Map<string, string>(facts.map((entry) => [entry.key, entry.icon]));
  expect([icons.get('15001'), icons.get('15002')]).toStrictEqual(['UI_RelicIcon_15001_3', 'UI_RelicIcon_15002_4']);
  expect([unreadable, icons.has('0'), icons.has('15000')]).toStrictEqual([[], false, false]);
});

test('上の作りが違えば、null（一部だけを、読んだことにしない）', () => {
  const whole = fakeData() as SourceData;
  const relics = whole.relics as FakeData['relics'];
  const locs = whole.locs as FakeData['locs'];
  for (const value of [null, [], 'x', 5]) {
    for (const file of ['avatars', 'weapons', 'relics', 'locs'] as const) expect(readSource({ ...whole, [file]: value }), `${file} ${JSON.stringify(value)}`).toBeNull();
  }
  expect(readSource({ ...whole, relics: { Sets: relics.Sets } })).toBeNull();
  expect(readSource({ ...whole, relics: { Items: relics.Items } })).toBeNull();
  expect(readSource({ ...whole, locs: { ja: locs['ja'] } })).toBeNull();
  expect(readSource({ ...whole, locs: { en: locs['en'] } })).toBeNull();
});
