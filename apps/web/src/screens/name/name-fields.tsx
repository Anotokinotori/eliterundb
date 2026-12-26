// 走者の名前を入れる欄と、ランキングの1行での見え方（UI-DEC-0050。DK-0173）。はじめの名前決めと、アカウントの画面が使う。
import { Component, type ReactNode, Suspense } from 'react';
import { useGame } from '../../game/context.tsx';
import { Lineup } from '../../game/lineup.tsx';
import { useSite } from '../../navigation/here.ts';
import { cx } from '../../ui/cx.ts';
import { TextField } from '../../ui/field.tsx';
import { Time } from '../../ui/time.tsx';
import styles from './name-fields.module.css';
import { jaTrouble, type NameDraft, romajiTrouble } from './name-trouble.ts';

type NameFieldsProps = { value: NameDraft; onChange: (value: NameDraft) => void; onEnter?: () => void };

export function NameFields({ value, onChange, onEnter }: NameFieldsProps) {
  const common = { autoComplete: 'off', spellCheck: false, ...(onEnter && { onEnter }) } as const;
  return (
    <div className={styles.fields}>
      <TextField label="日本語名" className={styles.ja} placeholder="かなで" enterKeyHint="next" {...common} value={value.ja} error={jaTrouble(value.ja)} onChange={(ja) => onChange({ ...value, ja })} />
      <TextField label="ローマ字" className={styles.romaji} placeholder="KANADE" autoCapitalize="off" inputMode="email" {...common} value={value.romaji} error={romajiTrouble(value.romaji)} onChange={(romaji) => onChange({ ...value, romaji })} />
    </div>
  );
}

const SAMPLE = { rank: 1, ms: 1_947_400 };

/** ランキングの1行での見え方。順位とタイムは、見本。 */
export function NamePreview({ romaji }: { romaji: string }) {
  const { Inside } = useSite();
  const shown = romajiTrouble(romaji) === null ? romaji.trim() : '';
  const empty = <span className={styles.team} />;
  return (
    <div role="img" aria-label={`ホームでの見え方${shown && `：${SAMPLE.rank}位 ${shown}`}`} className={styles.preview}>
      <div className={styles.table}>
        <div className={cx(styles.line, styles.heads)}>
          <span>Rank</span>
          <span>Team</span>
          <span>Time</span>
          <span>Runner</span>
        </div>
        <div className={cx(styles.line, styles.row)}>
          <span className={cx('voice-rank', styles.figure)}>{SAMPLE.rank}</span>
          <Quiet instead={empty}>
            <Suspense fallback={empty}>
              <Inside>
                <Team />
              </Inside>
            </Suspense>
          </Quiet>
          <Time ms={SAMPLE.ms} digits={2} voice="rank" className={styles.figure} />
          <span className={cx('voice-figure', styles.who, shown === '' && styles.none)}>{shown || 'ROMAJI'}</span>
        </div>
      </div>
    </div>
  );
}
function Team() {
  const { characters } = useGame().catalog;
  const who = characters.filter(({ cost }) => cost === 'limited5').slice(0, 4);
  return <Lineup look="tiles" mode="solo" who={who.map(({ key }) => key)} className={styles.team} />;
}

/** 見本の編成が、届かない・描けないだけで、名前決めを止めない。 */
class Quiet extends Component<{ instead: ReactNode; children: ReactNode }, { fell: boolean }> {
  override state = { fell: false };
  static getDerivedStateFromError() {
    return { fell: true };
  }
  override render() {
    return this.state.fell ? this.props.instead : this.props.children;
  }
}
