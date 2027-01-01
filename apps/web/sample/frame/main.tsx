// 枠と移動の、確かめ用の画面（DK-0089・DK-0140）。入口の組み立て（src/app/app.tsx）と枠は本物で、中身だけが作り物。
// scripts/look-frame.mjs が、サイトと同じ形（どの道でも、この HTML が返る）で配って、動かす。
import '../../src/quiet.ts';
import '../../src/design/index.css';
import '../../src/design/fonts.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { aiLink } from '../../src/app/ai.ts';
import { openApp } from '../../src/app/app.tsx';
import { styled } from '../../src/design/styled.ts';
import { FIRSTS } from '../../src/screens/firsts.ts';
import { SCREENS } from '../../src/screens/screens.ts';
import { notify } from '../../src/ui/notice-list.ts';
import { Use } from './gates.tsx';
import { TOLD, WHOLE } from './told.ts';
import { Bottom, Broken, Far, Hunt, Pick, Rests, Told, Work } from './screens.tsx';
import { PARTS, People, Writing } from './sheets.tsx';

Object.assign(window, { notify });
const root = document.getElementById('root');
if (!root) throw new Error('画面を置く場所（#root）が、index.html にありません。');

// AI 相談の入口は、行き先の画面があるときだけ出る：off で準備の画面を足し、on でつながっていることにする。
const { ai, app, firsts, whole, news, admin, about, own, work, routes, mode = 'open' } = globalThis.look ?? {};
const places = () => import('./work.tsx'); // 作業の場所（地図と板）
aiLink.tell(ai === 'on');

const frame = openApp(
  {
    ...SCREENS,
    home: () => import('./home.tsx').then((m) => m.Rows),
    record: async () => Far,
    bag: () => import('./late.tsx').then((m) => m.Late), // 分けた束
    characters: async () => Broken,
    guide: async () => Pick,
    tsurumi: async () => Work,
    ai: async () => People,
    submit: async () => Writing,
    huntRoutes: async () => Writing,
    hunt: async () => Hunt,
    huntHistory: async () => Hunt,
    wishPlan: async () => Bottom,
    tsurumiGoal: () => import('./swap.tsx').then((m) => m.Swap),
    account: own ? SCREENS.account : async () => Use, // own：本物のアカウントの画面
    ...(work && { huntRoutes: () => places().then((m) => m.Routes), huntRouteEdit: () => (window.held ?? Promise.resolve()).then(places).then((m) => m.Edit), huntHistory: () => places().then((m) => m.Small) }),
    ...(routes && { huntRoutes: SCREENS.huntRoutes }), // routes：本物の、自分のルートの画面
    ...(news && { huntCalendar: async () => Told }),
    ...(admin && { adminQueue: async () => Broken, adminOps: async () => Broken }),
    ...(whole && { tsurumiPlan: async () => Rests }),
    ...(ai === 'off' && { aiSetup: async () => Broken }),
    ...(about && { about: async () => Broken }),
    ...(app && { app: async () => Broken }),
  },
  {
    mode, // ほかの確かめは、関所の無い形で動かす（入口の確かめだけが、替える）
    ...(work && { shells: { ownRoutes: () => places().then((m) => m.Place) } }),
    ...(routes && { shells: { ownRoutes: () => import('./routes.tsx').then((m) => m.RoutesPlace) } }),
    sheets: PARTS,
    firsts: !firsts ? {} : own ? FIRSTS : { ...FIRSTS, ...TOLD },
    features: whole ? WHOLE : {},
    news: news ? { to: '/hunt/calendar', label: '申請の状況' } : null,
  },
);
void styled().then(() => createRoot(root).render(<StrictMode>{frame}</StrictMode>));
