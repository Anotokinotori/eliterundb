// 重ねて開く入れ物（DK-0150）を、住所から出す。出る所・大きさ・後ろを押したときのことは、住所の表（packages/domain の SHEETS）。
import { type Sheet, SHEETS } from '@eliterundb/domain';
import { Component, createContext, createElement, type ReactNode, Suspense, use, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { SheetLevel, useGivenName, useSite } from '../navigation/here.ts';
import { SheetContext } from '../navigation/sheet.tsx';
import { paneOf } from '../navigation/site.tsx';
import { BottomSheet } from '../ui/bottom-sheet.tsx';
import { Drawer, DrawerLayer } from '../ui/drawer.tsx';
import { announce } from '../ui/notice-list.ts';
import { Failed, Waiting } from './says.tsx';

const NO_SHEETS: readonly Sheet[] = [];
/** 開いている入れ物（下から）。下の入れ物が閉じていくあいだも、上に届くように、渡さずに、ここから読む。 */
const Open = createContext(NO_SHEETS);

type Side = 'right' | 'bottom';
/** level：下から何枚目か。under：すぐ下の入れ物の、出る所。 */
type Place = { level: 1 | 2; under: Side | null };

export function Sheets({ sheets }: { sheets: readonly Sheet[] }) {
  return (
    <Open value={sheets}>
      <Shell side="right" level={1} under={null} />
      <Shell side="bottom" level={1} under={null} />
    </Open>
  );
}

/** 入れ物1つ。閉じていくあいだも動きが続くように、いつも置いておく。 */
function Shell({ side, level, under }: Place & { side: Side }) {
  const site = useSite();
  const top = useContext(Open)[level - 1];
  const row = top && SHEETS[top.name]?.side === side ? SHEETS[top.name] : undefined;
  const sheet = row ? top : undefined;
  // 大きさと、後ろの幕は、閉じていくあいだも、開いていたときのまま。
  const [last, setLast] = useState(row);
  if (row && row !== last) setLast(row);

  const name = useGivenName(level);
  const title = name ?? row?.title ?? '';
  const contentKey = sheet ? `${sheet.name}.${sheet.id ?? ''}` : '';
  useSwapped(contentKey, title);

  const [at, setAt] = useState<HTMLElement | null>(null);
  const [feet, setFeet] = useState(0);
  const claim = useCallback(() => {
    setFeet((n) => n + 1);
    return () => setFeet((n) => n - 1);
  }, []);
  const shown = useMemo(() => (sheet ? { sheet, level, foot: { at, claim } } : null), [sheet, level, at, claim]);

  const props = {
    open: sheet !== undefined,
    onClose: () => site.close(level),
    title,
    contentKey,
    pane: paneOf(sheet ?? { name: '', id: null }),
    focusAfter: () => site.focusAfter(level),
    foot: feet > 0 ? <div ref={setAt} className="contents" /> : null,
    children: sheet ? (
      <SheetLevel value={level}>
        <SheetContext value={shown}>
          <Content name={sheet.name} />
          {level === 1 ? (
            <>
              <Shell side="right" level={2} under={side} />
              <Shell side="bottom" level={2} under={side} />
            </>
          ) : null}
        </SheetContext>
      </SheetLevel>
    ) : null,
  };
  const behind = last?.behind ?? 'close';
  if (side === 'bottom') return <BottomSheet {...props} behind={behind === 'swap' ? 'close' : behind} />;
  if (under === 'right') return <DrawerLayer {...props} />;
  return <Drawer {...props} size={last?.size ?? 'm'} behind={behind} />;
}

/** 開いたまま、中身が別の物に替わったら、その見出しを読み上げる（焦点は、押した候補に残っているので、替わったことが伝わらない）。 */
function useSwapped(contentKey: string, title: string) {
  const told = useRef('');
  useEffect(() => {
    if (told.current === '' || contentKey === '') {
      told.current = contentKey; // 開いたときは、入れ物の見出しが、読まれる
      return;
    }
    if (told.current === contentKey) return;
    // 名前は、中身が届いてから決まる。
    const timer = setTimeout(() => {
      told.current = contentKey;
      announce(title);
    }, 200);
    return () => clearTimeout(timer);
  }, [contentKey, title]);
}

/** 中身。届くまで・届かないとき・描けないときのことは、入れ物の中だけで伝える。 */
function Content({ name }: { name: string }) {
  const { sheetAgain, Inside } = useSite();
  return (
    <Caught again={() => sheetAgain(name)}>
      <Suspense fallback={<Waiting />}>
        <Inside>
          <Loaded name={name} />
        </Inside>
      </Suspense>
    </Caught>
  );
}
function Loaded({ name }: { name: string }) {
  const part = useSite().sheet(name);
  return createElement(part instanceof Promise ? use(part) : part);
}

/** 中の束が届かない・描けないときに、訳と「もう一度」を出す。 */
export class Caught extends Component<{ again: () => Promise<void>; children: ReactNode }, { fell: { error: unknown } | null }> {
  override state: { fell: { error: unknown } | null } = { fell: null };
  static getDerivedStateFromError(error: unknown) {
    return { fell: { error } };
  }
  readonly #again = async () => {
    await this.props.again();
    this.setState({ fell: null });
  };
  override render() {
    return this.state.fell ? <Failed error={this.state.fell.error} again={this.#again} /> : this.props.children;
  }
}
