// 見本の画面（DK-0016・DK-0089）。手元のサーバーだけで開ける：http://localhost:5280/sample/
// ゲームの物の部品（src/game/）は、別の1枚：/sample/?game（絵の出方は、game.tsx の頭）。地図も、別の1枚：/sample/?map（map.tsx の頭）。
// 配る束には入らない（入ったら、scripts/bundle-guard.ts が、組み立てを止める）。
import '../src/quiet.ts';
import './sample.css';
import '../src/design/fonts.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { styled } from '../src/design/styled.ts';
import { UiProvider } from '../src/ui/provider.tsx';
import { GamePage } from './game.tsx';
import { MapPage } from './map.tsx';
import { SamplePage } from './page.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('画面を置く場所（#root）が、sample/index.html にありません。');
const query = new URLSearchParams(location.search);

const page = (
  <StrictMode>
    <UiProvider>
      {query.has('map') ? <MapPage /> : query.has('game') ? <GamePage /> : <SamplePage />}
    </UiProvider>
  </StrictMode>
);
void styled().then(() => createRoot(root).render(page));
