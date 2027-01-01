// 機能が、本人の作業データを、読む・書く口（DK-0059）。
//
// 種類の名前から、値の型が決まる（`SyncValues`。`SYNC_KINDS` から導く）。
// - 書くときは、種類の形の確かめに通してから、入れ物（`DeviceStore`。DK-0057）に渡す。通らない値は、書かずに、投げる。
//   ID は、値から決まる（呼ぶ側は、渡さない）。
// - 読むときは、確かめ直さない。端末の保存に入っているのは、ここを通った値か、サーバーの答えで、形の確かめを通った値だけ。
// - 画面が、変わるたびに読み直すには、Dexie の `liveQuery` で、ここの読む関数を包む見込み（試験の環境では、動きを確かめられていない。画面を作るときに、実機で確かめる）。
// - ごみ箱・退避・知らせも、ここから読む（新しい順）。戻す・捨てるは、入れ物に渡す（DK-0060）。
// - 1件ごとの、同期の印（届いていない・上限で入らなかった・断られた）も、ここから読む。
// - 初めて済ませたことの印（DK-0063）は、足す口（`markOnce`）からだけ、書く（丸ごと書く口・消す口は、この種類を、断る。印が、減らないように）。
//   実走を書くと、同じ書き込みで、「実走を残した」印も付く（完走なら、「完走した実走を残した」印も）。
// - 申請で最初から出すものの選び（DK-0178）は、項目を1つずつ選ぶ口（`choosePublish`）で書く（丸ごと書くと、書かなかった項目は、選んでいないことになる）。
// 何が残り、何が負けるか・いつ送るかは、ここでは決めない（入れ物と、回す仕掛け）。
import {
  RUN_FINISHED_MARK,
  RUN_SAVED_MARK,
  firstTimesSchema,
  NO_FIRST_TIMES,
  onceMarkSchema,
  publishChoicesOf,
  sameStops,
  withMark,
  type ChosenToPublish,
  type FirstTimes,
  type OnceMark,
  type PublishChoices,
  type PublishItem,
  type RouteStop,
} from '@eliterundb/domain';
import {
  FIRST_TIMES_ID,
  PUBLISH_CHOICES_ID,
  kindOf,
  SYNC_KINDS,
  type InvalidWhy,
  type Json,
  type JsonObject,
  type SyncKindName,
  type SyncValues,
} from '@eliterundb/sync';
import { Dexie } from 'dexie';
import type { ItemRow, LocalDb, NoticeRow, StashRow, TrashRow } from './db.ts';
import { type ExportFile, exportRecords } from './export.ts';
import type { DeviceStore, Hand, Link, LocalWrite, Restored } from './sync-store.ts';

// 初めて済ませたことの印の、種類の名前（丸ごと書く口・消す口が、断る種類）。
const FIRST_TIMES: string = 'firstTimes' satisfies SyncKindName;

/**
 * 印を足す書き込み。読めない中身（形の版が同じなら、無い）には、触らない。
 * もう付いている印だけなら、今と同じ値を返す（入れ物は、同じ値を、書かない）。
 */
function marking(...marks: readonly OnceMark[]): LocalWrite {
  return {
    kind: FIRST_TIMES,
    id: FIRST_TIMES_ID,
    next: (current) => {
      const parsed = current === null ? null : firstTimesSchema.safeParse(current);
      if (parsed?.success === false) return null;
      return { marks: withMark(parsed?.data ?? NO_FIRST_TIMES, ...marks).marks };
    },
  };
}

/** 入れ物のうち、ここが使う口。 */
type Store = Pick<DeviceStore, 'write' | 'erase' | 'together' | 'restoreTrash' | 'restoreStash' | 'discard' | 'link' | 'unsent' | 'state'>;

/** 丸ごと書ける種類（初めて済ませたことの印は、`markOnce` で足す）。 */
export type PutKindName = Exclude<SyncKindName, 'firstTimes'>;

/**
 * `together` の中で使う手（種類ごとの型つき）。書く・消すの決まりは、`put`・`remove` と同じ。待ってよいのは、この3つだけ。
 * 実走は、書けない（初めて済ませたことの印を、一緒に書くのは、`put` だけ）。
 */
export interface RecordsHand {
  /** いまの値。無ければ undefined、消してあれば null。 */
  get<Name extends SyncKindName>(kind: Name, id: string): Promise<SyncValues[Name] | null | undefined>;
  /** 作る・書き換える。中身が変わらなければ、偽。形に合わなければ、`InvalidRecordError` を投げて、取引ごと、やめる。 */
  put<Name extends Exclude<PutKindName, 'run'>>(kind: Name, value: SyncValues[Name]): Promise<boolean>;
  /** 消す（中身は、ごみ箱へ）。無い・もう消してあるなら、偽。 */
  remove(kind: PutKindName, id: string): Promise<boolean>;
}

/**
 * ごみ箱の1行（種類ごとの型つき）。`n` は、その行の番号（戻す・捨てるときに、渡す）。`at` は、入れた時刻。
 * `why`：`here` ここで消した・`elsewhere` ほかの端末で消された・`gone` 消されていたので、手元の変更ごと入れた。
 */
export type TrashEntry = {
  readonly [Name in SyncKindName]: Omit<TrashRow, 'kind' | 'value'> & { readonly kind: Name; readonly value: SyncValues[Name] };
}[SyncKindName];

/**
 * 退避の1行（書き換わる前の値）。`whole` が偽なら、`value` は、書き換わった項目だけ。
 * `why`：`lost` まだ届いていない手元の値が、負けた・`replaced` 届いていた値が、ほかの端末の変更で書き換わった・
 * `restored` ごみ箱か退避から戻したことで、書き換わった。
 */
export type StashEntry = {
  readonly [Name in SyncKindName]: Omit<StashRow, 'kind' | 'value' | 'whole'> & { readonly kind: Name } & (
      | { readonly whole: true; readonly value: SyncValues[Name] }
      | { readonly whole: false; readonly value: Partial<SyncValues[Name]> }
    );
}[SyncKindName];

/** 行に添える、その1件の、いまの値（無い・消してあるなら null）。 */
type Beside = { readonly now: JsonObject | null };
/** 戻せる物の全部（どちらも、新しい順）。 */
export interface Leftovers {
  readonly trash: readonly (TrashEntry & Beside)[];
  readonly stash: readonly (StashEntry & Beside)[];
}

/** 知らせの1行。`what`：`conflict` 先に変えられていた・`gone` 消されていた・`kept` 消すのを取りやめた・`rejected` サーバーが断った。 */
export type NoticeEntry = Omit<NoticeRow, 'kind'> & { readonly kind: SyncKindName };

/**
 * 1件の、同期の印。
 * - `unsent`：まだ、サーバーに届いていない変更がある（同期していない端末では、書いたものは、どれも真）。
 * - `over`：保存量の上限で、入らなかった（空きができるまで、送っても、入らない）。
 * - `rejected`：サーバーが断った理由（本人が直すまで、届かない）。断られていなければ null。
 */
export interface RecordMark {
  readonly unsent: boolean;
  readonly over: boolean;
  readonly rejected: InvalidWhy | null;
}

/** まだ届いていない1件。`removed` が真なら、消したことが、まだ届いていない。 */
export type PendingEntry = RecordMark & { readonly kind: SyncKindName; readonly id: string; readonly removed: boolean };

/** 種類ごとの件数。 */
export type KindCounts = readonly { readonly kind: SyncKindName; readonly count: number }[];

/**
 * 同期の、端末の側の今。`unsent` まだ届いていない数・`syncedAt` 最後に済んだ時刻。
 * `lists`：`over` 保存量の上限で入らなかった物・`rejected` サーバーが断った物（多い順）・`heavy` 場所を取っている物（大きい順。`over` があるときだけ）。
 */
export interface SyncGlance {
  readonly unsent: number;
  readonly syncedAt: number | null;
  readonly lists: { readonly over: KindCounts; readonly rejected: KindCounts; readonly heavy: KindCounts } | null;
}

/**
 * この端末にある物の数（消す前に見せる）。`made`：作ったもの（多い順。はじめての印は、作ったものに数えない）。`unsent`：そのうち、まだ届いていない数。
 * `link`：同期を選んだことの覚え（選んでいなければ、null）。
 */
export interface Holdings {
  readonly made: KindCounts;
  readonly unsent: number;
  readonly trash: number;
  readonly stash: number;
  readonly link: Link | null;
}

/** 種類ごとに数えて、`weight` の合計が大きい順に並べる（渡さなければ、件数の多い順）。 */
function tally(rows: readonly ItemRow[], weight: (row: ItemRow) => number = () => 1): KindCounts {
  const sums = new Map<string, { count: number; weight: number }>();
  for (const row of rows) {
    const sum = sums.get(row.kind) ?? { count: 0, weight: 0 };
    sums.set(row.kind, { count: sum.count + 1, weight: sum.weight + weight(row) });
  }
  return [...sums].sort(([, a], [, b]) => b.weight - a.weight).map(([kind, { count }]) => ({ kind: kind as SyncKindName, count }));
}

// 今の種類の表にある名前か（無くなった種類の行は、一覧に出さない。期間を過ぎれば、消える）。
function known(row: { readonly kind: string }): boolean {
  return kindOf(SYNC_KINDS, row.kind) !== undefined;
}

/** 残っている行の値が、今の形で読めるか（前の形の行が、残っていることがある）。 */
export function isReadable(kind: SyncKindName, value: unknown): boolean {
  return (kindOf(SYNC_KINDS, kind)?.idOf(value as JsonObject) ?? null) !== null;
}

/** くらべられない列（前の形の行）は、同じとしない。1つの行のために、一覧の全部を、読めなくしない。 */
function isSame(a: readonly RouteStop[], b: readonly RouteStop[]): boolean {
  try {
    return sameStops(a, b);
  } catch {
    return false;
  }
}

/** 渡した点の列の、どれかと、中身が同じかを見る関数を作る（長さで分けておく。1つずつ、全部とは、くらべない）。列でないもの（前の形の行）も、渡してよい。 */
export function sameAsAny(lists: readonly unknown[]): (stops: unknown) => boolean {
  const byLength = new Map<number, RouteStop[][]>();
  const isList = (some: unknown): some is RouteStop[] => Array.isArray(some);
  for (const list of lists.filter(isList)) byLength.set(list.length, [...(byLength.get(list.length) ?? []), list]);
  return (stops) => isList(stops) && (byLength.get(stops.length)?.some((other) => isSame(stops, other)) ?? false);
}

/** 1つの種類の、ごみ箱と退避（`Records.putAside`）。 */
export interface PutAside<Name extends SyncKindName> {
  readonly trash: readonly Extract<TrashEntry, { kind: Name }>[];
  readonly stash: readonly Extract<StashEntry, { kind: Name }>[];
}

const isDraft = (row: TrashEntry): row is Extract<TrashEntry, { kind: 'routeDraft' }> => row.kind === 'routeDraft';

/**
 * ごみ箱のうち、本人に見せる行（DK-0213）。中身が空か、この端末にあるどれかの版と同じ、ルートの下書きは、除く
 * （保存したとき・もとに戻したときに、片付けた分。本人は、消していない）。
 */
function withoutSaved(rows: TrashEntry[], versions: readonly { readonly stops: readonly RouteStop[] }[]): TrashEntry[] {
  const isSaved = sameAsAny([[], ...versions.map(({ stops }) => stops)]);
  return rows.filter((row) => !isDraft(row) || !isSaved(row.value.stops));
}

/** 書こうとした値が、種類の形に合わなかった。 */
export class InvalidRecordError extends Error {
  readonly kind: SyncKindName;

  constructor(kind: SyncKindName) {
    super(`The value does not fit the kind "${kind}".`);
    this.name = 'InvalidRecordError';
    this.kind = kind;
  }
}

/** 足すだけの種類（初めて済ませたことの印）を、丸ごと書こうとした・消そうとした（型を外して、呼んだとき）。 */
export class AddOnlyKindError extends Error {
  constructor() {
    super('This kind only takes added marks. It cannot be written whole or removed.');
    this.name = 'AddOnlyKindError';
  }
}

// 保存に入っている値を、その種類の型として読む（形は、入れるときに、確かめてある）。
function read<Name extends SyncKindName>(value: JsonObject): SyncValues[Name] {
  return value as unknown as SyncValues[Name];
}

/** 書く値を、JSON の値だけの写しにして、種類の形に合うかを見る。合わなければ、投げる（型を外して、知らない種類の名前を渡されても）。 */
function fit(kind: SyncKindName, value: unknown): { readonly id: string; readonly json: JsonObject } {
  if (kind === FIRST_TIMES) throw new AddOnlyKindError();
  const rule = kindOf(SYNC_KINDS, kind);
  const json = rule === undefined ? null : toJson(value);
  const id = rule === undefined || json === null ? null : rule.idOf(json);
  if (json === null || id === null) throw new InvalidRecordError(kind);
  return { id, json };
}

/** 本人の作業データを、種類ごとの型で、読む・書く。 */
export class Records {
  readonly #db: LocalDb;
  readonly #store: Store;
  readonly #now: () => number;
  readonly #wrote: (kind: SyncKindName) => void;

  /** `now` は、ごみ箱・退避に入れた時刻を決める時計。`wrote` は、本人が書いたあと（`put`・`choosePublish`）に、呼ぶ（DK-0198）。 */
  constructor(db: LocalDb, store: Store, now: () => number = () => Date.now(), wrote: (kind: SyncKindName) => void = () => {}) {
    this.#db = db;
    this.#store = store;
    this.#now = now;
    this.#wrote = wrote;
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
   * 初めて済ませたことの印は、ここでは書けない（`markOnce` で足す。型を外して呼べば、書かずに、`AddOnlyKindError`）。
   * 保存するのは、JSON の値だけでできた写し（`undefined` の項目は、落ちる）。JSON の値でないもの
   * （有限でない数・並びの中の `undefined` と穴・日付や、型で包んだ数 など、ふつうでないオブジェクト・関数）があれば、合わないものとして、断る。
   */
  async put<Name extends PutKindName>(kind: Name, value: SyncValues[Name]): Promise<string> {
    const { id, json } = fit(kind, value);
    const write: LocalWrite = { kind, id, value: json };
    // 実走を残したことは、その実走を消しても、覚えておく（DK-0063）。実走と、同じ書き込みで足す。
    // どの実走を「残した」と数えるかは、画面が決められるように、完走は、別の印でも覚える。
    const ran = json.outcome === 'finished' ? marking(RUN_SAVED_MARK, RUN_FINISHED_MARK) : marking(RUN_SAVED_MARK);
    await this.#store.write(kind === 'run' ? [write, ran] : [write]);
    this.#wrote(kind);
    return id;
  }

  /**
   * いくつかの1件を、見ながら、作る・書き換える・消す（DK-0210）。1つの取引なので、全部が入るか、何も入らないか。
   * 読んでから書くまでのあいだに、ほかのタブの書き込みも、届いた変更も、入らない。答えは、`work` の答え。
   */
  async together<Answer>(work: (hand: RecordsHand) => Promise<Answer>): Promise<Answer> {
    const wrote = new Set<SyncKindName>();
    const answer = await this.#store.together(this.#now(), (hand: Hand) =>
      work({
        get: async <Name extends SyncKindName>(kind: Name, id: string) => {
          const value = await hand.get(kind, id);
          return value === undefined || value === null ? value : read<Name>(value);
        },
        put: async (kind, value) => {
          const { id, json } = fit(kind, value);
          const did = await hand.put(kind, id, json);
          if (did) wrote.add(kind);
          return did;
        },
        remove: async (kind, id) => {
          if (kind === FIRST_TIMES) throw new AddOnlyKindError();
          return hand.remove(kind, id);
        },
      }),
    );
    for (const kind of wrote) this.#wrote(kind);
    return answer;
  }

  /**
   * 初めて済ませたことの印（DK-0063）。まだ、何も足していなければ、空。
   * どの画面も読むので、ここだけは、読んだ値を確かめる。読めない中身は、空として返す（画面を、止めない）。
   */
  async firstTimes(): Promise<FirstTimes> {
    const parsed = firstTimesSchema.safeParse(await this.get('firstTimes', FIRST_TIMES_ID));
    return parsed.success ? parsed.data : NO_FIRST_TIMES;
  }

  /**
   * 印を足す。もう付いていれば、何も書かない。名前が、印の書き方に合わなければ、書かずに、`InvalidRecordError` を投げる。
   * ほかのタブが、同時に、別の印を足しても、どちらも残る。
   */
  async markOnce(mark: OnceMark): Promise<void> {
    if (!onceMarkSchema.safeParse(mark).success) throw new InvalidRecordError('firstTimes');
    await this.#store.write([marking(mark)]);
  }

  /** 申請で、最初から出すもの（DK-0178）。まだ選んでいない項目は、初めの値。 */
  async publishChoices(): Promise<PublishChoices> {
    return publishChoicesOf((await this.get('publishChoices', PUBLISH_CHOICES_ID)) ?? null);
  }

  /** そのうちの1つを、出す・出さないに決める。ほかのタブが、同時に、別の項目を変えても、どちらも残る。 */
  async choosePublish(item: PublishItem, on: boolean): Promise<void> {
    const next = (current: JsonObject | null) => ({ ...current, [item]: on }) satisfies ChosenToPublish;
    await this.#store.write([{ kind: 'publishChoices' satisfies SyncKindName, id: PUBLISH_CHOICES_ID, next }]);
    this.#wrote('publishChoices');
  }

  /** 1件を消す（中身は、ごみ箱へ）。無ければ、何もしない。初めて済ませたことの印は、消せない（型を外して呼べば、`AddOnlyKindError`）。 */
  async remove(kind: PutKindName, id: string): Promise<void> {
    if (kind === FIRST_TIMES) throw new AddOnlyKindError();
    await this.#store.erase(kind, id, this.#now());
  }

  /** 1件の、同期の印（消してある1件にも、消したことが届くまでは、ある）。端末が、その1件を覚えていなければ、undefined。 */
  async mark(kind: SyncKindName, id: string): Promise<RecordMark | undefined> {
    const row = await this.#db.items.get([kind, id]);
    return row === undefined ? undefined : { unsent: row.dirty.length > 0, over: row.over, rejected: row.rejected };
  }

  /**
   * まだ届いていない1件の全部（種類 → ID の順）。同期の様子を見せる画面が、使う。
   * 届いていない行を、全部読む（同期していない端末では、書いたものの全部になるので、呼ばない。数だけなら、入れ物の `unsent()`）。
   */
  async pending(): Promise<PendingEntry[]> {
    const rows = await this.#db.items.where('unsent').equals(1).toArray();
    return rows.filter(known).map((row) => ({
      kind: row.kind as SyncKindName,
      id: row.id,
      removed: row.value === null,
      unsent: true,
      over: row.over,
      rejected: row.rejected,
    }));
  }

  /**
   * 同期の節（screens/account/sync-part.tsx）が見せる、端末の側の今。`deep` が偽なら、数だけ（`lists` は null）。
   * 真なら、届いていない行の中身も読む（入らなかった物があれば、生きている行の全部も）。回っているあいだは、呼ばない。
   * 1つの取引で読む：同じ時の答えになり、見張り（app/watch.ts）が、どの表の変化にも気づく。
   */
  async syncing(deep: boolean): Promise<SyncGlance> {
    const db = this.#db;
    return db.transaction('r', [db.items, db.state], async () => {
      const unsent = await this.#store.unsent();
      const { syncedAt } = await this.#store.state();
      if (!deep) return { unsent, syncedAt, lists: null };
      const rows = unsent > 0 ? (await db.items.where('unsent').equals(1).toArray()).filter(known) : [];
      const over = tally(rows.filter((row) => row.over));
      const rejected = tally(rows.filter((row) => row.rejected !== null));
      const heavy = over.length > 0 ? tally((await db.items.toArray()).filter((row) => row.value !== null && known(row)), (row) => JSON.stringify(row.value).length) : [];
      return { unsent, syncedAt, lists: { over, rejected, heavy } };
    });
  }

  /** この端末にある物を、数える。1つの取引で読む訳は、`syncing` と同じ。 */
  async holdings(): Promise<Holdings> {
    const db = this.#db;
    return db.transaction('r', [db.items, db.trash, db.stash, db.link], async () => {
      const rows = (await db.items.toArray()).filter((row) => known(row) && row.kind !== FIRST_TIMES && row.value !== null);
      const versions = rows.flatMap(({ kind, value }) => (kind === 'routeVersion' && value !== null ? [read<'routeVersion'>(value)] : []));
      return { made: tally(rows), unsent: rows.filter((row) => row.unsent === 1).length, trash: withoutSaved(await this.trash(), versions).length, stash: (await this.stash()).length, link: await this.#store.link() };
    });
  }

  /** 1つのファイルで受け取る中身（DK-0062）。 */
  async file(): Promise<ExportFile> {
    return exportRecords(this.#db, this.#now());
  }

  /** 同期を選んだことの覚え（選んでいなければ、null）。つなぎの様子（sync/device-sync.ts）は、覚えを読む前も「選んでいない」と言う。 */
  async link(): Promise<Link | null> {
    return this.#store.link();
  }

  /** ごみ箱の中身（新しい順）。値は、入れたときの形のまま（読むときは、確かめ直さない。戻すときに、確かめる）。 */
  async trash(): Promise<TrashEntry[]> {
    const rows = await this.#db.trash.toCollection().reverse().toArray();
    return rows.filter(known) as unknown as TrashEntry[];
  }

  /** 退避の中身（新しい順）。 */
  async stash(): Promise<StashEntry[]> {
    const rows = await this.#db.stash.toCollection().reverse().toArray();
    return rows.filter(known) as unknown as StashEntry[];
  }

  /** 1つの種類（`id` を渡せば、その1件）の、ごみ箱と退避の行（どちらも、新しい順）。わけは、`why`。退避の値は、負けた項目だけのことがある。 */
  async putAside<Name extends SyncKindName>(kind: Name, id?: string): Promise<PutAside<Name>> {
    const range = [[kind, id ?? Dexie.minKey], [kind, id ?? Dexie.maxKey], true, true] as const;
    const newest = (a: { readonly n: number }, b: { readonly n: number }): number => b.n - a.n;
    const trash = await this.#db.trash.where('[kind+id]').between(...range).toArray();
    const stash = await this.#db.stash.where('[kind+id]').between(...range).toArray();
    return { trash: trash.toSorted(newest), stash: stash.toSorted(newest) } as unknown as PutAside<Name>;
  }

  /** ごみ箱と退避の中身に、いまの値を添える（`now`）。1つの取引で読む訳は、`syncing` と同じ。 */
  async leftovers(): Promise<Leftovers> {
    const db = this.#db;
    return db.transaction('r', [db.trash, db.stash, db.items], async () => {
      const beside = async <Row extends { readonly kind: string; readonly id: string }>(rows: readonly Row[]) => {
        const items = await db.items.bulkGet(rows.map(({ kind, id }) => [kind, id]));
        return rows.map((row, at) => ({ ...row, now: items[at]?.value ?? null }));
      };
      const trash = await this.trash();
      // 版を読むのは、下書きの行があるときだけ。（読む所は、ここに開いて書く：見張りの中の取引は、async の入れ子が深いと、途中で閉じる。）
      const versions = trash.some(isDraft) ? await this.list('routeVersion') : [];
      return { trash: await beside(withoutSaved(trash, versions)), stash: await beside(await this.stash()) };
    });
  }

  /** 本人への知らせ（新しい順）。読んだら、`discard` で消す。 */
  async notices(): Promise<NoticeEntry[]> {
    const rows = await this.#db.notices.toCollection().reverse().toArray();
    return rows.filter(known) as unknown as NoticeEntry[];
  }

  /** ごみ箱の1行を、戻す（`n` は、その行の番号）。書き換わる値があれば、退避に残る。 */
  async restoreTrash(n: number): Promise<Restored> {
    return this.#store.restoreTrash(n, this.#now());
  }

  /** 退避の1行を、戻す。書き換わる前の値は、退避に残る。 */
  async restoreStash(n: number): Promise<Restored> {
    return this.#store.restoreStash(n, this.#now());
  }

  /** ごみ箱・退避・知らせの1行を、捨てる（戻さずに、消す）。 */
  async discard(from: 'trash' | 'stash' | 'notices', n: number): Promise<void> {
    await this.#store.discard(from, n);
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
