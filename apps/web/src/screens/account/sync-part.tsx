// アカウントの画面の、同期の節（DATA-DEC-0004・0012・0013・AUTH-DEC-0008。DK-0186）。
// 言葉は sync-says.ts が決め、ここは、読む・押したことを送る・焦点を渡す。
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useSession, useStatus } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import { lostLogin } from '../../app/login.ts';
import type { Entered } from '../../app/status.ts';
import { backWord } from '../../frame/band-words.ts';
import type { Device } from '../../sync/assemble.ts';
import type { Connected, Trouble } from '../../sync/device-sync.ts';
import { Button, type ButtonProps } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { useHandOff } from '../../ui/hand-off.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { Devices } from './devices.tsx';
import { useFresh } from './fresh.ts';
import { PhoneGuide } from './phone-guide.tsx';
import styles from './sync.module.css';
import { type Found, type Kept, sameDay, type SyncAct, type SyncSays, syncSays } from './sync-says.ts';
import { traitsOf, traitWords } from './traits.ts';

const HOLD: SyncSays = { says: '同期しています', more: ' ', act: null };

/** このアカウントで、同期の道が通るか。 */
const isAble = ({ withdrawing, suspended }: Entered) => withdrawing === null && !suspended;

export function SyncPart({ session }: { session: Entered }) {
  const { sync, records } = useDevice();
  const { storage, halted, features, busy } = useStatus();
  const { askSession, changed, stays } = useSession();
  const { status, now } = useSyncExternalStore(
    useCallback(
      (tell) => {
        const stop = sync.subscribe(tell);
        const timer = setInterval(tell, 60_000); // 日が替わったか
        return () => (clearInterval(timer), stop());
      },
      [sync],
    ),
    useMemo(() => statusOf(sync), [sync]),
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

  const read = useKept(records, on && running !== 'syncing' && running !== 'retrying');
  // 読めるまで（undefined）は、何も言わない。つなぎの覚え（sync の様子）は、これより先に読み終わっている。
  const kept = storage === null ? read?.kept : null;

  // 別のアカウントの物だと言う前に、ログインの今を、聞き直す。
  const [asked, setAsked] = useState<string | null>(null);
  useEffect(() => {
    if (!mine) void askSession().finally(() => setAsked(status.account));
  }, [mine, status.account, askSession]);

  /** つないでいないときに分かったこと。つながったら、もう使わない。 */
  const [found, setFound] = useState<Found | null>(null);
  if (status.link === 'on' && found !== null) setFound(null);
  const cut = mine && status.link === 'cut';
  useEffect(() => {
    if (!cut) return;
    let here = true;
    void sync.devices(session.id).then((got) => {
      if (here && got.type === 'listed') setFound(got.erasing ?? (got.devices.length === 0 ? 'empty' : null));
    });
    return () => void (here = false);
  }, [cut, sync, session.id]);

  const stopped = halted !== null || features.includes('sync');
  const next =
    kept !== undefined && (mine || asked === status.account)
      ? syncSays({ session, status: { ...status, sync: before.sync }, trying, kept, found, stopped, device: traits.kind, now })
      : null;
  const [shown, setShown] = useState<SyncSays | null>(null);
  if (next !== null && JSON.stringify(next) !== JSON.stringify(shown)) setShown(next);
  const { says, more, act } = shown ?? HOLD;

  const [listing, setListing] = useState(false);
  const fresh = useFresh(shown && `${status.link} ${act?.does}`);
  /** 押したときの文。試し直しても、同じ文のままなら、読み上げにだけ伝える。 */
  const tried = useRef<string | null>(null);
  useEffect(() => {
    if (trying || running === 'syncing') return;
    if (tried.current === says) announce(says);
    tried.current = null;
  }, [trying, running, says]);

  /** 押したときのまま（人と、道が通るか）で、is のままか。 */
  const staying = (...is: (() => boolean)[]) => stays((now) => isAble(now) === isAble(session), ...is);
  /** still：まだ当たるか。done：断られる前に、済んだこと。 */
  const fail = (what: string, { type }: Trouble, still: () => boolean, done = ''): void => {
    const lost = lostLogin(type === 'switched' ? 'other-account' : type); // いまの人は、断りを聞いた所（app/status.ts）が聞き直す
    if (lost !== null) {
      notify({ tone: 'fail', key: 'switched', text: `${done}${lost}${done === '' ? '何も変えて' : 'つないで'}いません。` });
      return;
    }
    const why = {
      offline: 'つながりません。もう一度、押してください。',
      busy: stopped ? 'メンテナンス中です。' : busy?.parts.includes('sync') ? `${backWord(busy, busy.at)}に戻ります。` : 'いま混んでいます。少し待って、もう一度、押してください。',
      failed: 'ページを読み込み直して、もう一度、押してください。',
    };
    notify({ tone: 'fail', key: 'sync', still, text: `${done}${what}。${type in why ? why[type as keyof typeof why] : 'もう一度、押してください。'}` });
  };
  const connect = async (done?: string) => {
    const still = staying(() => sync.status().link !== 'on');
    const got = await sync.connect(session.id, traits);
    if (got.type === 'full') {
      setFound('full');
      setListing(true);
    } else if (got.type === 'erasing') {
      const list = await sync.devices(session.id);
      setFound(list.type === 'listed' ? list.erasing : { dueAt: null });
    } else if (isTrouble(got)) fail('つなげませんでした', got, still, done); // 別のアカウントの物なら、つなぎの様子が、そう言う
  };
  const DO: Readonly<Record<SyncAct | 'leave', () => Promise<void>>> = {
    connect: () => connect(),
    keep: async () => {
      const still = staying(() => sync.status().link !== 'on', () => sync.seen(session.id).erasing !== false);
      const got = await sync.keepCopy(session.id);
      if (got.type !== 'kept') return fail('取り消せませんでした', got, still);
      await connect('予約は、取り消しました。');
      setFound((then) => (then === found ? null : then)); // つなげなくても、予約は、もう無い
    },
    retry: async () => {
      tried.current = says;
      announce('もう一度、試しています');
      sync.retry();
    },
    reload: async () => location.reload(),
    cancel: async () => {
      const still = stays(({ withdrawing }) => withdrawing !== null);
      const got = await sync.cancelWithdrawal(session.id);
      if (got.type === 'cancelled') await changed();
      else fail('取り消せませんでした', got, still);
    },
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
      {able ? <Devices account={session.id} open={listing} setOpen={setListing} freed={() => found === 'full' && setFound(null)} fail={fail} /> : null}
    </div>
  );
}

/** 同期の様子と、それに替わった時刻（日が替わったら、いまの時刻：「15:40」が、きのうの時刻にならないように）。 */
function statusOf(sync: Device['sync']) {
  const look = () => ({ status: sync.status(), now: Date.now() });
  let last = look();
  return () => (last.status === sync.status() && sameDay(last.now, Date.now()) ? last : (last = look()));
}

const isTrouble = (got: Connected): got is Trouble => !['linked', 'full', 'erasing', 'other-account'].includes(got.type);

/** 押したら消えることのある操作。消えたら、焦点は、続けて押しても何も起きない所（within）へ。 */
function Act({ within, ...button }: ButtonProps & { within: string }) {
  const self = useRef<HTMLButtonElement>(null);
  useHandOff(self, within);
  return <Button ref={self} {...button} />;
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
