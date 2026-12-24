import { EmptySlot } from '../ui/empty.tsx';

/** 画面の置き場所だけの1枚。それぞれの画面の作業で、screens.ts の行ごと、差し替える。 */
export function Place() {
  return <EmptySlot className="min-h-100" />;
}
