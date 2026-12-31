import type { DeviceTraits } from '@eliterundb/api-contract';

type Browser = Pick<Navigator, 'userAgent' | 'maxTouchPoints'>;

/** 上から順に見る（ほかのブラウザも、後ろに Chrome や Safari と名乗る）。 */
const BROWSERS: readonly (readonly [RegExp, DeviceTraits['browser']])[] = [
  [/\bEdg(?:e|A|iOS)?\//, 'edge'],
  [/\b(?:Firefox|FxiOS)\//, 'firefox'],
  [/\b(?:OPR|OPT|OPiOS|SamsungBrowser|Vivaldi|YaBrowser|DuckDuckGo|Ddg|Whale|UCBrowser)\//, 'other'],
  [/\b(?:Chrome|CriOS)\//, 'chrome'],
  [/\bVersion\/.*\bSafari\//, 'safari'],
];

function systemOf({ userAgent, maxTouchPoints }: Browser): DeviceTraits['system'] {
  if (/\b(?:iPhone|iPod)\b/.test(userAgent)) return 'ios';
  // iPad は、ふだん Mac と名乗る。触れる画面の Mac は、無い。
  if (/\biPad\b/.test(userAgent) || (/\bMacintosh\b/.test(userAgent) && maxTouchPoints > 1)) return 'ipados';
  if (/\bMacintosh\b/.test(userAgent)) return 'mac';
  if (/\bCrOS\b/.test(userAgent)) return 'chromeos';
  if (/\bAndroid\b/.test(userAgent)) return 'android';
  if (/\bWindows\b/.test(userAgent)) return 'windows';
  return /\b(?:Linux|X11)\b/.test(userAgent) ? 'linux' : null;
}

/** この端末の手がかり（DK-0185）。ブラウザが名乗る字から読む。読み取れない欄は、null。 */
export function traitsOf(browser: Browser): DeviceTraits {
  const system = systemOf(browser);
  // Android のタブレットは、Mobile と名乗らない。
  const phone = system === 'ios' || (system === 'android' && /\bMobile\b/.test(browser.userAgent));
  return {
    kind: system === null ? null : phone ? 'phone' : system === 'ipados' || system === 'android' ? 'tablet' : 'pc',
    system,
    browser: BROWSERS.find(([mark]) => mark.test(browser.userAgent))?.[1] ?? null,
  };
}

const KIND = { phone: 'スマホ', tablet: 'タブレット', pc: 'PC' } as const;
const SYSTEM = { windows: 'Windows', mac: 'Mac', linux: 'Linux', chromeos: 'ChromeOS', android: 'Android', ios: 'iOS', ipados: 'iPadOS' } as const;
const BROWSER = { chrome: 'Chrome', edge: 'Edge', firefox: 'Firefox', safari: 'Safari', other: 'そのほかのブラウザ' } as const;

/** 一覧で見せる名前：「スマホ · Android · Chrome」。 */
export function traitWords(traits: DeviceTraits | null): string {
  const words = traits && [traits.kind && KIND[traits.kind], traits.system && SYSTEM[traits.system], traits.browser && BROWSER[traits.browser]].filter((word) => word !== null);
  return words?.length ? words.join(' · ') : '種類の分からない端末';
}

/** いま使っている端末の呼び方：「このスマホ」。 */
export const hereWord = (kind: DeviceTraits['kind']) => `この${kind === null ? '端末' : KIND[kind]}`;
