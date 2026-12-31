// 印の出入りを、短く重ねる（DK-0181）。急に点滅させない。DOM を知らない。
export class Fader<T> {
  readonly #items = new Map<T, { alpha: number; isLeaving: boolean }>();
  #before = 0;

  /**
   * 1こま進める。
   * - `isTurn`：出すものの決まりが替わった（段・出す種類・データ）。替わったときだけ、出入りを重ねる。地図を動かして見えるようになったものは、
   *   はじめから濃く、見えなくなったものは、すぐ消す。
   * - `ms`：入れ替わる長さ。0 なら、すぐ（動きを減らす設定）。
   * 返すもの：まだ途中のものがあるか。
   */
  step(shown: Iterable<T>, isTurn: boolean, now: number, ms: number): boolean {
    const by = ms > 0 ? Math.max(0, now - this.#before) / ms : 1;
    this.#before = now;
    for (const [item, state] of this.#items) {
      state.alpha = Math.min(1, state.alpha + (state.isLeaving ? -by : by));
      if (state.alpha <= 0) this.#items.delete(item);
    }
    const left = new Set(this.#items.keys());
    for (const item of shown) {
      const state = this.#items.get(item);
      if (state === undefined) this.#items.set(item, { alpha: isTurn && ms > 0 ? 0 : 1, isLeaving: false });
      else state.isLeaving = false;
      left.delete(item);
    }
    for (const item of left) {
      const state = this.#items.get(item);
      if (state === undefined || state.isLeaving) continue;
      if (isTurn && ms > 0) state.isLeaving = true;
      else this.#items.delete(item);
    }
    return [...this.#items.values()].some(({ alpha, isLeaving }) => isLeaving || alpha < 1);
  }
  /** いまの濃さ（0〜1）。 */
  alphaOf(item: T): number {
    return this.#items.get(item)?.alpha ?? 0;
  }
  /** 消えていく途中のもの。 */
  leaving(): T[] {
    return [...this.#items].flatMap(([item, { isLeaving }]) => (isLeaving ? [item] : []));
  }
  clear(): void {
    this.#items.clear();
  }
}
