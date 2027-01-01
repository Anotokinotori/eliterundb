// ルートのそばに出す、短い行（DK-0215）：直しかけ・入らなかった変更・届いていないこと。板や札にせず、行程の上に、1行ずつ。
import { type ReactNode, useRef, useState } from 'react';
import { useDevice } from '../../app/device.tsx';
import { whenWord } from '../../frame/band-words.ts';
import type { LostDraft } from '../../routes/route-drafts.ts';
import { takeLost } from '../../routes/route-keeper.ts';
import { Button } from '../../ui/button.tsx';
import { Empty } from '../../ui/empty.tsx';
import { useOneByOne } from '../../ui/fresh.ts';
import { useHandOff } from '../../ui/hand-off.ts';
import { announce, clearFail, notify } from '../../ui/notice-list.ts';
import styles from './routes.module.css';

const FAIL = 'route.beside';

/** 1行：何か・いつ・右に操作。 */
export function Note({ children, acts }: { children: ReactNode; acts?: ReactNode }) {
  const self = useRef<HTMLLIElement>(null);
  useHandOff(self, '[data-notes]');
  return (
    <li ref={self} className={styles.note}>
      <p>{children}</p>
      {acts ? <div className={styles.acts}>{acts}</div> : null}
    </li>
  );
}
/** 行の並び。1つも無ければ、出さない。 */
export const Notes = ({ children }: { children: ReactNode }) => (
  <ul data-notes tabIndex={-1} aria-label="このルートのこと" className={styles.notes}>
    {children}
  </ul>
);

/** 端末の保存を、読めない。 */
export const Unreadable = () => <Empty>ルートを読めませんでした。ページを読み込み直してください</Empty>;

/** 負けた分（DK-0213）。新しい1つだけを見せ、残りは、押すと出る。 */
export function LostNotes({ lost }: { lost: readonly LostDraft[] }) {
  const { records } = useDevice();
  const [isAll, setAll] = useState(false);
  const [doing, setDoing] = useState<string | null>(null);
  const once = useOneByOne();
  const act = (key: string, say: string, fail: string, work: () => Promise<unknown>) => () => {
    clearFail(FAIL);
    void once(async () => {
      setDoing(key);
      const isDone = await work().then(
        () => true,
        () => false,
      );
      setDoing(null);
      if (isDone) announce(say);
      else notify({ tone: 'fail', key: FAIL, text: `${fail}ませんでした。もう一度、押してください。` });
      return isDone;
    });
  };
  const [first, ...rest] = lost;
  if (!first) return null;
  return (
    <>
      {(isAll ? lost : [first]).map((one) => {
        const [key, when] = [`${one.from}${one.n}`, whenWord(one.at)];
        return (
          <Note
            key={key}
            acts={
              <>
                <Button tone="ghost" size="s" aria-label={`入らなかった変更（${when}）を、直しかけに戻す`} pending={doing === `戻す${key}`} onClick={act(`戻す${key}`, '直しかけに戻しました', '戻せ', () => takeLost(records, one))}>
                  戻す
                </Button>
                <Button tone="ghost" size="s" aria-label={`入らなかった変更（${when}）を捨てる`} pending={doing === `捨てる${key}`} onClick={act(`捨てる${key}`, '捨てました', '捨てられ', () => records.discard(one.from, one.n))}>
                  捨てる
                </Button>
              </>
            }
          >
            <b>入らなかった変更</b> {when}
          </Note>
        );
      })}
      {rest.length > 0 && !isAll ? (
        <Note
          acts={
            <Button tone="ghost" size="s" aria-label="入らなかった変更を、全部見る" onClick={() => setAll(true)}>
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
