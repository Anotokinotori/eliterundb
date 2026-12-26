// 画面の入口の組み立て（DK-0140）。順：住所を整える → 移る仕組み・サイトの今・端末の側を作る → 描く。
import { ENTRANCE, type EntranceMode } from '@eliterundb/api-contract';
import { addressOf, readAddress } from '@eliterundb/domain';
import type { ReactNode } from 'react';
import { createApiClient } from '../api/client.ts';
import { Failed, LastResort, Waiting } from '../frame/says.tsx';
import { Frame } from '../frame/frame.tsx';
import { pageFresh, tabMemory } from '../navigation/fresh.ts';
import { leaving } from '../navigation/leaving.ts';
import { resumed, type Screens, type SheetParts, Site, SiteView } from '../navigation/site.tsx';
import { place } from '../screens/screens.ts';
import { pressed } from '../ui/false-press.ts';
import { notify } from '../ui/notice-list.ts';
import { UiProvider } from '../ui/provider.tsx';
import { AppContext, type AppParts } from './context.tsx';
import { DeviceDoor, DeviceProvider, Inside } from './device.tsx';
import { carryKey, Entrance, ENTRY, freeToRead, takeKey } from './entrance.ts';
import { type FirstTable, Firsts } from './firsts.ts';
import { gate, tellStopped } from './gate.ts';
import { arriveFromLogin, LOGIN_TROUBLE, signIn, STILL_HERE } from './login.ts';
import { deviceMemory } from './memory.ts';
import { News, type NewsEntry } from './news.ts';
import { type PageFeatures, SiteStatus } from './status.ts';

/** 画面のほうが決める表。 */
export type Tables = {
  /** 関所の形。書かなければ、サーバーと同じ、今の形（見本だけが、替える）。 */
  mode?: EntranceMode;
  /** 重ねて開く入れ物の中身。 */
  sheets: SheetParts;
  /** 初回発見の印。 */
  firsts: FirstTable;
  /** まるごと、1つの機能のものである画面。 */
  features: PageFeatures;
  /** 本人への知らせの中身を見せる所。無いあいだは、null（知らせを、聞きに行かない）。 */
  news: NewsEntry | null;
};

/** 1回だけ呼ぶ（main.tsx）。返すもの：描く物。 */
export function openApp(screens: Screens, { mode = ENTRANCE, sheets, firsts: table, features, news: entry }: Tables): ReactNode {
  const memory = tabMemory();
  // 入口の鍵を、いちばん先に、住所から消す（DK-0173）。
  const { key, tried, href: opened } = takeKey(`${location.pathname}${location.search}${location.hash}`, memory);
  const arrived = arriveFromLogin(opened, memory);
  const { href } = readAddress(arrived.href);
  // 規格外：移る仕組みを作る前に、開いた住所を整える
  if (href !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(arrived.at ? resumed(arrived.at) : history.state, '', href);

  const client = createApiClient();
  const status = new SiteStatus({
    client,
    bell: typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('erd:session'),
    now: () => Date.now(),
    visible: () => document.visibilityState !== 'hidden',
    memory: deviceMemory,
  });
  /** 断られたら、サイトの今を聞き直す窓口（ログインを始める・本人への知らせを聞く）。 */
  const heard = createApiClient({ fetch: status.listening((input, init) => fetch(input, init)) });
  const entrance = new Entrance({ mode, status, client: heard, memory: deviceMemory, result: arrived.result });
  const site: Site = new Site({
    screens,
    sheets: { ...sheets, [ENTRY]: screens.enter },
    Frame,
    Inside,
    Waiting,
    Failed,
    fresh: pageFresh(),
    entering: () => entrance.ready() && door.begin(),
    // 入室の前は、中の画面の束を、読みに行かない。入口の束は、枠が読む。
    may: (page) => page !== ENTRY && (entrance.ready() || freeToRead(page)),
  });
  const firsts = new Firsts(table, status, features);
  const news = new News({ entry, status, client: heard, memory: deviceMemory, now: () => Date.now() });
  const door = new DeviceDoor(status, site.part, firsts);
  /** 鍵を渡して、Discord へ出かけ始めた時刻。 */
  let applied = -Infinity;
  const parts: AppParts = {
    status,
    made: (page) => screens[page] !== place,
    firsts,
    features,
    news,
    entrance,
    client: heard,
    signIn: async (wanted, applying) => {
      /** 書きかけを尋ねる窓と、案内を、重ねない。 */
      const asking = () => {
        const from = gate.shown() ? gate.from() : pressed();
        gate.drop();
        return from;
      };
      const go = (url: string) => {
        if (applying !== undefined) applied = Date.now();
        location.assign(url); // 規格外：Discord へ出かける
      };
      const leave = (url: string) => site.away(() => go(url), asking);
      // 答えを待つあいだに、ほかの行き先を押して、書きかけを消してよいかを尋ねているなら、そちらが、いましたいこと。
      const still = () => wanted() && leaving.shown() === null;
      const began = await signIn({ client: heard, memory, here: `${location.pathname}${location.search}`, at: site.key(), leave, wanted: still, ...(applying !== undefined && { key: applying }) });
      if (began === 'wrong-key') entrance.refuse();
      else if (began === 'stopped') tellStopped('ログイン');
      else if (began === 'busy' || began === 'failed') notify({ tone: 'fail', key: 'login', text: LOGIN_TROUBLE[began] });
      return began === 'leaving';
    },
  };

  let ready = entrance.ready();
  entrance.subscribe(() => {
    if (ready === entrance.ready()) return;
    ready = !ready;
    if (ready) site.admit();
  });
  if (key !== null && tried) entrance.retake(key, arrived.result === 'key-needed');
  else if (key !== null) void entrance.check(key, true);
  // 開いたままの入口に、リンクを貼った。
  window.addEventListener('hashchange', () => {
    const linked = takeKey(`${location.pathname}${location.search}${location.hash}`, null);
    if (linked.key === null) return;
    site.go(addressOf('enter'), { replace: true });
    if (status.shown().session.state !== 'in') void entrance.check(linked.key, true);
  });
  // 鍵を預けるのは、ページを離れる、その時だけ：出かけ始めても、ページが残ることがある（残れば、鍵は、メモリの中だけ）。
  window.addEventListener('pagehide', () => {
    const { key } = entrance.shown();
    if (key.at === 'open' && Date.now() - applied < STILL_HERE) carryKey(memory, key.text);
  });
  window.addEventListener('pageshow', ({ persisted }) => persisted && carryKey(memory, null));

  // ログインから戻ったところ。結果の名前は、だれでも付けられる。ログインしたかは、サーバーの答えが来てから、それで決める（DK-0071）。
  const { result } = arrived;
  if (result !== null) {
    const stop = status.subscribe(() => {
      const { state } = status.shown().session;
      if (state !== 'in' && state !== 'out') return;
      stop();
      if (state === 'in') status.tellOthers();
      if (state === 'in' && result === 'signed-in') {
        if (entrance.shown().door === 'inside') notify({ text: 'ログインしました' }); // 入口では、段が替わる
      } else if (state === 'out' && result === 'key-needed' && mode !== 'open') entrance.needKey();
      else if (state === 'out' && result !== 'signed-in') notify({ tone: 'fail', key: 'login', text: LOGIN_TROUBLE[result] });
    });
  }
  void status.askHealth();
  void status.askSession();
  for (const wake of [status.wake, news.look]) {
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
  }
  window.addEventListener('storage', news.look); // ほかのタブで、聞いた・見た

  return (
    <LastResort>
      <UiProvider>
        <AppContext value={parts}>
          <DeviceProvider door={door}>
            <SiteView site={site} />
          </DeviceProvider>
        </AppContext>
      </UiProvider>
    </LastResort>
  );
}
