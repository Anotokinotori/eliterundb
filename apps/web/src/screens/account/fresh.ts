import { useLayoutEffect, useRef } from 'react';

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
