import { type ComponentPropsWithRef, useEffect } from 'react';
import styles from './button.module.css';
import { cx } from './cx.ts';
import { announce } from './notice-list.ts';
import { WORDS } from './words.ts';

/**
 * main：主の操作（1つの画面に1つ）・line：ふつうの操作・quiet：控えめな操作・ghost：枠の無い、脇の操作。
 * 強い強調を増やさない（UI-DEC-0112）ため、迷ったら quiet から選ぶ。
 */
export type ButtonTone = 'main' | 'line' | 'quiet' | 'ghost';
type ButtonLook = { tone?: ButtonTone; size?: 'm' | 's'; className?: string };

/** ボタンの見た目のクラス。画面を移るリンク（a）を、ボタンの形で出すときに使う。 */
export function buttonClass({ tone = 'line', size = 'm', className }: ButtonLook = {}) {
  return cx(styles.button, styles[tone], size === 's' && styles.small, className);
}

/** 終わるのを待っている印（下の端を、細い帯が流れる。DK-0108）。ボタンの形でない、押せる字に付ける。 */
export const pendingClass = styles.pending;

export type ButtonProps = ButtonLook &
  Omit<ComponentPropsWithRef<'button'>, 'style'> & {
    /** 押したあと、終わるのを待っている。名前・幅・焦点はそのままで、続けて押されても受けない（DK-0108）。待つあいだに、disabled を付けない（焦点が無くなる）。 */
    pending?: boolean;
  };

/** その場で何かをするボタン。画面を移るときは、リンクに buttonClass を付ける。 */
export function Button({ tone, size, className, type = 'button', pending = false, onClick, ...rest }: ButtonProps) {
  useEffect(() => {
    if (pending) announce(WORDS.sending);
  }, [pending]);
  return (
    <button
      type={type}
      className={buttonClass({ tone, size, className: cx(pending && styles.pending, className) })}
      {...rest}
      aria-disabled={pending || rest['aria-disabled']}
      // 送るボタン（submit）と、欄の Enter での送信も、ここで止まる。
      onClick={(event) => {
        if (pending) event.preventDefault();
        else onClick?.(event);
      }}
    />
  );
}
