//! ロード画面の判定の芯を、ブラウザ（WebAssembly）から呼ぶための入口。
//!
//! 録画を1本、解析する流れに合わせてある。判定の中身は、芯（`erd-load-detect`）にあり、ここには無い。
//!
//! 1. `ld_new` で、作業の場所を作る。
//! 2. （録画のまわりに帯や重ねた表示があるかもしれないとき）キーフレームごとに、ゲームの画面の範囲を探す材料を渡す。
//!    終わったら `ld_area_finish`。範囲が決まると、次の手順のコマは、その範囲を切り取ってから縮める。
//! 3. コマごとに、時刻をつけて渡す。
//! 4. `ld_finish` で、ロードの区間を組み立てる。結果は `ld_out_ptr`・`ld_out_len` で読む。
//! 5. `ld_free` で、作業の場所を返す。
//!
//! 2 と 3 の渡し方は、2通り。
//! - 読んだコマのまま（2版から）：`ld_frame_buf(バイト数)` の所へ、コマの1面（YUV なら明るさの面、RGB なら色の面）を
//!   書き、`ld_area_push_frame`・`ld_frame_push_frame` を呼ぶ。縮める所は、芯の [`erd_load_detect::shrink`]（DK-0025）。
//!   3 では、2 で決まった範囲を、ここで切り取る。
//! - 縮めたあと：64×36 の色（RGBA）を `ld_pixels_ptr` の所へ書き、`ld_area_push`・`ld_frame_push` を呼ぶ。
//!   切り取りと縮めは、呼ぶ側が行う。
//!
//! 決まりごと：
//! - 時刻は、マイクロ秒の整数。64 ビットの小数（f64）で受け渡すが、端数のある値・2^52 を超える値は断る。
//! - 結果は、f64 の並び（どの値も整数）。
//! - 外から取り込むものは無い（このモジュールだけで動く）。
//! - メモリが増えると、JavaScript の側で作ったメモリの見え方（`Uint8Array` など）は使えなくなる。
//!   書く・読むたびに、`memory.buffer` から作り直す。

use erd_load_detect::{
    AreaFinder, Config, GRID_LEN, Kind, Luma, Orientation, PixelOrder, Plane, Rect, Sample,
    judge_frame, luma_from_pixels, segment_all, shrink,
};

/// 入口の形の版。形を変えたら上げる（呼ぶ側は、はじめに確かめる）。
/// 2版：読んだコマのまま渡す道（`ld_frame_buf`・`ld_area_push_frame`・`ld_frame_push_frame`）を足した。
const ABI_VERSION: u32 = 2;
/// 色を書く場所の大きさ（64×36 点、1点4バイト）。
const PIXELS_LEN: usize = GRID_LEN * 4;
/// 受ける時刻の大きさの上限（2^52 マイクロ秒）。これ以下なら、f64 で整数をそのまま表せ、足しても崩れない。
const TS_ABS_MAX: f64 = 4_503_599_627_370_496.0;

/// 時刻が、マイクロ秒の整数として受けられない。
const ERR_BAD_TIME: i32 = -1;
/// 作業の場所が無い（`ld_new` の値でない）。
const ERR_NO_CTX: i32 = -2;
/// 渡したコマの形（大きさ・行の間隔・バイトの数・画素の形・向き）が、受けられない。
const ERR_BAD_FRAME: i32 = -3;

/// 画素の形の番号（`ld_area_push_frame`・`ld_frame_push_frame` の `sample`）。
/// 1〜6：YUV の明るさの面（8・10・12 ビットの、狭い範囲／広い範囲）。7：RGBA。8：BGRA。
fn sample_of(code: u32) -> Option<Sample> {
    let luma = |bits, full_range| Some(Sample::Luma { bits, full_range });
    match code {
        1 => luma(8, false),
        2 => luma(8, true),
        3 => luma(10, false),
        4 => luma(10, true),
        5 => luma(12, false),
        6 => luma(12, true),
        7 => Some(Sample::Color(PixelOrder::Rgba)),
        8 => Some(Sample::Color(PixelOrder::Bgra)),
        _ => None,
    }
}

/// 向きの番号（`orient`）：下の2ビットが、時計回りの回転÷90。その上の1ビットが、左右の反転。
fn orientation_of(code: u32) -> Option<Orientation> {
    (code < 8).then(|| Orientation {
        rotation: (code & 3) as u16 * 90,
        flip: code & 4 != 0,
    })
}

/// 読んだコマの1面の形（`ld_frame_buf` の所に書いたもの）。
#[derive(Clone, Copy)]
struct Shape {
    sample: u32,
    width: u32,
    height: u32,
    offset: u32,
    stride: u32,
    orient: u32,
}

/// 録画1本ぶんの、作業の場所。
pub struct Ctx {
    cfg: Config,
    pixels: [u8; PIXELS_LEN],
    luma: Luma,
    area: AreaFinder,
    /// ゲームの画面の範囲（`ld_area_finish` で決まる）。読んだコマのまま渡す道で、切り取る所。
    game: Rect,
    /// 読んだコマの1面を書く所。
    frame: Vec<u8>,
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
            game: Rect::FULL,
            frame: Vec::new(),
            frames: Vec::new(),
            out: Vec::new(),
        })
    }

    /// 書いたコマを、`area` の範囲で縮めて、明るさにする。形が受けられなければ、偽。
    fn shrink_frame(&mut self, s: Shape, area: Rect) -> bool {
        let (Some(sample), Some(orientation)) = (sample_of(s.sample), orientation_of(s.orient))
        else {
            return false;
        };
        let plane = Plane {
            data: &self.frame,
            offset: s.offset as usize,
            stride: s.stride as usize,
            width: s.width as usize,
            height: s.height as usize,
            sample,
            orientation,
        };
        shrink(&plane, area, &mut self.luma).is_ok()
    }

    fn area_push_frame(&mut self, s: Shape) -> i32 {
        if !self.shrink_frame(s, Rect::FULL) {
            return ERR_BAD_FRAME;
        }
        self.area.push(&self.luma);
        0
    }

    fn frame_push_frame(&mut self, ts_us: f64, s: Shape) -> i32 {
        if !time_ok(ts_us) {
            return ERR_BAD_TIME;
        }
        if !self.shrink_frame(s, self.game) {
            return ERR_BAD_FRAME;
        }
        self.push_luma(ts_us)
    }

    /// 明るさ（`self.luma`）を、1コマとして受ける。時刻は、確かめたもの。
    fn push_luma(&mut self, ts_us: f64) -> i32 {
        let kind = judge_frame(&self.luma, &self.cfg);
        self.frames.push((ts_us as i64, kind));
        kind_code(kind)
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
        self.game = game;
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
        if !time_ok(ts_us) {
            return ERR_BAD_TIME;
        }
        self.load_luma();
        self.push_luma(ts_us)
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

/// 時刻が、マイクロ秒の整数として受けられるか。
fn time_ok(ts_us: f64) -> bool {
    ts_us.is_finite() && ts_us.fract() == 0.0 && ts_us.abs() <= TS_ABS_MAX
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
/// 返す値：1＝範囲が決まった（次からは、そこを切り取ってから縮める。読んだコマのまま渡す道では、ここで切り取る）。
/// 0＝決まらない（画面の全部を使う）。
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

/// 読んだコマの1面を書く所を、`len` バイトにして、その場所を返す（中身は、前のコマの残り）。
///
/// メモリが増えることがあるので、呼んだあとに、JavaScript の側のメモリの見え方を作り直す。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_frame_buf(ctx: *mut Ctx, len: u32) -> *mut u8 {
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => {
            c.frame.resize(len as usize, 0);
            c.frame.as_mut_ptr()
        }
        None => core::ptr::null_mut(),
    }
}

/// `ld_frame_buf` の所に書いたコマ（画面の全部）を、キーフレームの1枚として受ける（ゲームの画面の範囲を探すため）。
///
/// `sample`：画素の形（1＝8 ビットの Y・狭い範囲、2＝8 ビットの Y・広い範囲、3・4＝10 ビット、5・6＝12 ビット、
/// 7＝RGBA、8＝BGRA）。`width`・`height`：回す前の画素の数。`offset`・`stride`：最初の行の始まりと、行の間隔（バイト）。
/// `orient`：時計回りの回転÷90（下の2ビット）と、左右の反転（その上の1ビット）。
///
/// 返す値：0。形が受けられなければ、負の値（そのコマは数えない）。作業の場所が無ければ、負の値。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
pub unsafe extern "C" fn ld_area_push_frame(
    ctx: *mut Ctx,
    sample: u32,
    width: u32,
    height: u32,
    offset: u32,
    stride: u32,
    orient: u32,
) -> i32 {
    let s = Shape {
        sample,
        width,
        height,
        offset,
        stride,
        orient,
    };
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => c.area_push_frame(s),
        None => ERR_NO_CTX,
    }
}

/// `ld_frame_buf` の所に書いたコマを、1コマとして受ける。ゲームの画面の範囲（`ld_area_finish` で決まったもの。
/// 呼んでいなければ、画面の全部）を切り取って縮める。引数は `ld_area_push_frame` と同じで、`ts_us` は時刻。
///
/// 返す値：0＝ロード画面でない、1＝夜、2＝昼。時刻か形が受けられなければ、負の値（そのコマは数えない）。
/// 作業の場所が無ければ、負の値。
///
/// # Safety
/// `ctx` は、`ld_new` が返した値で、まだ返していないもの（または、空）。
#[unsafe(no_mangle)]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn ld_frame_push_frame(
    ctx: *mut Ctx,
    ts_us: f64,
    sample: u32,
    width: u32,
    height: u32,
    offset: u32,
    stride: u32,
    orient: u32,
) -> i32 {
    let s = Shape {
        sample,
        width,
        height,
        offset,
        stride,
        orient,
    };
    // SAFETY: 呼ぶ側の約束から、生きている `Ctx` か、空。
    match unsafe { ctx.as_mut() } {
        Some(c) => c.frame_push_frame(ts_us, s),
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

    /// 横 w・縦 h の Y の面（行の間隔は w+pad、始まりの前に off バイト）。f(x, y) が値。
    fn y_plane(
        c: &mut Ctx,
        w: usize,
        h: usize,
        pad: usize,
        off: usize,
        f: impl Fn(usize, usize) -> u8,
    ) -> Shape {
        let stride = w + pad;
        c.frame.clear();
        c.frame.resize(off + stride * h, 0xEE);
        for y in 0..h {
            for x in 0..w {
                c.frame[off + y * stride + x] = f(x, y);
            }
        }
        Shape {
            sample: 2,
            width: w as u32,
            height: h as u32,
            offset: off as u32,
            stride: stride as u32,
            orient: 0,
        }
    }

    #[test]
    fn frames_go_through_as_read_with_the_game_area_cut_out() {
        // 640×360。上下 60 画素が黒い帯（升目で 6 行ずつ）。内側の左 100 画素は、重ねた表示（ロード中も 128）。
        // ゲームの画面は、その右（画素 100〜640、60〜300）。
        let busy = |x: usize, y: usize, seed: usize| {
            30 + ((x / 10 * 37 + y / 10 * 11 + seed * 101) % 8) as u8 * 28
        };
        let draw = |load: Option<u8>, seed: usize| {
            move |x: usize, y: usize| {
                if !(60..300).contains(&y) {
                    0
                } else if x < 100 {
                    128
                } else {
                    load.unwrap_or_else(|| busy(x, y, seed))
                }
            }
        };
        let mut c = Ctx::new();
        for i in 0..12 {
            let s = y_plane(&mut c, 640, 360, 4, 3, draw((i % 3 == 0).then_some(8), i));
            assert_eq!(c.area_push_frame(s), 0);
        }
        assert_eq!(c.area_finish(), 1);
        // 帯は升目の 6〜30 行。ゲームの画面は、升目の 10 列めから（100 画素 = 10 列）。
        assert_eq!(&c.out[2..], &[0.0, 6.0, 64.0, 30.0, 10.0, 6.0, 64.0, 30.0]);
        assert_eq!(c.game, Rect::new(10, 6, 64, 30).unwrap());

        // 0.5 秒の絵 → 1.0 秒の夜 → 0.5 秒の絵（60 コマ毎秒）。重ねた表示が残っていても、切り取るので夜になる。
        for i in 0..120usize {
            let load = (30..90).contains(&i).then_some(8);
            let s = y_plane(&mut c, 640, 360, 4, 3, draw(load, i));
            let want = if load.is_some() { 1 } else { 0 };
            assert_eq!(
                c.frame_push_frame((i as i64 * 16_667) as f64, s),
                want,
                "{i}"
            );
        }
        assert_eq!(c.finish(), 1);
        assert_eq!(c.out, [1.0, 30.0 * 16_667.0, 90.0 * 16_667.0]);
    }

    #[test]
    fn frames_with_a_bad_shape_or_time_are_refused_and_not_counted() {
        let mut c = Ctx::new();
        let ok = y_plane(&mut c, 64, 36, 0, 0, |_, _| 0);
        assert_eq!(c.frame_push_frame(0.0, ok), 1);
        for bad in [
            Shape { sample: 0, ..ok },
            Shape { sample: 9, ..ok },
            Shape { orient: 8, ..ok },
            Shape { width: 0, ..ok },
            Shape { height: 37, ..ok },
            Shape { stride: 63, ..ok },
            Shape { offset: 1, ..ok },
            // 10 ビットは1画素2バイト：同じバイトの数では足りない。
            Shape { sample: 4, ..ok },
        ] {
            assert_eq!(c.frame_push_frame(20_000.0, bad), ERR_BAD_FRAME);
            assert_eq!(c.area_push_frame(bad), ERR_BAD_FRAME);
        }
        assert_eq!(c.frame_push_frame(0.5, ok), ERR_BAD_TIME);
        assert_eq!(c.frames.len(), 1);
        assert_eq!(c.area.keyframes(), 0);
    }

    #[test]
    fn sample_and_orientation_codes() {
        assert_eq!(
            sample_of(1),
            Some(Sample::Luma {
                bits: 8,
                full_range: false
            })
        );
        assert_eq!(
            sample_of(6),
            Some(Sample::Luma {
                bits: 12,
                full_range: true
            })
        );
        assert_eq!(sample_of(7), Some(Sample::Color(PixelOrder::Rgba)));
        assert_eq!(sample_of(8), Some(Sample::Color(PixelOrder::Bgra)));
        assert_eq!(sample_of(0), None);
        assert_eq!(
            orientation_of(0),
            Some(Orientation {
                rotation: 0,
                flip: false
            })
        );
        assert_eq!(
            orientation_of(3),
            Some(Orientation {
                rotation: 270,
                flip: false
            })
        );
        assert_eq!(
            orientation_of(5),
            Some(Orientation {
                rotation: 90,
                flip: true
            })
        );
        assert_eq!(orientation_of(8), None);
        // 狭い範囲：16 は 0、235 は 255。
        let mut c = Ctx::new();
        let s = y_plane(&mut c, 64, 36, 0, 0, |_, _| 235);
        assert_eq!(c.frame_push_frame(0.0, Shape { sample: 1, ..s }), 2);
        let s = y_plane(&mut c, 64, 36, 0, 0, |_, _| 16);
        assert_eq!(c.frame_push_frame(1.0, Shape { sample: 1, ..s }), 1);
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

            // 読んだコマのまま渡す道：128×72 の Y（広い範囲）を、1コマずつ書いて渡す。
            let ctx = ld_new();
            for i in 0..60 {
                let buf = ld_frame_buf(ctx, 128 * 72);
                assert!(!buf.is_null());
                core::slice::from_raw_parts_mut(buf, 128 * 72).fill(250);
                assert_eq!(
                    ld_frame_push_frame(ctx, f64::from(i) * 20_000.0, 2, 128, 72, 0, 128, 0),
                    2
                );
            }
            assert_eq!(
                ld_frame_push_frame(ctx, 0.0, 2, 128, 73, 0, 128, 0),
                ERR_BAD_FRAME
            );
            let buf = ld_frame_buf(ctx, 128 * 72);
            core::slice::from_raw_parts_mut(buf, 128 * 72).fill(0);
            assert_eq!(ld_area_push_frame(ctx, 2, 128, 72, 0, 128, 0), 0);
            assert_eq!(ld_finish(ctx), 1);
            assert_eq!(
                core::slice::from_raw_parts(ld_out_ptr(ctx), 3),
                [2.0, 0.0, 1_200_000.0]
            );
            ld_free(ctx);

            let none: *mut Ctx = core::ptr::null_mut();
            assert!(ld_pixels_ptr(none).is_null());
            assert_eq!(ld_area_push(none), ERR_NO_CTX);
            assert_eq!(ld_area_finish(none), ERR_NO_CTX);
            assert_eq!(ld_frame_push(none, 0.0), ERR_NO_CTX);
            assert_eq!(ld_finish(none), ERR_NO_CTX);
            assert!(ld_out_ptr(none).is_null());
            assert_eq!(ld_out_len(none), 0);
            assert!(ld_frame_buf(none, 16).is_null());
            assert_eq!(ld_area_push_frame(none, 2, 1, 1, 0, 1, 0), ERR_NO_CTX);
            assert_eq!(ld_frame_push_frame(none, 0.0, 2, 1, 1, 0, 1, 0), ERR_NO_CTX);
            ld_free(none);
        }
    }
}
