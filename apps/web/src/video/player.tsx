// YouTube の動画の枠1つと、外からの操作。1つの画面に、1つだけ置く（同時に2つ鳴らさない）。
import { youtubeUrl, type YoutubeId } from '@eliterundb/domain';
import { useEffect, useRef, useState } from 'react';
import { Button, buttonClass } from '../ui/button.tsx';
import { Key } from '../ui/shortcut.tsx';
import { timeText } from '../ui/time-text.ts';
import styles from './player.module.css';
import { asking, frameUrl, hear, type Heard, LISTENING, PLACE, whyNot } from './talk.ts';

/** 合図が来ないまま、これだけたったら、言う（ミリ秒。画面に出ているあいだだけ、数える）。 */
const SILENCE = 10_000;
/** 聞いていることを、伝え直す間と、回数の限り。 */
const AGAIN = 250;
const TRIES = SILENCE / AGAIN;
const STEP = 5;

type PlayerProps = {
  id: YoutubeId;
  /** 何の動画か（読み上げの名前）。 */
  title: string;
  /** 始める位置（秒）。 */
  from?: number;
  /** はじめから、2倍の速さで。 */
  fast?: boolean;
  /** キーの近道を付ける（受けるのは、useShortcuts を呼んだ画面）。 */
  keys?: boolean;
};

/** 聞いた今。位置は、別に持つ。 */
type Now = Omit<Heard, 'seconds'>;
/** 聞いた分を足す。替わらなければ、同じ物を返す（描き直さない）。 */
const changed = (was: Now | null, next: Now): Now => (was !== null && (Object.keys(next) as (keyof Now)[]).every((key) => was[key] === next[key]) ? was : { ...was, ...next });
const placeWord = (seconds: number) => timeText(seconds * 1000).main;

/** 動画が替わったら、枠ごと、はじめから。 */
export const Player = (props: PlayerProps) => <Film key={props.id} {...props} />;

function Film({ id, title, from = 0, fast = false, keys = false }: PlayerProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [loaded, setLoaded] = useState(false);
  /** いまの位置（秒）と、その字を出す所。1秒に何度も届くので、画面を描き直さずに、字だけを替える。 */
  const at = useRef(from);
  const place = useRef<HTMLSpanElement>(null);
  const move = (to: number) => {
    at.current = to;
    const word = placeWord(to);
    if (place.current !== null && place.current.textContent !== word) place.current.textContent = word;
  };
  /** 聞いた今。まだ何も聞いていなければ、null。 */
  const [now, setNow] = useState<Now | null>(null);
  const [silent, setSilent] = useState(false);
  const met = now !== null;
  const { playing = false, length, muted = true, rate = 1, error } = now ?? {};
  const ask = (...all: Parameters<typeof asking>) => frame.current?.contentWindow?.postMessage(asking(...all), PLACE);
  const guess = (next: Now) => setNow((was) => was && changed(was, next));

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      const heard = hear(event, frame.current?.contentWindow ?? null);
      if (heard === null) return;
      const { seconds, ...said } = heard;
      if (seconds !== undefined) move(seconds);
      setNow((was) => changed(was, { ...(said.playing && { error: undefined }), ...said }));
    };
    window.addEventListener('message', listen);
    return () => window.removeEventListener('message', listen);
  }, []);
  useEffect(() => {
    if (!loaded || met) return;
    let tries = 0;
    const timer = setInterval(() => {
      if (tries++ < TRIES) frame.current?.contentWindow?.postMessage(LISTENING, PLACE);
    }, AGAIN);
    return () => clearInterval(timer);
  }, [loaded, met]);
  useEffect(() => {
    if (met) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const count = () => {
      clearTimeout(timer);
      if (!document.hidden) timer = setTimeout(() => setSilent(true), SILENCE);
    };
    count();
    document.addEventListener('visibilitychange', count);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', count);
    };
  }, [met]);
  // はじめて聞いたときと、はじめて動きだしたとき：動きだす前の頼みは、効かないことがある。
  const began = useRef(false);
  useEffect(() => {
    if (!met || began.current) return;
    began.current = playing;
    for (const name of ['onStateChange', 'onError']) ask('addEventListener', name);
    if (fast) ask('setPlaybackRate', 2);
  }, [met, playing, fast]);
  const short = length !== undefined && length <= from;
  useEffect(() => {
    if (!short) return;
    ask('seekTo', 0, true);
    ask('playVideo');
  }, [short]);

  const go = (by: number) => {
    const to = Math.max(0, at.current + by);
    ask('seekTo', to, true);
    if (met) move(to);
  };
  // 規格外：キーは、ここでは受けない（受けるのは ui/shortcut.tsx。変換の途中かも、そこで見る）
  const [back, forth] = ['ArrowLeft', 'ArrowRight'];
  const key = (of: string) => (keys ? { 'aria-keyshortcuts': of } : {});
  const mark = (of: string) => (keys ? <Key of={of} /> : null);
  const words = error !== undefined ? whyNot(error) : silent && !met ? '10秒たっても、YouTube から返事がありません。見られる動画かは、分かりません。' : short ? `${timeText(from * 1000).main} より短い動画なので、はじめから再生しています。` : '';
  return (
    <div>
      <div className={styles.screen}>
        <iframe ref={frame} src={frameUrl(id, from, location.origin)} title={title} allow="autoplay; encrypted-media; fullscreen; picture-in-picture" referrerPolicy="strict-origin" onLoad={() => setLoaded(true)} />
      </div>
      <div role="group" aria-label="動画の操作" className={styles.controls}>
        <Button size="s" tone="quiet" className={styles.play} {...key('P')} onClick={() => (ask(playing ? 'pauseVideo' : 'playVideo'), guess({ playing: !playing }))}>
          {playing ? '止める' : '再生'}
          {mark('P')}
        </Button>
        <Button size="s" tone="quiet" aria-label={`${STEP}秒戻す`} {...key(back)} onClick={() => go(-STEP)}>
          −{STEP}秒{mark(back)}
        </Button>
        <Button size="s" tone="quiet" aria-label={`${STEP}秒進める`} {...key(forth)} onClick={() => go(STEP)}>
          ＋{STEP}秒{mark(forth)}
        </Button>
        <Button size="s" tone="quiet" aria-pressed={rate === 2} {...key('S')} onClick={() => (ask('setPlaybackRate', rate === 2 ? 1 : 2), guess({ rate: rate === 2 ? 1 : 2 }))}>
          2倍{mark('S')}
        </Button>
        <Button size="s" tone="quiet" {...key('M')} onClick={() => (ask(muted ? 'unMute' : 'mute'), guess({ muted: !muted }))}>
          {muted ? '音を出す' : '音を消す'}
          {mark('M')}
        </Button>
        {/* 規格外：外のサイト（YouTube）へ、別のタブで */}
        <a href={youtubeUrl(id, from * 1000)} target="_blank" rel="noopener noreferrer" className={buttonClass({ size: 's', tone: 'quiet' })}>
          YouTube で開く
        </a>
        <span className={styles.where}>
          <span ref={place}>–</span>
          {` / ${length === undefined ? '–' : placeWord(length)}`}
        </span>
      </div>
      <p role="status" className={styles.said}>
        {words}
      </p>
    </div>
  );
}
