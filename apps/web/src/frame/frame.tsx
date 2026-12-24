import { type Crumb, crumbsOf, nameOf, PAGES } from '@eliterundb/domain';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useStatus } from '../app/context.tsx';
import { stoppedFeature } from '../app/stopped.ts';
import { stopped } from '../app/status.ts';
import { Screen, useArrival, useHere, useLooking } from '../navigation/here.ts';
import { placeOf } from '../navigation/site.tsx';
import { cx } from '../ui/cx.ts';
import { Modal } from '../ui/modal.tsx';
import { WORDS } from '../ui/words.ts';
import { AdminHead, HuntHead } from './areas.tsx';
import { Bands } from './bands.tsx';
import { Foot } from './foot.tsx';
import styles from './frame.module.css';
import { useHeadMove } from './head-move.ts';
import { Header } from './header.tsx';
import { ERASED, Erased, HALTED, Halted, Missing, MISSING, Waiting } from './says.tsx';
import { SiteMenu } from './site-menu.tsx';
import { Subheader } from './subheader.tsx';

const NONE: readonly Crumb[] = [];

/**
 * サイトの枠（DK-0138）。どの画面でも、この1つが残り、中身だけが替わる。
 * 枠の種類・組み方・題・どこの下かは、住所の表（packages/domain の pages.ts）から引く。
 */
export function Frame() {
  const here = useHere();
  const { halted, storage } = useStatus();
  const looking = useLooking();
  const main = useRef<HTMLElement>(null);
  const head = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  /** メニューを開いてから、別の場所に来たか（焦点は、来たときに置いてある。閉じたときに、動かさない）。 */
  const came = useRef(false);

  const row = here.page === null ? null : PAGES[here.page];
  const halt = stopped(halted, { open: row?.open ?? false, admin: row?.frame === 'admin' });
  // ほかのタブで、この端末のデータを消した。前の中身（個人のデータ）は、画面にも残さない。
  const erased = storage === 'deleted';
  const kind = halt ? 'none' : (row?.frame ?? 'public');
  const layout = halt || erased ? 'page' : (row?.layout ?? 'page');
  const crumbs = here.page === null ? NONE : crumbsOf(here.page, here.id);
  const trail = crumbs.map((crumb) => crumb.page);
  const plain = halt ? HALTED : erased ? ERASED : here.page !== null ? nameOf(here.page, here.id) : looking ? WORDS.loading : MISSING;
  const title = useArrival(main, plain, () => {
    came.current = true;
    setMenu(false);
  });
  const site = kind === 'public' || kind === 'hunt';
  const out = useHeadMove(head, { scrolls: layout !== 'work', shown: site, place: placeOf(here) });
  useEffect(() => {
    if (erased) main.current?.focus({ preventScroll: true }); // 中身の全部が替わった
  }, [erased]);

  return (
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
      {site ? (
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
      {site && !row?.bare ? <Subheader here={here} crumbs={crumbs} lost={plain} /> : null}
      <main ref={main} id="main" tabIndex={-1} aria-label={title} className={cx(styles.main, layout === 'page' && styles.page)}>
        {kind === 'hunt' && !erased ? <HuntHead title={title} trail={trail} covered={layout !== 'page'} /> : null}
        {halt ? <Halted /> : erased ? <Erased /> : here.page !== null ? <Screen /> : looking ? <Waiting /> : <Missing />}
      </main>
      {kind === 'admin' || layout === 'work' ? null : <Foot />}
      {site ? <SiteMenu open={menu} onClose={() => setMenu(false)} trail={trail} focusAfter={() => !came.current && menuButton.current} /> : null}
      <Stopped />
    </div>
  );
}

/** 止めている機能を、使おうとした（MOD-DEC-0014）。 */
function Stopped() {
  const name = useSyncExternalStore(stoppedFeature.subscribe, stoppedFeature.shown);
  return (
    <Modal open={name !== null} onClose={stoppedFeature.close} title={`${name ?? ''}はメンテナンス中です`}>
      ほかの機能は、ふだんどおり使えます。
    </Modal>
  );
}
