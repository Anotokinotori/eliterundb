// アカウントの画面（UI-DEC-0111・0106・0112・0113。DK-0179）。主役は、公開の記録に、自分の名前がどう載っているか（name-hero.tsx）。
// ほかは、左に節の名前・右に項目を、整列と余白だけで並べる。節を増やす作業は、Part を1つ足す。
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
import { useEntrance, useSession, useSignIn } from '../../app/context.tsx';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import type { Entered, Gone } from '../../app/status.ts';
import { Waiting } from '../../frame/says.tsx';
import { useSite } from '../../navigation/here.ts';
import { Button } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { useHandOff } from '../../ui/hand-off.ts';
import { notices, notify } from '../../ui/notice-list.ts';
import { goneWords } from '../enter/withdrawing.ts';
import styles from './account.module.css';
import { Again } from './again.tsx';
import { Due, Leave, useAsked } from './leave.tsx';
import { NameHero } from './name-hero.tsx';
import { Publish } from './publish.tsx';
import { Receive, useReceivable } from './receive.tsx';
import { Restore, useLeftovers } from './restore.tsx';
import { SyncPart } from './sync-part.tsx';

export function Account() {
  const { session } = useSession();
  const { door } = useEntrance();
  const site = useSite();
  // 使っている途中でログインが切れて、枠が上から覆っているあいだは、前の人の画面のまま残す：入り直したら、書きかけから続けられる。
  const [last, setLast] = useState(session);
  const now = session.state === 'out' && door !== 'inside' ? last : session;
  /** 本人が離れたのではなく、画面が、ほかの人の物に替わって、直していた名前が消えた：その訳。 */
  const [lost, setLost] = useState<{ readonly why: string } | null>(null);
  if (now !== last) {
    setLast(now);
    const why = last.state !== 'in' || !site.writing() ? null : now.state === 'in' ? now.id !== last.id && '替わった' : now.state === 'out' && !now.left && '切れた';
    if (why) setLost({ why });
  }
  useEffect(() => {
    // 押したことが断られて分かったときは、もう、そう言ってある。
    const said = notices.list().fails.some(({ key, leaving }) => key === 'switched' && !leaving);
    if (lost !== null && !said) notify({ tone: 'fail', key: 'switched', text: `ログインが${lost.why}ので、入力の途中の名前は、消えました。` });
  }, [lost]);
  const away = now.state === 'out' || now.state === 'unknown';
  return (
    <div className={styles.page}>
      <h1 className="sr-only">アカウント</h1>
      {now.state === 'in' ? <Mine key={now.id} session={now} /> : now.state === 'out' ? <SignIn gone={now.gone} /> : now.state === 'unknown' ? <Far /> : <Waiting />}
      {away ? <Restores /> : null}
      {now.state === 'asking' ? null : <Receiving />}
      {away ? <Away gone={now.state === 'out' ? now.gone : undefined} /> : null}
    </div>
  );
}

function Mine({ session }: { session: Entered }) {
  const asking = useAsked();
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, 'main'); // ログアウトしても、別の人に替わっても、焦点は画面の中に残る
  return (
    <div ref={self}>
      {session.withdrawing === null ? null : <Due id={session.id} dueAt={session.withdrawing.dueAt} />}
      <NameHero session={session} />
      <Part title="連携">
        <p className={styles.line}>
          Discord <span>ログインに使っています</span>
        </p>
      </Part>
      <Part title="同期">
        <SyncPart session={session} erase={() => void asking.ask('erase')} />
      </Part>
      <Restores always />
      <Part title="申請で最初から公開するもの">
        <Publish />
      </Part>
      <Part title="ログアウト・削除">
        <Leave session={session} asking={asking} />
      </Part>
    </div>
  );
}

/** サイトを終えるとき：自分のデータを、ファイルで受け取る。 */
function Receiving() {
  return useReceivable() ? (
    <Part title="データの受け取り">
      <Receive />
    </Part>
  ) : null;
}

/** ログインしていない・だれかが分からないとき：この端末のデータだけは、消せる。 */
function Away({ gone }: { gone: Gone | undefined }) {
  return (
    <Part title="削除">
      <Leave session={null} gone={gone} asking={useAsked()} />
    </Part>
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
  const self = useRef<HTMLElement>(null);
  useHandOff(self, 'main'); // ほかのタブで入った・サイトを終える知らせが下がった、などで消える節がある
  return (
    <section ref={self} aria-labelledby={id} className={styles.part}>
      <h2 id={id} className={styles.title}>
        {title}
      </h2>
      <div className={styles.items}>{children}</div>
    </section>
  );
}

/** だれでも見られる形のサイトで、ログインしていない。gone：退会を選んで、いま離れた人。 */
function SignIn({ gone }: { gone: Gone | undefined }) {
  const { start, leaving } = useSignIn(null);
  const { records } = useDevice();
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, 'main'); // ほかのタブで入ると、消える
  const phase = useLive(
    useCallback(async () => (await records.link())?.phase, [records]),
    undefined,
  );
  return (
    <div ref={self}>
      <Empty
        className={styles.empty}
        action={
          <Button tone="main" pending={leaving} onClick={() => void start()}>
            Discordでログイン
          </Button>
        }
      >
        {gone !== undefined ? `退会の手続きをしました。${goneWords(gone.dueAt)}` : phase === undefined ? 'ログインすると、公開の記録に出る名前を決められます' : `この端末のデータは、残っています。ログインすると、${phase === 'on' ? '続きから同期します' : 'もう一度つなげます'}`}
      </Empty>
    </div>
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
