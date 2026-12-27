// アカウントの画面（UI-DEC-0111・0106・0112・0113。DK-0179）。主役は、公開の記録に、自分の名前がどう載っているか（name-hero.tsx）。
// ほかは、左に節の名前・右に項目を、整列と余白だけで並べる。節を増やす作業は、Part を1つ足す。
import { type ReactNode, useCallback, useId, useRef, useState } from 'react';
import { useEntrance, useSession, useSignIn } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import type { Session } from '../../app/status.ts';
import { Waiting } from '../../frame/says.tsx';
import { useSignOut } from '../../frame/sign-out.ts';
import { useSite } from '../../navigation/here.ts';
import { Button } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { pressed } from '../../ui/false-press.ts';
import { useHandOff } from '../../ui/hand-off.ts';
import styles from './account.module.css';
import { Again } from './again.tsx';
import { NameHero } from './name-hero.tsx';
import { Publish } from './publish.tsx';
import { Restore, useLeftovers } from './restore.tsx';
import { SyncPart } from './sync-part.tsx';

export function Account() {
  const { session } = useSession();
  const { door } = useEntrance();
  // 使っている途中でログインが切れて、枠が上から覆っているあいだは、前の人の画面のまま残す：入り直したら、書きかけから続けられる。
  const [last, setLast] = useState(session);
  const now = session.state === 'out' && door !== 'inside' ? last : session;
  if (now !== last) setLast(now);
  return (
    <div className={styles.page}>
      <h1 className="sr-only">アカウント</h1>
      {now.state === 'in' ? <Mine key={now.id} session={now} /> : now.state === 'out' ? <SignIn /> : now.state === 'unknown' ? <Far /> : <Waiting />}
      {now.state === 'out' || now.state === 'unknown' ? <Restores /> : null}
    </div>
  );
}

function Mine({ session }: { session: Extract<Session, { state: 'in' }> }) {
  const site = useSite();
  const { leaving, out } = useSignOut();
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, 'main'); // ログアウトしても、別の人に替わっても、焦点は画面の中に残る
  return (
    <div ref={self}>
      <NameHero session={session} />
      <Part title="連携">
        <p className={styles.line}>
          Discord <span>ログインに使っています</span>
        </p>
      </Part>
      <Part title="同期">
        <SyncPart session={session} />
      </Part>
      <Restores always />
      <Part title="申請で最初から公開するもの">
        <Publish />
      </Part>
      <div className={styles.foot}>
        <Button pending={leaving} onClick={() => void site.away(out, pressed)}>
          ログアウト
        </Button>
      </div>
    </div>
  );
}

/** 戻すの節（AUTH-DEC-0007）。always でなければ、戻せる物があるときだけ出す（1度出したら、全部戻しても、そのまま）。 */
function Restores({ always = false }: { always?: boolean }) {
  const left = useLeftovers();
  const [shown, setShown] = useState(always);
  if (!shown && left && left.trash.length + left.stash.length > 0) setShown(true);
  return shown ? (
    <Part title="戻す">
      <Restore left={left} />
    </Part>
  ) : null;
}

/** 設定の節。広い所では、左に名前・右に項目。 */
function Part({ title, children }: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={styles.part}>
      <h2 id={id} className={styles.title}>
        {title}
      </h2>
      <div className={styles.items}>{children}</div>
    </section>
  );
}

/** だれでも見られる形のサイトで、ログインしていない。 */
function SignIn() {
  const { start, leaving } = useSignIn(null);
  const { records } = useDevice();
  const phase = useLive(
    useCallback(async () => (await records.link())?.phase, [records]),
    undefined,
  );
  return (
    <Empty
      className={styles.empty}
      action={
        <Button tone="main" pending={leaving} onClick={() => void start()}>
          Discordでログイン
        </Button>
      }
    >
      {phase === undefined ? 'ログインすると、公開の記録に出る名前を決められます' : `この端末のデータは、残っています。ログインすると、${phase === 'on' ? '続きから同期します' : 'もう一度つなげます'}`}
    </Empty>
  );
}

/** だれでログインしているかが、つながらなくて、分からない。 */
function Far() {
  const { askSession } = useSession();
  return (
    <div className={styles.empty}>
      <Again says="つながりません" act={askSession} />
    </div>
  );
}
