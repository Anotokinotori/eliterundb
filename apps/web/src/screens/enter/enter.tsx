// サイトの入口（GTM-DEC-0005〜0010・UI-DEC-0050。DK-0172・DK-0173）。手続きの画面なので、ごく普通の形（UI-DEC-0042）：まん中の札1枚と、進み具合だけ。
// 枠が、入室していない人に、どの住所でも、これを出す（frame/entry.tsx）。段は、サーバーの答えだけで決まる（app/entrance.ts）。
import { ACCOUNT_HEADER } from '@eliterundb/api-contract';
import { addressOf, type PageKey } from '@eliterundb/domain';
import { type ComponentType, type ReactNode, Suspense, useEffect, useRef, useState } from 'react';
import { ask, REPLY_WAIT } from '../../api/ask.ts';
import { useClient, useEntrance, useMade, useSession, useSignIn, useStatus } from '../../app/context.tsx';
import { useOpening } from '../../app/device.tsx';
import { isChief } from '../../app/entrance.ts';
import { isHeld } from '../../app/erase.ts';
import { LOGIN_TROUBLE } from '../../app/login.ts';
import { type Gone, isClosing } from '../../app/status.ts';
import type { EntryProps } from '../../frame/entry.tsx';
import { type Rest, Resting, restOf } from '../../frame/resting.tsx';
import { Waiting } from '../../frame/says.tsx';
import { useSignOut } from '../../frame/sign-out.ts';
import { useSite } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import { Button, buttonClass } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { TextField } from '../../ui/field.tsx';
import { nowhere, useHandOff } from '../../ui/hand-off.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { Steps } from '../../ui/steps.tsx';
import type { Device } from '../../sync/assemble.ts';
import type { EraseWindowProps } from '../account/erase-window.tsx';
import { NameFields, NamePreview } from '../name/name-fields.tsx';
import { nameIn } from '../name/name-trouble.ts';
import styles from './enter.module.css';
import { CANCEL, dueWords, goneWords, useCancelWithdrawal, WITHDRAWING } from './withdrawing.ts';

/** はじめて名前を決めたあとの、行き先（GTM-DEC-0009）。入る前に開いていた住所より、先。まだ作られていなければ、ホーム。 */
const FIRST_STOP: PageKey = 'about';
/** 確認中の画面を開いたままの人の分を、聞き直す間。画面に戻ったときは、別に聞く（status.ts の wake）。 */
const LOOK = 10 * 60_000;

/** いま見せる札。again：前に入れた人の、ログイン。admitted：許可が出た、すぐあと。 */
type Stage = 'wait' | 'again' | 'key' | 'apply' | 'waiting' | 'admitted' | 'naming' | 'suspended' | 'withdrawing' | 'unreached';
const STEPS = ['トークン', 'Discordで申請', '確認中'] as const;
/** 許可の要らない形（`token`）では、申請が、ログインになる。 */
const TOKEN_STEPS = ['トークン', 'Discordでログイン'] as const;
const STEP_OF: Partial<Record<Stage, 0 | 1 | 2>> = { key: 0, apply: 1, waiting: 2 };

export function Enter({ over = false }: EntryProps) {
  const { door, key, known, keyNeeded, entrance } = useEntrance();
  const status = useStatus();
  const { halted, features, session } = status;
  const site = useSite();
  const made = useMade();
  /** 許可の知らせを読んで、進んだ。 */
  const [started, setStarted] = useState(false);
  /** 前に入れた人の端末で、トークンの欄を出した。 */
  const [toKey, setToKey] = useState(false);
  const approval = entrance.mode === 'approval';
  /** 退会を選んで、いま離れた人。 */
  const gone = session.state === 'out' ? session.gone : undefined;

  const stage = ((): Stage => {
    if (door === 'inside' || door === 'soon' || door === 'asking') return 'wait';
    if (door === 'naming') return approval && !started ? 'admitted' : 'naming';
    if (door !== 'out') return door;
    if (key.at === 'open') return 'apply';
    if (key.at === 'asking' && key.linked) return 'wait';
    return (over || known) && !toKey && !keyNeeded && key.text === '' ? 'again' : 'key';
  })();

  /** はじめて入る人を、中へ。先に移ってから（enter）、中を開ける：入る前の住所の画面を、読まない・見せない。 */
  const enter = (open: () => void) => {
    site.go(addressOf(made(FIRST_STOP) ? (FIRST_STOP as 'about') : 'home'), { replace: true });
    open();
  };

  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '[role=dialog], main');
  const head = useRef<HTMLHeadingElement>(null);
  const steps = over ? undefined : STEP_OF[stage];
  useTurned(stage, steps !== undefined, head);

  const closed = door === 'out' && (halted === 'all' || features.includes('login'));
  const cards: Record<Exclude<Stage, 'wait'>, () => ReactNode> = {
    again: () => <Again over={over} gone={gone} toKey={() => setToKey(true)} />,
    key: () => <KeyCard approval={approval} over={over} />,
    apply: () => <Apply approval={approval} />,
    waiting: () => <InReview />,
    admitted: () => (
      <>
        <p className={styles.text}>ほかの端末でも、Discordでログインすれば入れます。</p>
        <Button tone="main" className={styles.go} onClick={() => setStarted(true)}>
          はじめる
        </Button>
      </>
    ),
    naming: () => <Naming enter={enter} />,
    suspended: () => (
      <>
        <p className={styles.text}>このアカウントでは、利用できません。</p>
        <Out more={over ? null : <Kept />} />
      </>
    ),
    withdrawing: () => <Withdrawing over={over} />,
    unreached: () => <Unreached />,
  };
  const titles: Record<Exclude<Stage, 'wait'>, string> = {
    again: over ? 'ログインが切れました' : gone === undefined ? 'ログイン' : '退会の手続きをしました',
    key: 'アクセストークン',
    apply: approval ? '入室を申請する' : 'ログイン',
    waiting: '確認中',
    admitted: '入れるようになりました',
    naming: '名前を決める',
    suspended: '利用できません',
    withdrawing: WITHDRAWING,
    unreached: 'つながりません',
  };
  const names = approval ? STEPS : TOKEN_STEPS;
  return (
    <div ref={self} data-stage={stage} className={styles.root}>
      <p className={styles.brand}>ELITERUNDB</p>
      {stage === 'wait' ? (
        <Waiting />
      ) : (
        <>
          {steps === undefined || steps >= names.length ? null : <Steps label="入室の手順" steps={names} at={steps} className={styles.steps} {...(stage !== 'waiting' && { onBack: entrance.back })} />}
          <section className={cx(styles.card, stage === 'naming' && styles.wide)}>
            <h1 ref={head} tabIndex={-1} className={styles.title}>
              {titles[stage]}
            </h1>
            {closed ? <Resting what="ログイン" why="stopped" /> : cards[stage]()}
            {isClosing(status) && !over && (closed || stage === 'unreached') ? <Kept gone={gone} alone /> : null}
          </section>
        </>
      )}
    </div>
  );
}

/** 札が替わったら：押したボタンが消えて、焦点がどこにも無ければ、札の題に置く。残っていれば、読み上げにだけ伝える。前の札から、進み具合が出たままなら、そちらがする。 */
function useTurned(stage: Stage, stepped: boolean, head: { readonly current: HTMLElement | null }) {
  const was = useRef({ stage, stepped });
  useEffect(() => {
    if (was.current.stage === stage) return;
    const first = was.current.stage === 'wait';
    const kept = stepped && was.current.stepped;
    was.current = { stage, stepped };
    if (stage === 'wait' || kept) return;
    const wait = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (nowhere() && !first) head.current?.focus({ preventScroll: true });
        else announce(head.current?.textContent ?? '');
      }),
    );
    return () => cancelAnimationFrame(wait);
  }, [stage, stepped, head]);
}

/** Discord の印（モックで描いた形）。 */
const DiscordMark = () => (
  <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
    <path
      fill="currentColor"
      d="M19.27 5.33A16.5 16.5 0 0 0 15.2 4.07l-.52 1.06a15.3 15.3 0 0 0-5.36 0l-.53-1.06a16.5 16.5 0 0 0-4.07 1.26C2.15 9.18 1.45 12.94 1.8 16.64a16.6 16.6 0 0 0 5 2.53l1.08-1.75c-.6-.22-1.17-.5-1.7-.82l.42-.33a11.8 11.8 0 0 0 10.8 0l.42.33c-.54.32-1.11.6-1.71.82l1.08 1.75a16.6 16.6 0 0 0 5-2.53c.42-4.29-.7-8.02-2.92-11.31ZM8.68 14.38c-.98 0-1.79-.9-1.79-2.01s.79-2.01 1.79-2.01 1.8.9 1.79 2.01c0 1.1-.79 2.01-1.79 2.01Zm6.64 0c-.98 0-1.79-.9-1.79-2.01s.79-2.01 1.79-2.01 1.8.9 1.79 2.01c0 1.1-.79 2.01-1.79 2.01Z"
    />
  </svg>
);
const DiscordButton = ({ pending, onClick, children }: { pending: boolean; onClick: () => void; children: ReactNode }) => (
  <Button pending={pending} onClick={onClick} className={styles.discord}>
    <DiscordMark />
    {children}
  </Button>
);

/** 札の下に並べる、字だけの操作。pending：押したあと、終わるのを待っている。 */
const Other = (props: { pending?: boolean; onClick: () => void; children: ReactNode }) => <Button tone="text" {...props} />;

/** サイトを止めているあいだの、入口の住所。管理者は、止めたまま、ここから入る（DK-0093）。 */
function HaltedNote() {
  return useStatus().halted === null ? null : <p className={styles.note}>いまはメンテナンス中です。はじめての方は、終わってから、もう一度、開いてください。</p>;
}

const KEY_TROUBLE = {
  wrong: 'トークンが違います',
  far: 'つながりませんでした。もう一度、押してください。',
  busy: 'アクセスが集中しています。時間をおいて、もう一度、押してください。',
  stopped: 'いまはメンテナンス中です。時間をおいて、もう一度、押してください。',
} as const;

function KeyCard({ approval, over }: { approval: boolean; over: boolean }) {
  const { key, keyNeeded, entrance } = useEntrance();
  const { start, leaving } = useSignIn('key');
  const trouble = key.at === 'none' || key.at === 'asking' || key.at === 'open' ? null : KEY_TROUBLE[key.at];
  const next = () => void entrance.check();
  return (
    <>
      <HaltedNote />
      <TextField label="アクセストークン" hideLabel value={key.text} onChange={entrance.type} onEnter={next} error={trouble} autoComplete="off" autoCapitalize="off" autoCorrect="off" spellCheck={false} enterKeyHint="next" className={styles.token} />
      <Button tone="main" className={styles.go} disabled={key.text.trim() === ''} pending={key.at === 'asking'} onClick={next}>
        次へ
      </Button>
      <div className={styles.other}>
        <Other pending={leaving} onClick={() => void start()}>
          {approval ? '許可された' : '前に入った'}人は、Discordでログイン
        </Other>
        {keyNeeded ? (
          <p role="status" className={styles.note}>
            {LOGIN_TROUBLE['key-needed']}
          </p>
        ) : null}
        {over ? null : <Kept />}
      </div>
    </>
  );
}

function Apply({ approval }: { approval: boolean }) {
  const { key } = useEntrance();
  const { start, leaving } = useSignIn('apply');
  return (
    <>
      <HaltedNote />
      <DiscordButton pending={leaving} onClick={() => void start(key.text)}>
        {approval ? 'Discordでログインして申請' : 'Discordでログイン'}
      </DiscordButton>
      <p className={styles.terms}>
        {approval ? '申請のあいだだけDiscordの名前を受け取り、許可を決めたら消します。' : null}続けると、<Link to={addressOf('terms')}>利用規約</Link>と<Link to={addressOf('privacy')}>プライバシーポリシー</Link>に同意したことになります。
      </p>
    </>
  );
}

/** 前に入れた人：ログインが切れたか、自分でログアウトしたか、退会を選んだ（gone）。over なら、使っていた画面が、下に残っている。 */
function Again({ over, gone, toKey }: { over: boolean; gone: Gone | undefined; toKey: () => void }) {
  const { start, leaving } = useSignIn('again');
  const writing = useSite().writing() && over;
  return (
    <>
      {gone === undefined ? null : <p className={styles.text}>{goneWords(gone.dueAt)}</p>}
      {over ? <p className={styles.text}>{writing ? '入力の途中のものは、このタブに残っています。新しいタブでログインすると、続けられます。' : 'もう一度ログインすると、この画面に戻ります。'}</p> : null}
      {writing ? (
        // 規格外：このタブの書きかけを残すため、別のタブで開く
        <a href={addressOf('enter')} target="_blank" rel="noopener" className={buttonClass({ className: styles.discord })}>
          <DiscordMark />
          新しいタブでログイン
        </a>
      ) : (
        <DiscordButton pending={leaving} onClick={() => void start()}>
          Discordでログイン
        </DiscordButton>
      )}
      {over ? null : (
        <div className={styles.other}>
          <Other onClick={toKey}>はじめての方は、トークンで申請</Other>
          <Kept gone={gone} />
        </div>
      )}
    </>
  );
}

/**
 * 中に入っていなくても、この端末のデータにできること：受け取る（サイトを終えるときだけ。DK-0199）・消す（人に貸す・手放す端末。DK-0195）。
 * だれかが中に入ったことのある端末で、トークン・ログイン・止められた人・退会の手続き中の札に置く。ほかの札には置かない：
 * - 申請・確認中・名前決め：戻るか、ログアウトすれば、トークンかログインの札にある。確認中は、待っている人と取り消された人で、中身が替わらないように。
 * - つながらない・ログインを止めている：消すことが、直し方に見える。サイトを終えるあいだだけは置く（alone）：ほかに、受け取る所が無い。
 * - 使っていた画面を覆っている札（over）：下に、その画面と、書きかけが残っている。
 *
 * gone：退会を選んだ人。alone：札の中の、ほかの操作に並べず、これだけを置く。
 */
function Kept({ gone, alone = false }: { gone?: Gone | undefined; alone?: boolean }) {
  const status = useStatus();
  const site = useSite();
  const [open, setOpen] = useState(false);
  const [Window, setWindow] = useState<ComponentType<EraseWindowProps> | null>(null);
  const [held] = useState(isHeld);
  if (!held) return null;
  const all = (
    <>
      {isClosing(status) ? (
        <Later
          act={async (device) => {
            const { saveFile, UNMADE } = await site.part('save', () => import('../account/save-file.ts'));
            await saveFile(device.records).catch(() => notify(UNMADE));
          }}
        >
          この端末のデータを受け取る
        </Later>
      ) : null}
      <Later
        act={async (device) => {
          const { EraseWindow } = await site.part('erase', () => import('../account/erase-window.tsx'));
          // 窓は、消す物の数が分かるまで出ない。それまで、待っていると見せる。
          await device.records.holdings().catch(() => undefined);
          setWindow(() => EraseWindow);
          setOpen(true);
        }}
      >
        この端末のデータを消す
      </Later>
      {Window === null ? null : (
        <Suspense>
          <Window open={open} onClose={() => setOpen(false)} account={null} gone={gone} />
        </Suspense>
      )}
    </>
  );
  return alone ? <div className={styles.other}>{all}</div> : all;
}
/** 押してから、端末の側の束を読んで、する。 */
function Later({ act, children }: { act: (device: Device) => Promise<void>; children: ReactNode }) {
  const opening = useOpening();
  const [doing, setDoing] = useState(false);
  const press = async () => {
    clearFail('later');
    setDoing(true);
    await opening()
      .then(act)
      .catch(() => notify({ tone: 'fail', key: 'later', text: '読み込めませんでした。電波の届く所で、もう一度、押してください。' }));
    setDoing(false);
  };
  return (
    <Other pending={doing} onClick={() => void press()}>
      {children}
    </Other>
  );
}

/** 確認中。見送られた人・許可を取り消された人にも、同じ物を出す（GTM-DEC-0008・0010）：ほかの人と違うことを、ここに足さない。管理者だけは、入室の前でも、管理者の画面へ行ける（DK-0203）。 */
function InReview() {
  const { session, askSession } = useSession();
  const made = useMade();
  useEffect(() => {
    const timer = setInterval(() => document.visibilityState !== 'hidden' && void askSession(), LOOK);
    return () => clearInterval(timer);
  }, [askSession]);
  return (
    <>
      <p className={styles.text}>申請を受け付けました。</p>
      <p className={styles.note}>このページは、閉じてもかまいません。許可されると、次に開いたときから入れます。</p>
      <Out more={isChief(session) && made('adminQueue') ? <Desk /> : null}>別のDiscordアカウントを使うときは、先にDiscordで切り替えてから、ログアウトして、やり直してください。</Out>
    </>
  );
}

const Desk = () => (
  <Link to={addressOf('adminQueue')} className={buttonClass({ tone: 'text' })}>
    管理者の画面へ
  </Link>
);

/** ログアウトして、はじめの段へ戻る。more：その下に並べる操作。 */
function Out({ children, more }: { children?: ReactNode; more?: ReactNode }) {
  const { leaving, out } = useSignOut();
  return (
    <div className={styles.other}>
      {children ? <p className={styles.note}>{children}</p> : null}
      <Other pending={leaving} onClick={out}>
        ログアウト
      </Other>
      {more}
    </div>
  );
}

function Withdrawing({ over }: { over: boolean }) {
  const { session } = useSession();
  const client = useClient();
  const dueAt = session.state === 'in' ? session.withdrawing?.dueAt : undefined;
  const { asking, press } = useCancelWithdrawal(async () => {
    if (session.state !== 'in') return 'signed-out';
    const reply = await ask((init) => client.api.withdrawal.cancel.$post({}, { init, headers: { [ACCOUNT_HEADER]: session.id } }), REPLY_WAIT);
    return reply.type === 'ok' ? null : reply.type === 'refused' ? reply.code : reply.type;
  });
  return (
    <>
      <p className={styles.text}>{dueWords(dueAt)}</p>
      <Button tone="main" className={styles.go} pending={asking} onClick={press}>
        {CANCEL}
      </Button>
      <Out more={over || session.state !== 'in' || dueAt === undefined ? null : <Kept gone={{ id: session.id, dueAt }} />} />
    </>
  );
}

function Unreached() {
  const { askSession } = useSession();
  const { key, entrance } = useEntrance();
  const { busy, halted } = useStatus();
  const [asking, setAsking] = useState(false);
  const again = () => {
    setAsking(true);
    void askSession().finally(() => setAsking(false));
    if (key.at === 'far') void entrance.check(key.text, true); // リンクで来た鍵も、届いていない
  };
  return (
    <>
      <p className={styles.text}>{halted === 'all' ? KEY_TROUBLE.stopped : busy !== null ? KEY_TROUBLE.busy : '電波の届く所で、もう一度、押してください。'}</p>
      <Button className={styles.go} pending={asking} onClick={again}>
        もう一度
      </Button>
    </>
  );
}

/** はじめての名前決め（UI-DEC-0050）。書きかけは、札の外（app/entrance.ts）に持つので、止めているあいだも、ログインし直しても、残る。 */
function Naming({ enter }: { enter: (open: () => void) => void }) {
  const { draft, entrance } = useEntrance();
  const { session, naming, changed, stays } = useSession();
  const client = useClient();
  const [sending, setSending] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [rest, setRest] = useState<Rest | null>(null);
  const name = nameIn(draft);
  const send = async () => {
    if (name === null || sending || session.state !== 'in') return;
    setSending(true);
    const told = naming();
    // だれのつもりで決めるかを書く：ほかのタブでログインが替わっていれば、サーバーが断る。
    const reply = await ask((init) => client.api.records.name.$post({ json: { name } }, { init, headers: { [ACCOUNT_HEADER]: session.id } }), REPLY_WAIT);
    setSending(false);
    setRest(restOf(reply));
    setTrouble(null);
    if (reply.type === 'ok' && 'runner' in reply.body) {
      told(reply.body.runner.name, enter);
    } else if (reply.type === 'ok') {
      // 名前は、もうある（ほかの端末で決めて、きょう、何度も変えた）。
      notify({ tone: 'fail', key: 'name', still: stays(), text: '名前を変えられるのは、1日5回までです。' });
      await changed();
    } else if (reply.type === 'offline') setTrouble('つながりませんでした。もう一度、押してください。');
    else if (restOf(reply) === null) setTrouble('いまは、決められませんでした。少し待って、もう一度、押してください。');
  };
  return (
    <>
      <NameFields value={draft} onChange={entrance.write} onEnter={() => void send()} />
      <NamePreview romaji={draft.romaji} />
      {rest === null ? null : <Resting what="名前の登録" why={rest} className={styles.rest} />}
      <p role="alert" className={trouble === null ? 'sr-only' : styles.trouble}>
        {trouble}
      </p>
      <Button tone="main" className={styles.go} disabled={name === null} pending={sending} onClick={() => void send()}>
        はじめる
      </Button>
      {rest === null ? null : (
        <Button tone="ghost" className={styles.later} onClick={() => enter(entrance.pass)}>
          名前は、あとで決める
        </Button>
      )}
      <Out />
    </>
  );
}
