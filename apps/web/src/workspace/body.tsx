// 板の中の本文（DK-0200）と、本文が使う口。
import { cut, type RouteStop } from '@eliterundb/domain';
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { MapAreaBox } from '../map/area.ts';
import type { RouteLook } from '../map/map-route.ts';
import { liftDock } from '../frame/dock.tsx';
import { useHere } from '../navigation/here.ts';
import { Link } from '../navigation/link.tsx';
import { restSoon } from '../ui/hand-off.ts';
import { BackIcon } from '../ui/icons.tsx';
import { outer, pressLeg, pressOnMap, rangeOf, type RoutePick, routeThing } from './route-pick.ts';
import type { Thing } from './work.ts';
import { useHalf } from './workspace.tsx';
import styles from './workspace.module.css';

export type WorkBodyProps = {
  /** 本文の名前（英字）。物（`of`）と合わせて、流していた所を、分けて覚える。 */
  name: string;
  /** 出している物の番号。省けば、住所の番号。 */
  of?: string;
  title: ReactNode;
  /** 中身を、1つ上へ。`name`：行き先の本文の名前（「ルートの一覧」）。 */
  back?: { to: string; name: string };
  /** 題の右の、小さな操作。 */
  tools?: ReactNode;
  /** 題の下の、流れない所。 */
  fixed?: ReactNode;
  /** 下の操作：横いっぱいの主な操作1つと、`WorkSubs` の、静かな操作の列。 */
  foot?: ReactNode;
  /** 流れる中身。 */
  children?: ReactNode;
};
/** 画面が描く、板の中身の全部。 */
export function WorkBody(props: WorkBodyProps) {
  const { id } = useHere();
  const of = props.of ?? id ?? '';
  return <Body key={`${props.name} ${of}`} {...props} of={of} />;
}
function Body({ name, of = '', title, back, tools, fixed, foot, children }: WorkBodyProps) {
  const { work, isWide, titleId, lastRef } = useHalf();
  const self = useRef<HTMLHeadingElement>(null);
  const pane = `${work.name}:${name}:${of}`;
  // 本文が替わったら、題へ焦点を置く（別の場所から来たときは、枠が置く）。地図を触っているあいだは、動かさない。
  useLayoutEffect(() => {
    const isSwapped = lastRef.current !== null && lastRef.current !== pane;
    lastRef.current = pane;
    if (isSwapped && !document.activeElement?.closest('[data-map]')) self.current?.focus({ preventScroll: true });
  }, [lastRef, pane]);
  // 次の本文が、まだ無い（束を待っている・届かなかった）あいだは、焦点を、中身の面に預ける。
  // 待つあいだ、前の本文は、隠れるだけで残っている（そのとき、こちらの後片づけだけが動く）。隠れた物から焦点が外れるのは、次のこまのあと。
  useLayoutEffect(() => () => void requestAnimationFrame(() => requestAnimationFrame(() => restSoon())), []);
  return (
    <>
      <div className={styles.top}>
        {back ? <Up {...back} /> : null}
        <div className={styles.line}>
          <h2 ref={self} id={titleId} tabIndex={-1} className={styles.title}>
            {title}
          </h2>
          {tools}
        </div>
      </div>
      {fixed ? <div className={styles.fixed}>{fixed}</div> : null}
      <div data-pane={pane} className={styles.pane}>
        {children}
      </div>
      {foot ? (
        <div ref={isWide ? undefined : liftDock} className={styles.foot}>
          {foot}
        </div>
      ) : null}
    </>
  );
}
/** 主な操作の下の、静かな操作の列（`Button tone="ghost" size="s"`）。 */
export const WorkSubs = ({ children }: { children: ReactNode }) => <div className={styles.subs}>{children}</div>;

/** 中身を1つ上へ。履歴の1つ前が、その本文なら、そこへ戻る（流していた所・選び・地図も、前のまま）。違えば、ふつうのリンクと同じ。 */
function Up({ to, name }: { to: string; name: string }) {
  const { depth, from } = useHere();
  const isBefore = depth > 0 && from !== null && cut(from).path === cut(to).path;
  return (
    <Link to={to} go={(site) => (isBefore ? site.back(to) : site.go(to))} className={styles.up}>
      <BackIcon size="s" />
      {name}
    </Link>
  );
}

/**
 * 出す物を渡し、いまの選びを受け取る。`thing` は、中身が届くまで null（そのあいだ、地図は、前のまま）。
 * `choose` の `by`：地図の上でしたことなら `map`（地図は動かさず、板の行を見せる）。`next`：一緒に中身も直したなら、新しい中身。
 */
export function useThing<P>(thing: Thing<P> | null): { readonly pick: P | null; readonly choose: (pick: P, by?: 'panel' | 'map', next?: Thing<P>) => void } {
  const { work } = useHalf();
  const { key } = useHere();
  const now = useRef(thing);
  useLayoutEffect(() => {
    now.current = thing;
    if (thing) work.renew(thing);
  });
  const [id, version] = [thing?.id, thing?.version];
  useLayoutEffect(() => {
    if (now.current) work.open(key, now.current);
    else work.wait(key);
  }, [work, key, id, version]);
  // 着いたあと（枠が、覚えを写したあと）に、いまの形で書き直す。
  useEffect(() => work.save(), [work, key, id, version]);
  const shown = useSyncExternalStore(work.subscribe, work.shown);
  const choose = useCallback((pick: P, by: 'panel' | 'map' = 'panel', next?: Thing<P>) => work.choose(pick, by, next), [work]);
  if (thing === null) return { pick: null, choose };
  const pick = shown.id === id && shown.version === version ? thing.read(shown.pick) : undefined;
  return { pick: pick === undefined ? thing.start : pick, choose };
}

export type RouteOnMap = { readonly id: string; readonly version: string; readonly stops: readonly RouteStop[]; readonly start?: RoutePick } & Partial<Pick<RouteLook, 'mode' | 'next' | 'others'>>;
/**
 * ルート1つを、地図に出し、地図と板の選びを、1つにする。`route` が null（中身が届いていない・ルートを出さない本文）なら、線を出さない。
 * 返すもの：`pick`・`choose`・`change`（点の列を直した。新しい中身と、選びを、一緒に渡す）・`leg`（一覧の区間を押した。Shift なら、そこまで）・`isTo`（次に押した区間までを選ぶ）。
 * `stops`・`next`・`others` は、中身が同じあいだ、同じ物を渡す（別の物を渡すと、線の形を、全部計算し直す）。
 */
export function useRoute(route: RouteOnMap | null) {
  const { work, side } = useHalf();
  const { pick, choose } = useThing(route && routeThing(route.id, route.version, route.stops, route.start));
  /** 「次に押した区間まで」を立てたルート。別のルートへ移ったら、下りている。 */
  const [toOf, setToOf] = useState<string | null>(null);
  const isTo = route !== null && toOf === route.id;
  const { stops = NO_STOPS, mode = 'look', next = null, others = NO_OTHERS } = route ?? {};
  const range = useMemo(() => pick && rangeOf(pick, stops), [pick, stops]);
  const latest = useRef({ pick, stops, isTo });
  useLayoutEffect(() => {
    latest.current = { pick, stops, isTo };
  });
  // 離れるときに消すのは、塗る前に（あとからだと、次の本文が出した線を、消す）。
  useLayoutEffect(() => () => side?.route.show({ stops: NO_STOPS, range: null, chosen: null, mode: 'look', next: null, others: NO_OTHERS }), [side]);
  useLayoutEffect(() => {
    side?.route.show({ stops, range, chosen: pick?.kind === 'stop' ? pick.at : null, mode, next, others });
  }, [side, stops, range, pick, mode, next, others]);
  useEffect(() => {
    if (!side) return undefined;
    const press = (to: (pick: RoutePick, stops: readonly RouteStop[], isTo: boolean) => RoutePick) => {
      const { pick: now, stops: all, isTo: isOn } = latest.current;
      if (now === null) return;
      setToOf(null);
      work.choose(to(now, all, isOn), 'map');
    };
    const ends = [
      side.route.onPress((hit) => press((now, all, isOn) => pressOnMap(now, hit, all, isOn))),
      side.stage.onPress(({ hit }) => {
        // 直しているあいだの地面は、点を置く所（編集の本文が受ける）。
        if (hit === null && side.route.shown().mode !== 'place') press((now, all) => outer(now, all));
      }),
    ];
    return () => {
      for (const end of ends) end();
    };
  }, [side, work]);
  const leg = (segment: number, isShift = false) => {
    if (pick === null) return;
    setToOf(null);
    choose(pressLeg(pick, segment, stops, isTo || isShift));
  };
  /** `by`：地図の上で直したなら `map`。離した所のまま、地図は動かない。 */
  const change = ({ version, stops: all }: Pick<RouteOnMap, 'version' | 'stops'>, to: RoutePick, by: 'panel' | 'map') => {
    if (route) choose(to, by, routeThing(route.id, version, all));
  };
  return { pick, choose, change, leg, isTo, setTo: (is: boolean) => setToOf(is && route ? route.id : null) };
}
const NO_STOPS: readonly RouteStop[] = [];
const NO_OTHERS: readonly (readonly RouteStop[])[] = [];

/**
 * 選んだ行に付ける ref。地図で選んだら、その行が見える所まで、板が流れる。いくつも選んだら、はじめの行だけに true を渡す。
 * 本文を開いたときも（戻ったときは、このあと、流していた所に戻る）。
 */
export function useChosenRow<E extends HTMLElement>(isChosen: boolean): RefObject<E | null> {
  const { work } = useHalf();
  const self = useRef<E>(null);
  const isFirst = useRef(true);
  const shown = useSyncExternalStore(work.subscribe, work.shown); // 同じ行のまま、地図で直したときも、見せる
  useLayoutEffect(() => {
    const isOpening = isFirst.current;
    isFirst.current = false;
    const [row, pane] = [self.current, self.current?.closest('[data-pane]')];
    if (!isChosen || !row || !pane || (!isOpening && shown.by === 'panel')) return;
    const [at, box] = [row.getBoundingClientRect(), pane.getBoundingClientRect()];
    const [over, under] = [at.top - box.top - 8, at.bottom - box.bottom + 8];
    // 板より高い行と、たたんだ板では、頭をそろえる。
    const by = over < 0 || at.height > box.height - 16 ? over : Math.max(0, under);
    if (by !== 0) pane.scrollBy({ top: by, behavior: isOpening || matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
  }, [isChosen, shown]);
  return self;
}

/**
 * 地図の上で、範囲を囲む（DK-0201）。範囲は、選びとは別の値で、使う画面が持つ。
 * 返すもの：`draw`：囲み始める（囲む地図が無いあいだ〔まだ届かない・止めている〕は、null）。囲み終わると `onArea` を呼ぶ。やめたら、呼ばない。
 */
export function useArea(area: MapAreaBox | null, onArea: (area: MapAreaBox) => void): { readonly draw: (() => void) | null } {
  const { side, open, setOpen, isWide } = useHalf();
  const hasMap = useSyncExternalStore(side?.stage.subscribe ?? NEVER, () => (side?.stage.shown().map ?? null) !== null);
  const told = useRef(onArea);
  const before = useRef(open);
  useLayoutEffect(() => {
    told.current = onArea;
  });
  useLayoutEffect(() => {
    if (!side) return undefined;
    const end = side.area.onDone((done) => {
      side.area.show({ isDrawing: false });
      setOpen(before.current);
      if (done) told.current(done);
    });
    return () => {
      end();
      if (side.area.shown().isDrawing) setOpen(before.current);
      side.area.show({ area: null, isDrawing: false });
    };
  }, [side, setOpen]);
  useLayoutEffect(() => side?.area.show({ area }), [side, area]);
  // 囲んでいるあいだに、地図が無くなったら、やめる。
  useEffect(() => {
    if (!hasMap && side?.area.shown().isDrawing) side.area.stop();
  }, [side, hasMap]);
  if (!side || !hasMap) return { draw: null };
  return {
    draw: () => {
      before.current = open;
      if (!isWide) setOpen('low'); // 囲む所を、広く見せる
      side.area.show({ isDrawing: true });
    },
  };
}
const NEVER = () => () => {};
