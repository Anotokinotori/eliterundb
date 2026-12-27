import type { CharacterBuild, WeaponBuild } from '@eliterundb/domain';
import type { CSSProperties, ReactNode } from 'react';
import { Link } from '../navigation/link.tsx';
import { cx } from '../ui/cx.ts';
import { DRAWER_PICK } from '../ui/drawer.tsx';
import { CheckIcon } from '../ui/icons.tsx';
import { Picture } from '../ui/image.tsx';
import { Press } from '../ui/press.tsx';
import { useGame } from './context.tsx';
import { refinementMark, SAYS } from './labels.ts';
import { fullName, personLetters, shortName, weaponLetters, weaponName } from './names.ts';
import { LettersFace, WeaponPicture } from './pictures.tsx';
import styles from './plate.module.css';
import { hue, type Tone, toneHue } from './tone.ts';

/** 押したときのこと。どれも渡さなければ、押せない札（読むだけ）。 */
export type PlateAct = {
  /** 選ぶ札（opens なら、詳細を開く札）。 */
  onPress?: () => void;
  /** 選んでいる・いま開いている。 */
  picked?: boolean;
  /** 押すと、詳細の入れ物が開く。開いた入れ物（behind="swap"）の後ろで、続けて押せる。 */
  opens?: boolean;
  /** 画面を移る札。サイトの中の住所（`addressOf()`）。 */
  href?: string;
};
type Look = PlateAct & {
  /** 薄くする訳（「持っていない」など）。黒い帯に、凸などの代わりに出る。 */
  off?: string;
  /** 右上の角に置く、別の操作（IconButton など）。札の中には、入らない。 */
  corner?: ReactNode;
  /** 画面の主役で、はじめから見える札。 */
  priority?: boolean;
  className?: string;
};

type ShellProps = Omit<Look, 'priority' | 'off'> & { said: string; off: boolean; style?: CSSProperties; look?: string | undefined; children: ReactNode };

function Shell({ said, off, style, look, children, onPress, picked = false, opens, href, corner, className }: ShellProps) {
  const inside = (
    <>
      {children}
      {picked && !opens ? (
        <span className={styles.check}>
          <CheckIcon size="s" />
        </span>
      ) : null}
    </>
  );
  const body = cx(styles.body, picked && styles.picked, off && styles.off);
  return (
    <div className={cx(styles.plate, look, className)} style={style}>
      {href !== undefined ? (
        <Link to={href} className={body} aria-label={said} aria-current={picked || undefined}>
          {inside}
        </Link>
      ) : onPress ? (
        <Press className={body} aria-label={said} onClick={onPress} {...(opens ? { 'aria-haspopup': 'dialog', 'aria-current': picked || undefined, ...DRAWER_PICK } : { 'aria-pressed': picked })}>
          {inside}
        </Press>
      ) : (
        <div role="img" aria-label={said} className={body}>
          {inside}
        </div>
      )}
      {corner ? <div className={styles.corner}>{corner}</div> : null}
    </div>
  );
}

/** 分からない値は「?」。「—凸」は、1凸と読める。 */
const or = (value: number | string | null) => value ?? '?';
const saidOr = (value: number | null) => value ?? SAYS.unknown;
const say = (...parts: (string | false | undefined)[]) => parts.filter(Boolean).join('、');

/** 札に出す分だけ。省いた項目は、出さない。null は、分からない（「?」）。CharacterBuild を、そのまま渡せる。 */
export type PlateBuild = Pick<CharacterBuild, 'character'> & Partial<Pick<CharacterBuild, 'constellation' | 'level' | 'weapon'>>;

/** 人の札（DK-0129）。縦長の絵・名前・凸・レベル・武器。いちばん狭い幅は 104px。 */
export function Plate({ build, tone = 'element', off, priority, ...rest }: Look & { build: PlateBuild; tone?: Tone }) {
  const { catalog, src } = useGame();
  const { character, constellation, level, weapon } = build;
  const of = { kind: 'character', key: character } as const;
  const said = say(
    fullName(catalog, character),
    off,
    !off && constellation !== undefined && (constellation === null ? SAYS.constellation + SAYS.unknown : constellation + SAYS.constellation),
    !off && level !== undefined && SAYS.levelSaid + saidOr(level),
    !off && weapon !== undefined && (weapon ? say(weaponName(catalog, weapon.weapon), SAYS.refinement + saidOr(weapon.refinement)) : SAYS.weapon + SAYS.unknown),
  );
  const letters = <LettersFace letters={personLetters(catalog, character)} />;
  return (
    <Shell {...rest} off={off !== undefined} said={said} style={hue(toneHue(tone, catalog, character))}>
      <span className={styles.art}>
        {/* 縦長の絵が無い人は、顔。どちらも無ければ、名前の字。 */}
        <Picture src={src(of, 'tall')} alt="" priority={priority} className={styles.tall} instead={<Picture src={src(of, 'large')} alt="" priority={priority} className={styles.square} instead={letters} />} />
      </span>
      <span className={styles.label}>
        <span className={catalog.character(character) ? cx('voice-name', styles.name) : styles.plain}>{shortName(catalog, character)}</span>
      </span>
      {off !== undefined ? (
        <span className={styles.band}>{off}</span>
      ) : constellation === undefined && level === undefined && weapon === undefined ? null : (
        <span className={styles.band}>
          <span className={styles.stats}>
            {constellation === undefined ? null : (
              <b>
                {or(constellation)}
                {SAYS.constellation}
              </b>
            )}
            {level === undefined ? null : <span>{SAYS.level + or(level)}</span>}
          </span>
          {weapon === undefined ? null : (
            <span className={styles.weapon}>
              {weapon ? <WeaponPicture of={weapon.weapon} size={26} /> : <span className={styles.lost}>?</span>}
              {weapon ? <span>{refinementMark(or(weapon.refinement))}</span> : null}
            </span>
          )}
        </span>
      )}
    </Shell>
  );
}

/** 武器だけの札（祈願の計画など）。人の札と並べて置ける、同じ形。色は付けない。 */
export function WeaponPlate({ build, off, priority, ...rest }: Look & { build: Pick<WeaponBuild, 'weapon'> & Partial<Pick<WeaponBuild, 'level' | 'refinement'>> }) {
  const { catalog, src } = useGame();
  const { weapon, level, refinement } = build;
  const said = say(weaponName(catalog, weapon), off, !off && refinement !== undefined && SAYS.refinement + saidOr(refinement), !off && level !== undefined && SAYS.levelSaid + saidOr(level));
  return (
    <Shell {...rest} off={off !== undefined} said={said} look={styles.arms}>
      <span className={styles.art}>
        <Picture src={src({ kind: 'weapon', key: weapon }, 'large')} alt="" fit="contain" priority={priority} className={styles.square} instead={<LettersFace letters={weaponLetters(catalog, weapon)} />} />
      </span>
      <span className={styles.label}>
        <span className={styles.name}>{weaponName(catalog, weapon)}</span>
      </span>
      {off !== undefined ? (
        <span className={styles.band}>{off}</span>
      ) : refinement === undefined && level === undefined ? null : (
        <span className={styles.band}>
          <span className={styles.stats}>
            {refinement === undefined ? null : <b>{refinementMark(or(refinement))}</b>}
            {level === undefined ? null : <span>{SAYS.level + or(level)}</span>}
          </span>
        </span>
      )}
    </Shell>
  );
}
