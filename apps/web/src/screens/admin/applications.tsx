// 確認待ちの1種類め：入室の申請（GTM-DEC-0006・0008。DK-0202）。
import { type MouseEvent, useEffect, useState } from 'react';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { useSession } from '../../app/context.tsx';
import { whenWord } from '../../frame/band-words.ts';
import { Act } from '../../ui/act.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { DESK, type Send, tellMiss, useCall, useRead, useWho } from './desk.ts';
import { DiscordId } from './parts.tsx';
import type { Settle, Source } from './queue.tsx';

const read = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.applications.$get({}, options);
type Application = OkBody<Awaited<ReturnType<typeof read>>>['applications'][number];

/** 画面に戻ったとき、前に読んでから、これだけたっていれば、読み直す（ミリ秒）。 */
const REST = 60_000;
const nameOf = ({ discordName }: Application) => (discordName === '' ? '名前なし' : discordName);

export function useApplications(settled: Settle): Source {
  const { body, miss, again, change } = useRead(read);
  useEffect(() => {
    let last = Date.now();
    const back = () => {
      if (document.visibilityState === 'hidden' || Date.now() - last < REST) return;
      last = Date.now();
      void again();
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }, [again]);
  /** 済んだ1件を外す。手元の分（200件まで）が尽きて、まだ残っていれば、続きを読む。 */
  const settle = (one: Application, did: string) => {
    settled(`${nameOf(one)}（${one.discordId ?? '番号なし'}）${did}`);
    change(({ applications, total }) => ({ applications: applications.filter(({ accountId }) => accountId !== one.accountId), total: Math.max(0, total - 1) }));
    if (body !== null && body.applications.length <= 1 && body.total > 1) void again();
  };
  return {
    what: '入室の申請',
    total: body?.total ?? 0,
    miss,
    again,
    items:
      body?.applications.map((one) => ({
        key: `application.${one.accountId}`,
        at: one.appliedAt,
        title: nameOf(one),
        about: `${whenWord(one.appliedAt)} に申請${one.invited ? '・先に声をかけた人' : ''}`,
        open: <Applicant one={one} settle={settle} again={again} />,
      })) ?? null,
  };
}

/** 開いている1件。次の人に替わっても、同じ部品のまま、中身だけが替わる（ボタンの場所と焦点が動かない）。 */
function Applicant({ one, settle, again }: { one: Application; settle: (one: Application, did: string) => void; again: () => Promise<unknown> }) {
  const call = useCall();
  const who = useWho();
  const { askSession } = useSession();
  const [doing, setDoing] = useState<'grant' | 'refuse' | null>(null);
  const fresh = useFresh(one.accountId);
  const json = { accountId: one.accountId };
  const during = (what: 'grant' | 'refuse', act: () => Promise<void>) => ({
    pending: doing === what,
    'aria-disabled': doing !== null,
    onClick: ({ timeStamp }: MouseEvent) => {
      if (doing !== null || fresh(timeStamp)) return;
      clearFail(DESK);
      setDoing(what);
      void act().finally(() => setDoing(null));
    },
  });
  const grant = async () => {
    const reply = await call((client, options) => client.api.admin.applications.grant.$post({ json }, options), true);
    if (one.accountId === who) void askSession(); // 自分の申請を通した：すぐ、ほかの画面にも入れるように
    if (reply.type === 'ok' && reply.body.granted) return settle(one, 'を、許可しました');
    if (reply.type === 'ok') notify({ tone: 'fail', key: DESK, text: `${nameOf(one)}を、許可できませんでした。申請がもう無いか、Discord の番号が外れています。` });
    else tellMiss('許可', reply);
    // どちらかは・できていて答えだけが来なかったのかは、一覧で分かる。
    if (reply.type !== 'refused') await again();
  };
  const refuse = async () => {
    const reply = await call((client, options) => client.api.admin.applications.refuse.$post({ json }, options), true);
    if (reply.type === 'ok') return settle(one, reply.body.refused ? 'を、見送りました' : 'の申請は、もうありませんでした');
    tellMiss('見送ることが', reply);
    if (reply.type !== 'refused') await again();
  };
  return (
    <div className={styles.split}>
      <dl className={styles.facts}>
        <dt>名前</dt>
        <dd className={styles.who}>{nameOf(one)}</dd>
        <dt>Discord の番号</dt>
        <dd>{one.discordId === null ? '外れています' : <DiscordId id={one.discordId} />}</dd>
        <dt>申請</dt>
        <dd>{whenWord(one.appliedAt)}</dd>
        {one.invited ? (
          <>
            <dt>控え</dt>
            <dd className={styles.mark}>先に声をかけた人</dd>
          </>
        ) : null}
      </dl>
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
        <p className={styles.note}>見送っても、相手の画面は「確認中」のままです。入口から入り直すと、また、ここに並びます。</p>
      </div>
    </div>
  );
}
