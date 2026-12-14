// サイトの画面の入口（DK-0002：React の SPA。サーバーでは描かない）。
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.tsx';

const root = document.getElementById('root');
if (!root) throw new Error('画面を置く場所（#root）が、index.html にありません。');

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
