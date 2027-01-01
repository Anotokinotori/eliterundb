import { addressOf, type Crumb, crumbsOf, nameOf, PAGES, type Sheet } from '@eliterundb/domain';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useEntrance, useFirstMove, useMade, usePageFeatures, useSession, useStatus } from '../app/context.tsx';
import { Advice } from '../app/device.tsx';
import { ENTRY, freeToRead, isChief, isDesk, isOutside } from '../app/entrance.ts';
import { ERASED } from '../app/erase.ts';
import { gate, tellShut } from '../app/gate.ts';
import { stopped } from '../app/status.ts';
import { type Came, Screen, useArrival, useCame, useHere, useLooking, useSite, useTopTitle } from '../navigation/here.ts';
import { leaving } from '../navigation/leaving.ts';
import { backOf, Unreached } from '../navigation/site.tsx';
import { Leaving } from '../navigation/unsaved.tsx';
import { Cover } from '../ui/cover.tsx';
import { cx } from '../ui/cx.ts';
import { restSoon, topBox } from '../ui/hand-off.ts';
import { OnTop } from '../ui/layers.tsx';
import { motionOf } from '../ui/motion.ts';
import { WORDS } from '../ui/words.ts';
import { HuntHead } from './areas.tsx';
import { BandList, Bands, useBandVoice, useFold } from './bands.tsx';
import { DeskHead } from './desk-head.tsx';
import { Dock, DockSlot } from './dock.tsx';
import { Entry } from './entry.tsx';
import { Foot } from './foot.tsx';
import styles from './frame.module.css';
import { GateWindow } from './gate.tsx';
import { Halted } from './halted.tsx';
import { useHeadMove } from './head-move.ts';
import { Header } from './header.tsx';
import { Erased, Failed, HALTED, Missing, MISSING, UNREAD, Waiting } from './says.tsx';
import { Sheets } from './sheets.tsx';
import { SiteMenu, useMenuFirst } from './site-menu.tsx';
import { useSteady } from './steady.ts';
import { Subheader } from './subheader.tsx';

const NONE: readonly Crumb[] = [];
const NO_SHEETS: readonly Sheet[] = [];
const NO_NAMES: ReadonlyMap<string, string> = new Map();
/** だれかが、届かなくて、分からない。 */
const UNKNOWN = new Unreached();

/**
 * 着いた画面を、短く出す（UI-DEC-0098。DK-0156）。枠と領域の頭は動かさない。濃さだけを替えるので、押せる所も、戻す位置も、はじめから終わりの形。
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
 *
 * 止めているあいだ（DK-0168）：まだ中身を出していない画面は、出さない（全部なら、枠ごと替える。その画面の機能だけなら、窓で知らせて、前へ戻す）。
 * もう使っている画面は、外さない（全部なら、上から覆う。機能だけなら、そのまま。使おうとした所が、断られて知らせる）。
 *
 * 入室していないあいだ（DK-0172）：どの住所でも、入口だけを、枠なしで出す（住所は、替えない）。使っている途中で外れたら（ログインが切れた・
 * 許可が取り消された）、止めたときと同じに、上から覆う。
 *
 * 管理者の画面（DK-0203）：管理者には、入室の前でも・サイトを止めていても、出す。ほかの人には、住所の表に無い道と、同じに見せる。
 * 使っている途中で、管理者でなくなったら（ログインが切れた・別の人に替わった）、覆わずに、外す：人の名前と番号が、出ている。
 */
export function Frame() {
  const site = useSite();
  const here = useHere();
  const { halted, storage, stops, features, before, session } = useStatus();
  const { door } = useEntrance();
  const pageFeatures = usePageFeatures();
  const made = useMade();
  const { askSession } = useSession();
  const looking = useLooking();
  const main = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const how = useCame();
  /** 着いたときの動き。続けて移ったら、前の動きは、残さない。 */
  const coming = useRef<Animation>(null);
  const head = useRef<HTMLElement>(null);
  const [menu, setMenu] = useState(false);
  const menuFirst = useMenuFirst();
  const menuButton = useRef<HTMLButtonElement>(null);
  /** メニューを開いてから、別の場所に来たか（焦点は、来たときに置いてある。閉じたときに、動かさない）。 */
  const came = useRef(false);

  /** 管理者の住所。 */
  const desk = isDesk(here.page);
  /** ログインの答えを待っていて、見せてよい人かが、まだ分からない。far：届かなくて、分からない。 */
  const knock = desk && session.state === 'asking';
  const far = desk && session.state === 'unknown';
  /** 出す画面。管理者の画面を見せてよい人でなければ、無い道として扱う。まだ作っていない画面も。 */
  const page = desk && !(isChief(session) && here.page !== null && made(here.page)) ? null : here.page;
  /** 枠の中の物に渡す所：出す画面と、そろえる（「戻る」とパンくずも、無い道と同じに）。 */
  const seen = page === here.page ? here : { ...here, page, id: null };
  /** 管理者が、管理者の画面にいる。 */
  const chief = desk && page !== null;
  const row = page === null ? null : PAGES[page];
  const halt = !knock && stopped(halted, page);
  const mine = page === null ? undefined : pageFeatures[page];
  const off = mine !== undefined && features.includes(mine.feature);
  /** 止めているかを、まだ聞けていない。前に開いたとき止まっていた画面と、機能1つの画面は、答えを待つ（見せてから、替えない）。 */
  const guess = stops === 'asking' && stopped(before, page);
  const wait = guess || knock || (stops === 'asking' && mine !== undefined);
  /** いま中身を出している場所。無ければ、null。 */
  const [lit, setLit] = useState<string | null>(null);
  const place = site.placeOf(here);
  /** 中を見せない。入口の住所では、いつも。 */
  const barred = page === ENTRY || (!freeToRead(page) && !chief && door !== 'inside' && !halt);
  const left = session.state === 'out' && session.left === true;
  const used = lit === place && !(barred && left) && (chief || !desk); // 自分でログアウトしたなら、使っていた画面を、残さない
  const next = used || !(halt || off || wait || barred) ? place : null;
  if (lit !== next) setLit(next);
  const covered = (halt || barred) && used;
  const blank = halt && !used;
  const held = wait && !halt && !used && (guess || !barred);
  /** 入口を見せる。前に入れた人の答えを待つあいだは、中の枠だけを、先に出す。 */
  const atDoor = barred && !used && !held && door !== 'soon' && door !== 'inside';
  const soon = barred && !used && !held && !atDoor;
  const shut = off && !halt && !used && !barred;
  /** 入室していない人に見せる枠。覆っているあいだは、下の枠を、そのまま残す。 */
  const outside = !covered && isOutside(door);
  // 入れる人が、入口の住所を開いた。
  const past = page === ENTRY && door === 'inside';
  useEffect(() => {
    if (past) site.go(addressOf('home'), { replace: true });
  }, [past, site]);
  useFirstMove(here.page);
  useBandVoice();
  const fold = useFold();
  // この端末のデータを消した（ほかのタブか、このタブで）。前の中身（個人のデータ）は、画面にも残さない。
  const erased = storage === 'deleted';
  const [closed, setClosed] = useState(false);
  if (erased && !closed) {
    setClosed(true);
    setMenu(false);
  }
  /** 画面を、丸ごと替えたか、覆った。 */
  const away = halt || atDoor || covered;
  const [gone, setGone] = useState(away);
  if (away !== gone) {
    setGone(away);
    if (away) setMenu(false);
  }
  const bare = blank || atDoor || (held && guess) || (knock && (held || soon));
  const kind = bare ? 'none' : (row?.frame ?? 'public');
  const layout = bare || erased ? 'page' : (row?.layout ?? 'page');
  const crumbs = page === null ? NONE : crumbsOf(page, here.id);
  const trail = crumbs.map((crumb) => crumb.page);
  const plain = halt ? HALTED : atDoor || covered ? PAGES[ENTRY].title : erased ? ERASED : page !== null ? nameOf(page, here.id) : looking || knock ? WORDS.loading : far ? UNREAD : MISSING;
  // 中身を外しているあいだは、重ねた入れ物も出さない（住所は、替えない。また出せるようになったら、また出る）。
  // 覆っているあいだは、覆いの下で、住所のとおりに開け閉めする。
  const sheets = blank || atDoor || soon || shut || held || erased || outside ? NO_SHEETS : here.sheets;
  const title = useArrival(main, plain, useTopTitle(sheets), () => {
    came.current = true;
    setMenu(false);
    coming.current?.cancel();
    coming.current = body.current && comeIn(body.current, how);
  }, away);
  // 外側（DK-0200）が残り、中の本文だけが替わったときも、焦点は、本文が、もう置いている。外側の無い画面で、番号だけが替わったときは、だれも置かない。
  const shelled = site.isShelled(here.page);
  useLayoutEffect(() => {
    if (shelled) came.current = true;
  }, [shelled, here.page, here.id]);
  useSteady();
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const headed = kind === 'public' || kind === 'hunt';
  const out = useHeadMove(head, { scrolls: layout !== 'work', shown: headed, place });
  useEffect(() => {
    if (!erased) return;
    // 中身の全部が替わった。開いている物は、どれも閉じて（総合メニューと、重ねた入れ物は、上で外れる）、焦点を、後ろに置き残さない。
    came.current = true;
    gate.forget();
    main.current?.focus({ preventScroll: true });
  }, [erased]);
  // 覆いが外れたら、覆う前に焦点のあった所へ。その物がもう無いか、覆っているあいだに開いた入れ物の後ろなら、いちばん上の入れ物か、中身の面へ。
  useLayoutEffect(() => {
    if (!covered) return;
    const from = document.activeElement;
    const box = topBox();
    return () =>
      restSoon(() => {
        const now = topBox();
        const behind = now !== undefined && now !== box && !now.contains(from);
        return from instanceof HTMLElement && !behind ? from : null;
      });
  }, [covered]);
  // 覆う前に、住所を持たない窓は、下げる（総合メニューは、上で閉じる。下に隠れたまま、戻る操作や、次の問いを受けてしまう）。
  useLayoutEffect(() => {
    if (!away) return;
    came.current = true;
    gate.forget();
    leaving.answer(false);
  }, [away]);
  const parent = backOf(seen, site.names)?.href ?? '/';
  const what = mine?.what ?? '';
  useEffect(() => (shut ? tellShut(what, () => site.back(parent)) : undefined), [shut, what, parent, site]);

  return (
    <OnTop
      windows={
        <Cover open={covered} title={plain} windows={WINDOWS}>
          <BandList fold={fold} />
          {halt || !covered ? <Halted over /> : <Entry over />}
          <Foot outside={door !== 'inside'} />
        </Cover>
      }
    >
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
        <Bands fold={fold} />
        {headed ? (
          <Header
            head={head}
            out={out}
            trail={trail}
            menuOpen={menu}
            menuFirst={menuFirst}
            menuButton={menuButton}
            outside={outside}
            onMenu={() => {
              came.current = false;
              setMenu(true);
            }}
          />
        ) : null}
        {kind === 'admin' ? <DeskHead /> : null}
        {headed && !row?.bare ? <Subheader here={seen} crumbs={crumbs} lost={plain} names={erased ? NO_NAMES : site.names} outside={outside} /> : null}
        <main ref={main} id="main" tabIndex={-1} aria-label={title} className={styles.main}>
          {kind === 'hunt' && !erased ? <HuntHead title={title} trail={trail} covered={layout !== 'page'} answers={how === 'called'} /> : null}
          <div ref={body} className={cx(styles.body, layout === 'page' && styles.lane)}>
            <DockSlot value={slot}>
              {blank ? <Halted /> : erased ? <Erased /> : atDoor ? <Entry /> : held || soon ? <Waiting /> : shut ? null : page !== null ? <Screen /> : looking ? <Waiting /> : far ? <Failed error={UNKNOWN} again={askSession} /> : <Missing />}
            </DockSlot>
          </div>
        </main>
        <Dock ai={headed && !outside && !trail.includes('ai')} slot={setSlot} />
        {kind === 'admin' || layout === 'work' ? null : <Foot outside={outside} />}
        {headed && !outside ? <SiteMenu open={menu} onClose={() => setMenu(false)} trail={trail} focusAfter={() => !came.current && menuButton.current} /> : null}
        <Sheets sheets={sheets} />
        <Advice clear={!menu && !away && !outside && !erased && layout !== 'work' && sheets.length === 0} />
      </div>
    </OnTop>
  );
}

/** 枠が、いちばん上に出す窓。 */
const WINDOWS = (
  <>
    <GateWindow />
    <Leaving />
  </>
);
