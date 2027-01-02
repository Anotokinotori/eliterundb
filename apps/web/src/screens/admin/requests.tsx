// 確認待ちの2種類め：記録の申請（MOD-DEC-0001・0002。DK-0135・DK-0222）。動画と見くらべて、承認するか、訳を選んで断る。
import { DECLINE_REASONS, DECLINE_WORDS, type DeclineReason } from '@eliterundb/api-contract';
import { type MouseEvent, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { whenWord } from '../../frame/band-words.ts';
import { useGame } from '../../game/context.tsx';
import { refinementMark, SAYS } from '../../game/labels.ts';
import { fullName, weaponName } from '../../game/names.ts';
import { CharacterFace, WeaponPicture } from '../../game/pictures.tsx';
import { Act } from '../../ui/act.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { Key } from '../../ui/shortcut.tsx';
import { Time } from '../../ui/time.tsx';
import { Player } from '../../video/player.tsx';
import styles from './admin.module.css';
import { CARD, DESK, isOpen, isTold, missWord, type Send, tellMiss, useCall, usePass, useRead, useStill } from './desk.ts';
import { Unread } from './parts.tsx';
import type { Miss } from './pass.ts';
import type { Settle, Source } from './queue.tsx';
import { type Asked, changesOf, dateWord, exact, extrasOf, isDone, isCounted, isIn, longer, type Outline, outlineOf, rejoined, renewed, rulesWord, sameFilm, type Waiting, type Whole } from './request-words.ts';

const read = (client: Parameters<Send<never>>[0], options: Parameters<Send<never>>[1]) => client.api.admin.records.waiting.$get({ query: {} }, options);

const NONE = 'の申請は、もうありませんでした';
const BARRED = '添えたルートの番号が、もう使われているので、承認できません。断ると、本人が出し直せます。';
const nameOf = ({ owner }: { owner: Asked['owner'] | null }) => owner?.runner?.name.ja ?? '名前なし';
const keyOf = ({ id }: Asked) => `request.${id}`;
/** 動画を始める位置（秒。MOD-DEC-0002）。 */
const START = 60;
/** 同じ動画の、ほかの人の分を、名前とタイムまで読む数。残りは、数だけ。 */
const TWINS = 5;
/** 同じ動画の分を、サーバーが返す数の限り（records/review.ts の OTHERS_MAX）。 */
const MOST = 20;

/** 読んだ1件。whole：全部（読めていなければ、null）。gone：もう無い。since：読んだときの、一覧の中身の番号。 */
type Read = { readonly whole: Whole | null; readonly gone: boolean; readonly miss: Miss | null; readonly since: number };
/** どの番号の中身まで、分かっているか。 */
const knownOf = ({ whole, since }: Read) => Math.max(since, whole?.request?.revision ?? 0);
/** もう待っていない。読んだあとに、同じ番号で出し直されていれば、待っている。 */
const isOver = (read: Read, { revision }: Asked) => knownOf(read) >= revision && (read.gone || (read.whole !== null && isDone(read.whole)));

/** 1件ずつの全部を、読んで持っておく。 */
function useWholes() {
  const call = useCall();
  const [held, setHeld] = useState<ReadonlyMap<string, Read>>(new Map());
  const now = useRef(held);
  /** 番号ごとの、いちばん後に送った頼み。 */
  const asked = useRef(new Map<string, { readonly since: number }>());
  const load = useCallback(
    async (id: string, since: number): Promise<Read> => {
      const mine = { since };
      asked.current.set(id, mine);
      const reply = await call((client, options) => client.api.admin.records.one.$get({ query: { id } }, options));
      const keeps = reply.type !== 'refused' || reply.code === 'passkey-needed';
      const was = (keeps && now.current.get(id)?.whole) || null;
      const got: Read = reply.type !== 'ok' ? { whole: was, gone: false, miss: reply, since } : 'refused' in reply.body ? { whole: null, gone: true, miss: null, since } : { whole: reply.body, gone: false, miss: null, since };
      if (asked.current.get(id) === mine) {
        asked.current.delete(id);
        now.current = new Map(now.current).set(id, got);
        setHeld(now.current);
      }
      return got;
    },
    [call],
  );
  /** まだ読んでいないか、一覧のほうが新しければ、読む。 */
  const ensure = useCallback(
    (id: string, revision = 0) => {
      const was = now.current.get(id);
      if ((asked.current.get(id)?.since ?? -1) >= revision || (was?.miss === null && knownOf(was) >= revision)) return;
      void load(id, revision);
    },
    [load],
  );
  /** いまの様子を、読み直す（読んでいる途中なら、それを待つ）。 */
  const reread = useCallback(
    (id: string) => {
      const was = now.current.get(id);
      if (!asked.current.has(id)) void load(id, was === undefined ? 0 : knownOf(was));
    },
    [load],
  );
  /** この1件と同じ動画の、ほかの人の分も。この1件を読んでいる途中なら、読めてから。 */
  const rereadTwins = useCallback(
    (id: string) => {
      if (!asked.current.has(id)) for (const twin of now.current.get(id)?.whole?.sameVideo.slice(0, TWINS) ?? []) reread(twin.id);
    },
    [reread],
  );
  /** 済ませたので、読んである分を捨てる。 */
  const forget = (id: string) => {
    asked.current.delete(id);
    now.current = new Map([...now.current].filter(([key]) => key !== id));
    setHeld(now.current);
  };
  return { held, load, ensure, reread, rereadTwins, forget };
}

/** 答えを待っている操作：どの1件を、どうする（断るなら、訳）。 */
type Doing = { readonly id: string; readonly what: 'approve' | DeclineReason } | null;
type Hand = Pick<ReturnType<typeof useWholes>, 'held' | 'load' | 'ensure' | 'reread' | 'rereadTwins'> & {
  readonly doing: Doing;
  readonly setDoing: (doing: Doing) => void;
  /** 済んだ1件を外す。did：「を、承認しました」。 */
  readonly settle: (one: Asked, did: string) => void;
  /** もう無かった1件を外す。前の答えが来なかった分が残っていれば、そちらを言う。 */
  readonly vanish: (one: Asked) => void;
  /** 一覧と1件を、読み直す。seen：見ていた中身の番号。gone：もう待っていなければ（あとから読めたときも）、言うこと。barred：待っているが、もう承認できない。 */
  readonly left: (one: Asked, seen: number, gone: string) => Promise<'gone' | 'changed' | 'barred' | 'here'>;
};

export function useRequests(settled: Settle): Source {
  /** 開いているのに、読み直した一覧に無い1件。済んだか、出し直されて、まだ読んでいない続きへ移ったか：1件の全部を読んで決めるまで、並びに残す（黙って、次の1件に替えない）。 */
  const [stray, setStray] = useState<Asked | null>(null);
  const join = useCallback((was: Waiting, next: Waiting) => {
    const all = rejoined(was, next);
    const lost = was.waiting.find((one) => isOpen(keyOf(one)) && !isIn(all, one));
    setStray((old) => lost ?? (old !== null && isOpen(keyOf(old)) && !isIn(all, old) ? old : null));
    return all;
  }, []);
  const { body, miss, again, change } = useRead(read, join);
  const call = useCall();
  const { turn } = usePass();
  const wholes = useWholes();
  const [doing, setDoing] = useState<Doing>(null);
  const { load } = wholes;
  useEffect(() => {
    if (stray !== null && body !== null && !isIn(body, stray) && isOpen(keyOf(stray))) void load(stray.id, stray.revision);
  }, [body, stray, load]);
  const found = (stray !== null && wholes.held.get(stray.id)?.whole) || null;
  const isOut = stray !== null && body !== null && !isIn(body, stray);
  /** 並びに残す1件。移った先が分かれば、そこへ（その手前に、まだ読んでいない続きがあるので、ほかの1件を開くと、いったん出なくなる）。 */
  const kept = useMemo(() => (stray !== null && isOut ? renewed(stray, found) : null), [stray, isOut, found]);
  const words = (one: Asked, did: string) => (
    <>
      <bdi>{nameOf(one)}</bdi>
      {`（${exact(one.summary.totalMs)}）${did}`}
    </>
  );
  /** 済んだか分からない分：番号 → もう並んでいなければ、言うこと（gone）と、そのとき見ていた中身の番号（seen）。 */
  const unsure = useRef(new Map<string, { readonly gone: ReactNode; readonly seen: number }>());
  const shown = useRef(stray);
  useLayoutEffect(() => {
    shown.current = stray;
  }, [stray]);
  useEffect(() => {
    if (body === null) return;
    for (const [id, { gone, seen }] of unsure.current) {
      if (kept?.id === id && kept.revision > seen) unsure.current.delete(id); // 見ていたあとに、出し直されていた：まだ待っている
      if (kept?.id === id || isIn(body, { id })) continue;
      if (unsure.current.delete(id)) settled(gone);
    }
  }, [body, kept, settled]);
  /** 外した申請の番号。続きを読んでいるあいだに増えていたら、その答えは、もう古い。 */
  const dropped = useRef<string[]>([]);
  /** 外す。isMine：いま、ここで済ませた。ほかで済んでいたときは、手元の全部の数に、確かに入っている分だけを引いて、読み直す。 */
  const drop = (one: Asked, isMine: boolean) => {
    dropped.current.push(one.id);
    const isMoved = shown.current?.id === one.id && one.revision > shown.current.revision;
    change((was: Waiting) => {
      const isLess = isMine ? isMoved || isIn(was, one) : isCounted(was, one);
      return { ...was, waiting: was.waiting.filter(({ id }) => id !== one.id), total: Math.max(0, was.total - (isLess ? 1 : 0)) };
    });
    setStray(null);
    if (!isMine) void again();
  };
  const settle: Hand['settle'] = (one, did) => {
    unsure.current.delete(one.id);
    settled(words(one, did));
    wholes.forget(one.id); // 次の1件の「同じ動画」に、済ませる前の様子を出さない
    drop(one, true);
  };
  const note = (one: Asked, gone: string, seen: number) => {
    const was = unsure.current.get(one.id);
    unsure.current.set(one.id, { gone: gone === NONE && was !== undefined ? was.gone : words(one, gone), seen });
  };
  const vanish: Hand['vanish'] = (one) => {
    note(one, NONE, one.revision);
    drop(one, false); // 外れると、控えの言葉が出る
  };
  const left: Hand['left'] = async (one, seen, gone) => {
    note(one, gone, seen);
    const [list, now] = await Promise.all([again(), load(one.id, one.revision)]);
    const all = list.type === 'ok' ? list.body : null;
    const row = all?.waiting.find(({ id }) => id === one.id);
    // 1件が読めないときだけ、一覧で決める：一覧に続きがあるあいだは、そこに無くても、出し直されて、続きへ移っただけかもしれない。
    if (isOver(now, one) || (now.miss !== null && all?.next === null && row === undefined)) {
      drop(one, false);
      return 'gone';
    }
    if (now.miss === null || row !== undefined) unsure.current.delete(one.id);
    if (now.miss === null && now.whole?.request?.revision !== seen) return 'changed';
    return row?.approvable === false ? 'barred' : 'here';
  };

  /** 続き。読んでいるあいだと、読めなかったあとは、ひとりでには読まない。 */
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState<{ readonly miss: Miss; readonly turn: number } | null>(null);
  const lost = failed?.turn === turn ? failed.miss : null; // 確かめが通ったら、また読む
  const after = body?.next ?? null;
  const more = async () => {
    if (after === null) return;
    setReading(true);
    setFailed(null);
    const before = dropped.current.length;
    const reply = await call((client, options) => client.api.admin.records.waiting.$get({ query: { after } }, options));
    setReading(false);
    if (reply.type !== 'ok') return setFailed({ miss: reply, turn });
    const late = dropped.current.slice(before);
    change((was: Waiting) => (was.next === after ? longer(was, late.length === 0 ? reply.body : { ...reply.body, waiting: reply.body.waiting.filter(({ id }) => !late.includes(id)), total: was.total }) : was));
    if (late.length > 0) void again();
    return undefined;
  };
  // 読んである分の、終わり。済ませて外しても、戻らない。
  const [end, setEnd] = useState(0);
  const last = body?.waiting.at(-1)?.askedAt ?? 0;
  if (last > end) setEnd(last);
  return {
    what: '記録の申請',
    total: body?.total ?? 0,
    miss: miss ?? lost,
    again: miss === null ? more : again,
    busy: doing !== null,
    upTo: after === null ? null : Math.max(end, last),
    more: after === null || reading || lost !== null ? null : more,
    items:
      (kept === null ? body?.waiting : body && [...body.waiting, kept])?.map((one) => ({
        key: keyOf(one),
        at: one.askedAt,
        title: nameOf(one),
        about: [exact(one.summary.totalMs), rulesWord(one.summary.rules), `${whenWord(one.askedAt)} に${one.fixes ? '直す申請' : '申請'}`, one.sameVideo && '同じ動画あり'].filter((word) => word !== false).join('・'),
        seen: wholes.held.get(one.id)?.whole?.request?.revision,
        ahead: () => wholes.ensure(one.id, one.revision),
        open: <Request one={one} {...wholes} doing={doing} setDoing={setDoing} settle={settle} vanish={vanish} left={left} />,
      })) ?? null,
  };
}

/** 開いている1件。次の1件に替わっても、同じ部品のまま（ボタンの場所と焦点が動かない）。 */
function Request({ one, held, load, ensure, reread, rereadTwins, doing, setDoing, settle, vanish, left }: { one: Asked } & Hand) {
  const call = useCall();
  const { turn } = usePass();
  const staying = useStill();
  const reading = held.get(one.id);
  const whole = reading?.whole ?? null;
  const asked = whole?.request ?? null;
  /** 見えている中身の番号。全部を読むまでは、null：承認も、断るのも、まだ。 */
  const revision = asked?.revision ?? null;
  const name = nameOf(one);
  const over = reading !== undefined && isOver(reading, one);
  useEffect(() => ensure(one.id, one.revision), [ensure, one, turn]);
  useEffect(() => reread(one.id), [reread, one.id]); // 先に読んでおいた分は、開いたときに、読み直す：前の1件を見ているあいだに、替わっている
  useEffect(() => rereadTwins(one.id), [rereadTwins, one.id, reading]);
  const gone = useRef(() => {});
  useLayoutEffect(() => {
    gone.current = () => doing === null && vanish(one);
  });
  useEffect(() => {
    if (over) gone.current(); // 開いてみたら、もう無かった
  }, [over, one.id, doing]);

  // 見ているあいだに、中身が替わった。
  const before = useRef({ id: one.id, revision });
  useEffect(() => {
    const was = before.current;
    before.current = { id: one.id, revision: revision ?? (was.id === one.id ? was.revision : null) };
    if (was.id !== one.id || was.revision === null || revision === null || was.revision === revision) return;
    notify({ tone: 'fail', key: CARD, still: staying(), text: `${name}の申請は、中身が変わりました。もう1度見てから、押してください。` });
  }, [one.id, revision, name, staying]);

  const fresh = useFresh(`${one.id}.${revision}`);
  const during = (what: NonNullable<Doing>['what'], act: (seen: number, still: () => boolean) => Promise<void>) => ({
    pending: doing?.id === one.id && doing.what === what,
    'aria-disabled': doing !== null || revision === null,
    onClick: ({ timeStamp }: MouseEvent) => {
      if (doing !== null || revision === null || fresh(timeStamp)) return;
      clearFail(DESK, CARD);
      setDoing({ id: one.id, what });
      const still = staying();
      void act(revision, () => still() && isTold(keyOf(one))).finally(() => setDoing(null));
    },
  });
  /** できなかったか、できたか分からない。読み直してから言う：もう待っていなければ、同じ所に次の1件が来ている。 */
  const missed = async (what: string, can: string, seen: number, miss: Miss | null, still: () => boolean) => {
    if (miss !== null && missWord(miss) === null) return;
    const now = await left(one, seen, miss?.type === 'offline' ? `の申請は、もうありません。${what}が届いたか、ほかの端末で済んでいます` : NONE);
    if (now === 'gone' || now === 'changed') return; // 替わったことは、上の知らせが言う
    if (now === 'barred' && what === '承認') return announce(BARRED); // 押すボタンは、もう無い
    if (miss !== null) return tellMiss(`${name}の申請を${can}`, miss, still, CARD);
    notify({ tone: 'fail', key: CARD, still, text: `${name}の申請を${can}できませんでした。もう一度、押してください。` });
  };
  const approve = async (seen: number, still: () => boolean) => {
    const reply = await call((client, options) => client.api.admin.records.approve.$post({ json: { id: one.id, revision: seen } }, options), true);
    if (reply.type === 'ok' && reply.body.approved) return settle(one, 'を、承認しました');
    return missed('承認', '承認', seen, reply.type === 'ok' ? null : reply, still);
  };
  const decline = (why: DeclineReason) => async (seen: number, still: () => boolean) => {
    const reply = await call((client, options) => client.api.admin.records.decline.$post({ json: { id: one.id, revision: seen, why } }, options), true);
    if (reply.type === 'ok' && reply.body.declined) return settle(one, `を、断りました（${DECLINE_WORDS[why]}）`);
    return missed('断りの操作', '断ることが', seen, reply.type === 'ok' ? null : reply, still);
  };

  /** 断る訳を選んでいる1件。 */
  const [choosing, setChoosing] = useState<string | null>(null);
  if (choosing !== null && choosing !== one.id) setChoosing(null); // 断った申請は、同じ番号で戻ることがある
  const isChoosing = choosing === one.id;
  const justTurned = useFresh(String(isChoosing));
  const now: Outline = asked === null ? one : outlineOf(asked.content);
  const was = !one.fixes ? null : whole?.record ? outlineOf(whole.record.content) : one.before;
  return (
    <div className={styles.request}>
      <div className={styles.film}>
        <Film key={one.id} name={name} now={now} was={was} />
      </div>
      <div className={styles.acts}>
        {one.approvable ? (
          <Act within="[data-open]" className={styles.approve} aria-keyshortcuts="A" {...during('approve', approve)}>
            承認する
            <Key of="A" />
          </Act>
        ) : (
          <p className={styles.barred}>{BARRED}</p>
        )}
        <Button tone="quiet" aria-expanded={isChoosing} aria-keyshortcuts="R" onClick={({ timeStamp }) => justTurned(timeStamp) || fresh(timeStamp) || setChoosing(isChoosing ? null : one.id)}>
          断る
          <Key of="R" />
        </Button>
        {isChoosing ? (
          <div role="group" aria-label="断る訳" className={styles.reasons}>
            <p className={styles.note}>訳を押すと、断ります。本人には、この訳だけが見えます。</p>
            {DECLINE_REASONS.map((why, i) => (
              <Act key={why} within="[data-open]" tone="quiet" aria-keyshortcuts={String(i + 1)} {...during(why, decline(why))}>
                {DECLINE_WORDS[why]}
                <Key of={String(i + 1)} />
              </Act>
            ))}
          </div>
        ) : null}
        {reading?.miss ? <Unread what="この申請の全部" miss={reading.miss} again={() => load(one.id, one.revision)} /> : null}
      </div>
      <div className={styles.seen}>
        <Time ms={now.summary.totalMs} digits={2} className={styles.total} />
        <Twins one={one} whole={whole} held={held} />
        <Facts one={one} now={now} whole={whole} />
      </div>
    </div>
  );
}

/** 動画の枠。どの申請でも、枠は同じ大きさ（広い画面では、右の操作が動かない）。 */
function Film({ name, now, was }: { name: string; now: Outline; was: Outline | null }) {
  const [wanted, setWanted] = useState(false);
  const { video } = now.summary;
  if (was !== null && !wanted && sameFilm(was, now)) {
    return (
      <div className={styles.blank}>
        <p>動画は、替わっていません</p>
        <Button onClick={() => setWanted(true)}>動画を見る</Button>
      </div>
    );
  }
  if (video.kind === 'youtube') return <Player id={video.id} title={`${name}の動画`} from={START} fast keys />;
  return (
    <div className={styles.blank}>
      <p>YouTube でない動画なので、ここには出せません</p>
      {now.link === null ? null : (
        // 規格外：外のサイトへ、別のタブで
        <a href={now.link} target="_blank" rel="noopener noreferrer" className={styles.link}>
          {now.link}
        </a>
      )}
    </div>
  );
}

/** 同じ動画の、ほかの人の記録と申請。 */
function Twins({ one, whole, held }: { one: Asked; whole: Whole | null } & Pick<Hand, 'held'>) {
  const all = whole?.sameVideo ?? [];
  const some = all.slice(0, TWINS);
  if (whole === null ? !one.sameVideo : all.length === 0) return null;
  const said = ({ kind, id }: (typeof all)[number]) => {
    const read = held.get(id);
    const [record, request] = [read?.whole?.record ?? null, read?.whole?.request ?? null];
    // 承認した申請は、同じ番号の、載っている記録になる：番号を聞いたあとで替わっていたら、いまあるほう。
    const it = kind === 'record' ? (record ?? request) : (request ?? record);
    if (read === undefined) return '読んでいます';
    if (it === null) return read.miss === null ? 'もうありません' : '読めませんでした';
    const where = it === record ? (record.hidden ? '隠してある記録' : '載っている記録') : request?.declined ? '断った申請' : '確認待ちの申請';
    return (
      <>
        <bdi>{nameOf({ owner: read.whole?.owner ?? null })}</bdi>
        {`　${exact(it.content.timing.totalMs)}　${where}`}
      </>
    );
  };
  return (
    <section aria-label="同じ動画の、ほかの人の分" className={styles.twins}>
      <h2>同じ動画の、ほかの人の分</h2>
      {whole === null ? (
        <p>読んでいます</p>
      ) : (
        <ul>
          {some.map((twin) => (
            <li key={`${twin.kind}.${twin.id}`}>{said(twin)}</li>
          ))}
          {all.length > some.length ? <li>{`ほかに、${all.length - some.length}件${all.length < MOST ? '' : '以上'}`}</li> : null}
        </ul>
      )}
    </section>
  );
}

/** 動画と見くらべるもの。直す申請では、違う所だけを、前と後で。 */
function Facts({ one, now, whole }: { one: Asked; now: Outline; whole: Whole | null }) {
  const { catalog } = useGame();
  const { summary, description } = now;
  const runner = one.owner.runner?.name;
  const [asked, record] = [whole?.request ?? null, whole?.record ?? null];
  const head = (
    <>
      <dt>部門</dt>
      <dd>{rulesWord(summary.rules)}</dd>
      <dt>走った日</dt>
      <dd>{summary.date === null ? '分からない' : dateWord(summary.date)}</dd>
      <dt>名前</dt>
      <dd>
        {runner === undefined ? (
          '名前なし'
        ) : (
          <>
            <bdi>{runner.ja}</bdi>
            {`（${runner.romaji}）`}
          </>
        )}
        {/* 承認すると、この名前で載る（DK-0147）。 */}
        {whole === null || whole.nameOutdated === false ? null : <p className={styles.mark}>{whole.nameOutdated ? '管理者が直す前の名前に、戻っています' : '管理者が直す前の名前に戻っているかは、分かりません'}</p>}
      </dd>
    </>
  );
  if (one.fixes) {
    const changes = asked === null || record === null ? null : changesOf(catalog, record.content, asked.content);
    return (
      <>
        <dl className={styles.facts}>{head}</dl>
        <section aria-label="直す所" className={styles.changes}>
          <h2>直す所</h2>
          {changes === null ? (
            <p>{whole === null ? '読んでいます' : '前の中身が、読めません'}</p>
          ) : changes.length === 0 ? (
            <p>載っている記録と、同じ中身です</p>
          ) : (
            <dl>
              {changes.map(({ what, was, now }) => (
                <div key={what}>
                  <dt>{what}</dt>
                  <dd>
                    <span className={styles.was}>
                      <span className="sr-only">前：</span>
                      <bdi>{was}</bdi>
                    </span>
                    <span aria-hidden="true"> → </span>
                    <span>
                      <span className="sr-only">後：</span>
                      <bdi>{now}</bdi>
                    </span>
                  </dd>
                </div>
              ))}
            </dl>
          )}
        </section>
      </>
    );
  }
  const { video, team, gameVersion } = summary;
  return (
    <>
      <dl className={styles.facts}>{head}</dl>
      {team === null ? (
        <p className={styles.note}>{SAYS.noTeam}</p>
      ) : (
        <ul aria-label={SAYS.team} className={styles.team}>
          {team.map(({ character, constellation, weapon }, seat) => (
            <li key={seat}>
              <CharacterFace of={character} size={40} />
              <span>{`${fullName(catalog, character)} ${constellation ?? '?'}${SAYS.constellation}`}</span>
              {weapon === null ? (
                <span>{SAYS.weapon + SAYS.unknown}</span>
              ) : (
                <>
                  <WeaponPicture of={weapon.weapon} size={32} />
                  <span>{`${weaponName(catalog, weapon.weapon)} ${refinementMark(weapon.refinement ?? '?')}`}</span>
                </>
              )}
            </li>
          ))}
        </ul>
      )}
      <dl className={styles.facts}>
        {description === null ? null : (
          <>
            <dt>説明</dt>
            <dd className={styles.text}>{description}</dd>
          </>
        )}
        {video.kind === 'youtube' && video.startMs !== null ? (
          <>
            <dt>動画の中の、始まり</dt>
            <dd>{exact(video.startMs)}</dd>
          </>
        ) : null}
        {gameVersion === null ? null : (
          <>
            <dt>ゲームの版</dt>
            <dd>{gameVersion}</dd>
          </>
        )}
        <dt>ほかに出すもの</dt>
        <dd>{asked === null ? '読んでいます' : extrasOf(asked.content, asked.route !== null).join('・') || 'なし'}</dd>
      </dl>
    </>
  );
}
