// 運用（MOD-DEC-0001・DK-0214）。上から：いま効いているもの → 全体への知らせ → 1日1投稿 → 操作の履歴。
import { NOTICE_KINDS } from '@eliterundb/api-contract';
import { useEffect, useRef } from 'react';
import { whenWord } from '../../frame/band-words.ts';
import { Waiting } from '../../frame/says.tsx';
import { Button } from '../../ui/button.tsx';
import styles from './admin.module.css';
import { DailySwitch } from './daily.tsx';
import { tellStopOpen, useDaily, useRead, useStopOpen } from './desk.ts';
import { History, readLog } from './history.tsx';
import { joined, NOTICE_NAMES } from './log-words.ts';
import { Notices } from './notices.tsx';
import { Desk, Unread } from './parts.tsx';
import type { Miss } from './pass.ts';
import { offIn } from './stop-words.ts';
import { readSite } from './stop.tsx';

export const Ops = () => (
  <Desk>
    <All />
  </Desk>
);

/** 読めた分を言う。まだ・読めない・もう違うかもしれないときに、言い切らない。 */
const said = <B,>(read: { readonly body: B | null; readonly miss: Miss | null; readonly doubt: boolean } | null, say: (body: B) => string) => (read?.body && !read.doubt ? say(read.body) : read?.miss ? '分かりません' : '読んでいます');

function All() {
  const site = useRead(readSite);
  const log = useRead(readLog, joined);
  const daily = useDaily();
  const stopOpen = useStopOpen();
  const wasOpen = useRef(stopOpen);
  const { again: askSite } = site;
  const { again: askLog } = log;
  // 緊急停止の面で、止めたり、戻したりしたかもしれない。
  useEffect(() => {
    if (wasOpen.current && !stopOpen) {
      void askSite();
      void askLog();
    }
    wasOpen.current = stopOpen;
  }, [stopOpen, askSite, askLog]);
  const then = () => void askLog();
  return (
    <div className={styles.page}>
      <h1 className={styles.title}>運用</h1>
      {site.miss === null ? null : <Unread what="止めている物と、全体への知らせ" miss={site.miss} again={site.again} />}
      <section aria-labelledby="ops-now" className={styles.part}>
        <h2 id="ops-now">いま効いているもの</h2>
        <div className={styles.seen}>
          <dl className={styles.facts}>
            <dt>止めている物</dt>
            <dd className={styles.stops}>
              {said(site, (body) => offIn(body) || 'ありません')}
              <Button size="s" tone="ghost" onClick={() => tellStopOpen(true)}>
                緊急停止を開く
              </Button>
            </dd>
            <dt>全体への知らせ</dt>
            <dd>{said(site, ({ notices }) => NOTICE_KINDS.flatMap((kind) => notices.filter((one) => one.kind === kind).map(({ at }) => `${NOTICE_NAMES[kind]}（${whenWord(at)} から）`)).join('・') || '出していません')}</dd>
            <dt>1日1投稿</dt>
            <dd>{said(daily, ({ since }) => (since === null ? '外してあります' : `効いています（${whenWord(since)} から）`))}</dd>
          </dl>
        </div>
      </section>
      <section aria-labelledby="ops-notices" className={styles.part}>
        <h2 id="ops-notices">全体への知らせ</h2>
        {site.body === null ? site.miss === null ? <Waiting /> : <p className={styles.note}>いまの知らせを読めるまで、出せません。</p> : <Notices site={site} then={then} />}
      </section>
      <section aria-labelledby="ops-daily" className={styles.part}>
        <h2 id="ops-daily">1日1投稿</h2>
        <DailySwitch then={then} />
      </section>
      <section aria-labelledby="ops-log" className={styles.part}>
        <h2 id="ops-log">操作の履歴</h2>
        <History log={log} />
      </section>
    </div>
  );
}
