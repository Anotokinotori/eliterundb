// 指・マウス・車輪・つまむ・キーを、視点に渡す（DK-0174）。DOM の出来事を読むのは、ここだけ。
//
// - `field` は、地図の面だけを包む。板と道具は、その外にあるので、上の操作は、ここに届かない。
// - ページの一部のとき（`inPage`）：1本の指と、ただの車輪は、ページの送りに譲る。2本の指・Ctrl＋車輪・マウスは、地図が受ける。
import { isComposing } from '../ui/keys.ts';
import type { Camera } from './camera.ts';
import type { Hands } from './hands.ts';
import type { Point } from './view.ts';

/** 引っ張ったとみる長さ（px）。指は、押しただけでも、少しずれる。 */
const SLOP = { mouse: 4, touch: 9 } as const;
/** 車輪の 1px で寄る段。つまむ動き（Ctrl つきで届く）は、数が小さい。1回で寄る限り。 */
const WHEEL = { plain: 0.005, pinch: 0.012, most: 0.5 } as const;
/** 矢印のキーで動く長さ（px）。Shift で、大きく。 */
const STEP = { small: 120, large: 360 } as const;

export interface ListenOptions {
  readonly camera: Camera;
  readonly hands: Hands;
  readonly inPage: boolean;
  readonly signal: AbortSignal;
  /** 視点が、動いたか、動き始めた。 */
  readonly moved: () => void;
  readonly whole: () => void;
  /** マウスを乗せている点。離れたら null。 */
  readonly over: (point: Point | null) => void;
}

/** Safari の、つまむ出来事（トラックパッド）。 */
interface GestureEvent extends UIEvent {
  readonly scale: number;
  readonly clientX: number;
  readonly clientY: number;
}

export function listen(field: HTMLElement, { camera, hands, inPage, signal, moved, whole, over }: ListenOptions): void {
  const on = <T extends Event>(type: string, heard: (event: T) => void): void => field.addEventListener(type, heard as EventListener, { signal, passive: false });
  const pointOf = ({ clientX, clientY }: { readonly clientX: number; readonly clientY: number }): Point => {
    const { left, top } = field.getBoundingClientRect();
    return { x: clientX - left, y: clientY - top };
  };
  const wheel = (by: number, event: { readonly clientX: number; readonly clientY: number }): void => {
    camera.wheel(Math.min(Math.max(by, -WHEEL.most), WHEEL.most), pointOf(event));
    moved();
  };

  on<PointerEvent>('pointerdown', (event) => {
    // 右ボタンと、Mac の Ctrl＋クリック（同じ意味）は、ブラウザのもの。
    if (event.button !== 0 || event.ctrlKey) return;
    field.setPointerCapture(event.pointerId);
    const isTouch = event.pointerType !== 'mouse';
    hands.down(event.pointerId, pointOf(event), inPage && event.pointerType === 'touch' ? Infinity : isTouch ? SLOP.touch : SLOP.mouse, isTouch);
    moved();
  });
  on<PointerEvent>('pointermove', (event) => {
    if (hands.has(event.pointerId)) {
      // 離したことが、届かなかった（右ボタンの一覧が出た・窓が替わった・ほかのボタンを押したまま、左だけを離した）。
      if ((event.buttons & 1) === 0) hands.cancel(event.pointerId);
      else hands.move(event.pointerId, pointOf(event), event.timeStamp);
      moved();
    }
    if (event.pointerType === 'mouse') over(pointOf(event));
  });
  on<PointerEvent>('pointerup', (event) => {
    hands.up(event.pointerId, event.timeStamp);
    if (event.pointerType === 'mouse') over(pointOf(event));
    moved();
  });
  const cancel = (event: PointerEvent): void => {
    hands.cancel(event.pointerId);
    moved();
  };
  on('pointercancel', cancel);
  on('lostpointercapture', cancel);
  on('pointerleave', () => over(null));
  // 2本の指のあいだ、ページの送りと、ページの拡大を止める。
  const two = (event: TouchEvent): void => {
    if (event.touches.length > 1 && event.cancelable) event.preventDefault();
  };
  on('touchstart', two);
  on('touchmove', two);
  // 指で長く押したときの、画像の一覧を出さない。
  on<PointerEvent>('contextmenu', (event) => {
    if (hands.count > 0) event.preventDefault();
  });

  // 物を引っ張っている途中の Esc は、それを元へ戻すだけ（まわりの入れ物は、閉じない）。焦点が、どこにあっても。
  const stopCarry = (event: KeyboardEvent): void => {
    if (isComposing(event) || event.key !== 'Escape' || !hands.letGo()) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    moved();
  };
  addEventListener('keydown', stopCarry, { signal, capture: true });

  on<WheelEvent>('wheel', (event) => {
    const isPinch = event.ctrlKey || event.metaKey;
    if (inPage && !isPinch) return;
    event.preventDefault();
    const px = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? field.clientHeight : 1);
    if (px !== 0) wheel(-px * (isPinch ? WHEEL.pinch : WHEEL.plain), event);
  });
  let scale = 1;
  on<GestureEvent>('gesturestart', (event) => {
    event.preventDefault();
    ({ scale } = event);
  });
  on<GestureEvent>('gesturechange', (event) => {
    event.preventDefault();
    // 指でのつまみは、もう受けている。
    if (hands.count === 0) wheel(Math.log2(event.scale / scale), event);
    ({ scale } = event);
  });

  on<KeyboardEvent>('keydown', (event) => {
    if (isComposing(event) || event.ctrlKey || event.metaKey || event.altKey) return;
    const step = event.shiftKey ? STEP.large : STEP.small;
    const acts: Record<string, () => void> = {
      ArrowLeft: () => camera.pan(-step, 0),
      ArrowRight: () => camera.pan(step, 0),
      ArrowUp: () => camera.pan(0, -step),
      ArrowDown: () => camera.pan(0, step),
      '+': () => camera.zoom(1),
      '=': () => camera.zoom(1),
      '-': () => camera.zoom(-1),
      _: () => camera.zoom(-1),
      '0': whole,
      Home: whole,
    };
    const act = acts[event.key];
    if (act === undefined) return;
    event.preventDefault();
    act();
    moved();
  });
}
