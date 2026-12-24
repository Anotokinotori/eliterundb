import type { ArtifactSetKey, ArtifactSlot, CharacterKey, WeaponKey } from '@eliterundb/domain';
import type { CSSProperties } from 'react';
import { cx } from '../ui/cx.ts';
import { Picture } from '../ui/image.tsx';
import { useGame } from './context.tsx';
import { SLOT_NAMES } from './labels.ts';
import { artifactLetters, fullName, type Letters, personLetters, setName, weaponLetters, weaponName } from './names.ts';
import styles from './pictures.module.css';
import { hue, type Tone, toneHue } from './tone.ts';

type Shared = {
  /** 画面の上の、1辺の長さ（px）。省くと、親いっぱい（小さい絵で足りる、100px くらいまで）。 */
  size?: number;
  /** 隣に名前の文が無いので、読み上げに、名前を伝える。 */
  named?: boolean;
  className?: string;
};
/** これより大きく出すときは、大きい絵を使う（DK-0104）。 */
const SMALL = 72;
const formOf = (size: number | undefined) => (size !== undefined && size > SMALL ? 'large' : 'small');

const isWide = (char: string) => char > '\u2e80';
/** 字の幅を、欧文の1字を 1 として数える。 */
const widthOf = (text: string) => Array.from(text).reduce((sum, char) => sum + (isWide(char) ? 2.5 : 1), 0);

/** 絵が無いときに、面に載せる字。枠の幅で、3つのうちの1つが出る。 */
export function LettersFace({ letters }: { letters: Letters }) {
  return (
    <span className={styles.letters}>
      {letters.map((text, i) => (
        <span key={i} className={Array.from(text).some(isWide) ? styles.kanji : 'voice-figure'} style={{ '--count': Math.max(2, widthOf(text)) } as CSSProperties}>
          {text}
        </span>
      ))}
    </span>
  );
}

type SquareProps = Shared & { src: string; name: string; letters: Letters; look: string | false | undefined; color: string | undefined; fit?: 'contain' };

/** 四角い枠の、絵の1つ。 */
function Square({ src, name, letters, size, named, look, color, fit, className }: SquareProps) {
  return (
    <span className={cx(styles.square, look, className)} style={{ ...(color ? hue(color) : undefined), width: size, height: size }}>
      <Picture src={src} alt={named ? name : ''} fit={fit} className={styles.picture} instead={<LettersFace letters={letters} />} />
    </span>
  );
}

/** キャラの顔。後ろの面は、その人の元素の色。 */
export function CharacterFace({ of, round, tone = 'element', ...rest }: Shared & { of: CharacterKey; round?: boolean; tone?: Tone }) {
  const { catalog, src } = useGame();
  const picture = src({ kind: 'character', key: of }, formOf(rest.size));
  return <Square {...rest} src={picture} name={fullName(catalog, of)} letters={personLetters(catalog, of)} look={round && styles.round} color={toneHue(tone, catalog, of)} />;
}

/** 武器の絵。 */
export function WeaponPicture({ of, ...rest }: Shared & { of: WeaponKey }) {
  const { catalog, src } = useGame();
  return <Square {...rest} fit="contain" src={src({ kind: 'weapon', key: of }, formOf(rest.size))} name={weaponName(catalog, of)} letters={weaponLetters(catalog, of)} look={styles.thing} color={undefined} />;
}

/** 聖遺物の、部位の絵。slot を省くと、セットの代表の絵。 */
export function ArtifactPicture({ of, slot, ...rest }: Shared & { of: ArtifactSetKey; slot?: ArtifactSlot }) {
  const { catalog, src } = useGame();
  const set = setName(catalog, of);
  return (
    <Square
      {...rest}
      fit="contain"
      src={src({ kind: 'artifactSet', key: of }, formOf(rest.size), slot)}
      name={slot ? `${set}（${SLOT_NAMES[slot][1]}）` : set}
      letters={artifactLetters(catalog, of, slot)}
      look={cx(styles.thing, styles.artifact)}
      color={undefined}
    />
  );
}
