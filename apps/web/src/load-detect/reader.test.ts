// 録画を読む所（reader.ts）が、読めないファイルを、決まった形（RecordingError）で断るかの試験（DK-0030）。
// Node の中で動かす。動画を最後まで読む・デコードするのは、ブラウザでしか動かないので、ここでは見ない。
import { UnsupportedInputFormatError } from 'mediabunny';
import { describe, expect, test } from 'vitest';
import { asRecordingError, guarded, openVideo, RecordingError } from './reader.ts';

/** 決まった種から作る、でたらめなバイト。 */
function noise(len: number, seed: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(len);
  let x = seed >>> 0;
  for (let i = 0; i < len; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x >>> 24;
  }
  return out;
}

/** MP4 の箱の頭（長さ4バイト＋名前4文字）。 */
function box(name: string, body: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(8 + body.length);
  new DataView(out.buffer).setUint32(0, out.length);
  out.set(new TextEncoder().encode(name), 4);
  out.set(body, 8);
  return out;
}

describe('読めないファイルの断り方', () => {
  test('動画でないファイルは、unsupported で断る', async () => {
    const files = [new Blob([]), new Blob(['これは動画ではありません。\n'.repeat(200)]), new Blob([noise(64 * 1024, 7)])];
    for (const file of files) {
      const e: unknown = await openVideo(file).then(
        () => null,
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(RecordingError);
      expect((e as RecordingError).code).toBe('unsupported');
      expect((e as RecordingError).cause).toBeInstanceOf(UnsupportedInputFormatError);
    }
  });

  test('頭だけ動画に見えるファイルも、RecordingError で断る（部品の例外を、そのまま外に出さない）', async () => {
    const mp4 = new Blob([box('ftyp', new TextEncoder().encode('isom\0\0\0\0isommp41')), box('moov', noise(4096, 11)), noise(8192, 13)]);
    const webm = new Blob([new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x84, 0x42, 0x82, 0x84]), new TextEncoder().encode('webm'), noise(8192, 17)]);
    for (const file of [mp4, webm]) {
      const e: unknown = await openVideo(file).then(
        (v) => {
          v.close();
          return null;
        },
        (err: unknown) => err,
      );
      expect(e).toBeInstanceOf(RecordingError);
    }
  });

  test('流れの途中で投げられたものも、包む（それまでに出たものは、届く）', async () => {
    const cause = new TypeError('途中で読めない');
    async function* source(): AsyncGenerator<number> {
      yield 1;
      yield 2;
      throw cause;
    }
    const got: number[] = [];
    const e: unknown = await (async () => {
      for await (const v of guarded(source())) got.push(v);
      return null;
    })().catch((err: unknown) => err);
    expect(got).toEqual([1, 2]);
    expect(e).toBeInstanceOf(RecordingError);
    expect((e as RecordingError).code).toBe('broken');
    expect((e as RecordingError).cause).toBe(cause);
  });

  test('投げられたものの包み方', () => {
    const known = new RecordingError('no-video', 'x');
    expect(asRecordingError(known)).toBe(known);
    const abort = new DOMException('止めた', 'AbortError');
    expect(asRecordingError(abort)).toBe(abort);
    const format = asRecordingError(new UnsupportedInputFormatError());
    expect(format).toBeInstanceOf(RecordingError);
    expect((format as RecordingError).code).toBe('unsupported');
    const cause = new TypeError('y');
    const other = asRecordingError(cause);
    expect(other).toBeInstanceOf(RecordingError);
    expect((other as RecordingError).code).toBe('broken');
    expect((other as RecordingError).cause).toBe(cause);
  });
});
