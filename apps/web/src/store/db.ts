// 端末の保存（IndexedDB。Dexie。DK-0005）の、同期の部分の表（DK-0057）と、ゲームの中のものの表の覚え（DK-0099）。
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
 * 同期を選んだことの覚えの行（1行だけ。DK-0078）。まだ、一度も、つないでいなければ、行が無い。
 * - `account`：だれの写しに、つないだか（アカウントの番号）。一度つないだら、外しても、付け替えない
 *   （この保存の台帳と、受け取った中身は、その人の写しに対するもの。別の人の写しには、つながない）。消えるのは、保存ごと消したとき。
 * - `phase`：`on` 本人が、同期を選んで、つないである。`off` 本人が、この端末を外した。
 *   `cut` サーバーに、つながれていない、と断られた（ほかの端末から外された・別のアカウントでログインしている）。
 *   回し始めるのは、`on` のときだけ。
 */
export interface LinkRow {
  readonly name: 'link';
  readonly account: string;
  readonly phase: 'on' | 'off' | 'cut';
}

/** 同期を選んだことの覚えの行の名前。 */
export const LINK = 'link';

/**
 * ゲームの中のものの表の、サーバーが答えた分の覚えの行（1行だけ。DK-0099。sync/catalog.ts）。消えても、取り直せる（本人のデータではない）。
 * - `at`：サーバーに聞いた時刻。
 * - `version`・`entries`：サーバーの答えのまま（行の形は、引くときに確かめる）。
 */
export interface CatalogRow {
  readonly name: 'catalog';
  readonly at: number;
  readonly version: string;
  readonly entries: readonly unknown[];
}

/** ゲームの中のものの表の覚えの行の名前。 */
export const CATALOG = 'catalog';

/**
 * ごみ箱・退避・知らせの行。`DeviceEffect` から `type` を外し（表で分かる）、入れた時刻 `at`（ミリ秒）を足す。
 * `n` は、入った順の番号（自動）。同じものを2回入れても、前の行を上書きしない。
 */
type EffectRow<T extends 'trash' | 'stash' | 'notice'> = Omit<Extract<DeviceEffect, { type: T }>, 'type'> & {
  readonly n: number;
  readonly at: number;
};
export type TrashRow = EffectRow<'trash'>;
/** 退避の行。`why` の `restored` は、端末の入れ物だけが入れる（戻したことで、書き換わる前の値。DK-0060）。 */
export type StashRow = Omit<EffectRow<'stash'>, 'why'> & { readonly why: EffectRow<'stash'>['why'] | 'restored' };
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

/**
 * この端末の保存は、もう、新しい版のコードが、作り替えている（このタブのコードは、古い）。読み書きしない。読み込み直せば、直る（DK-0061）。
 * `open()` を、じかに呼べば、これが、そのまま返る。読み書きの失敗では、Dexie の誤り（開くのを断った直後の、
 * 書き込みのまとまりは `OpenFailedError`、そのあとは `DatabaseClosedError`）の `inner` に入る。外側の名前ではなく、`inner` で見分ける。
 * 保存には、触らない（開く前に、断る）。
 */
export class NewerStoreError extends Error {
  constructor() {
    super('The local store was upgraded by newer code. Reload to continue.');
    this.name = 'NewerStoreError';
  }
}

/**
 * この保存が、このタブでは、もう使えなくなった理由（どれも、読み込み直せば、直る。DK-0061）。
 * - `upgraded`：ほかのタブ（新しい版のコード）が、保存の版を上げる。
 * - `deleted`：ほかのタブが、保存を、丸ごと消す（`wipe`）。
 * - `newer`：開いてみたら、保存の版が、このコードの知っている版より、新しかった。
 */
export type Displaced = 'upgraded' | 'deleted' | 'newer';

/** 端末の保存を作るときに、渡すもの。 */
export interface LocalDbOptions extends Pick<DexieOptions, 'indexedDB' | 'IDBKeyRange'> {
  /**
   * この保存が、このタブでは、もう使えなくなったときに、1回だけ、呼ぶ（このあと、このタブの読み書きは、どれも、失敗する）。
   * 画面は、回す仕掛けを止めて、読み込み直しを案内する。
   */
  readonly displaced?: (why: Displaced) => void;
}

/**
 * 表や索引の形を、版を上げずに変えたコードが、前の形の保存を、開こうとした（作る側の誤り。版を上げて、移す手順を足す）。
 * 保存には、触らない。`NewerStoreError` と同じく、読み書きの失敗では、Dexie の誤りの `inner` に入る（画面への知らせ `displaced` は、無い）。
 * 断る前に、Dexie が、足りない所を足す、という警告を出すが、足さない。
 */
export class SchemaDriftError extends Error {
  constructor() {
    super('The local store schema was changed without a new version number.');
    this.name = 'SchemaDriftError';
  }
}

/**
 * 保存の版が、コードの知っている版より新しいときに、開くのを断る、IndexedDB の入口。
 *
 * Dexie は、版を指定して開くのを断られる（保存の方が、新しい）と、版を指定せずに、開き直す。そのまま、古いコードが読み書きし、
 * 新しい版が外した索引や表があれば、開いたその場で、作り直して、保存の版を上げてしまう。
 * 版を決めている入れ物が、版を指定せずに開くのは、このときだけなので、その開き方を、開く前に断る（保存には、触らない）。
 * 接続が、ブラウザに閉じられて、開き直すときも、ここを通る。
 *
 * この入れ物が、保存を消した・ほかのタブに、消された、と知らされたあと（`gone`）は、どの開き方も、断る
 * （`open()` を、じかに呼んでも、空の保存を、作り直さない）。
 *
 * Dexie が開く版は、いつも 10 の倍数（版の数字の 10 倍。版の数字は、整数だけを使う）。そうでない版で開くのは、保存の形が、コードの形に足りないのを、
 * Dexie が、その場で直すとき（表や索引を、版を上げずに足した）だけ。直させると、保存の版が、端数になって、次からは、
 * 同じコードも「新しい版の保存」として、断られる。直させずに、断る（`SchemaDriftError`。作る人の手元で、すぐ分かる）。
 */
function refusingNewer(factory: IDBFactory, newer: () => void, gone: () => boolean): IDBFactory {
  const open = (name: string, version?: number): IDBOpenDBRequest => {
    if (gone()) throw new Dexie.DatabaseClosedError('The local store was deleted. Reload to continue.');
    if (version === undefined) {
      newer();
      throw new NewerStoreError();
    }
    if (version % 10 !== 0) throw new SchemaDriftError();
    return factory.open(name, version);
  };
  return new Proxy(factory, {
    get(target, key): unknown {
      if (key === 'open') return open;
      const value: unknown = Reflect.get(target, key, target);
      return typeof value === 'function' ? (value.bind(target) as unknown) : value;
    },
  });
}

/** 端末の保存の名前。 */
export const LOCAL_DB_NAME = 'eliterundb';

/** 端末の保存。表の形を変えるときは、版を上げて、移す手順を足す。 */
export class LocalDb extends Dexie {
  declare readonly items: Table<ItemRow, ItemKey>;
  declare readonly ledger: EntityTable<LedgerRow, 'name'>;
  declare readonly state: EntityTable<StateRow, 'name'>;
  declare readonly link: EntityTable<LinkRow, 'name'>;
  declare readonly catalog: EntityTable<CatalogRow, 'name'>;
  declare readonly trash: EntityTable<TrashRow, 'n'>;
  declare readonly stash: EntityTable<StashRow, 'n'>;
  declare readonly notices: EntityTable<NoticeRow, 'n'>;
  /** この入れ物が、保存を消した・ほかのタブに、消された（真になったら、戻らない）。 */
  readonly #gone: { yes: boolean };
  /** 画面への知らせ（1回だけ。先に、版の知らせ〔`upgraded`・`newer`〕が済んでいても、`deleted` だけは、そのあとに、もう1回）。 */
  readonly #tell: (why: Displaced) => void;

  /** `options` の `indexedDB`・`IDBKeyRange` は、試験が、IndexedDB の代わりを渡すときに使う。 */
  constructor(name: string = LOCAL_DB_NAME, options: LocalDbOptions = {}) {
    const { displaced, indexedDB: given, ...dexie } = options;
    let told: Displaced | null = null;
    const tell = (why: Displaced): void => {
      if (told === 'deleted' || (told !== null && why !== 'deleted')) return;
      told = why;
      try {
        displaced?.(why);
      } catch (error) {
        console.error(error);
      }
    };
    // 試験が渡す作り物も、ブラウザのものも、IndexedDB の入口の形。無ければ（保存が使えない環境）、Dexie に任せる。
    // （Dexie は、入口に触れない環境では、既定の入口を、null にしている。）
    const factory = (given ?? Dexie.dependencies.indexedDB) as IDBFactory | null | undefined;
    const gone = { yes: false };
    const guarded =
      factory === undefined || factory === null
        ? {}
        : { indexedDB: refusingNewer(factory, () => tell('newer'), () => gone.yes) };
    super(name, { ...dexie, ...guarded });
    this.#gone = gone;
    this.#tell = tell;
    this.version(1).stores({
      items: '[kind+id], unsent, gone',
      ledger: 'name',
      trash: '++n, [kind+id]',
      stash: '++n, [kind+id]',
      notices: '++n',
    });
    // 版 2：回す仕掛けの覚えの表を足した（前からある表と、中身は、そのまま）。
    this.version(2).stores({ state: 'name' });
    // 版 3：ごみ箱・退避・知らせに、入れた時刻の索引を足した（期間を過ぎた行を、中身を読まずに、引く。DK-0060）。
    this.version(3).stores({
      trash: '++n, [kind+id], at',
      stash: '++n, [kind+id], at',
      notices: '++n, at',
    });
    // 版 4：同期を選んだことの覚えの表を足した（前からある表と、中身は、そのまま。DK-0078）。
    this.version(4).stores({ link: 'name' });
    // 版 5：ゲームの中のものの表の覚えの表を足した（前からある表と、中身は、そのまま。DK-0099）。
    this.version(5).stores({ catalog: 'name' });
    // ほかのタブが、この保存の版を上げる・この保存を消す、と知らされたら、閉じて、自動では、開き直さない（DK-0061）。
    // Dexie の既定は、閉じたあと、次の呼び出しで、開き直す（古い版のコードのまま、新しい版の保存を、読み書きする。
    // 消されたあとなら、空の保存を、作り直す）。false を返して、その既定を止める。このあと、このタブの読み書きは、失敗する。
    // 画面には、`displaced` で知らせる（閉じてから、知らせる）。
    // 保存の版が、このコードより新しいときは、開く前に、断る（`refusingNewer`）。
    // ほかに、`versionchange` の聞き手を、足さない（あとから足した聞き手が、先に呼ばれ、false を返すと、ここが、呼ばれない）。
    this.on('versionchange', (event) => {
      if (event.newVersion === null) gone.yes = true;
      this.close({ disableAutoOpen: true });
      tell(event.newVersion === null ? 'deleted' : 'upgraded');
      return false;
    });
  }

  /**
   * ほかのタブが、この保存を消す、と、タブ同士の知らせで伝えてきた（DK-0061・DK-0078）。閉じて、このあと、開かない。
   * 保存の知らせ（`versionchange`）は、接続を、ブラウザに閉じられていたタブには、届かない。届かなくても、
   * このタブの次の読み書きが、空の保存を、作り直さないようにする。画面には、`displaced` の `deleted` で知らせる（まだなら。
   * 先に、版の知らせが済んでいても：消した個人のデータを、画面に残さないため）。
   */
  abandon(): void {
    this.#gone.yes = true;
    this.close({ disableAutoOpen: true });
    this.#tell('deleted');
  }

  /** 保存を、丸ごと消す（`wipe` が呼ぶ）。このあと、この入れ物は、開かない（空の保存を、作り直さない）。 */
  override delete(closeOptions?: { disableAutoOpen: boolean }): ReturnType<Dexie['delete']> {
    this.#gone.yes = true;
    // Dexie は、引数を、渡したかどうかで見るので、無いときは、渡さない。
    return closeOptions === undefined ? super.delete() : super.delete(closeOptions);
  }
}

/**
 * この端末の保存を、丸ごと消す（1件・台帳・ごみ箱・退避・知らせ・回す仕掛けの覚え・同期を選んだことの覚え・ゲームの中のものの表の覚え。DK-0061）。
 * サーバーの写しには、触らない。
 * - 端末の中身は、本人の正本（消すと、まだ届いていない変更も、同期していない人のデータも、戻らない）。呼ぶのは、本人が、
 *   この端末の中身を消す、と選んだときだけ（同期のつなぎの `erase`。DK-0078）。端末を外す・外された・ログアウトした、では、呼ばない。
 *   同期の覚えを、初めに戻すことと、中身を消すことは、別。
 * - 呼ぶ前に、回す仕掛けを止める（`stop`）。消したあとの保存は、新しい名前の、つないでいない保存になる。
 * - 同じ保存を開いている、ほかのタブは、閉じられて、読み込み直すまで、読み書きできない。
 *   ほかのタブが、閉じないあいだ（裏で、ブラウザに止められている、など）は、終わらない（`db.on('blocked')` で分かる）。
 * - 消したあと、渡した `db` は、閉じたまま（`open()` も、断る。続けて使うなら、読み込み直す）。
 */
export async function wipe(db: LocalDb): Promise<void> {
  await db.delete();
}
