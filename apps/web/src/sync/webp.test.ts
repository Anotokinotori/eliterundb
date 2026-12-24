import { describe, expect, test } from 'vitest';
import { webpSizeOf } from './webp.ts';

// WebP の縦横を、頭だけから読む（DK-0122）。見本は、この試験のために作った、1色の絵（公式の絵ではない）。

const from = (text: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(text), (letter) => letter.charCodeAt(0));
const LOSSY = from('UklGRu4AAABXRUJQVlA4IOIAAAAwEQCdASosAcgAPtFosVMoJaSioCgBABoJaW7hdrEC+0AAnsA+C1CFwlM19rx77wG+1t+N4+pOBl4uTkPfbJ0UyHvtk5D32ych77ZOQ99wAQPfbJyHvtk5D32ych77ZOQ99snIe+2Tku3tk5D32ych77ZOQ99snIe+2TkPfbJyHvwBAPfbJyHvtk5D32ych77VgAD+/z5Vfqy0EKFv9ccR7AYbaFXd7/UYEzfY9/qMCZvse/1GBM32PYrMpSFAfWEShdagjhiPqODMVUqiTsRXU2Q5DyqJOxFcqMR8iLEAAAAA');
const LOSSLESS = from('UklGRiQAAABXRUJQVlA4TBgAAAAv/8A/AAdQraIUr/8BAEX6/58i+p/6338=');
const ALPHA = from('UklGRpYAAABXRUJQVlA4WAoAAAAQAAAAgQAARQAAQUxQSBEAAAABB1DAiAgDkBD+75ci+p+SAgBWUDggXgAAAJAFAJ0BKoIARgA+0WiwUyglpKKgyAEAGglpChbH6kB3Y5xyEXljpMEadxqoygbiwD3U30YgAP79u1H3Rz+bE/wbJFNjn0Pun3o737UX+QkoCqQIZVQ58WBBXCAAAAA=');
const MOVING = from('UklGRqoAAABXRUJQVlA4WAoAAAACAAAAEwAACQAAQU5JTQYAAAD/////AABBTk1GPAAAAAAAAAAAABMAAAkAAGQAAAJWUDggJAAAALACAJ0BKhQACgA+bSyRRaQioZgEAEAGxLSAAD2QAAD++sGAAEFOTUY6AAAAAAAAAAAAEwAACQAAZAAAAFZQOCAiAAAAVAIAnQEqFAAKAD5tLJFFgwCAAADYlpAAB7IAAP7zuwAAAA==');
/** `at` のバイトを、`value` に変えたもの。 */
const changed = (data: Uint8Array<ArrayBuffer>, at: number, value: number): Uint8Array<ArrayBuffer> => {
  const copy = data.slice();
  copy[at] = value;
  return copy;
};

describe('WebP の、縦と横', () => {
  test('3つの形の、どれからも読む（別の入れ物の、途中から始まるものも）', () => {
    expect([webpSizeOf(LOSSY), webpSizeOf(LOSSLESS), webpSizeOf(ALPHA)]).toStrictEqual([{ width: 300, height: 200 }, { width: 256, height: 256 }, { width: 130, height: 70 }]);
    const wide = new Uint8Array(LOSSY.length + 7);
    wide.set(LOSSY, 7);
    expect(webpSizeOf(wide.subarray(7))).toStrictEqual({ width: 300, height: 200 });
  });

  test('大きな数も、そのまま読む（ファイルは小さくても）', () => {
    // VP8 の横を、14 ビットの、いちばん大きい数に。上の2ビットは、大きさに入らない。
    expect(webpSizeOf(changed(changed(LOSSY, 26, 0xff), 27, 0xff))).toStrictEqual({ width: 16_383, height: 200 });
    expect(webpSizeOf(changed(changed(LOSSY, 28, 0xff), 29, 0xff))).toStrictEqual({ width: 300, height: 16_383 });
    // VP8X は、24 ビット。横の上のバイトは、縦に混ざらず、縦の下のバイトは、横に混ざらない。
    expect(webpSizeOf(changed(ALPHA, 26, 0x01))).toStrictEqual({ width: 130 + 65_536, height: 70 });
    expect(webpSizeOf(changed(ALPHA, 29, 0x01))).toStrictEqual({ width: 130, height: 70 + 65_536 });
    expect(webpSizeOf(changed(ALPHA, 27, 0xff))).toStrictEqual({ width: 130, height: 256 });
    // VP8L は、14 ビットずつ、続けて入っている。
    expect(webpSizeOf(changed(LOSSLESS, 24, 0x0f))).toStrictEqual({ width: 256, height: 256 + 0b1111 * 1024 });
    // その上のビット（透けの印）は、大きさに入らない。
    expect(webpSizeOf(changed(LOSSLESS, 24, 0x1f))).toStrictEqual({ width: 256, height: 256 + 0b1111 * 1024 });
  });

  test('動く絵・WebP でないもの・途中で切れたもの・知らない形は、null', () => {
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...Array.from({ length: 40 }, () => 0)]);
    const cases: [string, Uint8Array][] = [
      ['動く絵', MOVING],
      ['動く絵の印だけ', changed(ALPHA, 20, 0x12)],
      ['PNG', png],
      ['空', new Uint8Array(0)],
      ['頭だけ', LOSSLESS.slice(0, 29)],
      ['頭だけで、長さの欄が合うもの', changed(ALPHA.slice(0, 29), 4, 29 - 8)],
      ['1バイト足りない', LOSSY.slice(0, -1)],
      ['1バイト多い', new Uint8Array([...LOSSY, 0])],
      ['RIFF でない', changed(LOSSY, 0, 0x58)],
      ['WEBP でない', changed(LOSSY, 8, 0x58)],
      ['知らない形', changed(LOSSY, 15, 0x59)],
      ...[23, 24, 25].map((at): [string, Uint8Array] => [`VP8 の始まりの印が、違う（${at}）`, changed(LOSSY, at, 0x02)]),
      ['VP8L の始まりの印が、違う', changed(LOSSLESS, 20, 0x2e)],
    ];
    for (const [what, data] of cases) expect(webpSizeOf(data), what).toBeNull();
  });
});
