import { CSPProvider } from '@base-ui/react/csp-provider';
import { Tooltip } from '@base-ui/react/tooltip';
import { type ReactNode, useLayoutEffect } from 'react';
import { Notices } from './notices.tsx';
import { once } from './once.ts';

/**
 * 共通の部品の、いちばん外側。画面の入口に1つだけ置く。
 * - 借りた部品に、<style> を差し込ませない（応答のヘッダーが止める。DK-0034）。いま使っている部品は、もともと差し込まない。
 *   差し込む部品（選ぶ欄・巻き取る枠）を足したときのため。
 * - アイコンの名前の札を、隣へ移ったときは、待たせずに出す。
 * - 出て消える知らせの置き場（DK-0107）。
 * - 押したままのキー（once.ts）。中の部品が、窓で聞き始める（`useEffect`）より、先に聞く。
 */
export function UiProvider({ children }: { children: ReactNode }) {
  useLayoutEffect(() => {
    window.addEventListener('keydown', once, true);
    return () => window.removeEventListener('keydown', once, true);
  }, []);
  return (
    <CSPProvider disableStyleElements>
      <Tooltip.Provider>
        {children}
        <Notices />
      </Tooltip.Provider>
    </CSPProvider>
  );
}
