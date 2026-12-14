import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test } from 'vitest';
import { App } from './App.tsx';

// 組み立ての道（TSX の変換・React の読み込み）が、試験の中でも通ることの見張り。
test('画面の頭に、サイトの名前が出る', () => {
  expect(renderToStaticMarkup(<App />)).toContain('<h1>EliteRunDB</h1>');
});
