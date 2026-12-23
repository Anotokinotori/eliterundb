// ゲームの中のものの表（DK-0099）。
import { describe, expect, it, test } from 'vitest';
import { catalogEntrySchema, catalogFactsSchema, catalogId, catalogOf, characterKeyOf, type CatalogEntry, type CharacterEntry, type WeaponEntry } from './catalog.ts';
import { CATALOG_BASE } from './catalogBase.ts';
import { teamCost } from './cost.ts';
import { artifactSetKeySchema, characterKeySchema, weaponKeySchema } from './game.ts';
import { teamOf } from './testing.ts';

const c = (key: string) => characterKeySchema.parse(key);
const w = (key: string) => weaponKeySchema.parse(key);
const s = (key: string) => artifactSetKeySchema.parse(key);
const entry = (value: object): CatalogEntry => catalogEntrySchema.parse(value);

const FURINA = { kind: 'character', key: '10000089', name: { ja: 'フリーナ', en: 'Furina' }, rarity: 5, element: 'hydro', weaponType: 'sword', icon: 'UI_AvatarIcon_Furina', cost: 'limited5' };
const SWORD = { kind: 'weapon', key: '11512', name: { ja: '静水流転の輝き', en: 'Splendor of Tranquil Waters' }, rarity: 5, weaponType: 'sword', icon: 'UI_EquipIcon_Sword_Regalis', cost: 'limited5' };
const SET = { kind: 'artifactSet', key: '15001', name: { ja: '剣闘士のフィナーレ', en: "Gladiator's Finale" }, icon: 'UI_RelicIcon_15001_4' };

describe('表の1行の形', () => {
  it('キャラ・武器・セットを通す。元素と武器の種類が、決まっていないキャラも', () => {
    for (const value of [FURINA, SWORD, SET, { ...FURINA, element: null, weaponType: null }]) expect(catalogEntrySchema.parse(value)).toStrictEqual(value);
  });

  it('欠けた項目・知らない語・合わない名前を、断る', () => {
    for (const key of Object.keys(FURINA)) expect(catalogEntrySchema.safeParse({ ...FURINA, [key]: undefined }).success, key).toBe(false);
    for (const key of Object.keys(SWORD)) expect(catalogEntrySchema.safeParse({ ...SWORD, [key]: undefined }).success, key).toBe(false);
    for (const key of Object.keys(SET)) expect(catalogEntrySchema.safeParse({ ...SET, [key]: undefined }).success, key).toBe(false);
    const wrong = [{ name: { ja: '', en: 'x' } }, { name: { ja: 'あ' } }, { name: { ja: 'あ\n', en: 'x' } }, { rarity: 3 }, { rarity: 6 }, { element: 'fire' }, { weaponType: 'gun' }, { icon: '../x' }, { icon: 'https://example.com/UI_a.png' }, { cost: 'free' }, { key: 'a b' }];
    for (const part of wrong) expect(catalogEntrySchema.safeParse({ ...FURINA, ...part }).success, JSON.stringify(part)).toBe(false);
    expect(catalogEntrySchema.safeParse({ ...SWORD, weaponType: null }).success).toBe(false);
  });

  it('★4 以下は、金数に数える分けにできない', () => {
    for (const value of [FURINA, SWORD]) {
      expect(catalogEntrySchema.safeParse({ ...value, rarity: 4 }).success).toBe(false);
      expect(catalogEntrySchema.safeParse({ ...value, rarity: 4, cost: 'standard5' }).success).toBe(false);
      expect(catalogEntrySchema.safeParse({ ...value, rarity: 4, cost: 'other' }).success).toBe(true);
    }
  });

  it('知らない項目は、落として通す（新しい版のサーバーの答えを、前の版の画面が読む）', () => {
    expect(catalogEntrySchema.parse({ ...FURINA, since: '4.2', name: { ...FURINA.name, ko: 'x' } })).toStrictEqual(FURINA);
  });

  it('取得元から分かる分には、金数の分けが無い', () => {
    const { cost: _cost, ...facts } = FURINA;
    expect(catalogFactsSchema.parse(FURINA)).toStrictEqual(facts);
  });
});

describe('表を作る', () => {
  it('種類ごとに引ける。無ければ null。金数の分けも、同じ表から', () => {
    const catalog = catalogOf([entry(SWORD), entry(FURINA), entry(SET)]);
    expect(catalog.character(c('10000089'))?.name.ja).toBe('フリーナ');
    expect(catalog.weapon(w('11512'))?.name.en).toBe('Splendor of Tranquil Waters');
    expect(catalog.artifactSet(s('15001'))?.icon).toBe('UI_RelicIcon_15001_4');
    expect([catalog.character(c('10000090')), catalog.weapon(w('10000089')), catalog.artifactSet(s('11512'))]).toStrictEqual([null, null, null]);
    expect([catalog.costs.character(c('10000089')), catalog.costs.weapon(w('11512')), catalog.costs.character(c('1')), catalog.costs.weapon(w('1'))]).toStrictEqual(['limited5', 'limited5', null, null]);
  });

  it('同じ名前は、あとの層が勝つ。種類が違えば、番号が同じでも、別のもの', () => {
    const catalog = catalogOf([entry(FURINA), entry(SWORD)], [entry({ ...FURINA, cost: 'standard5' }), entry({ ...SET, key: '11512' })]);
    expect(catalog.costs.character(c('10000089'))).toBe('standard5');
    expect(catalog.characters).toHaveLength(1);
    expect(catalog.weapon(w('11512'))?.name.ja).toBe('静水流転の輝き');
    expect(catalog.artifactSet(s('11512'))?.name.ja).toBe('剣闘士のフィナーレ');
    expect(catalogId(entry(SWORD))).not.toBe(catalogId(entry({ ...SET, key: '11512' })));
  });

  it('並びは、渡した順によらず、名前の順', () => {
    const keys = ['10000007', '10000005-502', '10000006', '10000005'];
    expect(catalogOf(keys.map((key) => entry({ ...FURINA, key }))).characters.map(({ key }) => key)).toStrictEqual(['10000005', '10000005-502', '10000006', '10000007']);
  });

  it('表に無いキャラがいると、金数は「少なくとも」になる。承認されて、表に載れば、数えきれる', () => {
    const team = teamOf('L2/L1').map((member) => ({ ...member, character: c('10000089'), weapon: member.weapon && { ...member.weapon, weapon: w('11512') } }));
    expect(teamCost(team, 'solo', catalogOf([entry(SWORD)]).costs)).toMatchObject({ character: 0, weapon: 1, exact: false });
    expect(teamCost(team, 'solo', catalogOf([entry(SWORD)], [entry(FURINA)]).costs)).toMatchObject({ character: 3, weapon: 1, exact: true });
  });
});

describe('ゲームの番号から、キャラの名前を作る', () => {
  it('ふつうのキャラは、番号のまま（天賦の組の番号は、見ない）', () => {
    expect([characterKeyOf(10000089, 8901), characterKeyOf(10000089, null), characterKeyOf(10000999, 99901)]).toStrictEqual(['10000089', '10000089', '10000999']);
  });

  it('旅人とドールは、元素ごと。元素の無い姿と、分からないときは、番号だけ', () => {
    const made = [
      [10000005, 502, '10000005-502'],
      [10000005, 501, '10000005'],
      [10000005, null, '10000005'],
      [10000007, 707, '10000007-707'],
      [10000007, 701, '10000007'],
      [10000117, 11703, '10000117-11703'],
      [10000117, 11701, '10000117'],
      [10000118, 11801, '10000118'],
    ] as const;
    for (const [avatar, depot, key] of made) expect(characterKeyOf(avatar, depot)).toBe(key);
  });
});

describe('はじめの表', () => {
  test('どの行も、形のとおり。名前（鍵）は、重ならない', () => {
    for (const row of CATALOG_BASE) expect(catalogEntrySchema.parse(row), JSON.stringify(row)).toStrictEqual(row);
    expect(new Set(CATALOG_BASE.map(catalogId)).size).toBe(CATALOG_BASE.length);
    const { characters, weapons, artifactSets } = catalogOf(CATALOG_BASE);
    for (const list of [characters, weapons, artifactSets]) expect(list.length).toBeGreaterThan(50);
  });

  test('★5 のほかは、金数に数えない。★5 で数えないのは、祈願から出ないもの', () => {
    const { characters, weapons } = catalogOf(CATALOG_BASE);
    const outside = [...characters, ...weapons].filter(({ rarity, cost }) => rarity === 5 && cost === 'other');
    expect([...new Set(outside.map(({ key }) => key.split('-')[0]))]).toStrictEqual(['10000005', '10000007', '10000062', '10000117', '10000118', '11521']);
  });

  test('恒常の ★5 は、これだけ。ほかの ★5 は、限定か、数えないもの', () => {
    const { characters, weapons } = catalogOf(CATALOG_BASE);
    const standard = (entries: readonly (CharacterEntry | WeaponEntry)[]) => entries.filter(({ cost }) => cost === 'standard5').map(({ name }) => name.ja);
    expect(standard(characters)).toStrictEqual(['ジン', 'ディルック', '七七', 'モナ', '刻晴', 'ティナリ', 'ディシア', '夢見月瑞希']);
    expect(standard(weapons)).toStrictEqual(['風鷹剣', '天空の刃', '天空の傲', '狼の末路', '天空の脊', '和璞鳶', '天空の巻', '四風原典', '天空の翼', 'アモスの弓']);
  });

  test('番号から作った名前で、引ける（旅人の、どの元素も。ふつうのキャラも）', () => {
    const catalog = catalogOf(CATALOG_BASE);
    expect(catalog.character(characterKeyOf(10000042, 4201))).toMatchObject({ name: { ja: '刻晴' }, element: 'electro', cost: 'standard5' });
    expect([501, 502, 503, 504, 505, 506, 507, 508].map((depot) => catalog.character(characterKeyOf(10000005, depot))?.element)).toStrictEqual([null, 'pyro', 'hydro', 'anemo', 'cryo', 'geo', 'electro', 'dendro']);
  });
});
