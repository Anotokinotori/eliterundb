import type { Catalog, CharacterKey, RecordMode } from '@eliterundb/domain';
import type { CSSProperties, ReactNode } from 'react';
import { cx } from '../ui/cx.ts';
import { EmptySlot } from '../ui/empty.tsx';
import { Picture } from '../ui/image.tsx';
import { useGame } from './context.tsx';
import { SAYS } from './labels.ts';
import styles from './lineup.module.css';
import { fullName, personLetters } from './names.ts';
import { CharacterFace, LettersFace } from './pictures.tsx';
import { elementHue, hue, type Tone, toneHue } from './tone.ts';

const SEATS = 4;
const DOT = '・';

/** 並びを、1つの文にする。分からない人は、うしろに、人数でまとめる。 */
export function sayTeam(catalog: Catalog, who: readonly (CharacterKey | null)[], unknown = 0, off?: FacesProps['off']) {
  const known = who.filter((key) => key !== null);
  const lost = who.length - known.length + unknown;
  return [...known.map((key) => fullName(catalog, key) + (off?.who.has(key) ? `（${off.why}）` : '')), ...(lost ? [`${SAYS.someone}${lost}${SAYS.people}`] : [])].join(DOT);
}

export type LineupProps = {
  /** 出す順。編成の記録が無いときは null。 */
  who: readonly CharacterKey[] | null;
  /** 1人か、2人以上か（分からなければ null）。4人に足りない席が、solo では空き、ほかでは「分からない」になる（金数の数え方と同じ）。 */
  mode: RecordMode | null;
  /** band：斜めの帯（既定）。tiles：灰色の四角（ランキングの行）。pillars：顔を大きく、まっすぐ4つに（部門の TOP）。 */
  look?: 'band' | 'tiles' | 'pillars';
  tone?: Tone;
  /** 高さ（px）。省くと、band と tiles は 44。pillars は、親いっぱい。 */
  height?: number;
  /** 編成の記録が無いときの文。空なら、面だけ（文を、画面が、そばに書くとき）。 */
  none?: ReactNode;
  /** 画面の主役で、はじめから見える帯。 */
  priority?: boolean;
  className?: string;
};
/** これより高い帯は、縦長の絵の切り抜きにする。 */
const TALL = 72;

/** 編成の帯（DK-0130）。読み上げには、1つの文で伝える。押せる物にするときは、使う側が、行や札ごと、ボタンにする。 */
export function Lineup({ who, mode, look = 'band', tone = look === 'tiles' ? 'plain' : 'element', height, none = SAYS.noTeam, priority, className }: LineupProps) {
  const { catalog, src } = useGame();
  const tall = look === 'band' && (height ?? 0) > TALL;
  const high = height ?? (look === 'pillars' ? undefined : 44);
  const style = { ...(high === undefined ? undefined : { '--high': `${high}px`, height: high }) } as CSSProperties;
  if (!who?.length) {
    const colored = tone !== 'element' && tone !== 'plain';
    return (
      <span className={cx(styles.lineup, styles.none, colored && styles.colored, className)} style={{ ...style, ...hue(colored ? toneHue(tone, catalog, null) : 'transparent') }}>
        {none ? <span>{none}</span> : null}
      </span>
    );
  }
  const left = Math.max(0, SEATS - who.length);
  const open = mode === 'solo';
  return (
    <span role="img" aria-label={sayTeam(catalog, who, open ? 0 : left)} className={cx(styles.lineup, styles[look], tall && styles.tall, className)} style={style}>
      {who.map((key, i) => {
        const of = { kind: 'character', key } as const;
        const letters = <LettersFace letters={personLetters(catalog, key)} />;
        const face = <Picture src={src(of, look === 'pillars' || (high ?? 0) > TALL ? 'large' : 'small')} alt="" priority={priority} className={styles.face} instead={letters} />;
        return (
          <span key={i} className={styles.one} style={hue(toneHue(tone, catalog, key))}>
            {tall ? <Picture src={src(of, 'tall')} alt="" priority={priority} className={styles.body} instead={face} /> : face}
          </span>
        );
      })}
      {Array.from({ length: left }, (_, i) => (open ? <EmptySlot key={`left${i}`} className={cx(styles.one, styles.open)} /> : <span key={`left${i}`} className={cx(styles.one, styles.unknown)} />))}
    </span>
  );
}

export type FacesProps = {
  /** 出す順。null は、だれか分からない人。 */
  who: readonly (CharacterKey | null)[];
  /** 1つの丸の、大きさ（px）。22〜48。 */
  size?: number;
  /** 出す数の上限。越えた分は、数で出す。 */
  most?: number;
  /** 薄くする人と、その訳（「持っていない」など。読み上げに添える。目で見る人には、画面が、そばの文で伝える）。 */
  off?: { who: ReadonlySet<CharacterKey>; why: string };
  tone?: Tone;
  className?: string;
};

/** 丸い顔を、少し重ねた並び（DK-0130）。人数の決まっていない、控えめな所で使う。 */
export function Faces({ who, size = 32, most = 8, off, tone, className }: FacesProps) {
  const { catalog } = useGame();
  if (!who.length) return null;
  const shown = who.length > most ? who.slice(0, most - 1) : who;
  return (
    <span role="img" aria-label={sayTeam(catalog, who, 0, off)} className={cx(styles.faces, className)} style={{ '--size': `${size}px` } as CSSProperties}>
      {shown.map((key, i) => (
        <span key={i} className={cx(styles.slot, key !== null && off?.who.has(key) && styles.off)}>
          {key ? <CharacterFace of={key} size={size} round tone={tone} /> : <span className={cx(styles.dot, styles.unknown)} style={hue(elementHue(null))} />}
        </span>
      ))}
      {shown.length < who.length ? (
        <span className={styles.slot}>
          <span className={cx(styles.dot, styles.rest, 'voice-figure')}>+{who.length - shown.length}</span>
        </span>
      ) : null}
    </span>
  );
}
