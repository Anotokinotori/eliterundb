// サイトの画面の入口（DK-0002：React の SPA。サーバーでは描かない）。
// 見た目の入口は、部品より先に読む（CSS の層の順を決める。DK-0086）。
import './quiet.ts';
import './design/index.css';
import './design/fonts.ts';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { openApp } from './app/app.tsx';
import { styled } from './design/styled.ts';
import { NEWS, PAGE_FEATURES } from './screens/features.ts';
import { FIRSTS } from './screens/firsts.ts';
import { SCREENS, SHEET_PARTS, SHELLS } from './screens/screens.ts';

const root = document.getElementById('root');
if (!root) throw new Error('画面を置く場所（#root）が、index.html にありません。');

const app = openApp(SCREENS, { shells: SHELLS, sheets: SHEET_PARTS, firsts: FIRSTS, features: PAGE_FEATURES, news: NEWS }); // サイトの今は、見た目を待たずに、聞き始める
void styled().then(() => createRoot(root).render(<StrictMode>{app}</StrictMode>));
