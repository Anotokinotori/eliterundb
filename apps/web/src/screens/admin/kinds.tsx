// 確認待ちの4種類め：地図に出す敵の種類の分け（MOD-DEC-0015・TIME-DEC-0025。DK-0116・DK-0225）。並んでいるものの全部を、1度に決めるので、1件だけ。
// 見くらべる面は、別の束（kinds-card.tsx）：その1件が来たときだけ、読む。
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { whenWord } from '../../frame/band-words.ts';
import { Waiting } from '../../frame/says.tsx';
import { useSite } from '../../navigation/here.ts';
import { Button } from '../../ui/button.tsx';
import { clearFail, notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { CARD, DESK, isTold, missWord, type Send, tellMiss, useCall, useRead, useStill } from './desk.ts';
import type { Review, Said } from './kind-rows.ts';
import type { KindsCard } from './kinds-card.tsx';
import type { Settle, Source } from './queue.tsx';

const read = (client: Parameters<Send<never>>[0], options: Parameters<Send<never>>[1]) => client.api.admin.map.kinds.$get({}, options);
const KEY = 'kinds';
const WHAT = '敵の種類の分け';
const DONE = `${WHAT}を、決めました。地図には、次の更新（毎週）で出ます`;
const load = () => import('./kinds-card.tsx');

/** 選び直した分：番号 → 選んだときの名前と、分け。 */
export type Picks = ReadonlyMap<string, { readonly name: string; readonly said: Said }>;
export type Classes = Readonly<Record<string, Said>>;
export type KindsProps = {
  readonly body: Review;
  readonly picks: Picks;
  readonly setPicks: (to: (was: Picks) => Picks) => void;
  readonly doing: boolean;
  /** 見えている中身（stamp）に対して、全部を決める。 */
  readonly decide: (stamp: string, classes: Classes) => void;
  /** 決め直すのを、やめる。決め直しでなければ、null。 */
  readonly close: (() => void) | null;
};

export function useKinds(settled: Settle): Source {
  const { body, miss, again, change } = useRead(read);
  const call = useCall();
  const staying = useStill();
  const [doing, setDoing] = useState(false);
  const [picks, setPicks] = useState<Picks>(new Map());
  /** 待っているものが無くても、決め直すために開いているか。 */
  const [redo, setRedo] = useState(false);
  /** 送ったが、できたか分からない分。 */
  const sent = useRef<{ readonly stamp: string; readonly classes: Classes } | null>(null);
  const shown = useRef(body);
  useLayoutEffect(() => {
    shown.current = body;
  }, [body]);
  const settle = (did: string) => {
    sent.current = null;
    setPicks(new Map());
    setRedo(false);
    settled(did);
  };
  /** 送った分が、どうなったか。まだ、送る前のままなら、何もしない。 */
  const judge = (now: Review) => {
    const asked = sent.current;
    if (asked === null || now.stamp === asked.stamp) return;
    sent.current = null;
    if (now.items.every((one) => one.now !== null && one.now.class === asked.classes[one.id])) settle(DONE); // 答えだけが、来なかった
    else if (now.waitingTotal === 0 && !redo) settle(`${WHAT}は、ほかの端末で、もう決まっていました`);
  };
  const judging = useRef(judge);
  useLayoutEffect(() => {
    judging.current = judge;
  });
  useEffect(() => {
    if (body !== null) judging.current(body);
  }, [body]);
  const decide: KindsProps['decide'] = async (stamp, classes) => {
    clearFail(DESK, CARD);
    setDoing(true);
    const here = staying();
    const still = () => here() && isTold(KEY);
    const reply = await call((client, options) => client.api.admin.map.kinds.$post({ json: { stamp, classes } }, options), true);
    if (reply.type === 'ok' && reply.body.decided) {
      change((was) => ({ ...was, waitingTotal: 0, items: was.items.map((one) => ({ ...one, now: { name: one.name, class: classes[one.id] ?? null }, waiting: false })) }));
      settle(DONE);
      void again(); // 決めた時刻と、次に決め直すときの印
      return setDoing(false);
    }
    const miss = reply.type === 'ok' ? null : reply;
    if (miss === null || missWord(miss) !== null) {
      sent.current = { stamp, classes };
      const list = await again();
      const isSame = (list.type === 'ok' ? list.body : shown.current)?.stamp === stamp;
      if (list.type === 'ok' && isSame) sent.current = null;
      // 替わったことは、面が言う。
      if (isSame && miss !== null) tellMiss(`${WHAT}を決めることが`, miss, still, CARD);
      else if (isSame) notify({ tone: 'fail', key: CARD, still, text: `${WHAT}を決められませんでした。もう一度、押してください。` });
    }
    setDoing(false);
  };
  const isOpen = body !== null && (body.waitingTotal > 0 || redo);
  /** 見くらべる面に、さいごに出した stamp。ほかの1件を開いているあいだも、選び直した分と一緒に、残す。 */
  const looked = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) looked.current = null;
  }, [isOpen]);
  const isChanged = useCallback((stamp: string) => {
    const was = looked.current;
    looked.current = stamp;
    return was !== null && was !== stamp;
  }, []);
  // ほかの端末で決まって、閉じたあとに、新しい案で開いたとき、前に選び直した分も、決め直しも、残さない。
  if (body !== null && !isOpen && picks.size > 0) setPicks(new Map());
  if (redo && (body?.waitingTotal ?? 0) > 0) setRedo(false);
  return {
    what: '敵の種類',
    total: body?.waitingTotal ? 1 : 0,
    miss,
    again,
    busy: doing,
    upTo: null,
    more: null,
    isLast: true,
    items:
      body && isOpen
        ? [
            {
              key: KEY,
              at: Infinity,
              title: '地図に出す敵の種類',
              about: body.waitingTotal > 0 ? `新しく決めるもの ${body.waitingTotal}種類` : '決め直し',
              seen: body.stamp,
              ahead: () => void load().catch(() => {}),
              open: <Card isChanged={isChanged} body={body} picks={picks} setPicks={setPicks} doing={doing} decide={decide} close={body.waitingTotal > 0 ? null : () => setRedo(false)} />,
            },
          ]
        : body && [],
    foot:
      body === null || isOpen || body.at === null
        ? null
        : {
            said: `地図に出す敵の種類は、${whenWord(body.at)} に決めました。`,
            word: '決め直す',
            go: () => {
              setRedo(true);
              return KEY;
            },
          },
  };
}

/** 見くらべる面の束を読んで、描く。届かなければ、そう言って、もう一度。前に出したときから中身が替わっていれば、いつ替わっても（地図を読み直すあいだ・ほかの1件を開いているあいだも）、そう言う。 */
function Card({ isChanged, ...props }: KindsProps & { isChanged: (stamp: string) => boolean }) {
  const site = useSite();
  const staying = useStill();
  const { stamp } = props.body;
  useEffect(() => {
    if (isChanged(stamp)) notify({ tone: 'fail', key: CARD, still: staying(), text: '敵の種類の案か、決めてあるものが、変わりました。もう1度見くらべてから、押してください。選び直した分は、残してあります。' });
  }, [isChanged, stamp, staying]);
  const [got, setGot] = useState<{ readonly Card: typeof KindsCard } | 'waiting' | 'lost'>('waiting');
  const [trying, setTrying] = useState(false);
  const ask = (part: typeof site.part) => part('desk.kinds', load).then((m) => setGot({ Card: m.KindsCard }), () => setGot('lost'));
  const first = useRef(() => void ask(site.part));
  useEffect(() => first.current(), []);
  if (typeof got === 'object') return <got.Card {...props} />;
  if (got === 'waiting') return <Waiting />;
  return (
    <p className={styles.miss}>
      <span>見くらべる所を、読み込めませんでした。</span>
      <Button
        size="s"
        pending={trying}
        onClick={() => {
          setTrying(true);
          void ask(site.partAgain).finally(() => setTrying(false));
        }}
      >
        もう一度
      </Button>
    </p>
  );
}
