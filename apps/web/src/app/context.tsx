// サイトの今を、枠と画面から読む口（DK-0140）。
import type { PageKey } from '@eliterundb/domain';
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ApiClient } from '../api/client.ts';
import type { Entrance } from './entrance.ts';
import type { Firsts } from './firsts.ts';
import { tellLogin } from './gate.ts';
import { STILL_HERE } from './login.ts';
import type { News } from './news.ts';
import type { PageFeatures, SiteStatus, Status } from './status.ts';

export type AppParts = {
  status: SiteStatus;
  /** ログインを始める。wanted：答えを待つあいだに、やめていないか。key：入口の鍵（申請するとき）。返すもの：Discord へ移り始めたか。 */
  signIn: (wanted: () => boolean, key?: string) => Promise<boolean>;
  entrance: Entrance;
  /** 断られたら、サイトの今を聞き直す窓口。 */
  client: ApiClient;
  /** その画面が、もう作られているか。 */
  made: (page: PageKey) => boolean;
  firsts: Firsts;
  features: PageFeatures;
  news: News;
};
export const AppContext = createContext<AppParts | null>(null);
function useParts() {
  const parts = useContext(AppContext);
  if (!parts) throw new Error('サイトの今は、App の中で使います。');
  return parts;
}

/** サイトの今（ログイン・止めている物・混んでいるか・端末の保存）。 */
export function useStatus(): Status {
  const { status } = useParts();
  return useSyncExternalStore(status.subscribe, status.shown);
}
/** ログインとサイトの今のことで、枠と画面が、することの口。signOut が返すもの：できたか。naming：名前を決める・変える前に呼ぶ（status.ts）。changed：退会を取り消したなど、ログインの答えが替わることのあとに、呼ぶ。withdrew：退会の予約が置けたあとに、呼ぶ。unsure：置けたか分からないときの、知らせの still。 */
export function useSession() {
  const { status } = useParts();
  // 描き直しても、同じ関数のまま：useEffect の依存に入れた所が、描くたびに聞き直さないように。
  const does = useMemo(() => ({ askSession: () => status.askSession(), askHealth: () => status.askHealth(), signOut: () => status.signOut(), changed: status.changed, naming: status.naming, stays: status.stays, withdrew: status.withdrew, stillIn: status.stillIn, unsure: status.unsure }), [status]);
  return { session: useStatus().session, ...does };
}
/** 入口の今（枠と、入口の画面が使う。DK-0172）。 */
export function useEntrance() {
  const { entrance } = useParts();
  return { ...useSyncExternalStore(entrance.subscribe, entrance.shown), entrance };
}
/** 端末の側の束を待たずに、API を呼ぶ窓口（入口の画面が使う）。 */
export const useClient = () => useParts().client;

/** まるごと、1つの機能のものである画面の表（枠が使う）。 */
export const usePageFeatures = () => useParts().features;

/** 本人への知らせ。fresh：まだ見ていない物があるか。entry：見せる所（まだ無ければ null）。read：見せた画面が、見せた並びを渡して呼ぶ。 */
export function useNews() {
  const { news } = useParts();
  return { fresh: useSyncExternalStore(news.subscribe, news.fresh), entry: news.entry, read: news.read };
}

/** 画面が、もう作られているかを見る口（まだ無い画面への入口を、出さないため）。 */
export const useMade = () => useParts().made;

/** ログインの要ることを、押したとき：`if (needLogin('記録の申請')) …`。入っていなければ、その場で案内を出して、false を返す。
 *  まだ分からないあいだは、通す（サーバーに断られたら、tellLogin）。リンクなら、onClick で、false のときに preventDefault() する。 */
export function useNeedLogin() {
  const { status } = useParts();
  return (what: string): boolean => {
    if (status.shown().session.state !== 'out') return true;
    tellLogin(what);
    return false;
  };
}

/** まだ開いていない入口（fresh）と、いま出している吹き出し（note。DK-0164）。 */
export function useFirsts() {
  const { firsts } = useParts();
  return { ...useSyncExternalStore(firsts.subscribe, firsts.shown), close: firsts.close };
}
/** 画面を開いたことを、伝える（device.tsx の Inside だけが呼ぶ）。 */
export function useFirstArrival(page: PageKey | undefined) {
  const { firsts } = useParts();
  useLayoutEffect(() => {
    if (page) firsts.arrive(page);
  }, [firsts, page]);
}

/** 住所の画面が替わったことを、伝える（枠だけが呼ぶ）。 */
export function useFirstMove(page: PageKey | null) {
  const { firsts } = useParts();
  useLayoutEffect(() => firsts.moved(page), [firsts, page]);
}

/**
 * ログインを始める。leaving：始める答えを待っているか、Discord へ移っている途中（続けて押させない）。
 * place：押した所が出ているあいだは、替わらない値。答えを待つあいだに、これが替わるか、押した所ごと外れたら（閉じた・画面を移った）、やめたとみて、出かけない。
 */
export function useSignIn(place: unknown) {
  const parts = useParts();
  const [at, setAt] = useState<'here' | 'asking' | 'gone'>('here');
  /** いちばん後に押した回。 */
  const turn = useRef(0);
  useLayoutEffect(
    () => () => {
      turn.current += 1;
      setAt('here');
    },
    [place],
  );
  useEffect(() => {
    if (at !== 'gone') return;
    const back = () => setAt('here');
    // 移りかけて、ブラウザの戻るで戻ると、このページが、そのまま生き返ることがある。
    window.addEventListener('pageshow', back);
    const timer = setTimeout(back, STILL_HERE);
    return () => {
      window.removeEventListener('pageshow', back);
      clearTimeout(timer);
    };
  }, [at]);
  return {
    leaving: at !== 'here',
    start: async (key?: string) => {
      const mine = (turn.current += 1);
      const wanted = () => turn.current === mine;
      setAt('asking'); // 答えを待つ限りは、向こうが持つ
      const gone = await parts.signIn(wanted, key);
      if (wanted()) setAt(gone ? 'gone' : 'here');
    },
  };
}
