/** 打った字を、Discord の番号として読む（全角の数字も）。番号でなければ、null。 */
export function idIn(typed: string): string | null {
  const id = typed.normalize('NFKC').trim();
  return /^\d{15,20}$/.test(id) ? id : null;
}
