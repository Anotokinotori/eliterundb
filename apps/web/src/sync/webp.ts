// WebP の画像の、縦と横を、解く前に、頭だけから読む（DK-0122）。
//
// 絵を解くと、縦×横×4 バイトの場所が要る。小さなファイルにも、大きな絵を入れられるので、描く前に、ここで見る。
// 読むのは、動かない絵の3つの形：VP8（透けの無い、ふつうの圧縮）・VP8L（劣化の無い圧縮）・VP8X（透けのある絵などの、入れ物）。

const nameAt = (data: DataView, at: number): string => String.fromCharCode(...Array.from({ length: 4 }, (_, i) => data.getUint8(at + i)));

/** 縦と横（画素）。WebP でない・途中で切れている・動く絵・読めない形なら、null。 */
export function webpSizeOf(bytes: Uint8Array): { readonly width: number; readonly height: number } | null {
  // どの形も、頭の 30 バイトまでに、大きさが書いてある。
  if (bytes.length < 30) return null;
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (nameAt(data, 0) !== 'RIFF' || nameAt(data, 8) !== 'WEBP' || data.getUint32(4, true) + 8 !== bytes.length) return null;
  switch (nameAt(data, 12)) {
    case 'VP8 ':
      // 絵の始まりの印（3バイト）と、14 ビットずつの横と縦（上の2ビットは、引き伸ばしの印）。
      return data.getUint8(23) === 0x9d && data.getUint8(24) === 0x01 && data.getUint8(25) === 0x2a ? { width: data.getUint16(26, true) & 0x3fff, height: data.getUint16(28, true) & 0x3fff } : null;
    case 'VP8L': {
      const packed = data.getUint32(21, true);
      return data.getUint8(20) === 0x2f ? { width: (packed & 0x3fff) + 1, height: ((packed >>> 14) & 0x3fff) + 1 } : null;
    }
    case 'VP8X':
      // 印の2つめのビットが、動く絵。横と縦は、24 ビットずつ、1を引いた数。
      return (data.getUint8(20) & 0b10) !== 0 ? null : { width: (data.getUint32(24, true) & 0xffffff) + 1, height: (data.getUint32(26, true) >>> 8) + 1 };
    default:
      return null;
  }
}
