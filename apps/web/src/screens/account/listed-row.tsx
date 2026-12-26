import { rulesName } from '../../game/category-name.ts';
import { Lineup } from '../../game/lineup.tsx';
import { cx } from '../../ui/cx.ts';
import { Time } from '../../ui/time.tsx';
import type { Listing } from './listing.ts';
import styles from './listed-row.module.css';

type ListedRowProps = {
  listing: Listing;
  /** 走者の並びの中の、自分の番号。 */
  me: string | null;
  /** 自分の所に出す名前。空なら、まだ出せる形になっていない。null なら、一覧にある名前のまま。 */
  name: string | null;
};

/** ホームの一覧に載っている、自分の記録の1行（UI-DEC-0111）：順位・編成・タイム・走者。公開のホームの行ができたら、その部品に替える。 */
export function ListedRow({ listing: { rank, runners, loadExcludedMs, low, source, summary }, me, name }: ListedRowProps) {
  const mode = summary.rules.kind === 'current' ? summary.rules.category.mode : null;
  const marks = [low ? '低凸' : null, source === null ? null : 'speedrun.com'].filter((mark) => mark !== null);
  return (
    <div className={styles.around}>
      <div className={styles.table}>
        <div className={cx(styles.line, styles.heads)} aria-hidden="true">
          <span>Rank</span>
          <span>Team</span>
          <span>Time</span>
          <span>Runner</span>
        </div>
        <div className={cx(styles.line, styles.row)}>
          <p className={cx('voice-rank', styles.rank)}>
            <span className={styles.head} aria-hidden="true">
              Rank
            </span>
            {rank === null ? <span aria-hidden="true">–</span> : rank}
            <span className="sr-only">{rank === null ? '順位なし' : '位'}</span>
          </p>
          <Lineup look="tiles" height={56} mode={mode} who={summary.team?.map(({ character }) => character) ?? null} className={styles.team} />
          <p className={styles.time}>
            <Time ms={summary.totalMs} digits={2} voice="rank" className={styles.figure} />
            {loadExcludedMs === null ? null : (
              <span className={styles.excluded}>
                <span className="sr-only">ロードを除くと</span>(<Time ms={loadExcludedMs} digits={2} voice="data" />)
              </span>
            )}
          </p>
          <div>
            <p className={cx('voice-figure', styles.names)}>
              {runners.map((runner, i) => {
                const shown = runner.id === me && name !== null ? name : runner.name.romaji;
                return (
                  <span key={runner.id}>
                    {i > 0 ? <span className={styles.slash}> / </span> : null}
                    <span className={cx(shown === '' && styles.none)}>{shown || 'ROMAJI'}</span>
                  </span>
                );
              })}
            </p>
            {marks.length ? <p className={styles.marks}>{marks.join(' · ')}</p> : null}
          </div>
        </div>
      </div>
    </div>
  );
}

/** どの一覧の記録か。 */
export const listName = ({ summary }: Listing) => rulesName(summary.rules);
