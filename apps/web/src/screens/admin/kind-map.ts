// 敵の種類を見くらべるための、いまの地図を読む口（DK-0115・DK-0225）。入室の前の管理者には、端末の側（sync/assemble.ts）が無いので、ここで組み立てる。
import { neighborOriginOf } from '@eliterundb/domain';
import type { ApiClient } from '../../api/client.ts';
import { decode } from '../../map/decode.ts';
import { Maps, type MapsOptions } from '../../sync/maps.ts';
import { Materials, type Memory } from '../../sync/materials.ts';
import type { Clock } from '../../sync/runner.ts';
import { type Live, onMaps, recordOf } from './kind-rows.ts';

/** 読み終わるのを、待つ長さ（ミリ秒）。過ぎたら、読めなかったものとして、名前だけで見くらべる。 */
export const MAP_WAIT = 20_000;
/** 絵の縦横（画素）。 */
const SIDE = 128;
/** 読めなかった訳。stopped：地図の配信を止めている。nowhere：置き場所が、まだ無い。 */
export type NoMap = 'stopped' | 'nowhere' | 'unread';

type Options = { readonly client: ApiClient; readonly hostname?: string; readonly memory?: Memory; readonly clock?: Clock; readonly fetch?: NonNullable<MapsOptions['fetch']>; readonly open?: (blob: Blob) => Promise<ImageBitmap> };
function deviceMemory(): Memory {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
const systemClock: Clock = {
  now: () => Date.now(),
  after: (ms, run) => {
    const id = setTimeout(run, ms);
    return () => clearTimeout(id);
  },
};

export class KindMap {
  readonly #materials: Materials;
  readonly #maps: Maps;
  readonly #origin: string | null;
  readonly #clock: Clock;
  readonly #fetch: NonNullable<Options['fetch']>;
  readonly #open: NonNullable<Options['open']>;
  readonly #over = new AbortController();
  /** 道 → 頼んだ絵。届かなかったものは、覚えない。 */
  readonly #pictures = new Map<string, Promise<ImageBitmap | null>>();

  constructor({ client, hostname = location.hostname, memory = deviceMemory(), clock = systemClock, fetch = (url, init) => globalThis.fetch(url, init), open = (blob) => decode(blob, SIDE) }: Options) {
    this.#clock = clock;
    this.#fetch = fetch;
    this.#open = open;
    this.#origin = neighborOriginOf(hostname, 'mapdata');
    this.#materials = new Materials({ client, clock, memory, visible: () => document.visibilityState === 'visible' });
    this.#maps = new Maps({ materials: this.#materials, clock, memory, origin: this.#origin, fetch });
  }

  /** いまの地図。読めなければ、その訳。 */
  readonly read = (): Promise<Live | NoMap> => this.#within<Live | NoMap>(MAP_WAIT, this.#read(), 'unread');
  /** ms までに終わらなければ、instead。 */
  async #within<T>(ms: number, work: Promise<T>, instead: T): Promise<T> {
    let cancel = () => {};
    const late = new Promise<T>((done) => {
      cancel = this.#clock.after(ms, () => done(instead));
    });
    return Promise.race([work, late]).finally(cancel);
  }
  async #read(): Promise<Live | NoMap> {
    await this.#materials.open();
    if (!this.#materials.on('map')) return 'stopped';
    if (this.#origin === null) return 'nowhere';
    await this.#maps.open();
    const shown = this.#maps.shown();
    if (shown.state !== 'ready') return shown.state === 'stopped' ? 'stopped' : 'unread';
    const [record, ...lists] = await Promise.all([this.#within(MAP_WAIT / 2, this.#record(), null), ...shown.maps.map(this.#maps.enemies)]);
    const values = lists.flatMap((got) => (got.type === 'ok' ? [got.value] : []));
    return values.length < lists.length ? 'unread' : { kinds: onMaps(values), record: recordOf(record) };
  }
  /** 地図のデータを作る道具の記録。読めなければ、null。 */
  async #record(): Promise<unknown> {
    try {
      const reply = await this.#fetch(`${this.#origin}/make.json`, { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', signal: this.#over.signal });
      return reply.status === 200 ? await reply.json() : null;
    } catch {
      return null;
    }
  }

  /** 絵を1枚。同じ絵は、1度だけ頼む。届かなければ、null。 */
  readonly picture = (path: string): Promise<ImageBitmap | null> => {
    const asked = this.#pictures.get(path) ?? this.#picture(path);
    this.#pictures.set(path, asked);
    return asked;
  };
  async #picture(path: string): Promise<ImageBitmap | null> {
    const got = await this.#maps.picture(path, this.#over.signal);
    const picture = got.type === 'ok' ? await this.#open(got.value).catch(() => null) : null;
    if (picture === null) this.#pictures.delete(path);
    return picture;
  }
  /** 届かなかった絵が、届くかもしれなくなったら、呼ぶ。 */
  readonly subscribe = (heard: () => void) => this.#maps.subscribe(heard);

  close() {
    this.#over.abort();
    this.#materials.close();
    for (const asked of this.#pictures.values()) void asked.then((picture) => picture?.close());
    this.#pictures.clear();
  }
}
