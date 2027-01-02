// ルートを、地図の上で直して、保存する（DK-0226〜DK-0230）。新しく作るのも、同じ画面。
import { addressOf, cut, ownId, plannedTotal, type Route, type RouteDraft, routeSegments, type RouteStop, sameStops } from '@eliterundb/domain';
import { type MouseEvent, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useDevice } from '../../app/device.tsx';
import { useLive } from '../../app/live.ts';
import type { RouteHit } from '../../map/route-shape.ts';
import type { Spot } from '../../map/view.ts';
import { useCame, useHere, useName, useSite } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import { useUnsaved } from '../../navigation/unsaved.tsx';
import { RouteKeeper, type Saved } from '../../routes/route-keeper.ts';
import { Button, buttonClass } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { FRESH, isKeyed } from '../../ui/fresh.ts';
import { topBox } from '../../ui/hand-off.ts';
import { IconButton } from '../../ui/icon-button.tsx';
import { PlaceIcon, RedoIcon, UndoIcon } from '../../ui/icons.tsx';
import { isComposing } from '../../ui/keys.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { type RouteOnMap, useRoute, WorkBody, WorkSubs } from '../../workspace/body.tsx';
import type { Side } from '../../workspace/map-side.tsx';
import { outer, placeOf, readPick, type RoutePick, routeThing, WHOLE } from '../../workspace/route-pick.ts';
import { putPlace } from '../../workspace/work.ts';
import { useHalf } from '../../workspace/workspace.tsx';
import { Absent, Unreadable } from './beside.tsx';
import { shortName, slotOf } from './edit-says.ts';
import { type Ready, readStart, type Start } from './edit-start.ts';
import { RouteEditor } from './editor.ts';
import { tellDropped } from './erase.ts';
import { Itinerary } from './itinerary.tsx';
import { More } from './more.tsx';
import { isFarAt, LineAdder, NEAR, type OnLine, Placing, StopEraser, stopAt, warpStop } from './placing.tsx';
import styles from './routes.module.css';
import { type Ask, SaveAsk } from './save-ask.tsx';
import { LIST, UNREADABLE, useCalm, useKeptFocus, useLeave, useMaps, useStay } from './use-routes.ts';

const KEEP = 'route.keep';
const SAVE = 'route.save';
/** 地図の上の案内に、したことを出しておく長さ（ミリ秒）。 */
const TOLD = 4000;
/** 置き終わってから、板が上がって、隠れる分が測り直されるまでを待つ長さ（ミリ秒）。 */
const RISE = 1000;

/** 作る・直すの、2つの画面。続きから直す下書きは、住所の `?draft=`。 */
export function EditRoute() {
  const { id, query } = useHere();
  const asked = query['draft'] ?? null;
  /** いま開いているもの。`seen`：さいごに見た住所の番号。`mine`：この画面が、自分で住所に付けた下書きの番号（それでは、開き直さない）。 */
  const [now, setNow] = useState<{ readonly asked: string | null; readonly seen: string | null; readonly mine: string | null; readonly n: number }>({ asked, seen: asked, mine: null, n: 0 });
  if (asked !== now.seen) setNow(asked !== null && asked === now.mine ? { ...now, seen: asked } : { asked, seen: asked, mine: null, n: now.n + 1 });
  const onDraft = useCallback((mine: string) => setNow((one) => ({ ...one, mine })), []);
  return <Opening key={`${id ?? ''} ${now.n}`} own={id} asked={now.asked} onDraft={onDraft} />;
}

type OpenProps = { own: string | null; asked: string | null; onDraft: (mine: string) => void };
/** 直しはじめる姿が決まるまで。決まったら、あとから届く変更では、替えない。 */
function Opening({ own, asked, onDraft }: OpenProps) {
  const { records } = useDevice();
  const read = useLive<Start | typeof UNREADABLE>(
    useCallback(() => readStart(records, own, asked), [records, own, asked]),
    UNREADABLE,
  );
  const [ready, setReady] = useState<Ready | null>(null);
  if (ready === null && typeof read === 'object' && read.type === 'ready') setReady(read);
  return ready ? <Editing own={own} ready={ready} onDraft={onDraft} /> : <NotReady own={own} read={read} />;
}
function NotReady({ own, read }: { own: string | null; read: Start | typeof UNREADABLE | undefined }) {
  useRoute(read === undefined ? null : { id: own ?? 'new', version: '', stops: NO_STOPS });
  const type = typeof read === 'object' ? read.type : read;
  const again = own === null ? addressOf('huntRouteNew') : addressOf('huntRouteEdit', { id: own });
  return (
    <WorkBody name="edit" title={own === null ? '新しいルート' : 'ルートの編集'} back={backOf(own)}>
      {type === UNREADABLE ? <Unreadable /> : null}
      {type === 'absent' && own !== null ? <Absent own={own} /> : null}
      {type === 'late' ? <Empty>行程が、まだこの端末に届いていません</Empty> : null}
      {type === 'lost' ? (
        <Empty
          action={
            <Link to={again} replace className={buttonClass({ size: 's' })}>
              {own === null ? '新しく作る' : 'いまの形から編集'}
            </Link>
          }
        >
          この直しかけは、もうありません。保存したか、捨てたか、元の形に戻したものです
        </Empty>
      ) : null}
    </WorkBody>
  );
}
const backOf = (own: string | null) => (own === null ? LIST : { to: addressOf('huntRoutes', { id: own }), name: 'ルート' });

/** この画面だけの、直す仕掛け（履歴・下書き）。 */
function useEditor({ start, stops, base, version }: Ready) {
  const device = useDevice();
  const [{ editor, keeper }] = useState(() => {
    const keeper = new RouteKeeper({ records: device.records, send: () => device.sendDrafts() }, start);
    return { keeper, editor: new RouteEditor({ keeper, stops, base, version }) };
  });
  // 離れるとき：書けていない姿を、もう1度書き、待たせている下書きを送る。
  useEffect(() => () => void keeper.leave().catch(() => {}), [keeper]);
  return { editor, keeper };
}

/** 消したばかりで、次の物が指の下に来ているあいだ、押しを受けない。 */
function useErased() {
  const at = useRef(-Infinity);
  const isCalm = useCallback(() => performance.now() - at.current < FRESH, []);
  const mark = useCallback(() => void (at.current = performance.now()), []);
  return { isCalm, mark };
}

/**
 * したことの、ひとこと。置いているあいだは、地図の上の案内に出す（目を離さない）。ほかは、出て消える知らせ。
 * 次に直したら、下げる：知らせの「元に戻す」が、ほかの1手を戻さないように。
 */
function useTold(isPlacing: boolean, undo: () => void) {
  const [told, setTold] = useState<{ readonly text: string } | null>(null);
  const drop = useRef(() => {});
  useEffect(() => {
    if (told === null) return undefined;
    const timer = setTimeout(() => setTold(null), TOLD);
    return () => clearTimeout(timer);
  }, [told]);
  useEffect(() => () => drop.current(), []);
  const say = (text: string, isBack = false) => {
    if (isPlacing) {
      announce(text);
      setTold({ text });
    } else drop.current = notify({ text, ...(isBack && { action: { label: '元に戻す', onClick: undo } }) });
  };
  const hush = () => {
    drop.current();
    setTold(null);
  };
  return { told: told?.text ?? null, say, hush };
}

/** 続けて置いているあいだだけ、ワープの印を出し、下の板を、たたむ。 */
function usePlacing(isBare: boolean) {
  const { side, isWide, open, setOpen } = useHalf();
  const isBack = useCame() !== 'open';
  /** `isPressed`：本人が押して始めた。 */
  const [placing, setPlacing] = useState<{ readonly isPressed: boolean } | null>(isBare ? { isPressed: false } : null);
  const isOn = placing !== null;
  const before = useRef(open);
  const now = useRef({ isWide, open });
  useLayoutEffect(() => {
    now.current = { isWide, open };
  });
  useLayoutEffect(() => {
    if (!isOn || now.current.isWide) return undefined;
    before.current = now.current.open;
    setOpen('low');
    return () => {
      if (now.current.open === 'low') setOpen(before.current === 'low' ? 'half' : before.current);
    };
  }, [isOn, setOpen]);
  useEffect(() => {
    if (!isOn || !side) return undefined;
    const { waypoint, statue, domain } = side.marks.shown().show;
    side.marks.show({ waypoint: true, statue: true, domain: true });
    // 読み込み直したときは、前に自分が出したままの印が、覚えに残っている。
    return () => side.marks.show(isBack ? { waypoint, statue, domain } : { waypoint: false, statue: false, domain: false });
  }, [isOn, side, isBack]);
  return { placing, start: () => setPlacing({ isPressed: true }), end: () => setPlacing(null) };
}

/** 地図の上の押しを、置く・足す・選ぶに振り分ける。`useRoute` の選びのあとに動くので、要るときは、選び直す。 */
type MapHands = {
  isPlacing: boolean;
  /** 押す前の選び。 */
  pick: RoutePick;
  stops: readonly RouteStop[];
  /** いまの押しは、受けない（消したばかり）。 */
  isCalm: () => boolean;
  choose: (pick: RoutePick) => void;
  put: (stop: RouteStop) => void;
  move: RouteEditor['move'];
  count: RouteEditor['count'];
  line: (line: OnLine | null) => void;
};
function useMapHands(side: Side | null, hands: MapHands) {
  const now = useRef(hands);
  useLayoutEffect(() => {
    now.current = hands;
  });
  const { isPlacing } = hands;
  useEffect(() => {
    if (!side) return undefined;
    /** 欄に打っていたなら、終える。 */
    const settle = () => {
      const at = document.activeElement;
      if (at instanceof HTMLInputElement) at.blur();
    };
    const press = ({ kind, at, segment }: RouteHit) => {
      const { isPlacing: isOn, pick, stops, choose, put, isCalm } = now.current;
      if (isCalm()) return choose(pick);
      if (kind === 'leg') return choose({ kind: 'legs', first: segment, last: segment });
      if (!isOn) return undefined;
      const stop = stops[at];
      const ringed = pick.kind === 'stop' ? pick.at : slotOf(pick, stops) - 1;
      const ring = stops[ringed];
      if (stop?.kind !== 'warp' || (ring?.kind === 'warp' && ring.warp === stop.warp)) return choose({ kind: 'stop', at: stop?.kind === 'warp' ? ringed : at });
      choose(pick);
      return put({ ...stop });
    };
    const ground = (spot: Spot) => {
      const { isPlacing: isOn, pick, choose, put, isCalm } = now.current;
      if (isCalm()) return choose(pick);
      if (!isOn) return undefined;
      const look = side.stage.look();
      if (look && isFarAt(look.zoom)) return side.stage.go({ spot, zoom: NEAR });
      const stop = stopAt('enemyGroup', side, spot);
      if (stop) put(stop);
      return undefined;
    };
    const ends = [
      side.route.onPress((hit) => {
        settle();
        press(hit);
      }),
      side.stage.onPress(({ hit, spot }) => {
        settle();
        const map = side.stage.shown().map;
        const on = hit?.what as RouteHit | undefined;
        now.current.line(map && on?.kind === 'leg' && !now.current.isPlacing && !now.current.isCalm() ? { after: on.at, spot, map: map.id } : null);
        if (hit === null) ground(spot);
      }),
      side.route.onEdit((edit) => {
        if (edit.kind === 'count') now.current.count(edit.stop, edit.count);
        else now.current.move(edit.stop, edit.at, now.current.isPlacing ? now.current.pick : undefined);
      }),
    ];
    return () => {
      for (const end of ends) end();
    };
  }, [side]);
  useEffect(() => {
    if (!side || !isPlacing) return undefined;
    return side.marks.onWarp((warp) => {
      const map = side.stage.shown().map;
      if (map && !now.current.isCalm()) now.current.put(warpStop(warp, map.id));
    });
  }, [side, isPlacing]);
}

/** 元に戻す・やり直す・消す・やめるの、キー。字を打つ欄と、開いた窓の中では、受けない。 */
type Keys = { undo: () => void; redo: () => void; erase: () => void; escape: () => boolean };
function useKeys(keys: Keys) {
  const now = useRef(keys);
  useLayoutEffect(() => {
    now.current = keys;
  });
  useEffect(() => {
    const heard = (event: KeyboardEvent) => {
      const at = event.target instanceof Element ? event.target : document.body;
      if (isComposing(event) || event.defaultPrevented || event.altKey || at.closest('input, textarea, [contenteditable]') || topBox()) return;
      const [key, isHeld] = [event.key.toLowerCase(), event.ctrlKey || event.metaKey];
      if (isHeld && key === 'z') (event.shiftKey ? now.current.redo : now.current.undo)();
      else if (event.ctrlKey && key === 'y') now.current.redo();
      else if (!isHeld && (key === 'delete' || key === 'backspace') && (at === document.body || at.closest('main'))) {
        if (!event.repeat) now.current.erase();
      } else if (isHeld || key !== 'escape' || !now.current.escape()) return;
      event.preventDefault();
    };
    window.addEventListener('keydown', heard);
    return () => window.removeEventListener('keydown', heard);
  }, []);
}

/** いま開いている画面の住所のままか（ほかへ移る途中なら、住所に触らない）。 */
const isOnPath = (to: string) => window.location.pathname === cut(to).path;

function Editing({ own, ready, onDraft }: { own: string | null; ready: Ready; onDraft: (mine: string) => void }) {
  const { records } = useDevice();
  const site = useSite();
  const half = useHalf();
  const { work, side, isWide } = half;
  const { editor, keeper } = useEditor(ready);
  const shown = useSyncExternalStore(editor.subscribe, editor.shown);
  const { stops, version, isClean, kept } = shown;
  const [others, setOthers] = useState<readonly (readonly RouteStop[])[]>(NO_OTHERS);
  const { placing, start, end } = usePlacing(ready.stops.length === 0);
  const isPlacing = placing !== null;
  const { told, say, hush } = useTold(isPlacing, () => editor.undo());
  /** 保存した姿。見る画面が出すのと、同じ番号・同じ印で出しておく：移っても、地図も選びも、そのまま続く。 */
  const [done, setDone] = useState<Pick<RouteOnMap, 'id' | 'version' | 'stops'> | null>(null);
  const on = done?.stops === stops ? done : { id: own ?? 'new', version, stops };
  const route = useLive<Route | null>(
    useCallback(async () => (ready.route === null ? null : ((await records.get('route', ready.route)) ?? null)), [records, ready.route]),
    null,
  );
  const { pick, choose, change, leg } = useRoute({ ...on, mode: isPlacing ? 'place' : 'edit', others });
  const [line, setLine] = useState<OnLine | null>(null);
  const maps = useMaps();
  const named = useRef<HTMLSpanElement>(null);
  const box = useRef<HTMLDivElement>(null);
  /** ルートの名前。直しているあいだに消されても、残しておく。 */
  const [called, setCalled] = useState<string | null>(null);
  if (route && route.name !== called) setCalled(route.name);
  useName(called);
  useKeptFocus();

  // ---- 直す ----
  const { isCalm, mark } = useErased();
  const isHere = useStay();
  const pickNow = () => readPick(work.shown().id === on.id ? work.shown().pick : null, editor.shown().stops) ?? WHOLE;
  const isTold = useRef(false);
  useLayoutEffect(() => {
    editor.attend({
      pick: pickNow,
      change: (next, to) => {
        setLine(null);
        hush();
        change(next, to, 'map');
      },
      say,
      see: (place) => side && putPlace(side.stage, place, false),
      wrote: (answer) => {
        const mine = keeper.draft;
        if (answer === 'apart' && !isTold.current) {
          isTold.current = true;
          notify({ text: 'ほかのタブか端末でも直しているので、この画面の分は、別の直しかけに分けました' });
        }
        const draft = mine && ownId(mine.id);
        if (draft === null || !isHere()) return;
        const to = own === null ? addressOf('huntRouteNew', { query: { draft } }) : addressOf('huntRouteEdit', { id: own, query: { draft } });
        if (!isOnPath(to) || new URLSearchParams(window.location.search).get('draft') === draft) return;
        onDraft(draft);
        site.go(to, { replace: true });
      },
    });
  });
  const erase = (at: number, event?: MouseEvent) => {
    if (event && !isKeyed(event) && isCalm()) return;
    const isInRow = box.current?.contains(document.activeElement) ?? false;
    // 地図の「消す」は、押すと無くなるので、焦点は、先に地図の面へ（矢印・Delete・元に戻すが、続けて効く）。
    event?.currentTarget.closest('[data-map]')?.querySelector<HTMLElement>('[role=application]')?.focus({ preventScroll: true });
    editor.erase(at);
    mark();
    if (isInRow) setRefocus((n) => n + 1);
  };
  // 行の「消す」に焦点があったら、次の行の「消す」に残さず、選んでいる行へ。
  const [refocus, setRefocus] = useState(0);
  useLayoutEffect(() => {
    if (refocus > 0) ([...(box.current?.querySelectorAll<HTMLElement>('[aria-pressed=true]') ?? [])].at(-1) ?? box.current)?.focus({ preventScroll: true });
  }, [refocus]);
  useMapHands(side, { isPlacing, pick: pick ?? WHOLE, stops, isCalm, choose: (to) => choose(to, 'map'), put: (stop) => editor.put(stop), move: (...all) => editor.move(...all), count: (...all) => editor.count(...all), line: setLine });
  useKeys({
    undo: () => editor.undo(),
    redo: () => editor.redo(),
    erase: () => pick?.kind === 'stop' && erase(pick.at),
    escape: () => {
      if (line) setLine(null);
      else if (isPlacing) end();
      else return false;
      return true;
    },
  });
  // 置き終わって板が上がったら、選んだ地点を、隠れない所へ。台が、隠れる分を測り直したとき。
  const seePick = useRef(() => {});
  useLayoutEffect(() => {
    seePick.current = () => {
      const place = pick?.kind === 'stop' ? placeOf(pick, stops) : null;
      if (place && side) putPlace(side.stage, place, false);
    };
  });
  useEffect(() => {
    const field = document.querySelector('[data-map]');
    if (isPlacing || !field) return undefined;
    const measured = new MutationObserver(() => seePick.current()); // 隠れる分（`--map-bottom` など）が書かれた
    measured.observe(field, { attributeFilter: ['style'] });
    const timer = setTimeout(() => measured.disconnect(), RISE);
    return () => {
      clearTimeout(timer);
      measured.disconnect();
    };
  }, [isPlacing]);
  const begin = () => {
    setLine(null);
    hush();
    if (pick && pick.kind !== 'stop' && stops.length > 0) choose({ kind: 'stop', at: slotOf(pick, stops) - 1 }, 'map');
    start();
  };

  // ---- 保存 ----
  const leave = useLeave();
  const isLost = kept === 'lost';
  const saved = useUnsaved(isLost);
  useEffect(() => {
    if (!isLost) return undefined;
    notify({ tone: 'fail', key: KEEP, text: '直したことを、この端末に残せていません', action: { label: 'もう一度', onClick: () => void editor.keep() } });
    return () => clearFail(KEEP);
  }, [isLost, editor]);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [isSaving, setSaving] = useState(false);
  const save = async (act: () => Promise<Saved>) => {
    if (isSaving) return;
    clearFail(SAVE);
    setSaving(true);
    try {
      settle(await act());
    } catch {
      notify({ tone: 'fail', key: SAVE, text: '保存できませんでした。もう一度、押してください。' });
    }
    setSaving(false);
  };
  const settle = (answer: Saved) => {
    if (answer.type === 'saved' || answer.type === 'same') {
      setAsk(null);
      saved();
      notify({ text: `「${answer.route.name}」を保存しました` });
      const now = { id: ownId(answer.route.id) ?? '', version: answer.version.id, stops: editor.shown().stops };
      if (isHere() && sameStops(now.stops, answer.version.stops)) {
        const to = pickNow();
        setDone(now);
        choose(to, 'map', routeThing(now.id, now.version, now.stops));
      }
      leave(addressOf('huntRoutes', { id: answer.route.id }));
    } else if (answer.type === 'aside') return;
    else if (!isHere()) notify({ tone: 'fail', key: SAVE, text: 'ほかの所で変わっていたので、保存していません。直しかけは、残してあります。' });
    else setAsk(answer.type === 'moved' ? { kind: 'moved', route: answer.route, current: answer.current } : { kind: 'gone' });
  };
  const why = stops.length === 0 ? 'まだ、地点がありません' : isClean ? 'まだ、変えた所がありません' : null;
  const press = () => {
    hush();
    if (why !== null) say(why);
    else if (ready.route === null) setAsk({ kind: 'name', isCopy: false });
    else void save(() => keeper.save());
  };
  const drop = async () => {
    const draft = await keeper.discard();
    saved();
    if (draft) tellDropped(records, draft);
    leave(own === null ? LIST.to : addressOf('huntRoutes', { id: own }));
  };
  const close = () => {
    // 続けて直すなら、いまのルートの線を、下に細く重ねておく。
    if (ask?.kind === 'moved' && ask.current) setOthers([ask.current.stops]);
    setAsk(null);
  };

  const isDrop = !isClean && canDrop(ready.start.draft);
  const slot = pick ? editor.slot(pick) : stops.length;
  const title = own === null ? '新しいルート' : (called ?? 'ルートの編集');
  const calm = useCalm(title); // 名前が届くと、題の高さが変わることがある
  const tools = (
    <>
      <Button size="s" aria-pressed={isPlacing} className={styles.toggle} onClick={isPlacing ? end : begin}>
        {isWide ? <PlaceIcon size="s" /> : null}
        地点を追加
      </Button>
      <Steps editor={editor} canUndo={shown.canUndo} canRedo={shown.canRedo} />
    </>
  );
  const sums = (
    <div className={styles.sums}>
      <p>
        <b>{routeSegments(stops).length}</b>区間 予定 <b>{plannedTotal(stops)}</b>体
      </p>
      {isClean ? null : <p>{isLost ? '直しかけを、残せていません' : '直しかけは、自動で残ります'}</p>}
      {others.length > 0 ? <p>細い線は、ほかで変わったルート</p> : null}
    </div>
  );
  return (
    <WorkBody
      name="edit"
      title={
        <span ref={named} className={styles.title}>
          {title}
        </span>
      }
      back={backOf(own)}
      tools={route || isDrop ? <More route={route ?? null} named={named} {...(isDrop && { onDrop: drop })} /> : <span className={styles.gap} />}
      fixed={
        isWide ? (
          <div onClickCapture={calm}>
            <div className={styles.toolbar}>{tools}</div>
            {sums}
          </div>
        ) : null
      }
      foot={
        // 下の板で置いているあいだは、地図を広く。
        !isWide && isPlacing && half.open === 'low' ? null : (
          <>
            <Button tone="main" pending={isSaving && ask === null} aria-disabled={why !== null} {...(why !== null && { 'aria-description': why })} className={styles.save} onClick={press}>
              {!isWide ? '保存' : own === null ? 'ルートを保存' : '変更を保存'}
            </Button>
            {isWide ? null : <WorkSubs>{tools}</WorkSubs>}
          </>
        )
      }
    >
      <div
        ref={box}
        tabIndex={-1}
        className={styles.rows}
        onClickCapture={(event) => {
          calm(event);
          if (!isKeyed(event) && isCalm()) event.stopPropagation();
        }}
      >
        {isWide ? null : sums}
        {stops.length === 0 ? <Empty>走る順に、ワープの印と、敵のいる所を、地図で押していきます</Empty> : null}
        {pick && stops.length > 0 ? (
          <Itinerary
            stops={stops}
            pick={pick}
            onLeg={leg}
            onStop={(at) => choose(pick.kind === 'stop' && pick.at === at ? outer(pick, stops) : { kind: 'stop', at })}
            mapName={(map) => maps.find((one) => one.id === map)?.name}
            edit={{ onCount: (at, count) => editor.count(at, count), onType: (at, count, run) => editor.type(at, count, run), onErase: erase }}
          />
        ) : null}
      </div>
      {side && isPlacing ? (
        <Placing
          side={side}
          slot={shortName(stops, slot - 1)}
          isFront={slot === 0}
          isBare={stops.length === 0}
          isInside={slot < stops.length}
          told={told}
          takesFocus={placing.isPressed}
          onPut={(stop) => editor.put(stop)}
          onFront={() => choose(editor.toFront())}
          onLast={() => choose({ kind: 'stop', at: stops.length - 1 })}
          onEnd={end}
          undo={isWide ? null : { can: shown.canUndo, act: () => editor.undo() }}
        />
      ) : null}
      {side && !isPlacing && pick?.kind === 'stop' ? <StopEraser key={`${version} ${pick.at}`} side={side} stops={stops} at={pick.at} onErase={(event) => erase(pick.at, event)} /> : null}
      {side && !isPlacing && line ? (
        <LineAdder
          side={side}
          line={line}
          onAdd={(kind) => {
            const stop = stopAt(kind, side, line.spot);
            if (stop) editor.insert(line.after + 1, stop);
          }}
        />
      ) : null}
      <SaveAsk ask={ask} stops={stops} name={called ?? ''} isBusy={isSaving} onClose={close} onName={(name) => void save(() => (ready.route === null ? keeper.save({ ...(name !== undefined && { name }) }) : keeper.saveAsNew(name)))} onCopy={() => setAsk({ kind: 'name', isCopy: true })} onOver={(now) => void save(() => keeper.save({ over: now.currentVersion }))} />
    </WorkBody>
  );
}
const NO_STOPS: readonly RouteStop[] = [];
const NO_OTHERS: readonly (readonly RouteStop[])[] = [];
/** 捨ててよいのは、直しかけだけ。別案と、AI の案は、ここでは捨てない。 */
const canDrop = (draft: RouteDraft | undefined) => draft === undefined || (draft.origin === 'own' && draft.name === null);

function Steps({ editor, canUndo, canRedo }: { editor: RouteEditor; canUndo: boolean; canRedo: boolean }) {
  return (
    <div className={styles.steps}>
      <IconButton label="元に戻す" icon={UndoIcon} aria-disabled={!canUndo} className={styles.step} onClick={() => editor.undo()} />
      <IconButton label="やり直す" icon={RedoIcon} aria-disabled={!canRedo} className={styles.step} onClick={() => editor.redo()} />
    </div>
  );
}
