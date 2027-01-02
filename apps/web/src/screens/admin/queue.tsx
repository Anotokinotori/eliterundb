// 確認待ち（MOD-DEC-0001・MOD-DEC-0002。DK-0205）。いちばん古い1件を、いつも同じ所に開いておき、済ませると、次に替わる。
//
// 種類を足すとき：`Source` を返す関数を1つ作って、`sources` に足す。並びは、どの種類も混ぜて、古い順（order.ts）。
// キーの近道：ボタンに aria-keyshortcuts を付けると、効く（ui/shortcut.tsx）。H・U・J・K は、どの種類にも効く。
// 1件の中の操作には、ui/act.tsx を使わない：次の1件に無い操作だと、焦点が、となりの操作（「載せない」「見送る」など）へ移り、Enter を続けた手が、それを押す。Button なら、1件の面へ移る（下の useCatch）。
import { addressOf } from '@eliterundb/domain';
import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Waiting } from '../../frame/says.tsx';
import { useHere } from '../../navigation/here.ts';
import { useGo } from '../../navigation/link.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { useCatch } from '../../ui/hand-off.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { Key, useShortcuts } from '../../ui/shortcut.tsx';
import { useSteady } from '../../ui/steady.ts';
import styles from './admin.module.css';
import { useApplications } from './applications.tsx';
import { useCatalog } from './catalog.tsx';
import { CARD, tellOpened, tellWaiting, usePass } from './desk.ts';
import { WithGame } from './game.tsx';
import { Invited } from './invited.tsx';
import { useKinds } from './kinds.tsx';
import { lineUp } from './order.ts';
import { Desk, Unread } from './parts.tsx';
import type { Miss } from './pass.ts';
import { useRequests } from './requests.tsx';

type Item = {
  readonly key: string;
  /** 来た時刻。いつも、いちばん後ろに置くなら、Infinity。 */
  readonly at: number;
  readonly title: string;
  readonly about: string;
  /** 見えている中身の番号（同じ1件のまま、中身だけが替わる種類）。 */
  readonly seen?: number | string | undefined;
  /** 開いたときの中身。 */
  readonly open: ReactNode;
  /** 次に開く1件になったとき、先に読んでおく。 */
  readonly ahead?: () => void;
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
  /** まだ読んでいない続きがあるとき、読んである分の終わりの時刻。無ければ、null。 */
  readonly upTo: number | null;
  /** 続きを読む。続きが無いか、読んでいる途中か、読めなかったあとなら、null。 */
  readonly more: (() => unknown) | null;
  /** いつも、いちばん後ろに並ぶ種類：ほかの種類の1件を出すのに、この答えを待たない。 */
  readonly isLast?: boolean;
  /** 並びの下に置く1行と、その操作。go：並べて、開く1件を返す。 */
  readonly foot?: { readonly said: string; readonly word: string; readonly go: () => string } | null;
};
/** 済ませた1件を、戻す操作。name：何をか（読み上げ）。go：戻す。返すもの：開く1件（できなければ、null）。 */
type Undo = { readonly word: string; readonly name: string; readonly go: () => string | null | Promise<string | null> };
/** 1件を済ませたことを、言う（次の1件のそばに残す）。本人の書いた名前は、`<bdi>` で包む（右から左へ書く字だと、後ろの数字が、前へ回る）。 */
export type Settle = (did: ReactNode, undo?: Undo) => void;

export const Queue = () => (
  <Desk>
    <WithGame>
      <List />
    </WithGame>
  </Desk>
);
/** 手元に残った分が、これだけになったら、続きを読んでおく。 */
const FEW = 10;
/** 開いている1件の頭が、画面の上へ、これより隠れていたら（px。狭い画面では、動画が見えない）、次の1件は、頭から見せる。 */
const HIDDEN = 120;

function List() {
  const [{ did, undo }, setDone] = useState<{ readonly did: ReactNode; readonly undo?: Undo | undefined }>({ did: null });
  const settled = useCallback<Settle>((did, undo) => setDone({ did, undo }), []);
  const requests = useRequests(settled);
  const sources: readonly Source[] = [useApplications(settled), requests, useCatalog(settled), useKinds(settled)];
  const [picked, setPicked] = useState<string | null>(null);
  /** 後回しにした分。この画面を開いているあいだだけ。 */
  const [later, setLater] = useState<readonly string[]>([]);
  const { at } = usePass();
  const isUnchecked = ({ miss }: Source) => miss?.type === 'refused' && miss.code === 'passkey-needed';
  // どの種類も、1度は答えが来てから並べる：あとから来た種類の古いものが、開いたばかりの1件の前に入らないように。確かめがまだなのは、答えに数えない（通すと、どの種類も読み直す）。
  const isCome = (source: Source) => source.items !== null || (source.miss !== null && !isUnchecked(source));
  const ready = sources.every((source) => source.isLast || isCome(source));
  const order = ready ? lineUp(sources, later, picked) : [];
  const now = order.find(({ key }) => key === picked) ?? order[0];
  const key = now?.key ?? null;
  // 開いている1件が替わるのは、済んだときと、自分で開いたときだけ：読み直して、並びの順が替わっても、そのまま。
  if (key !== picked) setPicked(key);
  const busy = sources.some((source) => source.busy);
  /** 戻した1件。答えを待っている操作が済んだら、開く。 */
  const [opening, setOpening] = useState<string | null>(null);
  if (opening !== null && !busy) {
    setOpening(null);
    setPicked(opening);
  }
  const [undoing, setUndoing] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  const freshUndo = useFresh(undo?.name ?? '');
  const steadyUndo = useSteady(top, undo?.name ?? null);
  // できなかった知らせの「もう一度」は、開いている1件のこと。替わったら、下げる（画面を出たあとに出た分は、戻ったときに）。開いた1件が出す知らせは、残す。
  useEffect(() => clearFail(CARD), []);
  useEffect(() => {
    tellOpened(key);
    return () => {
      clearFail(CARD);
      tellOpened(null);
    };
  }, [key]);
  const rest = order.filter((item) => item !== now);
  /** 数を言えるのは、どの種類も読めているときだけ。 */
  const read = sources.every(({ items }) => items !== null);
  const total = sources.reduce((sum, source) => sum + source.total, 0);
  useEffect(() => {
    tellWaiting(read ? total : null);
    return () => tellWaiting(null);
  }, [read, total]);
  /** 読めなかった種類。開いている1件があれば、その下に出す（押すところだったボタンを、動かさない）。確かめがまだなのは、どの種類も同じなので、1度だけ言う。 */
  const first = sources.find(isUnchecked);
  const misses = sources.flatMap((source) => (source.miss === null || (isUnchecked(source) && source !== first) ? [] : [<Unread key={source.what} what={source.what} miss={source.miss} again={source.again} />]));
  const card = useRef<HTMLElement>(null);
  const page = useRef<HTMLDivElement>(null);
  useCatch(page, card); // 替わった1件の動画の操作・並びの行など、焦点のあった操作が消えたとき
  const fresh = useFresh(key);
  const last = useRef(key);
  useLayoutEffect(() => {
    const was = last.current;
    last.current = key;
    if (was !== null && key !== null && was !== key && (card.current?.getBoundingClientRect().top ?? 0) < -HIDDEN) window.scrollTo(0, 0);
  }, [key]);
  const steady = useSteady(card, key === null ? null : `${key}.${now?.seen ?? ''}`); // 上の帯・印・届いた書体で、操作が動いた直後と、置いているあいだに中身が替わった押しは、受けない
  // 次の1件に替わったことは、耳にも伝える（焦点は、同じボタンに残る）。
  const next = now === undefined ? '' : `${now.title}、${now.about}`;
  const before = useRef(next);
  useEffect(() => {
    if (before.current !== '' && next !== before.current) announce(next === '' ? '確認待ちは、もうありません' : `次は、${next}`);
    before.current = next;
  }, [next]);
  useShortcuts();
  const [following] = rest;
  const ahead = useRef(following?.ahead);
  useEffect(() => {
    ahead.current = following?.ahead;
  });
  useEffect(() => ahead.current?.(), [following?.key, following?.at]);
  useEffect(() => {
    for (const { items, more } of sources) if ((items?.filter((item) => !later.includes(item.key)).length ?? 0) <= FEW) more?.();
  });
  /** となりの1件へ。 */
  const step = (by: 1 | -1) => {
    const to = now && order[order.indexOf(now) + by];
    return { 'aria-disabled': busy || to === undefined || undefined, onClick: () => busy || to === undefined || setPicked(to.key) };
  };
  /** 後回しにした分を替えて、開く1件を決める。 */
  const shelve = (next: readonly string[], open: string | undefined) => {
    setLater(next);
    setPicked(open ?? null);
  };
  const openOne = (to: string) => {
    setPicked(to);
    card.current?.focus();
  };
  // ほかの画面から、この申請を、と来た（`?request=`）。並べられたら開いて、住所からは外す。
  const { request } = useHere().query;
  const go = useGo();
  const isSettled = ready && !busy && requests.items !== null;
  const wanted = useRef((_id: string) => {});
  useLayoutEffect(() => {
    wanted.current = (id) => {
      const to = `request.${id}`;
      if (order.some((item) => item.key === to)) openOne(to);
      else notify({ text: 'その申請は、いまの並びに、ありません。もう済んだか、まだ読んでいない続きにあります。' });
      go(addressOf('adminQueue'), { replace: true });
    };
  });
  useEffect(() => {
    if (request !== undefined && isSettled) wanted.current(request);
  }, [request, isSettled]);
  const takeBack = async ({ name, go }: Undo) => {
    setUndoing(true);
    const key = await go();
    setUndoing(false);
    if (key === null) return;
    setDone((was) => (was.undo?.name === name ? { did: null } : was));
    setOpening(key);
    card.current?.focus();
  };
  const held = later.filter((one) => order.some((item) => item.key === one));
  const back = held.at(-1);
  return (
    <div ref={page} className={`${styles.page} ${styles.queue}`}>
      <div ref={top} onClickCapture={steadyUndo} className={styles.top}>
        <h1 className={styles.title}>
          確認待ち{read ? <span className={styles.count}>{total}件</span> : null}
        </h1>
        {undo === undefined ? null : (
          <Button size="s" aria-label={undo.name} pending={undoing} aria-disabled={busy} onClick={({ timeStamp }) => busy || freshUndo(timeStamp) || void takeBack(undo)}>
            {undo.word}
          </Button>
        )}
      </div>
      <section ref={card} data-open="" onClickCapture={steady} tabIndex={-1} aria-label={now?.title ?? '確認待ち'} className={styles.open}>
        {now !== undefined ? (
          <>
            <div className={styles.bar}>
              <p className={styles.kind}>{now.what}</p>
              <Button size="s" tone="quiet" className={styles.step} aria-keyshortcuts="K" {...step(-1)}>
                前<Key of="K" />
              </Button>
              <Button size="s" tone="quiet" className={styles.step} aria-keyshortcuts="J" {...step(1)}>
                次<Key of="J" />
              </Button>
              <Button
                size="s"
                tone="quiet"
                aria-keyshortcuts="H"
                aria-disabled={busy || rest.length === 0 || undefined}
                onClick={({ timeStamp }) => {
                  if (!busy && rest.length > 0 && !fresh(timeStamp)) shelve([...held.filter((one) => one !== now.key), now.key], rest[0]?.key);
                }}
              >
                後回し
                <Key of="H" />
              </Button>
              <Button
                size="s"
                tone="quiet"
                aria-label="後回しを戻す"
                aria-keyshortcuts="U"
                aria-disabled={busy || back === undefined || undefined}
                onClick={({ timeStamp }) => {
                  if (!busy && back !== undefined && !fresh(timeStamp)) shelve(held.slice(0, -1), back);
                }}
              >
                戻す
                <Key of="U" />
              </Button>
            </div>
            {now.open}
          </>
        ) : !sources.every(isCome) && (first === undefined || at !== 'needed') ? (
          <Waiting />
        ) : misses.length > 0 ? (
          misses
        ) : total > 0 ? (
          <Waiting />
        ) : (
          <p className={styles.none}>確認待ちは、ありません</p>
        )}
      </section>
      <p role="status" className={styles.did}>
        {did === null ? null : <>済ませた1件：{did}</>}
      </p>
      {now === undefined ? null : misses}
      {rest.length === 0 ? null : (
        <ul aria-label="このあと" className={styles.rows}>
          {rest.map((item) => (
            <li key={item.key} className={styles.row}>
              <p className={styles.line}>
                <span className={styles.name}>
                  <bdi>{item.title}</bdi>
                </span> <span className={styles.about}>{held.includes(item.key) ? `後回し・${item.about}` : item.about}</span>
              </p>
              <Button
                size="s"
                tone="quiet"
                aria-label={`${item.title}を開く`}
                aria-disabled={busy || undefined}
                onClick={({ timeStamp }) => {
                  if (busy || fresh(timeStamp)) return;
                  openOne(item.key);
                }}
              >
                開く
              </Button>
            </li>
          ))}
        </ul>
      )}
      {total > order.length && order.length > 0 ? <p className={styles.note}>{`古い順に、${order.length}件まで出しています。済ませると、続きが出ます。`}</p> : null}
      {sources.map(({ what, foot }) =>
        foot ? (
          <p key={what} className={styles.row}>
            <span className={`${styles.line} ${styles.about}`}>{foot.said}</span>
            <Button size="s" tone="quiet" aria-label={`${what}を${foot.word}`} aria-disabled={busy || undefined} onClick={({ timeStamp }) => busy || fresh(timeStamp) || openOne(foot.go())}>
              {foot.word}
            </Button>
          </p>
        ) : null,
      )}
      <Invited />
    </div>
  );
}
