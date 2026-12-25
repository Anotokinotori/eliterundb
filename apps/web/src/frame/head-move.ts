// ヘッダーの出入り（UI-DEC-0076。DK-0142）：下へ送ると隠れ、上へ戻すと出る。少しの動きでは、替えない。
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { contentY, leadHeight } from '../navigation/lead.ts';

/** y：いまの位置。turn：最後に向きが変わった所。out：上に留まって、出ているか。 */
export type HeadMove = { y: number; turn: number; out: boolean };

/** 向きが変わってから、これだけ動いたら、替える（隠すほうは、早め）。 */
const SHOW = 14;
const HIDE = 10;
/** ヘッダーの高さ（frame.module.css の .head と同じ）。 */
export const HEAD = 56;

/** 1つ動いたあとの、出入り。max：いちばん下の位置（行き過ぎて跳ね返る分を、動きに数えない）。 */
export function moveHead(before: HeadMove, at: number, max: number): HeadMove {
  const end = Math.max(max, 0);
  const y = Math.min(Math.max(at, 0), end);
  // 中身が短くなって、位置が詰まった分も、本人の動きではない。
  if (before.y > end) return { ...before, y, turn: y };
  if (y === before.y) return before;
  const down = y > before.y;
  const sameWay = before.y === before.turn || down === before.y > before.turn;
  const turn = sameWay ? before.turn : before.y;
  // いちばん上では、ふつうの流れの中にある（留めておくものが無い）。
  const out = y <= 0 ? false : down ? before.out && y - turn < HIDE : before.out || turn - y >= SHOW;
  return { y, turn, out };
}

/**
 * ヘッダーを留めるか。shown：ヘッダーのある枠か。scrolls：ページが流れる組み方か（作業の場所では、いつも出ている）。
 * place：いまの所の印。替わったら、はじめから。
 * 上に留まっている高さを、`--stuck` に書く（ほかの、上に留まる部品が、その下に付く。DK-0120）。出入りのたびに1度だけ替える。
 */
export function useHeadMove(head: RefObject<HTMLElement | null>, { shown, scrolls, place }: { shown: boolean; scrolls: boolean; place: string }): boolean {
  const [out, setOut] = useState(false);
  const move = useRef<HeadMove>({ y: 0, turn: 0, out: false });

  useEffect(() => {
    if (!shown || !scrolls) return;
    const start = () => {
      move.current = { y: contentY(), turn: contentY(), out: false };
      setOut(false);
    };
    start();
    // 戻ったときは、もとの所まで送ってから（spots.ts）、数え始める。
    const first = requestAnimationFrame(start);
    const scrolled = () => {
      move.current = moveHead(move.current, contentY(), document.documentElement.scrollHeight - window.innerHeight - leadHeight());
      setOut(move.current.out);
    };
    // 隠れているヘッダーに、キーで焦点が来たら、すぐ出す。
    const focused = () => {
      if (contentY() <= 0 || !head.current?.contains(document.activeElement)) return;
      move.current = { y: contentY(), turn: contentY(), out: true };
      setOut(true);
    };
    const bar = head.current;
    window.addEventListener('scroll', scrolled, { passive: true });
    bar?.addEventListener('focusin', focused);
    return () => {
      cancelAnimationFrame(first);
      window.removeEventListener('scroll', scrolled);
      bar?.removeEventListener('focusin', focused);
    };
  }, [head, shown, scrolls, place]);

  const stuck = shown && (out || !scrolls);
  useLayoutEffect(() => {
    const { style } = document.documentElement;
    style.setProperty('--stuck', stuck ? `${HEAD}px` : '0px');
    return () => void style.removeProperty('--stuck');
  }, [stuck]);
  // 送って見せる先を、ヘッダーの下から空けておく高さ（base.css）。
  useLayoutEffect(() => {
    if (!shown) return;
    const { style } = document.documentElement;
    style.setProperty('--head', `${HEAD}px`);
    return () => void style.removeProperty('--head');
  }, [shown]);
  return stuck;
}
