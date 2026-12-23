import { cx } from './cx.ts';
import styles from './time.module.css';
import { type Digits, diffText, type TimeText, timeText } from './time-text.ts';
import { WORDS } from './words.ts';

type Look = {
  /** 小数の桁。0：秒まで（既定）。 */
  digits?: Digits;
  /** figure：タイムを見せる所。rank：公開記録の一覧。data：文や表の中の、脇の数字。 */
  voice?: 'figure' | 'rank' | 'data';
  /** 大きさは、text-fig-* などのクラスで渡す。 */
  className?: string;
};
const VOICES = { figure: 'voice-figure', rank: 'voice-rank', data: 'voice-data' } as const;

// 「31:42」は、読み上げでは、時刻と読まれることがある。見せる字と、読み上げる文を分ける。
function Figure({ text, voice = 'figure', className }: { text: TimeText } & Omit<Look, 'digits'>) {
  return (
    <span className={cx(VOICES[voice], styles.time, className)}>
      <span aria-hidden="true">
        {text.main}
        {text.rest ? <span className={styles.rest}>{text.rest}</span> : null}
      </span>
      <span className={cx('sr-only', styles.said)}>{text.said}</span>
    </span>
  );
}

const NONE: TimeText = { main: '—', rest: '', said: WORDS.none };

/** タイム（DK-0109）。無いときは null を渡す。数になっていないとき（NaN など）も、無いものとして見せる。 */
export function Time({ ms, digits, ...look }: Look & { ms: number | null }) {
  return <Figure {...look} text={ms !== null && Number.isFinite(ms) ? timeText(ms, digits) : NONE} />;
}

/** 比べる相手（from）との差（UI-DEC-0089。DK-0109）。 */
export function TimeDiff({ ms, from, digits, voice = 'data', className }: Look & { ms: number; from: number }) {
  return <Figure voice={voice} {...(className !== undefined && { className })} text={Number.isFinite(ms - from) ? diffText(ms, from, digits) : NONE} />;
}
