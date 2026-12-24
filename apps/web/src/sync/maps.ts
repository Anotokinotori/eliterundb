// 地図の絵とデータの、画面の側（DK-0113・DK-0115。TIME-DEC-0019・0020・0025@r2・0027）。
//
// 画面とルートの計算は、ここから引く。どの口も、投げない。
// - `shown()`：地図の一覧。`state` が `ready` のほかなら、地図の絵は、出せない（ルートの順と名前は、ルートが持つ写しで、出せる。DK-0036）。
// - `floors`・`warps`・`enemies`：一覧の1枚（`MapEntry`）の、階・ワープ・敵の印。
// - `picture`：絵を1枚（タイル〔場所は `mapCellAt` で引く〕・階・敵の種類）。中身を返すので、`createImageBitmap` に渡して描ける。
// - 一覧のほかは、名前に中身の印が入っている。ブラウザが、控えから返すので、2度めは、通信が出ない。
// - 答えの大きさには、種類ごとに、上限がある（`MAPS_MAX_BYTES`）。数えながら読み、越えたら、そこで切る。絵は、渡す前に、頭に書いてある縦横を見る
//   （タイルは、256 四方だけ）。上限を越えたもの・形の違うものは、届かなかったのと、同じに扱う（DK-0122）。
// - つながらないときは、一覧も、ブラウザの控えから読む（期限が切れていても。`force-cache`）。控えに無いものは、`offline`。
// - 無い、と返ってきたら（一覧が、古い。載せた直後の、短いあいだの 404 も）、控えを使わずに、もう1度だけ頼む（ブラウザが、404 も控えるため）。
//   それでも無ければ、`missing`。
// - `missing` か `offline` のあとは、間をあけて、一覧を取り直し、中身が同じでも、`subscribe` で知らせる（引き直せば、届くかもしれない）。まだ
//   引けなければ、間を、2倍ずつあける。画面に戻った・つながった・地図を開き直したときは、待たずに知らせる。
// - 配信を止めていれば（materials.ts の `map`）、何も取りに行かず、手元にあるものも、返さない。止めたら、読んだものを忘れて、戻ったときに、
//   取り直す（止めているあいだに、直したものを載せ直しているかもしれない）。
// - 止まっているのを見た端末では、戻ったあとも、置き場所から新しい一覧が届くまで、何も返さない（ブラウザの控えにあるのは、一覧も絵も、
//   直す前のものかもしれない）。開き直した画面にも効くように、端末に覚える。
import { MAP_INDEX_PATH, type MapEnemies, mapEnemiesSchema, type MapEntry, type MapFloors, mapFloorsSchema, type MapIndex, mapIndexSchema, type MapWarps, mapWarpsSchema, MAP_TILE_SIDE } from '@eliterundb/domain';
import { type Materials, type Memory, noteIn } from './materials.ts';
import type { Clock } from './runner.ts';
import { webpSizeOf } from './webp.ts';

/** 一覧が、これより古ければ、画面に戻ったときに、取り直す。 */
export const MAPS_STALE_MS = 60 * 60_000;
/** 引けなかったあと、一覧を取り直すときの、はじめの（いちばん短い）間。 */
export const MAPS_GAP_MS = 60_000;
/** 1回の通信の、時間の上限。 */
export const MAPS_TIMEOUT_MS = 30_000;
/**
 * 1つの答えの、大きさの上限（バイト。圧縮を解いたあと）。今の、いちばん大きいもの：一覧 2.9 万・タイル 2.5 万・階の絵 46 万。`data`（階・ワープ・
 * 敵の印）は、1つの地図の印が、数の上限（mapData.ts の `MAP_LIMITS`）まで増えても、収まる。
 */
export const MAPS_MAX_BYTES = { index: 1_000_000, data: 4_000_000, tile: 300_000, picture: 3_000_000 } as const;
/** 絵の縦横の上限（画素）。作る道具（apps/mapdata/src/shrink.ts）が受け取る、元の絵の上限と、同じ。 */
export const MAPS_PICTURE_SIDE = 6000;

/** 今の一覧。`waiting`：まだ聞いていないか、答えを待っている。`offline`：届かず、控えにも無い。 */
export type MapsShown = { readonly state: 'ready'; readonly maps: MapIndex['maps'] } | { readonly state: 'waiting' | 'offline' | 'stopped' };

/**
 * 引いた答え。`missing`：置き場所に、無い。`offline`：届かない（止めたあと、新しい一覧が届く前に、前の一覧の道で引いたときも）。どちらも、
 * `subscribe` の知らせが来たら、今の一覧で引き直す。`cancelled`：呼んだ側が、やめた。
 */
export type MapGot<T> = { readonly type: 'ok'; readonly value: T } | { readonly type: 'stopped' | 'missing' | 'offline' | 'cancelled' };

export interface MapsOptions {
  readonly materials: Pick<Materials, 'on' | 'subscribe'>;
  readonly clock: Clock;
  readonly memory: Memory;
  /** 置き場所の出どころ（neighbor.ts の `neighborOriginOf`）。null なら、何も取りに行かない。 */
  readonly origin: string | null;
  /** 通信（省けば、ブラウザの fetch）。 */
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}

interface Parser<T> {
  readonly safeParse: (value: unknown) => { readonly success: boolean; readonly data?: T | undefined };
}

/** 答えの中身。数えながら読み、`max` を越えたら、そこで受け取りをやめて、投げる（大きさの名乗りが、無くても、違っていても）。 */
async function bytesWithin(response: Response, max: number): Promise<Uint8Array<ArrayBuffer>> {
  const reader = response.body?.getReader();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  for (let part = await reader?.read(); part?.value !== undefined; part = await reader?.read()) {
    size += part.value.length;
    if (size > max) {
      // 投げると、呼んだ側（`#once`）が、通信を切る。
      throw new TypeError('大きすぎる');
    }
    parts.push(part.value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}

const textWithin = async (response: Response, max: number): Promise<string> => new TextDecoder().decode(await bytesWithin(response, max));

/** 絵を1枚。WebP でない・縦横が、おかしいものは、投げる。 */
async function pictureIn(response: Response, isTile: boolean): Promise<Blob> {
  const data = await bytesWithin(response, isTile ? MAPS_MAX_BYTES.tile : MAPS_MAX_BYTES.picture);
  const size = webpSizeOf(data);
  const fits = size !== null && (isTile ? size.width === MAP_TILE_SIDE && size.height === MAP_TILE_SIDE : Math.max(size.width, size.height) <= MAPS_PICTURE_SIDE);
  if (!fits) throw new TypeError('絵の形が、違う');
  return new Blob([data], { type: 'image/webp' });
}

export class Maps {
  readonly #options: MapsOptions;
  readonly #origin: string | null;
  readonly #fetch: NonNullable<MapsOptions['fetch']>;
  readonly #note: ReturnType<typeof noteIn>;
  readonly #heard = new Set<() => void>();
  /** 読み終えたデータ（道 → 中身）。 */
  readonly #data = new Map<string, unknown>();
  #index: { readonly text: string; readonly maps: MapIndex['maps'] } | null = null;
  #lost = false;
  #shown: MapsShown | null = null;
  /** 一覧を、置き場所が答えた時刻と、さいごに取りに行った時刻。 */
  #at: number | null = null;
  #tried: number | null = null;
  #asking: Promise<void> | null = null;
  #opened = false;
  /** 引けなかったものがあって、まだ知らせていないか。 */
  #owed = false;
  /** 間があくのを待っている、取り直しの予定を、取り消す。 */
  #unplan: (() => void) | null = null;
  /** 引けなかったとき、前に一覧を取りに行ってから、あける間。引けないものが続くあいだは、2倍ずつ（`MAPS_STALE_MS` まで）。 */
  #gap = MAPS_GAP_MS;
  /** 引いている途中の数。 */
  #flying = 0;
  /** 止まっているのを見てから、新しい一覧が、まだ届いていないか。 */
  #past: boolean;

  constructor(options: MapsOptions) {
    this.#options = options;
    this.#origin = options.origin;
    this.#fetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
    this.#note = noteIn(options.memory, 'eliterundb:map-list', 'past');
    // 前の画面が見た「止まっている」だけが、残っているときも、同じに扱う（戻ったと聞いたときに、覚える）。
    this.#past = this.#note.on() || !options.materials.on('map');
    // 画面を閉じていても効くように、`subscribe` を待たない（ほかの聞き手より、先に呼ばれる）。
    options.materials.subscribe(() => {
      if (!options.materials.on('map')) {
        this.#index = null;
        this.#lost = false;
        this.#at = null;
        this.#asking = null;
        this.#owed = false;
        this.#unplan?.();
        this.#data.clear();
        this.#past = true;
        this.#note.set(true);
        return;
      }
      // ほかのタブに、先に新しい一覧が届いて、覚えを消していても、この画面に届くまでは、覚えておく。
      if (this.#past) this.#note.set(true);
      if (this.#opened && this.#index === null) void this.#ask();
    });
  }

  /** 今の一覧。変わるまで、同じ値を返す（React の `useSyncExternalStore` に、`subscribe` と一緒に渡せる）。 */
  readonly shown = (): MapsShown => {
    const state = !this.#options.materials.on('map') ? 'stopped' : this.#index !== null ? 'ready' : this.#lost ? 'offline' : 'waiting';
    const same = this.#shown?.state === state && (this.#shown.state !== 'ready' || this.#shown.maps === this.#index?.maps);
    if (!same || this.#shown === null) this.#shown = state === 'ready' && this.#index !== null ? { state, maps: this.#index.maps } : { state: state as 'waiting' };
    return this.#shown;
  };

  /** 一覧か、止めているかが変わったら、呼ぶ（変わっていないのに、呼ぶこともある。値は、同じまま）。返す関数で、やめる。 */
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#heard.add(heard);
    const forget = this.#options.materials.subscribe(heard);
    return () => {
      this.#heard.delete(heard);
      forget();
    };
  };

  /** 使い始める（地図を出す画面を開いたとき。何度呼んでもよい）。使うまでは、要求を出さない。 */
  readonly open = (): Promise<void> => {
    this.#opened = true;
    return this.wake();
  };

  /** 画面に戻った・つながった。使い始めていて、一覧が古いか、まだ届いていなければ、取り直す。引けなかったものがあれば、間を待たずに、知らせる。 */
  readonly wake = async (): Promise<void> => {
    if (!this.#opened) return;
    this.#gap = MAPS_GAP_MS;
    const stale = (): boolean => this.#due(MAPS_STALE_MS, this.#at);
    // 返っていない問いは、つながる前に出したものかもしれない。届かずに終われば、もう1度聞く。
    if (stale() && this.#asking !== null) await this.#asking;
    if (stale()) await this.#ask();
    // 一覧が変わっていれば、もう知らせてある。
    if (this.#owed) this.#tell();
  };

  readonly floors = (map: MapEntry): Promise<MapGot<MapFloors>> => this.#json(map.floors, mapFloorsSchema);
  readonly warps = (map: MapEntry): Promise<MapGot<MapWarps>> => this.#json(map.warps, mapWarpsSchema);
  /** 敵の印。まだ1度も組めていない地図では、空。 */
  readonly enemies = (map: MapEntry): Promise<MapGot<MapEnemies>> => (map.enemies === null ? Promise.resolve(this.#options.materials.on('map') ? { type: 'ok', value: { kinds: [] } } : { type: 'stopped' }) : this.#json(map.enemies, mapEnemiesSchema));

  /** 絵を1枚。`signal`：要らなくなったら（画面の外へ出た）、やめる。 */
  readonly picture = (path: string, signal?: AbortSignal): Promise<MapGot<Blob>> => this.#get(path, (response) => pictureIn(response, path.startsWith('/tiles/')), signal);

  async #json<T>(path: string, schema: Parser<T>): Promise<MapGot<T>> {
    if (this.#options.materials.on('map') && this.#data.has(path)) return { type: 'ok', value: this.#data.get(path) as T };
    const got = await this.#get(path, async (response) => {
      const read = schema.safeParse(JSON.parse(await textWithin(response, MAPS_MAX_BYTES.data)));
      // 読めない中身は、途中の何か（つなぐ前の案内のページなど）が、代わりに答えたもの。届かなかったのと、同じに扱う。
      if (!read.success) throw new TypeError(path);
      return read.data as T;
    });
    if (got.type === 'ok') this.#data.set(path, got.value);
    return got;
  }

  async #get<T>(path: string, read: (response: Response) => Promise<T>, signal?: AbortSignal): Promise<MapGot<T>> {
    const off = (): MapGot<T> | null => (!this.#options.materials.on('map') ? { type: 'stopped' } : signal?.aborted === true ? { type: 'cancelled' } : this.#past ? { type: 'offline' } : null);
    const first = off();
    if (first !== null) return first;
    if (this.#origin === null) return { type: 'offline' };
    this.#flying++;
    try {
      for (const cache of ['default', 'reload'] as const) {
        const got = await this.#once(path, cache, read, signal);
        // 待っているあいだに、止まったか・要らなくなったかもしれない。
        const now = off();
        if (now !== null) return now;
        if (got === 'missing') continue;
        if (got !== null) return { type: 'ok', value: got.value };
        this.#again();
        return { type: 'offline' };
      }
      this.#again();
      return { type: 'missing' };
    } finally {
      this.#flying--;
      // 引けないものが、無くなった。
      if (this.#flying === 0 && !this.#owed) this.#gap = MAPS_GAP_MS;
    }
  }

  /**
   * 引けなかった。一覧を取り直して、中身が同じでも、知らせる（載せた直後の、短いあいだの 404 や、通信切れなら、引き直せば、届く）。前に取りに
   * 行ってから、間が短ければ、間があくまで待つ。待っているあいだに、また会っても、1度だけ。
   */
  #again(): void {
    if (this.#owed) return;
    this.#owed = true;
    const again = async (): Promise<void> => {
      await this.#ask();
      // 一覧が変わったか、そのあいだに画面に戻っていれば、もう知らせてある。
      if (this.#owed) this.#tell();
    };
    if (this.#due(this.#gap, this.#tried)) void again();
    else {
      this.#unplan = this.#options.clock.after(this.#gap - (this.#options.clock.now() - (this.#tried ?? 0)), () => {
        this.#gap = Math.min(2 * this.#gap, MAPS_STALE_MS);
        void again();
      });
    }
  }

  /** 1回だけ頼む。届かない・おかしな答えは、null。 */
  async #once<T>(path: string, cache: RequestCache, read: (response: Response) => Promise<T>, signal?: AbortSignal): Promise<{ readonly value: T } | 'missing' | null> {
    const flight = new AbortController();
    const stop = (): void => flight.abort();
    const cancel = this.#options.clock.after(MAPS_TIMEOUT_MS, stop);
    signal?.addEventListener('abort', stop);
    try {
      const response = await this.#fetch(`${this.#origin}${path}`, { cache, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: flight.signal });
      if (response.status === 404) return 'missing';
      return response.status === 200 ? { value: await read(response) } : null;
    } catch {
      return null;
    } finally {
      cancel();
      // 読み終えていないもの（大きすぎる・おかしな答え）は、ここで切る。
      flight.abort();
      signal?.removeEventListener('abort', stop);
    }
  }

  /** `at` から、`ms` たったか。先の時刻は（時計が戻った）、たったものとして扱う。 */
  #due(ms: number, at: number | null): boolean {
    const now = this.#options.clock.now();
    return at === null || at > now || now - at >= ms;
  }

  #ask(): Promise<void> {
    if (this.#asking !== null) return this.#asking;
    // 止まっているあいだは、取りに行かない（戻ったときに、取る）。
    if (!this.#options.materials.on('map')) return Promise.resolve();
    const asking: Promise<void> = this.#read(() => this.#asking === asking).finally(() => {
      if (this.#asking === asking) this.#asking = null;
    });
    this.#asking = asking;
    return asking;
  }

  /** 一覧を取り直す。`wanted`：まだ要るか（頼んだあとに止められたら、答えを使わない）。 */
  async #read(wanted: () => boolean): Promise<void> {
    if (this.#origin === null) {
      this.#set(null);
      return;
    }
    const now = this.#options.clock.now();
    this.#tried = now;
    const text = (response: Response): Promise<string> => textWithin(response, MAPS_MAX_BYTES.index);
    const parsed = (got: { readonly value: string } | 'missing' | null): { readonly text: string; readonly maps: MapIndex['maps'] } | null => {
      if (got === null || got === 'missing') return null;
      try {
        const index = mapIndexSchema.safeParse(JSON.parse(got.value)).data;
        return index === undefined ? null : { text: got.value, maps: index.maps };
      } catch {
        return null;
      }
    };
    const fresh = parsed(await this.#once(MAP_INDEX_PATH, 'default', text));
    // 届かなければ、ブラウザの控えを、期限が切れていても、使う。
    const index = fresh ?? this.#index ?? (this.#past ? null : parsed(await this.#once(MAP_INDEX_PATH, 'force-cache', text)));
    if (!wanted()) return;
    if (fresh !== null) {
      this.#at = now;
      // 覚えを消すのは、止まっているのを知っているタブだけ（知らないタブが取った一覧は、止める前のものかもしれない）。
      if (this.#past) this.#note.set(false);
      this.#past = false;
    }
    this.#set(index);
  }

  #set(index: { readonly text: string; readonly maps: MapIndex['maps'] } | null): void {
    const lost = index === null;
    if (lost === this.#lost && index?.text === this.#index?.text) return;
    this.#gap = MAPS_GAP_MS;
    this.#lost = lost;
    this.#index = index?.text === this.#index?.text ? this.#index : index;
    this.#tell();
  }

  #tell(): void {
    this.#owed = false;
    this.#unplan?.();
    for (const heard of this.#heard) {
      // 聞き手の誤りで、ほかの聞き手を、止めない。
      try {
        heard();
      } catch (error) {
        console.error(error);
      }
    }
  }
}
