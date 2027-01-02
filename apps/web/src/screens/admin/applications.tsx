// 確認待ちの1種類め：入室の申請（GTM-DEC-0006・0008。DK-0205）。
import { type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { useSession } from '../../app/context.tsx';
import { whenWord } from '../../frame/band-words.ts';
import { Act } from '../../ui/act.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { CARD, DESK, isTold, missWord, type Send, tellMiss, useCall, useRead, useStill, useWho } from './desk.ts';
import { DiscordId } from './parts.tsx';
import type { Miss } from './pass.ts';
import type { Settle, Source } from './queue.tsx';

const read = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.applications.$get({}, options);
type Application = OkBody<Awaited<ReturnType<typeof read>>>['applications'][number];

const NONE = 'の申請は、もうありませんでした';
const nameOf = ({ discordName }: Application) => (discordName === '' ? '名前なし' : discordName);
const keyOf = ({ accountId }: Application) => `application.${accountId}`;

/** 答えを待っている操作：だれを、どうする。 */
type Doing = { readonly id: string; readonly what: 'grant' | 'refuse' } | null;
/** 1件を済ませる口。 */
type Hand = {
  readonly doing: Doing;
  readonly setDoing: (doing: Doing) => void;
  /** 済んだ1件を外す。did：「を、許可しました」。 */
  readonly settle: (one: Application, did: string) => void;
  /** 一覧を読み直す。返すもの：まだ並んでいるか（読めなければ、いま映している一覧で）。gone：もう並んでいなければ（あとから読めたときも）、言うこと。 */
  readonly left: (one: Application, gone: string) => Promise<boolean>;
};

export function useApplications(settled: Settle): Source {
  const { body, miss, again, change } = useRead(read);
  const [doing, setDoing] = useState<Doing>(null);
  const words = (one: Application, did: string) => (
    <>
      <bdi>{nameOf(one)}</bdi>
      {`（${one.discordId ?? '番号なし'}）${did}`}
    </>
  );
  /** 済んだか分からない分：アカウントの番号 → もう並んでいなければ、言うこと。 */
  const unsure = useRef(new Map<string, ReactNode>());
  /** いま映している一覧（操作の答えを待つあいだに、読み直していることがある）。映すのと同時に替える：すぐあとに、答えが来ることがある。 */
  const shown = useRef(body);
  useLayoutEffect(() => {
    shown.current = body;
  }, [body]);
  useEffect(() => {
    if (body === null) return;
    for (const [id, gone] of unsure.current) {
      if (body.applications.some(({ accountId }) => accountId === id)) continue;
      unsure.current.delete(id);
      settled(gone);
    }
  }, [body, settled]);
  const left: Hand['left'] = async (one, gone) => {
    const { current: asked } = unsure;
    if (gone !== NONE || !asked.has(one.accountId)) asked.set(one.accountId, words(one, gone)); // 前の答えが来なかった分が残っていれば、そちらを言う
    const reply = await again();
    const list = reply.type === 'ok' ? reply.body : shown.current;
    const here = list?.applications.some(({ accountId }) => accountId === one.accountId) ?? false;
    if (here && reply.type === 'ok') asked.delete(one.accountId);
    return here;
  };
  /** 手元の分（200件まで）が尽きて、まだ残っていれば、続きを読む。 */
  const settle: Hand['settle'] = (one, did) => {
    unsure.current.delete(one.accountId);
    settled(words(one, did));
    change(({ applications, total }) => ({ applications: applications.filter(({ accountId }) => accountId !== one.accountId), total: Math.max(0, total - 1) }));
    if (body !== null && body.applications.length <= 1 && body.total > 1) void again();
  };
  return {
    what: '入室の申請',
    total: body?.total ?? 0,
    miss,
    again,
    busy: doing !== null,
    upTo: body !== null && body.total > body.applications.length ? (body.applications.at(-1)?.appliedAt ?? 0) : null,
    more: null,
    items:
      body?.applications.map((one) => ({
        key: keyOf(one),
        at: one.appliedAt,
        title: nameOf(one),
        about: `${whenWord(one.appliedAt)} に申請${one.invited ? '・招待済み' : ''}`,
        open: <Applicant one={one} doing={doing} setDoing={setDoing} settle={settle} left={left} />,
      })) ?? null,
  };
}

/** 開いている1件。次の人に替わっても、同じ部品のまま、中身だけが替わる（ボタンの場所と焦点が動かない）。 */
function Applicant({ one, doing, setDoing, settle, left }: { one: Application } & Hand) {
  const call = useCall();
  const who = useWho();
  const { askSession } = useSession();
  const staying = useStill();
  const fresh = useFresh(one.accountId);
  const json = { accountId: one.accountId };
  const during = (what: 'grant' | 'refuse', act: (still: () => boolean) => Promise<void>) => ({
    pending: doing?.id === one.accountId && doing.what === what,
    'aria-disabled': doing !== null,
    onClick: ({ timeStamp }: MouseEvent) => {
      if (doing !== null || fresh(timeStamp)) return;
      clearFail(DESK, CARD);
      setDoing({ id: one.accountId, what });
      const still = staying();
      void act(() => still() && isTold(keyOf(one))).finally(() => setDoing(null));
    },
  });
  /** できなかったか、できたか分からない。一覧を読んでから言う：もう並んでいなければ、同じ所に次の人が来ている。「もう一度」と言うと、次の人に当たる。 */
  const missed = async (what: string, can: string, miss: Miss, still: () => boolean) => {
    if (missWord(miss) === null) return;
    const gone = miss.type === 'offline' ? `の申請は、もうありません。${what}が届いたか、ほかの端末で済んでいます` : NONE;
    if (await left(one, gone)) tellMiss(`${nameOf(one)}を${can}`, miss, still, CARD);
  };
  const grant = async (still: () => boolean) => {
    const reply = await call((client, options) => client.api.admin.applications.grant.$post({ json }, options), true);
    if (one.accountId === who) void askSession(); // 自分の申請を通した：すぐ、ほかの画面にも入れるように
    if (reply.type !== 'ok') return missed('許可', '許可', reply, still);
    if (reply.body.granted) return settle(one, 'を、許可しました');
    if (await left(one, NONE)) notify({ tone: 'fail', key: CARD, still, text: `${nameOf(one)}を、許可できませんでした。申請がもう無いか、Discord の番号が外れています。` });
  };
  const refuse = async (still: () => boolean) => {
    const reply = await call((client, options) => client.api.admin.applications.refuse.$post({ json }, options), true);
    if (reply.type !== 'ok') return missed('見送り', '見送ることが', reply, still);
    settle(one, reply.body.refused ? 'を、見送りました' : NONE);
  };
  return (
    <div className={styles.split}>
      <div className={styles.seen}>
        <dl className={styles.facts}>
          {/* 表示名は、まねできるので、出さない（SEC-DEC-0018）。 */}
          <dt>ユーザー名</dt>
          <dd className={styles.who}>
            {one.discordName === '' ? null : '@'}
            {nameOf(one)}
          </dd>
          <dt>Discord の番号</dt>
          <dd>{one.discordId === null ? '外れています' : <DiscordId id={one.discordId} />}</dd>
          <dt>申請</dt>
          <dd>{whenWord(one.appliedAt)}</dd>
          {one.invited ? (
            <>
              <dt>控え</dt>
              <dd className={styles.mark}>招待済み</dd>
            </>
          ) : null}
        </dl>
      </div>
      <div className={styles.acts}>
        {one.detached ? (
          <p className={styles.cannot}>Discord の番号が外れたアカウントなので、許可できません。</p>
        ) : (
          <Act within="[data-open]" className={styles.approve} {...during('grant', grant)}>
            許可する
          </Act>
        )}
        <Act within="[data-open]" tone="quiet" {...during('refuse', refuse)}>
          見送る
        </Act>
        <p className={styles.note}>見送っても、相手の画面は「確認中」のままです。相手が、もう一度トークンを入れて申請すると、また、ここに並びます。</p>
      </div>
    </div>
  );
}
