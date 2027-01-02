// 1件の記録（DK-0135・DK-0203。MOD-DEC-0006）：動画と中身を見て、隠す・また見せる・消す。隠すのは、いちばん押しやすい所で、すぐに。消すのは、離して置き、確かめてから。
import { sourceUrl } from '@eliterundb/domain';
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Waiting } from '../../frame/says.tsx';
import { Link } from '../../navigation/link.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { nowhere } from '../../ui/hand-off.ts';
import { notify } from '../../ui/notice-list.ts';
import { useSteady } from '../../ui/steady.ts';
import { Time } from '../../ui/time.tsx';
import styles from './admin.module.css';
import { CARD, missWord, useRead, useStill } from './desk.ts';
import { type Dids, type Move, readOne, useMove, useStop, useTold } from './dids.ts';
import { dayWord } from './log-words.ts';
import { Sure, Unread } from './parts.tsx';
import { momentWord, risksOf, stateWord } from './record-words.ts';
import { exact, extrasOf, outlineOf, type Whole } from './request-words.ts';
import { Facts, Film, Twins, TWINS, useWholes } from './requests.tsx';
import { recordsAt, requestAt, type Spot } from './spot.ts';
import { Up } from './up.tsx';

export function Single({ id, spot, dids }: { id: string; spot: Spot; dids: Dids }) {
  const send = useMemo(() => readOne(id), [id]);
  const { body, miss, doubt, again, change } = useRead(send);
  /** ここで消した。 */
  const [erased, setErased] = useState(false);
  useEffect(
    () =>
      dids.hear((did) => {
        if (did.what !== 'hidden' || did.id !== id) return;
        change((was) => ('refused' in was || was.record === null ? was : { ...was, record: { ...was.record, hidden: did.hidden }, outdated: false }));
      }),
    [dids, change, id],
  );
  const up = spot.runner === undefined ? <Up to={recordsAt({ list: spot.list })} name={spot.list === 'hidden' ? '隠してある人' : '記録・利用者'} /> : <Up to={recordsAt({ list: spot.list, runner: spot.runner })} name="この人の記録" />;
  const unread = miss === null ? null : <Unread what="この記録" miss={miss} again={again} />;
  const isGone = erased || (body !== null && 'refused' in body);
  const over = useRef<HTMLParagraphElement>(null);
  // 見ていた1件が無くなったら、押した操作も、確かめの窓も、一緒に消える。焦点は、そう言う1行に。
  const had = useRef(false);
  useLayoutEffect(() => {
    if (isGone && had.current && nowhere()) over.current?.focus({ preventScroll: true });
    had.current = body !== null && !isGone;
  }, [isGone, body]);
  if (body === null || isGone || 'refused' in body) {
    return (
      <>
        {up}
        <h1 className={styles.title}>記録</h1>
        {isGone ? <p ref={over} role="status" tabIndex={-1} className={styles.none}>{erased ? 'この記録を、消しました' : `番号 ${id} の記録も、申請も、ありません`}</p> : (unread ?? <Waiting />)}
      </>
    );
  }
  return (
    <>
      {up}
      <Open id={id} whole={body} doubt={doubt} spot={spot} dids={dids} again={again} gone={() => setErased(true)} />
      {unread}
    </>
  );
}

type OpenProps = { id: string; whole: Whole; doubt: boolean; spot: Spot; dids: Dids; again: (doubt?: boolean) => Promise<unknown>; gone: () => void };

function Open({ id, whole, doubt, spot, dids, again, gone }: OpenProps) {
  const { record, request, owner, sameVideo, source } = whole;
  const wholes = useWholes();
  const { reread } = wholes;
  useEffect(() => {
    for (const twin of sameVideo.slice(0, TWINS)) reread(twin.id);
  }, [sameVideo, reread]);
  const revision = record?.revision ?? null;
  const box = useRef<HTMLDivElement>(null);
  const steady = useSteady(box, `${revision}.${record?.hidden}`);
  const content = record?.content ?? request?.content;
  const runner = owner?.runner ?? null;
  useChanged(revision);
  if (content === undefined) return null;
  const now = outlineOf(content);
  const { totalMs } = now.summary;
  const name = runner?.name.ja ?? '名前なし';
  /** 動画と見くらべるもの。 */
  const seen = (
    <div className={styles.seen}>
      <Time ms={totalMs} digits={2} className={styles.total} />
      <Twins any={false} whole={whole} held={wholes.held} />
      <Facts runner={runner} fixes={false} now={now} whole={whole} extras={extrasOf(content, record === null && request !== null && request.route !== null)} />
      <dl className={styles.facts}>
        <dt>番号</dt>
        <dd className={styles.code}>{id}</dd>
        {record === null ? null : (
          <>
            <dt>載った日</dt>
            <dd>{dayWord(record.publishedAt)}</dd>
          </>
        )}
        {source === null ? null : (
          <>
            <dt>もとの記録</dt>
            <dd>
              {/* 規格外：外のサイトへ、別のタブで */}
              <a href={sourceUrl(source)} target="_blank" rel="noopener noreferrer" className={styles.link}>
                speedrun.com
              </a>
            </dd>
          </>
        )}
      </dl>
    </div>
  );
  return (
    <>
      <h1 className={styles.title}>
        <bdi>{name}</bdi>
        {`　${exact(totalMs)}`}
      </h1>
      <div ref={box} onClickCapture={steady} data-record="">
        <div className={styles.request}>
          <div className={styles.film}>
            <Film name={name} now={now} was={null} />
          </div>
          {record === null ? (
            <>
              <div className={styles.acts}>
                <Asking id={id} request={request} />
              </div>
              {seen}
            </>
          ) : (
            <Acts id={id} record={record} whole={whole} doubt={doubt} runner={runner === null ? null : recordsAt({ list: spot.list, runner: runner.id })} dids={dids} again={again} gone={gone}>
              {seen}
            </Acts>
          )}
        </div>
      </div>
    </>
  );
}

/** 見ているあいだに、中身が替わったことを言う。 */
function useChanged(revision: number | null) {
  const staying = useStill();
  const before = useRef(revision);
  useEffect(() => {
    const was = before.current;
    before.current = revision;
    if (was !== null && revision !== null && was !== revision) notify({ tone: 'fail', key: CARD, still: staying(), text: 'この記録は、中身が変わりました。もう1度見てから、押してください。' });
  }, [revision, staying]);
}

/** まだ載っていない申請。 */
function Asking({ id, request }: { id: string; request: Whole['request'] }) {
  if (request === null) return null;
  return request.declined === null ? (
    <p className={styles.barred}>
      まだ載っていない、確認待ちの申請です。
      <Link to={requestAt(id)} className={styles.link}>
        確認待ちで開く
      </Link>
    </p>
  ) : (
    <p className={styles.barred}>{`まだ載っていない申請です。${momentWord(request.declined.at)} に、断りました。本人が出し直すと、確認待ちに並びます。`}</p>
  );
}

type ActsProps = { id: string; record: NonNullable<Whole['record']>; whole: Whole; doubt: boolean; runner: string | null; dids: Dids; again: OpenProps['again']; gone: () => void; children: ReactNode };

/** いまの様子と、操作。「隠す」と「見せる」は、同じ所で替わる。「消す」は、見くらべるもの（children）の下に、離して置く。 */
function Acts({ id, record, whole, doubt, runner, dids, again, gone, children }: ActsProps) {
  const { hidden, dropped, revision } = record;
  const move = useMove(dids);
  const press = useTold();
  const [doing, setDoing] = useState<Move | null>(null);
  /** 確かめの窓。open：閉じていくあいだも、中身を残す。 */
  const [asking, setAsking] = useState<{ readonly what: 'show' | 'erase'; readonly open: boolean; readonly told: string | null }>({ what: 'show', open: false, told: null });
  const fresh = useFresh(`${hidden}.${revision}`);
  const box = useRef<HTMLDivElement>(null);
  const stop = useStop(box, String(hidden));
  const isFixing = whole.request?.fixes === true && whole.request.declined === null;
  const risks = hidden ? risksOf(whole) : [];
  const ask = (what: 'show' | 'erase') => setAsking({ what, open: true, told: null });
  const close = () => setAsking((was) => ({ ...was, open: false }));
  const run = async (what: Move) => {
    if (doing !== null) return;
    const say = press();
    stop();
    setDoing(what);
    setAsking((was) => ({ ...was, told: null }));
    const moved = await move(what, { id, revision });
    setDoing(null);
    if (moved.how === 'done' && what === 'erase') {
      close();
      return gone();
    }
    void again(moved.how === 'missed' && moved.miss.type === 'offline'); // 隠した記録の中身が、直す前のものかは、読み直すと分かる
    if (moved.how === 'missed' && asking.open) {
      const why = missWord(moved.miss);
      return setAsking((was) => ({ ...was, told: why === null ? null : `${moved.miss.type === 'offline' ? `${what === 'erase' ? '消せた' : '見せられた'}か、分かりません。` : `${what === 'erase' ? '消せ' : '見せられ'}ませんでした。`}${why}` }));
    }
    close();
    say('この記録', what, moved);
  };
  const isErasing = asking.what === 'erase';
  return (
    <>
      <div ref={box} role="group" aria-label="いまの様子と操作" tabIndex={-1} className={styles.acts}>
        <p role="status" className={styles.state}>
          {doubt ? '隠れているか、分かりません' : stateWord(record)}
        </p>
        {hidden && isFixing ? (
          <p className={styles.barred}>
            直す申請が待っているので、まだ見せられません。先に、その申請を、承認するか、断ってください。
            <Link to={requestAt(id)} className={styles.link}>
              確認待ちで開く
            </Link>
          </p>
        ) : (
          <Button key={String(hidden)} tone={hidden ? 'line' : 'main'} className={styles.big} pending={doing === 'hide' || doing === 'show'} aria-disabled={doing !== null || undefined} onClick={({ timeStamp }) => doing !== null || fresh(timeStamp) || (hidden && risks.length > 0 ? ask('show') : void run(hidden ? 'show' : 'hide'))}>
            {hidden ? 'また見せる' : '隠す'}
          </Button>
        )}
        <p className={styles.note}>{hidden ? '見せると、すぐに、みんなに見えます。本人に、見せたことを知らせます。' : 'すぐに、だれにも見えなくなります。本人に、隠したことを知らせます。あとで、また見せられます。'}</p>
        {risks.map((risk) => (
          <p key={risk} className={styles.mark}>
            {risk}
          </p>
        ))}
        {hidden && whole.nameOutdated !== false && runner !== null ? (
          <Link to={runner} className={styles.link}>
            この人の名前を直す
          </Link>
        ) : null}
        {dropped === null ? null : <p className={styles.note}>{`${momentWord(dropped.at)} に、本人が取り下げました。${dropped.erasing ? 'いま、消しています。' : `${dayWord(dropped.dueAt)}に消えます。それまでは、本人が戻せます。`}${hidden ? '隠してあるあいだは、戻しても、見えません。' : ''}`}</p>}
        {!hidden && isFixing ? (
          <p className={styles.note}>
            直す申請が、待っています。
            <Link to={requestAt(id)} className={styles.link}>
              確認待ちで開く
            </Link>
          </p>
        ) : null}
      </div>
      {children}
      <p className={styles.erase}>
        <Button size="s" tone="ghost" aria-disabled={doing !== null || undefined} onClick={({ timeStamp }) => doing !== null || fresh(timeStamp) || ask('erase')}>
          この記録を消す
        </Button>
      </p>
      <Sure
        what={`${asking.what}.${revision}.${hidden}`}
        open={asking.open}
        title={isErasing ? 'この記録を消しますか' : 'このまま、見せますか'}
        act={isErasing ? '消す' : '見せる'}
        told={asking.told}
        going={doing !== null}
        close={() => {
          close();
          if (asking.told !== null) void again(true); // 待ちきれなかった操作が、あとから効いたかもしれない
        }}
        go={() => void run(asking.what)}
      >
        <ul className={styles.checks}>
          {(isErasing ? ['消すと、戻せません。', ...(hidden ? [] : ['見えなくするだけなら、先に「隠す」を使ってください。隠した記録は、また見せられます。']), ...(isFixing ? ['待っている直す申請も、一緒に消えます。'] : []), '本人に、消したことを知らせます。'] : [...risks, '見せると、すぐに、みんなに見えます。本人に、見せたことを知らせます。']).map((word) => (
            <li key={word}>{word}</li>
          ))}
        </ul>
      </Sure>
    </>
  );
}
