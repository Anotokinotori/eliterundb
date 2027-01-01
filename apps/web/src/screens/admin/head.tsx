// 管理の画面の頭（DK-0204・DK-0206）。枠が、管理者にだけ読む（frame/desk-head.tsx）。どの管理の画面でも、この1つが残る。
import { addressOf, crumbsOf, type PageKey, PAGES } from '@eliterundb/domain';
import { useEffect } from 'react';
import { useMade, useSession, useStatus } from '../../app/context.tsx';
import { currentOf } from '../../frame/header.tsx';
import { useHere } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import { Button } from '../../ui/button.tsx';
import { useWindow } from '../../ui/layers.tsx';
import styles from './admin.module.css';
import { Check } from './check.tsx';
import { DailySign } from './daily.tsx';
import { tellStopOpen, useAway, useCaller, useStopOpen, useWaiting, useWho } from './desk.ts';
import { pass } from './pass.ts';
import { StopWindow } from './stop.tsx';

/** 管理の4つの領域（MOD-DEC-0001）。もう作った画面だけを出す。 */
const AREAS: readonly PageKey[] = ['adminQueue', 'adminReports', 'adminRecords', 'adminOps'];
const CHECK = <Check />;

export function DeskHead() {
  const { page, id } = useHere();
  const made = useMade();
  const { halted, features } = useStatus();
  const away = useAway();
  const waiting = useWaiting();
  const who = useWho();
  const open = useStopOpen();
  useDeskStay();
  useWindow(CHECK);
  const trail = page === null ? [] : crumbsOf(page, id).map((crumb) => crumb.page);
  const stopped = halted !== null ? 'サイト' : features.length > 0 ? `${features.length}つ` : null;
  return (
    <>
      <header className={styles.head}>
        <Link to={addressOf('home')} className={styles.brand} aria-label="EliteRunDB ホーム">
          ELITERUNDB
        </Link>
        <nav aria-label="管理者の画面" className={styles.tabs}>
          {AREAS.filter(made).map((area) => (
            <Link key={area} to={addressOf(area as 'adminQueue')} className={styles.tab} aria-current={currentOf(area, trail)}>
              {PAGES[area].title}
              {area === 'adminQueue' && waiting !== null ? <span className={styles.badge}>{waiting}</span> : null}
            </Link>
          ))}
        </nav>
        {stopped === null ? null : (
          <span className={styles.stopped}>
            <span>
              <span className={styles.roomy}>{stopped}</span>停止中
            </span>
          </span>
        )}
        {away ? null : <DailySign key={who} />}
        <Button className={styles.emergency} onClick={() => tellStopOpen(true)}>
          緊急停止
        </Button>
      </header>
      {away ? null : <StopWindow key={who} open={open} onClose={() => tellStopOpen(false)} />}
    </>
  );
}

/** 管理の画面を出たら、確かめを消してもらう。緊急停止の面も、閉じておく。 */
function useDeskStay() {
  const caller = useCaller();
  const { stays } = useSession();
  useEffect(() => {
    pass.entered(caller);
    const still = stays(({ admin }) => admin);
    return () => pass.left(still() ? caller : null);
  }, [caller, stays]);
  useEffect(() => () => tellStopOpen(false), []);
}
