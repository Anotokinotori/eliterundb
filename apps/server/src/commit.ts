/** 載せた版の番号（Git のコミット。40桁）。載せる道具が渡す。手元と試験では、無い。 */
export type CommitBindings = { COMMIT?: string };

/** 載せた版の番号。40桁の番号のときだけ返す（ほかの値は、出さない）。 */
export function commitOf(env: CommitBindings | undefined): string | null {
  const value = env?.COMMIT;
  return value !== undefined && /^[0-9a-f]{40}$/.test(value) ? value : null;
}
