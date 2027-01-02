// 直す画面が、地図の上に置く物（DK-0227）：続けて置くあいだの案内・線の上に足す・選んだ地点を消す。
import type { MapPosition, MapWarp, RouteStop } from '@eliterundb/domain';
import { type MouseEvent, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { FROM, isFrom } from '../../map/marks.ts';
import { movedTo } from '../../map/route-shape.ts';
import type { Spot } from '../../map/view.ts';
import { Board } from '../../ui/board.tsx';
import { Button } from '../../ui/button.tsx';
import { IconButton } from '../../ui/icon-button.tsx';
import { EraseIcon, UndoIcon } from '../../ui/icons.tsx';
import { isComposing } from '../../ui/keys.ts';
import { Popover } from '../../ui/popover.tsx';
import type { Side } from '../../workspace/map-side.tsx';
import { OnMap } from '../../workspace/workspace.tsx';
import { eraseWord, warpWord } from './edit-says.ts';
import styles from './routes.module.css';

/** 新しい地点。いま見ている地図と階の、`spot` に。 */
export function stopAt(kind: 'enemyGroup' | 'via', side: Side, spot: Spot): RouteStop | null {
  const look = side.stage.look();
  const map = side.stage.shown().map;
  if (look === null || map === null) return null;
  const at = { map: map.id, floor: look.floor, x: 0, y: 0 } as MapPosition;
  const stop: RouteStop = kind === 'via' ? { kind, at } : { kind, at, name: null, plannedCount: 1 };
  return { ...stop, at: movedTo(stop, spot) };
}
export const warpStop = ({ id, x, y, floor, place }: MapWarp, map: string): RouteStop => ({ kind: 'warp', warp: id, at: { map, floor, x, y }, name: place || null }) as RouteStop;

/** ワープの印が出ない引き方か。置くときは、先に寄る。 */
export const isFarAt = (zoom: number): boolean => !isFrom(zoom, FROM.waypoint);
/** 置くために寄る所。 */
export const NEAR = -1;

/** 場所に留めて出す物。地図の左上が、その場所に来る。 */
function Pin({ side, at, children }: { side: Side; at: Spot; children: ReactNode }) {
  const self = useRef<HTMLDivElement>(null);
  const { x, y } = at;
  useLayoutEffect(() => (self.current ? side.stage.pin(self.current, { x, y }) : undefined), [side, x, y]);
  return (
    <div ref={self} className={styles.pin}>
      {children}
    </div>
  );
}
const useOnMap = (side: Side) => useSyncExternalStore(side.stage.subscribe, () => side.stage.shown().map?.id ?? null);

/** 留めた物を、その場所のすぐ下に出す。地図の端と、板に隠れる所へは、出さない（入らなければ、上に出す・横へ寄せる）。`gap`：場所からの間（px）。`beside`：横のずれ（px）。 */
function useFit(self: RefObject<HTMLElement | null>, side: Side, gap: number, beside = 0) {
  useLayoutEffect(() => {
    const [el, field] = [self.current, self.current?.closest<HTMLElement>('[data-map]')];
    if (!el || !field) return undefined;
    const put = (right: number, down: number) => void (el.style.translate = `calc(-50% + ${right}px) ${down}px`);
    const fit = () => {
      put(beside, gap);
      const [at, box, css] = [el.getBoundingClientRect(), field.getBoundingClientRect(), getComputedStyle(field)];
      const over = (name: string) => (Number.parseFloat(css.getPropertyValue(`--map-${name}`)) || 0) + 8;
      const right = Math.max(0, box.left + over('left') - at.left) - Math.max(0, at.right - (box.right - over('right')));
      const isUnder = at.bottom > box.bottom - over('bottom');
      const up = -at.height - gap;
      put(beside + right, isUnder ? Math.max(up, box.top + over('top') - at.top + gap) : gap);
    };
    put(beside, gap);
    let turn = requestAnimationFrame(() => (turn = requestAnimationFrame(fit))); // 台が、場所に置いてから
    const end = side.stage.onRest(fit);
    const moved = new MutationObserver(fit); // 板に隠れる分（`--map-bottom` など）が替わった
    moved.observe(field, { attributeFilter: ['style'] });
    return () => {
      cancelAnimationFrame(turn);
      end();
      moved.disconnect();
    };
  }, [self, side, gap, beside]);
}

/** 選んだ地点の、すぐ下の「消す」。 */
export function StopEraser({ side, stops, at, onErase }: { side: Side; stops: readonly RouteStop[]; at: number; onErase: (event: MouseEvent) => void }) {
  const map = useOnMap(side);
  const { moving } = useSyncExternalStore(side.route.subscribe, side.route.shown);
  const stop = stops[at];
  if (stop === undefined || stop.at.map !== map || moving !== null) return null;
  return (
    <OnMap>
      <Pin side={side} at={side.route.spotOf(at) ?? stop.at}>
        <Eraser side={side} beside={side.route.besideOf(at)} label={eraseWord(stops, at)} onErase={onErase} />
      </Pin>
    </OnMap>
  );
}
function Eraser({ side, beside, label, onErase }: { side: Side; beside: number; label: string; onErase: (event: MouseEvent) => void }) {
  const self = useRef<HTMLDivElement>(null);
  const unit = Math.min(2, Math.max(1, (Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16) / 16)); // 印は、字の大きさに合わせて、2倍まで大きくなる
  useFit(self, side, 23 * unit + 2, beside * unit);
  return (
    <div ref={self} className={styles.eraser}>
      <IconButton label={label} icon={EraseIcon} onClick={onErase} />
    </div>
  );
}

/** 線の上の1点。`after`：この番号の地点と、次の地点のあいだ。`map`：その地図。 */
export interface OnLine {
  readonly after: number;
  readonly spot: Spot;
  readonly map: string;
}
/** 線を押した所に出る、足す物の選び。 */
export function LineAdder({ side, line, onAdd }: { side: Side; line: OnLine; onAdd: (kind: 'enemyGroup' | 'via') => void }) {
  return line.map === useOnMap(side) ? (
    <OnMap>
      <Pin side={side} at={line.spot}>
        <Adder key={`${line.spot.x} ${line.spot.y}`} side={side} onAdd={onAdd} />
      </Pin>
    </OnMap>
  ) : null;
}
function Adder({ side, onAdd }: { side: Side; onAdd: (kind: 'enemyGroup' | 'via') => void }) {
  const self = useRef<HTMLDivElement>(null);
  useFit(self, side, 16);
  return (
    <div ref={self} role="group" aria-label="線のとちゅうに足す" className={styles.adder}>
      <Button size="s" onClick={() => onAdd('enemyGroup')}>
        敵地点を入れる
      </Button>
      <Button size="s" onClick={() => onAdd('via')}>
        曲がり目を入れる
      </Button>
    </div>
  );
}

type PlacingProps = {
  side: Side;
  /** 次に入る所：この地点の、つぎ。 */
  slot: string;
  /** 次は、いちばん前に入る。 */
  isFront: boolean;
  isBare: boolean;
  /** 途中に入るか。 */
  isInside: boolean;
  /** したことの、ひとこと（目で見る分。読み上げは、`announce`）。 */
  told: string | null;
  /** 本人が押して始めたなら、焦点を地図へ。 */
  takesFocus: boolean;
  onPut: (stop: RouteStop) => void;
  onFront: () => void;
  onLast: () => void;
  onEnd: () => void;
  /** 板に「元に戻す」が見えていないときだけ。 */
  undo: { readonly can: boolean; readonly act: () => void } | null;
};
/** 続けて置いているあいだの、案内と操作。終わるまで、出たまま。 */
export function Placing(props: PlacingProps) {
  return (
    <OnMap>
      <PlacingBoard {...props} />
    </OnMap>
  );
}
function PlacingBoard({ side, slot, isFront, isBare, isInside, told, takesFocus, onPut, onFront, onLast, onEnd, undo }: PlacingProps) {
  const self = useRef<HTMLDivElement>(null);
  const isFar = useFar(side);
  const isLost = useSyncExternalStore(side.marks.subscribe, () => side.marks.shown().isLost);
  useMapFocus(self, takesFocus);
  const put = useCallback(
    (kind: 'enemyGroup' | 'via') => {
      const look = side.stage.look();
      const stop = look && stopAt(kind, side, look);
      if (stop) onPut(stop);
    },
    [side, onPut],
  );
  useEffect(() => {
    const root = self.current?.closest<HTMLElement>('[data-map]');
    const heard = (event: KeyboardEvent) => {
      if (isComposing(event) || event.defaultPrevented || event.repeat || event.key !== 'Enter' || (event.target as HTMLElement).getAttribute('role') !== 'application') return;
      event.preventDefault();
      const look = side.stage.look();
      if (look && isFarAt(look.zoom)) side.stage.go({ spot: look, zoom: NEAR });
      else put('enemyGroup');
    };
    root?.addEventListener('keydown', heard);
    return () => root?.removeEventListener('keydown', heard);
  }, [side, put]);
  const guide = isLost ? 'ワープの印が、まだ届いていません。敵地点は置けます' : isFar ? '地図を押すと、そこへ寄ります。寄ると、置けます' : isBare ? 'ワープの印か、敵のいる所を押します' : isFront ? 'いちばん前に入ります' : isInside ? `途中：${slot}のつぎに入ります` : `${slot}のつぎに置きます`;
  return (
    <>
      <span aria-hidden="true" className={styles.cross} />
      <div ref={self} data-guide="" className={styles.placing}>
        <Board label="地点を追加" className={styles.board}>
          <div className={styles.says}>
            <p role="status" className={told ? 'sr-only' : undefined}>
              {guide}
            </p>
            {told ? <p aria-hidden="true">{told}</p> : null}
          </div>
          <div className={styles.does}>
            {undo ? <IconButton label="元に戻す" icon={UndoIcon} aria-disabled={!undo.can} className={styles.step} onClick={undo.act} /> : null}
            <Ways side={side} onPut={onPut} onMiddle={put} onFront={isBare || isFront ? null : onFront} />
            {isInside ? (
              <Button size="s" tone="ghost" onClick={onLast}>
                終わりへ
              </Button>
            ) : null}
            <Button size="s" onClick={onEnd}>
              追加を終える
            </Button>
          </div>
        </Board>
      </div>
    </>
  );
}
/** 見ている所が、置くには引きすぎか。 */
function useFar(side: Side): boolean {
  const [isFar, setFar] = useState(false);
  useEffect(() => {
    const see = () => {
      const look = side.stage.look();
      if (look) setFar(isFarAt(look.zoom));
    };
    see();
    return side.stage.onRest(see);
  }, [side]);
  return isFar;
}
/** 置くあいだ、焦点を地図に置く（矢印で動かし、Enter で置ける）。地図の上の道具に焦点があるまま終わったら、地図の面に残す。 */
function useMapFocus(self: RefObject<HTMLElement | null>, isOn: boolean) {
  const isFirst = useRef(isOn);
  useLayoutEffect(() => {
    const root = self.current;
    const map = root?.closest('[data-map]');
    const field = map?.querySelector<HTMLElement>('[role=application]');
    if (isFirst.current) {
      field?.focus({ preventScroll: true });
      map?.scrollIntoView({ block: 'nearest' }); // ページが流れる低い画面では、地図と案内を、窓に入れる
    }
    return () => {
      if (root?.contains(document.activeElement)) field?.focus({ preventScroll: true });
    };
  }, [self]);
}

/** 一覧に並べるワープの数。 */
const WARPS = 8;
/** 地図を押さない置き方：真ん中に置く・見えているワープから選ぶ。`onFront`：次を、いちばん前にする（もうそうなら、null）。 */
function Ways({ side, onPut, onMiddle, onFront }: { side: Side; onPut: (stop: RouteStop) => void; onMiddle: (kind: 'enemyGroup' | 'via') => void; onFront: (() => void) | null }) {
  const [open, setOpen] = useState(false);
  const [near, setNear] = useState<readonly { readonly warp: MapWarp; readonly word: string }[]>([]);
  const change = (next: boolean) => {
    const look = side.stage.look();
    if (next && look) setNear(side.marks.inSight().slice(0, WARPS).map((warp) => ({ warp, word: warpWord(warp, look) })));
    if (!next) side.marks.choose(null);
    setOpen(next);
  };
  const pick = (act: () => void) => () => {
    change(false);
    act();
  };
  const map = side.stage.shown().map?.id;
  return (
    <Popover
      trigger={
        <Button size="s" tone="ghost">
          ほかの置き方
        </Button>
      }
      title="ほかの置き方"
      hideTitle
      wide
      side="top"
      align="center"
      open={open}
      onOpenChange={change}
    >
      <div className={styles.menu}>
        <Button tone="ghost" onClick={pick(() => onMiddle('enemyGroup'))}>
          地図の真ん中に、敵地点
        </Button>
        <Button tone="ghost" onClick={pick(() => onMiddle('via'))}>
          地図の真ん中に、曲がり目
        </Button>
        {onFront ? (
          <Button tone="ghost" onClick={pick(onFront)}>
            次は、いちばん前に入れる
          </Button>
        ) : null}
        {near.length === 0 || map === undefined ? (
          <p>ワープの印が見えるまで寄ると、ここから選べます</p>
        ) : (
          near.map(({ warp, word }) => (
            <Button key={warp.id} tone="ghost" onPointerEnter={() => side.marks.choose(warp.id)} onFocus={() => side.marks.choose(warp.id)} onClick={pick(() => onPut(warpStop(warp, map)))}>
              {word}
            </Button>
          ))
        )}
      </div>
    </Popover>
  );
}
