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
// - 同期を選んだことの覚え（だれの写しに、つないだか・今、つないであるか。DK-0078）も、ここが、読み書きする。
//   だれの写しかは、一度決めたら、付け替えない（書く口が、どれも、同じ書き込みの中で、今の値を見てから書く）。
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
import type { EntityTable } from 'dexie';
import {
  LEDGER,
  LINK,
  STATE,
  fromRow,
  toRow,
  type ItemKey,
  type LinkRow,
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

/**
 * 同期を選んだことの覚え（DK-0078）。保存に持つので、どのタブで読んでも、読み込み直しても、同じ。
 * - `account`：だれの写しに、つないだか（アカウントの番号）。
 * - `phase`：`on` つないである・`off` 本人が、この端末を外した・`cut` サーバーに、つながれていない、と断られた。
 */
export type Link = Omit<LinkRow, 'name'>;

/**
 * ごみ箱・退避・知らせを、残す期間と、行の数（表ごと。DK-0060。どちらも、根拠の無い決め）。
 * 行を足すたびに、その表の、期間を過ぎた行と、数を超えた古い行を、消す。
 * 数は、まとめて消したものを、戻せなくしないように、大きく取る（止まらない書き込みで、保存が膨らむのを、止めるためだけの上限）。
 */
export const KEEPING = { ms: 30 * 24 * 60 * 60_000, rows: 5_000 } as const;

/**
 * ごみ箱・退避から、戻した結果。
 * - `done`：戻して、その行を消した。
 * - `missing`：その行は、もう無い（戻した・捨てた・期間を過ぎて消えた）。
 * - `unreadable`：中身が、今の種類の形に合わない（種類が無くなった・形が変わった）。行は、残す。
 * - `absent`：負けた項目だけの退避で、重ねる相手の1件が、今は無い（消してある）。行は、残す。
 * - `older`：取り込んだ値で、今の値の方が、新しいか、同じ時刻（書き換えても、次の同期で、今の値に戻る）。行は、残す。
 * - `frozen`：書き換えられない種類で、値の違う1件が、もうある。行は、残す。
 */
export type Restored = 'done' | 'missing' | 'unreadable' | 'absent' | 'older' | 'frozen';

/**
 * 手元の書き込み1つ。`value` を、そのまま書く。または、今の値（無い・消してあるなら null）から、`next` で作って書く
 * （`next` が null を返せば、その1件は、書かない）。どちらの値も、種類の形の確かめを通ったもの（確かめるのは、呼ぶ側）。
 */
export type LocalWrite =
  | { readonly kind: string; readonly id: string; readonly value: JsonObject }
  | { readonly kind: string; readonly id: string; readonly next: (current: JsonObject | null) => JsonObject | null };

/** 1つの取引の中で、見ながら書く手（`together` が渡す）。取引のあいだに待ってよいのは、この3つだけ（ほかを待つと、取引が閉じて、失敗する）。 */
export interface Hand {
  /** いまの値。無ければ undefined、消してあれば null。 */
  get(kind: string, id: string): Promise<JsonObject | null | undefined>;
  /** 作る・書き換える（`value` は、種類の形の確かめを通ったもの）。中身が変わらない・知らない種類なら、書かずに、偽。 */
  put(kind: string, id: string, value: JsonObject): Promise<boolean>;
  /** 消す（中身は、ごみ箱へ）。無い・もう消してあるなら、偽。 */
  remove(kind: string, id: string): Promise<boolean>;
}

/** 戻す値を、書いた結果。`wrote`・`same`（今の値と同じで、書くものが無かった）は、戻せた。ほかは、戻せなかった理由。 */
type Brought = 'wrote' | 'same' | 'unreadable' | 'older' | 'frozen';

/** 表の、期間を過ぎた行と、数を超えた古い行を、消す。その表を書ける書き込みの中から、呼ぶ。 */
async function trim<Row extends { readonly n: number; readonly at: number }>(
  table: EntityTable<Row, 'n'>,
  now: number,
): Promise<void> {
  // 期間を過ぎた行（入れた時刻の索引で引く。中身は、読まない）。
  const old = await table
    .where('at')
    .below(now - KEEPING.ms)
    .primaryKeys();
  if (old.length > 0) await table.bulkDelete(old);
  // 数を超えた分は、入った順（`n`）の、古い方から。
  const over = (await table.count()) - KEEPING.rows;
  if (over > 0) await table.bulkDelete(await table.toCollection().limit(over).primaryKeys());
}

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
   * `kinds`：変わった種類の名前（どれだけ急いで送るかを、呼ばれた側が決める）。
   */
  readonly changed?: (kinds: ReadonlySet<string>) => void;
}

/** 端末の、同期の入れ物。 */
export class DeviceStore {
  readonly #db: LocalDb;
  readonly #kinds: SyncKinds;
  readonly #newName: () => string;
  readonly #changed: (kinds: ReadonlySet<string>) => void;

  constructor(db: LocalDb, options: DeviceStoreSetup = {}) {
    this.#db = db;
    this.#kinds = options.kinds ?? SYNC_KINDS;
    this.#newName = options.newName ?? (() => crypto.randomUUID());
    const changed = options.changed ?? (() => {});
    this.#changed = (kinds) => {
      if (kinds.size === 0) return;
      try {
        changed(kinds);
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

  /** ごみ箱・退避・知らせを、入った順に、表へ足す（足した表は、古い行を片付ける）。保存しないもの（`SyncSignal`）は、`signals` に足す。 */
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
    if (trash.length > 0) {
      await this.#db.trash.bulkAdd(trash);
      await trim(this.#db.trash, at);
    }
    if (stash.length > 0) {
      await this.#db.stash.bulkAdd(stash);
      await trim(this.#db.stash, at);
    }
    if (notices.length > 0) {
      await this.#db.notices.bulkAdd(notices);
      await trim(this.#db.notices, at);
    }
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
    await this.write([{ kind, id, value }]);
  }

  /**
   * 手元で、いくつかの1件を、1回の書き込みで、作る・書き換える（全部が入るか、何も入らないか）。並べた順に行う。
   * 今の値から作る書き込み（`next`）は、読むのと書くのが、同じ書き込みの中なので、ほかのタブの変更を、落とさない。
   * 知らない種類の書き込みは、飛ばす。`changed` は、何かを書いたときに、1回。
   */
  async write(writes: readonly LocalWrite[]): Promise<void> {
    const wrote = new Set<string>();
    await this.#db.transaction('rw', this.#db.items, async () => {
      for (const write of writes) {
        const next = 'value' in write ? () => write.value : write.next;
        if (await this.#put(write.kind, write.id, next)) wrote.add(write.kind);
      }
    });
    this.#changed(wrote);
  }

  /** 手元で、1件を消す。中身は、ごみ箱へ（`now` は、入れた時刻）。 */
  async erase(kind: string, id: string, now: number): Promise<void> {
    await this.together(now, async (hand) => hand.remove(kind, id));
  }

  /**
   * いくつかの1件を、見ながら、作る・書き換える・消す（1つの取引。`work` が投げれば、何も入らない）。答えは、`work` の答え。
   * 読んでから書くまでのあいだに、ほかのタブの書き込みも、届いた変更も、入らない。`now` は、ごみ箱に入れる時刻。
   */
  async together<Answer>(now: number, work: (hand: Hand) => Promise<Answer>): Promise<Answer> {
    const db = this.#db;
    const wrote = new Set<string>();
    const noted = (kind: string, did: boolean): boolean => {
      if (did) wrote.add(kind);
      return did;
    };
    // async と書く：Dexie は、渡した関数が async かどうかで、中の await を数える（書かないと、途中で閉じる）。
    const answer = await db.transaction('rw', [db.items, db.trash, db.stash, db.notices], async () =>
      work({
        get: async (kind, id) => (await db.items.get([kind, id]))?.value,
        put: async (kind, id, value) => noted(kind, await this.#put(kind, id, () => value)),
        remove: async (kind, id) => noted(kind, await this.#drop(kind, id, now)),
      }),
    );
    this.#changed(wrote);
    return answer;
  }

  /** 1件を、今の値から作って、書く。1件を書ける書き込みの中から、呼ぶ。 */
  async #put(kind: string, id: string, next: (current: JsonObject | null) => JsonObject | null): Promise<boolean> {
    const rule = kindOf(this.#kinds, kind);
    if (rule === undefined) return false;
    const row = await this.#db.items.get([kind, id]);
    const before = row === undefined ? undefined : fromRow(row);
    const value = next(before?.value ?? null);
    if (value === null) return false;
    const after = writeLocal(rule, before, kind, id, value);
    if (after === before) return false;
    await this.#save([[itemKey(kind, id), after]]);
    return true;
  }

  /** 1件を、消す。1件と、ごみ箱・退避・知らせを書ける書き込みの中から、呼ぶ。 */
  async #drop(kind: string, id: string, now: number): Promise<boolean> {
    const row = await this.#db.items.get([kind, id]);
    if (row === undefined) return false;
    const before = fromRow(row);
    const step = removeLocal(before);
    if (step.item === before) return false;
    await this.#save([[itemKey(kind, id), step.item]]);
    await this.#keep(step.effects, now, []);
    return true;
  }

  /**
   * 戻す値を、今の種類の形の確かめに通して、手元で書いたものとして、書く（`edit` と同じ決まり）。合わなければ、何もしない。
   * 今の値が、生きていて、書き換わるなら、その値を、退避に残す（戻したことを、やり直せるように）。
   * サーバーが受けない書き換え（書き換えられない種類・今の値より新しくない取り込み）は、書かずに、理由を返す
   * （書くと、手元だけが変わって、次の同期で、断られたままになるか、黙って、今の値に戻る）。
   * 合わせる種類は、今の値と合わせたものを書く（戻す値が、今の値に、もう含まれていれば、書くものは無い）。
   * 1件と、退避を書ける書き込みの中から、呼ぶ。
   */
  async #bring(kind: string, id: string, value: JsonObject, now: number): Promise<Brought> {
    const rule = kindOf(this.#kinds, kind);
    if (rule === undefined || rule.idOf(value) !== id) return 'unreadable';
    const row = await this.#db.items.get([kind, id]);
    const before = row === undefined ? undefined : fromRow(row);
    const current = before?.value ?? null;
    // 合わせる種類は、今の値と合わせてから、書く（サーバーが、届いた値に行うのと、同じ計算）。
    // 合わせられない・合わせた値が、別の ID になるなら、そのまま書く（サーバーが、ぶつかった、と答えて、退避と知らせに入る）。
    const both = current !== null && rule.rule === 'merged' ? rule.merge(current, value) : null;
    const joined = both?.has === true && rule.idOf(both.value) === id ? both.value : null;
    const after = writeLocal(rule, before, kind, id, joined ?? value);
    if (after === before) return 'same';
    if (current !== null) {
      if (rule.rule === 'frozen') return 'frozen';
      if (rule.rule === 'observed' && rule.isImport(value) && !rule.replaces(value, current)) return 'older';
    }
    await this.#save([[itemKey(kind, id), after]]);
    // 合わせたときは、今の値は、書いた値の中に残っているので、退避に入れない（入れても、戻して、分けることは、できない）。
    if (current !== null && joined === null) {
      await this.#db.stash.add({ kind, id, value: current, whole: true, why: 'restored', at: now });
      await trim(this.#db.stash, now);
    }
    return 'wrote';
  }

  /**
   * ごみ箱の1行を、戻す（`n` は、その行の番号。`now` は、書き換わる値を、退避に入れる時刻）。
   * 消してある1件は、消したのを、取り消す。同じ ID の1件が、もう一度作られていたら、その値は、退避に残して、書き換える。
   */
  async restoreTrash(n: number, now: number): Promise<Restored> {
    const db = this.#db;
    const wrote = new Set<string>();
    const result = await db.transaction('rw', [db.items, db.trash, db.stash], async (): Promise<Restored> => {
      const row = await db.trash.get(n);
      if (row === undefined) return 'missing';
      const brought = await this.#bring(row.kind, row.id, row.value, now);
      if (brought !== 'wrote' && brought !== 'same') return brought;
      if (brought === 'wrote') wrote.add(row.kind);
      await db.trash.delete(n);
      return 'done';
    });
    this.#changed(wrote);
    return result;
  }

  /**
   * 退避の1行を、戻す。丸ごとの退避（`whole`）は、その値に、書き換える。負けた項目だけの退避は、今の値に、その項目を重ねる。
   * 書き換わる前の値は、退避に残す。
   */
  async restoreStash(n: number, now: number): Promise<Restored> {
    const db = this.#db;
    const wrote = new Set<string>();
    const result = await db.transaction('rw', [db.items, db.stash], async (): Promise<Restored> => {
      const row = await db.stash.get(n);
      if (row === undefined) return 'missing';
      // 種類が、もう無いなら、重ねる相手を見る前に、読めない、と返す（`absent` は、先に、ごみ箱から戻せば、戻せるときだけ）。
      if (kindOf(this.#kinds, row.kind) === undefined) return 'unreadable';
      let value = row.value;
      if (!row.whole) {
        const current = await db.items.get([row.kind, row.id]);
        if (current === undefined || current.value === null) return 'absent';
        value = { ...current.value, ...row.value };
      }
      const brought = await this.#bring(row.kind, row.id, value, now);
      if (brought !== 'wrote' && brought !== 'same') return brought;
      if (brought === 'wrote') wrote.add(row.kind);
      await db.stash.delete(n);
      return 'done';
    });
    this.#changed(wrote);
    return result;
  }

  /** ごみ箱・退避・知らせの1行を、捨てる（戻さずに、消す）。無ければ、何もしない。 */
  async discard(from: 'trash' | 'stash' | 'notices', n: number): Promise<void> {
    await this.#db[from].delete(n);
  }

  /** ごみ箱・退避・知らせの、古い行を消す（`KEEPING`）。行を足すたびに、その表は、片付けるので、足さないあいだの分を、片付けたいときに、呼ぶ。 */
  async tidy(now: number): Promise<void> {
    const db = this.#db;
    await db.transaction('rw', [db.trash, db.stash, db.notices], async () => {
      await trim(db.trash, now);
      await trim(db.stash, now);
      await trim(db.notices, now);
    });
  }

  /**
   * この保存の名前（同期の要求の `device`。つなぐ道・外す道に渡す。DK-0077）。台帳が無ければ、名前を決めて、作ってから返す
   * （同期を選ぶ前の保存は、名前を持たない。呼ぶのは、本人が、同期を選んだあと）。
   */
  async name(): Promise<string> {
    const db = this.#db;
    return db.transaction('rw', db.ledger, async () => (await this.#ledger()).device);
  }

  /** 同期を選んだことの覚えを、読む。まだ、一度も、つないでいなければ、null。 */
  async link(): Promise<Link | null> {
    const row = await this.#db.link.get(LINK);
    return row === undefined ? null : { account: row.account, phase: row.phase };
  }

  /**
   * つないだ、と覚える（つなぐ道が、うまくいったあとで、呼ぶ）。`account` は、つないだ先のアカウントの番号。
   * この保存が、もう、別のアカウントの写しに、つないだことがあれば、書かずに、偽を返す（付け替えない）。
   * 前の回の待ち（決まった時刻までの待ち）は、消す（つないだ直後の1回りを、待たせない）。
   */
  async linkAs(account: string): Promise<boolean> {
    const db = this.#db;
    return db.transaction('rw', [db.link, db.state], async () => {
      const before = await this.link();
      if (before !== null && before.account !== account) return false;
      await db.link.put({ name: LINK, account, phase: 'on' });
      const state = await this.state();
      if (state.held !== null) await db.state.put({ name: STATE, ...state, held: null });
      return true;
    });
  }

  /**
   * 本人が、この端末を外した、と覚える（つないだ先は、そのまま覚えておく）。一度も、つないでいなければ、何もしない。
   * 回す仕掛けの覚え（最後に済んだ時刻・待ち）も、消す（外したあとに、前の時刻と待ちを、残さない）。
   */
  async unlinkHere(): Promise<void> {
    const db = this.#db;
    await db.transaction('rw', [db.link, db.state], async () => {
      const before = await this.link();
      if (before === null) return;
      await db.link.put({ name: LINK, account: before.account, phase: 'off' });
      await db.state.delete(STATE);
    });
  }

  /**
   * サーバーに、つながれていない、と断られた、と覚える。つないである（`on`）ときだけ、書き換えて、真を返す
   * （本人が外したあと・もう覚えたあとは、何もしない）。
   */
  async cutOff(): Promise<boolean> {
    const db = this.#db;
    return db.transaction('rw', db.link, async () => {
      const before = await this.link();
      if (before === null || before.phase !== 'on') return false;
      await db.link.put({ name: LINK, account: before.account, phase: 'cut' });
      return true;
    });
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
   * 大きすぎて、送らない1件（`buildOutbox` の `barred`）には、断られた印を付けて、知らせを足す（`now` は、知らせに入れる時刻。
   * 渡さなければ、今）。その1件は、本人が直すまで、送らない（サーバーが、大きすぎる、と断ったときと、同じ）。
   */
  async outgoing(push = true, now: number = Date.now()): Promise<SyncRequest> {
    const db = this.#db;
    return db.transaction('rw', [db.ledger, db.items, db.notices], async () => {
      const meta = await this.#ledger();
      if (!push) return requestOf(meta);
      const dirty = (await db.items.where('unsent').equals(1).toArray()).map(fromRow);
      const built = buildOutbox(this.#kinds, meta, dirty);
      await this.#save(built.drop.map((item) => [itemKey(item.kind, item.id), null] as const));
      await this.#save(built.barred.map((step) => [itemKey(step.item.kind, step.item.id), step.item] as const));
      await this.#keep(built.barred.flatMap((step) => step.effects), now, []);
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
