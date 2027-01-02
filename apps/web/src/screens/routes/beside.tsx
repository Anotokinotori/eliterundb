// ルートのそばに出す、短い行（DK-0218）：直しかけ・入らなかった変更・消されていたこと・届いていないこと。板や札にせず、行程の上に、1行ずつ。
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react';
import { useDevice } from '../../app/device.tsx';
import { whenWord } from '../../frame/band-words.ts';
import type { BeatenRoute, LostDraft } from '../../routes/route-drafts.ts';
import { takeLost } from '../../routes/route-keeper.ts';
import { Button } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { nowhere } from '../../ui/hand-off.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import { bringBack } from './erase.ts';
import styles from './routes.module.css';

const FAIL = 'route.beside';

/** 1行：何か・いつ・右に操作。焦点を持ったまま消えたら、並びか、題に渡す：次の行の操作に渡すと、続けて押した Enter が、それに当たる。 */
export function Note({ children, acts }: { children: ReactNode; acts?: ReactNode }) {
  const self = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    const row = self.current;
    return () => {
      if (!row?.contains(document.activeElement)) return;
      const [notes, panel] = [row.closest<HTMLElement>('[data-notes]'), row.closest('section')];
      requestAnimationFrame(() => nowhere() && (notes?.isConnected ? notes : panel?.querySelector('h2'))?.focus({ preventScroll: true }));
    };
  }, []);
  return (
    <li ref={self} className={styles.note}>
      <p>{children}</p>
      {acts ? <div className={styles.acts}>{acts}</div> : null}
    </li>
  );
}
/** 行の並び。1つも無ければ、出さない。 */
export const Notes = ({ name, children }: { name: string; children: ReactNode }) => (
  <ul data-notes tabIndex={-1} aria-label={name} className={styles.notes}>
    {children}
  </ul>
);

/** 端末の保存を、読めない。 */
export const Unreadable = () => <Empty>ルートを読めませんでした。ページを読み込み直してください</Empty>;

const keyOf = ({ from, n }: LostDraft) => `${from}${n}`;
/**
 * 負けた分（DK-0213）。新しい1つだけを見せ、残りは、押すと出る。することは、直しかけに戻すだけ：取り消せない「捨てる」は、置かない（置いたままの行は、30日で消える）。
 * isAll：残りも出しているか。onAll：出す。持つのは、上（出したばかりの行を、続けて押させないため。`useCalm`）。
 */
export function LostNotes({ lost, isAll, onAll }: { lost: readonly LostDraft[]; isAll: boolean; onAll: () => void }) {
  const { records } = useDevice();
  /** 戻している行。書けたあとも、行が消えるまで、そのまま（もう1度押されて、2つ作らない）。 */
  const [doing, setDoing] = useState<string | null>(null);
  const isBusy = lost.some((one) => keyOf(one) === doing);
  const back = async (one: LostDraft) => {
    if (isBusy) return;
    clearFail(FAIL);
    setDoing(keyOf(one));
    try {
      await takeLost(records, one);
      announce('直しかけに戻しました');
    } catch {
      setDoing(null);
      notify({ tone: 'fail', key: FAIL, text: '戻せませんでした。もう一度、押してください。' });
    }
  };
  const [first, ...rest] = lost;
  if (!first) return null;
  return (
    <>
      {(isAll ? lost : [first]).map((one) => (
        <Note
          key={keyOf(one)}
          acts={
            <Button tone="ghost" size="s" aria-label={`入らなかった変更（${whenWord(one.at)}）を、直しかけに戻す`} pending={doing === keyOf(one)} onClick={() => void back(one)}>
              戻す
            </Button>
          }
        >
          <b>入らなかった変更</b> {whenWord(one.at)}
        </Note>
      ))}
      {rest.length > 0 && !isAll ? (
        <Note
          acts={
            <Button tone="ghost" size="s" aria-label="入らなかった変更を、全部見る" onClick={onAll}>
              見る
            </Button>
          }
        >
          ほかに {rest.length}つ
        </Note>
      ) : null}
    </>
  );
}

/** この端末で変えて、まだ送っていないうちに、ほかの端末で消されていたルート。一覧に、行が無いので、ここで言う。 */
export function Beaten({ route: { id, name, n } }: { route: BeatenRoute }) {
  const { records } = useDevice();
  return (
    <Note
      acts={
        <>
          <Button tone="ghost" size="s" aria-label={`「${name}」を元に戻す`} onClick={() => void bringBack(records, id, name)}>
            元に戻す
          </Button>
          <Close label={`「${name}」が消された知らせを閉じる`} n={n} />
        </>
      }
    >
      <b>{name}</b>は、ほかの端末で消してありました。元に戻すと、この端末で変えた分も戻ります。
    </Note>
  );
}

/** 知らせを閉じる。消えるのは、知らせだけ：中身は、アカウントの「戻す」に残る。 */
export function Close({ label, n }: { label: string; n: readonly number[] }) {
  const { records } = useDevice();
  const close = () => {
    clearFail(FAIL);
    void Promise.all(n.map((one) => records.discard('notices', one))).catch(() => notify({ tone: 'fail', key: FAIL, text: '閉じられませんでした。もう一度、押してください。' }));
  };
  return (
    <Button tone="ghost" size="s" aria-label={label} onClick={close}>
      閉じる
    </Button>
  );
}
