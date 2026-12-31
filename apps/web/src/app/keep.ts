// 本人が、この端末にデータを書いた、すぐあとの手当て（DK-0005・AUTH-DEC-0004。DK-0192）。どちらも、端末ごとに、1回だけ。
// - 保存を残してもらうよう、ブラウザに頼む。尋ねる窓を出すブラウザ（Firefox）があるので、開いただけでは、頼まない。答えは、当てにしない。
// - iPhone・iPad で、作った物が、この端末だけにあるなら、残し方を勧める。
import type { SyncKindName } from '@eliterundb/sync';
import type { ComponentType } from 'react';
import { traitsOf } from '../screens/account/traits.ts';
import type { DeviceMemory } from './memory.ts';

/** clear：上に出してよい所か（入れ物を開いている・作業の途中などでは、待つ）。due：まだ、どのタブでも出していないか。told：出したら、呼ぶ。 */
export type AdviceProps = { clear: boolean; due: () => boolean; told: () => void };

const ASKED = 'erd:persist';
const TOLD = 'erd:keep-advised';
/** 作った物に数えない種類。書きかけの途中には、割り込まない。 */
const NOT_MADE: readonly SyncKindName[] = ['firstTimes', 'publishChoices', 'routeDraft'];

/** iPhone・iPad の、ふつうのタブか（ホーム画面から開いた形は、数えない）。 */
export const inIosTab = (browser: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> & { standalone?: boolean }) =>
  ['ios', 'ipados'].includes(traitsOf(browser).system ?? '') && browser.standalone !== true;

type KeepingOptions = {
  memory: DeviceMemory;
  browser: Parameters<typeof inIosTab>[0] & { readonly storage?: Pick<StorageManager, 'persist'> };
  /** 勧めの束を、読む。 */
  load: () => Promise<ComponentType<AdviceProps>>;
};

export class Keeping {
  readonly #options: KeepingOptions;
  readonly #heard = new Set<() => void>();
  #advice: ComponentType<AdviceProps> | null = null;

  constructor(options: KeepingOptions) {
    this.#options = options;
  }

  /** 本人が、1件を書いた。only：この端末だけにあるか（同期していない）。 */
  wrote(kind: SyncKindName, only: boolean) {
    const { memory, browser, load } = this.#options;
    if (memory.get(ASKED) === null) {
      memory.set(ASKED, '1');
      browser.storage?.persist?.().catch(() => {});
    }
    if (!only || NOT_MADE.includes(kind) || !this.due() || !inIosTab(browser)) return;
    // 届かなければ、次に書いたときに、また読む。
    load().then(
      (advice) => {
        if (this.#advice !== null || !this.due()) return;
        this.#advice = advice;
        for (const heard of this.#heard) heard();
      },
      () => {},
    );
  }
  readonly due = () => this.#options.memory.get(TOLD) === null;
  readonly told = () => this.#options.memory.set(TOLD, '1');

  /** 出す勧め。無ければ、null。 */
  readonly shown = () => this.#advice;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };
}
