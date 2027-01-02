// 自分のルートの一覧（DK-0217）。1行＝名前と、選ぶのに使う数。行を指すと、その線だけを、地図に下見で出す。
import { addressOf, ownId, plannedTotal, routeSegments, type RouteDraft, type RouteId, type RouteStop } from '@eliterundb/domain';
import { type FocusEvent, type MouseEvent, type PointerEvent, useEffect, useLayoutEffect, useState } from 'react';
import { whenWord } from '../../frame/band-words.ts';
import { useHere, useSite } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import type { RouteLine } from '../../routes/route-drafts.ts';
import { buttonClass } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { SearchField } from '../../ui/field.tsx';
import { AddIcon, ForwardIcon, OwnRouteIcon, SearchIcon } from '../../ui/icons.tsx';
import { finds, searchable } from '../../ui/search-text.ts';
import { Time } from '../../ui/time.tsx';
import { useThing, WorkBody, WorkSubs } from '../../workspace/body.tsx';
import { OnMap, useSide } from '../../workspace/workspace.tsx';
import { Beaten, LostNotes, Notes, Unreadable } from './beside.tsx';
import styles from './routes.module.css';
import { isInSight, whenHere } from './says.ts';
import { NO_BEATEN, NO_LOST, UNREADABLE, useBeaten, useCalm, useKeptFocus, useLost, useMissing, useRoutes, useStuck } from './use-routes.ts';

/** 探す欄を出す数（1画面に、入りきらなくなる）。 */
const MANY = 13;
const FIND = 'routes:find';
/** 選びの無い物。地図は、前に見ていた所のまま。 */
const NOTHING = { id: 'list', version: '', start: null, read: () => null, placeOf: () => null };

export function List() {
  useThing(NOTHING);
  useKeptFocus();
  const got = useRoutes();
  const missing = useMissing(null);
  const [lostNow, beatenNow] = [useLost(null), useBeaten()];
  const [lost, beaten] = [lostNow ?? NO_LOST, beatenNow ?? NO_BEATEN];
  const [isAll, setAll] = useState(false);
  const { key } = useHere();
  const { spots } = useSite();
  /** 探している字。開いて戻ったときは、そのまま（流していた所が、ずれない）。 */
  const [typed, setTyped] = useState(() => {
    const kept = spots.kept(key, FIND);
    return typeof kept === 'string' ? kept : '';
  });
  const find = (next: string) => {
    setTyped(next);
    setShown(null);
    spots.keep(key, FIND, next);
  };
  /** 下見の行。指したまま行が消えると、離れた知らせが来ないので、線は、いま並んでいる行から引く。 */
  const [shown, setShown] = useState<RouteId | null>(null);
  // 知らせも読めてから、出す：先に出すと、知らせだけが残った端末で、「まだルートがありません」が、一度見える。
  const isRead = got !== undefined && got !== UNREADABLE && lostNow !== undefined && beatenNow !== undefined;
  const { lines, fresh } = isRead ? got : NONE;
  const isBare = isRead && lines.length + fresh.length + lost.length + beaten.length === 0;
  // 行は、あとから届く。届くと、並びが下がり、押すつもりの無い操作が、指の下に来る。
  const calm = useCalm(isRead ? JSON.stringify([beaten.map(({ id }) => id), lost.map(({ from, n }) => [from, n]), isAll, fresh.map(({ id }) => id), lines.map(({ route }) => route.id)]) : null);
  // 探しているあいだに、欄の要らない数に減っても、打った字は、残して効かせる。
  const isLong = lines.length >= MANY || typed !== '';
  const found = typed === '' ? lines : lines.filter(({ route }) => finds([searchable(route.name)], searchable(typed)));
  const isNone = isRead && !isBare && typed !== '' && found.length === 0;
  return (
    <WorkBody
      name="list"
      title="自分のルート"
      fixed={isLong ? <SearchField label="名前で探す" value={typed} onChange={find} /> : null}
      foot={
        !isRead || (isBare && !missing) ? null : isBare && !missing?.waiting ? (
          <Ways />
        ) : (
          <>
            <Link to={addressOf('huntRouteNew')} className={buttonClass({ tone: 'main' })}>
              <AddIcon />
              新しく作る
            </Link>
            <WorkSubs>
              <Link to={addressOf('routes')} className={buttonClass({ tone: 'ghost', size: 's' })}>
                <SearchIcon size="s" />
                公開ルートを探す
              </Link>
            </WorkSubs>
          </>
        )
      }
    >
      {got === UNREADABLE ? <Unreadable /> : null}
      <div onClickCapture={calm}>
        {isBare && missing ? missing.waiting ? <Waiting /> : <Bare /> : null}
        {lost.length + beaten.length > 0 ? (
          <Notes name="ルートの知らせ">
            {beaten.map((route) => (
              <Beaten key={route.id} route={route} />
            ))}
            <LostNotes lost={lost} isAll={isAll} onAll={() => setAll(true)} />
          </Notes>
        ) : null}
        {lines.length + fresh.length > 0 ? (
          <ul className={styles.list}>
            {typed === '' ? fresh.map((draft) => <Fresh key={draft.id} draft={draft} />) : null}
            {found.map((line) => (
              <Row key={line.route.id} line={line} onShow={setShown} />
            ))}
          </ul>
        ) : null}
      </div>
      {isNone && missing ? <Empty>{missing.waiting ? `いま届いている中に、「${typed}」に合うルートは、ありません` : `「${typed}」に合うルートは、ありません`}</Empty> : null}
      {!isBare && isRead && missing?.waiting ? <Remaining /> : null}
      <p role="status" className="sr-only">
        {typed === '' || !isRead ? '' : `${found.length}件`}
      </p>
      <Preview stops={found.find(({ route }) => route.id === shown)?.version?.stops ?? null} />
    </WorkBody>
  );
}
const NONE = { lines: [], fresh: [] } as const;

const Sum = ({ stops }: { stops: readonly RouteStop[] }) => (
  <>
    <b>{routeSegments(stops).length}</b>区間 予定 <b>{plannedTotal(stops)}</b>体
  </>
);

/** 前の画面を続けて2度押した、2度めは、受けない（「消す」の下に、行が来る）。 */
const once = (event: MouseEvent) => event.detail > 1 && event.preventDefault();

function Row({ line, onShow }: { line: RouteLine; onShow: (id: RouteId | null) => void }) {
  const { route, version, best, isOngoing } = line;
  const show = {
    // 指で押す機械では、下見は無い（押せば、開く）。
    onPointerEnter: (event: PointerEvent) => event.pointerType === 'mouse' && onShow(route.id),
    onPointerLeave: () => onShow(null),
    onFocus: (event: FocusEvent) => event.currentTarget.matches(':focus-visible') && onShow(route.id),
    onBlur: () => onShow(null),
  };
  return (
    <li>
      <Link to={addressOf('huntRoutes', { id: route.id })} className={styles.row} onClick={once} {...show}>
        <span className={styles.name}>{route.name}</span>
        <span className={styles.sub}>
          {version ? <Sum stops={version.stops} /> : '中身が、まだ届いていません'}
          {isOngoing ? (
            <>
              {' · '}
              <strong>直しかけ</strong>
            </>
          ) : null}
        </span>
        {best ? (
          <span className={styles.best}>
            <span className="sr-only">自己ベスト </span>
            <Time ms={best.timing.totalMs} className="text-fig-s" />
          </span>
        ) : null}
        <ForwardIcon size="s" className={styles.go} />
      </Link>
    </li>
  );
}

/** まだルートになっていない、書きかけ。 */
function Fresh({ draft: { id, stops, createdAt } }: { draft: RouteDraft }) {
  return (
    <li>
      <Link to={addressOf('huntRouteNew', { query: { draft: ownId(id) } })} className={styles.row} onClick={once}>
        <span className={styles.name}>新しいルート（書きかけ）</span>
        <span className={styles.sub}>
          <Sum stops={stops} /> · {whenWord(createdAt)}
        </span>
        <ForwardIcon size="s" className={styles.go} />
      </Link>
    </li>
  );
}

/** 下見の線。地図は動かさないので、いま見えている所に無ければ、そう言う。 */
function Preview({ stops }: { stops: readonly RouteStop[] | null }) {
  const side = useSide();
  const [isOut, setOut] = useState(false);
  // 離れるときに消すのは、塗る前に（あとからだと、次の本文が出した線を消す）。
  useLayoutEffect(() => {
    if (!side || !stops) return undefined;
    side.route.show({ stops, range: null, chosen: null, mode: 'look', next: null, others: NO_OTHERS });
    return () => side.route.show({ stops: NO_STOPS, range: null, chosen: null, mode: 'look', next: null, others: NO_OTHERS });
  }, [side, stops]);
  useEffect(() => {
    if (!side || !stops) return undefined;
    const see = () => {
      const look = side.stage.look();
      setOut(look !== null && !isInSight(stops, look));
    };
    see();
    const end = side.stage.onRest(see);
    return () => {
      end();
      setOut(false);
    };
  }, [side, stops]);
  return isOut ? (
    <OnMap>
      <p data-out className={styles.out}>
        いま見えている所の外にあります
      </p>
    </OnMap>
  ) : null;
}
const NO_STOPS: readonly RouteStop[] = [];
const NO_OTHERS: readonly (readonly RouteStop[])[] = [];

/** 1つも無い：2つの始め方を、どちらも、はっきり出す。 */
function Ways() {
  return (
    <>
      <Link to={addressOf('huntRouteNew')} className={buttonClass({ tone: 'main' })}>
        <AddIcon />
        地図で作る
      </Link>
      <Link to={addressOf('routes')} className={buttonClass({ tone: 'line', className: styles.way })}>
        <SearchIcon />
        公開ルートから選ぶ
      </Link>
    </>
  );
}
const Bare = () => (
  <div className={styles.bare}>
    <p className={styles.lead}>
      <OwnRouteIcon />
      まだルートがありません
    </p>
    <p>走る順を、地図に置いて作ります。公開ルートから始めることもできます。</p>
  </div>
);
/** ほかの端末の分を、まだ受け取り終えていない：「無い」とは、言わない。 */
function Waiting() {
  const stuck = useStuck();
  return (
    <div className={styles.bare}>
      <p role="status" className={styles.lead}>
        <OwnRouteIcon />
        {stuck === null ? 'ほかの端末のルートを、受け取っています' : 'ルートを、まだ受け取れていません'}
      </p>
      {stuck === null ? null : <p>{whenHere(stuck)}</p>}
    </div>
  );
}
/** いくつか届いたが、まだ残りがある。並びの下に（上に出すと、終わったときに、行がずれる）。 */
function Remaining() {
  const stuck = useStuck();
  return (
    <p role="status" className={styles.bare}>
      {stuck === null ? '残りのルートを、受け取っています' : `残りのルートは、まだ受け取れていません。${whenHere(stuck)}`}
    </p>
  );
}
