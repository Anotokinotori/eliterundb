import { useRef } from 'react';
import { Button, type ButtonProps } from './button.tsx';
import { useHandOff } from './hand-off.ts';

/** 押したら消えることのある操作。消えたら、焦点は、within の中の、近くの操作へ（無ければ、within そのものへ）。続けて押すと困る操作が近くにある所では、使わない（`useCatch` が、受け皿へ置く）。 */
export function Act({ within, ...button }: ButtonProps & { within: string }) {
  const self = useRef<HTMLButtonElement>(null);
  useHandOff(self, within);
  return <Button ref={self} {...button} />;
}
