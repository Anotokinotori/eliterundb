import type { ComponentPropsWithRef } from 'react';
import { isComposing } from './keys.ts';

/**
 * 押せる物のもと。形は、使う側が付ける。`<button>` を書くのは、ここだけ（design-rules.ts が見る）。
 * 押したままの Enter は、1度の押しとみる：ブラウザは、押しているあいだ、押したことを、くり返し伝える。押すと消えて、焦点が次の物へ移る所では、次々に押したことになる。
 */
export function Press({ type = 'button', onKeyDown, ...rest }: ComponentPropsWithRef<'button'>) {
  return (
    <button
      type={type}
      {...rest}
      onKeyDown={(event) => {
        if (event.repeat && event.key === 'Enter' && !isComposing(event)) event.preventDefault();
        onKeyDown?.(event);
      }}
    />
  );
}
