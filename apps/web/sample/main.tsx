// 見本の画面（DK-0016・DK-0089）。手元のサーバーだけで開ける：http://localhost:5280/sample/
// 配る束には入らない（入ったら、scripts/bundle-guard.ts が、組み立てを止める）。
import './sample.css';
import '../src/design/fonts.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { UiProvider } from '../src/ui/provider.tsx';
import { SamplePage } from './page.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('画面を置く場所（#root）が、sample/index.html にありません。');

createRoot(root).render(
  <StrictMode>
    <UiProvider>
      <SamplePage />
    </UiProvider>
  </StrictMode>,
);
