// ゲームの中のもの（キャラ・武器・聖遺物のセット）の表の、端末の側（DK-0099。UI-DEC-0069）。
//
// 表は、画面のコードが持つ、はじめの表に、サーバーが答える、管理者の承認した分を重ねたもの。承認した分は、端末の保存に覚える。
// - つながらない・サーバーが休んでいる・保存が使えないときも、引ける（覚えている分まで。覚えが無ければ、はじめの表だけ）。どの口も、投げない。
// - 取りに行くのは、覚えが `CATALOG_STALE_MS` より古いとき（`open`・`wake`）と、表に無い名前や、違う版に会ったとき（`seek`）。
//   どちらも、前に取りに行ってから `CATALOG_GAP_MS` のあいだは、行かない（表に無い名前が、いくつ並んでも、要求は1つ）。
//   前のが、届かずに終わったあと（サーバーの不調も、ここに入る。`ask` の `offline`）の `wake` だけは、間を置かない（つながったことは、1度しか知らされない）。
// - 画像の配信が、止まっていて戻ったとき（`renew`。pictures.ts）は、覚えが新しくても、間も見ずに、取り直す。
// - 同期を選んでいない人も、使う（本人のデータは、送らない）。
// - 覚えるのは、サーバーが答えたままの行。読めない行（この画面の知らない形）は、引くときに飛ばすので、画面が新しくなれば、読める。
import { type Catalog, catalogEntrySchema, catalogOf, catalogVersionOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { ask } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import { CATALOG, type CatalogRow, type LocalDb } from '../store/db.ts';
import type { Clock } from './runner.ts';

/** 覚えが、これより古ければ、取り直す。 */
export const CATALOG_STALE_MS = 6 * 60 * 60_000;
/** 取りに行ってから、次に取りに行くまでの、いちばん短い間。 */
export const CATALOG_GAP_MS = 10 * 60_000;
/** 1回の通信の、時間の上限。 */
export const CATALOG_TIMEOUT_MS = 30_000;

/** 今、引ける表。`version` は、サーバーの言う、表の版（まだ、1度も受け取っていなければ、null）。 */
export interface CatalogShown {
  readonly version: string | null;
  readonly catalog: Catalog;
}

export interface CatalogShelfOptions {
  readonly db: Pick<LocalDb, 'catalog'>;
  readonly client: ApiClient;
  readonly clock: Clock;
}

/** 受け取った答えが、表の形か（行の形は、引くときに、1つずつ見る）。 */
function isAnswer(body: unknown): body is Pick<CatalogRow, 'version' | 'entries'> {
  const { version, entries } = (body ?? {}) as Partial<Record<keyof CatalogRow, unknown>>;
  return typeof version === 'string' && Array.isArray(entries);
}

export class CatalogShelf {
  readonly #options: CatalogShelfOptions;
  readonly #heard = new Set<() => void>();
  #shown: CatalogShown = { version: null, catalog: catalogOf(CATALOG_BASE) };
  /** 今の中身を、サーバーに聞いた時刻と、さいごに取りに行った時刻（うまくいかなかった分も）と、それが、届かずに終わったか。 */
  #at: number | null = null;
  #tried: number | null = null;
  #unreached = false;
  #opened = false;
  #tail: Promise<void> = Promise.resolve();

  constructor(options: CatalogShelfOptions) {
    this.#options = options;
  }

  /** 今、引ける表。中身が変わるまで、同じ値を返す（React の `useSyncExternalStore` に、`subscribe` と一緒に渡せる）。 */
  readonly shown = (): CatalogShown => this.#shown;

  /** 表が変わったら、呼ぶ。返す関数で、やめる。 */
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };

  /** 使い始める（画面を読み込んだとき）。覚えを読み、古ければ、取りに行く。 */
  readonly open = (): Promise<void> => {
    this.#opened = true;
    return this.#queue(CATALOG_STALE_MS);
  };

  /** 画面に戻った・つながった。使い始めていれば、古いときに、取りに行く。 */
  readonly wake = (): Promise<void> => (this.#opened ? this.#queue(CATALOG_STALE_MS, this.#options.clock.now()) : Promise.resolve());

  /** 表に無い名前か、持っている版と違う版（サーバーの計算した答えに添えたもの）に会った。覚えが古くなくても、取りに行く。 */
  readonly seek = (): Promise<void> => this.#queue(CATALOG_GAP_MS);

  /**
   * 覚えの古さも、間も見ずに、取り直す（取りに行くのは、必ず、呼ばれたあと）。`same`：届いて、サーバーの表が、この画面の表と、はじめの表まで
   * 同じ。`unkept`：同じだが、端末に、覚えられなかった（前に覚えた表が、残っているかもしれない）。`old`：届いたが、この画面のコードの持つ、
   * はじめの表が、サーバーと違う（読み込み直せば、そろう）。`offline`：届かない・読めない。
   */
  readonly renew = (): Promise<'same' | 'unkept' | 'old' | 'offline'> => {
    const renewed = this.#tail.then(async () => {
      const got = await this.#fetch();
      if (got === null) return 'offline';
      const mine = await catalogVersionOf(CATALOG_BASE, got.row.entries).catch(() => null);
      return mine !== got.row.version ? 'old' : got.kept ? 'same' : 'unkept';
    });
    this.#tail = renewed.then(() => undefined);
    return renewed;
  };

  /** 1つずつ、順に済ませる。`wokenAt`：`wake` を呼ばれた時刻。 */
  #queue(staleMs: number, wokenAt?: number): Promise<void> {
    this.#tail = this.#tail.then(() => this.#step(staleMs, wokenAt));
    return this.#tail;
  }

  /** 取りに行く時か。先の時刻は（時計が戻った）、古いものとして扱う。 */
  #due(staleMs: number, wokenAt?: number): boolean {
    const now = this.#options.clock.now();
    const within = (at: number | null, ms: number): boolean => at !== null && at <= now && now - at < ms;
    // 届かずに終わった分は、呼ばれたあとに始めたものでなければ、間に数えない（待っているあいだに、何度呼ばれても、あと1回で済む）。
    const again = wokenAt !== undefined && this.#unreached && this.#tried !== null && this.#tried < wokenAt;
    return !within(this.#at, staleMs) && (again || !within(this.#tried, CATALOG_GAP_MS));
  }

  async #step(staleMs: number, wokenAt?: number): Promise<void> {
    if (!this.#due(staleMs, wokenAt)) return;
    // ほかのタブが、取り終えているかもしれない。
    const held = await this.#options.db.catalog.get(CATALOG).catch(() => undefined);
    if (held !== undefined && isAnswer(held) && (this.#at === null || held.at > this.#at)) this.#show(held);
    if (this.#due(staleMs, wokenAt)) await this.#fetch();
  }

  /** 取りに行き、差し替えて、覚える。届かない・読めないなら、null。`kept`：端末に、覚えられたか。 */
  async #fetch(): Promise<{ readonly row: CatalogRow; readonly kept: boolean } | null> {
    const { db, client, clock } = this.#options;
    const at = clock.now();
    this.#tried = at;
    const flight = new AbortController();
    const cancel = clock.after(CATALOG_TIMEOUT_MS, () => flight.abort());
    const reply = await ask(() => client.api.catalog.$get(undefined, { init: { signal: flight.signal } })).finally(cancel);
    this.#unreached = reply.type === 'offline';
    const body: unknown = reply.type === 'ok' ? reply.body : null;
    if (!isAnswer(body)) return null;
    const row: CatalogRow = { name: CATALOG, at, version: body.version, entries: body.entries };
    this.#show(row);
    // 覚えられなくても、このタブでは、使える。
    const kept = await db.catalog.put(row).then(
      () => true,
      () => false,
    );
    return { row, kept };
  }

  /** 中身を差し替える。版が同じなら、中身も同じなので、知らせない。 */
  #show({ at, version, entries }: CatalogRow): void {
    this.#at = at;
    if (version === this.#shown.version) return;
    this.#shown = { version, catalog: catalogOf(CATALOG_BASE, entries.flatMap((entry) => catalogEntrySchema.safeParse(entry).data ?? [])) };
    for (const heard of this.#heard) {
      // 聞き手の誤りで、あとの取りに行く分を、止めない。
      try {
        heard();
      } catch (error) {
        console.error(error);
      }
    }
  }
}
