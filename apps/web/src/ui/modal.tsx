import { type BehindProps, type OverlayProps, PageOverlay } from './overlay.tsx';
import styles from './overlay.module.css';

/**
 * 画面の中央の、小さな入れ物（MOD-DEC-0014。DK-0097）。
 * 中身は、開いたときに、まとめて読み上げるので、短い文だけを入れる。長い中身は、Drawer。
 */
export function Modal(props: OverlayProps & BehindProps) {
  return <PageOverlay {...props} className={styles.center} describe />;
}
