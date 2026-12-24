import { PICTURE_FORMS, type PictureForm } from '@eliterundb/domain';
import sharp from 'sharp';
import { describe, expect, test } from 'vitest';
import { shrink } from './shrink.ts';

// 元の絵の確かめと、直し方（DK-0102）。絵は、試験の中で作る（公式の絵は、リポジトリに置かない）。

/** 模様のある、透けた所のある絵。`alpha`：透けていない所の、濃さ。 */
async function drawn(width: number, height: number, alpha = 255): Promise<Uint8Array> {
  const pixels = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const [x, y] = [i % width, Math.floor(i / width)];
    pixels.set([(x * 255) / width, (y * 255) / height, (x ^ y) & 255, x < width / 8 ? 0 : alpha], i * 4);
  }
  return sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer();
}
const flat = (background: { r: number; g: number; b: number; alpha: number }) => sharp({ create: { width: 256, height: 256, channels: 4, background } }).png().toBuffer();
const sizeOf = async (data: Uint8Array | undefined) => {
  const { format, width, height, hasAlpha } = await sharp(data).metadata();
  return [format, width, height, hasAlpha];
};

describe('元の絵を、使う形に直す', () => {
  test('大きいものは縮め、小さいものは、引き伸ばさない。透けは、残る', async () => {
    const made = await shrink(await drawn(512, 512), ['small', 'large']);
    expect([...made.keys()]).toStrictEqual(['small', 'large']);
    expect(await sizeOf(made.get('small'))).toStrictEqual(['webp', 144, 144, true]);
    expect(await sizeOf(made.get('large'))).toStrictEqual(['webp', 256, 256, true]);
    // 聖遺物の、小さめの元の絵（180）。
    expect(await sizeOf((await shrink(await drawn(180, 180), ['large'])).get('large'))).toStrictEqual(['webp', 180, 180, true]);
    expect(await sizeOf((await shrink(await drawn(320, 1024), ['tall'])).get('tall'))).toStrictEqual(['webp', 320, 1024, true]);
  });

  test('同じ元の絵からは、同じ中身', async () => {
    const png = await drawn(256, 256);
    const [one, two] = [await shrink(png, ['small']), await shrink(png, ['small'])];
    expect(Buffer.from(one.get('small') ?? []).equals(Buffer.from(two.get('small') ?? []))).toBe(true);
  });

  test('おかしな絵は、投げる：PNG でない・途中で切れている・大きさや縦横の比が違う・何も描かれていない', async () => {
    const png = await drawn(256, 256);
    const cases: readonly [name: string, data: Uint8Array, forms: readonly PictureForm[], why: RegExp][] = [
      // 頭が PNG でなければ、画像の部品に渡さずに、断る（部品が読めない・読める、のどちらでも）。
      ['文字', new TextEncoder().encode('<!doctype html>'), ['small'], /PNG でない/],
      ['空', new Uint8Array(), ['small'], /PNG でない/],
      ['印の終わりの1バイトが違う', new Uint8Array([...png.slice(0, 7), 0x0b, ...png.slice(8)]), ['small'], /PNG でない/],
      ['SVG', new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256"><rect width="9" height="9"/></svg>'), ['small'], /PNG でない/],
      ['ほかの形式', await sharp(png).webp().toBuffer(), ['small'], /PNG でない/],
      ['途中で切れている', png.slice(0, png.length / 2), ['small'], /./],
      ['小さすぎる', await drawn(32, 32), ['small'], /大きさ/],
      ['大きすぎる', await drawn(2100, 2100), ['small'], /大きさ/],
      ['四角の所に、縦長', await drawn(320, 1024), ['small', 'large'], /縦横の比/],
      ['縦長の所に、四角', png, ['tall'], /縦横の比/],
      ['1色だけ', await flat({ r: 40, g: 40, b: 40, alpha: 1 }), ['small'], /描かれていない/],
      ['全部が透けている', await flat({ r: 0, g: 0, b: 0, alpha: 0 }), ['small'], /描かれていない/],
      ['色はあるが、全部が透けている', await drawn(256, 256, 0), ['small'], /描かれていない/],
    ];
    for (const [name, data, forms, why] of cases) await expect(shrink(data, forms), name).rejects.toThrow(why);
  });

  test('形の全部を、作れる', async () => {
    for (const form of Object.keys(PICTURE_FORMS) as PictureForm[]) {
      const { width, height } = PICTURE_FORMS[form];
      expect((await sizeOf((await shrink(await drawn(width, height), [form])).get(form))).slice(1, 3), form).toStrictEqual([width, height]);
    }
  });
});
