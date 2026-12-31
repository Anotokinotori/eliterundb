// 管理者の画面の頭を、管理者にだけ読む（DK-0203）。中身は、画面と同じく、管理者の束の中（screens/admin/head.tsx）。
import { createElement, Suspense, use } from 'react';
import { DESK } from '../app/entrance.ts';
import { useSite } from '../navigation/here.ts';
import styles from './frame.module.css';
import { Caught } from './sheets.tsx';

export function DeskHead() {
  const site = useSite();
  return (
    <Caught again={() => site.sheetAgain(DESK)}>
      <div className={`on-ink ${styles.desk}`}>
        <Suspense fallback={null}>
          <Loaded />
        </Suspense>
      </div>
    </Caught>
  );
}
function Loaded() {
  const part = useSite().sheet(DESK);
  return createElement(part instanceof Promise ? use(part) : part);
}
