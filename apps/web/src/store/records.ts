// 機能が、本人の作業データを、読む・書く口（DK-0059）。
//
// 種類の名前から、値の型が決まる（`SyncValues`。`SYNC_KINDS` から導く）。
// - 書くときは、種類の形の確かめに通してから、入れ物（`DeviceStore`。DK-0057）に渡す。通らない値は、書かずに、投げる。
//   ID は、値から決まる（呼ぶ側は、渡さない）。
// - 読むときは、確かめ直さない。端末の保存に入っているのは、ここを通った値か、サーバーの答えで、形の確かめを通った値だけ。
// - 画面が、変わるたびに読み直すには、Dexie の `liveQuery` で、ここの読む関数を包む見込み（試験の環境では、動きを確かめられていない。画面を作るときに、実機で確かめる）。
// 何が残り、何が負けるか・いつ送るかは、ここでは決めない（入れ物と、回す仕掛け）。
import { kindOf, SYNC_KINDS, type Json, type JsonObject, type SyncKindName, type SyncValues } from '@eliterundb/sync';
import { Dexie } from 'dexie';
import type { LocalDb } from './db.ts';
import type { DeviceStore } from './sync-store.ts';

/** 書こうとした値が、種類の形に合わなかった。 */
export class InvalidRecordError extends Error {
  readonly kind: SyncKindName;

  constructor(kind: SyncKindName) {
    super(`The value does not fit the kind "${kind}".`);
    this.name = 'InvalidRecordError';
    this.kind = kind;
  }
}

// 保存に入っている値を、その種類の型として読む（形は、入れるときに、確かめてある）。
function read<Name extends SyncKindName>(value: JsonObject): SyncValues[Name] {
  return value as unknown as SyncValues[Name];
}

/** 本人の作業データを、種類ごとの型で、読む・書く。 */
export class Records {
  readonly #db: LocalDb;
  readonly #store: Pick<DeviceStore, 'edit' | 'erase'>;
  readonly #now: () => number;

  /** `now` は、消した時刻（ごみ箱に入れた時刻）を決める時計。 */
  constructor(db: LocalDb, store: Pick<DeviceStore, 'edit' | 'erase'>, now: () => number = () => Date.now()) {
    this.#db = db;
    this.#store = store;
    this.#now = now;
  }

  /** 1件を読む。無い・消してあるなら、undefined。 */
  async get<Name extends SyncKindName>(kind: Name, id: string): Promise<SyncValues[Name] | undefined> {
    const row = await this.#db.items.get([kind, id]);
    return row === undefined || row.value === null ? undefined : read<Name>(row.value);
  }

  /** その種類の全部を読む（消してあるものは、除く）。ID の順。 */
  async list<Name extends SyncKindName>(kind: Name): Promise<SyncValues[Name][]> {
    const rows = await this.#db.items
      .where('[kind+id]')
      .between([kind, Dexie.minKey], [kind, Dexie.maxKey])
      .toArray();
    return rows.flatMap((row) => (row.value === null ? [] : [read<Name>(row.value)]));
  }

  /**
   * 1件を作る・書き換える。ID は、値から決まる（その ID を返す）。
   * 形が、種類に合わなければ（知らない種類の名前も）、書かずに、`InvalidRecordError` を投げる。
   * 保存するのは、JSON の値だけでできた写し（`undefined` の項目は、落ちる）。JSON の値でないもの
   * （有限でない数・並びの中の `undefined` と穴・日付や、型で包んだ数 など、ふつうでないオブジェクト・関数）があれば、合わないものとして、断る。
   */
  async put<Name extends SyncKindName>(kind: Name, value: SyncValues[Name]): Promise<string> {
    // 型を外して、知らない名前を渡されても、同じ誤りにする。
    const rule = kindOf(SYNC_KINDS, kind);
    const json = rule === undefined ? null : toJson(value);
    const id = rule === undefined || json === null ? null : rule.idOf(json);
    if (json === null || id === null) throw new InvalidRecordError(kind);
    await this.#store.edit(kind, id, json);
    return id;
  }

  /** 1件を消す（中身は、ごみ箱へ）。無ければ、何もしない。 */
  async remove(kind: SyncKindName, id: string): Promise<void> {
    await this.#store.erase(kind, id, this.#now());
  }
}

// 値を、JSON の値だけでできた写しにする（JSON の値でないものがある・いちばん外が、名前と値の組でない、なら null）。
// `JSON.stringify` には、通さない。有限でない数（NaN・無限大）・並びの中の `undefined`・時刻にならない日付 などを、
// 黙って null に変えるので、null を許す項目では、形の確かめも通り、本人の入力が、「入れていない」に化ける。
function toJson(value: unknown): JsonObject | null {
  try {
    const json = plain(value, 0);
    return typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as JsonObject) : null;
  } catch {
    return null;
  }
}

/** 入れ子の深さの上限。本人の作業データは、これより、ずっと浅い。自分を指す値（循環）も、ここで止まる。 */
const DEPTH_MAX = 64;

// 通すのは、null・真偽・文字・有限の数・並び・名前と値の組（ふつうのオブジェクト）だけ。ほかは、投げる。
// 組の中の `undefined` の項目は、落とす（並びの中の `undefined` と、穴は、通さない）。
function plain(value: unknown, depth: number): Json {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value;
  // -0 は、0 にする（JSON にすると、0 になる。送る値と、手元の値を、同じにしておく）。
  if (typeof value === 'number' && Number.isFinite(value)) return value === 0 ? 0 : value;
  if (typeof value === 'object' && depth < DEPTH_MAX) {
    if (Array.isArray(value)) return Array.from(value, (item: unknown) => plain(item, depth + 1));
    const proto: unknown = Object.getPrototypeOf(value);
    if (proto === Object.prototype || proto === null) {
      return Object.fromEntries(
        Object.entries(value).flatMap(([key, item]: [string, unknown]) =>
          item === undefined ? [] : [[key, plain(item, depth + 1)] as const],
        ),
      );
    }
  }
  throw new TypeError('The value is not JSON.');
}
