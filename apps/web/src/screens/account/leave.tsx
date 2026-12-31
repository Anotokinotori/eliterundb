// アカウントの画面の終わり：離れる・消す（AUTH-DEC-0008・DATA-DEC-0012・0018。DK-0189〜DK-0191）。
// どれも別の操作で、消える物と、戻せる間が違う：読みくらべて選べるように、同じ形の行に並べる。押すと、確かめる窓が開く。
import { type ReactNode, useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { useSession } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import type { Entered, Gone } from '../../app/status.ts';
import { dueWord } from '../../frame/band-words.ts';
import { useSignOut } from '../../frame/sign-out.ts';
import { useSite } from '../../navigation/here.ts';
import { restSoon } from '../../navigation/leaving.ts';
import { Button } from '../../ui/button.tsx';
import { pressed } from '../../ui/false-press.ts';
import { Modal } from '../../ui/modal.tsx';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { CANCEL, dueWords, useCancelWithdrawal, WITHDRAWING } from '../enter/withdrawing.ts';
import { Act } from './act.tsx';
import { EraseWindow, useHoldings } from './erase-window.tsx';
import { useFresh } from './fresh.ts';
import styles from './leave.module.css';
import { copyLines, copyRow, eraseRow, isEmpty, type Lines, withdrawLines, withdrawRow } from './leave-says.ts';
import { LineList } from './lines.tsx';
import syncStyles from './sync.module.css';
import { hereWord, traitsOf } from './traits.ts';
import { isAble, isTrouble, useTrouble } from './trouble.ts';

type Asked = 'erase' | 'copy' | 'withdraw';

/**
 * 確かめる窓を、1つだけ開く。writing：開いたとき、直している途中の名前があったか（消す・退会は、済むと、この画面が外れる）。閉じたら、押した所へ焦点を戻す。
 * 窓が出ていれば、その下は押せない。押されたなら、`asked` は、まだ出ていない物なので、いちばんあとに押した物に替える。
 */
export function useAsked() {
  const site = useSite();
  const [{ asked, writing, now, from }, setAsked] = useState<{ asked: Asked | null; writing: boolean; now: number; from: HTMLElement | null }>({ asked: null, writing: false, now: 0, from: null });
  const opening = (what: Asked) => ({ asked: what, writing: site.writing(), now: Date.now(), from: pressed() });
  return {
    asked,
    writing,
    /** 開いた時刻。 */
    now,
    /** wait：押してから、待って開く（開いてよければ true）。待つあいだに、ほかの窓が開いていれば、開かない（中身が替わらないように）。 */
    ask: async (what: Asked, wait?: () => Promise<boolean>) => {
      if (!wait) return setAsked(opening(what));
      setAsked((last) => ({ ...last, asked: null }));
      if (!(await wait())) return;
      const next = opening(what);
      setAsked((last) => (last.asked === null ? next : last));
    },
    /** その窓を、閉じる（待っているあいだに開いた、ほかの窓は、閉じない）。 */
    close: (what: Asked) => setAsked((last) => (last.asked === what ? { ...last, asked: null } : last)),
    focusAfter: () => from,
  };
}

function Row({ name, says, children }: { name: string; says: string; children: ReactNode }) {
  return (
    <li data-leave="" tabIndex={-1} className={syncStyles.row}>
      <p className={syncStyles.text}>
        {name}
        <span className={syncStyles.below}>{says}</span>
      </p>
      {children}
    </li>
  );
}

/** session：入っている人。入っていなければ、null（この端末のデータだけを、消せる）。gone：退会を選んで、いま離れた人。 */
export function Leave({ session, gone, asking }: { session: Entered | null; gone?: Gone | undefined; asking: ReturnType<typeof useAsked> }) {
  const site = useSite();
  const { leaving, out } = useSignOut();
  const { asked, writing, ask, close, focusAfter } = asking;
  const held = useHoldings();
  const here = hereWord(traitsOf(navigator).kind);
  const rows = { erase: true, copy: session !== null && isAble(session), withdraw: session !== null && session.withdrawing === null };
  const lost = asked !== null && !rows[asked];
  // 窓のある行が、窓ごと外れた（ほかのタブで、退会の手続きをしたなど）：行が戻ったときに、窓だけが、ひとりでに開き直さないように。
  useEffect(() => {
    if (!lost) return;
    close(asked);
    restSoon();
  });
  return (
    <>
      <ul>
        {session === null ? null : (
          <Row name="ログイン" says={`ログアウトしても、${here}のデータは残ります。`}>
            <Button size="s" pending={leaving} onClick={() => void site.away(out, pressed)}>
              ログアウト
            </Button>
          </Row>
        )}
        <Row name={`${here}のデータ`} says={held === undefined ? ' ' : eraseRow(held)}>
          {held && isEmpty(held) ? null : (
            <Act within="[data-leave]" size="s" tone="ghost" aria-label={`${here}のデータを消す`} pending={asked === 'erase' && held === undefined} onClick={() => void ask('erase')}>
              消す
            </Act>
          )}
        </Row>
        {session !== null && rows.copy ? <Copy session={session} here={here} asking={asking} /> : null}
        {session !== null && rows.withdraw ? <Withdraw session={session} here={here} unsent={held?.link?.phase === 'on' ? held.unsent : 0} asking={asking} /> : null}
      </ul>
      <EraseWindow open={asked === 'erase'} onClose={() => close('erase')} account={session?.id ?? null} gone={session?.withdrawing ? { id: session.id, dueAt: session.withdrawing.dueAt } : gone} writing={writing} focusAfter={focusAfter} />
    </>
  );
}

type PartProps = { session: Entered; here: string; asking: ReturnType<typeof useAsked> };

/** 確かめる窓。act：その操作の言葉。 */
function Sure({ open, title, lines, writing = false, act, going, onGo, close, focusAfter }: { open: boolean; title: string; lines: Lines; writing?: boolean; act: string; going: boolean; onGo: () => void; close: () => void } & Pick<PartProps['asking'], 'focusAfter'>) {
  const fresh = useFresh(open ? '開いた' : '閉じた');
  const stop = () => going || close();
  return (
    <Modal
      open={open}
      onClose={stop}
      title={title}
      focusAfter={focusAfter}
      foot={
        <>
          <Button tone="ghost" aria-disabled={going} onClick={stop}>
            やめる
          </Button>
          <Button pending={going} onClick={({ timeStamp }) => fresh(timeStamp) || onGo()}>
            {act}
          </Button>
        </>
      }
    >
      <LineList lines={lines} writing={writing} />
    </Modal>
  );
}

/** サーバーの写し（DK-0079・DK-0190）。 */
function Copy({ session, here, asking }: PartProps) {
  const { sync } = useDevice();
  const { id, name } = session;
  const { staying, fail } = useTrouble(session);
  const seen = useSyncExternalStore(
    useCallback((tell) => sync.subscribe(tell), [sync]),
    useCallback(() => sync.seen(id), [sync, id]),
  );
  const { link, account } = sync.status();
  const mine = account === id ? link : 'none';
  const { says, does } = copyRow(mine, seen, here);
  const [doing, setDoing] = useState<'read' | 'erase' | 'keep' | null>(null);
  const fresh = useFresh(does);
  const during = (what: typeof doing, act: () => Promise<void>) => {
    clearFail('sync', 'switched');
    setDoing(what);
    void act().finally(() => setDoing(null));
  };
  /** 押したら、まず、いまの一覧を読む（何台の同期が止まるか・もう予約してあるか）。 */
  const look = () =>
    asking.ask('copy', async () => {
      const still = staying(() => sync.seen(id).devices === null);
      const got = await sync.devices(id);
      if (got.type !== 'listed') fail('サーバーの写しの今を、読めませんでした', got, still);
      return got.type === 'listed' && copyRow(mine, sync.seen(id), here).does === 'erase';
    });
  const erase = async () => {
    const still = staying(() => !sync.seen(id).erasing);
    const got = await sync.eraseCopy(id);
    // 予約は置けていて、答えだけが無かった・読めなかったのかもしれない。聞き直しても分からなければ、そう言う。
    const unsure = (got.type === 'offline' || got.type === 'failed') && (await sync.devices(id)).type !== 'listed';
    const { erasing } = sync.seen(id);
    asking.close('copy');
    if (erasing) notify({ text: `サーバーの写しは、${erasing.dueAt === null ? '' : `${dueWord(erasing.dueAt)}に`}消える予定です` });
    else if (got.type !== 'erasing') fail(unsure ? '消せたか、確かめられませんでした' : 'サーバーの写しを、消せませんでした', got, still);
  };
  const connect = async () => {
    clearFail('sync', 'switched');
    const still = staying(() => sync.status().link !== 'on');
    const got = await sync.connect(id, traitsOf(navigator));
    if (isTrouble(got)) fail('つなげませんでした', got, still);
  };
  const keep = async () => {
    const still = staying(() => sync.seen(id).erasing !== false);
    const got = await sync.keepCopy(id);
    if (got.type !== 'kept') return fail('取り消せませんでした', got, still);
    // 取り消しても、この端末は、つなぎ直すまで、同期しない（DK-0079）。
    const { link, account } = sync.status();
    const cut = link === 'cut' && account === id;
    // もう無かった：ほかの所で取り消したのか、期限が来て写しが消えたのかは、分からない。
    const done = got.was ? 'サーバーの写しは、消しません' : 'サーバーの写しを消す予約は、もうありませんでした';
    notify({ text: `${done}${cut ? `。${here}の同期は、止まったままです` : ''}`, ...(cut && { action: { label: 'つなぎ直す', onClick: () => void connect() } }) });
  };
  return (
    <Row name="サーバーの写し" says={says}>
      {does === null ? null : (
        <Act
          within="[data-leave]"
          size="s"
          tone="ghost"
          aria-label={does === 'keep' ? 'サーバーの写しを消すのを取り消す' : 'サーバーの写しを消す'}
          pending={doing === 'read' || doing === 'keep'}
          onClick={({ timeStamp }) => fresh(timeStamp) || (does === 'keep' ? during('keep', keep) : during('read', look))}
        >
          {does === 'keep' ? '取り消す' : '消す'}
        </Act>
      )}
      <Sure open={asking.asked === 'copy'} title="サーバーの写しを消す" lines={copyLines(name, seen.devices?.length ?? 0, asking.now)} act="サーバーの写しを消す" going={doing === 'erase'} onGo={() => during('erase', erase)} close={() => asking.close('copy')} focusAfter={asking.focusAfter} />
    </Row>
  );
}

const UNSURE = 'ログインが切れました。退会の手続きは、済んでいるかもしれません。入り直すと、分かります。';

/** 退会（DK-0082・DK-0191）。 */
function Withdraw({ session, here, unsent, asking }: PartProps & { unsent: number }) {
  const { sync } = useDevice();
  const { stays, stillIn, unsure, withdrew } = useSession();
  const { staying, fail } = useTrouble(session, 'withdrawal');
  const [going, setGoing] = useState(false);
  const withdraw = async () => {
    clearFail('withdrawal', 'switched');
    setGoing(true);
    const [here, still] = [stays(), staying()];
    const got = await sync.withdraw(session.id);
    if ('dueAt' in got) {
      withdrew({ id: session.id, dueAt: got.dueAt }); // この画面は、開いている窓ごと、外れる
      return restSoon();
    }
    // 届いていて、答えだけが無かったなら、ログインは、もう切れている。
    const lost = got.type === 'offline' || got.type === 'failed';
    const isIn = lost && (await stillIn());
    setGoing(false);
    asking.close('withdraw');
    if (got.type === 'unsure' || (lost && !here())) notify({ tone: 'fail', key: 'switched', text: UNSURE });
    // 聞き直しても、つながらない：届いたかは、分からない。
    else if (lost && !isIn) notify({ tone: 'fail', key: 'withdrawal', still: unsure(), text: 'つながりません。退会の手続きは、済んでいるかもしれません。つながったら、もう一度押すか、入り直すと、分かります。' });
    else fail('退会の手続きを、できませんでした', got, still);
  };
  return (
    <Row name="アカウント" says={withdrawRow(here)}>
      <Button size="s" tone="ghost" onClick={() => void asking.ask('withdraw')}>
        退会する
      </Button>
      <Sure open={asking.asked === 'withdraw'} title="退会する" lines={withdrawLines(here, unsent, asking.now)} writing={asking.writing} act="退会する" going={going} onGo={() => void withdraw()} close={() => asking.close('withdraw')} focusAfter={asking.focusAfter} />
    </Row>
  );
}

/** 退会の手続き中の人が、中にいるとき（関所の無い形）：画面の頭で、取り消せる。 */
export function Due({ id, dueAt }: { id: string; dueAt: number }) {
  const { sync } = useDevice();
  const { asking, press } = useCancelWithdrawal(async () => {
    const got = await sync.cancelWithdrawal(id);
    return got.type === 'cancelled' ? null : got.type === 'switched' ? 'other-account' : got.type;
  });
  return (
    <section className={styles.due}>
      <h2>{WITHDRAWING}</h2>
      <p>{dueWords(dueAt)}</p>
      <Act within="main" pending={asking} onClick={press}>
        {CANCEL}
      </Act>
    </section>
  );
}
