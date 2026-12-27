// つないだ端末を、一覧で見分けるための手がかり（DK-0180）。端末が、つなぐときに、自分で言う。
//
// - 言えるのは、ここの言葉だけ。知らない言葉・読めない値は、その欄だけ、分からない（null）。
// - 使うのは、一覧で、どの端末かを見分けるためだけ（本当かは、確かめられない）。

/** 端末の種類。 */
export const DEVICE_KINDS = ['phone', 'tablet', 'pc'] as const;
/** 動かしている物。 */
export const DEVICE_SYSTEMS = ['windows', 'mac', 'linux', 'chromeos', 'android', 'ios', 'ipados'] as const;
/** ブラウザ。`other`：この4つでないと、分かっている。 */
export const DEVICE_BROWSERS = ['chrome', 'edge', 'firefox', 'safari', 'other'] as const;

/** 端末の手がかり。分からない欄は、null。 */
export type DeviceTraits = {
  readonly kind: (typeof DEVICE_KINDS)[number] | null;
  readonly system: (typeof DEVICE_SYSTEMS)[number] | null;
  readonly browser: (typeof DEVICE_BROWSERS)[number] | null;
};

const wordIn = <Word extends string>(words: readonly Word[], value: unknown): Word | null => words.find((word) => word === value) ?? null;

/** 受け取った値を、手がかりとして読む（サーバーが受けるとき・表から読むとき・画面が一覧を読むとき）。1つも分からなければ、null。 */
export function deviceTraitsOf(value: unknown): DeviceTraits | null {
  if (typeof value !== 'object' || value === null) return null;
  const { kind, system, browser } = value as Readonly<Record<string, unknown>>;
  const traits = { kind: wordIn(DEVICE_KINDS, kind), system: wordIn(DEVICE_SYSTEMS, system), browser: wordIn(DEVICE_BROWSERS, browser) };
  return traits.kind ?? traits.system ?? traits.browser ? traits : null;
}
