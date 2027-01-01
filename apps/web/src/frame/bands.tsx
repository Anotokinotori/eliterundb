// 枠のいちばん上の帯（DK-0168）。大事な順に：事故の知らせ → 混んでいる → 端末の保存が使えない → 終了の予告 → 新しい版。
//
// - 流れの中（ヘッダーの上）に置く。増えても減っても、送って読んでいる所は動かさない（useLead）。
// - いちばん上の1つだけを、全部見せる。ほかは、1行にまとめ、押すと出す（広い画面で2つなら、そのまま並べる）。事故の知らせは、まとめない。
import { type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { useEntrance, useMade, useStatus } from '../app/context.tsx';
import { isOutside } from '../app/entrance.ts';
import { deviceMemory } from '../app/memory.ts';
import type { Status } from '../app/status.ts';
import { useNewer } from '../navigation/here.ts';
import { setLead } from '../navigation/lead.ts';
import { Button } from '../ui/button.tsx';
import { Callout } from '../ui/callout.tsx';
import { cx } from '../ui/cx.ts';
import { OpenBelowIcon } from '../ui/icons.tsx';
import { useWiderThan } from '../ui/media.ts';
import { announce, notify } from '../ui/notice-list.ts';
import { backWord, stoppedWords, whenWord } from './band-words.ts';
import styles from './bands.module.css';

const reload = () => location.reload();
const Reload = () => (
  <Button size="s" onClick={reload}>
    読み込み直す
  </Button>
);

/** 端末の保存が使えないときの文。書いている途中の字を残すため、中身は、そのまま。消したとき（deleted）だけは、中身を外して、そこで知らせる（Erased）。 */
const STORAGE: Record<Exclude<Status['storage'], 'deleted' | null>, string> = {
  upgraded: 'サイトが新しくなりました。このタブで書いたことは、もう保存されません。',
  newer: 'サイトが新しくなりました。このタブで書いたことは、もう保存されません。',
  closed: 'この端末にデータを保存できません。ブラウザの設定か、空き容量を確かめてください。',
};
const storageOf = ({ storage }: Status) => (storage === 'deleted' || storage === null ? null : STORAGE[storage]);
const noticeOf = ({ notices }: Status, kind: Status['notices'][number]['kind']) => notices.find((notice) => notice.kind === kind);

/** 帯のうち、あとから起きたことを、送って読んでいる人と、読み上げで使う人にも伝える。枠が、1度だけ呼ぶ。 */
export function useBandVoice() {
  const status = useStatus();
  // サイトの全部を止めているあいだは、下げておく（止めている画面は、タブを開いたままにと言う）。
  const storage = status.halted ? null : storageOf(status);
  useEffect(() => {
    if (storage) return notify({ tone: 'fail', key: 'storage', text: storage, action: { label: '読み込み直す', onClick: reload } });
  }, [storage]);
  // 事故の知らせは、はじめの答えのあとに出たものだけを、読み上げる。
  const accident = noticeOf(status, 'accident')?.text ?? '';
  const waiting = status.stops === 'asking';
  const told = useRef<string | null>(null);
  useEffect(() => {
    if (waiting) return;
    const known = told.current;
    told.current = accident;
    if (known !== null && accident && accident !== known) announce(accident);
  }, [waiting, accident]);
}

/** 帯の高さを、位置を数える所（lead.ts）に伝え、送って読んでいる人の画面を、動かさない（自分で合わせるブラウザと、合わせないブラウザがある）。 */
function useLead(self: RefObject<HTMLDivElement | null>) {
  useLayoutEffect(() => {
    const el = self.current;
    if (!el) return;
    setLead(() => el.offsetHeight);
    /** 数え終わった高さと、そのときの送り。 */
    let known = 0;
    let y = window.scrollY;
    // 高さが替わったことを、まだ数えていないうちに来た分は、ブラウザが合わせた分かもしれない。覚えると、下で、2度合わせる。
    const scrolled = () => {
      if (el.offsetHeight === known) y = window.scrollY;
    };
    const { style } = document.documentElement;
    let turn = 0;
    const fit = (next: number) => {
      const grown = next - known;
      if (grown === 0) return;
      cancelAnimationFrame(turn);
      turn = requestAnimationFrame(() => style.setProperty('--lead', `${next}px`));
      // 帯そのものが見えていたなら、押し下げるほかない。もう動いていれば（ブラウザが合わせた・戻って、前の位置に送った）、足さない。
      if (y > known && Math.abs(window.scrollY - y) * 2 < Math.abs(grown)) window.scrollBy(0, grown);
      known = next;
      y = window.scrollY;
    };
    // 規格外：大きさは、渡された物を使う（steady.ts と同じ。ここで測りに行くと、束の CSS を待っている WebKit が、注意を出す）。
    const watch = new ResizeObserver(([size]) => fit(Math.round(size?.borderBoxSize[0]?.blockSize ?? 0)));
    watch.observe(el);
    window.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(turn);
      window.removeEventListener('scroll', scrolled);
      setLead(() => 0);
      style.removeProperty('--lead');
    };
  }, [self]);
}

type Band = {
  key: string;
  /** まとめた行に書く、短い名前。 */
  short: string;
  node: ReactNode;
};
/** 終了の予告を、たたんだ印（その文の時刻）。文が替わったら、また全部出す。 */
const CLOSING = 'erd:closing';
/** 帯は、枠と、覆い（Cover）の中の2か所に出るので、たたんだ印は、枠が1つ持って、両方に渡す。 */
export const useFold = () => useState(() => deviceMemory.get(CLOSING));
type Fold = { fold: ReturnType<typeof useFold> };

/** 帯。流れの中に、いつも置いておく（無ければ、高さ 0）。 */
export function Bands({ fold }: Fold) {
  const self = useRef<HTMLDivElement>(null);
  useLead(self);
  return (
    <div ref={self}>
      <BandList fold={fold} />
    </div>
  );
}

/** 事故の知らせと、終了の予告の帯。管理の画面が、出す前の見本にも使う。 */
export const AccidentBand = ({ text, at }: { text: string; at: number }) => <Callout tone="fix" title={text}>{`${whenWord(at)} の知らせ`}</Callout>;
const CLOSING_TITLE = '終了のお知らせ';
export const ClosingBand = ({ text, onFold }: { text: string; onFold: (() => void) | null }) => (
  <Callout
    title={CLOSING_TITLE}
    action={
      onFold === null ? null : (
        <Button tone="ghost" size="s" onClick={onFold}>
          たたむ
        </Button>
      )
    }
  >
    {text}
  </Callout>
);

export function BandList({ fold: [put, setPut] }: Fold) {
  const status = useStatus();
  const { busy, halted } = status;
  const outside = isOutside(useEntrance().door);
  const made = useMade();
  const newer = useNewer();
  const wide = useWiderThan('md');
  const id = useId();
  const [open, setOpen] = useState(false);
  // ［たたむ］は、押すと消える。焦点は、たたんだ先の、まとめた行へ（ほかの物へ移ると、続けて押したときに、それが動く）。
  const row = useRef<HTMLButtonElement>(null);
  const folded = useRef(false);
  useLayoutEffect(() => {
    if (folded.current) row.current?.focus({ preventScroll: true });
    folded.current = false;
  }, [put]);

  const bands: Band[] = [];
  const accident = noticeOf(status, 'accident');
  if (accident) bands.push({ key: 'accident', short: '', node: <AccidentBand {...accident} /> });
  // サイトの全部を止めているあいだは、画面がそう言っている。使える物・読み込み直すことは、言わない。
  const storage = halted ? null : storageOf(status);
  const parts = busy && !halted ? stoppedWords(busy.parts, made) : '';
  if (busy && parts) {
    const title = 'アクセスが集中しています';
    bands.push({
      key: 'busy',
      short: title,
      node: (
        <Callout tone="fix" title={title}>
          <dl className={styles.split}>
            <div>
              <dt>止まっている</dt>
              <dd>
                {parts}（{backWord(busy, busy.at)}に戻ります）
              </dd>
            </div>
            {outside ? null : (
              <div>
                <dt>いまも使える</dt>
                <dd>この端末のデータ{made('app') ? '・計測（PCのアプリ）' : ''}</dd>
              </div>
            )}
          </dl>
        </Callout>
      ),
    });
  }
  if (storage) bands.push({ key: 'storage', short: 'このタブでは保存できません', node: <Callout tone="fix" title={storage} action={<Reload />} /> });
  const closing = noticeOf(status, 'closing');
  const away = closing !== undefined && put === String(closing.at);
  if (closing) {
    const fold = () => {
      folded.current = true;
      deviceMemory.set(CLOSING, String(closing.at));
      setPut(String(closing.at));
    };
    bands.push({ key: 'closing', short: CLOSING_TITLE, node: <ClosingBand text={closing.text} onFold={away ? null : fold} /> });
  }
  if (newer && !status.storage && !halted) bands.push({ key: 'newer', short: 'サイトが新しくなりました', node: <Callout title="サイトが新しくなりました" action={<Reload />} /> });
  if (bands.length === 0) return null;

  const loud = bands.filter(({ key }) => key !== 'closing' || !away);
  const whole = loud.slice(0, wide && loud.length === 2 ? 2 : 1);
  const rest = bands.filter((band) => !whole.includes(band));
  return (
    <div className={styles.bands}>
      {whole.map(({ key, node }) => (
        <div key={key} data-band={key}>
          {node}
        </div>
      ))}
      {rest.length ? (
        <>
          <button ref={row} type="button" className={styles.rest} aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <span>{rest.map(({ short }) => short).join('・')}</span>
            <OpenBelowIcon size="s" className={cx(styles.arrow, open && styles.up)} />
          </button>
          <div id={id} hidden={!open} className={styles.inner}>
            {rest.map(({ key, node }) => (
              <div key={key} data-band={key}>
                {node}
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}
