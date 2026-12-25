// 別の置き場所が配るもの（画像と、地図）を、出してよいかの、画面の側（DK-0106・DK-0115）。
//
// - サーバーに聞く（`GET /api/pictures`。1回の要求で、両方が分かる）：使い始めたとき・画面に戻った・つながったときと、画面に出ているあいだ
//   `MATERIALS_ASK_MS` ごと。止めていれば、端末に控えてあるものも、出さない（引く口〔pictures.ts・maps.ts〕が、場所も中身も返さない）。
// - 聞けなかった（つながらない・サーバーの不調）ときは、前に聞いた答えのまま。止めている、と聞いたことは、端末に覚えて、
//   開き直したときの、はじめの表示から効かせる（すぐに読めるように、localStorage に置く。使えなければ、覚えないだけ）。
import { ask } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import type { Clock } from './runner.ts';

/** 画面に出ているあいだ、聞き直す間。止めてから、開いたままの画面に効くまでの、いちばん長い時間。 */
export const MATERIALS_ASK_MS = 5 * 60_000;
/** 画面に戻ったときに、前に聞いてから、これより短ければ、聞き直さない。 */
export const MATERIALS_GAP_MS = 60_000;
/** 1回の通信の、時間の上限。 */
export const MATERIALS_TIMEOUT_MS = 10_000;

/** 覚える所（localStorage）。ブラウザが使わせなければ、null。 */
export type Memory = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;

/** 端末に覚える、1語。覚えられなくても（使わせない・いっぱい）、投げない。 */
export function noteIn(memory: Memory, name: string, word: string): { readonly on: () => boolean; readonly set: (on: boolean) => void } {
  const quiet = <T>(work: () => T): T | undefined => {
    try {
      return work();
    } catch {
      return undefined;
    }
  };
  return { on: () => quiet(() => memory?.getItem(name)) === word, set: (on) => quiet(() => (on ? memory?.setItem(name, word) : memory?.removeItem(name))) };
}

/** 別の置き場所が配るもの。止める物（載せた先の設定 `HALT` と、管理の画面のボタン）の、機能の名前と同じ。 */
const MATERIALS = ['pictures', 'map'] as const;
export type Material = (typeof MATERIALS)[number];

export interface MaterialsOptions {
  readonly client: ApiClient;
  readonly clock: Clock;
  readonly memory: Memory;
  /** 画面に出ているか。 */
  readonly visible: () => boolean;
}

export class Materials {
  readonly #options: MaterialsOptions;
  readonly #heard = new Set<() => void>();
  readonly #on: Record<Material, boolean>;
  #opened = false;
  #asking = false;
  /** さいごに聞き始めた時刻と、それに、答えが返ったか。 */
  #tried: number | null = null;
  #answered = false;
  #cancel: () => void = () => {};

  constructor(options: MaterialsOptions) {
    this.#options = options;
    this.#on = { pictures: !this.#note('pictures').on(), map: !this.#note('map').on() };
  }

  /** 今、出してよいか。 */
  readonly on = (material: Material): boolean => this.#on[material];

  /** どれかの答えが変わったら、呼ぶ。返す関数で、やめる。 */
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };

  /** 使い始める（画面を読み込んだとき）。 */
  readonly open = (): Promise<void> => {
    this.#opened = true;
    return this.#ask();
  };

  /** 画面に戻った・つながった。前に聞いてから、間があいているか、前のが、届いていなければ、聞く。 */
  readonly wake = (): Promise<void> => {
    if (!this.#opened) return Promise.resolve();
    const passed = this.#options.clock.now() - (this.#tried ?? 0);
    // 先の時刻は（時計が戻った）、間があいたものとして扱う。間が短いときは、前に聞いたあとの予定が、残っている。
    return this.#answered && passed >= 0 && passed < MATERIALS_GAP_MS ? Promise.resolve() : this.#ask();
  };

  /** やめる（聞き直す予定を、取り消す）。 */
  readonly close = (): void => {
    this.#opened = false;
    this.#cancel();
  };

  /** 次に聞く予定を、1つだけ置く。画面に出ていないときは、聞かずに、戻るのを待つ（`wake`）。 */
  #plan(ms: number): void {
    this.#cancel();
    this.#cancel = this.#options.clock.after(ms, () => {
      if (this.#opened && this.#options.visible()) void this.#ask();
    });
  }

  async #ask(): Promise<void> {
    if (this.#asking) return;
    this.#asking = true;
    const { client, clock } = this.#options;
    this.#tried = clock.now();
    const flight = new AbortController();
    const cancel = clock.after(MATERIALS_TIMEOUT_MS, () => flight.abort());
    const reply = await ask(() => client.api.pictures.$get(undefined, { init: { signal: flight.signal } })).finally(cancel);
    this.#asking = false;
    const { on, map } = ((reply.type === 'ok' ? reply.body : null) ?? {}) as { readonly on?: unknown; readonly map?: unknown };
    // 分かる分だけ、受け取る（前の版のサーバーは、`map` を答えない。サイトの版を戻しても、画像は止められる）。
    this.#answered = typeof on === 'boolean';
    this.#set({ ...(typeof on === 'boolean' ? { pictures: on } : {}), ...(typeof map === 'boolean' ? { map } : {}) });
    if (this.#opened) this.#plan(MATERIALS_ASK_MS);
  }

  #set(now: Partial<Readonly<Record<Material, boolean>>>): void {
    // 止めている、と聞くたびに、覚え直す：このタブの見方が変わらなくても、そのあいだに、戻ったのを見たほかのタブが、覚えを消していることが
    // ある。出してよい、と聞いて消すのは、止まったと見ていたタブだけ（知らなかったタブが消すと、ほかのタブの覚えが無くなる）。
    for (const material of MATERIALS) if (now[material] === false) this.#note(material).set(true);
    const changed = MATERIALS.filter((material) => (now[material] ?? this.#on[material]) !== this.#on[material]);
    if (changed.length === 0) return;
    for (const material of changed) {
      this.#on[material] = !this.#on[material];
      if (this.#on[material]) this.#note(material).set(false);
    }
    for (const heard of this.#heard) {
      // 聞き手の誤りで、ほかの聞き手を、止めない。
      try {
        heard();
      } catch (error) {
        console.error(error);
      }
    }
  }

  #note(material: Material): ReturnType<typeof noteIn> {
    return noteIn(this.#options.memory, `eliterundb:${material}`, 'stopped');
  }
}
