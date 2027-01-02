// 確認待ちの3種類め：ゲームの表（OPS-DEC-0028・MOD-DEC-0008。DK-0101・DK-0224）。取得元で見つけたキャラ・武器・聖遺物のセットを、表に載せるか決める。
import { catalogId, COST_CLASSES, type CostClass } from '@eliterundb/domain';
import { type MouseEvent, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { whenWord } from '../../frame/band-words.ts';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { Key } from '../../ui/shortcut.tsx';
import styles from './admin.module.css';
import { changesIn, COST_NAMES, type Found, findIn, goneWord, isCounted, type Review, sortWord, taken } from './catalog-words.ts';
import { CARD, DESK, isTold, missWord, type Send, tellMiss, useCall, usePass, useRead, useStill } from './desk.ts';
import { Changes } from './parts.tsx';
import type { Miss } from './pass.ts';
import type { Settle, Source } from './queue.tsx';

const read = (client: Parameters<Send<never>>[0], options: Parameters<Send<never>>[1]) => client.api.admin.catalog.$get({}, options);

const idOf = ({ found }: Found) => catalogId(found);
const keyOf = (one: Found) => `catalog.${idOf(one)}`;
const itemOf = ({ found: { kind, key } }: Found) => ({ kind, key });

/** 答えを待っている操作：どれを、どうする（承認するなら、金数の分け）。 */
type Doing = { readonly id: string; readonly what: CostClass | 'approve' | 'decline' | 'withdraw' } | null;
type Hand = {
  readonly doing: Doing;
  readonly setDoing: (doing: Doing) => void;
  /** 済んだ1件を外す。did：「を、承認しました」。isDeclined：載せないと決めた。 */
  readonly settle: (one: Found, did: string, isDeclined: boolean) => void;
  /** 一覧を読み直す。sent：届いたかもしれない操作（もう並んでいなければ、あとから読めたときも、そう言う）。 */
  readonly left: (one: Found, sent: string | null) => Promise<'gone' | 'changed' | 'here'>;
  /** 決め直すのを、やめる。 */
  readonly close: () => void;
};

export function useCatalog(settled: Settle): Source {
  const { body, miss, again, change } = useRead(read);
  const call = useCall();
  const staying = useStill();
  const [doing, setDoing] = useState<Doing>(null);
  /** 載せないと決めたのを、決め直している1件。 */
  const [redo, setRedo] = useState<string | null>(null);
  // 取得元で中身が変わると、確認待ちに戻る。そこからまた「載せない」にしても、決め直しは、ひとりでには開かない。
  if (redo !== null && findIn(body, redo, false) !== undefined) setRedo(null);
  const words = ({ found }: Found, did: string) => `${found.name.ja}${did}`;
  /** 済んだか分からない分：番号 → 名前と、届いたかもしれない操作。 */
  const unsure = useRef(new Map<string, readonly [name: string, sent: string | null]>());
  const shown = useRef(body);
  useLayoutEffect(() => {
    shown.current = body;
  }, [body]);
  useEffect(() => {
    if (body === null) return;
    for (const [id, [name, sent]] of unsure.current) {
      if (findIn(body, id, id === redo) !== undefined) continue;
      unsure.current.delete(id);
      settled(goneWord(name, sent, body));
    }
  }, [body, redo, settled]);
  /** 承認した物を、確認待ちへ戻す。表にもう載っていた物では、前の中身に戻らないことがあるので、出さない。 */
  const withdraw = async (one: Found) => {
    const id = idOf(one);
    clearFail(DESK);
    setDoing({ id, what: 'withdraw' });
    const still = staying();
    const reply = await call((client, options) => client.api.admin.catalog.withdraw.$post({ json: itemOf(one) }, options), true);
    const list = await again();
    setDoing(null);
    if (findIn(list.type === 'ok' ? list.body : null, id, false) !== undefined) return keyOf(one);
    if (reply.type === 'ok' && reply.body.withdrawn) {
      settled(words(one, 'の承認を、取り消しました')); // 一覧が読めないか、出しきれない分の中にある
      return null;
    }
    if (reply.type === 'ok') notify({ tone: 'fail', key: DESK, still, text: `${words(one, 'の承認')}を、取り消せませんでした。もう外れているか、中身が変わっています。` });
    else tellMiss(words(one, 'の承認を取り消すことが'), reply, still);
    return null;
  };
  const undoOf = (one: Found, isDeclined: boolean) => {
    if (isDeclined) {
      const go = () => {
        const id = idOf(one);
        if (findIn(shown.current, id, true) !== undefined) {
          setRedo(id);
          return keyOf(one);
        }
        settled(words(one, 'は、いま決め直せる分に、もうありません。ほかの端末で済んだのかもしれません'));
        return null;
      };
      return { word: '決め直す', name: words(one, 'を決め直す'), go };
    }
    return one.current === null ? { word: '取り消す', name: words(one, 'の承認を取り消す'), go: () => withdraw(one) } : undefined;
  };
  const settle: Hand['settle'] = (one, did, isDeclined) => {
    unsure.current.delete(idOf(one));
    setRedo(null);
    settled(words(one, did), undoOf(one, isDeclined));
    change((was) => taken(was, one, isDeclined));
    if (body !== null && body.waiting.length <= 1 && body.waitingTotal > 1) void again();
  };
  const left: Hand['left'] = async (one, sent) => {
    const id = idOf(one);
    if (sent !== null || !unsure.current.has(id)) unsure.current.set(id, [one.found.name.ja, sent]);
    const reply = await again();
    const now = findIn(reply.type === 'ok' ? reply.body : shown.current, id, id === redo);
    if (now === undefined) return 'gone';
    if (reply.type === 'ok') unsure.current.delete(id);
    return now.foundAt === one.foundAt ? 'here' : 'changed';
  };
  const hand = { doing, setDoing, settle, left, close: () => setRedo(null) };
  const reopened = redo === null ? undefined : body?.declined.find((one) => idOf(one) === redo);
  return {
    what: 'ゲームの表',
    total: body?.waitingTotal ?? 0,
    miss,
    again,
    busy: doing !== null,
    upTo: body !== null && body.waitingTotal > body.waiting.length ? (body.waiting.at(-1)?.foundAt ?? 0) : null,
    more: null,
    items:
      body &&
      [...body.waiting, ...(reopened ? [reopened] : [])].map((one) => ({
        key: keyOf(one),
        at: one.foundAt,
        title: one.found.name.ja,
        about: [sortWord(one.found), one === reopened ? '決め直し' : `${whenWord(one.foundAt)} に見つけた${one.current === null ? '' : '、中身の違い'}`].join('・'),
        seen: one.foundAt,
        open: <Thing one={one} source={body.source} isAgain={one === reopened} {...hand} />,
      })),
  };
}

/** 開いている1件。次の1件に替わっても、同じ部品のまま（ボタンの場所と焦点が動かない）。操作が替わる所では、焦点は、1件の面へ（queue.tsx）。 */
function Thing({ one, source, isAgain, doing, setDoing, settle, left, close }: { one: Found; source: Review['source']; isAgain: boolean } & Hand) {
  const call = useCall();
  const staying = useStill();
  const { turn } = usePass();
  const { found, current, foundAt } = one;
  const [id, name] = [idOf(one), found.name.ja];
  const changes = changesIn(one);

  // 見ているあいだに、中身が替わった。
  const before = useRef({ id, foundAt });
  useEffect(() => {
    const was = before.current;
    before.current = { id, foundAt };
    if (was.id === id && was.foundAt !== foundAt) notify({ tone: 'fail', key: CARD, still: staying(), text: `${name}は、中身が変わりました。もう1度見てから、押してください。` });
  }, [id, foundAt, name, staying]);

  const fresh = useFresh(`${id}.${foundAt}`);
  const during = (what: NonNullable<Doing>['what'], act: (still: () => boolean) => Promise<void>) => ({
    pending: doing?.id === id && doing.what === what,
    'aria-disabled': doing !== null,
    onClick: ({ timeStamp }: MouseEvent) => {
      if (doing !== null || fresh(timeStamp)) return;
      clearFail(DESK, CARD);
      setDoing({ id, what });
      const still = staying();
      void act(() => still() && isTold(keyOf(one))).finally(() => setDoing(null));
    },
  });
  /** できなかったか、できたか分からない。読み直してから言う：もう並んでいなければ、同じ所に次の1件が来ている。 */
  const missed = async (what: string, can: string, miss: Miss | null, still: () => boolean) => {
    if (miss !== null && missWord(miss) === null) return;
    const now = await left(one, miss?.type === 'offline' ? what : null);
    if (now !== 'here') return; // 替わったことは、上の知らせが言う
    if (miss !== null) return tellMiss(`${name}を${can}`, miss, still, CARD);
    notify({ tone: 'fail', key: CARD, still, text: `${name}を${can}できませんでした。もう一度、押してください。` });
  };
  const approve = (cost: CostClass | null) =>
    during(cost ?? 'approve', async (still) => {
      const reply = await call((client, options) => client.api.admin.catalog.approve.$post({ json: { ...itemOf(one), foundAt, cost } }, options), true);
      if (reply.type === 'ok' && reply.body.approved) return settle(one, `を、承認しました${cost === null ? '' : `（${COST_NAMES[cost]}）`}`, false);
      return missed('承認', '承認', reply.type === 'ok' ? null : reply, still);
    });
  const decline = during('decline', async (still) => {
    const reply = await call((client, options) => client.api.admin.catalog.decline.$post({ json: { ...itemOf(one), foundAt } }, options), true);
    if (reply.type === 'ok' && reply.body.declined) return settle(one, 'を、載せないことにしました', true);
    return missed('「載せない」', '載せないことに', reply.type === 'ok' ? null : reply, still);
  });
  return (
    <div className={styles.split}>
      <div className={styles.seen}>
        <div className={styles.thing}>
          <Shot key={`${id}.${foundAt}.${turn}`} src={`/api/admin/catalog/picture?${new URLSearchParams({ ...itemOf(one), at: String(foundAt) })}`} name={name} />
          <div>
            <p className={styles.who}>{name}</p>
            <p>{found.name.en}</p>
            <p className={styles.mark}>{sortWord(found)}</p>
          </div>
        </div>
        {source.missing.includes(id) ? <p className={styles.cannot}>取得元から、消えています。取り下げられたのかもしれません。</p> : null}
        {changes === null ? null : <Changes title="いまの表と違う所" all={changes} />}
        <dl className={styles.facts}>
          {current !== null && current.kind !== 'artifactSet' && isCounted(current) ? (
            <>
              <dt>いまの分け</dt>
              <dd>{COST_NAMES[current.cost]}</dd>
            </>
          ) : null}
          <dt>番号</dt>
          <dd>{found.key}</dd>
          <dt>見つけた</dt>
          <dd>{whenWord(foundAt)}</dd>
        </dl>
      </div>
      <div className={styles.acts}>
        {isCounted(found) ? (
          <div role="group" aria-label="金数の分けを選んで、承認する" className={styles.costs}>
            {COST_CLASSES.map((cost, i) => (
              <Button key={cost} className={styles.approve} aria-label={`承認する（${COST_NAMES[cost]}）`} aria-keyshortcuts={String(i + 1)} {...approve(cost)}>
                <small>承認する</small>
                <span>{COST_NAMES[cost]}</span>
                <Key of={String(i + 1)} />
              </Button>
            ))}
          </div>
        ) : (
          <Button className={styles.approve} aria-keyshortcuts="A" {...approve(null)}>
            承認する
            <Key of="A" />
          </Button>
        )}
        {isAgain ? (
          <Button key="close" tone="quiet" aria-disabled={doing !== null} onClick={({ timeStamp }) => doing !== null || fresh(timeStamp) || close()}>
            載せないままにする
          </Button>
        ) : (
          <Button key="decline" tone="quiet" aria-keyshortcuts="R" {...decline}>
            載せない
            <Key of="R" />
          </Button>
        )}
        <p className={styles.note}>{isCounted(found) ? '金数の分けを押すと、その分けで承認します。承認すると、みんなの画面に、名前と絵が出ます。' : '承認すると、みんなの画面に、名前と絵が出ます。'}</p>
      </div>
    </div>
  );
}

/** サーバーが、取得元から、その場で取る絵（遅いと、十数秒かかる）。届くまでも、届かないときも、枠は同じ大きさ。 */
function Shot({ src, name }: { src: string; name: string }) {
  const [tries, setTries] = useState(0);
  const [state, setState] = useState<'waiting' | 'ready' | 'lost'>('waiting');
  return (
    <div className={styles.shot}>
      {state === 'lost' ? (
        <>
          <p>絵を取れません</p>
          <Button
            size="s"
            onClick={() => {
              setTries(tries + 1);
              setState('waiting');
            }}
          >
            もう一度
          </Button>
        </>
      ) : (
        <>
          {state === 'waiting' ? <p>絵を取っています</p> : null}
          <img key={tries} src={src} alt={`${name}の絵`} onLoad={() => setState('ready')} onError={() => setState('lost')} />
        </>
      )}
    </div>
  );
}
