// 試験のための、取得元の作り物（DK-0101）。表の行から、取得元の4つのファイルの形を作る（本物の写しは、リポジトリに置かない）。
// 読み込むのは、試験（`*.test.ts`）だけ（apps/server/scripts/test-only.test.mjs が見る）。
import type { CatalogEntry, CatalogFacts } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { SOURCE_FILES, type SourceFile } from './source.ts';
import { type CatalogBindings, type Get, SOURCE_URL } from './watch.ts';

type Rows = Record<string, Record<string, unknown>>;
/** 作り物の、4つのファイルの中身（試験が、書き換える）。 */
export type FakeData = { avatars: Rows; weapons: Rows; relics: { Sets: Rows; Items: Rows }; locs: Record<string, Record<string, string>> };

const ELEMENTS = { pyro: 'Fire', hydro: 'Water', anemo: 'Wind', electro: 'Electric', dendro: 'Grass', cryo: 'Ice', geo: 'Rock' } as const;
const WEAPONS = { sword: ['WEAPON_SWORD_ONE_HAND', 1], claymore: ['WEAPON_CLAYMORE', 2], bow: ['WEAPON_BOW', 3], polearm: ['WEAPON_POLE', 4], catalyst: ['WEAPON_CATALYST', 5] } as const;

/** 表の行（はじめは、はじめの表の全部）を、取得元の形にする。`more` は、足す行（同じ名前なら、置き換える）。 */
export function fakeData(...more: readonly (CatalogEntry | CatalogFacts)[]): FakeData {
  const data: FakeData = { avatars: {}, weapons: {}, relics: { Sets: {}, Items: {} }, locs: { ja: {}, en: {} } };
  for (const entry of [...CATALOG_BASE, ...more]) {
    const hash = `9${CATALOG_KIND_NUMBER[entry.kind]}${entry.key.replace('-', '')}`;
    for (const lang of ['ja', 'en'] as const) (data.locs[lang] ??= {})[hash] = entry.name[lang];
    if (entry.kind === 'character') {
      data.avatars[entry.key] = {
        Element: entry.element === null ? 'None' : ELEMENTS[entry.element],
        ...(entry.weaponType === null ? {} : { WeaponType: WEAPONS[entry.weaponType][0] }),
        QualityType: entry.rarity === 5 ? 'QUALITY_ORANGE' : 'QUALITY_PURPLE',
        SideIconName: `/ui/${entry.icon.replace('UI_AvatarIcon_', 'UI_AvatarIcon_Side_')}.png`,
        NameTextMapHash: Number(hash),
        Costumes: {},
      };
    } else if (entry.kind === 'weapon') {
      data.weapons[entry.key] = { Rarity: entry.rarity, WeaponType: WEAPONS[entry.weaponType][1], Icon: `/ui/${entry.icon}.png`, AwakenIcon: `/ui/${entry.icon}_Awaken.png`, NameTextMapHash: Number(hash) };
    } else {
      data.relics.Sets[entry.key] = { Name: Number(hash) };
      data.relics.Items[`${entry.key}1`] = { SetId: Number(entry.key), EquipType: 4, Rarity: 5, Icon: `/ui/${entry.icon.replace(/_\d$/, '_3')}.png` };
      data.relics.Items[`${entry.key}2`] = { SetId: Number(entry.key), EquipType: 0, Rarity: 5, Icon: `/ui/${entry.icon}.png` };
    }
  }
  return data;
}
const CATALOG_KIND_NUMBER = { character: 1, weapon: 2, artifactSet: 3 } as const;

/** 送られた要求を書き留めて、作り物を答える。`odd` のファイルは、そこに書いた答えを返す（投げさせることも、できる）。 */
export function fakeSource(data: FakeData, odd: Partial<Record<SourceFile, () => Response | Promise<Response>>> = {}) {
  const asked: { readonly url: string; readonly init: Parameters<Get>[1] }[] = [];
  const get: Get = async (url, init) => {
    asked.push({ url, init });
    const file = SOURCE_FILES.find((name) => url === `${SOURCE_URL}/${name}.json`);
    if (file === undefined) throw new Error('fake source: unexpected request');
    return odd[file]?.() ?? new Response(JSON.stringify(data[file]));
  };
  return { asked, get };
}

/** はじめの表に無い、試験のためのもの。 */
export const NEW_CHARACTER = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test' } as unknown as CatalogFacts;
export const NEW_WEAPON = { kind: 'weapon', key: '11999', name: { ja: '試験の剣', en: 'Test Sword' }, rarity: 4, weaponType: 'sword', icon: 'UI_EquipIcon_Sword_Test' } as unknown as CatalogFacts;
export const NEW_SET = { kind: 'artifactSet', key: '15999', name: { ja: '試験のセット', en: 'Test Set' }, icon: 'UI_RelicIcon_15999_4' } as unknown as CatalogFacts;

/** 取得元を見に行く入れ物の、作り物。呼ばれても、何もしない（時刻で動く処理の、ほかの段を見る試験が使う。外へ、要求を出さない）。 */
export const QUIET_WATCH: Required<CatalogBindings> = { CATALOG: { idFromName: (name) => name, get: () => ({ visit: () => Promise.resolve(null) }) } };
