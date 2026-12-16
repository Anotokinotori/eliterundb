// 機能が、本人の作業データを、読む・書く口（DK-0059）。
//
// 種類の名前から、値の型が決まる（`SyncValues`。`SYNC_KINDS` から導く）。
// - 書くときは、種類の形の確かめに通してから、入れ物（`DeviceStore`。DK-0057）に渡す。通らない値は、書かずに、投げる。
//   ID は、値から決まる（呼ぶ側は、渡さない）。
// - 読むときは、確かめ直さない。端末の保存に入っているのは、ここを通った値か、サーバーの答えで、形の確かめを通った値だけ。
// - 画面が、変わるたびに読み直すには、Dexie の `liveQuery` で、ここの読む関数を包む見込み（試験の環境では、動きを確かめられていない。画面を作るときに、実機で確かめる）。
// 何が残り、何が負けるか・いつ送るかは、ここでは決めない（入れ物と、回す仕掛け）。
import { SYNC_KINDS, type JsonObject, type SyncKindName, type SyncValues } from '@eliterundb/sync';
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
   * 形が、種類に合わなければ、書かずに、`InvalidRecordError` を投げる。
   * 保存するのは、JSON に直した値（`undefined` の項目は、落ちる。JSON にできない値は、形の確かめで落ちる）。
   */
  async put<Name extends SyncKindName>(kind: Name, value: SyncValues[Name]): Promise<string> {
    const json = toJson(value);
    const id = json === null ? null : SYNC_KINDS[kind].idOf(json);
    if (json === null || id === null) throw new InvalidRecordError(kind);
    await this.#store.edit(kind, id, json);
    return id;
  }

  /** 1件を消す（中身は、ごみ箱へ）。無ければ、何もしない。 */
  async remove(kind: SyncKindName, id: string): Promise<void> {
    await this.#store.erase(kind, id, this.#now());
  }
}

// JSON に直す（直せない・いちばん外が、名前と値の組でない、なら null）。
function toJson(value: unknown): JsonObject | null {
  let json: unknown;
  try {
    json = JSON.parse(JSON.stringify(value));
  } catch {
    return null;
  }
  return typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as JsonObject) : null;
}
