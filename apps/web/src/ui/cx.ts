/** クラスの名前をつなぐ。使わないときは、false か undefined を渡す。 */
export function cx(...names: (string | false | undefined)[]) {
  return names.filter(Boolean).join(' ');
}
