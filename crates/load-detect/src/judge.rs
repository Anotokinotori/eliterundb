//! 1コマが、ロード画面かどうか。

use crate::Error;
use crate::grid::{FrameStats, Luma, Rect, frame_stats};

/// ロード画面の種類。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// 暗いロード画面。
    Night,
    /// 明るいロード画面。
    Day,
}

/// 判定の設定。値は、どれも整数（割合は千分率、時間はマイクロ秒）。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Config {
    /// 中央値がこれ以下なら、夜。
    pub night_max: u8,
    /// 中央値がこれ以上なら、昼。
    pub day_min: u8,
    /// 「ほぼ同じ明るさ」とみなす幅（中央値からの差）。
    pub flat_tol: u8,
    /// 見る範囲のうち、ほぼ同じ明るさの点が、これ以上の割合（千分率）なら、一様とみなす。
    pub flat_min_permille: u16,
    /// これより短い区間は、ロードとして数えない。
    pub min_dur_us: i64,
    /// 同じ種類の区間のすき間が、これ以下なら、1つにつなぐ。
    pub merge_gap_us: i64,
}

impl Config {
    /// 検証で使った値。
    pub const DEFAULT: Config = Config {
        night_max: 100,
        day_min: 150,
        flat_tol: 6,
        flat_min_permille: 850,
        min_dur_us: 800_000,
        merge_gap_us: 150_000,
    };

    /// 値が、意味の通る範囲にあるか。
    pub fn validate(&self) -> Result<(), Error> {
        let ok = self.night_max < self.day_min
            && self.flat_min_permille <= 1000
            && self.min_dur_us >= 0
            && self.merge_gap_us >= 0;
        if ok { Ok(()) } else { Err(Error::BadConfig) }
    }
}

impl Default for Config {
    fn default() -> Self {
        Config::DEFAULT
    }
}

/// 数えた結果から、1コマを判定する。
///
/// 見る範囲のほとんどが同じ明るさで、その明るさが暗ければ夜、明るければ昼。どちらでもなければ `None`。
/// 割合は、割り算をせずに、整数の掛け算で比べる（ちょうど境目の値も、一様の側に入る）。
pub fn classify(stats: FrameStats, cfg: &Config) -> Option<Kind> {
    let near = u64::from(stats.near) * 1000;
    let need = u64::from(cfg.flat_min_permille) * u64::from(stats.total);
    if near < need {
        return None;
    }
    if stats.median <= cfg.night_max {
        Some(Kind::Night)
    } else if stats.median >= cfg.day_min {
        Some(Kind::Day)
    } else {
        None
    }
}

/// 1コマを判定する（ゲームの画面の内側を見る）。
///
/// 渡すのは、ゲームの画面だけを縮めたもの。録画で、まわりに帯や重ねた表示があるときは、
/// 先に [`crate::AreaFinder`] で範囲を探し、そこを切り取ってから縮める。
pub fn judge_frame(luma: &Luma, cfg: &Config) -> Option<Kind> {
    classify(frame_stats(luma, Rect::INNER, cfg.flat_tol), cfg)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn stats(median: u8, near: u32) -> FrameStats {
        FrameStats {
            median,
            near,
            total: 1560,
        }
    }

    #[test]
    fn default_is_valid() {
        assert_eq!(Config::DEFAULT.validate(), Ok(()));
        assert_eq!(Config::default(), Config::DEFAULT);
    }

    #[test]
    fn validate_rejects_out_of_range_values() {
        let bad = [
            Config {
                night_max: 150,
                day_min: 150,
                ..Config::DEFAULT
            },
            Config {
                night_max: 200,
                day_min: 100,
                ..Config::DEFAULT
            },
            Config {
                flat_min_permille: 1001,
                ..Config::DEFAULT
            },
            Config {
                min_dur_us: -1,
                ..Config::DEFAULT
            },
            Config {
                merge_gap_us: -1,
                ..Config::DEFAULT
            },
        ];
        for c in bad {
            assert_eq!(c.validate(), Err(Error::BadConfig), "{c:?}");
        }
        let edge = Config {
            night_max: 0,
            day_min: 1,
            flat_tol: 255,
            flat_min_permille: 1000,
            min_dur_us: 0,
            merge_gap_us: 0,
        };
        assert_eq!(edge.validate(), Ok(()));
    }

    #[test]
    fn brightness_boundaries() {
        let c = Config::DEFAULT;
        assert_eq!(classify(stats(0, 1560), &c), Some(Kind::Night));
        assert_eq!(classify(stats(100, 1560), &c), Some(Kind::Night));
        assert_eq!(classify(stats(101, 1560), &c), None);
        assert_eq!(classify(stats(149, 1560), &c), None);
        assert_eq!(classify(stats(150, 1560), &c), Some(Kind::Day));
        assert_eq!(classify(stats(255, 1560), &c), Some(Kind::Day));
    }

    #[test]
    fn flatness_boundary_is_inclusive() {
        // 1560 点の 85% は、ちょうど 1326 点。
        let c = Config::DEFAULT;
        assert_eq!(classify(stats(10, 1326), &c), Some(Kind::Night));
        assert_eq!(classify(stats(10, 1325), &c), None);
        assert_eq!(classify(stats(200, 1326), &c), Some(Kind::Day));
        assert_eq!(classify(stats(200, 1325), &c), None);
    }

    #[test]
    fn flatness_boundary_does_not_depend_on_rounding() {
        // 小数で比べると、境目ちょうどの値が、しきい値によって入ったり外れたりする（0.9 など）。
        // 整数で比べるので、どのしきい値でも、境目ちょうどは一様の側。
        for permille in [0u16, 1, 500, 850, 900, 999, 1000] {
            let c = Config {
                flat_min_permille: permille,
                ..Config::DEFAULT
            };
            let total = 1000u32;
            let at = FrameStats {
                median: 0,
                near: u32::from(permille),
                total,
            };
            assert_eq!(classify(at, &c), Some(Kind::Night), "{permille}");
            if permille > 0 {
                let below = FrameStats {
                    median: 0,
                    near: u32::from(permille) - 1,
                    total,
                };
                assert_eq!(classify(below, &c), None, "{permille}");
            }
        }
    }

    #[test]
    fn judge_frame_looks_only_at_the_inner_area() {
        // 内側は一様に暗く、外側の縁だけ明るい：縁は見ないので、夜。
        let mut y = [255u8; crate::GRID_LEN];
        for row in Rect::INNER.y0()..Rect::INNER.y1() {
            for x in Rect::INNER.x0()..Rect::INNER.x1() {
                y[row * crate::GRID_W + x] = 5;
            }
        }
        assert_eq!(judge_frame(&y, &Config::DEFAULT), Some(Kind::Night));
        // 内側の 15% を超える点が外れると、一様でない。
        let mut n = 0;
        'outer: for row in Rect::INNER.y0()..Rect::INNER.y1() {
            for x in Rect::INNER.x0()..Rect::INNER.x1() {
                if n == 235 {
                    break 'outer;
                }
                y[row * crate::GRID_W + x] = 120;
                n += 1;
            }
        }
        assert_eq!(judge_frame(&y, &Config::DEFAULT), None); // 1325 点
    }
}
