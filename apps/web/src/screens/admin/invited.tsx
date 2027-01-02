// 先に声をかけた人の控え（GTM-DEC-0008。DK-0205）。開いたときに読む。
import { useRef, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { whenWord } from '../../frame/band-words.ts';
import { Waiting } from '../../frame/says.tsx';
import { Button } from '../../ui/button.tsx';
import { TextField } from '../../ui/field.tsx';
import { useOneByOne } from '../../ui/fresh.ts';
import { useHandOff } from '../../ui/hand-off.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { SteadyList } from '../../ui/steady-list.tsx';
import styles from './admin.module.css';
import { DESK, type Send, tellMiss, useCall, useRead, useStill } from './desk.ts';
import { idIn } from './id-in.ts';
import { DiscordId, Unread } from './parts.tsx';

const read = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.invitations.$get({}, options);

export function Invited() {
  const [open, setOpen] = useState(false);
  return (
    <details className={styles.fold} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>先に声をかけた人の控え</summary>
      {open ? <List /> : null}
    </details>
  );
}

function List() {
  const { body, miss, again, change } = useRead(read);
  const call = useCall();
  const staying = useStill();
  const once = useOneByOne();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const add = async () => {
    if (adding) return;
    const discordId = idIn(typed);
    if (discordId === null) return setError('Discord の番号は、15〜20桁の数字です。');
    clearFail(DESK);
    setAdding(true);
    const still = staying();
    const reply = await call((client, options) => client.api.admin.invitations.add.$post({ json: { discordId } }, options), true);
    setAdding(false);
    if (reply.type !== 'ok') {
      tellMiss('控えに足すことが', reply, still);
      if (reply.type !== 'refused') await again();
      return;
    }
    setTyped('');
    if (reply.body.added) change(({ invitations, total }) => ({ invitations: [...invitations, { discordId, invitedAt: Date.now() }], total: total + 1 }));
    notify({ text: reply.body.added ? '控えに足しました' : 'もう、控えにあります' });
  };
  const remove = async (discordId: string) => {
    clearFail(DESK);
    const still = staying();
    const reply = await call((client, options) => client.api.admin.invitations.remove.$post({ json: { discordId } }, options), true);
    if (reply.type !== 'ok') {
      tellMiss('控えから消すことが', reply, still);
      if (reply.type !== 'refused') void again(); // 答えを待たない：「もう一度」と言ったあとに、押しても効かない時を作らない
      return false;
    }
    change(({ invitations, total }) => ({ invitations: invitations.filter((one) => one.discordId !== discordId), total: Math.max(0, total - 1) }));
    notify({ text: reply.body.removed ? '控えから消しました' : '控えには、もうありませんでした' });
    return true;
  };
  return (
    <div data-invited="" tabIndex={-1} className={styles.invited}>
      <p className={styles.note}>番号を控えておくと、その人の申請に「招待済み」と出ます。許可すると、控えから消えます。</p>
      <div className={styles.add}>
        <TextField
          label="Discord の番号"
          inputMode="numeric"
          autoComplete="off"
          value={typed}
          error={error}
          onChange={(value) => {
            setTyped(value);
            setError(null);
          }}
          onEnter={() => void add()}
        />
        <Button pending={adding} onClick={() => void add()}>
          足す
        </Button>
      </div>
      {miss === null ? null : <Unread what="控え" miss={miss} again={again} />}
      {body === null ? (
        miss === null ? <Waiting /> : null
      ) : body.invitations.length === 0 ? (
        <p className={styles.note}>控えは、ありません</p>
      ) : (
        <SteadyList aria-label="控え" className={styles.rows}>
          {body.invitations.map(({ discordId, invitedAt }) => (
            <Row key={discordId} id={discordId} at={invitedAt} remove={() => once(() => remove(discordId))} />
          ))}
        </SteadyList>
      )}
      {body !== null && body.total > body.invitations.length ? <p className={styles.note}>{`入れた順に、${body.invitations.length}件まで出しています（全部で ${body.total}件）。`}</p> : null}
    </div>
  );
}

function Row({ id, at, remove }: { id: string; at: number; remove: () => Promise<void> }) {
  const self = useRef<HTMLLIElement>(null);
  useHandOff(self, '[data-invited]');
  const [going, setGoing] = useState(false);
  return (
    <li ref={self} className={styles.row}>
      <DiscordId id={id} />
      <span className={styles.about}>{whenWord(at)}</span>
      <Button
        size="s"
        tone="ghost"
        aria-label={`番号 ${id} を控えから消す`}
        pending={going}
        onClick={() => {
          setGoing(true);
          void remove().finally(() => setGoing(false));
        }}
      >
        消す
      </Button>
    </li>
  );
}
