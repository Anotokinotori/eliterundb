// 画面の入口の組み立て（DK-0140）。順：住所を整える → 移る仕組み・サイトの今・端末の側を作る → 描く。
import { readAddress } from '@eliterundb/domain';
import type { ReactNode } from 'react';
import { createApiClient } from '../api/client.ts';
import { Failed, LastResort, Waiting } from '../frame/says.tsx';
import { Frame } from '../frame/frame.tsx';
import { pageFresh, tabMemory } from '../navigation/fresh.ts';
import { type Screens, type SheetParts, Site, SiteView } from '../navigation/site.tsx';
import { place } from '../screens/screens.ts';
import { notify } from '../ui/notice-list.ts';
import { UiProvider } from '../ui/provider.tsx';
import { AppContext, type AppParts } from './context.tsx';
import { DeviceDoor, DeviceProvider, Inside } from './device.tsx';
import { arriveFromLogin, LOGIN_TROUBLE, signIn } from './login.ts';
import { SiteStatus } from './status.ts';
import { tellStopped } from './stopped.ts';

/** 1回だけ呼ぶ（main.tsx）。sheets：重ねて開く入れ物の中身。返すもの：描く物。 */
export function openApp(screens: Screens, sheets: SheetParts): ReactNode {
  const memory = tabMemory();
  const arrived = arriveFromLogin(`${location.pathname}${location.search}${location.hash}`, memory);
  const { href } = readAddress(arrived.href);
  // 規格外：移る仕組みを作る前に、開いた住所を整える
  if (href !== `${location.pathname}${location.search}${location.hash}`) history.replaceState(history.state, '', href);

  const client = createApiClient();
  const status = new SiteStatus({
    client,
    bell: typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel('erd:session'),
    now: () => Date.now(),
    visible: () => document.visibilityState !== 'hidden',
  });
  const site: Site = new Site({ screens, sheets, Frame, Inside, Waiting, Failed, fresh: pageFresh(), entering: () => door.begin() });
  const door = new DeviceDoor(status, site.part);
  const parts: AppParts = {
    status,
    made: (page) => screens[page] !== place,
    signIn: async () => {
      // 規格外：Discord へ出かける
      const began = await signIn({ client, memory, here: `${location.pathname}${location.search}`, leave: (url) => location.assign(url) });
      if (began === 'stopped') tellStopped('ログイン');
      else if (began !== 'leaving') notify({ tone: 'fail', key: 'login', text: LOGIN_TROUBLE[began] });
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
  document.addEventListener('visibilitychange', status.wake);
  window.addEventListener('online', status.wake);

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
