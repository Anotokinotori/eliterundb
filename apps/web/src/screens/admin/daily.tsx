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
  const { body, miss, again, change } = useRead(read);
  useEffect(() => tellDaily({ body, miss, again, change }), [body, miss, again, change]);
  useEffect(() => () => tellDaily(null), []);
  const unknown = body === null && miss !== null && missWord(miss) !== null;
  if (!unknown && (body?.since ?? null) === null) return null;
  return (
    <Link to={addressOf('adminOps')} className={styles.sign}>
      {`1日1投稿：${body?.since ? `${whenWord(body.since)} から` : '分かりません'}`}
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
  const fresh = useFresh(daily?.body ? String(on) : null);
  if (!daily?.body) return daily?.miss ? <Unread what="1日1投稿の今" miss={daily.miss} again={daily.again} /> : <p className={styles.note}>読んでいます</p>;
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
      const now = await again(); // 答えだけが来なかったのかもしれない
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
  return (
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
      <Sure open={asking} what="効かせる" title="1日1投稿を効かせますか" act="効かせる" going={going} close={() => setAsking(false)} go={() => void turn(true)}>
        <dl className={cx(styles.facts, styles.sure)}>
          <dt>だれに</dt>
          <dd>記録を申請する人の、全員</dd>
          <dt>どうなる</dt>
          <dd>2つめの新しい申請は、次の朝5時まで、受けません。直す申請は、数えません。</dd>
          <dt>いつから</dt>
          <dd>次の申請から。今日もう申請した人も、あと1つは出せます。</dd>
          <dt>いつまで</dt>
          <dd>外すまで。効いているあいだは、上の帯に出ます。</dd>
        </dl>
        <div role="alert">{why === null ? null : <p className={styles.why}>{why}</p>}</div>
      </Sure>
    </div>
  );
}
