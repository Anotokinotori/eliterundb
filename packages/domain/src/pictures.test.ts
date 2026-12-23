import { describe, expect, test } from 'vitest';
import { CATALOG_BASE } from './catalogBase.ts';
import { ARTIFACT_SLOTS } from './game.ts';
import { PICTURE_FORMS, pictureFileOf, pictureFilesOf, picturePath, picturesOriginOf } from './pictures.ts';

const paths = (icon: string) => pictureFilesOf(icon).map(picturePath);

describe('絵の名前から作る、画像のファイル', () => {
  test('キャラは、顔の2つの形と、縦長の絵。旅人とドールには、縦長の絵が無い', () => {
    expect(paths('UI_AvatarIcon_Xx')).toEqual(['/small/UI_AvatarIcon_Xx.webp', '/large/UI_AvatarIcon_Xx.webp', '/tall/UI_Gacha_AvatarIcon_Xx.webp']);
    for (const name of ['PlayerBoy', 'PlayerGirl', 'MannequinBoy', 'MannequinGirl']) expect(paths(`UI_AvatarIcon_${name}`)).toEqual([`/small/UI_AvatarIcon_${name}.webp`, `/large/UI_AvatarIcon_${name}.webp`]);
  });

  test('武器は、2つの形', () => {
    expect(paths('UI_EquipIcon_Bow_Xx')).toEqual(['/small/UI_EquipIcon_Bow_Xx.webp', '/large/UI_EquipIcon_Bow_Xx.webp']);
  });

  test('聖遺物のセットは、花があれば、5つの部位の全部。冠だけのセットは、冠だけ', () => {
    expect(paths('UI_RelicIcon_99999_4').filter((path) => path.startsWith('/small/'))).toEqual([4, 2, 5, 1, 3].map((mark) => `/small/UI_RelicIcon_99999_${mark}.webp`));
    expect(paths('UI_RelicIcon_99999_4')).toHaveLength(10);
    expect(paths('UI_RelicIcon_99999_3')).toEqual(['/small/UI_RelicIcon_99999_3.webp', '/large/UI_RelicIcon_99999_3.webp']);
  });

  test('はじめの表の全部から作ると、道は、決めた形の字だけで、どの種類も、画像がある', () => {
    const all = new Set(CATALOG_BASE.flatMap(({ icon }) => paths(icon)));
    for (const path of all) expect(path).toMatch(/^\/(?:small|large|tall)\/UI_[A-Za-z0-9_]{1,80}\.webp$/);
    // 顔 128（縦長の絵は、4 少ない）・武器 255・聖遺物 61×5＋4（同じ絵を使うものは、1つに数える）。
    const count = (start: string) => [...all].filter((path) => path.startsWith(start)).length;
    expect([count('/small/UI_AvatarIcon_'), count('/tall/'), count('/small/UI_EquipIcon_'), count('/small/UI_RelicIcon_')]).toEqual([128, 124, 255, 309]);
    expect(count('/large/')).toBe(count('/small/'));
  });
});

describe('使う形から、画像1枚を引く', () => {
  test('引いたものは、作っているものの、どれか', () => {
    for (const icon of ['UI_AvatarIcon_Xx', 'UI_AvatarIcon_PlayerBoy', 'UI_EquipIcon_Bow_Xx', 'UI_RelicIcon_99999_4', 'UI_RelicIcon_99999_3']) {
      const made = paths(icon);
      for (const form of Object.keys(PICTURE_FORMS) as (keyof typeof PICTURE_FORMS)[]) {
        for (const slot of [undefined, ...ARTIFACT_SLOTS]) {
          const file = pictureFileOf(icon, form, slot);
          if (file !== null) expect(made).toContain(picturePath(file));
        }
      }
    }
  });

  test('キャラの顔と縦長・武器・聖遺物の部位', () => {
    expect(pictureFileOf('UI_AvatarIcon_Xx', 'large')).toEqual({ form: 'large', name: 'UI_AvatarIcon_Xx' });
    expect(pictureFileOf('UI_AvatarIcon_Xx', 'tall')).toEqual({ form: 'tall', name: 'UI_Gacha_AvatarIcon_Xx' });
    expect(pictureFileOf('UI_RelicIcon_99999_4', 'small')).toEqual({ form: 'small', name: 'UI_RelicIcon_99999_4' });
    expect(pictureFileOf('UI_RelicIcon_99999_4', 'small', 'circlet')).toEqual({ form: 'small', name: 'UI_RelicIcon_99999_3' });
    expect(pictureFileOf('UI_RelicIcon_99999_3', 'small', 'circlet')).toEqual({ form: 'small', name: 'UI_RelicIcon_99999_3' });
  });

  test('作っていないものは、null（旅人の縦長・武器の縦長・冠だけのセットの花）', () => {
    expect(pictureFileOf('UI_AvatarIcon_PlayerGirl', 'tall')).toBeNull();
    expect(pictureFileOf('UI_EquipIcon_Bow_Xx', 'tall')).toBeNull();
    expect(pictureFileOf('UI_RelicIcon_99999_3', 'small', 'flower')).toBeNull();
  });
});

describe('置き場所の住所', () => {
  test('サイトと同じアカウントの、隣の Worker。手元では、決めたポート', () => {
    expect(picturesOriginOf('www.some-name.workers.dev')).toBe('https://pictures.some-name.workers.dev');
    expect(picturesOriginOf('localhost')).toBe('http://localhost:8281');
  });

  test('ほかの住所なら、null（画像を出さない）', () => {
    for (const hostname of ['', 'example.com', 'www.example.com', 'workers.dev', 'www.workers.dev', 'pictures.some-name.workers.dev', 'v1-www.some-name.workers.dev', 'www.a.b.workers.dev', 'www.some-name.workers.dev.example.com', '127.0.0.1', 'localhost.example.com']) {
      expect(picturesOriginOf(hostname), hostname).toBeNull();
    }
  });
});
