// 自分のルート1つを見る（DK-0219）。見るのは、いつも、いまのルート。直しかけは、そばの行で知らせて、続きから直せる。
import { addressOf, ownId, plannedTotal, routeSegments, type RouteDraft, type RouteStop } from '@eliterundb/domain';
import { useRef, useState } from 'react';
import { useDevice } from '../../app/device.tsx';
import { whenWord } from '../../frame/band-words.ts';
import type { MapShown } from '../../map/stage.ts';
import { useName } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import type { Ran, RouteState, RouteView } from '../../routes/route-drafts.ts';
import { buttonClass } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { EditIcon } from '../../ui/icons.tsx';
import { Time } from '../../ui/time.tsx';
import { useRoute, WorkBody, WorkSubs } from '../../workspace/body.tsx';
import { outer } from '../../workspace/route-pick.ts';
import { useHalf } from '../../workspace/workspace.tsx';
import { Absent, Close, Drop, LostNotes, Note, Notes, Unreadable } from './beside.tsx';
import { eraseRoute } from './erase.ts';
import { Itinerary } from './itinerary.tsx';
import { More } from './more.tsx';
import styles from './routes.module.css';
import { spreadWord } from './says.ts';
import { LIST, NO_LOST, UNREADABLE, useBeside, useCalm, useKeptFocus, useLeave, useLost, useMaps, useOwnRoute, useStuck } from './use-routes.ts';

const NO_STOPS: readonly RouteStop[] = [];

export function View({ own }: { own: string }) {
  const { records } = useDevice();
  const live = useOwnRoute(own);
  /** 自分で消して、一覧へ戻るまでのあいだ、見せておく姿（「消してあります」を、ちらつかせない）。 */
  const [held, setHeld] = useState<RouteView | null>(null);
  const view = held ?? (live === UNREADABLE ? null : live);
  const route = view?.route ?? null;
  const version = view?.version ?? null;
  const stops = version?.stops ?? NO_STOPS;
  const { pick, choose, leg } = useRoute(view === undefined ? null : { id: own, version: version?.id ?? '', stops });
  const lost = useLost(route?.id ?? null) ?? NO_LOST;
  const { ran, missed, unsent } = useBeside(route);
  const isLate = useStuck() !== null && unsent;
  const [isAll, setAll] = useState(false);
  const named = useRef<HTMLSpanElement>(null);
  const maps = useMaps();
  const leave = useLeave();
  useName(route?.name ?? null);
  useKeptFocus();

  const { isWide } = useHalf();
  const ongoing = view?.ongoing ?? [];
  const [newest, ...older] = ongoing;
  // 行程の上と、下の操作には、あとから届く物がある。届くと、押すつもりの無い操作が、指の下に来る。一覧の行を続けて押した、2度めも、ここで止まる。
  const calm = useCalm(view === undefined ? '' : JSON.stringify([route?.name, version?.id, ongoing.map(({ id }) => id), lost.map(({ from, n }) => [from, n]), isAll, missed, isLate, ran?.count, maps.length]));
  const edit = (draft?: string) => addressOf('huntRouteEdit', { id: own, query: { draft: draft === undefined ? null : ownId(draft) } });
  const erase = async () => {
    if (!view) return;
    setHeld(view);
    try {
      await eraseRoute(records, view.route);
    } catch (error) {
      setHeld(null);
      throw error;
    }
    leave();
  };
  const sums = version || newest ? <Sums stops={version?.stops ?? null} ran={ran} draft={newest ?? null} maps={maps} /> : null;
  return (
    <WorkBody
      name="route"
      title={
        <span ref={named} className={styles.title}>
          {route?.name ?? (view === null ? 'ルート' : ' ')}
        </span>
      }
      back={LIST}
      tools={view ? <More route={view.route} version={version} named={named} onErase={erase} /> : null}
      fixed={isWide && sums ? <div onClickCapture={calm}>{sums}</div> : null}
      foot={
        newest || version ? (
          <>
            <Link to={edit(newest?.id)} className={buttonClass({ tone: 'main' })} onClick={calm}>
              <EditIcon />
              {newest ? '続きから編集' : '編集'}
            </Link>
            {newest && version ? (
              <WorkSubs>
                <Link to={edit()} className={buttonClass({ tone: 'ghost', size: 's' })} onClick={calm}>
                  いまの形から編集
                </Link>
              </WorkSubs>
            ) : null}
          </>
        ) : null
      }
    >
      <div onClickCapture={calm}>
        {/* 下の板は低いので、行程と一緒に流す（留めると、主な操作が、板の下に切れる）。 */}
        {isWide ? null : sums}
        {live === UNREADABLE ? <Unreadable /> : view === null ? <Absent own={own} /> : null}
        {view && (older.length > 0 || lost.length > 0 || missed || isLate) ? (
          <Notes name="このルートのこと">
            {older.map((draft) => (
              <Note
                key={draft.id}
                acts={
                  <>
                    <Drop draft={draft} />
                    <Link to={edit(draft.id)} aria-label={`直しかけ（${whenWord(draft.createdAt)}）の続きから編集`} className={buttonClass({ tone: 'ghost', size: 's' })}>
                      続きから
                    </Link>
                  </>
                }
              >
                <b>別の直しかけ</b> {whenWord(draft.createdAt)}
              </Note>
            ))}
            <LostNotes lost={lost} isAll={isAll} onAll={() => setAll(true)} />
            {missed ? <Missed missed={missed} /> : null}
            {isLate ? <Note>ほかの端末には、まだ届いていません</Note> : null}
          </Notes>
        ) : null}
        {view && !version ? <Empty>行程が、まだこの端末に届いていません</Empty> : null}
        {version && stops.length === 0 ? <Empty>まだ、行程がありません</Empty> : null}
        {pick && stops.length > 0 ? <Itinerary stops={stops} pick={pick} onLeg={leg} onStop={(at) => choose(pick.kind === 'stop' && pick.at === at ? outer(pick, stops) : { kind: 'stop', at })} mapName={(id) => maps.find((map) => map.id === id)?.name} /> : null}
      </div>
    </WorkBody>
  );
}
/** 題の下の数：区間・予定敵数・通る地図と階・直しかけ・走った記録。stops が null なら、まだ届いていない。 */
function Sums({ stops, ran, draft, maps }: { stops: readonly RouteStop[] | null; ran: Ran | null; draft: RouteDraft | null; maps: MapShown['maps'] }) {
  const spread = stops && spreadWord(stops, maps);
  return (
    <div className={styles.sums}>
      {stops ? (
        <p>
          <b>{routeSegments(stops).length}</b>区間 予定 <b>{plannedTotal(stops)}</b>体{spread ? ` · ${spread}` : null}
        </p>
      ) : null}
      {draft ? (
        <p>
          <strong>直しかけ</strong> {whenWord(draft.createdAt)}
          <Drop draft={draft} />
        </p>
      ) : null}
      {ran ? (
        <p>
          {ran.count > 0 ? (
            <>
              この形で完走 <b>{ran.count}</b>回 · 最速
            </>
          ) : (
            '前の形での自己ベスト'
          )}{' '}
          <Time ms={ran.best.timing.totalMs} voice="data" className={styles.fast} />
        </p>
      ) : null}
    </div>
  );
}

/** この端末で変えたことが、ほかの端末の変更と重なって、入らなかった。中身は、アカウントの「戻す」に残っている。 */
function Missed({ missed: { what, n } }: { missed: NonNullable<RouteState['missed']> }) {
  return (
    <Note acts={<Close label="入らなかった変更の知らせを閉じる" n={n} />}>
      この端末で{what.map((one) => (one === 'version' ? '保存した内容' : '変えた名前')).join('と、')}は、ほかの端末の変更と重なって、入りませんでした。
      <Link to={addressOf('account')} className={styles.link}>
        アカウントの「戻す」
      </Link>
      で、入れ替えられます。
    </Note>
  );
}
