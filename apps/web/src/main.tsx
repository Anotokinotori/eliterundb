// サイトの画面の入口（DK-0002：React の SPA。サーバーでは描かない）。
// 見た目の入口は、いちばん先に読む（CSS の層の順を決める。DK-0086）。
import './design/index.css';
import './design/fonts.ts';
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
