import { type CSSProperties, useId, useLayoutEffect, useRef, useState } from 'react';
import { cx } from './cx.ts';
import styles from './segmented.module.css';

export type SegmentedOption<T extends string> = { value: T; label: string; disabled?: boolean };
export type SegmentedProps<T extends string> = {
  /** 何を選ぶ切替か。見せないときも、読み上げのために、必ず書く。 */
  label: string;
  hideLabel?: boolean;
  value: T;
  onChange: (value: T) => void;
  options: readonly SegmentedOption<T>[];
  /** s：絞り込みの列・一覧の中・地図の上（小さい Field と同じ高さ）。省くと、Field と並べて、上下がそろう。 */
  size?: 's';
  /** 名前が、A・B・C などの、1文字の英数のとき。数字の書体で、大きく出す。 */
  figure?: boolean;
  /** 横いっぱいに、同じ幅で広げる。省くと、名前の長さのとおり。 */
  wide?: boolean;
  className?: string;
};

/** 札と札の間。 */
const GAP = 3;
/** 名前の左右の余白。CHECK は、✓（12px）と、名前との間（6px）と、端までの余りが入る、いちばん狭い広さ。 */
const ROOMY = 28;
const CHECK = 22;
const PLAIN = 14;
const TIGHT = 6;
/** ✓ を付けるのは、この数まで。 */
const CHECK_UP_TO = 4;

/**
 * 1段に並ぶ数と、名前の左右の余白を決める。余白を減らしても1段に入らないときに、段を分ける（どの段も、できるだけ同じ数）。
 * words は名前の幅、room は置ける幅、sides は余白の候補（広い順）。
 */
export function arrange(words: readonly number[], room: number, wide: boolean, sides: readonly number[]) {
  const widest = Math.max(...words);
  const all = words.reduce((sum, w) => sum + w, 0);
  for (let rows = 1; rows <= words.length; rows++) {
    const columns = Math.ceil(words.length / rows);
    const names = wide || rows > 1 ? columns * widest : all;
    const side = sides.find((s) => names + columns * s * 2 + (columns - 1) * GAP <= room + 0.5);
    if (side !== undefined) return { columns, side };
  }
  return { columns: 1, side: TIGHT };
}

/**
 * 見比べて、必ず1つを選ぶ切替。中身は、ブラウザの、1つを選ぶ input（矢印のキーで選び直せる）。
 * 札の面の色は、置いた面が決める（base.css の --cell）。選んだ所は黒い面なので、1つの画面にいくつ出るかを、画面を作るときに数える（UI-DEC-0112）。
 * 中身を入れ替えるなら Tabs、いくつでも選べるなら Chip、選択肢が多いなら SelectField。
 */
export function Segmented<T extends string>({ label, hideLabel, value, onChange, options, size, figure, wide = false, className }: SegmentedProps<T>) {
  const name = useId();
  const ruler = useRef<HTMLDivElement>(null);
  const count = options.length;
  const at = options.findIndex((o) => o.value === value);
  const best = size !== 's' && count <= CHECK_UP_TO ? ROOMY : PLAIN;
  const [{ columns, side }, setFit] = useState({ columns: count, side: best });
  const words = options.map((o) => o.label).join('\n');

  // 名前の幅は、書体と字の大きさの設定で変わるので、見えない物差しで測る。
  useLayoutEffect(() => {
    const box = ruler.current;
    if (!box || !words) return;
    const names = box.querySelectorAll('i');
    const fit = () => {
      const room = box.getBoundingClientRect().width;
      if (room === 0) return; // 隠れている間は、測れない
      const next = arrange(Array.from(names, (el) => el.getBoundingClientRect().width), room, wide, best === ROOMY ? [ROOMY, CHECK, PLAIN, TIGHT] : [PLAIN, TIGHT]);
      setFit((now) => (now.columns === next.columns && now.side === next.side ? now : next));
    };
    fit();
    // 規格外：前の並びのまま、字があふれて見えないように、次の描画まで待たない
    const watch = new ResizeObserver(fit);
    for (const el of [box, ...names]) watch.observe(el);
    return () => watch.disconnect();
  }, [words, wide, best]);

  const oneRow = columns >= count;
  const slides = wide && oneRow;
  return (
    <fieldset className={cx(styles.group, wide && styles.fill, className)}>
      <legend className={hideLabel ? 'sr-only' : styles.groupLabel}>{label}</legend>
      <div className={cx(styles.box, size === 's' && styles.small, figure && styles.figure)}>
        <div ref={ruler} className={styles.ruler} style={{ '--side': `${best}px` } as CSSProperties} aria-hidden="true">
          {options.map((o) => (
            <span key={o.value} data-word={o.label}>
              <i data-word={o.label} />
            </span>
          ))}
        </div>
        <div
          className={cx(styles.band, (wide || !oneRow) && styles.even, columns === 1 && styles.single, side >= CHECK && styles.checks, slides && styles.slides)}
          style={{ '--columns': columns, '--side': `${side}px`, '--at': Math.max(at, 0) } as CSSProperties}
        >
          {slides && at >= 0 ? (
            <span className={styles.rail} aria-hidden="true">
              <span className={cx(styles.mark, at === 0 && styles.first, at === count - 1 && styles.last)} />
            </span>
          ) : null}
          {options.map((o, i) => (
            <label key={o.value} className={cx(styles.option, i % columns === 0 && styles.start, (i % columns === columns - 1 || i === count - 1) && styles.end)}>
              <input type="radio" name={name} value={o.value} checked={o.value === value} disabled={o.disabled} onChange={() => onChange(o.value)} />
              <span className={styles.word} data-word={o.label}>
                {o.label}
              </span>
            </label>
          ))}
        </div>
      </div>
    </fieldset>
  );
}
