// 全体への知らせ（OPS-DEC-0026・DK-0160・DK-0214）：出す・替える・消す。どれも、確かめを1つはさむ。
//
// サーバーは、いまの文とくらべずに、書き換える。だから、送る前に読み直し、窓に見せた「いまの文」と違っていたら、送らずに、もう1度聞く。
import { type Notice, NOTICE_KINDS, NOTICE_LENGTH, type NoticeKind } from '@eliterundb/api-contract';
import { DAY_MS } from '@eliterundb/domain';
import { type ComponentProps, useRef, useState } from 'react';
import { useSession } from '../../app/context.tsx';
import { LOOK } from '../../app/status.ts';
import { whenWord } from '../../frame/band-words.ts';
import { AccidentBand, ClosingBand } from '../../frame/bands.tsx';
import { useUnsaved } from '../../navigation/unsaved.tsx';
import { Act } from '../../ui/act.tsx';
import { cx } from '../../ui/cx.ts';
import { TextField } from '../../ui/field.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { missWord, useCall, type useRead } from './desk.ts';
import { NOTICE_NAMES } from './log-words.ts';
import { lengthOf, oneLine, wrongIn } from './one-line.ts';
import { Sure } from './parts.tsx';
import type { readSite } from './stop.tsx';

const noticeIn = (notices: readonly Notice[], kind: NoticeKind) => notices.find((notice) => notice.kind === kind) ?? null;
/** 出してから、まる何日たったか。 */
const daysOf = ({ at }: Notice) => Math.floor((Date.now() - at) / DAY_MS);

/** 確かめている操作。text：出す文（null：消す）。seen：窓に見せた、いまの知らせ。moved：読み直したら、替わっていた。why：できなかった訳。 */
type Asked = { open: boolean; kind: NoticeKind; text: string | null; seen: Notice | null; moved: boolean; why: string | null };

/** then：替わったあとに呼ぶ。 */
export function Notices({ site: { body, doubt, again, change }, then }: { site: ReturnType<typeof useRead<Awaited<ReturnType<typeof readSite>>>>; then: () => void }) {
  const { askHealth } = useSession();
  const call = useCall();
  /** 書きかけ（打った字のまま）。null：書いていない。 */
  const [drafts, setDrafts] = useState<Record<NoticeKind, string | null>>({ accident: null, closing: null });
  const [asked, setAsked] = useState<Asked>({ open: false, kind: 'accident', text: null, seen: null, moved: false, why: null });
  const [going, setGoing] = useState(false);
  /** 済んだか。済むと、窓を開いたボタンは、もう無い。 */
  const done = useRef(false);
  const nowOf = (kind: NoticeKind) => noticeIn(body?.notices ?? [], kind);
  const write = (kind: NoticeKind, text: string | null) => setDrafts((last) => ({ ...last, [kind]: text }));
  const ask = (kind: NoticeKind, text: string | null) => {
    done.current = false;
    setAsked({ open: true, kind, text, seen: nowOf(kind), moved: false, why: null });
  };
  useUnsaved(NOTICE_KINDS.some((kind) => !['', nowOf(kind)?.text].includes(oneLine(drafts[kind] ?? ''))));

  const go = async () => {
    const { kind, text, seen } = asked;
    const stay = (why: Partial<Asked>) => {
      setGoing(false);
      setAsked((last) => ({ ...last, ...why }));
    };
    const isDone = (notices: readonly Notice[]) => (noticeIn(notices, kind)?.text ?? null) === text;
    setGoing(true);
    setAsked((last) => ({ ...last, why: null }));
    const first = await again();
    if (first.type !== 'ok') return stay({ why: `いまの知らせを読めなかったので、まだ${text === null ? '消して' : '出して'}いません。${missWord(first) ?? ''}` });
    const already = isDone(first.body.notices);
    if (!already) {
      const was = noticeIn(first.body.notices, kind);
      if (was?.text !== seen?.text || was?.at !== seen?.at) return stay({ seen: was, moved: true });
      const reply = await call((client, options) => client.api.admin.site.notice.$post({ json: { kind, text } }, options), true);
      let through = reply.type === 'ok';
      if (reply.type === 'ok') change((now) => ({ ...now, notices: reply.body.notices }));
      else if (reply.type !== 'refused') {
        const now = await again(reply.type === 'offline'); // 答えだけが来なかったのかもしれない
        through = now.type === 'ok' && isDone(now.body.notices);
      }
      if (!through) {
        const did = text === null ? '消えた' : '出た';
        return stay({ why: reply.type === 'ok' ? null : `${reply.type === 'offline' ? `${did}と、確かめられませんでした。` : `${text === null ? '消せ' : '出せ'}ませんでした。`}${missWord(reply) ?? ''}` });
      }
    }
    done.current = true;
    void askHealth(); // この窓の帯も、使う人と同じ今を見る
    write(kind, null);
    stay({ open: false });
    then();
    const name = `${NOTICE_NAMES[kind]}の知らせ`;
    notify({ text: text === null ? (already ? `${name}は、もう消えていました` : `${name}を、消しました`) : already ? `${name}は、もうその文で出ていました` : `${name}を、出しました` });
  };
  const close = () => {
    setAsked((last) => ({ ...last, open: false }));
    if (asked.why !== null) void again(true); // 待ちきれなかった操作が、あとから効いたかもしれない
  };
  return (
    <div className={styles.notices}>
      {NOTICE_KINDS.map((kind) => (
        <Block key={kind} kind={kind} now={nowOf(kind)} doubt={doubt} draft={drafts[kind]} write={(text) => write(kind, text)} ask={(text) => ask(kind, text)} />
      ))}
      <Ask asked={asked} going={going} close={close} go={() => void go()} focusAfter={() => (done.current ? document.querySelector<HTMLElement>(`[data-about="${asked.kind}"] button`) : null)} />
    </div>
  );
}

/** 知らせ1種類：いま出ている文と、書く欄。doubt：now が、もう違うかもしれない。 */
function Block({ kind, now, doubt, draft, write, ask }: { kind: NoticeKind; now: Notice | null; doubt: boolean; draft: string | null; write: (text: string | null) => void; ask: (text: string | null) => void }) {
  const [wrong, setWrong] = useState<string | null>(null);
  /** 見本に書く時刻（書き始めたか、打ったとき）。 */
  const [at, setAt] = useState(0);
  const put = (value: string | null) => {
    write(value);
    setAt(Date.now());
    setWrong(null);
  };
  const text = oneLine(draft ?? '');
  const left = NOTICE_LENGTH - lengthOf(text);
  const home = `[data-about="${kind}"]`;
  const days = now === null || kind !== 'accident' ? 0 : daysOf(now);
  /** 押した所に、替わったあとの操作が出るので、続けて押した2度めは、受けない。 */
  const fresh = useFresh(now === null ? '無い' : draft === null ? '出ている' : '書いている');
  const calm = (act: () => void) => ({ timeStamp }: { timeStamp: number }) => fresh(timeStamp) || act();
  const press = calm(() => {
    const why = wrongIn(text, now?.text ?? null);
    setWrong(why);
    if (why === null) ask(text);
  });
  return (
    <section data-about={kind} tabIndex={-1} aria-label={`${NOTICE_NAMES[kind]}の知らせ`} className={styles.notice}>
      <h3 className={styles.name}>{NOTICE_NAMES[kind]}</h3>
      {now === null ? (
        <p className={styles.note}>{doubt ? 'いま出ているかは、分かりません' : 'いまは、出ていません'}</p>
      ) : (
        <div>
          <p className={styles.said}>{now.text}</p>
          <p className={styles.about}>{`${whenWord(now.at)} から出て${doubt ? 'いました。いまも出ているかは、分かりません' : 'います'}`}</p>
          {days > 0 ? <p className={styles.mark}>{`出してから、${days}日たちました。もう済んでいたら、消してください。`}</p> : null}
        </div>
      )}
      {now === null || draft !== null ? (
        <>
          <TextField
            label={now === null ? '出す文' : '替える文'}
            rows={4}
            autoFocus={now !== null}
            value={draft ?? ''}
            error={wrong}
            hint={`${left < 0 ? `${-left}字 多すぎます` : `あと ${left}字`}。改行は、空白になります。URL を書いても、押せるリンクにはなりません。`}
            onChange={put}
          />
          {text === '' || text === now?.text ? null : (
            <div>
              <p className={styles.kind}>使う人に見える形</p>
              <div inert data-sample="">
                {kind === 'accident' ? <AccidentBand text={text} at={at} /> : <ClosingBand text={text} onFold={() => undefined} />}
              </div>
            </div>
          )}
        </>
      ) : null}
      <div className={styles.does}>
        {now === null ? (
          <Act key="出す" within={home} onClick={press}>
            出す
          </Act>
        ) : draft !== null ? (
          <>
            <Act key="替える" within={home} onClick={press}>
              この文に替える
            </Act>
            <Act key="やめる" within={home} tone="ghost" onClick={calm(() => put(null))}>
              やめる
            </Act>
          </>
        ) : (
          <>
            <Act key="書く" within={home} onClick={calm(() => put(now.text))}>
              文を替える
            </Act>
            <Act key="消す" within={home} tone="ghost" onClick={calm(() => ask(null))}>
              消す
            </Act>
          </>
        )}
      </div>
    </section>
  );
}

function Ask({ asked: { open, kind, text, seen, moved, why }, ...rest }: { asked: Asked } & Pick<ComponentProps<typeof Sure>, 'going' | 'close' | 'go' | 'focusAfter'>) {
  const act = text === null ? '消す' : seen === null ? '出す' : '替える';
  const asks = { 消す: '消しますか', 出す: '出しますか', 替える: '替えますか' }[act];
  const soon = `画面に戻ったときか、長くて ${LOOK / 60_000}分で`;
  return (
    <Sure open={open} what={`${kind} ${seen?.at} ${text}`} title={`${NOTICE_NAMES[kind]}の知らせを、${asks}`} act={act} told={why ?? (moved ? `書いているあいだに、ほかの端末で替わりました。${seen === null ? 'いまは、出ていません。' : 'いまの文を見て、もう1度、決めてください。'}` : null)} {...rest}>
      <dl className={cx(styles.facts, styles.sure)}>
        {seen === null ? null : (
          <>
            <dt>いまの文</dt>
            <dd>{seen.text}</dd>
          </>
        )}
        {text === null ? null : (
          <>
            <dt>出す文</dt>
            <dd>{text}</dd>
          </>
        )}
        <dt>だれに</dt>
        <dd>サイトを開く、全員。ログインしていない人にも</dd>
        <dt>いつ</dt>
        <dd>{text === null ? `これから開く人には、もう出ません。いま開いている人の画面からは、${soon}、消えます。` : `これから開く人には、すぐ。いま開いている人には、${soon}。`}</dd>
        {kind === 'closing' ? (
          <>
            <dt>ほかに</dt>
            <dd>{`アカウントの画面と入口${text === null ? 'から、自分のデータを1つのファイルで受け取る所も、消えます。' : 'に、自分のデータを1つのファイルで受け取る所も、出ます。'}`}</dd>
          </>
        ) : null}
      </dl>
    </Sure>
  );
}
