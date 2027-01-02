// 管理の画面の中で、くり返し使う小さな物。
import { type ComponentProps, Fragment, type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { Waiting } from '../../frame/says.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { restSoon } from '../../ui/hand-off.ts';
import { Modal } from '../../ui/modal.tsx';
import { Told } from '../../ui/told.tsx';
import { notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { Unchecked } from './check.tsx';
import { DESK, missWord, useAway, useStill, useWho } from './desk.ts';
import type { Miss } from './pass.ts';

/** 管理の画面の中身は、必ず、これで包む（screens.test.ts が見る）：人が替わったら、前の人の分を残さず、はじめから。ページから出ているあいだは、外す。 */
export function Desk({ children }: { children: ReactNode }) {
  const who = useWho();
  return useAway() ? <Waiting /> : <Fragment key={who}>{children}</Fragment>;
}

/** 押す前に、もう1度確かめる窓。what：確かめている操作（窓の中で替わったら、頭から見せ、替わる前の物への、続けた押しを受けない）。act：することの名前。told：押して、できなかった訳など。going：答えを待っている。 */
export function Sure({ what, act, told, going, close, go, className, ...modal }: { what: string; act: string; told: string | null; going: boolean; close: () => void; go: () => void; className?: string | undefined } & Pick<ComponentProps<typeof Modal>, 'open' | 'title' | 'children' | 'focusAfter'>) {
  const fresh = useFresh(modal.open ? what : '閉じた');
  return (
    <Modal
      {...modal}
      onClose={() => going || close()}
      behind="stay"
      contentKey={what}
      foot={
        <>
          <Told>{told}</Told>
          <Button tone="ghost" aria-disabled={going} onClick={() => going || close()}>
            やめる
          </Button>
          <Button className={className} pending={going} onClick={({ timeStamp }) => fresh(timeStamp) || go()}>
            {act}
          </Button>
        </>
      }
    />
  );
}

/** 読めなかった所の1行。確かめがまだなら、確かめる口。 */
export function Unread({ what, miss, again }: { what: string; miss: Miss; again: () => Promise<unknown> }) {
  const [trying, setTrying] = useState(false);
  // 読めると、押したボタンごと消える。近くの物には渡さない（続けて押すと、それが動く）。
  const self = useRef<HTMLParagraphElement>(null);
  useLayoutEffect(() => {
    const line = self.current;
    return () => {
      if (line?.contains(document.activeElement)) requestAnimationFrame(() => requestAnimationFrame(() => restSoon()));
    };
  }, []);
  if (miss.type === 'refused' && miss.code === 'passkey-needed') return <Unchecked />;
  const press = async () => {
    setTrying(true);
    await again();
    setTrying(false);
  };
  return (
    <p ref={self} className={styles.miss}>
      <span>{`${what}を、読めませんでした。${missWord(miss) ?? ''}`}</span>
      <Button size="s" pending={trying} onClick={() => void press()}>
        もう一度
      </Button>
    </p>
  );
}

/** 前と後の、違う所の並び。無ければ、instead を言う。 */
export function Changes({ title, all, instead }: { title: string; all: readonly { readonly what: string; readonly was: string; readonly now: string }[]; instead?: string }) {
  return (
    <section aria-label={title} className={styles.changes}>
      <h2>{title}</h2>
      {all.length === 0 ? (
        <p>{instead}</p>
      ) : (
        <dl>
          {all.map(({ what, was, now }) => (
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
  );
}

/** Discord の番号。目で追えるように区切る（写すと、区切りは入らない）。 */
export function DiscordId({ id }: { id: string }) {
  const staying = useStill();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(id);
      notify({ text: '番号を写しました' });
    } catch {
      notify({ tone: 'fail', key: DESK, still: staying(), text: '写せませんでした。番号を選んで、写してください。' });
    }
  };
  return (
    <span className={styles.number}>
      <span className={styles.digits}>
        {id.match(/.{1,4}/g)?.map((four, i) => (
          // 幅を先に取っておく：書体があとから届いても、折り返しと、隣の「写す」の場所が変わらない。
          <span key={i} style={{ width: `${four.length * 0.63}em` }}>
            {four}
          </span>
        ))}
      </span>
      <Button size="s" tone="quiet" aria-label={`番号 ${id} を写す`} onClick={() => void copy()}>
        写す
      </Button>
    </span>
  );
}
