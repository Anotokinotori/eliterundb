// 読んだコマ（WebCodecs の VideoFrame）の1面を、判定の芯のメモリへ写す（DK-0030。縮める決まりは DK-0025）。
//
// 縮める所は芯の中にあるので、ここでは、ブラウザに縮めさせない（canvas などの縮め方は、ブラウザごとに違い、
// PC のアプリの Rust では同じ値を作れない）。写すのは、YUV なら明るさの面、RGB なら色の面。
import { type CoreSession, type PlaneShape, Sample, type SampleCode } from './core.ts';

/** YUV の形と、明るさの面の1画素のビット数。 */
const LUMA_BITS: Readonly<Record<string, 8 | 10 | 12>> = {
  I420: 8,
  I420A: 8,
  I422: 8,
  I422A: 8,
  I444: 8,
  I444A: 8,
  NV12: 8,
  I420P10: 10,
  I420AP10: 10,
  I422P10: 10,
  I422AP10: 10,
  I444P10: 10,
  I444AP10: 10,
  I420P12: 12,
  I422P12: 12,
  I444P12: 12,
};

const COLOR: Readonly<Record<string, SampleCode>> = {
  RGBA: Sample.Rgba,
  RGBX: Sample.Rgba,
  BGRA: Sample.Bgra,
  BGRX: Sample.Bgra,
};

/**
 * コマの形から、芯に渡す画素の形を決める。そのまま写せない形（形が分からない・ほかの形）は null
 * （そのときは、ブラウザに RGBA へ直させて写す）。
 * YUV の範囲は、コマの色の情報が「広い」と言うときだけ広い範囲にする（言わないときは、狭い範囲）。
 */
export function sampleFor(format: string | null, fullRange: boolean | null): SampleCode | null {
  if (format === null) return null;
  const bits = LUMA_BITS[format];
  if (bits !== undefined) {
    const full = fullRange === true;
    if (bits === 8) return full ? Sample.Y8Full : Sample.Y8Limited;
    if (bits === 10) return full ? Sample.Y10Full : Sample.Y10Limited;
    return full ? Sample.Y12Full : Sample.Y12Limited;
  }
  return COLOR[format] ?? null;
}

/** 見せるときの向き：時計回りの回転（0・90・180・270）のあとに、左右の反転（WebCodecs と、読む部品の言い方）。 */
export interface Orientation {
  rotation: number;
  flip: boolean;
}

/**
 * コマの向き（先）に、入れ物に書かれた向き（あと）を重ねて、1つの向きにする。
 * 反転のあとの回転は、逆向きの回転のあとの反転と同じ。
 */
export function combineOrientation(frame: Orientation, track: Orientation): Orientation {
  const r = frame.rotation + (frame.flip ? -track.rotation : track.rotation);
  return { rotation: ((r % 360) + 360) % 360, flip: frame.flip !== track.flip };
}

/** 回転と反転（Chrome などが VideoFrame に持たせる。型の定義にまだ無いブラウザもある）。 */
type Oriented = VideoFrame & { readonly rotation?: number; readonly flip?: boolean };

/**
 * コマの1面を、芯のメモリへ写し、その形を返す。
 * `track` は、入れ物に書かれた向き（デコーダには渡さず、ここで重ねる）。
 */
export async function copyFrame(frame: VideoFrame, session: CoreSession, track: Orientation): Promise<PlaneShape> {
  const rect = frame.visibleRect;
  if (!rect) throw new Error('閉じたコマは写せません。');
  let sample = sampleFor(frame.format, frame.colorSpace.fullRange);
  let options: VideoFrameCopyToOptions | undefined;
  if (sample === null) {
    options = { format: 'RGBA' };
    sample = Sample.Rgba;
  }
  const size = frame.allocationSize(options);
  const dest = session.frameBuffer(size);
  const layout = await frame.copyTo(dest, options);
  const plane = layout[0];
  if (!plane) throw new Error('コマの面の並びが、返りませんでした。');
  const o = frame as Oriented;
  return {
    sample,
    width: rect.width,
    height: rect.height,
    offset: plane.offset,
    stride: plane.stride,
    ...combineOrientation({ rotation: o.rotation ?? 0, flip: o.flip ?? false }, track),
  };
}
