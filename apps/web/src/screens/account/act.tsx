import { useRef } from 'react';
import { Button, type ButtonProps } from '../../ui/button.tsx';
import { useHandOff } from '../../ui/hand-off.ts';

/** 押したら消えることのある操作。消えたら、焦点は、続けて押しても何も起きない所（within）へ。 */
export function Act({ within, ...button }: ButtonProps & { within: string }) {
  const self = useRef<HTMLButtonElement>(null);
  useHandOff(self, within);
  return <Button ref={self} {...button} />;
}
