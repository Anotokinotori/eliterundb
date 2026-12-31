// アカウントの画面の、同期の節（DATA-DEC-0004・0012・0013・AUTH-DEC-0008。DK-0186）。
// 言葉は sync-says.ts が決め、ここは、読む・押したことを送る・焦点を渡す。
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSession, useStatus } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import type { Entered } from '../../app/status.ts';
import type { Device } from '../../sync/assemble.ts';
import type { Trouble } from '../../sync/device-sync.ts';
import { cx } from '../../ui/cx.ts';
import { announce, clearFail } from '../../ui/notice-list.ts';
import { Act } from '../../ui/act.tsx';
import { Devices } from './devices.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { PhoneGuide } from './phone-guide.tsx';
import styles from './sync.module.css';
import { type Kept, sameDay, type SyncAct, type SyncSays, syncSays } from './sync-says.ts';
import { traitsOf, traitWords } from './traits.ts';
import { isAble, isTrouble, useTrouble } from './trouble.ts';

const HOLD: SyncSays = { says: '同期しています', more: ' ', act: null };

/** erase：この端末のデータを消す窓を開く。 */
export function SyncPart({ session, erase }: { session: Entered; erase: () => void }) {
  const { sync, records } = useDevice();
  const { storage } = useStatus();
  const { askSession } = useSession();
  const { stopped, staying, fail } = useTrouble(session);
  const { status, listed, now } = useSyncExternalStore(
    useCallback(
      (tell) => {
        const stop = sync.subscribe(tell);
        const timer = setInterval(tell, 60_000); // 日が替わったか
        return () => (clearInterval(timer), stop());
      },
      [sync],
    ),
    useMemo(() => statusOf(sync, session.id), [sync, session.id]),
  );
  useEffect(() => sync.wake(), [sync]);
  const [traits] = useState(() => traitsOf(navigator));

  const able = isAble(session) && storage === null;
  const mine = status.account === null || status.account === session.id;
  const on = mine && status.link === 'on';
  const running = status.sync.state;
  const [doing, setDoing] = useState<SyncAct | 'leave' | null>(null);
  // やりとりの途中と、外す答えを待って止めているあいだは、その前の様子のまま（試し直すたびに、文が替わって、戻らないように）。
  const [before, setBefore] = useState(status);
  if (before !== status && (before.link !== status.link || (running !== 'syncing' && !(running === 'stopped' && doing === 'leave')))) setBefore(status);
  const trying = running === 'syncing' && (before.sync.state === 'retrying' || before.sync.state === 'blocked');

  const saved = useKept(records, on && running !== 'syncing' && running !== 'retrying');
  // 読めるまで（undefined）は、何も言わない。つなぎの覚え（sync の様子）は、これより先に読み終わっている。
  const kept = storage === null ? saved?.kept : null;

  // 別のアカウントの物だと言う前に、ログインの今を、聞き直す。
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    if (!mine) void askSession().finally(() => setAsked(status.account));
  }, [mine, status.account, askSession]);

  // サーバーの一覧を読むのは、外れたとき・本人が開いたときと、画面へ戻ったときに、見せている物が、一覧で決まるときだけ（DK-0194）。
  const [listing, setListing] = useState(false);
  /** 本人が開いて、読めなかった訳。 */
  const [unread, setUnread] = useState<Trouble | null>(null);
  const read = useCallback(async () => {
    const got = await sync.devices(session.id);
    if (got.type === 'listed') setUnread(null);
    return got.type === 'listed' ? null : got;
  }, [sync, session.id]);
  const cut = able && mine && status.link === 'cut';
  useEffect(() => {
    if (cut) void sync.devices(session.id).then((got) => got.type === 'listed' && setUnread(null));
  }, [cut, sync, session.id]);
  useBack(able && (cut || listing || Boolean(listed.erasing)) ? read : null);

  const next =
    kept !== undefined && (mine || asked === status.account)
      ? syncSays({ session, status: { ...status, sync: before.sync }, trying, kept, listed, stopped, device: traits.kind, now })
      : null;
  const [shown, setShown] = useState<SyncSays | null>(null);
  if (next !== null && JSON.stringify(next) !== JSON.stringify(shown)) setShown(next);
  const { says, more, act } = shown ?? HOLD;

  const fresh = useFresh(shown && `${status.link} ${act?.does}`);
  /** 押したときの文。試し直しても、同じ文のままなら、読み上げにだけ伝える。 */
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (trying || running === 'syncing') return;
    if (tried.current === says) announce(says);
    tried.current = null;
  }, [trying, running, says]);

  const connect = async (done?: string) => {
    const still = staying(() => sync.status().link !== 'on');
    const got = await sync.connect(session.id, traits);
    if (got.type === 'full') setListing(true);
    else if (got.type === 'erasing') await read(); // いつ消えるか
    else if (isTrouble(got)) fail('つなげませんでした', got, still, done); // 別のアカウントの物なら、つなぎの様子が、そう言う
  };
  const DO: Readonly<Record<SyncAct | 'leave', () => Promise<void>>> = {
    connect: () => connect(),
    keep: async () => {
      const still = staying(() => sync.status().link !== 'on', () => sync.seen(session.id).erasing !== false);
      const got = await sync.keepCopy(session.id);
      if (got.type !== 'kept') return fail('取り消せませんでした', got, still);
      await connect(got.was ? '予約は、取り消しました。' : '予約は、もうありませんでした。');
    },
    retry: async () => {
      tried.current = says;
      announce('もう一度、試しています');
      sync.retry();
    },
    reload: async () => location.reload(),
    erase: async () => erase(),
    leave: async () => {
      const still = staying(() => sync.status().link === 'on');
      const got = await sync.disconnect();
      if (got.type !== 'unlinked') fail('外せませんでした', got, still);
    },
  };
  const press = (what: SyncAct | 'leave', at: number) => {
    if (fresh(at)) return;
    clearFail('sync', 'switched');
    setDoing(what);
    void DO[what]().finally(() => setDoing(null));
  };

  return (
    <div className={cx(shown === null && 'invisible')}>
      <div data-here="" tabIndex={-1} className={styles.here}>
        <div data-says="" tabIndex={-1} className={styles.row}>
          <div className={styles.text}>
            <p role="status" className={styles.says}>
              {says}
            </p>
            {more === null ? null : <p className={styles.more}>{more}</p>}
          </div>
          {act === null ? null : (
            <Act
              key={act.does}
              within="[data-says]"
              tone={act.does === 'connect' && status.link === 'none' ? 'main' : 'line'}
              pending={doing === act.does}
              aria-disabled={trying}
              className={cx(trying && styles.off)}
              onClick={({ timeStamp }) => trying || press(act.does, timeStamp)}
            >
              {act.label}
            </Act>
          )}
        </div>
        {able && on ? (
          <div className={styles.row}>
            <p className={styles.text}>
              <span className={styles.name}>この端末</span> <span className={styles.what}>{traitWords(traits)}</span>
            </p>
            <Act within="[data-here]" tone="ghost" size="s" aria-label="この端末を外す" pending={doing === 'leave'} onClick={({ timeStamp }) => press('leave', timeStamp)}>
              外す
            </Act>
          </div>
        ) : null}
      </div>
      {able && mine && traits.kind === 'pc' ? <PhoneGuide linked={on} /> : null}
      {able ? <Devices account={session.id} open={listing} setOpen={setListing} rows={listed.devices} read={read} unread={unread} setUnread={setUnread} fail={fail} /> : null}
    </div>
  );
}

/** 同期の様子と、サーバーの一覧の分かっていることと、それに替わった時刻（日が替わったら、いまの時刻：「15:40」が、きのうの時刻にならないように）。 */
function statusOf(sync: Device['sync'], account: string) {
  const look = () => ({ status: sync.status(), listed: sync.seen(account), now: Date.now() });
  let last = look();
  return () => (last.status === sync.status() && last.listed === sync.seen(account) && sameDay(last.now, Date.now()) ? last : (last = look()));
}

/** 画面へ戻った・つながったときに、act をする（null なら、しない）。続けて出入りしても、REST のあいだは、1度。 */
const REST = 60_000;
function useBack(act: (() => unknown) | null) {
  const last = useRef(-Infinity);
  useEffect(() => {
    if (act === null) return;
    const back = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last.current < REST) return;
      last.current = Date.now();
      act();
    };
    document.addEventListener('visibilitychange', back);
    window.addEventListener('online', back);
    return () => {
      document.removeEventListener('visibilitychange', back);
      window.removeEventListener('online', back);
    };
  }, [act]);
}

/** 端末の保存にある、同期の今。deep：届いていない物の中身も読む（回っているあいだは、前に読んだ分のまま）。 */
function useKept(records: Device['records'], deep: boolean) {
  const got = useLive(
    useCallback(() => records.syncing(deep), [records, deep]),
    null,
  );
  const [held, setHeld] = useState<{ readonly got: typeof got; readonly kept: Kept | null }>();
  if (got !== undefined && held?.got !== got) {
    const { over, rejected, heavy } = got?.lists ?? held?.kept ?? { over: [], rejected: [], heavy: [] };
    setHeld({ got, kept: got && { unsent: got.unsent, syncedAt: got.syncedAt, over, rejected, heavy } });
  }
  return held;
}
