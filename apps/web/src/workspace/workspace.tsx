// 作業の場所（DK-0200）：横いっぱいの地図と、板1枚。住所の表で `shell` が同じ画面のあいだ、この1つが残り、板の中の本文だけが替わる。
//
// - 外側の束（screens.ts の SHELLS）は、`Workspace` に、地図のデータの口を渡すだけ。画面は、それぞれ `WorkBody`（body.tsx）を1つ描く。
// - 地図の束は、板より、あとから届く。届かなくても、板は、そのまま使える（地図の所にだけ、「もう一度」が出る）。
// - 書きかけ（直している途中のルート・計画の入力）は、ここでは持たない。
import { PAGES } from '@eliterundb/domain';
import { createContext, type ReactNode, type RefObject, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { liftDock } from '../frame/dock.tsx';
import { useHere, useSite } from '../navigation/here.ts';
import { Board } from '../ui/board.tsx';
import { Button } from '../ui/button.tsx';
import { cx } from '../ui/cx.ts';
import { Empty } from '../ui/empty.tsx';
import { useHandOff } from '../ui/hand-off.ts';
import { watchSize } from '../ui/size.ts';
import { WORDS } from '../ui/words.ts';
import { Grip, type Open, useSlide } from './grip.tsx';
import type { MapSide, Side, WorkMaps, WorkMarks } from './map-side.tsx';
import { Work } from './work.ts';
import styles from './workspace.module.css';

/** 本文が使う、置かれている所の様子と、動かす口。 */
export type Half = {
  readonly work: Work;
  /** 地図の物。届いていなければ null。 */
  readonly side: Side | null;
  /** 板が左にあるか（狭ければ、下）。 */
  readonly isWide: boolean;
  readonly open: Open;
  /** 狭い画面で、板を広げる・たたむ。 */
  readonly setOpen: (open: Open) => void;
  readonly titleId: string;
  /** さいごに出した本文。 */
  readonly lastRef: RefObject<string | null>;
  readonly over: HTMLElement | null;
  readonly beside: HTMLElement | null;
};
const HalfContext = createContext<Half | null>(null);
export function useHalf(): Half {
  const half = useContext(HalfContext);
  if (!half) throw new Error('本文の口は、作業の場所（Workspace）の中で使います。');
  return half;
}
/** 地図の物（台・印・ルート・範囲）。届くまで null。 */
export const useSide = (): Side | null => useHalf().side;

export type WorkspaceProps = { maps: WorkMaps; marks?: WorkMarks; children: ReactNode };
/** 外側の1つが描く。`children`：いまの画面（`WorkBody` を描く）。 */
export function Workspace({ maps, marks, children }: WorkspaceProps) {
  const { page } = useHere();
  const [name] = useState(() => (page && PAGES[page].shell) ?? 'work');
  const [beside, setBeside] = useState<HTMLElement | null>(null);
  return (
    <div className={styles.root}>
      <WorkHalf name={name} maps={maps} {...(marks && { marks })} beside={beside}>
        {children}
      </WorkHalf>
      <div ref={setBeside} className={styles.beside} />
    </div>
  );
}

/** 地図と板の1組。2つめ（取り込む元など）は、本文が `Beside` の中に、別の名前で置く。 */
export function WorkHalf({ name, maps, marks = {}, beside = null, children }: WorkspaceProps & { name: string; beside?: HTMLElement | null }) {
  const { spots } = useSite();
  const [work] = useState(() => new Work(name, spots));
  const [side, setSide] = useState<Side | null>(null);
  const [panel, setPanel] = useState<HTMLElement | null>(null);
  const [over, setOver] = useState<HTMLElement | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const isWide = useWide(root, panel);
  const [open, setOpen, slide] = useSlide(panel);
  const lastRef = useRef<string | null>(null);
  const titleId = useId();
  const isLow = !isWide && open === 'low';
  useLayoutEffect(() => (isLow && panel ? (liftDock(panel) ?? undefined) : undefined), [isLow, panel]);
  const half = useMemo(() => ({ work, side, isWide, open, setOpen, titleId, lastRef, over, beside }), [work, side, isWide, open, setOpen, titleId, over, beside]);
  return (
    <div ref={root} className={cx(styles.half, isWide ? styles.wide : styles.narrow)} data-open={isWide ? undefined : open}>
      <Board ref={setPanel} aria-labelledby={titleId} className={styles.panel}>
        {isWide ? null : <Grip open={open} onOpen={setOpen} onSlide={slide} />}
        <div className={styles.inside}>
          <HalfContext value={half}>{children}</HalfContext>
        </div>
      </Board>
      {/* 板をいっぱいに広げているあいだは、地図は、下に隠れている。 */}
      <div className={styles.map} inert={!isWide && open === 'full'}>
        <Later shell={name}>{(Map) => <Map work={work} maps={maps} marks={marks} panel={panel} edge={isWide ? 'left' : 'bottom'} onReady={setSide} slot={setOver} />}</Later>
      </div>
    </div>
  );
}

/** 板を左に置ける幅（rem。字を大きくしている人には、そのぶん広い幅から。workspace.module.css にも、同じ値がある）。低い所（横に倒した電話）では、下に置くと、地図が、ほとんど出ないので、もう少し狭くても、左に置く。 */
const WIDE = 47.5;
const LOW = { width: 40, height: 25 };
function useWide(root: RefObject<HTMLElement | null>, panel: HTMLElement | null): boolean {
  const [isWide, setWide] = useState(true);
  useLayoutEffect(() => {
    const el = root.current;
    if (!el) return undefined;
    const fit = () => {
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const [width, height] = [el.clientWidth / rem, el.clientHeight / rem];
      setWide(width >= WIDE || (width >= LOW.width && height < LOW.height));
    };
    fit();
    return watchSize(panel ? [el, panel] : [el], fit); // 字の大きさだけが替わったときは、板の大きさで、気づく
  }, [root, panel]);
  return isWide;
}

/** 地図の束を読んで、描く。届かなければ、訳と「もう一度」。 */
function Later({ shell, children }: { shell: string; children: (Map: typeof MapSide) => ReactNode }) {
  const site = useSite();
  const [got, setGot] = useState<{ readonly Map: typeof MapSide } | 'waiting' | 'lost'>('waiting');
  const [trying, setTrying] = useState(false);
  const load = useCallback((part: typeof site.part) => part(`shell.${shell}.map`, () => import('./map-side.tsx')).then(({ MapSide: Map }) => setGot({ Map }), () => setGot('lost')), [shell]);
  useEffect(() => void load(site.part), [load, site]);
  if (typeof got === 'object') return children(got.Map);
  return (
    <div role="status" className={styles.later}>
      {got === 'waiting' ? (
        <span className="sr-only">{WORDS.loading}</span>
      ) : (
        <Empty
          action={
            <Again
              pending={trying}
              onClick={() => {
                setTrying(true);
                void load(site.partAgain).finally(() => setTrying(false));
              }}
            />
          }
        >
          地図を読み込めませんでした
        </Empty>
      )}
    </div>
  );
}
/** 地図が届いて消えるときは、焦点を、近くの物へ渡す。 */
function Again(props: { pending: boolean; onClick: () => void }) {
  const self = useRef<HTMLSpanElement>(null);
  useHandOff(self, 'main');
  return (
    <span ref={self}>
      <Button {...props}>もう一度</Button>
    </span>
  );
}

/** 地図の上に、本文が置く物（その本文だけの道具・吹き出し）。地図が届くまで、出ない。置く場所は、中で決める。 */
export function OnMap({ children }: { children: ReactNode }) {
  const { over } = useHalf();
  return over && createPortal(children, over);
}
/** 右に並べる、もう1組（`WorkHalf` を1つ入れる）。もとの地図は、狭くなった所に、いまの物を、入れ直す。1つに戻せば、もとの寄り方に戻る。 */
export function Beside({ children }: { children: ReactNode }) {
  const { beside } = useHalf();
  return beside && createPortal(children, beside);
}
