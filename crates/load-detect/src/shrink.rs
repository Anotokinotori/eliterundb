//! 読んだコマ（大きな画面のまま）を、升目（64×36）の明るさに縮める。
//!
//! 縮め方を、ブラウザの描く仕組み（canvas など）に任せず、ここで決める。決め方が同じなら、ブラウザ（WebAssembly）と
//! PC のアプリ（そのまま）で、同じコマから、同じ明るさが出る（DK-0025）。
//!
//! 決まり：
//! - 受けるのは、コマの1面だけ。YUV の形なら、明るさの面（Y）。RGB の形なら、色の面（1点4バイト）。
//! - 向き：見せるときの向き（時計回りの回転のあとに、左右の反転。WebCodecs と同じ順）に直してから、範囲と升目を決める。
//! - 範囲：ゲームの画面の範囲（升目の単位）を、見せるときの大きさの画素に直す（切り捨て）。
//! - 升目：範囲を横 64・縦 36 に分け、升目ごとに、入る画素の平均を取る（面積の平均。境目は画素の単位で切り捨て）。
//!   範囲が 64（縦は 36）画素より狭いときは、1つの画素が、となりの升目にも入る（どの升目も、1画素以上を持つ）。
//! - 明るさ：
//!   - Y：狭い範囲（8 ビットで 16〜235）なら、0〜255 に広げる。広い範囲なら、そのまま。10・12 ビットは、同じ割合で 8 ビットに直す。
//!   - RGB：升目ごとに、赤・緑・青の平均を取ってから、[`crate::luma`] で明るさにする。
//! - 計算は、平均を取る所まで整数（四捨五入。ちょうど半分は上）。

use crate::grid::{GRID_H, GRID_LEN, GRID_W, Luma, PixelOrder, Rect, luma};

/// 面の、画素の形。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Sample {
    /// YUV の明るさの面（Y）。`bits` は 8・10・12（10・12 は、1画素2バイト、小さい方のバイトが先）。
    /// `full_range` が偽なら、狭い範囲（8 ビットで 16〜235）。
    Luma {
        /// 1画素のビット数。
        bits: u8,
        /// 広い範囲（0〜最大）か。
        full_range: bool,
    },
    /// 色の面（1点4バイト。4つめは使わない）。
    Color(PixelOrder),
}

impl Sample {
    fn bytes_per_pixel(self) -> usize {
        match self {
            Sample::Luma { bits: 8, .. } => 1,
            Sample::Luma { .. } => 2,
            Sample::Color(_) => 4,
        }
    }
}

/// 見せるときの向き（WebCodecs の `VideoFrame` の `rotation` と `flip`）。回転のあとに、左右を反転する。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Default)]
pub struct Orientation {
    /// 時計回りの回転（0・90・180・270）。
    pub rotation: u16,
    /// 左右の反転。
    pub flip: bool,
}

/// 読んだコマの1面。
#[derive(Clone, Copy, Debug)]
pub struct Plane<'a> {
    /// 面のバイト（`offset` から読む）。
    pub data: &'a [u8],
    /// 最初の行の始まり（バイト）。
    pub offset: usize,
    /// 行の間隔（バイト）。
    pub stride: usize,
    /// 横の画素の数（回す前）。
    pub width: usize,
    /// 縦の画素の数（回す前）。
    pub height: usize,
    /// 画素の形。
    pub sample: Sample,
    /// 見せるときの向き。
    pub orientation: Orientation,
}

/// 縮められない理由。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ShrinkError {
    /// 大きさが 0、1辺が [`MAX_SIDE`] より長い、行の間隔が横の幅より短い、面のバイトが足りない、のどれか。
    BadShape,
    /// 画素の形か、向きが、扱えない値。
    Unsupported,
}

/// 1辺の画素の数の上限。これより長い面は、受けない。
/// 場所を表す数が 32 ビットの所（WebAssembly）でも、下の掛け算があふれないようにするため。
pub const MAX_SIDE: usize = 1 << 15;

/// 1つの軸の、升目ごとの画素の範囲（回す前の画素の場所）。
type Spans<const N: usize> = [(usize, usize); N];

/// 見せるときの軸の上で、範囲 [lo, hi) を N 個の升目に分ける。
fn cells<const N: usize>(lo: usize, hi: usize) -> Spans<N> {
    let w = hi - lo;
    core::array::from_fn(|i| {
        let a = i * w / N;
        let b = ((i + 1) * w / N).max(a + 1);
        (lo + a, lo + b)
    })
}

/// 升目の単位の範囲 [c0, c1)（N 個で全体）を、長さ len の画素の範囲にする。空にはしない。
fn to_pixels(c0: usize, c1: usize, n: usize, len: usize) -> (usize, usize) {
    let lo = (c0 * len / n).min(len - 1);
    let hi = (c1 * len / n).max(lo + 1);
    (lo, hi)
}

/// 範囲を、軸の向きを逆にした場所に移す（長さ len の軸）。
fn reverse<const N: usize>(spans: &mut Spans<N>, len: usize) {
    for s in spans.iter_mut() {
        *s = (len - s.1, len - s.0);
    }
}

/// 1コマを縮める。`area` は、見せるときの画面の上の、升目の単位の範囲（ゲームの画面。全部なら [`Rect::FULL`]）。
pub fn shrink(plane: &Plane<'_>, area: Rect, out: &mut Luma) -> Result<(), ShrinkError> {
    let (w, h) = (plane.width, plane.height);
    let bpp = plane.sample.bytes_per_pixel();
    if let Sample::Luma { bits, .. } = plane.sample
        && !matches!(bits, 8 | 10 | 12)
    {
        return Err(ShrinkError::Unsupported);
    }
    let o = plane.orientation;
    if !matches!(o.rotation, 0 | 90 | 180 | 270) {
        return Err(ShrinkError::Unsupported);
    }
    if w == 0 || h == 0 || w > MAX_SIDE || h > MAX_SIDE || plane.stride < w * bpp {
        return Err(ShrinkError::BadShape);
    }
    let need = (h - 1)
        .checked_mul(plane.stride)
        .and_then(|v| v.checked_add(w * bpp))
        .and_then(|v| v.checked_add(plane.offset));
    if need.is_none_or(|n| n > plane.data.len()) {
        return Err(ShrinkError::BadShape);
    }

    // 見せるときの大きさと、その上の範囲・升目。
    let turned = matches!(o.rotation, 90 | 270);
    let (dw, dh) = if turned { (h, w) } else { (w, h) };
    let (x0, x1) = to_pixels(area.x0(), area.x1(), GRID_W, dw);
    let (y0, y1) = to_pixels(area.y0(), area.y1(), GRID_H, dh);
    let mut cols: Spans<GRID_W> = cells(x0, x1);
    let mut rows: Spans<GRID_H> = cells(y0, y1);

    // 見せるときの場所から、回す前の場所へ戻す。反転は回転のあとなので、先に戻す。
    if o.flip {
        reverse(&mut cols, dw);
    }
    // 回転を戻す：見せる (u, v) は、90 度なら回す前の (v, h-1-u)、180 度なら (w-1-u, h-1-v)、270 度なら (w-1-v, u)。
    match o.rotation {
        90 => reverse(&mut cols, h),
        180 => {
            reverse(&mut cols, w);
            reverse(&mut rows, h);
        }
        270 => reverse(&mut rows, w),
        _ => {}
    }

    // 回す前の画面で、升目ごとの和を取る。turned なら、見せる横（cols）は回す前の縦、見せる縦（rows）は回す前の横。
    let chans = if matches!(plane.sample, Sample::Color(_)) {
        3
    } else {
        1
    };
    let mut sums = [0u64; GRID_LEN * 3];
    let mut counts = [0u64; GRID_LEN];
    for (j, &(ry0, ry1)) in rows.iter().enumerate() {
        for (i, &(cx0, cx1)) in cols.iter().enumerate() {
            let ((sx0, sx1), (sy0, sy1)) = if turned {
                ((ry0, ry1), (cx0, cx1))
            } else {
                ((cx0, cx1), (ry0, ry1))
            };
            let cell = j * GRID_W + i;
            counts[cell] = ((sx1 - sx0) * (sy1 - sy0)) as u64;
            for sy in sy0..sy1 {
                let row = &plane.data[plane.offset + sy * plane.stride..][..w * bpp];
                let px = &row[sx0 * bpp..sx1 * bpp];
                add_row(
                    plane.sample,
                    px,
                    &mut sums[cell * chans..cell * chans + chans],
                );
            }
        }
    }

    for (cell, y) in out.iter_mut().enumerate() {
        let n = counts[cell];
        *y = match plane.sample {
            Sample::Luma { bits, full_range } => {
                let s = sums[cell];
                let shift = u32::from(bits - 8);
                if full_range {
                    let max = (1u64 << bits) - 1;
                    round_div(s * 255, max * n)
                } else {
                    let black = 16u64 << shift;
                    let span = 219u64 << shift;
                    if s <= black * n {
                        0
                    } else {
                        round_div((s - black * n) * 255, span * n)
                    }
                }
            }
            Sample::Color(order) => {
                let s = &sums[cell * 3..cell * 3 + 3];
                let mean = |k: usize| round_div(s[k], n);
                let (r, g, b) = match order {
                    PixelOrder::Rgba => (mean(0), mean(1), mean(2)),
                    PixelOrder::Bgra => (mean(2), mean(1), mean(0)),
                };
                luma(r, g, b)
            }
        };
    }
    Ok(())
}

/// 1行の画素を、和に足す。
#[inline]
fn add_row(sample: Sample, px: &[u8], sums: &mut [u64]) {
    match sample {
        Sample::Luma { bits: 8, .. } => {
            sums[0] += px.iter().map(|&v| u32::from(v)).sum::<u32>() as u64;
        }
        Sample::Luma { .. } => {
            sums[0] += px
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u64::from(u16::from_le_bytes(*p)))
                .sum::<u64>();
        }
        Sample::Color(_) => {
            let (mut a, mut b, mut c) = (0u32, 0u32, 0u32);
            for p in px.as_chunks::<4>().0 {
                a += u32::from(p[0]);
                b += u32::from(p[1]);
                c += u32::from(p[2]);
            }
            sums[0] += u64::from(a);
            sums[1] += u64::from(b);
            sums[2] += u64::from(c);
        }
    }
}

/// 四捨五入の割り算（ちょうど半分は上）。0 から 255 に収まる所でだけ使い、上は 255 で止める。
fn round_div(num: u64, den: u64) -> u8 {
    ((2 * num + den) / (2 * den)).min(255) as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    const Y8: Sample = Sample::Luma {
        bits: 8,
        full_range: true,
    };

    fn plane(data: &[u8], w: usize, h: usize, sample: Sample, o: Orientation) -> Plane<'_> {
        Plane {
            data,
            offset: 0,
            stride: w * sample.bytes_per_pixel(),
            width: w,
            height: h,
            sample,
            orientation: o,
        }
    }

    fn run(p: &Plane<'_>, area: Rect) -> Luma {
        let mut out = [0u8; GRID_LEN];
        shrink(p, area, &mut out).unwrap();
        out
    }

    /// 画素ごとに、場所から決まる値を持つ画面（回す前）。
    fn image(w: usize, h: usize, f: impl Fn(usize, usize) -> u8) -> Vec<u8> {
        (0..h)
            .flat_map(|y| (0..w).map(move |x| (x, y)))
            .map(|(x, y)| f(x, y))
            .collect()
    }

    #[test]
    fn exact_multiples_average_each_block() {
        // 128×72 の画面：升目は 2×2 画素。左上の画素だけ 255、ほかは 1 → 平均 64.5 → 65（半分は上）。
        let data = image(
            128,
            72,
            |x, y| if x % 2 == 0 && y % 2 == 0 { 255 } else { 1 },
        );
        let out = run(
            &plane(&data, 128, 72, Y8, Orientation::default()),
            Rect::FULL,
        );
        assert!(out.iter().all(|&v| v == 65));
    }

    #[test]
    fn uneven_sizes_split_by_flooring() {
        // 横 100 画素を 64 に分ける：境目は i*100/64 の切り捨て。升目 0 は画素 0（1画素）、升目 1 は画素 1〜2（2画素）。
        let data = image(100, 36, |x, _| x as u8);
        let out = run(
            &plane(&data, 100, 36, Y8, Orientation::default()),
            Rect::FULL,
        );
        assert_eq!(out[0], 0);
        assert_eq!(out[1], 2); // (1+2)/2 = 1.5 → 2
        assert_eq!(out[63], 99); // 98*... 升目 63 は 98〜99 → 98.5 → 99
        let c: Spans<64> = cells(0, 100);
        assert_eq!(c[0], (0, 1));
        assert_eq!(c[1], (1, 3));
        assert_eq!(c[63], (98, 100));
        assert_eq!(c.iter().map(|s| s.1 - s.0).sum::<usize>(), 100);
    }

    #[test]
    fn the_area_edges_become_pixels_by_flooring() {
        // 横 100 画素：升目 1 つは 1.5625 画素。端は、どちらも切り捨て。
        assert_eq!(to_pixels(1, 64, 64, 100), (1, 100));
        assert_eq!(to_pixels(10, 30, 64, 100), (15, 46));
        assert_eq!(to_pixels(63, 64, 64, 100), (98, 100));
        // 画素が升目より少ないときも、空にしない。
        assert_eq!(to_pixels(63, 64, 64, 10), (9, 10));
        assert_eq!(to_pixels(5, 6, 64, 10), (0, 1));
    }

    #[test]
    fn narrow_ranges_reuse_pixels_so_no_cell_is_empty() {
        let c: Spans<64> = cells(10, 30);
        assert!(c.iter().all(|&(a, b)| a < b && a >= 10 && b <= 30));
        // 1画素の幅なら、どの升目も、その画素。
        let data = vec![77u8; 1];
        let out = run(&plane(&data, 1, 1, Y8, Orientation::default()), Rect::FULL);
        assert!(out.iter().all(|&v| v == 77));
    }

    #[test]
    fn limited_range_luma_is_stretched_to_full() {
        for (y, want) in [
            (0u8, 0u8),
            (16, 0),
            (17, 1),
            (126, 128),
            (235, 255),
            (255, 255),
        ] {
            let data = vec![y; 64 * 36];
            let s = Sample::Luma {
                bits: 8,
                full_range: false,
            };
            let out = run(&plane(&data, 64, 36, s, Orientation::default()), Rect::FULL);
            assert!(out.iter().all(|&v| v == want), "{y} → {}", out[0]);
        }
    }

    #[test]
    fn ten_and_twelve_bits_scale_like_eight_bits() {
        for (bits, full) in [(10u8, false), (10, true), (12, false), (12, true)] {
            for v8 in [0u16, 16, 100, 128, 235, 255] {
                let v = v8 << (bits - 8);
                let data: Vec<u8> = (0..64 * 36).flat_map(|_| v.to_le_bytes()).collect();
                let s16 = Sample::Luma {
                    bits,
                    full_range: full,
                };
                let s8 = Sample::Luma {
                    bits: 8,
                    full_range: full,
                };
                let d8 = vec![v8 as u8; 64 * 36];
                let a = run(
                    &plane(&data, 64, 36, s16, Orientation::default()),
                    Rect::FULL,
                );
                let b = run(&plane(&d8, 64, 36, s8, Orientation::default()), Rect::FULL);
                // 広い範囲は、最大の値が違う（1023・4095 と 255）ので、8 ビットの値と ±1 まで。
                assert!(
                    a[0].abs_diff(b[0]) <= u8::from(full),
                    "{bits} {full} {v8}: {} {}",
                    a[0],
                    b[0]
                );
            }
        }
    }

    #[test]
    fn color_planes_average_each_channel_then_take_luma() {
        let px: Vec<u8> = (0..64 * 36).flat_map(|_| [255u8, 160, 0, 9]).collect();
        let out = run(
            &plane(
                &px,
                64,
                36,
                Sample::Color(PixelOrder::Rgba),
                Orientation::default(),
            ),
            Rect::FULL,
        );
        assert!(out.iter().all(|&v| v == luma(255, 160, 0)));
        let out = run(
            &plane(
                &px,
                64,
                36,
                Sample::Color(PixelOrder::Bgra),
                Orientation::default(),
            ),
            Rect::FULL,
        );
        assert!(out.iter().all(|&v| v == luma(0, 160, 255)));
        // 半分ずつ違う色：赤の平均は 127.5 → 128。
        let px: Vec<u8> = (0..128 * 36)
            .flat_map(|i| {
                if i % 2 == 0 {
                    [255u8, 0, 0, 0]
                } else {
                    [0, 0, 0, 0]
                }
            })
            .collect();
        let out = run(
            &plane(
                &px,
                128,
                36,
                Sample::Color(PixelOrder::Rgba),
                Orientation::default(),
            ),
            Rect::FULL,
        );
        assert!(out.iter().all(|&v| v == luma(128, 0, 0)));
    }

    #[test]
    fn area_is_cut_before_shrinking() {
        // 640×360 の画面の、升目の範囲 (16, 9)〜(48, 27) は、画素の (160, 90)〜(480, 270)。外は 0、中は x の値。
        let data = image(640, 360, |x, y| {
            if (160..480).contains(&x) && (90..270).contains(&y) {
                (x / 2) as u8
            } else {
                0
            }
        });
        let area = Rect::new(16, 9, 48, 27).unwrap();
        let out = run(&plane(&data, 640, 360, Y8, Orientation::default()), area);
        // 範囲は横 320 画素 → 升目は 5 画素ずつ。升目 i は x = 160+5i .. 165+5i、値は x/2。
        for i in 0..64 {
            let xs: Vec<u64> = (160 + 5 * i..165 + 5 * i).map(|x| (x / 2) as u64).collect();
            let want = round_div(xs.iter().sum::<u64>() * 10, 50);
            assert_eq!(out[i], want, "{i}");
            assert_eq!(out[35 * 64 + i], want);
        }
    }

    /// 回す前の画面を、見せるときの向きに、画素ごとに直した写し（試験の比べる相手）。
    fn render(src: &[u8], w: usize, h: usize, o: Orientation) -> (Vec<u8>, usize, usize) {
        let turned = matches!(o.rotation, 90 | 270);
        let (dw, dh) = if turned { (h, w) } else { (w, h) };
        let mut out = vec![0u8; dw * dh];
        for v in 0..dh {
            for u in 0..dw {
                // 反転を戻してから、回転を戻す。
                let ru = if o.flip { dw - 1 - u } else { u };
                let (x, y) = match o.rotation {
                    0 => (ru, v),
                    90 => (v, h - 1 - ru),
                    180 => (w - 1 - ru, h - 1 - v),
                    _ => (w - 1 - v, ru),
                };
                out[v * dw + u] = src[y * w + x];
            }
        }
        (out, dw, dh)
    }

    #[test]
    fn orientation_matches_shrinking_the_rendered_picture() {
        // 形の違う画面と範囲で、回して縮めたものが、先に回した絵を縮めたものと、同じになる。
        let sizes = [(200usize, 120usize), (131, 77), (64, 36), (37, 90)];
        let areas = [
            Rect::FULL,
            Rect::new(5, 2, 50, 30).unwrap(),
            Rect::new(63, 35, 64, 36).unwrap(),
        ];
        for &(w, h) in &sizes {
            let src = image(w, h, |x, y| ((x * 7 + y * 13 + x * y) % 251) as u8);
            for rotation in [0u16, 90, 180, 270] {
                for flip in [false, true] {
                    let o = Orientation { rotation, flip };
                    let (shown, dw, dh) = render(&src, w, h, o);
                    for &area in &areas {
                        let got = run(&plane(&src, w, h, Y8, o), area);
                        let want = run(&plane(&shown, dw, dh, Y8, Orientation::default()), area);
                        assert_eq!(got, want, "{w}x{h} {rotation} {flip} {area:?}");
                    }
                }
            }
        }
    }

    #[test]
    fn rotation_moves_the_corner_where_webcodecs_says() {
        // 回す前の左上だけが明るい。時計回りに 90 度回すと右上、そのあと左右を反転すると左上。
        let src = image(128, 72, |x, y| if x < 2 && y < 2 { 255 } else { 0 });
        let o = |rotation, flip| Orientation { rotation, flip };
        let out = run(&plane(&src, 128, 72, Y8, o(90, false)), Rect::FULL);
        assert!(out[63] > 0 && out[0] == 0);
        let out = run(&plane(&src, 128, 72, Y8, o(90, true)), Rect::FULL);
        assert!(out[0] > 0 && out[63] == 0);
        let out = run(&plane(&src, 128, 72, Y8, o(180, false)), Rect::FULL);
        assert!(out[GRID_LEN - 1] > 0);
        let out = run(&plane(&src, 128, 72, Y8, o(270, false)), Rect::FULL);
        assert!(out[35 * 64] > 0);
    }

    #[test]
    fn offset_and_stride_are_respected() {
        // 行の間に、読まないバイト（0xEE）がある。始まりの前にも。
        let (w, h, stride, off) = (64usize, 36usize, 70usize, 5usize);
        let mut data = vec![0xEEu8; off + stride * h];
        for y in 0..h {
            for x in 0..w {
                data[off + y * stride + x] = 40;
            }
        }
        let p = Plane {
            data: &data,
            offset: off,
            stride,
            width: w,
            height: h,
            sample: Y8,
            orientation: Orientation::default(),
        };
        assert!(run(&p, Rect::FULL).iter().all(|&v| v == 40));
    }

    #[test]
    fn bad_shapes_and_values_are_refused() {
        let data = vec![0u8; 64 * 36];
        let mut out = [0u8; GRID_LEN];
        let ok = plane(&data, 64, 36, Y8, Orientation::default());
        assert!(shrink(&ok, Rect::FULL, &mut out).is_ok());
        let bad = |p: Plane<'_>| shrink(&p, Rect::FULL, &mut [0u8; GRID_LEN]);
        assert_eq!(bad(Plane { width: 0, ..ok }), Err(ShrinkError::BadShape));
        assert_eq!(bad(Plane { height: 0, ..ok }), Err(ShrinkError::BadShape));
        assert_eq!(bad(Plane { stride: 63, ..ok }), Err(ShrinkError::BadShape));
        assert_eq!(bad(Plane { height: 37, ..ok }), Err(ShrinkError::BadShape));
        assert_eq!(bad(Plane { offset: 1, ..ok }), Err(ShrinkError::BadShape));
        // 1辺が上限より長い面は、掛け算の前に断る（数が大きくても、あふれて止まらない）。
        for side in [MAX_SIDE + 1, usize::MAX / 2, usize::MAX] {
            let wide = Plane {
                width: side,
                stride: usize::MAX,
                ..ok
            };
            assert_eq!(bad(wide), Err(ShrinkError::BadShape));
            let tall = Plane { height: side, ..ok };
            assert_eq!(bad(tall), Err(ShrinkError::BadShape));
        }
        // 上限ちょうどの1行は受け、1つ長い1行は（バイトが足りていても）断る。
        let row = vec![0u8; MAX_SIDE + 1];
        let line = |width| Plane {
            data: &row,
            stride: width,
            width,
            height: 1,
            ..ok
        };
        assert!(bad(line(MAX_SIDE)).is_ok());
        assert_eq!(bad(line(MAX_SIDE + 1)), Err(ShrinkError::BadShape));
        // 縦も同じ（1列で、バイトは足りている）。
        let column = |height| Plane {
            data: &row,
            stride: 1,
            width: 1,
            height,
            ..ok
        };
        assert!(bad(column(MAX_SIDE)).is_ok());
        assert_eq!(bad(column(MAX_SIDE + 1)), Err(ShrinkError::BadShape));
        // 1点が4バイトの面で、横の幅×4 があふれる大きさ。
        let huge = Plane {
            width: usize::MAX / 2,
            stride: usize::MAX,
            sample: Sample::Color(PixelOrder::Rgba),
            ..ok
        };
        assert_eq!(bad(huge), Err(ShrinkError::BadShape));
        assert_eq!(
            bad(Plane {
                offset: usize::MAX,
                ..ok
            }),
            Err(ShrinkError::BadShape)
        );
        assert_eq!(
            bad(Plane {
                stride: usize::MAX,
                ..ok
            }),
            Err(ShrinkError::BadShape)
        );
        // 最後の行は、横の幅までしか読まない（行の間隔の余りは、無くてよい）。
        let short = vec![0u8; 70 * 35 + 64];
        assert!(
            bad(Plane {
                data: &short,
                stride: 70,
                ..ok
            })
            .is_ok()
        );
        assert_eq!(
            bad(Plane {
                sample: Sample::Luma {
                    bits: 9,
                    full_range: true
                },
                ..ok
            }),
            Err(ShrinkError::Unsupported)
        );
        assert_eq!(
            bad(Plane {
                orientation: Orientation {
                    rotation: 45,
                    flip: false
                },
                ..ok
            }),
            Err(ShrinkError::Unsupported)
        );
    }
}
