import { type BehindProps, type OverlayProps, PageOverlay } from './overlay.tsx';
import styles from './overlay.module.css';

/**
 * 画面の中央の、小さな入れ物。短い知らせと、答えてから進む確かめだけに使う（MOD-DEC-0014。DK-0094）。
 * 中身は、開いたときに、まとめて読み上げる。作業や、見比べる物は、Drawer。
 */
export function Modal(props: OverlayProps & BehindProps) {
  return <PageOverlay {...props} className={styles.center} describe />;
}
