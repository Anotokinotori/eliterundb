// 読んだ地図の絵を、持っておく棚（DK-0175）。DOM を知らない：取り方と解き方は、渡す。
//
// - 要る絵の一覧（取る順）を渡すと、はじめから `AT_ONCE` 枚ずつ取る。一覧から外れたものは、途中でやめる。
// - 持てる場所には、限りがある。越えたら、一覧に無いもののうち、いちばん長く描いていないものから捨てる。捨てた絵は、すぐ閉じる。
//   一覧だけで越えるなら、後ろのもの（まわりの絵）は、取らない。
// - 取れなかった絵は、覚えておいて、`retry` を呼ばれるまで、もう頼まない（いつ頼み直すかは、地図のデータの側が決める）。
import type { MapGot } from '../sync/maps.ts';
import type { Wanted } from './cells.ts';

/** 解いた絵（ImageBitmap）のうち、棚が使う口。 */
export interface Bitmap {
  readonly width: number;
  readonly height: number;
  close(): void;
}
export interface ShelfOptions<T extends Bitmap> {
  readonly picture: (path: string, signal: AbortSignal) => Promise<MapGot<Blob>>;
  readonly decode: (blob: Blob, side: number | undefined) => Promise<T>;
  /** 絵が増えた・取れなかったと分かった。 */
  readonly changed: () => void;
  readonly most?: number;
}

/** 解いた絵の全部で、使ってよい場所（バイト）。4K の画面いっぱいと、まわりの1マスが、入る。 */
export const SHELF_BYTES = 150_000_000;
const AT_ONCE = 8;

type Item<T> = { readonly state: 'flying'; readonly stop: AbortController } | { readonly state: 'ready'; readonly bitmap: T; readonly bytes: number; since: number | null } | { readonly state: 'failed' };

export class Shelf<T extends Bitmap> {
  readonly #options: ShelfOptions<T>;
  readonly #most: number;
  /** 描いた順（いちばん後に描いたものが、終わり）。 */
  readonly #items = new Map<string, Item<T>>();
  #wanted: readonly Wanted[] = [];
  #keys = new Set<string>();
  #bytes = 0;
  #flying = 0;

  constructor(options: ShelfOptions<T>) {
    this.#options = options;
    this.#most = options.most ?? SHELF_BYTES;
  }

  /** 使っている場所（バイト）。 */
  get bytes(): number {
    return this.#bytes;
  }

  /** 描く絵。まだ無ければ null。`now`：いまの時刻。`age`：はじめて描いてからの長さ。 */
  take(key: string, now: number): { readonly bitmap: T; readonly age: number } | null {
    const item = this.#items.get(key);
    if (item?.state !== 'ready') return null;
    item.since ??= now;
    this.#items.delete(key);
    this.#items.set(key, item);
    return { bitmap: item.bitmap, age: Math.max(0, now - item.since) }; // こまの始まりの時刻は、前に描いたときより、少し前のことがある
  }

  /** 要る絵の全部を、取る順に渡す。 */
  want(wanted: readonly Wanted[]): void {
    this.#wanted = wanted;
    this.#keys = new Set(wanted.map(({ key }) => key));
    for (const [key, item] of this.#items) if (item.state === 'flying' && !this.#keys.has(key)) this.#drop(key, item);
    this.#fill();
  }

  /** 取れなかった絵を、もう1度、頼む。 */
  retry(): void {
    for (const [key, { state }] of this.#items) if (state === 'failed') this.#items.delete(key);
    this.#fill();
  }

  /** この絵たちのうち、1枚でもあるか（`ready`）。どれも、取れないと分かっているか（`lost`）。 */
  stateOf(keys: readonly string[]): 'ready' | 'lost' | 'waiting' {
    const states = keys.map((key) => this.#items.get(key)?.state);
    return states.includes('ready') ? 'ready' : states.every((state) => state === 'failed') ? 'lost' : 'waiting';
  }

  /** この絵たちの全部が、届いたか、取れないと分かったか。 */
  isSettled(keys: readonly string[]): boolean {
    return keys.every((key) => (this.#items.get(key)?.state ?? 'flying') !== 'flying');
  }

  /** 全部を捨てる。 */
  clear(): void {
    this.#wanted = [];
    this.#keys = new Set();
    for (const [key, item] of this.#items) this.#drop(key, item);
  }

  #drop(key: string, item: Item<T>): void {
    this.#items.delete(key);
    if (item.state === 'flying') {
      this.#flying--;
      item.stop.abort();
    } else if (item.state === 'ready') {
      this.#bytes -= item.bytes;
      item.bitmap.close();
    }
  }

  #fill(): void {
    for (const want of this.#wanted) {
      if (this.#flying >= AT_ONCE) return;
      if (this.#items.has(want.key)) continue;
      if (!this.#trim(this.#most - 1)) return;
      void this.#fetch(want);
    }
  }

  /** 一覧に無い絵を、`most` に収まるまで捨てる。返すもの：収まったか。 */
  #trim(most: number): boolean {
    for (const [key, item] of this.#items) {
      if (this.#bytes <= most) return true;
      if (item.state === 'ready' && !this.#keys.has(key)) this.#drop(key, item);
    }
    return this.#bytes <= most;
  }

  async #fetch({ key, path, side }: Wanted): Promise<void> {
    const item: Item<T> = { state: 'flying', stop: new AbortController() };
    this.#items.set(key, item);
    this.#flying++;
    let bitmap: T | null = null;
    try {
      const got = await this.#options.picture(path, item.stop.signal);
      if (got.type === 'ok' && this.#items.get(key) === item) bitmap = await this.#options.decode(got.value, side);
    } catch {
      // 解けない絵は、取れなかったのと、同じに扱う。
    }
    // 待っているあいだに、要らなくなった。
    if (this.#items.get(key) !== item) {
      bitmap?.close();
      return;
    }
    this.#flying--;
    this.#items.delete(key);
    if (bitmap === null) this.#items.set(key, { state: 'failed' });
    else {
      const bytes = bitmap.width * bitmap.height * 4;
      this.#items.set(key, { state: 'ready', bitmap, bytes, since: null });
      this.#bytes += bytes;
      this.#trim(this.#most);
    }
    this.#fill();
    this.#options.changed();
  }
}
