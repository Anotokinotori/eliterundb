import { type CatalogEntry, catalogOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { describe, expect, it, vi } from 'vitest';
import type { CatalogShown } from './catalog.ts';
import { FakeClock, tick } from './fakes.ts';
import type { Material } from './materials.ts';
import { Pictures } from './pictures.ts';

// 画像の引き方の、画面の側（DK-0102・DK-0104・DK-0106）。止めているか（materials.ts）と、表は、にせもの。

const PLACE = 'https://pictures.some-name.workers.dev';
const NEW = { kind: 'character', key: '10000999', name: { ja: '試験の人', en: 'Test Person' }, rarity: 5, element: 'geo', weaponType: 'polearm', icon: 'UI_AvatarIcon_Test', cost: 'limited5' } as unknown as CatalogEntry;
const character = (key: string) => ({ kind: 'character', key: key as never }) as const;
const weapon = (key: string) => ({ kind: 'weapon', key: key as never }) as const;
const artifactSet = (key: string) => ({ kind: 'artifactSet', key: key as never }) as const;
const AYAKA = character('10000002');

/** 変わったら知らせる、にせもの。 */
function told() {
  const heard = new Set<() => void>();
  return {
    heard,
    tell: () => heard.forEach((one) => one()),
    subscribe: (one: () => void) => {
      heard.add(one);
      return () => void heard.delete(one);
    },
  };
}

function bench({ hostname = 'www.some-name.workers.dev' } = {}) {
  const shelf = { now: { version: null, catalog: catalogOf(CATALOG_BASE) } as CatalogShown, ...told() };
  const switches = { off: new Set<Material>(), ...told() };
  const pictures = new Pictures({ clock: new FakeClock(0), memory: null, catalog: { shown: () => shelf.now, subscribe: shelf.subscribe, renew: () => Promise.resolve('same') }, materials: { on: (material) => !switches.off.has(material), subscribe: switches.subscribe }, hostname });
  return { shelf, switches, pictures };
}

describe('場所を引く', () => {
  it('表のものの、使う形の画像の場所を返す。聖遺物は、部位も', () => {
    const { src } = bench().pictures.shown();
    expect(src(AYAKA, 'small')).toBe(`${PLACE}/small/UI_AvatarIcon_Ayaka.webp`);
    expect(src(AYAKA, 'tall')).toBe(`${PLACE}/tall/UI_Gacha_AvatarIcon_Ayaka.webp`);
    expect(src(weapon('15502'), 'large')).toBe(`${PLACE}/large/UI_EquipIcon_Bow_Amos.webp`);
    expect(src(artifactSet('15001'), 'small')).toBe(`${PLACE}/small/UI_RelicIcon_15001_4.webp`);
    expect(src(artifactSet('15001'), 'small', 'circlet')).toBe(`${PLACE}/small/UI_RelicIcon_15001_3.webp`);
  });

  it('表に無いもの（承認の前のもの）・作っていない形・置き場所の分からない住所では、空の文字', () => {
    const { src } = bench().pictures.shown();
    expect([src(character('10000999'), 'small'), src(weapon('99999'), 'small'), src(artifactSet('99999'), 'small'), src(character('10000005'), 'tall'), src(weapon('15502'), 'tall')]).toStrictEqual(['', '', '', '', '']);
    for (const hostname of ['', 'example.com', '127.0.0.1']) expect(bench({ hostname }).pictures.shown().src(AYAKA, 'small'), hostname).toBe('');
    expect(bench({ hostname: 'localhost' }).pictures.shown().src(AYAKA, 'small')).toBe('http://localhost:8281/small/UI_AvatarIcon_Ayaka.webp');
  });

  it('表が変わると、知らせて、新しいものも引ける。変わるまでは、同じ値を返す', () => {
    const { shelf, switches, pictures } = bench();
    const heard = vi.fn();
    const held = switches.heard.size;
    const forget = pictures.subscribe(heard);
    const before = pictures.shown();
    expect(pictures.shown()).toBe(before);
    shelf.now = { version: 'v1', catalog: catalogOf(CATALOG_BASE, [NEW]) };
    shelf.tell();
    expect(heard).toHaveBeenCalledTimes(1);
    expect(pictures.shown()).not.toBe(before);
    expect(pictures.shown().src(character('10000999'), 'small')).toBe(`${PLACE}/small/UI_AvatarIcon_Test.webp`);
    forget();
    expect([shelf.heard.size, switches.heard.size]).toStrictEqual([0, held]);
  });
});

it('配信を止めると、知らせて、どれも空の文字。戻すと、表を取り直してから、また引ける（pictures-return.test.ts）。地図だけを止めても、画像は、出る', async () => {
  const { switches, pictures } = bench();
  const heard = vi.fn();
  pictures.subscribe(heard);
  const all = () => [pictures.shown().src(AYAKA, 'small'), pictures.shown().src(AYAKA, 'tall'), pictures.shown().src(weapon('15502'), 'large')];
  const before = pictures.shown();
  switches.off.add('map');
  switches.tell();
  expect(pictures.shown()).toBe(before);
  switches.off.add('pictures');
  switches.tell();
  expect(all()).toStrictEqual(['', '', '']);
  expect(pictures.shown()).toBe(pictures.shown());
  switches.off.clear();
  switches.tell();
  await tick();
  expect(all().every((src) => src.startsWith(PLACE))).toBe(true);
  expect(heard).toHaveBeenCalledTimes(4);
});
