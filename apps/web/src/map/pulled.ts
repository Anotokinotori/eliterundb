// 地図1枚ごとのデータ（ワープ・敵の印）を、道ごとに1度だけ頼んで、いまの地図のものを持つ（DK-0184）。DOM を知らない。
//
// - 同じ道は、答えが来るまで、重ねて頼まない（地図を行き来しても）。
// - 新しい版（同じ地図の、ちがう道）が届くまでは、前のものを返す。
// - 届かなかったものは、`retry` を呼ばれるまで、頼み直さない。頼み直しているあいだも、届くまでは、届かないまま（知らせの文が、消えて、また出ない）。
// - `clear` のあとに届いた答えは、使わない（止める前の、古いもの）。
import type { MapGot } from '../sync/maps.ts';

interface Asked {
  state: 'flying' | 'ready' | 'lost' | 'due';
  isLost: boolean;
}

export class Pulled<Got, T> {
  readonly #read: (got: Got) => T;
  readonly #changed: () => void;
  readonly #asked = new Map<string, Asked>();
  /** さいごに要った地図と、その道。 */
  #at: { readonly map: string; readonly path: string | null } | null = null;
  #held: { readonly map: string; readonly data: T } | null = null;

  /** `read`：答えを、使う形にする。`changed`：届いた・届かないと分かった。 */
  constructor(read: (got: Got) => T, changed: () => void) {
    [this.#read, this.#changed] = [read, changed];
  }

  /** いまの地図のデータ。まだなら、頼んで null。`path` が null なら、その地図には、無い。 */
  want(map: string, path: string | null, get: () => Promise<MapGot<Got>>): T | null {
    this.#at = { map, path };
    if (path === null) return null;
    const had = this.#asked.get(path);
    if (had === undefined || had.state === 'due') void this.#ask(map, path, get, had?.isLost ?? false);
    return this.of(map);
  }
  /** 持っていれば、その地図のデータ。頼まない。 */
  of(map: string): T | null {
    return this.#held?.map === map ? this.#held.data : null;
  }
  /** その地図で要ったものが、届かなかったか。 */
  isLostOn(map: string): boolean {
    return this.#at?.map === map && this.#at.path !== null && this.#asked.get(this.#at.path)?.isLost === true;
  }
  /** 届かなかったものを、次に要るとき、頼み直す。 */
  retry(): void {
    for (const one of this.#asked.values()) if (one.state === 'lost') one.state = 'due';
  }
  /** 全部を手放す。 */
  clear(): void {
    this.#asked.clear();
    [this.#at, this.#held] = [null, null];
  }

  async #ask(map: string, path: string, get: () => Promise<MapGot<Got>>, isLost: boolean): Promise<void> {
    const asked: Asked = { state: 'flying', isLost };
    this.#asked.set(path, asked);
    const got = await get();
    if (this.#asked.get(path) !== asked) return;
    // もう見ていない地図のもの。また見るときに、頼む（読んだものは、`Maps` が覚えている）。
    if (path !== this.#at?.path) {
      this.#asked.delete(path);
      return;
    }
    asked.isLost = got.type !== 'ok';
    asked.state = got.type === 'ok' ? 'ready' : 'lost';
    if (got.type === 'ok') {
      for (const [other, { state }] of this.#asked) if (state === 'ready' && other !== path) this.#asked.delete(other);
      this.#held = { map, data: this.#read(got.value) };
    }
    this.#changed();
  }
}
