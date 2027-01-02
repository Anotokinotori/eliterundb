// 操作の履歴（DK-0075・DK-0216）。新しい順に、1枚（200 件）ずつ。続きは、押したときだけ読む。
import { useRef, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { Waiting } from '../../frame/says.tsx';
import { Link } from '../../navigation/link.tsx';
import { Button } from '../../ui/button.tsx';
import { useCatch } from '../../ui/hand-off.ts';
import styles from './admin.module.css';
import { missWord, type Send, useCall, type useRead, useWho } from './desk.ts';
import { actionOf, byDay, clockOf, type Log, type LogEntry, longer, targetsOf } from './log-words.ts';
import { Unread } from './parts.tsx';
import { isCode, recordsAt } from './spot.ts';

export const readLog = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.log.$get({}, options);

export function History({ log: { body, miss, again, change } }: { log: ReturnType<typeof useRead<Awaited<ReturnType<typeof readLog>>>> }) {
  const call = useCall();
  const who = useWho();
  const [going, setGoing] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useCatch(box, box); // 終わりまで読むと「もっと古い分を読む」が消える。近くのリンクには、渡さない
  /** 続きを、読めなかった訳。 */
  const [lost, setLost] = useState<string | null>(null);
  const more = async ({ entries }: Log) => {
    const before = entries.at(-1)?.id;
    if (before === undefined) return;
    setLost(null);
    setGoing(true);
    const reply = await call((client, options) => client.api.admin.log.$get({ query: { before: String(before) } }, options));
    setGoing(false);
    if (reply.type === 'ok') return change((now) => longer(now, before, reply.body));
    const why = missWord(reply); // 確かめが切れたのなら、窓が言う
    setLost(why === null ? null : `続きを、読めませんでした。${why}`);
  };
  return (
    <div ref={box} data-history="" tabIndex={-1}>
      {miss === null ? null : <Unread what="操作の履歴" miss={miss} again={again} />}
      {body === null ? (
        miss === null ? <Waiting /> : null
      ) : body.entries.length === 0 ? (
        <p className={styles.note}>まだ、何もありません</p>
      ) : (
        <>
          {byDay(body.entries).map(({ day, entries }) => (
            <section key={day} aria-label={day}>
              <h3 className={styles.day}>{day}</h3>
              <ol className={styles.rows}>
                {entries.map((entry) => (
                  <Row key={entry.id} entry={entry} mine={entry.actor === who} />
                ))}
              </ol>
            </section>
          ))}
          <p role="status" className={styles.note}>
            {body.more ? `新しいほうから ${body.entries.length}件を出しています` : `これで全部です（${body.entries.length}件）`}
          </p>
          {body.more ? (
            <Button pending={going} onClick={() => void more(body)}>
              もっと古い分を読む
            </Button>
          ) : null}
          <p role="alert" className={styles.why}>
            {lost}
          </p>
        </>
      )}
    </div>
  );
}

function Row({ entry, mine }: { entry: LogEntry; mine: boolean }) {
  return (
    <li className={styles.entry}>
      <time dateTime={new Date(entry.at).toISOString()} className={styles.clock}>
        {clockOf(entry.at)}
      </time>
      <span className={styles.name}>{actionOf(entry.action)}</span>
      <span className={styles.targets}>
        {[...targetsOf(entry), ...(mine ? [] : [{ word: '操作した管理者', code: entry.actor }])].map(({ word, code }, i) => (
          <span key={i}>
            {word} {code === undefined ? null : <Code word={word} code={code} />}
          </span>
        ))}
      </span>
    </li>
  );
}
/** 番号。記録と走者は、その1件・1人へ行ける（もう無い物なら、行った先が言う）。 */
function Code({ word, code }: { word: string | undefined; code: string }) {
  const to = !isCode(code) ? null : word === '記録' ? recordsAt({ record: code }) : word === '走者' ? recordsAt({ runner: code }) : null;
  const text = <span className={styles.code}>{code}</span>;
  return to === null ? (
    text
  ) : (
    <Link to={to} className={styles.link}>
      {text}
    </Link>
  );
}
