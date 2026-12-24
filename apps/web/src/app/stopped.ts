// 止めている機能を、使おうとしたとき（MOD-DEC-0014。DK-0140）。枠が、画面の中央に、1つだけ出す。
let name: string | null = null;
const watchers = new Set<() => void>();
function change(next: string | null) {
  name = next;
  for (const heard of watchers) heard();
}

export const stoppedFeature = {
  subscribe: (heard: () => void) => {
    watchers.add(heard);
    return () => void watchers.delete(heard);
  },
  shown: () => name,
  close: () => change(null),
};

/** 答えが「止めている」だったときに呼ぶ。feature：利用者に見せる、機能の名前。 */
export const tellStopped = (feature: string) => change(feature);
