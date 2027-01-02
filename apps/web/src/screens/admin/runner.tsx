// 1人の記録（DK-0146・DK-0147・DK-0203。MOD-DEC-0006）：載っている・隠してある・取り下げてある、の3つに分けて出す。名前を直す・まとめて隠す・載っている分を1件ずつ隠す。
import type { ApiReply } from '@eliterundb/api-contract';
import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { Waiting } from '../../frame/says.tsx';
import { Link } from '../../navigation/link.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { Segmented } from '../../ui/segmented.tsx';
import { SteadyList } from '../../ui/steady-list.tsx';
import { useSteady } from '../../ui/steady.ts';
import { NameFields } from '../name/name-fields.tsx';
import { type NameDraft, nameIn } from '../name/name-trouble.ts';
import styles from './admin.module.css';
import { CARD, missWord, type Send, tellMiss, useCall, useRead, useStill } from './desk.ts';
import { type Dids, type Mark, type Move, useMove, useReturn, useStop, useTold } from './dids.ts';
import { Sure, Unread } from './parts.tsx';
import { type Answer, applied, factsOf, joined, longer, momentWord, type One, type Ones, type State, STATE_NAMES, STATES } from './record-words.ts';
import { exact } from './request-words.ts';
import { recordsAt, type Spot } from './spot.ts';
import { Up } from './up.tsx';

/** 名前の書きかけ。from：書き始めたときの名前。 */
export type Draft = { readonly now: NameDraft; readonly from: NameDraft };
type Head = Omit<Ones, 'records' | 'next'>;
/** いま出している分けの、読み直し。 */
type Reread = (doubt?: boolean) => Promise<ApiReply<Answer>>;

export function Person({ id, spot, active, dids, draft, write }: { id: string; spot: Spot; active: boolean; dids: Dids; draft: Draft | null; write: (id: string, draft: Draft | null) => void }) {
  // 隠してある人の一覧から来たら、隠してある分から。
  const [state, setState] = useState<State>(spot.list === 'hidden' ? 'hidden' : 'shown');
  /** いちばん後に読めた分の、頭。gone：その番号の人は、いない。 */
  const [head, setHead] = useState<Head | 'gone' | null>(null);
  const readerRef = useRef<Reread | null>(null);
  const reread: Reread = async (doubt) => (await readerRef.current?.(doubt)) ?? { type: 'offline' };
  const top = useRef<HTMLDivElement>(null);
  const steady = useSteady(top, head === null || head === 'gone' ? null : `${head.runner.name.ja}/${head.runner.name.romaji}/${head.totals.shown}`);
  return (
    <div data-person="" tabIndex={-1}>
      <div ref={top} onClickCapture={steady} className={styles.person}>
        <Up to={recordsAt({ list: spot.list })} name={spot.list === 'hidden' ? '隠してある人' : '記録・利用者'} />
        {head === null || head === 'gone' ? (
          <h1 className={styles.title}>走者</h1>
        ) : (
          <>
            <Who head={head} />
            <div className={styles.turns}>
              <Rename id={id} name={head.runner.name} draft={draft} write={(next) => write(id, next)} reread={reread} dids={dids} />
              <HideAll id={id} ja={head.runner.name.ja} totals={head.totals} reread={reread} dids={dids} />
            </div>
          </>
        )}
      </div>
      {head === 'gone' ? (
        <p className={styles.none}>{`番号 ${id} の走者は、いません`}</p>
      ) : (
        <Segmented label="記録の様子" hideLabel value={state} onChange={setState} options={STATES.map((one) => ({ value: one, label: head === null ? STATE_NAMES[one] : `${STATE_NAMES[one]} ${head.totals[one]}` }))} />
      )}
      <Part key={state} id={id} state={state} spot={{ ...spot, runner: id }} active={active} dids={dids} tell={setHead} readerRef={readerRef} />
    </div>
  );
}

/** だれか。 */
function Who({ head: { runner, accountId, seat, nameOutdated } }: { head: Head }) {
  return (
    <>
      <h1 className={styles.title}>
        <bdi>{runner.name.ja}</bdi>
        {`（${runner.name.romaji}）`}
      </h1>
      <p className={styles.targets}>
        <span>
          走者 <span className={styles.code}>{runner.id}</span>
        </span>
        <span>{accountId === null ? 'アカウントなし' : <>アカウント <span className={styles.code}>{accountId}</span></>}</span>
        {seat ? <span>本人は、まだ入っていません</span> : null}
      </p>
      {nameOutdated === false ? null : <p className={styles.mark}>{nameOutdated ? '名前が、管理者が直す前のものに、戻っています。隠してある記録を見せる前に、直してください。' : '名前が、管理者が直す前のものに戻っているかは、分かりません。'}</p>}
    </>
  );
}

const isSame = (a: NameDraft, b: NameDraft) => a.ja === b.ja && a.romaji === b.romaji;

/** 名前を直す。送る「見た名前」は、いつも、いま見えている名前。 */
function Rename({ id, name, draft, write, reread, dids }: { id: string; name: NameDraft; draft: Draft | null; write: (draft: Draft | null) => void; reread: Reread; dids: Dids }) {
  const call = useCall();
  const staying = useStill();
  const [going, setGoing] = useState(false);
  const fresh = useFresh(`${draft === null}/${name.ja}/${name.romaji}`);
  const box = useRef<HTMLDivElement>(null);
  const was = useRef(draft === null);
  // 開いたら、はじめの欄に。閉じたら、開いたボタンに。
  useEffect(() => {
    const isShut = draft === null;
    if (was.current !== isShut) box.current?.querySelector<HTMLElement>(isShut ? 'button' : 'input')?.focus({ preventScroll: true });
    was.current = isShut;
  }, [draft]);
  const to = draft === null ? null : nameIn(draft.now);
  const isReady = to !== null && !isSame(to, name);
  const go = async () => {
    if (!isReady || going) return;
    clearFail(CARD);
    setGoing(true);
    const still = staying();
    const reply = await call((client, options) => client.api.admin.runners.name.$post({ json: { id, seen: { ja: name.ja, romaji: name.romaji }, name: to } }, options), true);
    const isDone = reply.type === 'ok' && 'renamed' in reply.body;
    const now = isDone ? null : await reread(reply.type === 'offline'); // 答えだけが来なかったのかもしれない
    setGoing(false);
    if (isDone || (reply.type === 'offline' && now?.type === 'ok' && !('refused' in now.body) && isSame(now.body.runner.name, to))) {
      dids.tell({ what: 'named', runner: id, name: to });
      write(null);
      if (isDone) void reread(); // 直す前の名前に戻っている印が、消える
      notify({ text: '名前を直しました' });
    } else if (reply.type !== 'ok') tellMiss('名前を直すことが', reply, still, CARD);
    else if ('refused' in reply.body && reply.body.refused === 'changed') notify({ tone: 'fail', key: CARD, still, text: '名前が、ほかで変わっていました。いまの名前を見てから、もう1度、押してください。' });
  };
  return (
    <div ref={box} className={styles.rename}>
      {draft === null ? (
        <Button size="s" tone="quiet" onClick={({ timeStamp }) => fresh(timeStamp) || write({ now: name, from: name })}>
          名前を直す
        </Button>
      ) : (
        <>
          <NameFields value={draft.now} onChange={(now) => write({ ...draft, now })} onEnter={() => void go()} />
          <p className={styles.note}>すぐに、どの記録でも、この名前になります。本人に、直したことを知らせます。本人は、また変えられます。</p>
          {isSame(draft.from, name) ? null : <p className={styles.mark}>書いているあいだに、いまの名前が、変わりました。</p>}
          <p className={styles.does}>
            <Button pending={going} aria-disabled={!isReady || undefined} onClick={({ timeStamp }) => fresh(timeStamp) || void go()}>
              この名前に直す
            </Button>
            <Button tone="ghost" aria-disabled={going || undefined} onClick={({ timeStamp }) => going || fresh(timeStamp) || write(null)}>
              やめる
            </Button>
          </p>
        </>
      )}
    </div>
  );
}

/** 今ある記録を、まとめて隠す。まとめて見せる道は、無い。 */
function HideAll({ id, ja, totals: { shown, dropped }, reread, dids }: { id: string; ja: string; totals: Ones['totals']; reread: Reread; dids: Dids }) {
  const call = useCall();
  const [open, setOpen] = useState(false);
  const [going, setGoing] = useState(false);
  const [told, setTold] = useState<string | null>(null);
  const some = shown + dropped > 0;
  const go = async () => {
    setGoing(true);
    setTold(null);
    const reply = await call((client, options) => client.api.admin.runners.hide.$post({ json: { id } }, options), true);
    const done = reply.type === 'ok' && 'hidden' in reply.body ? reply.body.hidden : null;
    if (done !== null) dids.tell({ what: 'all-hidden', runner: id });
    const now = await reread(reply.type === 'offline');
    setGoing(false);
    const isThrough = done !== null || (reply.type === 'offline' && shown > 0 && now.type === 'ok' && !('refused' in now.body) && now.body.totals.shown === 0);
    if (!isThrough && reply.type !== 'ok') {
      const why = missWord(reply);
      return setTold(why === null ? null : `${reply.type === 'offline' ? '隠せたか、分かりません。' : '隠せませんでした。'}${why}`);
    }
    if (isThrough && done === null) dids.tell({ what: 'all-hidden', runner: id });
    setOpen(false);
    if (isThrough) notify({ text: done === null ? 'まとめて隠しました' : done === 0 ? '隠す記録は、もうありませんでした' : `${done}件を、隠しました` });
  };
  const close = () => {
    setOpen(false);
    if (told !== null) void reread(true); // 待ちきれなかった操作が、あとから効いたかもしれない
  };
  return (
    <p className={styles.does}>
      <Button size="s" tone="quiet" aria-disabled={!some || undefined} onClick={() => some && (setTold(null), setOpen(true))}>
        まとめて隠す
      </Button>
      <Sure what={`${id}.${shown}.${dropped}`} open={open} title={`この人の記録を、${shown}件 まとめて隠しますか`} act="まとめて隠す" told={told} going={going} close={close} go={() => void go()}>
        <ul className={styles.checks}>
          <li>
            <bdi>{ja}</bdi>
            {` の、載っている ${shown}件を隠します。すぐに、だれにも見えなくなります。`}
          </li>
          {dropped > 0 ? <li>{`本人が取り下げてある ${dropped}件も、隠します。`}</li> : null}
          <li>これから載る記録と、確認待ちの申請には、効きません。</li>
          <li>本人に、隠したことを知らせます。まとめて見せることは、できません。見せるときは、1件ずつです。</li>
        </ul>
      </Sure>
    </p>
  );
}

/** 1つの分けの、一覧。tell：読めた分の頭を、上に渡す。 */
function Part({ id, state, spot, active, dids, tell, readerRef }: { id: string; state: State; spot: Spot; active: boolean; dids: Dids; tell: (head: Head | 'gone') => void; readerRef: RefObject<Reread | null> }) {
  const call = useCall();
  const send = useMemo(() => (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.runners.records.$get({ query: { id, state } }, options), [id, state]);
  const { body, miss, again, change } = useRead(send, joined);
  useReturn(active, again);
  useLayoutEffect(() => {
    readerRef.current = again;
  }, [readerRef, again]);
  useLayoutEffect(() => {
    if (body !== null) tell('refused' in body ? 'gone' : body);
  }, [body, tell]);
  useEffect(() => dids.hear((did) => change((was) => applied(was, did, Date.now()))), [dids, change]);
  const move = useMove(dids);
  const press = useTold();
  /** 数だけを、読み直す（行は、動かさない）：ほかで済んでいた分は、手元の数から引くと、ずれる。 */
  const turn = useRef(0);
  const recount = async () => {
    const mine = ++turn.current;
    const now = await call(send);
    if (mine === turn.current && now.type === 'ok') change((was) => ('refused' in was || 'refused' in now.body ? was : { ...was, totals: now.body.totals }));
  };
  const act = async (what: Move, one: One) => {
    const say = press();
    const mark: Mark = one;
    const moved = await move(what, mark);
    const name = `${exact(one.summary.totalMs)} の記録`;
    say(name, what, moved);
    if (moved.how === 'done') {
      announce(`${name}を、${what === 'hide' ? '隠しました' : 'また見せました'}`);
      void recount();
    } else void again(moved.how === 'missed' && moved.miss.type === 'offline');
  };
  const [reading, setReading] = useState(false);
  /** 続きを、読めなかった訳。 */
  const [lost, setLost] = useState<string | null>(null);
  const more = async (after: string) => {
    setLost(null);
    setReading(true);
    const reply = await call((client, options) => client.api.admin.runners.records.$get({ query: { id, state, after } }, options));
    setReading(false);
    if (reply.type !== 'ok') {
      const why = missWord(reply);
      return setLost(why === null ? null : `続きを、読めませんでした。${why}`);
    }
    const next = reply.body;
    if ('refused' in next) return void again();
    change((was) => ('refused' in was || was.next !== after ? was : longer(was, next)));
  };
  const unread = miss === null ? null : <Unread what="この人の記録" miss={miss} again={again} />;
  if (body === null) return unread ?? <Waiting />;
  if ('refused' in body) return unread;
  const { records, next, totals } = body;
  return (
    <>
      {unread}
      {records.length === 0 ? (
        <p className={styles.none}>{`${STATE_NAMES[state]}記録は、ありません`}</p>
      ) : (
        <SteadyList aria-label={`${STATE_NAMES[state]}記録`} className={styles.rows}>
          {records.map((one) => (
            <Row key={one.id} one={one} at={recordsAt({ ...spot, record: one.id })} act={state === 'shown' ? (what) => act(what, one) : null} />
          ))}
        </SteadyList>
      )}
      {next === null ? null : (
        <>
          <p role="status" className={styles.note}>{`${totals[state]}件のうち、新しく載ったほうから ${records.length}件を出しています`}</p>
          <Button tone="quiet" pending={reading} onClick={() => void more(next)}>
            もっと古い分を読む
          </Button>
        </>
      )}
      <p role="alert" className={styles.why}>
        {lost}
      </p>
    </>
  );
}

/** 1件の行。act：ここで隠せる分け（隠したら、同じ所で、また見せられる）。行は、読み直すまで、動かさない。 */
function Row({ one, at, act }: { one: One; at: string; act: ((what: Move) => Promise<void>) | null }) {
  const [going, setGoing] = useState(false);
  const fresh = useFresh(String(one.hidden));
  const line = useRef<HTMLLIElement>(null);
  const stop = useStop(line, String(one.hidden));
  const { summary, hidden, hiddenAt, dropped, fixing } = one;
  const time = exact(summary.totalMs);
  const isHeld = hidden && fixing;
  const press = async () => {
    stop();
    setGoing(true);
    await act?.(hidden ? 'show' : 'hide');
    setGoing(false);
  };
  const about = [
    factsOf(summary),
    dropped !== null && `${momentWord(dropped.at)} に取り下げた`,
    hidden && (hiddenAt === null ? '隠してある' : `${momentWord(hiddenAt)} に隠した`),
    fixing && (isHeld ? '直す申請が待っているあいだは、見せられない' : '直す申請が待っている'),
  ];
  return (
    <li ref={line} tabIndex={-1} className={styles.row}>
      <p className={styles.line}>
        <Link to={at} className={`${styles.link} ${styles.name}`}>
          {time}
        </Link>{' '}
        <span className={styles.about}>{about.filter((word) => word !== false).join('・')}</span>
      </p>
      {act === null ? null : (
        <Button key={String(hidden)} size="s" className={styles.turn} pending={going} aria-disabled={isHeld || undefined} aria-label={`${time} の記録を${hidden ? '見せる' : '隠す'}`} onClick={({ timeStamp }) => isHeld || fresh(timeStamp) || void press()}>
          {hidden ? '見せる' : '隠す'}
        </Button>
      )}
    </li>
  );
}
