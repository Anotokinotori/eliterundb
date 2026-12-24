// 枠と移動の、確かめ用の画面（DK-0089・DK-0140）。入口の組み立て（src/app/app.tsx）と枠は本物で、中身だけが作り物。
// scripts/look-frame.mjs が、サイトと同じ形（どの道でも、この HTML が返る）で配って、動かす。
import '../../src/quiet.ts';
import '../../src/design/index.css';
import '../../src/design/fonts.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { openApp } from '../../src/app/app.tsx';
import { SCREENS } from '../../src/screens/screens.ts';
import { Broken, Far, Pick, Rows, Work } from './screens.tsx';
import { PARTS, People, Writing } from './sheets.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('画面を置く場所（#root）が、index.html にありません。');

createRoot(root).render(
  <StrictMode>
    {openApp(
      {
        ...SCREENS,
        home: async () => Rows,
        record: async () => Far,
        bag: () => import('./late.tsx').then((m) => m.Late), // 分けた束
        characters: async () => Broken,
        guide: async () => Pick,
        tsurumi: async () => Work,
        ai: async () => People,
        submit: async () => Writing,
        huntRoutes: async () => Writing,
      },
      PARTS,
    )}
  </StrictMode>,
);
