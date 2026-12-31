// 届いた絵を、描ける形に解く。長いほうが `side`（画素）より大きければ、縮める。
export async function decode(blob: Blob, side: number | undefined): Promise<ImageBitmap> {
  const bitmap = await createImageBitmap(blob);
  const part = side === undefined ? 1 : side / Math.max(bitmap.width, bitmap.height);
  if (part >= 1) return bitmap;
  try {
    return await createImageBitmap(bitmap, { resizeWidth: Math.max(1, Math.round(bitmap.width * part)), resizeHeight: Math.max(1, Math.round(bitmap.height * part)), resizeQuality: 'medium' });
  } finally {
    bitmap.close();
  }
}
