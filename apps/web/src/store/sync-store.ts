// 端末の保存（IndexedDB。DK-0005）の、同期の部分（DK-0057）。
//
// 決まりは、`@eliterundb/sync` の関数が持つ。ここは、その手順（`memory.ts` の `edit`・`erase`・`outgoing`・`incoming`）を、
// それぞれ1回の書き込み（トランザクション）の中で行う。何が残り、何が負けるかを、ここでは決めない。
// 約束は、「模型と同じ結果になること」。試験は、同じ操作を、模型とここに流して、1手ごとに見比べる。
// - 1回の書き込みの中で `await` するのは、Dexie の操作だけ（ほかを待つと、書き込みが、途中で閉じる）。
// - 読むのは、台帳の1行と、その操作が触れる1件だけ（送りを作るときは、`unsent` の印の行。消したことの覚えを片付けるときは、
//   `gone` の印の行）。全部の1件を回すのは、世代が変わったときと、全部を受け取り終えたときだけ。
// - 変わらない台帳は、書き直さない。手元で書くときと、全部の1件を回すときは、変わらない1件を、書き直さない
//   （答えに出てきた1件は、変わらなくても、書く）。
// - この保存の名前は、台帳を作るときに、1回だけ決める（送りの番号と、同じ行に持つ。DK-0054）。保存が消えて、作り直されたら、新しい名前になる。
// - ごみ箱・退避・知らせは、入った順に、表へ足す。保存量の上限・画面が古い・答えが読めない、は保存せず、呼んだ側に返す。
// 通信・やりとりするタブを1つにする仕掛け（`../sync/runner.ts`。DK-0058）・画面は、ここの外。
import {
  SYNC_KINDS,
  applyResponse,
  buildOutbox,
  finishFullPull,
  isForgettable,
  itemKey,
  kindOf,
  newDeviceMeta,
  readResponse,
  rebase,
  removeLocal,
  requestOf,
  sweepAbsent,
  writeLocal,
  type DeviceEffect,
  type DeviceItem,
  type DeviceMeta,
  type JsonObject,
  type Step,
  type SyncKinds,
  type SyncRequest,
} from '@eliterundb/sync';
import {
  LEDGER,
  STATE,
  fromRow,
  toRow,
  type ItemKey,
  type LocalDb,
  type NoticeRow,
  type StashRow,
  type StateRow,
  type TrashRow,
} from './db.ts';

/** 保存せずに、呼んだ側に返す知らせ（保存量の上限で入らなかった・画面が古い・答えが読めない）。 */
export type SyncSignal = Extract<DeviceEffect, { type: 'quota' | 'reload' | 'unreadable' }>['type'];

/**
 * サーバーの答えを、手元に合わせた結果（回す仕掛けが、次にどうするかを決めるのに使う）。
 * - `signals`：保存しない知らせ（保存量の上限・画面が古い・答えが読めない）。入った順。
 * - `used`：答えを使って、台帳が進んだか。偽なら、何も入れていない（答えが読めない・画面が古い・要求を作ったあとで、台帳が変わっていた・
 *   答えの数が、送った数と合わない）。
 * - `more`：すぐに、もう1回やりとりする用が、受け取る側にあるか（サーバーに、続きがある・全部を受け取り直している途中）。
 *   送るものが残っているかは、含まない（次の `outgoing` の要求で分かる）。
 */
export interface Received {
  readonly signals: readonly SyncSignal[];
  readonly used: boolean;
  readonly more: boolean;
}

/**
 * 回す仕掛けの覚え（DK-0058）。保存に持つので、どのタブで読んでも、読み込み直しても、同じ。
 * - `syncedAt`：最後に、1回りが済んだ時刻（まだなら null）。
 * - `held`：決まった時刻までの待ち（サーバーが、今は受けない・1回りが、進まなかった）。無ければ null。
 */
export type SyncState = Omit<StateRow, 'name'>;

const NO_STATE: SyncState = { syncedAt: null, held: null };

/** 消す1件の名前（`itemKey`）を、主キーに戻す。種類の名前は `/` を含まないので、最初の `/` で分けられる。 */
function keyOf(key: string): ItemKey {
  const at = key.indexOf('/');
  return [key.slice(0, at), key.slice(at + 1)];
}

/** 試験が、差し替えるもの。ふだんは、渡さない。 */
export interface DeviceStoreOptions {
  /** 種類の表。 */
  readonly kinds?: SyncKinds;
  /** この保存の名前を作る（当てられない値）。 */
  readonly newName?: () => string;
}

/** 入れ物を作るときに、渡すもの。 */
export interface DeviceStoreSetup extends DeviceStoreOptions {
  /**
   * 手元で書いた・消した、で、送るものが変わったあとに、呼ぶ（書き込みが済んでから）。
   * 回す仕掛けの `poke` をつなぐ（機能の側が、知らせ忘れない）。サーバーの答えを入れたときは、呼ばない。
   * この関数が投げても、書いた・消したは、済んだものとして返す（保存できたものを、失敗に見せない）。
   */
  readonly changed?: () => void;
}

/** 端末の、同期の入れ物。 */
export class DeviceStore {
  readonly #db: LocalDb;
  readonly #kinds: SyncKinds;
  readonly #newName: () => string;
  readonly #changed: () => void;

  constructor(db: LocalDb, options: DeviceStoreSetup = {}) {
    this.#db = db;
    this.#kinds = options.kinds ?? SYNC_KINDS;
    this.#newName = options.newName ?? (() => crypto.randomUUID());
    const changed = options.changed ?? (() => {});
    this.#changed = () => {
      try {
        changed();
      } catch (error) {
        console.error(error);
      }
    };
  }

  /**
   * 台帳を読む。無ければ、この保存の名前を決めて、作る（台帳を書ける書き込みの中から、呼ぶ）。
   * 名前を決めるのは、ここだけ。決めたら、その書き込みの中で保存するので、同じ保存が、2つの名前で要求を作ることは無い。
   */
  async #ledger(): Promise<DeviceMeta> {
    const row = await this.#db.ledger.get(LEDGER);
    if (row !== undefined) return row.meta;
    const meta = newDeviceMeta(this.#newName());
    await this.#writeMeta(meta);
    return meta;
  }

  async #writeMeta(meta: DeviceMeta): Promise<void> {
    await this.#db.ledger.put({ name: LEDGER, meta });
  }

  /** 1件を書く・消す（null）。行を書くのは、ここだけ（印は、`toRow` が作る）。 */
  async #save(changes: Iterable<readonly [string, DeviceItem | null]>): Promise<void> {
    const put: DeviceItem[] = [];
    const remove: ItemKey[] = [];
    for (const [key, item] of changes) {
      if (item === null) remove.push(keyOf(key));
      else put.push(item);
    }
    if (remove.length > 0) await this.#db.items.bulkDelete(remove);
    if (put.length > 0) await this.#db.items.bulkPut(put.map(toRow));
  }

  /** ごみ箱・退避・知らせを、入った順に、表へ足す。保存しないもの（`SyncSignal`）は、`signals` に足す。 */
  async #keep(effects: readonly DeviceEffect[], at: number, signals: SyncSignal[]): Promise<void> {
    const trash: Omit<TrashRow, 'n'>[] = [];
    const stash: Omit<StashRow, 'n'>[] = [];
    const notices: Omit<NoticeRow, 'n'>[] = [];
    for (const effect of effects) {
      switch (effect.type) {
        case 'trash': {
          const { type: _type, ...rest } = effect;
          trash.push({ ...rest, at });
          break;
        }
        case 'stash': {
          const { type: _type, ...rest } = effect;
          stash.push({ ...rest, at });
          break;
        }
        case 'notice': {
          const { type: _type, ...rest } = effect;
          notices.push({ ...rest, at });
          break;
        }
        default:
          signals.push(effect.type);
      }
    }
    if (trash.length > 0) await this.#db.trash.bulkAdd(trash);
    if (stash.length > 0) await this.#db.stash.bulkAdd(stash);
    if (notices.length > 0) await this.#db.notices.bulkAdd(notices);
  }

  /**
   * 全部の1件に、`change` を当てる。主キー（種類 → ID）の順に回す（模型も、名前の順に回す。ごみ箱に入る順が、同じになる）。
   * 変わった1件だけを書く。
   */
  async #each(change: (item: DeviceItem) => Step, at: number, signals: SyncSignal[]): Promise<void> {
    const changed: (readonly [string, DeviceItem | null])[] = [];
    const effects: DeviceEffect[] = [];
    for (const row of await this.#db.items.toArray()) {
      const item = fromRow(row);
      const step = change(item);
      if (step.item !== item) changed.push([itemKey(item.kind, item.id), step.item]);
      effects.push(...step.effects);
    }
    await this.#save(changed);
    await this.#keep(effects, at, signals);
  }

  /** 手元で、1件を作る・書き換える・ごみ箱から戻す。`value` は、種類の形の確かめを通ったもの（確かめるのは、呼ぶ側）。 */
  async edit(kind: string, id: string, value: JsonObject): Promise<void> {
    const rule = kindOf(this.#kinds, kind);
    if (rule === undefined) return;
    const db = this.#db;
    const wrote = await db.transaction('rw', db.items, async () => {
      const row = await db.items.get([kind, id]);
      const before = row === undefined ? undefined : fromRow(row);
      const after = writeLocal(rule, before, kind, id, value);
      if (after === before) return false;
      await this.#save([[itemKey(kind, id), after]]);
      return true;
    });
    if (wrote) this.#changed();
  }

  /** 手元で、1件を消す。中身は、ごみ箱へ（`now` は、入れた時刻）。 */
  async erase(kind: string, id: string, now: number): Promise<void> {
    const db = this.#db;
    const wrote = await db.transaction('rw', [db.items, db.trash, db.stash, db.notices], async () => {
      const row = await db.items.get([kind, id]);
      if (row === undefined) return false;
      const before = fromRow(row);
      const step = removeLocal(before);
      if (step.item !== before) await this.#save([[itemKey(kind, id), step.item]]);
      await this.#keep(step.effects, now, []);
      return step.item !== before;
    });
    if (wrote) this.#changed();
  }

  /** 回す仕掛けの覚えを、読む（まだ無ければ、どちらも null）。 */
  async state(): Promise<SyncState> {
    const row = await this.#db.state.get(STATE);
    return row === undefined ? NO_STATE : { syncedAt: row.syncedAt, held: row.held };
  }

  /** 回す仕掛けの覚えを、書き換える（渡した項目だけ。読んで、合わせて、書くまでが、1回の書き込み）。呼ぶのは、回す仕掛けだけ。 */
  async settle(change: Partial<SyncState>): Promise<void> {
    const db = this.#db;
    await db.transaction('rw', db.state, async () => {
      const before = await this.state();
      await db.state.put({ name: STATE, ...before, ...change });
    });
  }

  /**
   * まだ、サーバーに届いていない1件の数（送るものがある1件。サーバーが断ったもの・保存量の上限で入らなかったものも、数える）。
   * 0 でなければ、手元にだけあって、まだ届いていないものがある（DATA-DEC-0013 の知らせに使う）。どのタブで呼んでも、同じ答え。
   * 一度も送らないうちに消した1件は、次の送りを作るとき（`outgoing`）に片付くまで、数に入る。
   */
  async unsent(): Promise<number> {
    return this.#db.items.where('unsent').equals(1).count();
  }

  /**
   * 次の要求を作る。返事を受けていない送りがあれば、同じ送りを、もう一度出す。
   * `push` が偽なら、新しい送りは、作らない（受け取るだけの要求。返事を受けていない送りは、載る）。
   */
  async outgoing(push = true): Promise<SyncRequest> {
    const db = this.#db;
    return db.transaction('rw', [db.ledger, db.items], async () => {
      const meta = await this.#ledger();
      if (!push) return requestOf(meta);
      const dirty = (await db.items.where('unsent').equals(1).toArray()).map(fromRow);
      const built = buildOutbox(this.#kinds, meta, dirty);
      await this.#save(built.drop.map((item) => [itemKey(item.kind, item.id), null] as const));
      if (built.meta !== meta) await this.#writeMeta(built.meta);
      return requestOf(built.meta);
    });
  }

  /**
   * サーバーの答えを、手元に合わせる。`request` は、その答えのもとになった要求（`outgoing` が返したもの）。
   * `body` は、形の確かめの前の値（合わなければ、何も読まず・書かずに、`unreadable` を返す）。`now` は、ごみ箱などに入れた時刻。
   * 返すのは、保存しない知らせと、答えを使ったか・受け取る続きがあるか（`Received`）。
   */
  async incoming(request: SyncRequest, body: unknown, now: number): Promise<Received> {
    const response = readResponse(body);
    if (response === null) return { signals: ['unreadable'], used: false, more: false };
    const db = this.#db;
    return db.transaction('rw', [db.ledger, db.items, db.trash, db.stash, db.notices], async () => {
      const meta = await this.#ledger();
      // 読むのは、送った変更の相手と、返ってきた行の相手だけ。`applyResponse` が引くのは、台帳の、返事を待っている送り
      // （ふつうは、`request.changes` と同じ）なので、それも読む。変更への答えに付いてくる1件は、その変更の相手と、同じ1件。
      // 全部を受け取り直す答え（`resync`）と、画面が古い答え（`reload`）には、行が無い。
      const wanted = new Map<string, ItemKey>();
      const want = (kind: string, id: string): void => {
        wanted.set(itemKey(kind, id), [kind, id]);
      };
      for (const change of [...request.changes, ...(meta.pending?.changes ?? [])]) want(change.kind, change.id);
      if (response.status === 'ok' || response.status === 'quota') {
        for (const row of response.rows) want(row.kind, row.id);
      }
      const items = new Map<string, DeviceItem>();
      for (const row of await db.items.bulkGet([...wanted.values()])) {
        if (row !== undefined) items.set(itemKey(row.kind, row.id), fromRow(row));
      }

      const reconciled = applyResponse(this.#kinds, meta, items, request, response);
      const signals: SyncSignal[] = [];
      // 模型と同じ順（返った1件を入れてから、世代が変わったときの土台を下げる）。
      await this.#save(reconciled.items);
      await this.#keep(reconciled.effects, now, signals);
      let after = reconciled.meta;
      const at = reconciled.rebaseAt;
      if (at !== null) await this.#each((item) => ({ item: rebase(item, at), effects: [] }), now, signals);
      if (reconciled.sweep) {
        const pass = after.pass;
        await this.#each((item) => sweepAbsent(item, pass), now, signals);
        after = finishFullPull(after);
      }
      // 消したことの覚えを片付ける。忘れてよいのは、消してある1件だけ（`isForgettable`）なので、`gone` の印の行だけを読む。
      const purged = after.purged;
      const forgotten = (await db.items.where('gone').equals(1).toArray())
        .map(fromRow)
        .filter((item) => isForgettable(item, purged))
        .map((item) => [itemKey(item.kind, item.id), null] as const);
      await this.#save(forgotten);
      if (after !== meta) await this.#writeMeta(after);
      // 使った答えは、台帳を、新しい値に替える（`applyResponse` は、使わなかった答えには、渡した台帳を、そのまま返す）。
      const used = reconciled.meta !== meta;
      const further = response.status === 'ok' || response.status === 'quota' ? response.more : false;
      return { signals, used, more: used && (after.full || further) };
    });
  }
}
