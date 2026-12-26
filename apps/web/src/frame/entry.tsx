// 入口の画面を、いまの住所のまま、中の画面のかわりに出す（DK-0172）。束は、入口を見せるときだけ、読む。
import { createElement, Suspense, use } from 'react';
import { ENTRY } from '../app/entrance.ts';
import { useSite } from '../navigation/here.ts';
import { Waiting } from './says.tsx';
import { Caught } from './sheets.tsx';

export type EntryProps = {
  /** 使っている途中の画面の上に、出しているか（下の画面は、残っている）。 */
  over?: boolean;
};

export function Entry(props: EntryProps) {
  const site = useSite();
  return (
    <Caught again={() => site.sheetAgain(ENTRY)}>
      <Suspense fallback={<Waiting />}>
        <Loaded {...props} />
      </Suspense>
    </Caught>
  );
}
function Loaded(props: EntryProps) {
  const part = useSite().sheet(ENTRY);
  return createElement(part instanceof Promise ? use(part) : part, props);
}
