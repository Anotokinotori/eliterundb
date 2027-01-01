// いま開いている入れ物の並びと、その上に出す窓の置き場所（DK-0152）。
// 使うのは、入れ物の部品（overlay.tsx・side-panel.tsx）と、戻る操作を受ける所（navigation/）と、枠と、管理の画面の頭だけ。ほかの画面からは使わない。
import { createContext, type ReactNode, useContext, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';

type Layer = {
  readonly id: string;
  /** いくつの入れ物の中にあるか。 */
  readonly deep: number;
  /** 閉じ方。住所で開いた入れ物なら null（住所が1つ戻れば、閉じる）。 */
  readonly close: (() => void) | null;
  /** 枠が出す窓か（窓の中には、窓を置かない）。 */
  readonly isWindow: boolean;
};

/** 下から上。 */
let open: readonly Layer[] = [];
const watchers = new Set<() => void>();
const tell = () => {
  for (const heard of watchers) heard();
};
function change(next: readonly Layer[]) {
  open = next.toSorted((a, b) => a.deep - b.deep); // 重ねた2つを、いちどに開くと、上のほうが先に来る
  tell();
}
const watch = (heard: () => void) => {
  watchers.add(heard);
  return () => void watchers.delete(heard);
};

/** 戻る操作を受ける：いちばん上が、住所を持たない入れ物なら、それを閉じて true。 */
export function closeTop(): boolean {
  const close = open.at(-1)?.close;
  close?.();
  return Boolean(close);
}

/** いちばん上の入れ物か（印で聞く）。重ねた2つが、いちどに開くと、焦点は、上だけに置く。 */
export const isTop = (id: string) => open.at(-1)?.id === id;

/** いくつの入れ物の中に、置かれているか。中から開く入れ物は、その入れ物の `children` か `foot` に書く（外に並べて書くと、分からない）。 */
export const InOverlay = createContext(0);

/** 閉じていく入れ物の中か。消え終わるまで、中身は前のまま残るが、もう無い物とみる（書きかけの守りが、使う）。 */
export const InClosing = createContext(false);

const Windows = createContext<ReactNode>(null);
const InWindow = createContext(false);
/** 束の中から足した窓。枠の窓の、次に置く。 */
let added: ReactNode = null;
/** 枠が書けない窓（管理の束にある、確かめの窓）を1つ、枠の窓と同じ所に出す。node：描くたびに替わらない物。 */
export function useWindow(node: ReactNode) {
  useLayoutEffect(() => {
    added = node;
    tell();
    return () => {
      added = null;
      tell();
    };
  }, [node]);
}

/** 入れ物の部品が呼ぶ：開いているあいだ、並びに入れる。返すもの：この入れ物の印。 */
export function useLayer(shown: boolean, onClose: () => void, addressed: boolean): string {
  const id = useId();
  const deep = useContext(InOverlay);
  const isWindow = useContext(InWindow);
  const close = useRef(onClose);
  useLayoutEffect(() => {
    close.current = onClose;
  });
  useLayoutEffect(() => {
    if (!shown) return;
    change([...open, { id, deep, isWindow, close: addressed ? null : () => close.current() }]);
    return () => change(open.filter((layer) => layer.id !== id));
  }, [shown, id, deep, isWindow, addressed]);
  return id;
}

/**
 * 枠が出す窓（止めている知らせ・書きかけを消すかを尋ねる窓）を、いちばん上の入れ物の中に置く。
 * 外に並べて置くと、借りた部品は、上に重なったと分からず、Esc や後ろを押したときに、下の入れ物まで閉じる。
 */
export function OnTop({ windows, children }: { windows: ReactNode; children: ReactNode }) {
  return (
    <Windows value={windows}>
      {children}
      <TopSlot layer={null} />
    </Windows>
  );
}

const placeOf = (layer: string | null) => {
  if ((open.findLast((one) => !one.isWindow)?.id ?? null) === layer) return 'here';
  return layer === null || open.some((one) => one.id === layer || one.isWindow) ? 'elsewhere' : 'closing';
};
/** 窓の置き場所。入れ物の部品と、枠の外側に、1つずつ。 */
export function TopSlot({ layer }: { layer: string | null }) {
  const windows = useContext(Windows);
  const more = useSyncExternalStore(watch, () => added);
  const place = useSyncExternalStore(watch, () => placeOf(layer));
  const [here, setHere] = useState(false);
  // 一緒に閉じた入れ物と窓は、そのまま一緒に消える。窓だけが開いたままなら、残った所へ移す（2つ出さない）。
  if (place !== 'closing' && here !== (place === 'here')) setHere(place === 'here');
  if (!here || windows === null) return null;
  return (
    <Windows value={null}>
      <InWindow value={true}>
        {windows}
        {more}
      </InWindow>
    </Windows>
  );
}
