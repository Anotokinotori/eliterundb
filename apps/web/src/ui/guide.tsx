import { type CSSProperties, createContext, type ReactNode, type RefObject, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { cx } from './cx.ts';
import styles from './guide.module.css';
import { Clock, framesOf, type Move, type Plan, type Pose, plan, sceneAt } from './guide-clock.ts';
import { IconButton } from './icon-button.tsx';
import { PauseIcon, PlayIcon } from './icons.tsx';
import { useLessMotion } from './media.ts';
import { motionOf } from './motion.ts';
import { Press } from './press.tsx';
import { WORDS } from './words.ts';

export type Scene = {
  /** 字幕。1行で、することを言う。読み上げにも、これだけが伝わる。 */
  say: string;
  /** 秒。 */
  lasts: number;
  /** 止めた絵にするときの時刻（場面の頭からの秒）。省くと、場面の終わり。 */
  still?: number;
};
export type Film = {
  /** 音の無い映像。長さは、場面の長さの合計と同じにする。見える所に来てから、読みに行く。 */
  src: string;
  /** 場面ごとの、止めた絵。映像が届くまでと、届かないとき、動きを減らす設定のときに出る。 */
  stills: readonly string[];
};
export type GuideProps = {
  /** 何の使い方か。読み上げの名前になる。 */
  label: string;
  /** 場面の並び。替えるときは、外に置いた定数ごと替える。 */
  scenes: readonly Scene[];
  /** 絵。Act・During・ByClock で書く。読み上げには伝わらない。 */
  children?: ReactNode;
  /** 絵の下に敷く映像。無くても、絵だけで分かるようにしておく。 */
  film?: Film | undefined;
  /** 絵の、縦横の比。 */
  ratio?: string;
  className?: string;
};

type Stage = {
  clock: Clock;
  plan: Plan;
  /** 止めた絵のときの、場面の番号。 */
  only?: number;
};
export type { Move, Pose } from './guide-clock.ts';

const Stage = createContext<Stage | null>(null);
const Own = createContext(0);
function useStage() {
  const stage = useContext(Stage);
  if (!stage) throw new Error('Act・During・ByClock は、Guide の中に置きます。');
  return stage;
}

export type ActProps = {
  /** はじめの姿。 */
  from?: Pose;
  /** 動きの並び（時刻の順）。 */
  moves: readonly Move[];
  children?: ReactNode;
  className?: string | undefined;
};

/** 時刻で動く物。場面をまたいで残る物は、During の外に置き、`scene` で、どの場面の動きかを書く。 */
export function Act({ from = {}, moves, children, className }: ActProps) {
  const { clock, plan: scenes } = useStage();
  const own = useContext(Own);
  const self = useRef<HTMLDivElement>(null);
  const written = JSON.stringify([from, moves]);
  useLayoutEffect(() => {
    const el = self.current;
    if (!el) return;
    const [start, all] = JSON.parse(written) as [Pose, Move[]];
    return clock.move(el, framesOf(start, all, scenes, own, motionOf(el)));
  }, [clock, scenes, own, written]);
  return (
    <div ref={self} className={className}>
      {children}
    </div>
  );
}

export type DuringProps = {
  /** 何番めの場面か（0 から）。 */
  scene: number;
  /** この場面まで続けて出す。省くと、scene だけ。 */
  through?: number;
  children: ReactNode;
  /** 省くと、絵の全部に重なる層になる。 */
  className?: string | undefined;
};

/** その場面のあいだだけ出る物。場面の替わりめで、すぐ替わる。 */
export function During({ scene, through = scene, children, className = styles.layer }: DuringProps) {
  const { only } = useStage();
  // 止めた絵では、その場面の物だけを置く。
  if (only !== undefined && (only < scene || only > through)) return null;
  return <Own value={scene}>{only === undefined ? <Shown {...{ scene, through, className }}>{children}</Shown> : <div className={className}>{children}</div>}</Own>;
}
function Shown({ scene, through, children, className }: Required<Pick<DuringProps, 'scene' | 'through' | 'children'>> & { className: string | undefined }) {
  const { starts } = useStage().plan;
  const moves: Move[] = [];
  if (scene > 0) moves.push({ scene, at: 0, takes: 0, opacity: 1 });
  if (through + 1 < starts.length) moves.push({ scene: through + 1, at: 0, takes: 0, opacity: 0 });
  return (
    <Act from={{ opacity: scene > 0 ? 0 : 1 }} moves={moves} className={className}>
      {children}
    </Act>
  );
}

/** 時刻で替わる字（タイマーなど）。`of` は、はじめ（During の中では、その場面の頭）からの秒を受けて、字を返す。 */
export function ByClock({ of, className }: { of: (seconds: number) => string; className?: string }) {
  const { clock, plan: scenes } = useStage();
  const start = scenes.starts[useContext(Own)] ?? 0;
  const self = useRef<HTMLSpanElement>(null);
  const write = useRef<(at: number) => void>(undefined);
  useLayoutEffect(() => {
    write.current = (at) => {
      const el = self.current;
      const text = of(Math.max(0, at - start));
      if (el && el.textContent !== text) el.textContent = text;
    };
    write.current(clock.at); // 止まっているあいだに of が替わっても、字を替える
  });
  useLayoutEffect(() => clock.text((at) => write.current?.(at)), [clock]);
  return <span ref={self} className={className} />;
}

function Picture({ still, ratio, children }: { still: ReactNode; ratio: string; children: ReactNode }) {
  return (
    <div className={styles.picture} style={{ aspectRatio: ratio }} aria-hidden="true">
      {still}
      {children}
    </div>
  );
}
/** 映像の、止めた絵。届かなければ、何も出さない（上の絵だけで分かる）。 */
function StillFrame({ film, at }: { film: Film | undefined; at: number }) {
  const src = film?.stills[at];
  const [failed, setFailed] = useState<string>();
  return src && failed !== src ? <img src={src} alt="" className={styles.film} onError={() => setFailed(src)} /> : null;
}

/** 使い方を、動く絵と字幕で見せる面（UI-DEC-0125。DK-0119）。 */
export function Guide(props: GuideProps) {
  return useLessMotion() ? <Stills {...props} /> : <Playing {...props} />;
}

/** 動きを減らす設定のとき：場面ごとの、止めた絵と字幕を、順に並べる。 */
function Stills({ label, scenes, children, film, ratio = '16 / 9', className }: GuideProps) {
  const stages = useMemo(() => {
    const all = plan(scenes.map((s) => s.lasts));
    return scenes.map((s, only) => ({ only, plan: all, clock: new Clock(all.total, (all.starts[only] ?? 0) + Math.min(s.still ?? s.lasts, s.lasts - 0.001)) }));
  }, [scenes]);
  return (
    <ol aria-label={label} className={cx(styles.stills, className)}>
      {stages.map((stage) => (
        <li key={stage.only} className={cx('on-ink', styles.guide)}>
          <Stage value={stage}>
            <Picture ratio={ratio} still={<StillFrame film={film} at={stage.only} />}>
              {children}
            </Picture>
          </Stage>
          <p className={cx(styles.say, styles.strip)}>{scenes[stage.only]?.say}</p>
        </li>
      ))}
    </ol>
  );
}

function Playing({ label, scenes, children, film, ratio = '16 / 9', className }: GuideProps) {
  const stage = useMemo<Stage>(() => {
    const all = plan(scenes.map((s) => s.lasts));
    return { plan: all, clock: new Clock(all.total) };
  }, [scenes]);
  const { clock, plan: all } = stage;
  const self = useRef<HTMLDivElement>(null);
  const seen = useSeen(self);
  /** asked は、押して決めたこと。go は、指していても、焦点があっても動かす（離れるまで）。
   * 指した直後に押すと、描き直しが間に合わないので、いつも、いまの値から次を決める。 */
  const [will, setWill] = useState<{ asked?: 'go' | 'stop' | undefined; pointed: boolean; keyed: boolean }>({ pointed: false, keyed: false });
  const [at, setAt] = useState({ stage, scene: 0, jumps: 0 });
  // 場面の並びごと差し替わったら、時計と一緒に、印も、はじめに戻す。
  if (at.stage !== stage) setAt({ stage, scene: 0, jumps: 0 });
  const { asked } = will;
  const moving = seen && (asked === 'go' || (asked === undefined && !will.pointed && !will.keyed));
  const hold = (next: { pointed: boolean } | { keyed: boolean }) =>
    setWill((now) => {
      const all = { ...now, ...next };
      return all.asked === 'go' && !all.pointed && !all.keyed ? { ...all, asked: undefined } : all;
    });
  const go = () => setWill((now) => ({ ...now, asked: now.pointed || now.keyed ? 'go' : undefined }));
  const stop = () => setWill((now) => ({ ...now, asked: 'stop' }));

  useLayoutEffect(() => {
    if (moving) clock.go();
    else clock.stop();
    return () => clock.stop();
  }, [moving, clock]);
  // いまの場面の印を、場面の替わりめで移す。絵と棒は、これを待たずに、時刻で替わる。場面が1つでも、はじめに戻るたびに知らせる（映像が、終わりで止まったままにならないように）。
  useEffect(() => {
    if (!moving) return;
    let wait: ReturnType<typeof setTimeout>;
    const next = () => {
      const scene = sceneAt(all, clock.at);
      setAt((now) => ({ ...now, scene }));
      wait = setTimeout(next, ((all.starts[scene + 1] ?? all.total) - clock.at) * 1000 + 10);
    };
    next();
    return () => clearTimeout(wait);
  }, [moving, clock, all, at.jumps]);

  const jump = (scene: number) => {
    const start = all.starts[scene] ?? 0;
    const { lasts = 0, still = lasts } = scenes[scene] ?? {};
    // 止めているときは、その場面の、止めた絵を見せる（頭の絵は、まだ何も起きていない）。
    clock.seek(asked === 'stop' ? start + Math.min(still, lasts - 0.001) : start);
    setAt((now) => ({ ...now, scene, jumps: now.jumps + 1 }));
    if (asked !== 'stop') go();
  };
  // 指しているだけのときは、もう止まっていても「止める」のまま（押そうとしたときに、逆のことに替わらないように）。
  const stopped = asked === 'stop' || (will.keyed && asked !== 'go');
  return (
    <div
      ref={self}
      role="group"
      aria-label={label}
      className={cx('on-ink', styles.guide, className)}
      onPointerEnter={(event) => hold({ pointed: event.pointerType !== 'touch' })}
      onPointerLeave={() => hold({ pointed: false })}
      onFocus={(event) => hold({ keyed: event.target.matches(':focus-visible') })}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) hold({ keyed: false });
      }}
    >
      <Stage value={stage}>
        <Picture
          ratio={ratio}
          still={
            <>
              <StillFrame film={film} at={at.scene} />
              {film ? <FilmLayer key={film.src} src={film.src} clock={clock} moving={moving} near={seen} at={at} /> : null}
            </>
          }
        >
          {children}
        </Picture>
        <div className={styles.strip}>
          {/* 字幕は、棒の名前が、順番に1度だけ伝える。 */}
          <div className={styles.lines} aria-hidden="true">
            {scenes.map((s, i) => (
              <During key={i} scene={i} className={styles.say}>
                {s.say}
              </During>
            ))}
          </div>
          <div className={styles.controls}>
            <IconButton label={stopped ? WORDS.go : WORDS.stop} icon={stopped ? PlayIcon : PauseIcon} onClick={stopped ? go : stop} />
            <ol className={styles.bars}>
              {scenes.map((s, i) => (
                <li key={i} style={{ '--lasts': s.lasts } as CSSProperties}>
                  <Press aria-label={s.say} aria-current={i === at.scene ? 'step' : undefined} className={styles.bar} onClick={() => jump(i)}>
                    <Act from={{ stretch: 0 }} moves={[{ scene: i, at: 0, takes: s.lasts, stretch: 1, even: true }]} className={styles.fill} />
                  </Press>
                </li>
              ))}
            </ol>
          </div>
        </div>
      </Stage>
    </div>
  );
}

/** 見えているか：半分くらいが画面の中にあり、タブが前にある。 */
function useSeen(self: RefObject<HTMLElement | null>) {
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    const el = self.current;
    if (!el) return;
    let near = false;
    const tell = () => setSeen(near && document.visibilityState === 'visible');
    const watch = new IntersectionObserver(
      (entries) => {
        for (const { intersectionRatio, intersectionRect, rootBounds } of entries) near = intersectionRatio >= 0.5 || intersectionRect.height >= (rootBounds?.height ?? Number.POSITIVE_INFINITY) / 2;
        tell();
      },
      { threshold: [0, 0.25, 0.5, 0.75, 1] },
    );
    watch.observe(el);
    document.addEventListener('visibilitychange', tell);
    return () => {
      watch.disconnect();
      document.removeEventListener('visibilitychange', tell);
    };
  }, [self]);
  return seen;
}

/** 映像と、絵の時刻のずれを、これより大きくしない（秒）。 */
const APART = 0.15;

/** 映像。絵の時計に合わせる。続けて出せるだけ届くまでは、見せない（止めた絵が、代わりに見えている）。 */
function FilmLayer({ src, clock, moving, near, at }: { src: string; clock: Clock; moving: boolean; near: boolean; at: { scene: number; jumps: number } }) {
  const self = useRef<HTMLVideoElement>(null);
  const [asked, setAsked] = useState(false);
  const [state, setState] = useState<'waiting' | 'ready' | 'failed'>('waiting');
  if (near && !asked) setAsked(true);
  // 場面が替わるたび（at）にも、ずれを直す。
  useEffect(() => {
    const film = self.current;
    if (!film || state !== 'ready') return;
    if (Math.abs(film.currentTime - clock.at) > APART) film.currentTime = clock.at;
    if (moving) film.play().catch((error: DOMException) => error.name !== 'AbortError' && setState('failed')); // 始まる前に止めたときは、AbortError
    else film.pause();
  }, [state, moving, clock, at]);
  if (!asked || state === 'failed') return null;
  return (
    <video
      ref={self}
      src={src}
      muted
      playsInline
      preload="auto"
      tabIndex={-1}
      className={cx(styles.film, state === 'waiting' && styles.waiting)}
      onCanPlayThrough={() => setState('ready')}
      onWaiting={() => setState('waiting')}
      onError={() => setState('failed')}
    />
  );
}
