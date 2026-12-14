//! ロード画面の判定の芯を、ブラウザ（WebAssembly）から呼ぶための入口。
//!
//! 録画を1本、解析する流れに合わせてある。判定の中身は、芯（`erd-load-detect`）にあり、ここには無い。
//!
//! 1. `ld_new` で、作業の場所を作る。
//! 2. （録画のまわりに帯や重ねた表示があるかもしれないとき）キーフレームごとに、画面の全部を 64×36 に縮めた
//!    色（RGBA）を `ld_pixels_ptr` の所へ書き、`ld_area_push` を呼ぶ。終わったら `ld_area_finish`。
//!    ゲームの画面の範囲が返ったら、次の手順では、そこを切り取ってから縮める。
//! 3. コマごとに、ゲームの画面を 64×36 に縮めた色を同じ所へ書き、`ld_frame_push(時刻)` を呼ぶ。
//! 4. `ld_finish` で、ロードの区間を組み立てる。結果は `ld_out_ptr`・`ld_out_len` で読む。
//! 5. `ld_free` で、作業の場所を返す。
//!
//! 決まりごと：
//! - 時刻は、マイクロ秒の整数。64 ビットの小数（f64）で受け渡すが、端数のある値・2^52 を超える値は断る。
//! - 結果は、f64 の並び（どの値も整数）。
//! - 外から取り込むものは無い（このモジュールだけで動く）。
//! - メモリが増えると、JavaScript の側で作ったメモリの見え方（`Uint8Array` など）は使えなくなる。
//!   書く・読むたびに、`memory.buffer` から作り直す。

use erd_load_detect::{
    AreaFinder, Config, GRID_LEN, Kind, Luma, PixelOrder, Rect, judge_frame, luma_from_pixels,
    segment_all,
};

/// 入口の形の版。形を変えたら上げる（呼ぶ側は、はじめに確かめる）。
const ABI_VERSION: u32 = 1;
/// 色を書く場所の大きさ（64×36 点、1点4バイト）。
const PIXELS_LEN: usize = GRID_LEN * 4;
/// 受ける時刻の大きさの上限（2^52 マイクロ秒）。これ以下なら、f64 で整数をそのまま表せ、足しても崩れない。
const TS_ABS_MAX: f64 = 4_503_599_627_370_496.0;

/// 時刻が、マイクロ秒の整数として受けられない。
const ERR_BAD_TIME: i32 = -1;
/// 作業の場所が無い（`ld_new` の値でない）。
const ERR_NO_CTX: i32 = -2;

/// 録画1本ぶんの、作業の場所。
pub struct Ctx {
    cfg: Config,
    pixels: [u8; PIXELS_LEN],
    luma: Luma,
    area: AreaFinder,
    frames: Vec<(i64, Option<Kind>)>,
    out: Vec<f64>,
}

impl Ctx {
    fn new() -> Box<Ctx> {
        Box::new(Ctx {
            cfg: Config::DEFAULT,
            pixels: [0; PIXELS_LEN],
            luma: [0; GRID_LEN],
            area: AreaFinder::new(),
            frames: Vec::new(),
            out: Vec::new(),
        })
    }

    fn load_luma(&mut self) {
        luma_from_pixels(&self.pixels, PixelOrder::Rgba, &mut self.luma);
    }

    fn area_push(&mut self) {
        self.load_luma();
        self.area.push(&self.luma);
    }

    fn area_finish(&mut self) -> i32 {
        let a = self.area.finish(&self.cfg);
        // キーフレームは、もう要らない。
        self.area = AreaFinder::new();
        let game = a.game.unwrap_or(Rect::FULL);
        self.out.clear();
        self.out
            .extend([f64::from(a.keyframes), f64::from(a.candidates)]);
        for r in [a.bars, game] {
            self.out
                .extend([r.x0() as f64, r.y0() as f64, r.x1() as f64, r.y1() as f64]);
        }
        i32::from(a.game.is_some())
    }

    fn frame_push(&mut self, ts_us: f64) -> i32 {
        if !(ts_us.is_finite() && ts_us.fract() == 0.0 && ts_us.abs() <= TS_ABS_MAX) {
            return ERR_BAD_TIME;
        }
        self.load_luma();
        let kind = judge_frame(&self.luma, &self.cfg);
        self.frames.push((ts_us as i64, kind));
        kind_code(kind)
    }

    fn finish(&mut self) -> i32 {
        // 設定は、芯の決まった値なので、断られない。
        let segs = segment_all(&mut self.frames, &self.cfg).unwrap_or_default();
        self.out.clear();
        for s in &segs {
            self.out.extend([
                f64::from(kind_code(Some(s.kind))),
                s.start_us as f64,
                s.end_us as f64,
            ]);
        }
        i32::try_from(segs.len()).unwrap_or(i32::MAX)
    }
}

fn kind_code(kind: Option<Kind>) -> i32 {
    match kind {
        None => 0,
        Some(Kind::Night) => 1,
        Some(Kind::Day) => 2,
    }
}

/// 入口の形の版。
#[unsafe(no_mangle)]
pub extern "C" fn ld_abi_version() -> u32 {
    ABI_VERSION
}

/// 色を書く場所の大きさ（バイト）。
#[unsafe(no_mangle)]
pub extern "C" fn ld_pixels_len() -> u32 {
    PIXELS_LEN as u32
}

/// 作業の場所を作る。使い終わったら、`ld_free` に渡す。
#[unsafe(no_mangle)]
pub extern "C" fn ld_new() -> *mut Ctx {
    Box::into_raw(Ctx::new())
}

/// 作業の場所を返す。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_free(ctx: *mut Ctx) {
    if !ctx.is_null() {
        // SAFETY: 呼ぶ側の約束から、`ld_new` が `Box` から作った値で、まだ生きている。
        drop(unsafe { Box::from_raw(ctx) });
    }
}

/// 色を書く場所（`ld_pixels_len` バイト。左上から、赤・緑・青・使わない1バイトの順）。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_pixels_ptr(ctx: *mut Ctx) -> *mut u8 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => c.pixels.as_mut_ptr(),
        None => core::ptr::null_mut(),
    }
}

/// 書いた色を、キーフレームの1枚として受ける（ゲームの画面の範囲を探すため）。
///
/// 返す値：0。作業の場所が無ければ、負の値。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_area_push(ctx: *mut Ctx) -> i32 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => {
            c.area_push();
            0
        }
        None => ERR_NO_CTX,
    }
}

/// 受けたキーフレームから、ゲームの画面の範囲を決める。受けたキーフレームは、ここで手放す。
///
/// 返す値：1＝範囲が決まった（次からは、そこを切り取ってから縮める）。0＝決まらない（画面の全部を使う）。
/// 作業の場所が無ければ、負の値。
///
/// 結果の並び（10 個）：キーフレームの数、ロード画面の候補の数、
/// 黒い帯を外した残り（左・上・右・下）、ゲームの画面（左・上・右・下）。
/// 範囲は、64×36 の升目の単位（右と下は、含まない端）。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_area_finish(ctx: *mut Ctx) -> i32 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => c.area_finish(),
        None => ERR_NO_CTX,
    }
}

/// 書いた色を、1コマとして受ける。`ts_us` は、そのコマの時刻（マイクロ秒の整数）。
///
/// 返す値：0＝ロード画面でない、1＝夜、2＝昼。
/// 時刻が受けられない値なら、負の値（そのコマは数えない）。作業の場所が無ければ、負の値。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_frame_push(ctx: *mut Ctx, ts_us: f64) -> i32 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => c.frame_push(ts_us),
        None => ERR_NO_CTX,
    }
}

/// 受けたコマの全部から、ロードの区間を組み立てる。
///
/// 返す値：区間の数。作業の場所が無ければ、負の値。
///
/// 結果の並び（区間ごとに 3 個）：種類（1＝夜、2＝昼）、始まり、終わり（どちらもマイクロ秒）。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_finish(ctx: *mut Ctx) -> i32 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => c.finish(),
        None => ERR_NO_CTX,
    }
}

/// 結果の並びの場所。次に `ld_area_finish`・`ld_finish` を呼ぶまで使える。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_out_ptr(ctx: *const Ctx) -> *const f64 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_ref() } {
        Some(c) => c.out.as_ptr(),
        None => core::ptr::null(),
    }
}

/// 結果の並びの、値の数。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_out_len(ctx: *const Ctx) -> u32 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_ref() } {
        Some(c) => u32::try_from(c.out.len()).unwrap_or(u32::MAX),
        None => 0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fill(c: &mut Ctx, rgb: [u8; 3]) {
        for px in c.pixels.as_chunks_mut::<4>().0 {
            px.copy_from_slice(&[rgb[0], rgb[1], rgb[2], 255]);
        }
    }

    fn fill_busy(c: &mut Ctx, seed: usize) {
        for (p, px) in c.pixels.as_chunks_mut::<4>().0.iter_mut().enumerate() {
            let v = 30 + ((p * 37 + seed * 101) % 8) as u8 * 28;
            px.copy_from_slice(&[v, v, v, 255]);
        }
    }

    #[test]
    fn a_recording_goes_through_from_frames_to_segments() {
        let mut c = Ctx::new();
        // 60 コマ毎秒。0.5 秒の絵 → 1.0 秒の夜 → 0.5 秒の絵 → 1.0 秒の昼 → 0.5 秒の絵。
        let plan = [
            (30, None),
            (60, Some([4, 4, 6])),
            (30, None),
            (60, Some([250, 250, 250])),
            (30, None),
        ];
        let mut i = 0i64;
        for (n, color) in plan {
            for _ in 0..n {
                match color {
                    Some(rgb) => fill(&mut c, rgb),
                    None => fill_busy(&mut c, i as usize),
                }
                let want = match color {
                    None => 0,
                    Some([4, ..]) => 1,
                    Some(_) => 2,
                };
                assert_eq!(c.frame_push((i * 16_667) as f64), want);
                i += 1;
            }
        }
        assert_eq!(c.finish(), 2);
        let f = 16_667.0;
        assert_eq!(c.out, [1.0, 30.0 * f, 90.0 * f, 2.0, 120.0 * f, 180.0 * f]);
        // もう一度呼んでも、同じ答え。
        assert_eq!(c.finish(), 2);
        assert_eq!(c.out.len(), 6);
    }

    #[test]
    fn frames_may_arrive_out_of_order() {
        let mut c = Ctx::new();
        let order: Vec<i64> = (0..120)
            .map(|i| if i % 2 == 0 { i + 1 } else { i - 1 })
            .collect();
        for i in order {
            if (10..100).contains(&i) {
                fill(&mut c, [0, 0, 0]);
            } else {
                fill_busy(&mut c, i as usize);
            }
            c.frame_push((i * 20_000) as f64);
        }
        assert_eq!(c.finish(), 1);
        assert_eq!(c.out, [1.0, 200_000.0, 2_000_000.0]);
    }

    #[test]
    fn pixels_are_read_as_rgba() {
        // [255, 160, 0] は、RGBA の順に読めば明るさ 169（昼）。BGRA の順に読むと 133 で、どちらでもない。
        let mut c = Ctx::new();
        for i in 0..60 {
            fill(&mut c, [255, 160, 0]);
            assert_eq!(c.frame_push(f64::from(i) * 20_000.0), 2);
        }
        assert_eq!(c.finish(), 1);
        assert_eq!(c.out, [2.0, 0.0, 1_200_000.0]);
    }

    #[test]
    fn times_that_are_not_whole_microseconds_are_refused() {
        let mut c = Ctx::new();
        for bad in [
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            0.5,
            -1.25,
            TS_ABS_MAX * 2.0,
        ] {
            assert_eq!(c.frame_push(bad), ERR_BAD_TIME, "{bad}");
        }
        assert!(c.frames.is_empty());
        for ok in [0.0, -0.0, -5.0, 1e15, TS_ABS_MAX, -TS_ABS_MAX] {
            assert!(c.frame_push(ok) >= 0, "{ok}");
        }
        assert_eq!(c.frames.len(), 6);
    }

    #[test]
    fn the_game_area_comes_back_in_grid_cells() {
        let mut c = Ctx::new();
        // 上下 6 行ずつが黒い帯。内側は、ロード画面（昼）が 3 枚と、絵が 6 枚。
        for i in 0..9usize {
            if i % 3 == 0 {
                fill(&mut c, [240, 240, 240]);
            } else {
                fill_busy(&mut c, i);
            }
            for px in c.pixels.as_chunks_mut::<4>().0.iter_mut().take(6 * 64) {
                px.copy_from_slice(&[0, 0, 0, 255]);
            }
            for px in c.pixels.as_chunks_mut::<4>().0.iter_mut().skip(30 * 64) {
                px.copy_from_slice(&[0, 0, 0, 255]);
            }
            c.area_push();
        }
        assert_eq!(c.area_finish(), 1);
        assert_eq!(
            c.out,
            [9.0, 3.0, 0.0, 6.0, 64.0, 30.0, 0.0, 6.0, 64.0, 30.0]
        );
        // キーフレームは手放している。続けて呼ぶと、何も無いときの答え。
        assert_eq!(c.area_finish(), 0);
        assert_eq!(
            c.out,
            [0.0, 0.0, 0.0, 0.0, 64.0, 36.0, 0.0, 0.0, 64.0, 36.0]
        );
    }

    #[test]
    fn the_raw_entry_points_work_and_tolerate_a_missing_context() {
        assert_eq!(ld_abi_version(), ABI_VERSION);
        assert_eq!(ld_pixels_len(), 9216);
        let ctx = ld_new();
        // SAFETY: `ctx` は、上で `ld_new` が返した値。最後に1度だけ `ld_free` に渡す。
        // 色の場所は、`ld_pixels_len` バイトぶん、`ctx` が生きている間、読み書きできる。
        // 色の場所への参照は、使うたびに取り直す（入口を呼んだあとまで、前に取った参照を持ち越さない）。
        unsafe {
            let fill = |v: u8| {
                core::slice::from_raw_parts_mut(ld_pixels_ptr(ctx), ld_pixels_len() as usize)
                    .fill(v);
            };
            fill(200);
            assert_eq!(ld_area_push(ctx), 0);
            assert_eq!(ld_area_finish(ctx), 0);
            assert_eq!(ld_out_len(ctx), 10);
            fill(0);
            for i in 0..60 {
                assert_eq!(ld_frame_push(ctx, f64::from(i) * 20_000.0), 1);
            }
            assert_eq!(ld_frame_push(ctx, 0.5), ERR_BAD_TIME);
            assert_eq!(ld_finish(ctx), 1);
            assert_eq!(ld_out_len(ctx), 3);
            let out = core::slice::from_raw_parts(ld_out_ptr(ctx), 3);
            assert_eq!(out, [1.0, 0.0, 1_200_000.0]);
            ld_free(ctx);

            let none: *mut Ctx = core::ptr::null_mut();
            assert!(ld_pixels_ptr(none).is_null());
            assert_eq!(ld_area_push(none), ERR_NO_CTX);
            assert_eq!(ld_area_finish(none), ERR_NO_CTX);
            assert_eq!(ld_frame_push(none, 0.0), ERR_NO_CTX);
            assert_eq!(ld_finish(none), ERR_NO_CTX);
            assert!(ld_out_ptr(none).is_null());
            assert_eq!(ld_out_len(none), 0);
            ld_free(none);
        }
    }
}
