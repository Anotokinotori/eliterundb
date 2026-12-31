import { useCallback, useLayoutEffect, useRef } from 'react';

/** 出たばかりの操作は、これだけ受けない（ミリ秒）：続けて2度押した、2度めが、替わったあとの操作に当たる。 */
export const FRESH = 500;

/** 返すもの：操作が what に替わったばかりのときに、押されたか。はじめて出したとき（前が null）は、数えない。 */
export function useFresh(what: string | null) {
  const since = useRef({ what, at: -Infinity });
  useLayoutEffect(() => {
    const before = since.current.what;
    if (before !== what) since.current = { what, at: before === null ? -Infinity : performance.now() };
  }, [what]);
  return (at: number) => at - since.current.at < FRESH;
}

/** 1行ずつ消していく並びの操作を通す：1行が消えると、次の行の操作が、同じ所に上がってくるので、FRESH のあいだは受けない。act は、できなかったとき（並びは、そのまま）だけ偽を返す：すぐに押し直せる。 */
export function useOneByOne() {
  const calm = useRef(0);
  return useCallback(async (act: () => Promise<boolean>) => {
    if (performance.now() < calm.current) return;
    if (await act()) calm.current = performance.now() + FRESH;
  }, []);
}
