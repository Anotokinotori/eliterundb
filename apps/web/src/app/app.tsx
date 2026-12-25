// 画面の入口の組み立て（DK-0140）。順：住所を整える → 移る仕組み・サイトの今・端末の側を作る → 描く。
import { readAddress } from '@eliterundb/domain';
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
import { type FirstTable, Firsts } from './firsts.ts';
import { gate, tellStopped } from './gate.ts';
import { arriveFromLogin, LOGIN_TROUBLE, signIn } from './login.ts';
import { deviceMemory } from './memory.ts';
import { News, type NewsEntry } from './news.ts';
import { type PageFeatures, SiteStatus } from './status.ts';

/** 画面のほうが決める表。 */
export type Tables = {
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
export function openApp(screens: Screens, { sheets, firsts: table, features, news: entry }: Tables): ReactNode {
  const memory = tabMemory();
  const arrived = arriveFromLogin(`${location.pathname}${location.search}${location.hash}`, memory);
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
  const site: Site = new Site({ screens, sheets, Frame, Inside, Waiting, Failed, fresh: pageFresh(), entering: () => door.begin() });
  const firsts = new Firsts(table, status, features);
  const news = new News({ entry, status, client: heard, memory: deviceMemory, now: () => Date.now() });
  const door = new DeviceDoor(status, site.part, firsts);
  const parts: AppParts = {
    status,
    made: (page) => screens[page] !== place,
    firsts,
    features,
    news,
    signIn: async (wanted) => {
      /** 書きかけを尋ねる窓と、案内を、重ねない。 */
      const asking = () => {
        const from = gate.shown() ? gate.from() : pressed();
        gate.drop();
        return from;
      };
      const leave = (url: string) => site.away(() => location.assign(url), asking); // 規格外：Discord へ出かける
      // 答えを待つあいだに、ほかの行き先を押して、書きかけを消してよいかを尋ねているなら、そちらが、いましたいこと。
      const still = () => wanted() && leaving.shown() === null;
      const began = await signIn({ client: heard, memory, here: `${location.pathname}${location.search}`, at: site.key(), leave, wanted: still });
      if (began === 'stopped') tellStopped('ログイン');
      else if (began === 'busy' || began === 'failed') notify({ tone: 'fail', key: 'login', text: LOGIN_TROUBLE[began] });
      return began === 'leaving';
    },
  };

  void status.askHealth();
  void status.askSession().then(() => {
    // 結果の名前は、だれでも付けられる。ログインしたかは、サーバーの答えで決める（DK-0071）。
    const inside = status.shown().session.state === 'in';
    if (arrived.result === null) return;
    if (inside) status.tellOthers();
    if (inside && arrived.result === 'signed-in') notify({ text: 'ログインしました' });
    else if (!inside && arrived.result !== 'signed-in') notify({ tone: 'fail', key: 'login', text: LOGIN_TROUBLE[arrived.result] });
  });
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
