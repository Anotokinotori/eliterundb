import type { ComponentPropsWithRef } from 'react';
import styles from './button.module.css';
import { cx } from './cx.ts';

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

export type ButtonProps = ButtonLook & Omit<ComponentPropsWithRef<'button'>, 'style'>;

/** その場で何かをするボタン。画面を移るときは、リンクに buttonClass を付ける。 */
export function Button({ tone, size, className, type = 'button', ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass({ tone, size, className })} {...rest} />;
}
