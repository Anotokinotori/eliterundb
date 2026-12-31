// アカウントの画面の主役（UI-DEC-0111。DK-0179）：公開の記録に、自分の名前がどう載っているか。
// 名前は、鉛筆で、その場で直す（UI-DEC-0113）。打っているあいだ、下の1行の走者名が、その場で変わる。
import { ACCOUNT_HEADER } from '@eliterundb/api-contract';
import { useLayoutEffect, useRef, useState } from 'react';
import { ask, REPLY_WAIT } from '../../api/ask.ts';
import { useClient, useSession } from '../../app/context.tsx';
import { lostLogin } from '../../app/login.ts';
import type { Entered } from '../../app/status.ts';
import { type Rest, Resting, restOf } from '../../frame/resting.tsx';
import { useUnsaved } from '../../navigation/unsaved.tsx';
import { Button } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { IconButton } from '../../ui/icon-button.tsx';
import { EditIcon } from '../../ui/icons.tsx';
import { Pending, Skeleton } from '../../ui/image.tsx';
import { clearFail, notify } from '../../ui/notice-list.ts';
import { NameFields, NamePreview } from '../name/name-fields.tsx';
import { type NameDraft, nameIn, romajiTrouble } from '../name/name-trouble.ts';
import styles from './account.module.css';
import { Again } from './again.tsx';
import { listName, ListedRow } from './listed-row.tsx';
import type { NoneWhy } from './listing.ts';
import { useListing } from './use-listing.ts';

const NO_NAME: NameDraft = { ja: '', romaji: '' };
/** これより長いローマ字は、狭い画面で1行に入るように、小さくする。 */
const LONG = 10;
const NONE: Readonly<Record<NoneWhy, string>> = {
  none: 'まだ載っている記録はありません',
  dropped: '取り下げたので、載っている記録はありません',
  hidden: '管理者が隠しているので、載っている記録はありません',
};

export function NameHero({ session }: { session: Entered }) {
  const { naming, askSession } = useSession();
  const client = useClient();
  const { name } = session;
  /** 書きかけ。まだ触っていなければ、null（ほかのタブで名前が変わったら、欄も、それに替わる）。 */
  const [draft, setDraft] = useState<NameDraft | null>(null);
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [rest, setRest] = useState<Rest | null>(null);
  const editing = open || draft !== null || !session.named;
  const value = draft ?? name ?? NO_NAME;
  const next = nameIn(value);
  const fresh = value.ja.trim() !== (name?.ja ?? '') || value.romaji.trim() !== (name?.romaji ?? '');
  useUnsaved(editing && fresh);

  const self = useRef<HTMLDivElement>(null);
  /** 開けたら欄へ、閉じたら鉛筆へ、焦点を移す。 */
  const moving = useRef(false);
  useLayoutEffect(() => {
    if (!moving.current) return;
    moving.current = false;
    self.current?.querySelector<HTMLElement>(editing ? 'input' : 'button')?.focus();
  }, [editing]);
  const close = () => {
    // 待つあいだに、ほかの所へ移っていたら、焦点は動かさない。
    moving.current = document.activeElement === document.body || Boolean(self.current?.contains(document.activeElement));
    setOpen(false);
    setTrouble(null);
    setRest(null);
  };

  const send = async () => {
    if (next === null || !fresh || sending) return;
    clearFail('switched', 'name');
    setSending(true);
    const told = naming();
    // だれのつもりで変えるかを書く：ほかのタブでログインが替わっていれば、サーバーが断る。
    const reply = await ask((init) => client.api.records.name.$post({ json: { name: next } }, { init, headers: { [ACCOUNT_HEADER]: session.id } }), REPLY_WAIT);
    setSending(false);
    setRest(restOf(reply));
    setTrouble(null);
    if (reply.type === 'ok' && 'runner' in reply.body) {
      const isShown = told(reply.body.runner.name);
      setDraft((now) => (now === draft ? null : now)); // 待つあいだに、また打っていたら、続きから
      close();
      if (isShown) notify({ text: session.named ? '名前を変えました' : '名前を決めました' });
    } else if (reply.type === 'ok') setTrouble('名前を変えられるのは、1日5回までです。');
    else if (reply.type === 'offline') setTrouble('つながりませんでした。もう一度、押してください。');
    else if (reply.type === 'refused' && lostLogin(reply.code) !== null) notify({ tone: 'fail', key: 'switched', text: `${lostLogin(reply.code)}名前は変えていません。` });
    else if (reply.type === 'refused' && reply.code === 'bad-request') setTrouble('この名前は、使えません。');
    else if (restOf(reply) === null) setTrouble('いまは、変えられませんでした。少し待って、もう一度、押してください。');
  };

  return (
    <div className={styles.hero}>
      <div ref={self}>
        {editing ? (
          <div role="group" aria-label={session.named ? '名前を変える' : '名前を決める'}>
            <NameFields value={value} onChange={setDraft} onEnter={() => void send()} />
            {rest === null ? null : <Resting what="名前の変更" why={rest} className={styles.rest} />}
            <p role="alert" className={trouble === null ? 'sr-only' : styles.trouble}>
              {trouble}
            </p>
            <div className={styles.acts}>
              <p className={styles.note}>公開の記録に出る名前も変わります</p>
              <div className={styles.pair}>
                {session.named ? (
                  <Button
                    tone="ghost"
                    onClick={() => {
                      setDraft(null);
                      close();
                    }}
                  >
                    やめる
                  </Button>
                ) : null}
                <Button tone="main" className={styles.save} disabled={next === null || !fresh} pending={sending} onClick={() => void send()}>
                  {session.named ? '保存する' : '決める'}
                </Button>
              </div>
            </div>
          </div>
        ) : name === null ? (
          <Again says="名前を、いま読めません" act={askSession} />
        ) : (
          <div className={styles.me}>
            <p className={cx('voice-figure', styles.romaji, name.romaji.length > LONG && styles.long)}>{name.romaji}</p>
            <p className={styles.ja}>{name.ja}</p>
            <IconButton
              label="名前を変える"
              icon={EditIcon}
              tone="ring"
              onClick={() => {
                moving.current = true;
                setOpen(true);
              }}
            />
          </div>
        )}
      </div>
      <Listed account={session.id} name={editing || name !== null ? value.romaji : null} />
    </div>
  );
}

/** name：いま欄にあるローマ字（直していなければ、いまの名前）。分からなければ、null。 */
function Listed({ account, name }: { account: string; name: string | null }) {
  const { read, again } = useListing(account);
  const shown = name === null ? null : romajiTrouble(name) === null ? name.trim() : '';
  const missed = 'miss' in read ? read.miss : null;
  const what = read.at === 'listed' ? '順位' : '自分の記録';
  return (
    <Pending pending={read.at === 'reading'} skeleton={<Skeleton className={styles.bone} />} className={styles.listed}>
      <div className={styles.where}>
        <h2>{read.at === 'listed' ? 'ホームに載っている記録' : read.at === 'none' ? NONE[read.why] : 'ホームに載ると、こう出ます'}</h2>
        <p>{read.at === 'listed' ? listName(read.listing) : '見本'}</p>
      </div>
      {read.at === 'listed' ? <ListedRow listing={read.listing} me={read.me} name={shown} /> : <NamePreview romaji={shown ?? ''} />}
      {missed === null ? null : missed === 'far' ? <Again says={`${what}を、いま読めません`} act={again} /> : <Resting what={what} why={missed} className={styles.rest} />}
    </Pending>
  );
}
