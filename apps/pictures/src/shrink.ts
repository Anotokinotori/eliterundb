// 元の絵（PNG）を確かめて、使う形に直す（DK-0102）。画像を変える部品（sharp）を使うのは、ここだけ。
import { PICTURE_FORMS, type PictureForm } from '@eliterundb/domain';
import sharp from 'sharp';

/** 圧縮の強さ（WebP）。変えるときは、形の名前も替える（packages/domain/src/pictures.ts）。 */
const WEBP = { quality: 80, effort: 4 } as const;

/** 元の絵の、大きさの下限と上限（画素）。取得元の実物は、180・256・512 の四角と、320×1024。 */
const SIDE_MIN = 64;
const SIDE_MAX = 2048;

/** 頭が、PNG の印か。違えば、画像の部品に、渡さない。 */
const isPng = (data: Uint8Array): boolean => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n';

/** 元の絵が、その形の絵として、おかしければ、訳。 */
async function problemOf(png: Uint8Array, forms: readonly PictureForm[]): Promise<string | null> {
  if (!isPng(png)) return 'PNG でない';
  // 途中で切れている・壊れている絵は、ここか、直すときに、sharp が投げる。大きさは、画素を読む前に、確かめる。
  const image = sharp(png);
  const { format, width, height } = await image.metadata();
  if (format !== 'png') return 'PNG でない';
  if (Math.min(width, height) < SIDE_MIN || Math.max(width, height) > SIDE_MAX) return `大きさが、おかしい（${width}×${height}）`;
  // 縦横の比が、形と合っているか（四角の絵の所に、縦長の絵が来ていないか）。
  for (const form of forms) {
    const box = PICTURE_FORMS[form];
    if (Math.abs(width / height / (box.width / box.height) - 1) > 0.05) return `縦横の比が、合わない（${width}×${height}）`;
  }
  // 1色だけの絵（何も描かれていない・全部が透けている）は、代わりの絵か、壊れたもの。
  const { channels } = await image.stats();
  if (channels.every(({ stdev }) => stdev < 1) || (channels.length === 4 && channels[3]?.max === 0)) return '何も、描かれていない';
  return null;
}

/** 元の絵から、`forms` の形を作る。元の絵が、おかしければ、投げる（1つも、返さない）。 */
export async function shrink(png: Uint8Array, forms: readonly PictureForm[]): Promise<ReadonlyMap<PictureForm, Uint8Array>> {
  const problem = await problemOf(png, forms);
  if (problem !== null) throw new Error(problem);
  const made = new Map<PictureForm, Uint8Array>();
  for (const form of forms) made.set(form, await sharp(png).resize({ ...PICTURE_FORMS[form], fit: 'inside', withoutEnlargement: true }).webp(WEBP).toBuffer());
  return made;
}
