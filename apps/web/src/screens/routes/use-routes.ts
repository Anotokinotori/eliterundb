// ルートの画面が、端末の保存から読むもの。どれも、変わるたびに読み直す（ほかのタブ・同期で届いた分も）。
import { addressOf, cut, type Route, type RouteId, type RouteVersion } from '@eliterundb/domain';
import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import { type BeatenRoute, type LostDraft, type Missing, type Ran, readBeaten, readByNumber, readLost, readMissing, readRan, readRoutes, readState, type RouteState, type RouteView } from '../../routes/route-drafts.ts';
import type { MapShown } from '../../map/stage.ts';
import { useHere, useSite } from '../../navigation/here.ts';
import type { Records } from '../../store/records.ts';
import type { SyncStatus } from '../../sync/runner.ts';
import { isKeyed, useFresh } from '../../ui/fresh.ts';
import { restSoon } from '../../ui/hand-off.ts';
import { useHalf, useSide } from '../../workspace/workspace.tsx';

/** 端末の保存を、読めない。 */
export const UNREADABLE = 'unreadable';
type Unreadable = typeof UNREADABLE;

export function useRoutes() {
  const { records } = useDevice();
  return useLive<Awaited<ReturnType<typeof readRoutes>> | Unreadable>(
    useCallback(() => readRoutes(records), [records]),
    UNREADABLE,
  );
}

/** 住所の番号の、ルート1つ。無ければ null。 */
export function useOwnRoute(own: string) {
  const { records } = useDevice();
  return useLive<RouteView | null | Unreadable>(
    useMemo(() => steady(records, own), [records, own]),
    UNREADABLE,
  );
}
/** 版が同じあいだは、同じ物を渡す（版の中身は、変わらない。別の物を渡すと、地図が、線の形を全部計算し直す）。 */
function steady(records: Records, own: string) {
  let last: RouteVersion | null = null;
  return async () => {
    const view = await readByNumber(records, own);
    if (view?.version && view.version.id === last?.id) return { ...view, version: last };
    last = view?.version ?? null;
    return view;
  };
}

const NOT_MISSING: Missing = { gone: null, waiting: false, linked: false };
/** ルートが、無い訳。own が null なら、一覧が空の訳。 */
export function useMissing(own: string | null): Missing | undefined {
  const { records } = useDevice();
  return useLive(
    useCallback(() => readMissing(records, own), [records, own]),
    NOT_MISSING,
  );
}

export const NO_LOST: readonly LostDraft[] = [];
/** 負けた分。route が null なら、もとの無いもの。読めるまでは、undefined。 */
export function useLost(route: RouteId | null): readonly LostDraft[] | undefined {
  const { records } = useDevice();
  const read = useCallback(() => readLost(records, route), [records, route]);
  return useLive<readonly LostDraft[]>(read, NO_LOST);
}

export const NO_BEATEN: readonly BeatenRoute[] = [];
/** この端末で変えたのに、ほかの端末で消されていたルート。読めるまでは、undefined。 */
export function useBeaten(): readonly BeatenRoute[] | undefined {
  const { records } = useDevice();
  const read = useCallback(() => readBeaten(records), [records]);
  return useLive<readonly BeatenRoute[]>(read, NO_BEATEN);
}

const NO_BESIDE: RouteState & { readonly ran: Ran | null } = { unsent: false, missed: null, ran: null };
/** 走った記録と、届いたか。 */
export function useBeside(route: Route | null) {
  const { records } = useDevice();
  const { id, name, currentVersion } = route ?? {};
  const read = useCallback(async () => {
    if (id === undefined || name === undefined || currentVersion === undefined) return NO_BESIDE;
    const [state, ran] = await Promise.all([readState(records, { id, name, currentVersion }), readRan(records, { id, currentVersion })]);
    return { ...state, ran };
  }, [records, id, name, currentVersion]);
  return useLive(read, NO_BESIDE) ?? NO_BESIDE;
}

export type Stuck = Extract<SyncStatus, { why: unknown }>['why'];
/** 同期が、つながらない・止まっている訳（待てば済む数秒は、数えない）。進んでいれば null。 */
export function useStuck(): Stuck | null {
  const { sync } = useDevice();
  const watch = useCallback((tell: () => void) => sync.subscribe(tell), [sync]);
  const now = useSyncExternalStore(watch, () => {
    const { link, sync: now } = sync.status();
    if (link !== 'on') return null;
    return now.state === 'retrying' || now.state === 'blocked' ? now.why : now.state === 'syncing' ? now.state : null;
  });
  // やり直しているあいだは、前のまま：やり直しのたびに、知らせが消えて出ると、下の操作が動く。
  const [kept, setKept] = useState<Stuck | null>(null);
  const stuck = now === 'syncing' ? kept : now;
  if (stuck !== kept) setKept(stuck);
  return stuck;
}

/**
 * what が替わって、中の操作が、出たばかりか、動いたばかりのあいだ、指とマウスの押しを止める。触れてから離すまでに替わったら、どれだけ長く置いていても止める。返すもの：入れ物の onClickCapture。
 * キーで押した分は、場所によらないので、通す。what が null なら、まだ何も出していない（次に出したものは、数えない）。
 */
export function useCalm(what: string | null) {
  const isFresh = useFresh(what);
  /** 触れたときの what。触れた知らせの無い押し（読み上げの道具など）では、null。 */
  const held = useRef<{ what: string | null } | null>(null);
  useLayoutEffect(() => {
    const down = () => void (held.current = { what });
    const cancel = () => void (held.current = null);
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointercancel', cancel, true);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointercancel', cancel, true);
    };
  }, [what]);
  return (event: MouseEvent) => {
    if (isKeyed(event)) return;
    const from = held.current;
    held.current = null;
    if (!isFresh(event.timeStamp) && (from === null || from.what === what)) return;
    event.preventDefault();
    event.stopPropagation();
  };
}

/** まだ、この画面にいるか。待つあいだに、ほかへ移っていたら、あとから動かさない。 */
export function useStay(): () => boolean {
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => void (isHere.current = false);
  }, []);
  return useCallback(() => isHere.current, []);
}

/** ほかのタブ・同期で替わって、焦点のあった物が消えたら、題に置く。 */
export function useKeptFocus(): void {
  const { titleId } = useHalf();
  const last = useRef<Element | null>(null);
  useEffect(() => {
    const see = () => void (last.current = document.activeElement);
    see();
    document.addEventListener('focusin', see);
    return () => document.removeEventListener('focusin', see);
  }, []);
  useLayoutEffect(() => {
    if (last.current === null || last.current.isConnected) return;
    last.current = null;
    // 近くの物に渡す所（useHandOff。2こま後）に、先を譲る。
    const then = (count: number, act: () => void) => void requestAnimationFrame(() => (count > 1 ? then(count - 1, act) : act()));
    then(3, () => restSoon(() => document.getElementById(titleId)));
  });
}

/** 地図の一覧（名前を引く）。届くまで、空。 */
export function useMaps(): MapShown['maps'] {
  const side = useSide();
  return useSyncExternalStore(side?.stage.subscribe ?? NEVER, () => side?.stage.shown().maps ?? NO_MAPS);
}
const NO_MAPS: MapShown['maps'] = [];
const NEVER = () => () => {};

export const LIST = { to: addressOf('huntRoutes'), name: 'ルートの一覧' };
/** 一覧（か、`to`）へ戻る。履歴の1つ前がそこなら、そこへ（流していた所も、前のまま）。違えば、無くなった物の住所を、履歴に残さない。 */
export function useLeave() {
  const site = useSite();
  const { depth, from } = useHere();
  const isHere = useStay();
  return (to: string = LIST.to) => {
    if (!isHere()) return;
    if (depth > 0 && from !== null && cut(from).path === cut(to).path) site.back(to);
    else site.go(to, { replace: true });
  };
}
