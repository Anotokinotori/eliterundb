import { type BehindProps, type OverlayProps, PageOverlay } from './overlay.tsx';
import styles from './overlay.module.css';

export type BottomSheetProps = OverlayProps &
  BehindProps & {
    /** 閉じるボタンの言葉（「スキップ」など、閉じることに意味があるとき）。省くと、× になる。 */
    closeWord?: string;
  };

/** 下から出る入れ物（UI-DEC-0011@r2・0052。DK-0094）。1つずつ替わる中身には、contentKey を渡す。 */
export function BottomSheet(props: BottomSheetProps) {
  return <PageOverlay {...props} className={styles.bottom} backdrop={styles.blur} />;
}
