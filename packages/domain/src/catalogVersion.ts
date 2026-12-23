// ゲームの中のものの表の版（DK-0099）。サーバーが答えに添え、画面も、同じ作り方で確かめる（DK-0106）。
//
// はじめの表と、承認した分の、両方の中身から作る：同じ中身なら、同じ値。画面が、受け取った分と、自分の持つ、はじめの表から作った値が、
// サーバーの言う版と違えば、画面のコードが、サーバーと違う（新しい版が載ったのに、読み込み直していない）。
import type { CatalogEntry } from './catalog.ts';

const { crypto, TextEncoder } = globalThis as unknown as {
  readonly crypto: { readonly subtle: { digest(algorithm: 'SHA-256', bytes: Uint8Array): Promise<ArrayBuffer> } };
  readonly TextEncoder: new () => { encode(text: string): Uint8Array };
};
const HEX_LENGTH = 16;

/** 表の版。`entries` は、サーバーが答えたままの行（読めない行も、入れる）。 */
export async function catalogVersionOf(base: readonly CatalogEntry[], entries: readonly unknown[]): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([base, entries])));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, HEX_LENGTH);
}
