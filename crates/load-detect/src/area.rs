//! 録画の中から、ゲームの画面の範囲を探す。
//!
//! 録画には、ゲームの画面のまわりに、黒い帯（縦長の画面の上下など）や、重ねた表示（区間の表、タイマーなど）が
//! 入っていることがある。キーフレームだけを見て、次の順で範囲を決める。
//! 1. どのコマでも真っ黒な所（帯）を、外側から外す。
//! 2. 残りの半分以上が同じ暗さ・明るさになったコマ（ロード画面の候補）で、点ごとに、その明るさに入った回数を数える。
//!    重ねた表示は、ロード画面と一緒に一様にならないので、外れる。
//!
//! 割合の比べ方は、どれも整数の掛け算（境目ちょうどは、含む側）。

use crate::grid::{GRID_H, GRID_LEN, GRID_W, Luma, Rect};
use crate::judge::Config;

/// 帯とみなす明るさ（これ以下）。
const BAR_LUMA_MAX: u8 = 20;
/// ロード画面の候補のコマが、これより少なければ、範囲は決めない。
const CANDIDATES_MIN: u32 = 3;

/// 探した結果。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Area {
    /// 見たキーフレームの数。
    pub keyframes: u32,
    /// ロード画面の候補になったコマの数。
    pub candidates: u32,
    /// 黒い帯を外した残り。
    pub bars: Rect,
    /// ゲームの画面。見つからず、帯も無いときは `None`（画面の全部を使う）。
    /// 見つからなくても、帯があれば、帯を外した残り。
    pub game: Option<Rect>,
}

/// キーフレームをためて、範囲を探す。
///
/// キーフレーム1枚につき、升目1つぶん（2304 バイト）を持つ。
#[derive(Clone, Debug, Default)]
pub struct AreaFinder {
    frames: Vec<u8>,
}

impl AreaFinder {
    /// 作る。
    pub fn new() -> Self {
        AreaFinder::default()
    }

    /// キーフレームを1枚、受ける（画面の全部を縮めたもの）。
    pub fn push(&mut self, luma: &Luma) {
        self.frames.extend_from_slice(luma);
    }

    /// 受けたキーフレームの数。
    pub fn keyframes(&self) -> usize {
        self.frames.len() / GRID_LEN
    }

    /// 範囲を決める。
    pub fn finish(&self, cfg: &Config) -> Area {
        let k = self.keyframes() as u64;
        if k == 0 {
            return Area {
                keyframes: 0,
                candidates: 0,
                bars: Rect::FULL,
                game: None,
            };
        }

        // 1. 黒い帯：95% 以上のキーフレームで暗い点。行・列の 9 割以上が帯なら、その行・列を外す。
        let mut dark = [0u32; GRID_LEN];
        for y in self.frames.as_chunks::<GRID_LEN>().0 {
            for (n, &v) in dark.iter_mut().zip(y) {
                *n += u32::from(v <= BAR_LUMA_MAX);
            }
        }
        let is_bar = |p: usize| u64::from(dark[p]) * 20 >= k * 19;
        let (mut top, mut bottom, mut left, mut right) = (0, GRID_H, 0, GRID_W);
        let row_bar = |yy: usize, left: usize, right: usize| {
            let m = (left..right).filter(|&x| is_bar(yy * GRID_W + x)).count();
            m * 10 >= (right - left) * 9
        };
        let col_bar = |x: usize, top: usize, bottom: usize| {
            let m = (top..bottom).filter(|&yy| is_bar(yy * GRID_W + x)).count();
            m * 10 >= (bottom - top) * 9
        };
        while top < bottom - 1 && row_bar(top, left, right) {
            top += 1;
        }
        while bottom - 1 > top && row_bar(bottom - 1, left, right) {
            bottom -= 1;
        }
        while left < right - 1 && col_bar(left, top, bottom) {
            left += 1;
        }
        while right - 1 > left && col_bar(right - 1, top, bottom) {
            right -= 1;
        }
        let bars = rect(left, top, right, bottom);
        let trimmed = bars != Rect::FULL;

        // 2. 帯を除いた所で、ロード画面の候補のコマを選び、点ごとに数える。
        let area = (right - left) * (bottom - top);
        let tol = usize::from(cfg.flat_tol);
        let mut hits = [0u32; GRID_LEN];
        let mut candidates = 0u32;
        for y in self.frames.as_chunks::<GRID_LEN>().0 {
            let mut hist = [0usize; 256];
            for row in y.as_chunks::<GRID_W>().0.iter().take(bottom).skip(top) {
                for &v in &row[left..right] {
                    hist[usize::from(v)] += 1;
                }
            }
            // いちばん多くの点が、±tol に入る明るさ。同じ数なら、暗い方を取る。
            // 一様なコマでは、その明るさより tol だけ暗い値になる（検証の判定と同じ。変えると、範囲の答えが変わる）。
            let (mut best, mut mode) = (0usize, 0usize);
            for c in 0..256usize {
                let sum: usize = hist[c.saturating_sub(tol)..=(c + tol).min(255)]
                    .iter()
                    .sum();
                if c == 0 || sum > best {
                    (best, mode) = (sum, c);
                }
            }
            let load_like = mode <= usize::from(cfg.night_max) || mode >= usize::from(cfg.day_min);
            if best * 2 >= area && load_like {
                candidates += 1;
                for yy in top..bottom {
                    for x in left..right {
                        let p = yy * GRID_W + x;
                        hits[p] += u32::from(usize::from(y[p]).abs_diff(mode) <= tol);
                    }
                }
            }
        }

        // 候補のコマの 6 割以上で、その明るさに入った点。行・列の半分以上がそうなら、ゲームの画面の行・列。
        let mut game = None;
        if candidates >= CANDIDATES_MIN {
            let on = |p: usize| u64::from(hits[p]) * 5 >= u64::from(candidates) * 3;
            let row_on = |yy: usize| {
                (left..right).filter(|&x| on(yy * GRID_W + x)).count() * 2 >= right - left
            };
            let col_on = |x: usize| {
                (top..bottom).filter(|&yy| on(yy * GRID_W + x)).count() * 2 >= bottom - top
            };
            let y0 = (top..bottom).find(|&yy| row_on(yy));
            let y1 = (top..bottom).rfind(|&yy| row_on(yy));
            let x0 = (left..right).find(|&x| col_on(x));
            let x1 = (left..right).rfind(|&x| col_on(x));
            if let (Some(y0), Some(y1), Some(x0), Some(x1)) = (y0, y1, x0, x1) {
                game = Some(rect(x0, y0, x1 + 1, y1 + 1));
            }
        }
        if game.is_none() && trimmed {
            game = Some(bars);
        }
        Area {
            keyframes: k.min(u64::from(u32::MAX)) as u32,
            candidates,
            bars,
            game,
        }
    }
}

/// 升目の中の、空でない四角（ここに来る値は、作り方から、必ずそうなっている）。
fn rect(x0: usize, y0: usize, x1: usize, y1: usize) -> Rect {
    Rect::new(x0 as u8, y0 as u8, x1 as u8, y1 as u8).unwrap_or(Rect::FULL)
}

#[cfg(test)]
mod tests {
    use super::*;

    const C: Config = Config::DEFAULT;

    fn filled(v: u8) -> Luma {
        [v; GRID_LEN]
    }

    fn paint(y: &mut Luma, r: Rect, v: u8) {
        for yy in r.y0()..r.y1() {
            for x in r.x0()..r.x1() {
                y[yy * GRID_W + x] = v;
            }
        }
    }

    fn r(x0: u8, y0: u8, x1: u8, y1: u8) -> Rect {
        Rect::new(x0, y0, x1, y1).unwrap()
    }

    /// まだらな絵（一様でないコマ）。8 通りの明るさ（30〜226。となりとの差は 28）が、同じ数ずつ散らばる。
    fn busy(seed: usize) -> Luma {
        let mut y = filled(0);
        for (p, v) in y.iter_mut().enumerate() {
            *v = 30 + ((p * 37 + seed * 101) % 8) as u8 * 28;
        }
        y
    }

    fn find(frames: &[Luma]) -> Area {
        let mut f = AreaFinder::new();
        for y in frames {
            f.push(y);
        }
        assert_eq!(f.keyframes(), frames.len());
        f.finish(&C)
    }

    #[test]
    fn no_keyframes() {
        let a = find(&[]);
        assert_eq!(
            a,
            Area {
                keyframes: 0,
                candidates: 0,
                bars: Rect::FULL,
                game: None
            }
        );
    }

    #[test]
    fn nothing_to_find_in_busy_frames() {
        let frames: Vec<Luma> = (0..10).map(busy).collect();
        let a = find(&frames);
        assert_eq!(
            a,
            Area {
                keyframes: 10,
                candidates: 0,
                bars: Rect::FULL,
                game: None
            }
        );
    }

    #[test]
    fn full_screen_game_is_found_as_the_full_grid() {
        // 画面の全部がゲーム：ロード画面（昼 3 枚）と、まだらな絵。
        let mut frames: Vec<Luma> = (0..7).map(busy).collect();
        frames.extend([filled(240), filled(240), filled(241)]);
        let a = find(&frames);
        assert_eq!(a.candidates, 3);
        assert_eq!(a.bars, Rect::FULL);
        assert_eq!(a.game, Some(Rect::FULL));
    }

    #[test]
    fn two_candidates_are_not_enough() {
        let mut frames: Vec<Luma> = (0..7).map(busy).collect();
        frames.extend([filled(240), filled(240)]);
        let a = find(&frames);
        assert_eq!((a.candidates, a.game), (2, None));
    }

    #[test]
    fn black_bars_are_trimmed_and_used_when_no_load_screen_is_seen() {
        // 上下に黒い帯。ロード画面は無い：帯を外した残りを使う。
        let inner = r(0, 8, 64, 28);
        let frames: Vec<Luma> = (0..10)
            .map(|i| {
                let mut y = filled(0);
                let b = busy(i);
                for yy in inner.y0()..inner.y1() {
                    for x in inner.x0()..inner.x1() {
                        y[yy * GRID_W + x] = b[yy * GRID_W + x];
                    }
                }
                y
            })
            .collect();
        let a = find(&frames);
        assert_eq!(a.bars, inner);
        assert_eq!(a.game, Some(inner));
        assert_eq!(a.candidates, 0);
    }

    #[test]
    fn bars_tolerate_a_few_bright_frames_and_a_few_bright_points() {
        // 帯の点は、キーフレームの 95% 以上で暗ければよい：20 枚のうち 1 枚が明るくても、帯。2 枚なら、帯でない。
        let inner = r(10, 0, 54, 36);
        let mk = |bright_frames: usize| -> Vec<Luma> {
            (0..20)
                .map(|i| {
                    let mut y = filled(if i < bright_frames { 200 } else { 20 });
                    paint(&mut y, inner, if i % 2 == 0 { 60 } else { 130 });
                    y
                })
                .collect()
        };
        assert_eq!(find(&mk(1)).bars, inner);
        assert_eq!(find(&mk(2)).bars, Rect::FULL);

        // 行の 9 割以上が帯なら、その行を外す：上の 4 行で、64 点のうち 6 点が明るい（58 点が帯）→ 外す。7 点なら外さない。
        let mk = |bright_points: usize| -> Vec<Luma> {
            (0..10)
                .map(|i| {
                    let mut y = filled(if i % 2 == 0 { 60 } else { 130 });
                    paint(&mut y, r(0, 0, 64, 4), 0);
                    paint(&mut y, r(0, 0, bright_points as u8, 4), 90);
                    y
                })
                .collect()
        };
        assert_eq!(find(&mk(6)).bars, r(0, 4, 64, 36));
        assert_eq!(find(&mk(7)).bars, Rect::FULL);
    }

    #[test]
    fn an_overlay_inside_the_frame_is_left_out() {
        // 縦長の録画：上下に黒い帯、その内側の左に、重ねた表示（ロード中も変わらない明るさ 128）。
        // ゲームの画面は、その右。ロード画面（夜）が 4 枚。
        let stage = r(0, 6, 64, 30);
        let overlay = r(0, 6, 14, 30);
        let game = r(14, 6, 64, 30);
        let mut frames: Vec<Luma> = Vec::new();
        for i in 0..12 {
            let mut y = filled(0);
            let b = busy(i);
            for yy in stage.y0()..stage.y1() {
                for x in stage.x0()..stage.x1() {
                    y[yy * GRID_W + x] = b[yy * GRID_W + x];
                }
            }
            if i % 3 == 0 {
                paint(&mut y, game, 8);
            }
            paint(&mut y, overlay, 128);
            frames.push(y);
        }
        let a = find(&frames);
        assert_eq!(a.bars, stage);
        assert_eq!(a.candidates, 4);
        assert_eq!(a.game, Some(game));
    }

    #[test]
    fn a_frame_needs_half_of_the_area_at_one_brightness_to_be_a_candidate() {
        // 2304 点の半分（1152 点）が同じ明るさなら、候補。1 点でも足りなければ、候補でない。
        let mk = |n: usize| -> Vec<Luma> {
            (0..5)
                .map(|_| {
                    let mut y = filled(0);
                    for (p, v) in y.iter_mut().enumerate() {
                        // 残りは、夜でも昼でもない2通りの明るさに分けて、ロード画面の明るさ（±6）から外す。
                        *v = if p < n {
                            250
                        } else if p % 2 == 0 {
                            110
                        } else {
                            140
                        };
                    }
                    y
                })
                .collect()
        };
        assert_eq!(find(&mk(1152)).candidates, 5);
        assert_eq!(find(&mk(1151)).candidates, 0);
    }

    #[test]
    fn candidates_are_chosen_by_the_lower_edge_of_the_brightness_window() {
        // いちばん多くの点が入る幅（±6）のうち、いちばん暗い所を、そのコマの明るさとして見る（検証の判定と同じ）。
        // 一様なコマの明るさが v なら、見る値は v-6。だから、候補にならないのは、v が 107〜155 のとき。
        let a = find(&[filled(107), filled(125), filled(149), filled(155)]);
        assert_eq!((a.candidates, a.game), (0, None));
        let a = find(&[filled(106), filled(156), filled(0), filled(255)]);
        assert_eq!((a.candidates, a.game), (4, Some(Rect::FULL)));
    }

    #[test]
    fn points_need_sixty_percent_of_the_candidates() {
        // 候補 5 枚。左の 20 列は、そのうち 3 枚（60%）でロード画面の明るさ → 含む。右の 20 列は 2 枚 → 含まない。
        let mut frames = Vec::new();
        for i in 0..5 {
            let mut y = filled(240);
            if i >= 3 {
                paint(&mut y, r(0, 0, 20, 36), 120);
            } else {
                paint(&mut y, r(44, 0, 64, 36), 120);
            }
            frames.push(y);
        }
        let a = find(&frames);
        assert_eq!(a.candidates, 5);
        assert_eq!(a.game, Some(r(0, 0, 44, 36)));
    }

    #[test]
    fn a_row_with_exactly_half_of_its_points_is_part_of_the_game() {
        // ロード画面（昼）の 1 行め：左の半分（32 点）だけがロード画面の明るさで、右の半分は別の明るさ。
        // ちょうど半分の行は、ゲームの画面に入れる。
        let mut load = filled(240);
        paint(&mut load, r(32, 0, 64, 1), 100);
        let mut frames: Vec<Luma> = (0..7).map(busy).collect();
        frames.extend([load; 3]);
        let a = find(&frames);
        assert_eq!(a.candidates, 3);
        assert_eq!(a.bars, Rect::FULL);
        assert_eq!(a.game, Some(Rect::FULL));
        // 半分に 1 点足りない行は、入れない。
        paint(&mut load, r(31, 0, 32, 1), 100);
        let mut frames: Vec<Luma> = (0..7).map(busy).collect();
        frames.extend([load; 3]);
        assert_eq!(find(&frames).game, Some(r(0, 1, 64, 36)));
    }

    #[test]
    fn a_column_with_exactly_ninety_percent_bar_points_is_trimmed() {
        // 上下の帯を外すと、残りは 20 行。左の 3 列で、20 点のうち 18 点（ちょうど 9 割）が帯なら、その列を外す。
        // 17 点なら、外さない。
        let mk = |bar_points: u8| -> Vec<Luma> {
            (0..10)
                .map(|i| {
                    let mut y = filled(0);
                    paint(&mut y, r(0, 8, 64, 28), if i % 2 == 0 { 60 } else { 130 });
                    paint(&mut y, r(0, 8, 3, 8 + bar_points), 0);
                    y
                })
                .collect()
        };
        assert_eq!(find(&mk(18)).bars, r(3, 8, 64, 28));
        assert_eq!(find(&mk(17)).bars, r(0, 8, 64, 28));
    }

    #[test]
    fn all_black_keyframes_shrink_to_the_last_cell() {
        // どのキーフレームも真っ黒：帯を外していくと、右下の 1 点だけが残る（少なくとも 1 行・1 列は残す。検証の判定と同じ）。
        let a = find(&[filled(0), filled(3), filled(20)]);
        assert_eq!(a.bars, r(63, 35, 64, 36));
        assert_eq!(a.game, Some(r(63, 35, 64, 36)));
        assert_eq!(a.candidates, 3);
    }
}
