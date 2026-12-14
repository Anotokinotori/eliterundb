//! ロード画面の判定の芯。
//!
//! 判定が受け取るのは、決まった大きさ（64×36）に縮めた画面の明るさと、そのコマの時刻だけです。
//! 画面を取り込む・動画を読む所は、呼ぶ側（ブラウザと PC のアプリ）が持ちます。
//! 読んだコマを縮める決まりは、[`shrink`] にあります（ブラウザと PC のアプリで、同じ値にするため。使うかは呼ぶ側が決める）。
//! PC のライブ計測でも、録画の解析でも、同じこの芯を通します（MEAS-DEC-0014・DK-0013）。
//!
//! 計算は整数だけで行います（色から明るさを作る1か所を除く）。時刻は整数のマイクロ秒です。
//! 小数の丸めで、環境によって答えが変わる所を作らないためです。
//! スレッド・時計・ファイル・乱数は使いません。外の部品もありません。
//!
//! 流れ：
//! 1. [`AreaFinder`]：キーフレームから、ゲームの画面の範囲を探す（録画の解析だけ）。
//! 2. [`shrink`]：読んだコマのゲームの画面を、升目の明るさに縮める（録画の解析。PC のライブ計測は、呼ぶ側の縮め方でもよい）。
//! 3. [`frame_stats`] と [`classify`]：1コマが、ロード画面か（夜・昼）を見る。
//! 4. [`Segmenter`] か [`segment_all`]：コマの並びから、ロードの区間を組み立てる。

#![forbid(unsafe_code)]

mod area;
mod grid;
mod judge;
mod segment;
mod shrink;

pub use area::{Area, AreaFinder};
pub use grid::{
    FrameStats, GRID_H, GRID_LEN, GRID_W, Luma, PixelOrder, Rect, frame_stats, luma,
    luma_from_pixels,
};
pub use judge::{Config, Kind, classify, judge_frame};
pub use segment::{Segment, Segmenter, segment_all};
pub use shrink::{MAX_SIDE, Orientation, Plane, Sample, ShrinkError, shrink};

/// 入口で断るときの理由。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Error {
    /// 設定の値が、範囲の外。
    BadConfig,
    /// 時刻が、前のコマより戻った。1コマずつの形では扱えない（[`segment_all`] を使う）。
    TimeWentBack,
}

impl core::fmt::Display for Error {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str(match self {
            Error::BadConfig => "設定の値が範囲の外です",
            Error::TimeWentBack => "時刻が前のコマより戻りました",
        })
    }
}

impl std::error::Error for Error {}
