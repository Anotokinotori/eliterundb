import { type Crumb, crumbsOf, nameOf, PAGES, type Sheet } from '@eliterundb/domain';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useStatus } from '../app/context.tsx';
import { stoppedFeature } from '../app/stopped.ts';
import { stopped } from '../app/status.ts';
import { type Came, Screen, useArrival, useCame, useHere, useLooking, useSite, useTopTitle } from '../navigation/here.ts';
import { placeOf } from '../navigation/site.tsx';
import { Leaving } from '../navigation/unsaved.tsx';
import { cx } from '../ui/cx.ts';
import { OnTop } from '../ui/layers.tsx';
import { Modal } from '../ui/modal.tsx';
import { motionOf } from '../ui/motion.ts';
import { WORDS } from '../ui/words.ts';
import { AdminHead, HuntHead } from './areas.tsx';
import { Bands } from './bands.tsx';
import { Dock, DockSlot } from './dock.tsx';
import { Foot } from './foot.tsx';
import styles from './frame.module.css';
import { useHeadMove } from './head-move.ts';
import { Header } from './header.tsx';
import { ERASED, Erased, HALTED, Halted, Missing, MISSING, Waiting } from './says.tsx';
import { Sheets } from './sheets.tsx';
import { SiteMenu } from './site-menu.tsx';
import { useSteady } from './steady.ts';
import { Subheader } from './subheader.tsx';

const NONE: readonly Crumb[] = [];
const NO_SHEETS: readonly Sheet[] = [];
const NO_NAMES: ReadonlyMap<string, string> = new Map();

/**
 * 着いた画面を、短く出す（UI-DEC-0098。DK-0153）。枠と領域の頭は動かさない。濃さだけを替えるので、押せる所も、戻す位置も、はじめから終わりの形。
 * 戻ったときは、動かさない（見ていた所を、そのまま見せる）。
 */
function comeIn(body: HTMLElement, came: Came): Animation | null {
  if (came === 'open' || came === 'back') return null;
  const { ease, exit, move } = motionOf(body);
  return body.animate({ opacity: [0, 1] }, { duration: (came === 'within' ? exit : move) * 1000, easing: ease });
}

/**
 * サイトの枠（DK-0140）。どの画面でも、この1つが残り、中身だけが替わる。
 * 枠の種類・組み方・題・どこの下かは、住所の表（packages/domain の pages.ts）から引く。
 */
export function Frame() {
  const site = useSite();
  const here = useHere();
  const { halted, storage } = useStatus();
  const looking = useLooking();
  const main = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const how = useCame();
  /** 着いたときの動き。続けて移ったら、前の動きは、残さない。 */
  const coming = useRef<Animation>(null);
  const head = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  /** メニューを開いてから、別の場所に来たか（焦点は、来たときに置いてある。閉じたときに、動かさない）。 */
  const came = useRef(false);

  const row = here.page === null ? null : PAGES[here.page];
  const halt = stopped(halted, { open: row?.open ?? false, admin: row?.frame === 'admin' });
  // ほかのタブで、この端末のデータを消した。前の中身（個人のデータ）は、画面にも残さない。
  const erased = storage === 'deleted';
  const [closed, setClosed] = useState(false);
  if (erased && !closed) {
    setClosed(true);
    setMenu(false);
  }
  const kind = halt ? 'none' : (row?.frame ?? 'public');
  const layout = halt || erased ? 'page' : (row?.layout ?? 'page');
  const crumbs = here.page === null ? NONE : crumbsOf(here.page, here.id);
  const trail = crumbs.map((crumb) => crumb.page);
  const plain = halt ? HALTED : erased ? ERASED : here.page !== null ? nameOf(here.page, here.id) : looking ? WORDS.loading : MISSING;
  // 中身を外しているあいだは、重ねた入れ物も出さない（住所は、替えない。また出せるようになったら、また出る）。
  const sheets = halt || erased ? NO_SHEETS : here.sheets;
  const title = useArrival(main, plain, useTopTitle(sheets), () => {
    came.current = true;
    setMenu(false);
    coming.current?.cancel();
    coming.current = body.current && comeIn(body.current, how);
  });
  useSteady();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const headed = kind === 'public' || kind === 'hunt';
  const out = useHeadMove(head, { scrolls: layout !== 'work', shown: headed, place: placeOf(here) });
  useEffect(() => {
    if (!erased) return;
    // 中身の全部が替わった。開いている物は、どれも閉じて（総合メニューと、重ねた入れ物は、上で外れる）、焦点を、後ろに置き残さない。
    came.current = true;
    stoppedFeature.close();
    main.current?.focus({ preventScroll: true });
  }, [erased]);

  return (
    <OnTop windows={WINDOWS}>
      <div className={cx(styles.site, layout === 'work' && styles.fits)} data-frame={kind} data-layout={layout}>
        <a
          href="#main"
          className={styles.skip}
          onClick={(event) => {
            event.preventDefault(); // 履歴を足さない
            main.current?.focus();
          }}
        >
          本文へ
        </a>
        <Bands />
        {headed ? (
          <Header
            head={head}
            out={out}
            trail={trail}
            menuOpen={menu}
            menuButton={menuButton}
            onMenu={() => {
              came.current = false;
              setMenu(true);
            }}
          />
        ) : null}
        {kind === 'admin' ? <AdminHead trail={trail} /> : null}
        {headed && !row?.bare ? <Subheader here={here} crumbs={crumbs} lost={plain} names={erased ? NO_NAMES : site.names} /> : null}
        <main ref={main} id="main" tabIndex={-1} aria-label={title} className={styles.main}>
          {kind === 'hunt' && !erased ? <HuntHead title={title} trail={trail} covered={layout !== 'page'} answers={how === 'called'} /> : null}
          <div ref={body} className={cx(styles.body, layout === 'page' && styles.lane)}>
            <DockSlot value={slot}>{halt ? <Halted /> : erased ? <Erased /> : here.page !== null ? <Screen /> : looking ? <Waiting /> : <Missing />}</DockSlot>
          </div>
        </main>
        <Dock ai={headed && !trail.includes('ai')} slot={setSlot} />
        {kind === 'admin' || layout === 'work' ? null : <Foot />}
        {headed ? <SiteMenu open={menu} onClose={() => setMenu(false)} trail={trail} focusAfter={() => !came.current && menuButton.current} /> : null}
        <Sheets sheets={sheets} />
      </div>
    </OnTop>
  );
}

/** 枠が、いちばん上に出す窓。 */
const WINDOWS = (
  <>
    <Stopped />
    <Leaving />
  </>
);

/** 止めている機能を、使おうとした（MOD-DEC-0014）。 */
function Stopped() {
  const name = useSyncExternalStore(stoppedFeature.subscribe, stoppedFeature.shown);
  return (
    <Modal open={name !== null} onClose={stoppedFeature.close} title={`${name ?? ''}はメンテナンス中です`}>
      ほかの機能は、ふだんどおり使えます。
    </Modal>
  );
}
