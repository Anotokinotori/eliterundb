// 1日1投稿（MOD-DEC-0010・DK-0148・DK-0215）：頭の印と、切り替え。効いているあいだは、どの管理の画面でも、頭に出す（外し忘れに気づくため）。
import { addressOf } from '@eliterundb/domain';
import { useEffect, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { whenWord } from '../../frame/band-words.ts';
import { Link } from '../../navigation/link.tsx';
import { Button } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { useFresh } from '../../ui/fresh.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { DESK, missWord, type Send, tellDaily, tellMiss, useCall, useDaily, useRead, useStill } from './desk.ts';
import { Sure, Unread } from './parts.tsx';

const read = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.records.daily.$get({}, options);

/** 頭の印。読むのは、ここだけで、運用の画面も、同じ答えを見る。 */
export function DailySign() {
  const { body, miss, doubt, again, change } = useRead(read);
  useEffect(() => tellDaily({ body, miss, doubt, again, change }), [body, miss, doubt, again, change]);
  useEffect(() => () => tellDaily(null), []);
  const unknown = doubt || (body === null && miss !== null && missWord(miss) !== null);
  const since = unknown ? null : (body?.since ?? null);
  if (!unknown && since === null) return null;
  return (
    <Link to={addressOf('adminOps')} className={styles.sign}>
      <span className={styles.long}>{`1日1投稿：${since === null ? '分かりません' : `${whenWord(since)} から`}`}</span>
      <span className={styles.short}>{since === null ? '1日1投稿：不明' : '1日1投稿中'}</span>
    </Link>
  );
}

/** 切り替え。then：替わったあとに呼ぶ。 */
export function DailySwitch({ then }: { then: () => void }) {
  const daily = useDaily();
  const call = useCall();
  const staying = useStill();
  const [asking, setAsking] = useState(false);
  const [going, setGoing] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const since = daily?.body?.since ?? null;
  const on = since !== null;
  const known = daily?.body && !daily.doubt;
  const fresh = useFresh(known ? String(on) : daily?.miss ? '読めない' : null);
  const unread = daily?.miss ? <Unread what="1日1投稿の今" miss={daily.miss} again={daily.again} /> : null;
  if (!daily?.body) return unread ?? <p className={styles.note}>読んでいます</p>;
  const { again, change } = daily;

  const turn = async (to: boolean) => {
    const still = staying();
    clearFail(DESK);
    setWhy(null);
    setGoing(true);
    const reply = await call((client, options) => client.api.admin.records.daily.$post({ json: { on: to } }, options), true);
    let done = reply.type === 'ok';
    if (reply.type === 'ok') change(() => reply.body);
    else if (reply.type !== 'refused') {
      const now = await again(reply.type === 'offline'); // 答えだけが来なかったのかもしれない
      done = now.type === 'ok' && (now.body.since !== null) === to;
    }
    setGoing(false);
    if (done) {
      setAsking(false);
      then();
      return notify({ text: to ? '1日1投稿を、効かせました。次の申請から、数えます' : '1日1投稿を、外しました' });
    }
    if (reply.type === 'ok') return;
    if (to) setWhy(`${reply.type === 'offline' ? '効いたと、確かめられませんでした。' : '効かせられませんでした。'}${missWord(reply) ?? ''}`);
    else tellMiss('外すことが', reply, still);
  };
  const row = (
    <div className={styles.row}>
      <p className={styles.line}>
        <span className={styles.name}>{on ? `効いています（${whenWord(since)} から）` : '外してあります'}</span>
        <span className={styles.about}>{on ? '新しい記録の申請は、1人1日1つまでです。荒らしが収まったら、外してください。' : '荒らしが続くあいだだけ、新しい記録の申請を、1人1日1つまでにします。'}</span>
      </p>
      <Button
        pending={going && !asking}
        onClick={({ timeStamp }) => {
          if (fresh(timeStamp)) return;
          if (on) return void turn(false);
          setWhy(null);
          setAsking(true);
        }}
      >
        {on ? '外す' : '効かせる'}
      </Button>
    </div>
  );
  const close = () => {
    setAsking(false);
    if (why !== null) void again(true); // 待ちきれなかった操作が、あとから効いたかもしれない
  };
  return (
    <>
      {unread}
      {known ? row : null}
      <Sure open={asking} what="効かせる" title="1日1投稿を効かせますか" act="効かせる" told={why} going={going} close={close} go={() => void turn(true)}>
        <dl className={cx(styles.facts, styles.sure)}>
          <dt>だれに</dt>
          <dd>記録を申請する人の、全員</dd>
          <dt>どうなる</dt>
          <dd>2つめの新しい申請は、次の朝5時まで、受けません。直す申請は、数えません。</dd>
          <dt>いつから</dt>
          <dd>次の申請から。効いていないあいだに出した申請は、数えません。</dd>
          <dt>いつまで</dt>
          <dd>外すまで。効いているあいだは、上の帯に出ます。</dd>
        </dl>
      </Sure>
    </>
  );
}
