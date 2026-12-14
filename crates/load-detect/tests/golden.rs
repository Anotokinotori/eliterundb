//! 検証の判定（JavaScript の3版）が出した答えと、同じ答えになること。
//!
//! 入力と答えは `golden/` にある。形は、それぞれのファイルの先頭に書いてある。

use erd_load_detect::{
    AreaFinder, Config, GRID_LEN, GRID_W, Kind, Luma, Rect, Segment, Segmenter, classify,
    frame_stats, judge_frame, segment_all,
};

const SEGMENTS: &str = include_str!("golden/segments.txt");
const AREA: &str = include_str!("golden/area.txt");

fn kind(s: &str) -> Option<Kind> {
    match s {
        "N" => Some(Kind::Night),
        "D" => Some(Kind::Day),
        "-" => None,
        _ => panic!("種類が読めない：{s}"),
    }
}

fn num<T: std::str::FromStr>(s: &str) -> T {
    s.parse().unwrap_or_else(|_| panic!("数が読めない：{s}"))
}

#[test]
fn segments_match_the_reference() {
    let mut cases = 0;
    for (i, line) in SEGMENTS.lines().enumerate() {
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        let at = format!("segments.txt の {} 行め", i + 1);
        let parts: Vec<&str> = line.split('|').collect();
        assert_eq!(parts.len(), 3, "{at}");
        let head: Vec<&str> = parts[0].split_whitespace().collect();
        let cfg = Config {
            min_dur_us: num(head[0]),
            merge_gap_us: num(head[1]),
            ..Config::DEFAULT
        };
        let mut frames: Vec<(i64, Option<Kind>)> = parts[1]
            .split_whitespace()
            .map(|f| {
                let (ts, k) = f.rsplit_once(':').expect("時刻:種類");
                (num(ts), kind(k))
            })
            .collect();
        let want: Vec<Segment> = parts[2]
            .split(';')
            .filter(|s| !s.trim().is_empty())
            .map(|s| {
                let v: Vec<&str> = s.split_whitespace().collect();
                Segment {
                    kind: kind(v[0]).expect("夜か昼"),
                    start_us: num(v[1]),
                    end_us: num(v[2]),
                }
            })
            .collect();

        // 時刻の順に並んでいる場合は、1コマずつの形でも、同じ答え。
        if frames.is_sorted_by_key(|f| f.0) {
            let mut seg = Segmenter::new(&cfg).unwrap();
            let mut got = Vec::new();
            for &(ts, k) in &frames {
                got.extend(seg.push(ts, k).unwrap());
            }
            got.extend(seg.finish());
            assert_eq!(got, want, "{at}（1コマずつ）");
        }
        assert_eq!(segment_all(&mut frames, &cfg).unwrap(), want, "{at}");
        cases += 1;
    }
    assert_eq!(cases, 363);
}

/// 塗る命令の、範囲と、残りの2つの数。
fn paint(y: &mut Luma, op: &str, v: &[usize]) {
    let (x0, y0, x1, y1, a) = (v[0], v[1], v[2], v[3], v[4]);
    let b = v.get(5).copied().unwrap_or(0);
    let mut k = 0;
    for yy in y0..y1 {
        for x in x0..x1 {
            let p = yy * GRID_W + x;
            match op {
                "r" => y[p] = a as u8,
                // 256 以上は、256 を引く（下の 8 ビットだけを残す）。
                "b" => y[p] = (25 + ((p * 37 + b * 101) % a) * 26) as u8,
                "c" => y[p] = if (x + yy) % 2 == 0 { a } else { b } as u8,
                "n" => {
                    if k < b {
                        y[p] = a as u8;
                    }
                    k += 1;
                }
                _ => panic!("塗り方が読めない：{op}"),
            }
        }
    }
}

#[test]
fn area_and_frame_stats_match_the_reference() {
    let mut cases = 0;
    let mut cfg = Config::DEFAULT;
    // くり返しを除いたコマと、くり返す数。
    let mut frames: Vec<(Luma, usize)> = Vec::new();
    for (i, line) in AREA.lines().enumerate() {
        if line.starts_with('#') || line.is_empty() {
            continue;
        }
        let at = format!("area.txt の {} 行め", i + 1);
        let mut words = line.split_whitespace();
        let op = words.next().unwrap();
        let rest: Vec<&str> = words.collect();
        match op {
            "case" => {
                cfg = Config {
                    night_max: num(rest[0]),
                    day_min: num(rest[1]),
                    ..Config::DEFAULT
                };
                cfg.validate().unwrap();
                frames.clear();
            }
            "f" => frames.push(([num(rest[0]); GRID_LEN], num(rest[1]))),
            "r" | "b" | "c" | "n" => {
                let v: Vec<usize> = rest.iter().map(|s| num(s)).collect();
                paint(&mut frames.last_mut().expect("f が先").0, op, &v);
            }
            "expect" => {
                let mut finder = AreaFinder::new();
                for (y, rep) in &frames {
                    for _ in 0..*rep {
                        finder.push(y);
                    }
                }
                let a = finder.finish(&cfg);
                let rect =
                    |v: &[&str]| Rect::new(num(v[0]), num(v[1]), num(v[2]), num(v[3])).unwrap();
                assert_eq!(a.keyframes, num::<u32>(rest[0]), "{at}");
                assert_eq!(a.candidates, num::<u32>(rest[1]), "{at}");
                assert_eq!(a.bars, rect(&rest[2..6]), "{at}");
                let game = if rest[6] == "-" {
                    None
                } else {
                    Some(rect(&rest[6..10]))
                };
                assert_eq!(a.game, game, "{at}");
                cases += 1;
            }
            "stats" => {
                assert_eq!(rest.len(), frames.len(), "{at}");
                for ((y, _), want) in frames.iter().zip(&rest) {
                    let v: Vec<&str> = want.split(',').collect();
                    let st = frame_stats(y, Rect::INNER, cfg.flat_tol);
                    assert_eq!(
                        (st.median, st.near, st.total),
                        (num(v[0]), num(v[1]), 1560),
                        "{at}"
                    );
                    assert_eq!(classify(st, &cfg), kind(v[2]), "{at}");
                    assert_eq!(judge_frame(y, &cfg), kind(v[2]), "{at}");
                }
            }
            "sum" => {
                let mut h = 0x811c_9dc5u32;
                for (y, rep) in &frames {
                    for _ in 0..*rep {
                        for &v in y.iter() {
                            h = (h ^ u32::from(v)).wrapping_mul(16_777_619);
                        }
                    }
                }
                assert_eq!(
                    h,
                    num::<u32>(rest[0]),
                    "{at}（塗り方が、入力を作った道具と違う）"
                );
            }
            _ => panic!("{at}：読めない行"),
        }
    }
    assert_eq!(cases, 160);
}
