// 確認待ち（MOD-DEC-0001・MOD-DEC-0002。DK-0205）。いちばん古い1件を、いつも同じ所に開いておき、済ませると、次に替わる。
//
// 種類を足すとき：`Source` を返す関数を1つ作って、`sources` に足す。並びは、どの種類も混ぜて、古い順。
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Waiting } from '../../frame/says.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { announce, clearFail } from '../../ui/notice-list.ts';
import { useSteady } from '../../ui/steady.ts';
import styles from './admin.module.css';
import { useApplications } from './applications.tsx';
import { CARD, tellOpened, tellWaiting } from './desk.ts';
import { Invited } from './invited.tsx';
import { Desk, Unread } from './parts.tsx';
import type { Miss } from './pass.ts';

type Item = {
  readonly key: string;
  /** 来た時刻。 */
  readonly at: number;
  readonly title: string;
  readonly about: string;
  /** 開いたときの中身。 */
  readonly open: ReactNode;
};
/** 確認待ちの、1つの種類。 */
export type Source = {
  /** 種類の名前。 */
  readonly what: string;
  /** 手元にある分（古い順）。まだ読めていなければ、null。 */
  readonly items: readonly Item[] | null;
  /** サーバーにある数。 */
  readonly total: number;
  readonly miss: Miss | null;
  readonly again: () => Promise<unknown>;
  /** 押した操作の答えを、待っているか。待つあいだは、ほかの1件を開かない（できなかったときの「もう一度」が、別の1件の上に出る）。 */
  readonly busy: boolean;
};
/** 1件を済ませたことを、言う（次の1件のそばに残す）。 */
export type Settle = (did: string) => void;

export const Queue = () => (
  <Desk>
    <List />
  </Desk>
);

function List() {
  const [did, setDid] = useState('');
  const sources = [useApplications(setDid)];
  const [picked, setPicked] = useState<string | null>(null);
  const items = sources.flatMap(({ what, items }) => items?.map((item) => ({ ...item, what })) ?? []).sort((a, b) => a.at - b.at);
  const now = items.find(({ key }) => key === picked) ?? items[0];
  const key = now?.key ?? null;
  // 開いている1件が替わるのは、済んだときと、自分で開いたときだけ：読み直して、並びの順が替わっても、そのまま。
  if (key !== picked) setPicked(key);
  const busy = sources.some((source) => source.busy);
  // できなかった知らせの「もう一度」は、開いている1件のこと。替わったら、下げる（画面を出たあとに出た分は、戻ったときに）。
  useEffect(() => {
    clearFail(CARD);
    tellOpened(key);
    return () => {
      clearFail(CARD);
      tellOpened(null);
    };
  }, [key]);
  const rest = items.filter((item) => item !== now);
  const read = sources.some(({ items }) => items !== null);
  const total = sources.reduce((sum, source) => sum + source.total, 0);
  useEffect(() => {
    tellWaiting(read ? total : null);
    return () => tellWaiting(null);
  }, [read, total]);
  /** 読めなかった種類。開いている1件があれば、その下に出す（押すところだったボタンを、動かさない）。 */
  const misses = sources.flatMap(({ what, miss, again }) => (miss === null ? [] : [<Unread key={what} what={what} miss={miss} again={again} />]));
  const card = useRef<HTMLElement>(null);
  const fresh = useFresh(key);
  const steady = useSteady(card, key); // 上の帯・印・届いた書体で、許可と見送りが動いた直後は、受けない
  // 次の1件に替わったことは、耳にも伝える（焦点は、同じボタンに残る）。
  const next = now === undefined ? '' : `${now.title}、${now.about}`;
  const before = useRef(next);
  useEffect(() => {
    if (before.current !== '' && next !== before.current) announce(next === '' ? '確認待ちは、もうありません' : `次は、${next}`);
    before.current = next;
  }, [next]);
  return (
    <div className={styles.page}>
      <h1 className={styles.title}>
        確認待ち{read ? <span className={styles.count}>{total}件</span> : null}
      </h1>
      <section ref={card} data-open="" onClickCapture={steady} tabIndex={-1} aria-label={now?.title ?? '確認待ち'} className={styles.open}>
        {now !== undefined ? (
          <>
            <p className={styles.kind}>{now.what}</p>
            {now.open}
          </>
        ) : read ? (
          <p className={styles.none}>確認待ちは、ありません</p>
        ) : misses.length > 0 ? (
          misses
        ) : (
          <Waiting />
        )}
      </section>
      <p role="status" className={styles.did}>
        {did === '' ? '' : `済ませた1件：${did}`}
      </p>
      {read ? misses : null}
      {rest.length === 0 ? null : (
        <ul aria-label="このあと" className={styles.rows}>
          {rest.map((item) => (
            <li key={item.key} className={styles.row}>
              <p className={styles.line}>
                <span className={styles.name}>{item.title}</span> <span className={styles.about}>{item.about}</span>
              </p>
              <Button
                size="s"
                tone="quiet"
                aria-label={`${item.title}を開く`}
                aria-disabled={busy || undefined}
                onClick={({ timeStamp }) => {
                  if (busy || fresh(timeStamp)) return;
                  setPicked(item.key);
                  card.current?.focus();
                }}
              >
                開く
              </Button>
            </li>
          ))}
        </ul>
      )}
      {total > items.length && items.length > 0 ? <p className={styles.note}>{`古い順に、${items.length}件まで出しています。済ませると、続きが出ます。`}</p> : null}
      <Invited />
    </div>
  );
}
