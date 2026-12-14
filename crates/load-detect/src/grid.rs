//! 縮めた画面（升目）と、1コマの明るさの数え方。

/// 升目の横の数。
pub const GRID_W: usize = 64;
/// 升目の縦の数。
pub const GRID_H: usize = 36;
/// 升目の点の数。
pub const GRID_LEN: usize = GRID_W * GRID_H;

/// 1コマぶんの明るさ。左上から右へ、上から下へ並べる。
pub type Luma = [u8; GRID_LEN];

/// 色から明るさを作る（BT.709 の重み。四捨五入）。
///
/// 芯の中で、小数を使うのはここだけ。掛けて足す順を変えると、丸めが変わる色がある。
/// 全部の色（2^24 通り）で、検証の判定と同じ値になることを、試験で固定している。
#[inline]
pub fn luma(r: u8, g: u8, b: u8) -> u8 {
    (0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b)).round() as u8
}

/// 色の並び方（どちらも1点4バイト。4つめは使わない）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PixelOrder {
    /// 赤・緑・青の順（ブラウザの canvas）。
    Rgba,
    /// 青・緑・赤の順（Windows の取り込み）。
    Bgra,
}

/// 升目に縮めた色から、明るさを作る。
pub fn luma_from_pixels(pixels: &[u8; GRID_LEN * 4], order: PixelOrder, out: &mut Luma) {
    let (ri, bi) = match order {
        PixelOrder::Rgba => (0, 2),
        PixelOrder::Bgra => (2, 0),
    };
    for (px, y) in pixels.as_chunks::<4>().0.iter().zip(out.iter_mut()) {
        *y = luma(px[ri], px[1], px[bi]);
    }
}

/// 升目の上の四角（左と上を含み、右と下を含まない）。空の四角は作れない。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Rect {
    x0: u8,
    y0: u8,
    x1: u8,
    y1: u8,
}

impl Rect {
    /// 升目の全部。
    pub const FULL: Rect = Rect {
        x0: 0,
        y0: 0,
        x1: GRID_W as u8,
        y1: GRID_H as u8,
    };

    /// 判定で見る範囲。ゲームの画面の、外側1割ずつを除いた内側。
    /// 端の表示（右下の読み込みの印など）を避ける。左と上は切り捨て、右と下は切り上げ。
    pub const INNER: Rect = Rect {
        x0: 6,
        y0: 3,
        x1: 58,
        y1: 33,
    };

    /// 四角を作る。空・逆さ・升目の外は `None`。
    pub const fn new(x0: u8, y0: u8, x1: u8, y1: u8) -> Option<Rect> {
        if x0 < x1 && y0 < y1 && x1 as usize <= GRID_W && y1 as usize <= GRID_H {
            Some(Rect { x0, y0, x1, y1 })
        } else {
            None
        }
    }

    /// 左の端。
    pub const fn x0(self) -> usize {
        self.x0 as usize
    }
    /// 上の端。
    pub const fn y0(self) -> usize {
        self.y0 as usize
    }
    /// 右の端（含まない）。
    pub const fn x1(self) -> usize {
        self.x1 as usize
    }
    /// 下の端（含まない）。
    pub const fn y1(self) -> usize {
        self.y1 as usize
    }
    /// 横の点の数。
    pub const fn width(self) -> usize {
        self.x1() - self.x0()
    }
    /// 縦の点の数。
    pub const fn height(self) -> usize {
        self.y1() - self.y0()
    }
    /// 点の数。
    pub const fn area(self) -> u32 {
        (self.width() * self.height()) as u32
    }
}

/// 1コマの、見る範囲の明るさのまとめ。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct FrameStats {
    /// 明るさの中央値（暗い方から数えて、半分に届いた所の値）。
    pub median: u8,
    /// 中央値の近く（±`flat_tol`）に入る点の数。
    pub near: u32,
    /// 見る範囲の点の数。
    pub total: u32,
}

/// 見る範囲の明るさを数える。
pub fn frame_stats(luma: &Luma, roi: Rect, flat_tol: u8) -> FrameStats {
    let mut hist = [0u32; 256];
    for row in luma
        .as_chunks::<GRID_W>()
        .0
        .iter()
        .take(roi.y1())
        .skip(roi.y0())
    {
        for &v in &row[roi.x0()..roi.x1()] {
            hist[v as usize] += 1;
        }
    }
    let total = roi.area();

    // 中央値：点の数の半分（奇数なら x.5）に、はじめて届いた値。
    let mut acc = 0u32;
    let mut median = 0u8;
    for (v, &n) in hist.iter().enumerate() {
        acc += n;
        if acc * 2 >= total {
            median = v as u8;
            break;
        }
    }

    let lo = median.saturating_sub(flat_tol) as usize;
    let hi = median.saturating_add(flat_tol) as usize;
    let near = hist[lo..=hi].iter().sum();
    FrameStats {
        median,
        near,
        total,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn filled(v: u8) -> Luma {
        [v; GRID_LEN]
    }

    #[test]
    fn inner_is_the_inner_eighty_percent() {
        // 左・上は切り捨て、右・下は切り上げ（64×36 の1割と9割）。
        assert_eq!(Rect::INNER.x0(), GRID_W / 10);
        assert_eq!(Rect::INNER.y0(), GRID_H / 10);
        assert_eq!(Rect::INNER.x1(), (GRID_W * 9).div_ceil(10));
        assert_eq!(Rect::INNER.y1(), (GRID_H * 9).div_ceil(10));
        assert_eq!(Rect::INNER.area(), 1560);
        assert_eq!(Rect::FULL.area(), GRID_LEN as u32);
    }

    #[test]
    fn rect_rejects_empty_reversed_and_outside() {
        assert!(Rect::new(0, 0, 64, 36).is_some());
        assert!(Rect::new(5, 5, 5, 6).is_none());
        assert!(Rect::new(6, 5, 5, 6).is_none());
        assert!(Rect::new(0, 0, 65, 36).is_none());
        assert!(Rect::new(0, 0, 64, 37).is_none());
    }

    #[test]
    fn luma_matches_known_points() {
        assert_eq!(luma(0, 0, 0), 0);
        assert_eq!(luma(255, 255, 255), 255);
        assert_eq!(luma(255, 0, 0), 54); // 54.213
        assert_eq!(luma(0, 255, 0), 182); // 182.376
        assert_eq!(luma(0, 0, 255), 18); // 18.411
        assert_eq!(luma(100, 100, 100), 100);
    }

    #[test]
    fn luma_of_every_color_matches_the_reference() {
        // 灰色は、そのままの値になる。
        // 全部の色（2^24 通り）の明るさを、赤・緑・青の順に回して、合計と、順に混ぜた値（FNV-1a の 32 ビット）を取る。
        // 比べる相手は、検証の判定の式（`Math.round(0.2126*R + 0.7152*G + 0.0722*B)`）を、Node で同じ順に回して出した値。
        let mut sum = 0u64;
        let mut hash = 0x811c_9dc5u32;
        for r in 0..=255u8 {
            assert_eq!(luma(r, r, r), r);
            for g in 0..=255u8 {
                for b in 0..=255u8 {
                    let y = luma(r, g, b);
                    sum += u64::from(y);
                    hash = (hash ^ u32::from(y)).wrapping_mul(16_777_619);
                }
            }
        }
        assert_eq!(sum, 2_139_095_955);
        assert_eq!(hash, 577_177_370);
    }

    #[test]
    fn pixels_respect_channel_order() {
        let mut px = [0u8; GRID_LEN * 4];
        for p in px.as_chunks_mut::<4>().0 {
            p.copy_from_slice(&[255, 0, 0, 255]);
        }
        let mut out = filled(0);
        luma_from_pixels(&px, PixelOrder::Rgba, &mut out);
        assert!(out.iter().all(|&v| v == 54));
        luma_from_pixels(&px, PixelOrder::Bgra, &mut out);
        assert!(out.iter().all(|&v| v == 18));
    }

    #[test]
    fn stats_of_a_flat_frame() {
        let s = frame_stats(&filled(77), Rect::INNER, 6);
        assert_eq!(
            s,
            FrameStats {
                median: 77,
                near: 1560,
                total: 1560
            }
        );
    }

    #[test]
    fn stats_only_look_inside_the_roi() {
        let mut y = filled(200);
        let roi = Rect::new(10, 5, 20, 9).unwrap();
        for row in roi.y0()..roi.y1() {
            for x in roi.x0()..roi.x1() {
                y[row * GRID_W + x] = 30;
            }
        }
        let s = frame_stats(&y, roi, 6);
        assert_eq!(
            s,
            FrameStats {
                median: 30,
                near: 40,
                total: 40
            }
        );
    }

    /// 見る範囲（INNER の 1560 点）に、値ごとの点の数を詰める。
    fn inner_with(counts: &[(u8, usize)]) -> Luma {
        let mut y = filled(0);
        let mut it = counts.iter().flat_map(|&(v, n)| core::iter::repeat_n(v, n));
        for row in Rect::INNER.y0()..Rect::INNER.y1() {
            for x in Rect::INNER.x0()..Rect::INNER.x1() {
                y[row * GRID_W + x] = it.next().expect("1560 点ぶん渡す");
            }
        }
        assert!(it.next().is_none());
        y
    }

    #[test]
    fn median_takes_the_lower_value_on_an_even_tie() {
        // 780 点と 780 点：半分にちょうど届くのは、暗い方。
        let s = frame_stats(&inner_with(&[(10, 780), (200, 780)]), Rect::INNER, 6);
        assert_eq!(s.median, 10);
        assert_eq!(s.near, 780);
        // 1点でも足りなければ、明るい方。
        let s = frame_stats(&inner_with(&[(10, 779), (200, 781)]), Rect::INNER, 6);
        assert_eq!(s.median, 200);
    }

    #[test]
    fn median_on_an_odd_count_needs_more_than_half() {
        // 25 点：半分は 12.5。12 点では届かず、13 点で届く。
        let roi = Rect::new(0, 0, 5, 5).unwrap();
        let mut y = filled(0);
        let mut put = |n_dark: usize| {
            for i in 0..25 {
                y[(i / 5) * GRID_W + i % 5] = if i < n_dark { 40 } else { 90 };
            }
            frame_stats(&y, roi, 6).median
        };
        assert_eq!(put(12), 90);
        assert_eq!(put(13), 40);
    }

    #[test]
    fn near_counts_plus_minus_tolerance_and_clips_at_the_ends() {
        let s = frame_stats(
            &inner_with(&[(94, 10), (100, 1000), (106, 10), (107, 540)]),
            Rect::INNER,
            6,
        );
        assert_eq!(s.median, 100);
        assert_eq!(s.near, 1020); // 94〜106 を含み、107 は含まない
        let s = frame_stats(&inner_with(&[(0, 1000), (6, 500), (7, 60)]), Rect::INNER, 6);
        assert_eq!((s.median, s.near), (0, 1500));
        let s = frame_stats(
            &inner_with(&[(248, 60), (249, 500), (255, 1000)]),
            Rect::INNER,
            6,
        );
        assert_eq!((s.median, s.near), (255, 1500));
    }
}
