// 作業の場所（src/workspace/。DK-0200）の、確かめ用の本文：一覧・ルート・研究・編集。外側と地図は本物で、データと中身だけが作り物。
import { addressOf, type RouteStop } from '@eliterundb/domain';
import { type ReactNode, useEffect, useState } from 'react';
import type { MapAreaBox } from '../../src/map/area.ts';
import { MapStage, MapView } from '../../src/map/index.ts';
import { useHere, useName } from '../../src/navigation/here.ts';
import { Link } from '../../src/navigation/link.tsx';
import { Button, buttonClass } from '../../src/ui/button.tsx';
import { cx } from '../../src/ui/cx.ts';
import { useArea, useChosenRow, useRoute, useThing, WorkBody, WorkSubs } from '../../src/workspace/body.tsx';
import { putLook, useKeptLook } from '../../src/workspace/kept-look.ts';
import { pickName, type RoutePick, rowsOf } from '../../src/workspace/route-pick.ts';
import { Beside, OnMap, useHalf, WorkHalf, Workspace } from '../../src/workspace/workspace.tsx';
import { STOPS } from '../map-route.tsx';
import { SampleMaps } from '../map.tsx';
import { TALL } from './screens.tsx';

const maps = new SampleMaps(0);
/** 2つめのルート：1つめと、離れた所。3つめ：区間が多い（一覧が、長く流れる）。ワープの番号は、別にする（同じ番号だと、どれも、地図にあるそのワープの所に出る）。 */
const far = STOPS.slice(0, 7).map((stop) => ({ ...stop, ...(stop.kind === 'warp' && { warp: `far-${stop.warp}` }), at: { ...stop.at, x: stop.at.x + 9000, y: stop.at.y + 5000 } })) as RouteStop[];
const many = Array.from({ length: 24 }, (_, i) => STOPS.slice(0, 4).map((stop) => ({ ...stop, ...(stop.kind === 'warp' && { warp: `many${i}` }), at: { ...stop.at, x: stop.at.x + (i % 6) * 900, y: stop.at.y + Math.floor(i / 6) * 900 } }))).flat() as RouteStop[];
const ROUTES = new Map<string, { name: string; stops: readonly RouteStop[] }>([
  ['aaaaaaaaaaaa', { name: '試験のルート', stops: STOPS }],
  ['bbbbbbbbbbbb', { name: '離れたルート', stops: far }],
  ['cccccccccccc', { name: '区間の多いルート', stops: many }],
]);
/** 1つめのルートの、研究の本文を開く番号（研究の住所は、使う画面が決める。ここでは、一覧と同じ画面の、別の番号にしておく）。 */
const [FIRST, MANY, STUDY] = ['aaaaaaaaaaaa', 'cccccccccccc', 'eeeeeeeeeeee'];
const LIST = { to: addressOf('huntRoutes'), name: 'ルートの一覧' };

declare global {
  interface Window {
    held?: Promise<void>;
  }
}
export function Place({ children }: { children: ReactNode }) {
  return (
    <Workspace maps={maps} marks={{ what: ['waypoint', 'statue', 'domain', 'enemies'] }}>
      {children}
    </Workspace>
  );
}
/** 板の無い画面の、ページの一部の地図。データは、少しあとに届く。 */
export function Small() {
  const [stage] = useState(() => new MapStage(maps, { waits: true }));
  const [isReady, setReady] = useState(false);
  useEffect(() => {
    Object.assign(window, { sampleMap: { maps, stage } });
    const timer = setTimeout(() => setReady(true), 300);
    return () => clearTimeout(timer);
  }, [stage]);
  useKeptLook(stage, 'small', isReady ? (kept) => (kept ? putLook(stage, kept) : stage.show('1', { spot: { x: 100, y: 200 }, zoom: -2 })) : null);
  return (
    <>
      <div style={{ height: 320 }}>
        <MapView stage={stage} inPage />
      </div>
      <Link to={addressOf('wishes')} style={TALL}>
        祈願へ
      </Link>
      <div style={{ height: 1200 }} />
    </>
  );
}

/** 確かめが、台を触る口。 */
function useHand() {
  const half = useHalf();
  useEffect(() => {
    if (half.side) Object.assign(window, { sampleMap: { maps, ...half.side, work: half.work } });
  }, [half]);
}

export function Routes() {
  const { id } = useHere();
  if (id === null) return <List />;
  return id === STUDY ? <Study id={FIRST} /> : <Route id={id} />;
}

const NOTHING = { id: 'list', version: '', start: null, read: () => null, placeOf: () => null };
function List() {
  useHand();
  useThing(NOTHING);
  const [area, setArea] = useState<MapAreaBox | null>(null);
  const { draw } = useArea(area, setArea);
  return (
    <WorkBody
      name="list"
      title="ルートの一覧"
      fixed={
        <>
          <Button size="s" disabled={draw === null} onClick={() => draw?.()}>
            範囲を囲む
          </Button>
          <p data-area>{area === null ? 'どこでも' : area.box.join(',')}</p>
        </>
      }
      foot={<Button tone="main">新しいルート</Button>}
    >
      <ol>
        {[...ROUTES, ...Array.from({ length: 40 }, (_, i) => [`${i}`.padStart(12, 'd'), { name: `${i + 4}つめのルート`, stops: STOPS }] as const)].map(([one, { name }]) => (
          <li key={one}>
            <Link to={addressOf('huntRoutes', { id: one })} style={TALL}>
              {name}
            </Link>
          </li>
        ))}
      </ol>
    </WorkBody>
  );
}

/** 確かめが `held` を置いているあいだ、次に開く物の中身が、届かない。 */
function useHeld(id: string): boolean {
  const [got, setGot] = useState<string | null>(null);
  useEffect(() => {
    let isHere = true;
    void Promise.resolve(window.held).then(() => isHere && setGot(id));
    return () => void (isHere = false);
  }, [id]);
  return window.held !== undefined && got !== id;
}
const useOne = (id: string) => {
  const one = ROUTES.get(id) ?? { name: `${id} のルート`, stops: STOPS };
  useName(one.name);
  return one;
};

function Rows({ stops, pick, leg, choose }: { stops: readonly RouteStop[]; pick: RoutePick | null; leg: (segment: number, isShift?: boolean) => void; choose: (pick: RoutePick) => void }) {
  return (
    <ol data-rows>
      {rowsOf(stops).map((row) => (
        <li key={row.segment}>
          <Row isFirst={pick?.kind === 'legs' && pick.first === row.segment} isOn={pick?.kind === 'legs' && row.segment >= pick.first && row.segment <= pick.last} onPress={(isShift) => leg(row.segment, isShift)}>
            {row.name}（{row.plannedCount}体）
          </Row>
          <ol className="ps-4">
            {row.stops.map(({ at, name }) => (
              <li key={at}>
                <Row isFirst={pick?.kind === 'stop' && pick.at === at} isOn={pick?.kind === 'stop' && pick.at === at} onPress={() => choose({ kind: 'stop', at })}>
                  {name}
                </Row>
              </li>
            ))}
          </ol>
        </li>
      ))}
    </ol>
  );
}
function Row({ isFirst, isOn, onPress, children }: { isFirst: boolean; isOn: boolean; onPress: (isShift: boolean) => void; children: ReactNode }) {
  const self = useChosenRow<HTMLButtonElement>(isFirst);
  return (
    <button ref={self} type="button" aria-pressed={isOn} className={cx('w-full text-start', isOn && 'font-black')} style={TALL} onClick={({ shiftKey }) => onPress(shiftKey)}>
      {children}
    </button>
  );
}

function Route({ id }: { id: string }) {
  useHand();
  const { name, stops } = useOne(id);
  const isHeld = useHeld(id);
  const { pick, choose, leg, isTo, setTo } = useRoute(isHeld ? null : { id, version: '3', stops });
  return (
    <WorkBody
      name="route"
      title={name}
      back={LIST}
      tools={<Link to={addressOf('huntRoutes', { id: MANY })}>別のルート</Link>}
      fixed={<p data-pick>{pick && pickName(pick, stops)}</p>}
      foot={
        <>
          <Link to={addressOf('huntRouteEdit', { id })} className={buttonClass({ tone: 'main' })}>
            編集
          </Link>
          <WorkSubs>
            <Link to={addressOf('huntRoutes', { id: STUDY })} className={buttonClass({ tone: 'ghost', size: 's' })}>
              研究
            </Link>
            <Button tone="ghost" size="s" aria-pressed={isTo} disabled={pick?.kind === 'whole'} onClick={() => setTo(!isTo)}>
              ここまでを選ぶ
            </Button>
          </WorkSubs>
        </>
      }
    >
      <Rows stops={stops} pick={pick} leg={leg} choose={choose} />
    </WorkBody>
  );
}

function Study({ id }: { id: string }) {
  useHand();
  const { name, stops } = useOne(id);
  const { pick, choose, leg } = useRoute({ id, version: '3', stops });
  const [isTwo, setTwo] = useState(false);
  return (
    <>
      <WorkBody name="study" of={id} title="区間の研究" back={{ to: addressOf('huntRoutes', { id }), name }} fixed={<p data-pick>{pick && pickName(pick, stops)}</p>} foot={<Button onClick={() => setTwo(!isTwo)}>{isTwo ? '1つに戻す' : '並べる'}</Button>}>
        <Rows stops={stops} pick={pick} leg={leg} choose={choose} />
      </WorkBody>
      <OnMap>
        <p data-on-map className="absolute left-1/2 top-2 bg-sheet px-2">
          研究の道具
        </p>
      </OnMap>
      {isTwo ? (
        <Beside>
          <WorkHalf name="from" maps={maps}>
            <From />
          </WorkHalf>
        </Beside>
      ) : null}
    </>
  );
}
/** 横に並べた、取り込む元。 */
function From() {
  const { side } = useHalf();
  const { pick, choose, leg } = useRoute({ id: 'bbbbbbbbbbbb', version: '1', stops: far });
  useEffect(() => {
    if (side) Object.assign(window, { sampleFrom: side });
  }, [side]);
  return (
    <WorkBody name="from" title="取り込む元" fixed={<p data-pick-from>{pick && pickName(pick, far)}</p>}>
      <Rows stops={far} pick={pick} leg={leg} choose={choose} />
    </WorkBody>
  );
}

const END = { ...STOPS[1], at: { ...STOPS[1]?.at, x: 5000, y: 8000 }, name: '足した所' } as RouteStop;
export function Edit() {
  useHand();
  const { id } = useHere();
  const { stops: first } = useOne(id ?? '');
  const [{ stops, version }, setDraft] = useState({ stops: first, version: '3' });
  const { pick, choose, change, leg } = useRoute({ id: id ?? '', version, stops, mode: 'edit' });
  const [name, setName] = useState('');
  const { side } = useHalf();
  const put = (all: readonly RouteStop[], to: number, by: 'panel' | 'map') => {
    const next = { stops: all, version: `draft-${Number(version.split('-')[1] ?? 0) + 1}` };
    setDraft(next);
    change(next, { kind: 'stop', at: to }, by);
  };
  useEffect(() =>
    side?.route.onEdit((edit) => {
      const next = stops.map((stop, at) => (at !== edit.stop ? stop : ((edit.kind === 'move' ? { ...stop, at: edit.at } : { ...stop, plannedCount: edit.count }) as RouteStop)));
      put(next, edit.stop, 'map');
    }),
  );
  const at = pick?.kind === 'stop' ? pick.at : null;
  return (
    <WorkBody
      name="edit"
      title="編集"
      back={{ to: addressOf('huntRoutes', { id }), name: 'ルート' }}
      fixed={
        <>
          <input aria-label="名前" value={name} onChange={({ target }) => setName(target.value)} />
          <p data-pick>
            {pick && pickName(pick, stops)}・{version}
          </p>
        </>
      }
      foot={
        <>
          <Button tone="main">保存</Button>
          <WorkSubs>
            <Button tone="ghost" size="s" disabled={at === null} onClick={() => at !== null && put(stops.toSpliced(at, 1), at, 'panel')}>
              地点を外す
            </Button>
            <Button tone="ghost" size="s" onClick={() => put([...stops, END], stops.length, 'panel')}>
              終わりに足す
            </Button>
          </WorkSubs>
        </>
      }
    >
      <Rows stops={stops} pick={pick} leg={leg} choose={choose} />
    </WorkBody>
  );
}
