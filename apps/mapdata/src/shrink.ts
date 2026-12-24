// 階の地形の絵と、敵の絵（PNG）を確かめて、配る形に直す（DK-0112）。
import sharp from 'sharp';
import { PartError } from './official.ts';

/** 圧縮の強さ（WebP）。変えるときは、make.ts の `FORM` も上げる。 */
const WEBP = { quality: 85, smartSubsample: true, effort: 4 } as const;
/** 階の絵の、細かさの上限（ゲームの座標の1あたりの画素）。公式の絵の細かいもの（1あたり 11 画素など）は、ここまで縮める。 */
const FLOOR_PIXELS = 4;
/** 敵の絵の、縦横（画素）。地図の印と、その一覧に使う大きさ（40px ほど）の、3倍。 */
const KIND_SIDE = 128;
const SIDE_MAX = 6000;

/** 頭が、PNG の印か。違えば、画像の部品に、渡さない。 */
const isPng = (data: Uint8Array): boolean => Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString('latin1', 0, 8) === '\x89PNG\r\n\x1a\n';

async function open(png: Uint8Array): Promise<{ readonly width: number; readonly height: number }> {
  if (!isPng(png)) throw new PartError('絵が、PNG でない');
  try {
    // 大きさを、画素を読む前に、確かめる。
    const { format, width, height } = await sharp(png).metadata();
    if (format !== 'png' || Math.max(width, height) > SIDE_MAX) throw new PartError(`絵の形が、違う（${format} ${width}×${height}）`);
    const { channels } = await sharp(png).stats();
    // 何も描かれていない絵（全部が透けている・全部が同じ色）は、代わりの絵か、壊れたもの。
    if (channels[3]?.max === 0 || channels.every(({ stdev }) => stdev < 0.5)) throw new PartError('絵に、何も描かれていない');
    return { width, height };
  } catch (error) {
    throw error instanceof PartError ? error : new PartError('絵が、壊れている');
  }
}

/** 階の絵。`pixels`：データに書いてある大きさ。`box`：置く所（ゲームの座標の、左・上・右・下）。 */
export async function shrinkFloor(png: Uint8Array, pixels: readonly [number, number], box: readonly [number, number, number, number]): Promise<Uint8Array> {
  const { width, height } = await open(png);
  if (width !== pixels[0] || height !== pixels[1]) throw new PartError(`階の絵の大きさが、データと違う（${width}×${height} と ${pixels.join('×')}）`);
  const share = Math.min(1, (FLOOR_PIXELS * (box[2] - box[0])) / width);
  return sharp(png).resize({ width: Math.max(1, Math.round(width * share)) }).webp(WEBP).toBuffer();
}

/** 敵の種類の絵。 */
export async function shrinkKind(png: Uint8Array): Promise<Uint8Array> {
  await open(png);
  return sharp(png).resize({ width: KIND_SIDE, height: KIND_SIDE, fit: 'inside', withoutEnlargement: true }).webp(WEBP).toBuffer();
}
