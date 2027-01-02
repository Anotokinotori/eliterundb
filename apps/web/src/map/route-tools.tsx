import type { RouteStop } from '@eliterundb/domain';
import { type CSSProperties, type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cx } from '../ui/cx.ts';
import { isKeyed } from '../ui/fresh.ts';
import { useHandOff } from '../ui/hand-off.ts';
import { IconButton, type IconButtonProps } from '../ui/icon-button.tsx';
import { AddIcon, LessIcon } from '../ui/icons.tsx';
import { isComposing } from '../ui/keys.ts';
import { watchSize } from '../ui/size.ts';
import type { MapRoute, RouteShown } from './map-route.ts';
import { MapPin, useMapShown } from './map-view.tsx';
import type { RoutePictures } from './route-picture.ts';
import type { RouteRange } from './route-shape.ts';
import styles from './route.module.css';

/** ルートを、台に載せておく。返すもの：いま出しているもの。 */
export function useMapRoute(route: MapRoute): RouteShown {
  useLayoutEffect(() => route.attach(), [route]);
  return useSyncExternalStore(route.subscribe, route.shown);
}

/** 矢印のキーの向き（右・下）。 */
const WAYS: Readonly<Record<string, readonly [right: number, down: number]>> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const COUNTS: Readonly<Record<string, number>> = { '+': 1, '=': 1, ';': 1, '-': -1, _: -1 };

/**
 * 選んだ地点（DK-0192）。`MapView` の中に置く。印の絵は、地図の面にあり、これは、その場所に重なる、名前を持った部品。
 * 直しているあいだは、敵地点の両どなりに、数を増減するボタンが出る（UI-DEC-0143）。地図を押す・引っ張るのをじゃまするのは、その2つだけ。
 */
export function RouteStopTool({ route }: { route: MapRoute }) {
  const { stops, chosen, mode, moving } = useSyncExternalStore(route.subscribe, route.shown);
  const { map } = useMapShown(route.stage);
  const stop = chosen === null ? undefined : stops[chosen];
  if (chosen === null || stop === undefined || stop.at.map !== map?.id) return null;
  const { x, y } = route.spotOf(chosen) ?? stop.at;
  return (
    <MapPin stage={route.stage} x={x} y={y}>
      <Tool route={route} stop={chosen} count={stop.kind === 'enemyGroup' ? stop.plannedCount : null} isEditing={mode !== 'look'} isMovable={mode !== 'look' && stop.kind !== 'warp'} isMoving={moving !== null} />
    </MapPin>
  );
}

type ToolProps = { route: MapRoute; stop: number; count: number | null; isEditing: boolean; isMovable: boolean; isMoving: boolean };
function Tool({ route, stop, count, isEditing, isMovable, isMoving }: ToolProps) {
  const self = useRef<HTMLDivElement>(null);
  const help = useId();
  useHandOff(self, '[data-map]');
  const canCount = isEditing && count !== null;
  const onKeyDown = (event: KeyboardEvent) => {
    if (isComposing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    const [way, by] = [isMovable ? WAYS[event.key] : undefined, canCount ? COUNTS[event.key] : undefined];
    if (way === undefined && by === undefined) return;
    event.preventDefault();
    if (way !== undefined) route.step(stop, way[0], way[1], event.shiftKey);
    if (by !== undefined) route.count(stop, by);
  };
  return (
    <div ref={self} role="group" aria-label="選んだ地点" data-moving={isMoving || undefined} className={styles.tool} style={{ '--beside': route.besideOf(stop) } as CSSProperties}>
      {canCount ? <CountButton label="1体減らす" icon={LessIcon} aria-disabled={count <= 0} className={styles.less} onClick={() => route.count(stop, -1)} /> : null}
      <button type="button" aria-label={route.nameOf(stop)} aria-describedby={isMovable ? help : undefined} className={styles.mark} onKeyDown={onKeyDown} onClick={() => route.press(stop)} />
      {canCount ? <CountButton label="1体増やす" icon={AddIcon} aria-disabled={count >= 999} className={styles.more} onClick={() => route.count(stop, 1)} /> : null}
      {isMovable ? (
        <span id={help} hidden>
          矢印のキーで動かします。{canCount ? '＋と−で、予定の数を変えます。' : null}
        </span>
      ) : null}
      {canCount ? (
        <span role="status" className="sr-only">
          予定{count}体
        </span>
      ) : null}
    </div>
  );
}

/**
 * 数を増減するボタン。見るだけになった・数の無い地点に替わったときは、消えるので、焦点を、地点へ渡す。
 * 受けるのは、このボタンを押し始めた分だけ：指で地図に置くと、ボタンは、前に選んでいた場所に出てから動く。その押しの終わり（click）が、そこに当たる。
 */
function CountButton({ onClick, ...props }: IconButtonProps & { onClick: () => void }) {
  const self = useRef<HTMLButtonElement>(null);
  const isOwn = useRef(false);
  useHandOff(self, '[role=group]');
  useEffect(() => {
    const heard = ({ target }: PointerEvent) => void (isOwn.current = target instanceof Node && self.current?.contains(target) === true);
    window.addEventListener('pointerdown', heard, true);
    return () => window.removeEventListener('pointerdown', heard, true);
  }, []);
  return (
    <IconButton
      ref={self}
      {...props}
      onClick={(event) => {
        if (isOwn.current || isKeyed(event)) onClick();
      }}
    />
  );
}

type RoutePictureProps = {
  /** 画面が1つ作って、並ぶ絵の全部で使う。 */
  pictures: RoutePictures;
  /** 同じ中身なら、同じ物を渡す（替わるたびに、描き直す）。 */
  stops: readonly RouteStop[];
  range?: RouteRange | null;
  /** 読み上げの名前。隣に同じ名前の文があるときは、空にする。 */
  label: string;
  /** 大きさは、ここで決める。 */
  className?: string;
};
/** ルートの絵1枚（DK-0193）。見える所に近づいたら描く。描く前に離れたら、やめる。大きさが替わったら、描き直す。 */
export function RoutePicture({ pictures, stops, range = null, label, className }: RoutePictureProps) {
  const self = useRef<HTMLCanvasElement>(null);
  const [isNear, setNear] = useState(false);
  /** 測った大きさ。測る前と、閉じた箱の中では 0（0 では、描かない）。 */
  const [[width, height], setSize] = useState<readonly [number, number]>([0, 0]);
  const turn = useSyncExternalStore(pictures.subscribe, pictures.turn);
  const [first, last] = [range?.first ?? null, range?.last ?? null];
  useEffect(() => {
    const el = self.current;
    if (el === null) return undefined;
    const near = new IntersectionObserver((all) => setNear(all.at(-1)?.isIntersecting ?? false), { rootMargin: '200px' });
    near.observe(el);
    const stop = watchSize([el], () => setSize([el.clientWidth, el.clientHeight]));
    return () => {
      near.disconnect();
      stop();
    };
  }, []);
  useEffect(() => {
    if (self.current === null || !isNear) return undefined;
    const stop = new AbortController();
    void pictures.paint(self.current, { stops, range: first === null || last === null ? null : { first, last }, width, height, ratio: Math.min(2, devicePixelRatio) }, stop.signal);
    return () => stop.abort();
  }, [pictures, stops, first, last, isNear, width, height, turn]);
  return <canvas ref={self} role={label ? 'img' : undefined} aria-label={label || undefined} aria-hidden={label ? undefined : true} className={cx(styles.picture, className)} />;
}
