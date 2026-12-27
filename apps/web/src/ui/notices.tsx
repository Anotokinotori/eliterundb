import { type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { Button } from './button.tsx';
import { cx } from './cx.ts';
import { IconButton } from './icon-button.tsx';
import { AlertIcon, CheckIcon, CloseIcon } from './icons.tsx';
import { isComposing } from './keys.ts';
import styles from './notice.module.css';
import { lasts, notices, type Shown, visible } from './notice-list.ts';
import { watchSize } from './size.ts';
import { WORDS } from './words.ts';

const never = () => () => {};
/** 消え始めていない知らせ。キーで移る先は、この中だけ。 */
const STAYING = '[data-notice]:not([data-leaving])';
const onVisibility = (tell: () => void) => {
  document.addEventListener('visibilitychange', tell);
  return () => document.removeEventListener('visibilitychange', tell);
};

/**
 * 出て消える知らせの置き場（DK-0107）。UiProvider が、1つだけ置く。出すのは notify()。
 * - 画面の外（body の直下）に、いつも置いておく。aria-live の付いた物は、入れ物を開いても、読み上げから外れない（あとから足すと、外れる）。
 * - 押しても、焦点を動かさない。開いている入れ物・吹き出しは、開いたまま、続きから使える。
 */
export function Notices() {
  const here = useSyncExternalStore(never, () => true, () => false); // 画面が無い所（試験の書き出し）では、何も出さない
  const list = useSyncExternalStore(notices.subscribe, notices.list, notices.list);
  const said = useSyncExternalStore(notices.subscribe, notices.said, notices.said);
  const region = useRef<HTMLElement>(null);
  /** 知らせに移る前に、焦点があった所。 */
  const from = useRef<Element | null>(null);
  const byKey = useRef(false);

  useEffect(() => {
    const inside = (at: EventTarget | null): at is Element => at instanceof Element && region.current?.contains(at) === true;
    // 借りた部品は、document で押したことを受けて、吹き出しを閉じる。その前に、window で止める（DK-0088）。click は止めない。
    const press = (event: Event) => {
      if (!inside(event.target)) return;
      event.stopPropagation();
      if (event.type === 'mousedown') event.preventDefault();
    };
    const key = (event: KeyboardEvent) => {
      if (isComposing(event)) return; // Mac の日本語入力では、変換の途中の F6 は、ひらがなに直すキー
      const within = inside(event.target);
      if (event.key === 'F6' && !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey) {
        const newest = [...(region.current?.querySelectorAll<HTMLElement>(`${STAYING}:has(button)`) ?? [])].at(-1);
        if (!newest) return;
        if (within) {
          if (!giveBack(from)) (document.activeElement as HTMLElement).blur();
        } else {
          moveTo(newest.querySelector('button'));
          byKey.current = true;
        }
      } else if (event.key === 'Escape' && within) {
        // 閉じるのは、焦点のある知らせだけ。下の入れ物には、届けない。
        [...(event.target.closest('[data-notice]')?.querySelectorAll('button') ?? [])].at(-1)?.click();
      } else if (event.key === 'Tab' && !event.ctrlKey && within && byKey.current) {
        // F6 で来たときは、端の先で、来た所へ戻る。入れ物が開いていても、後ろの画面へ出ない。
        const all: Element[] = [...(region.current?.querySelectorAll(`${STAYING} button`) ?? [])];
        const next = all[all.indexOf(event.target) + (event.shiftKey ? -1 : 1)];
        if (next instanceof HTMLElement) moveTo(next);
        else if (!giveBack(from)) return; // 戻る所が無ければ、ブラウザの順番のまま、外へ出る
      } else return;
      event.preventDefault();
      event.stopPropagation();
    };
    const types = ['pointerdown', 'mousedown', 'touchstart'];
    for (const type of types) window.addEventListener(type, press, true);
    window.addEventListener('keydown', key, true);
    return () => {
      for (const type of types) window.removeEventListener(type, press, true);
      window.removeEventListener('keydown', key, true);
    };
  }, []);

  // いちばん下の知らせが、画面の下で欠けるか。欠けるあいだだけ、並びを流せるようにする（notice.module.css）。
  useLayoutEffect(() => {
    const el = region.current;
    if (!el) return;
    const plates = [...el.querySelectorAll<HTMLElement>('[data-notice]')];
    return watchSize([el, ...plates], () => {
      const last = plates.at(-1);
      const full = last !== undefined && last.offsetTop + last.offsetHeight > el.clientHeight;
      const was = el.hasAttribute('data-full');
      el.toggleAttribute('data-full', full);
      if (!full) el.scrollTop = 0; // 流したまま入り切ると、下の余白の分だけ、上の枠に重なって残る
      else if (!was && el.contains(document.activeElement)) show(document.activeElement); // 測る前に、キーで移っていた
    });
  }, [here, list]);

  if (!here) return null;
  return createPortal(
    <section
      ref={region}
      aria-label={WORDS.notices}
      aria-live="polite"
      aria-relevant="additions"
      className={styles.region}
      onFocus={(event) => {
        if (event.currentTarget.contains(event.relatedTarget)) return;
        from.current = event.relatedTarget;
        byKey.current = false;
      }}
    >
      {visible(list).map((item) => (
        <Plate key={item.id} item={item} from={from} />
      ))}
      {said.map((one) => (
        <p key={one.id} className="sr-only">
          {one.text}
        </p>
      ))}
    </section>,
    document.body,
  );
}

/** 知らせのボタンに移る。画面は動かさず、知らせの並びだけを、見える所まで流す（低い画面）。 */
function moveTo(button: HTMLElement | null) {
  button?.focus({ preventScroll: true });
  show(button);
}

/** 知らせの並びを、ボタンが、焦点の輪まで見える所へ流す。輪の分の余白は、欠けるあいだだけ付く（notice.module.css）。 */
const show = (button: Element | null) => button?.scrollIntoView({ block: 'nearest' });

/** 知らせに移る前の所へ、焦点を戻す。そこがもう無ければ、いちばん上の入れ物へ。戻せたかを返す（移る前に、どこにも焦点が無かったときは、戻せない）。 */
function giveBack(from: RefObject<Element | null>): boolean {
  for (const at of [from.current, [...document.querySelectorAll('[role=dialog]')].at(-1)]) {
    if (!(at instanceof HTMLElement) || !at.isConnected) continue;
    at.focus({ preventScroll: true });
    if (document.activeElement === at) return true;
  }
  return false;
}

function Plate({ item, from }: { item: Shown; from: RefObject<Element | null> }) {
  const self = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const [focused, setFocused] = useState(false);
  const away = useSyncExternalStore(onVisibility, () => document.visibilityState === 'hidden', () => false);
  const { id, text, action, tone = 'done', leaving = false } = item;
  const fail = tone === 'fail';
  const kept = (over || focused) && !leaving;

  // 読む時間。指しているあいだ・焦点があるあいだ・別のタブを見ているあいだは、止める。
  const left = useRef(lasts(item));
  const stopped = fail || kept || away || leaving;
  useEffect(() => {
    if (stopped) return;
    const start = performance.now();
    const timer = setTimeout(() => notices.leave(id), left.current);
    return () => {
      clearTimeout(timer);
      left.current = Math.max(left.current - (performance.now() - start), 2000);
    };
  }, [stopped, id]);
  useEffect(() => notices.hold(id, kept), [id, kept]);

  // 消え終わってから外す。動きを減らす設定では、動きが無いので、すぐ外れる。
  useEffect(() => {
    if (!leaving) return;
    let gone = false;
    void Promise.allSettled((self.current?.getAnimations() ?? []).map((a) => a.finished)).then(() => {
      if (!gone) notices.drop(id);
    });
    return () => {
      gone = true;
    };
  }, [leaving, id]);

  // 新しい知らせに入れ替わって、焦点ごと消えるとき。
  useLayoutEffect(() => {
    const plate = self.current;
    return () => {
      if (plate?.contains(document.activeElement)) giveBack(from);
    };
  }, [from]);

  /** 消え始めたら、もう受けない（続けて押されても、することは1回だけ）。することより先に、消え始める（することが、すぐにまた失敗して、同じ知らせを出しても、消えるほうと取り違えない）。 */
  const close = (then?: () => void) => {
    if (!notices.leave(id)) return;
    if (self.current?.contains(document.activeElement)) giveBack(from);
    then?.();
  };
  return (
    <div
      ref={self}
      data-notice={tone}
      data-leaving={leaving || undefined}
      className={cx(styles.plate, styles.float, fail && styles.strong)}
      onPointerEnter={(event) => setOver(event.pointerType === 'mouse')}
      onPointerLeave={() => setOver(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => setFocused(event.currentTarget.contains(event.relatedTarget))}
    >
      <span className={styles.mark}>{fail ? <AlertIcon /> : <CheckIcon />}</span>
      <div className={styles.main}>
        <p className={styles.text}>{text}</p>
        {action || fail ? (
          <div className={styles.acts}>
            {action ? (
              <Button size="s" onClick={() => close(action.onClick)}>
                {action.label}
              </Button>
            ) : null}
            <IconButton label={WORDS.close} icon={CloseIcon} onClick={() => close()} />
            <span className="sr-only">{WORDS.noticeKey}</span>
          </div>
        ) : null}
      </div>
    </div>
  );
}
