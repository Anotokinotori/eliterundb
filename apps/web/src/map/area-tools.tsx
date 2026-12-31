import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { Board } from '../ui/board.tsx';
import { Button } from '../ui/button.tsx';
import { cx } from '../ui/cx.ts';
import { isComposing } from '../ui/keys.ts';
import styles from './area.module.css';
import type { MapArea } from './map-area.ts';

/**
 * 範囲を囲んでいるあいだだけ出る、案内と操作（DK-0201）。`MapView` の中に置く。出ていないあいだも、囲んだ範囲の枠は、地図に出る。
 * 焦点は、囲んでいるあいだ、地図に移る（矢印と＋−で見る所を決めて、Enter で範囲にできる）。終わったら、もとの物へ戻る。
 */
export function MapAreaTool({ area, className }: { area: MapArea; className?: string }) {
  useLayoutEffect(() => area.attach(), [area]);
  const { isDrawing } = useSyncExternalStore(area.subscribe, area.shown);
  return isDrawing ? <Tool area={area} className={className} /> : null;
}

function Tool({ area, className }: { area: MapArea; className?: string | undefined }) {
  const self = useRef<HTMLDivElement>(null);
  // 戻すのは、描き終わってから（描いている途中に動かした焦点は、React が、もとへ戻す）。
  useEffect(() => {
    const [from, root] = [document.activeElement, self.current?.closest<HTMLElement>('[data-map]')];
    const field = root?.querySelector<HTMLElement>('[role=application]');
    field?.focus({ preventScroll: true });
    root?.scrollIntoView({ block: 'nearest' }); // ページが流れる低い画面では、地図も、案内も、窓に入れてから
    return () => {
      const at = document.activeElement;
      if (at !== document.body && !root?.contains(at)) return; // ほかの物が、取っている
      if (from instanceof HTMLElement && from.isConnected && from.getClientRects().length > 0) from.focus({ preventScroll: true });
      if (document.activeElement !== from) field?.focus({ preventScroll: true });
    };
  }, []);
  useEffect(() => {
    const root = self.current?.closest<HTMLElement>('[data-map]');
    const heard = (event: KeyboardEvent) => {
      if (isComposing(event) || event.defaultPrevented) return;
      if (event.key === 'Escape') area.stop();
      else if (event.key === 'Enter' && (event.target as HTMLElement).getAttribute('role') === 'application') area.takeSeen();
      else return;
      event.preventDefault();
    };
    root?.addEventListener('keydown', heard);
    return () => root?.removeEventListener('keydown', heard);
  }, [area]);
  return (
    <div ref={self} className={cx(styles.place, className)}>
      <Board label="範囲を囲む" className={styles.tool}>
        <p role="status" className={styles.says}>
          地図の上で、引っ張って囲みます。<span className={styles.touch}>地図は、2本の指で動きます。</span>
        </p>
        <div className={styles.acts}>
          <Button size="s" onClick={() => area.takeSeen()}>
            見えている所を範囲にする
          </Button>
          <Button size="s" tone="ghost" onClick={() => area.stop()}>
            やめる
          </Button>
        </div>
      </Board>
    </div>
  );
}
