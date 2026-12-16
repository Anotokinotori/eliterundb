// 端末の保存（IndexedDB。Dexie。DK-0005）の、同期の部分の表（DK-0057）。
//
// 1件は、`@eliterundb/sync` の `DeviceItem` を、そのまま1行に置く。それに、索引のための印を2つ足す。
// - `unsent`：送るもの（`dirty`）がある行にだけ、1。送りを作るときは、この印の行だけを読む。
// - `gone`：消してある（`value` が null の）行にだけ、1。消したことの覚えを片付けるときは、この印の行だけを読む。
// 印の無い行には、欄そのものを付けない（付けなければ、索引に載らない。IndexedDB は、真偽を索引に載せられないので、1 にする）。
// 印は、`toRow` だけが作り、`fromRow` だけが外す（書き忘れ・消し忘れが起きない形）。
// 種類ごとの一覧は、主キー（[kind+id]）の範囲で引ける（`kind` の索引は、作らない）。
import type { DeviceEffect, DeviceItem, DeviceMeta } from '@eliterundb/sync';
import { Dexie, type DexieOptions, type EntityTable, type Table } from 'dexie';

/** 1件の行。印の2つは、`toRow` が、`DeviceItem` から作る。 */
export interface ItemRow extends DeviceItem {
  readonly unsent?: 1;
  readonly gone?: 1;
}

/** 台帳の行（1行だけ）。初めて要求を作るときに、この保存の名前を決めて、作る（DK-0054）。 */
export interface LedgerRow {
  readonly name: 'sync';
  readonly meta: DeviceMeta;
}

/** 台帳の行の名前。 */
export const LEDGER = 'sync';

/**
 * 回す仕掛けの覚えの行（1行だけ。DK-0058）。台帳とは、別の表に置く
 * （台帳の行は、大きくなりうるので、これを書くたびに、書き直さない）。
 * - `syncedAt`：最後に、1回りが済んだ時刻（まだなら null）。
 * - `held`：決まった時刻までの待ち（サーバーが、今は受けない・1回りが、進まなかった）。無ければ null。
 */
export interface StateRow {
  readonly name: 'state';
  readonly syncedAt: number | null;
  readonly held: { readonly why: 'busy' | 'stalled'; readonly until: number } | null;
}

/** 回す仕掛けの覚えの行の名前。 */
export const STATE = 'state';

/**
 * ごみ箱・退避・知らせの行。`DeviceEffect` から `type` を外し（表で分かる）、入れた時刻 `at`（ミリ秒）を足す。
 * `n` は、入った順の番号（自動）。同じものを2回入れても、前の行を上書きしない。
 */
type EffectRow<T extends 'trash' | 'stash' | 'notice'> = Omit<Extract<DeviceEffect, { type: T }>, 'type'> & {
  readonly n: number;
  readonly at: number;
};
export type TrashRow = EffectRow<'trash'>;
export type StashRow = EffectRow<'stash'>;
export type NoticeRow = EffectRow<'notice'>;

/** 1件の行を、主キーで引く形。 */
export type ItemKey = [kind: string, id: string];

/** 書く1件を、行にする（印を、いつも `DeviceItem` から作り直す）。 */
export function toRow(item: DeviceItem): ItemRow {
  return {
    ...item,
    ...(item.dirty.length > 0 ? { unsent: 1 as const } : {}),
    ...(item.value === null ? { gone: 1 as const } : {}),
  };
}

/** 読んだ行を、`DeviceItem` に戻す（印を外す）。 */
export function fromRow(row: ItemRow): DeviceItem {
  const { unsent: _unsent, gone: _gone, ...item } = row;
  return item;
}

/** 端末の保存の名前。 */
export const LOCAL_DB_NAME = 'eliterundb';

/** 端末の保存。表の形を変えるときは、版を上げて、移す手順を足す。 */
export class LocalDb extends Dexie {
  declare readonly items: Table<ItemRow, ItemKey>;
  declare readonly ledger: EntityTable<LedgerRow, 'name'>;
  declare readonly state: EntityTable<StateRow, 'name'>;
  declare readonly trash: EntityTable<TrashRow, 'n'>;
  declare readonly stash: EntityTable<StashRow, 'n'>;
  declare readonly notices: EntityTable<NoticeRow, 'n'>;

  /** `options` は、試験が、IndexedDB の代わり（`indexedDB`・`IDBKeyRange`）を渡すときに使う。 */
  constructor(name: string = LOCAL_DB_NAME, options?: Pick<DexieOptions, 'indexedDB' | 'IDBKeyRange'>) {
    super(name, options);
    this.version(1).stores({
      items: '[kind+id], unsent, gone',
      ledger: 'name',
      trash: '++n, [kind+id]',
      stash: '++n, [kind+id]',
      notices: '++n',
    });
    // 版 2：回す仕掛けの覚えの表を足した（前からある表と、中身は、そのまま）。
    this.version(2).stores({ state: 'name' });
  }
}
