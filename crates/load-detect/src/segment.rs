//! コマごとの判定から、ロードの区間を組み立てる。

use crate::Error;
use crate::judge::{Config, Kind};

/// コマの間隔が分かるまでの、仮の長さ（1/60 秒）。
const FRAME_DUR_FALLBACK_US: i64 = 16_667;
/// コマの間隔として使うのは、これより短いすき間だけ（0.5 秒）。長いすき間は、映像が飛んだものとみなす。
const FRAME_GAP_MAX_US: i64 = 500_000;

/// ロードの区間。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Segment {
    /// 種類。
    pub kind: Kind,
    /// 始まり（ロード画面になった最初のコマの時刻）。
    pub start_us: i64,
    /// 終わり（ロード画面でなくなった最初のコマの時刻）。
    pub end_us: i64,
}

impl Segment {
    /// 長さ。
    pub fn dur_us(&self) -> i64 {
        self.end_us.saturating_sub(self.start_us)
    }
}

/// 区間を、1コマずつ組み立てる。
///
/// コマは、時刻の順に渡す。区間は、それ以上つながらないと決まった時点で、1つずつ返る。
/// - ロード画面が終わっても、すぐには返らない。すき間が `merge_gap_us` 以下で同じ種類が続けば、1つにつなぐため。
/// - `min_dur_us` より短い区間は、返らない。
#[derive(Clone, Debug)]
pub struct Segmenter {
    min_dur_us: i64,
    merge_gap_us: i64,
    frame_dur_us: i64,
    last_ts: Option<i64>,
    /// いま続いているロード画面（種類と、始まり）。
    open: Option<(Kind, i64)>,
    /// 終わったが、次の区間とつながるかもしれない区間。
    /// 1コマを受け終えた時点では、ここにあるのは、まだつながる見込みのある区間だけ。
    pending: Option<Segment>,
}

impl Segmenter {
    /// 作る。設定の値が範囲の外なら、断る。
    pub fn new(cfg: &Config) -> Result<Self, Error> {
        cfg.validate()?;
        Ok(Segmenter {
            min_dur_us: cfg.min_dur_us,
            merge_gap_us: cfg.merge_gap_us,
            frame_dur_us: FRAME_DUR_FALLBACK_US,
            last_ts: None,
            open: None,
            pending: None,
        })
    }

    /// いま、ロード画面の中か（種類と、始まり）。短すぎて数えない区間になるかは、まだ分からない。
    pub fn open(&self) -> Option<(Kind, i64)> {
        self.open
    }

    /// 1コマを受ける。確かになった区間があれば、返す（1コマで、多くても1つ）。
    ///
    /// 時刻が前のコマより戻っていたら、断る（中の状態は変わらない）。
    pub fn push(&mut self, ts_us: i64, kind: Option<Kind>) -> Result<Option<Segment>, Error> {
        if let Some(prev) = self.last_ts {
            if ts_us < prev {
                return Err(Error::TimeWentBack);
            }
            let d = ts_us.saturating_sub(prev);
            if d > 0 && d < FRAME_GAP_MAX_US {
                self.frame_dur_us = d;
            }
        }
        self.last_ts = Some(ts_us);

        if let Some((k, start)) = self.open
            && kind != Some(k)
        {
            self.open = None;
            self.close(Segment {
                kind: k,
                start_us: start,
                end_us: ts_us,
            });
        }
        if self.open.is_none()
            && let Some(k) = kind
        {
            self.open = Some((k, ts_us));
        }

        // 待たせている区間が、もうつながらないと決まったら、出す。
        // つながるのは、すぐ次の区間が、同じ種類で、すき間が短いときだけ。
        let Some(p) = self.pending else {
            return Ok(None);
        };
        let settled = match self.open {
            Some((k, start)) => k != p.kind || start.saturating_sub(p.end_us) > self.merge_gap_us,
            None => ts_us.saturating_sub(p.end_us) > self.merge_gap_us,
        };
        if !settled {
            return Ok(None);
        }
        self.pending = None;
        Ok(self.keep(p))
    }

    /// 終わりまで来た。続いているロード画面を閉じ、残りの区間があれば返す。
    ///
    /// 続いているロード画面の終わりは、最後のコマの時刻に、1コマぶんの長さを足した所。
    pub fn finish(&mut self) -> Option<Segment> {
        if let (Some((k, start)), Some(last)) = (self.open.take(), self.last_ts) {
            let end = last.saturating_add(self.frame_dur_us);
            self.close(Segment {
                kind: k,
                start_us: start,
                end_us: end,
            });
        }
        let p = self.pending.take()?;
        self.keep(p)
    }

    /// 終わった区間を、待たせている区間につなぐか、新しく待たせる。
    fn close(&mut self, r: Segment) {
        match &mut self.pending {
            Some(p)
                if p.kind == r.kind && r.start_us.saturating_sub(p.end_us) <= self.merge_gap_us =>
            {
                p.end_us = r.end_us;
            }
            other => {
                // ここに来るとき、待たせている区間は無い（push の終わりで、つながらないものは出し終えている）。
                debug_assert!(other.is_none());
                *other = Some(r);
            }
        }
    }

    fn keep(&self, s: Segment) -> Option<Segment> {
        (s.dur_us() >= self.min_dur_us).then_some(s)
    }
}

/// コマの並びの全部から、区間を組み立てる（録画の解析）。
///
/// 時刻が戻っている所があれば、時刻の順に並べ直してから組み立てる（同じ時刻のコマは、渡した順のまま）。
/// コマが表示の順に出てこない環境があるため。
pub fn segment_all(
    frames: &mut [(i64, Option<Kind>)],
    cfg: &Config,
) -> Result<Vec<Segment>, Error> {
    if !frames.is_sorted_by_key(|f| f.0) {
        frames.sort_by_key(|f| f.0);
    }
    let mut seg = Segmenter::new(cfg)?;
    let mut out = Vec::new();
    for &(ts, kind) in frames.iter() {
        // 並べ直したので、時刻は戻らない。
        if let Ok(Some(s)) = seg.push(ts, kind) {
            out.push(s);
        }
    }
    out.extend(seg.finish());
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use Kind::{Day, Night};

    const C: Config = Config::DEFAULT;
    /// 60 コマ毎秒の、1コマの長さ（マイクロ秒。切り捨て）。
    const F: i64 = 16_666;

    fn seg(kind: Kind, start_us: i64, end_us: i64) -> Segment {
        Segment {
            kind,
            start_us,
            end_us,
        }
    }

    /// 文字の並びからコマを作る（`N`＝夜、`D`＝昼、`.`＝どちらでもない）。1文字が `step` マイクロ秒。
    fn frames(pattern: &str, step: i64) -> Vec<(i64, Option<Kind>)> {
        pattern
            .chars()
            .enumerate()
            .map(|(i, ch)| {
                let k = match ch {
                    'N' => Some(Night),
                    'D' => Some(Day),
                    '.' => None,
                    _ => panic!("N・D・. だけ"),
                };
                (i as i64 * step, k)
            })
            .collect()
    }

    fn run(pattern: &str, step: i64) -> Vec<Segment> {
        segment_all(&mut frames(pattern, step), &C).unwrap()
    }

    #[test]
    fn nothing_in_nothing_out() {
        assert_eq!(segment_all(&mut [], &C).unwrap(), vec![]);
        assert_eq!(run("........", 100_000), vec![]);
    }

    #[test]
    fn one_load_ends_at_the_first_frame_after_it() {
        // 0.1 秒ごと。2〜11 が夜（1.0 秒）。
        assert_eq!(
            run("..NNNNNNNNNN...", 100_000),
            vec![seg(Night, 200_000, 1_200_000)]
        );
    }

    #[test]
    fn min_duration_boundary_is_inclusive() {
        // ちょうど 0.8 秒は数える。1マイクロ秒でも短ければ数えない。
        let mut f = vec![
            (0, None),
            (100_000, Some(Night)),
            (900_000, None),
            (2_000_000, None),
        ];
        assert_eq!(
            segment_all(&mut f, &C).unwrap(),
            vec![seg(Night, 100_000, 900_000)]
        );
        let mut f = vec![
            (0, None),
            (100_000, Some(Night)),
            (899_999, None),
            (2_000_000, None),
        ];
        assert_eq!(segment_all(&mut f, &C).unwrap(), vec![]);
    }

    #[test]
    fn merge_gap_boundary_is_inclusive() {
        // 夜 0.5 秒 → すき間 → 夜 0.5 秒。すき間がちょうど 0.15 秒なら、1つにつなぐ。
        let mk = |gap: i64| {
            vec![
                (0, Some(Night)),
                (500_000, None),
                (500_000 + gap, Some(Night)),
                (1_000_000 + gap, None),
                (3_000_000, None),
            ]
        };
        assert_eq!(
            segment_all(&mut mk(150_000), &C).unwrap(),
            vec![seg(Night, 0, 1_150_000)]
        );
        // 1マイクロ秒でも長ければ、つながない。どちらも 0.8 秒に届かないので、何も残らない。
        assert_eq!(segment_all(&mut mk(150_001), &C).unwrap(), vec![]);
    }

    #[test]
    fn different_kinds_never_merge() {
        // 夜から昼へ、すき間なしで変わる：別々の区間。
        let got = run("NNNNNNNNNNDDDDDDDDDD..", 100_000);
        assert_eq!(
            got,
            vec![seg(Night, 0, 1_000_000), seg(Day, 1_000_000, 2_000_000)]
        );
    }

    #[test]
    fn a_different_kind_in_between_blocks_the_merge() {
        // 夜・昼（短い）・夜：昼が間に入るので、夜どうしはつながない。短い昼は捨てる。
        let got = run("NNNNNNNNNDNNNNNNNNN.", 100_000);
        assert_eq!(
            got,
            vec![seg(Night, 0, 900_000), seg(Night, 1_000_000, 1_900_000)]
        );
    }

    #[test]
    fn merging_chains_across_several_short_gaps() {
        // 0.3 秒の夜が、0.1 秒のすき間をはさんで3つ：1つにつながって 1.1 秒。
        let got = run("NNN.NNN.NNN....", 100_000);
        assert_eq!(got, vec![seg(Night, 0, 1_100_000)]);
    }

    #[test]
    fn a_load_still_open_at_the_end_gets_one_more_frame() {
        // 最後までロード画面：終わりは、最後のコマの時刻に、1コマぶんを足した所。
        let mut f: Vec<_> = (0..60).map(|i| (i * F, Some(Day))).collect();
        assert_eq!(
            segment_all(&mut f, &C).unwrap(),
            vec![seg(Day, 0, 59 * F + F)]
        );
    }

    #[test]
    fn frame_duration_falls_back_and_ignores_long_or_zero_gaps() {
        let c = Config { min_dur_us: 0, ..C };
        // 1コマだけ：仮の長さ（1/60 秒）。
        assert_eq!(
            segment_all(&mut [(5, Some(Night))], &c).unwrap(),
            vec![seg(Night, 5, 5 + 16_667)]
        );
        // すき間が 0.5 秒ちょうど・それ以上・0 は、コマの間隔として使わない。
        let mut f = vec![
            (0, Some(Night)),
            (500_000, Some(Night)),
            (500_000, Some(Night)),
        ];
        assert_eq!(
            segment_all(&mut f, &c).unwrap(),
            vec![seg(Night, 0, 500_000 + 16_667)]
        );
        // 0.5 秒より1マイクロ秒短ければ、使う。
        let mut f = vec![(0, Some(Night)), (499_999, Some(Night))];
        assert_eq!(
            segment_all(&mut f, &c).unwrap(),
            vec![seg(Night, 0, 499_999 + 499_999)]
        );
        // 最後に見た、使える間隔を使う。
        let mut f = vec![(0, None), (40_000, None), (1_000_000, Some(Night))];
        assert_eq!(
            segment_all(&mut f, &c).unwrap(),
            vec![seg(Night, 1_000_000, 1_040_000)]
        );
    }

    #[test]
    fn out_of_order_frames_are_sorted_stably() {
        let c = Config { min_dur_us: 0, ..C };
        let sorted = frames("..NNNNNNNNNN...", 100_000);
        let want = segment_all(&mut sorted.clone(), &c).unwrap();
        // となりどうしを入れ替えた並び（時刻が戻る）。
        let mut shuffled = sorted.clone();
        shuffled.swap(1, 2);
        shuffled.swap(7, 8);
        shuffled.swap(12, 13);
        assert_eq!(segment_all(&mut shuffled, &c).unwrap(), want);
        assert_eq!(shuffled, sorted);
        // 同じ時刻のコマは、渡した順のまま：昼 → 夜 の順なら、夜が続く側に残る。
        let mut f = vec![
            (100, Some(Night)),
            (0, Some(Day)),
            (0, Some(Night)),
            (200, None),
        ];
        assert_eq!(
            segment_all(&mut f, &c).unwrap(),
            vec![seg(Day, 0, 0), seg(Night, 0, 200)],
        );
    }

    #[test]
    fn many_frames_at_the_same_time_keep_their_order() {
        // 5 つの時刻に 40 コマずつ。時刻は行ったり来たりし、同じ時刻の中で種類が入れ替わる。
        let c = Config { min_dur_us: 0, ..C };
        let kinds = [Some(Night), Some(Day), None];
        let input: Vec<(i64, Option<Kind>)> = (0..200usize)
            .map(|i| (((i * 7) % 5) as i64 * 100_000, kinds[(i * i + i / 3) % 3]))
            .collect();
        // 渡した順を保ったまま、時刻ごとに集めた並び（並べ直しの道具を使わずに作る）。
        let mut sorted = Vec::new();
        for t in 0..5 {
            sorted.extend(input.iter().copied().filter(|f| f.0 == t * 100_000));
        }
        assert!(sorted.is_sorted_by_key(|f| f.0));
        let want = segment_all(&mut sorted.clone(), &c).unwrap();
        assert!(want.len() > 5, "同じ時刻の中の順で、答えが変わる入力にする");
        let mut f = input.clone();
        assert_eq!(segment_all(&mut f, &c).unwrap(), want);
        assert_eq!(f, sorted);
    }

    #[test]
    fn streaming_refuses_time_going_back_and_keeps_its_state() {
        let mut s = Segmenter::new(&C).unwrap();
        assert_eq!(s.push(1_000, Some(Night)), Ok(None));
        assert_eq!(s.push(999, None), Err(Error::TimeWentBack));
        assert_eq!(s.open(), Some((Night, 1_000)));
        assert_eq!(s.push(1_000, Some(Night)), Ok(None)); // 同じ時刻は受ける
        assert_eq!(s.push(900_000, None), Ok(None));
        assert_eq!(s.finish(), Some(seg(Night, 1_000, 900_000)));
    }

    #[test]
    fn streaming_emits_as_soon_as_the_merge_window_has_passed() {
        let mut s = Segmenter::new(&C).unwrap();
        assert_eq!(s.push(0, Some(Night)), Ok(None));
        assert_eq!(s.open(), Some((Night, 0)));
        assert_eq!(s.push(1_000_000, None), Ok(None)); // 終わったが、まだつながるかもしれない
        assert_eq!(s.open(), None);
        assert_eq!(s.push(1_150_000, None), Ok(None)); // すき間がちょうど 0.15 秒：まだ待つ
        assert_eq!(s.push(1_150_001, None), Ok(Some(seg(Night, 0, 1_000_000))));
        assert_eq!(s.push(2_000_000, None), Ok(None));
        assert_eq!(s.finish(), None);
    }

    #[test]
    fn streaming_emits_at_once_when_another_kind_starts() {
        let mut s = Segmenter::new(&C).unwrap();
        assert_eq!(s.push(0, Some(Night)), Ok(None));
        // 夜から昼へ変わったコマで、夜の区間が確かになる。
        assert_eq!(
            s.push(1_000_000, Some(Day)),
            Ok(Some(seg(Night, 0, 1_000_000)))
        );
        assert_eq!(s.open(), Some((Day, 1_000_000)));
        assert_eq!(s.push(1_016_666, Some(Day)), Ok(None));
        assert_eq!(s.finish(), None); // 昼は短すぎる
    }

    #[test]
    fn streaming_holds_a_segment_while_the_same_kind_restarts_within_the_gap() {
        let mut s = Segmenter::new(&C).unwrap();
        assert_eq!(s.push(0, Some(Night)), Ok(None));
        assert_eq!(s.push(500_000, None), Ok(None));
        assert_eq!(s.push(600_000, Some(Night)), Ok(None)); // 0.1 秒のすき間で、また夜
        assert_eq!(s.push(5_000_000, Some(Night)), Ok(None)); // 続いている間は、出さない
        assert_eq!(s.push(6_000_000, None), Ok(None));
        assert_eq!(s.push(7_000_000, None), Ok(Some(seg(Night, 0, 6_000_000))));
    }

    #[test]
    fn streaming_equals_batch_on_generated_patterns() {
        // 決まった種から作った並びで、1コマずつの形と、まとめての形が、同じ答えになる。
        // まとめての形の答えは、区間を全部作ってから、つなぎ、短いものを捨てる書き方（検証の判定と同じ手順）で出す。
        let mut seed = 0x2545_F491u32;
        let mut next = move || {
            seed ^= seed << 13;
            seed ^= seed >> 17;
            seed ^= seed << 5;
            seed
        };
        for case in 0..2_000 {
            let n = 1 + next() % 120;
            let cfg = Config {
                min_dur_us: i64::from(next() % 6) * 50_000,
                merge_gap_us: i64::from(next() % 5) * 50_000,
                ..C
            };
            let mut ts = 0i64;
            let mut kind = None;
            let mut frames = Vec::new();
            for _ in 0..n {
                // 種類は、ときどき変わる。時刻は、ときどき止まり、ときどき大きく飛ぶ。
                if next() % 4 == 0 {
                    kind = [None, Some(Night), Some(Day)][(next() % 3) as usize];
                }
                ts += match next() % 10 {
                    0 => 0,
                    1 => 500_000,
                    2 => 700_000,
                    _ => 50_000,
                };
                frames.push((ts, kind));
            }
            let want = reference(&frames, &cfg);
            let got = segment_all(&mut frames.clone(), &cfg).unwrap();
            assert_eq!(got, want, "case {case}: {frames:?} {cfg:?}");
        }
    }

    /// 区間を全部作ってから、つなぎ、短いものを捨てる書き方。検証の判定の手順を、整数の時刻で書いたもの。
    fn reference(frames: &[(i64, Option<Kind>)], cfg: &Config) -> Vec<Segment> {
        let mut raw: Vec<Segment> = Vec::new();
        let mut cur: Option<Segment> = None;
        let mut frame_dur = FRAME_DUR_FALLBACK_US;
        for (i, &(ts, cls)) in frames.iter().enumerate() {
            if i > 0 {
                let d = ts - frames[i - 1].0;
                if d > 0 && d < FRAME_GAP_MAX_US {
                    frame_dur = d;
                }
            }
            if let Some(mut c) = cur
                && cls != Some(c.kind)
            {
                c.end_us = ts;
                raw.push(c);
                cur = None;
            }
            if let (Some(k), None) = (cls, cur) {
                cur = Some(Segment {
                    kind: k,
                    start_us: ts,
                    end_us: ts + frame_dur,
                });
            }
        }
        if let Some(mut c) = cur {
            c.end_us = frames[frames.len() - 1].0 + frame_dur;
            raw.push(c);
        }
        let mut merged: Vec<Segment> = Vec::new();
        for r in raw {
            match merged.last_mut() {
                Some(last)
                    if last.kind == r.kind && r.start_us - last.end_us <= cfg.merge_gap_us =>
                {
                    last.end_us = r.end_us;
                }
                _ => merged.push(r),
            }
        }
        merged.retain(|s| s.dur_us() >= cfg.min_dur_us);
        merged
    }
}
