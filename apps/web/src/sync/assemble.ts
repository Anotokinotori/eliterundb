// 端末の保存・入れ物・読み書きの口・回す仕掛け・通信・同期のつなぎと、ゲームの中のものの表・画像・地図の引き方を、本物の部品で組み立てる
// （DK-0078・DK-0099・DK-0106・DK-0115）。
//
// 画面の殻が、読み込んだときに、1回だけ呼ぶ。組み立てただけでは、保存を開かず、要求も出さない
// （保存を開くのは、初めて読み書きしたとき。要求を出すのは、`sync.open()` が、同期を選んだことの覚えを見つけたときと、
// 本人が、つなぐ・外す・一覧を選んだときと、`catalog.open()`・`materials.open()`・`maps.open()` を呼んだあと）。
// - 入れ物の `changed` に、回す仕掛けの `poke` をつなぐ（機能の側が、知らせ忘れない。DK-0057）。
//   ルートの下書きだけを書いたときは、`DRAFT_SEND_MS` に1回にまとめる（DK-0212）。
// - 画面に出た（`visibilitychange`）・つながった（`online`）を、つなぎの `wake`（DK-0058）と、表・出してよいか・画像・地図の `wake` につなぐ。
// - 保存が、このタブでは、もう使えなくなった知らせ（`displaced`。DK-0061）を、つなぎにつなぐ（回す仕掛けを止めて、様子に出す）。
// - タブを1つにする仕掛け・タブのあいだの知らせの名前は、保存の名前から作る（保存を分けたら、名前も、分かれる）。
// - 保存を残してもらう依頼（`navigator.storage.persist()`。DK-0005）は、ここでは、出さない。本人に尋ねる窓を出すブラウザが
//   あるので、開いただけでは、出さない。本人が書いた、すぐあとに出す（`wrote`。DK-0198）。
import { neighborOriginOf } from '@eliterundb/domain';
import type { SyncKindName } from '@eliterundb/sync';
import { createApiClient, type ApiClient } from '../api/client.ts';
import { LOCAL_DB_NAME, LocalDb, type LocalDbOptions } from '../store/db.ts';
import { Records } from '../store/records.ts';
import { DeviceStore } from '../store/sync-store.ts';
import { CatalogShelf } from './catalog.ts';
import { DeviceSync, channelLinkBell } from './device-sync.ts';
import { Maps, type MapsOptions } from './maps.ts';
import { Materials, type Memory } from './materials.ts';
import { Pictures } from './pictures.ts';
import { SyncRunner, channelBell, systemClock, webLocksHold, type Clock } from './runner.ts';
import { httpTransport } from './transport.ts';

/** ルートの下書きだけを書いたとき、送るまで待つ長さ（1つめの書き込みから。根拠の無い決め）。端末には、すぐ残る。 */
export const DRAFT_SEND_MS = 60_000;

/** 出来事を聞く相手のうち、ここが使う口。 */
type Listening = Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;

/** 試験が、差し替えるもの。ふだんは、渡さない。 */
export interface AssembleOptions extends Pick<LocalDbOptions, 'indexedDB' | 'IDBKeyRange'> {
  /** 端末の保存の名前。 */
  readonly name?: string;
  /** API の窓口。 */
  readonly client?: ApiClient;
  /** タブを1つにする仕掛け（Web Locks）。null なら、使わない。 */
  readonly locks?: LockManager | null;
  /** 時計（待ち・時間切れ・知らせの時刻）。 */
  readonly clock?: Clock;
  /** 画面（`visibilitychange` を聞き、出ているかを見る）。 */
  readonly page?: Listening & { readonly visibilityState: DocumentVisibilityState };
  /** 窓（`online` を聞く）。 */
  readonly frame?: Listening;
  /** 開いているサイトの、ホストの名前（画像と地図の置き場所の住所が、ここから決まる）。 */
  readonly hostname?: string;
  /** 画像と地図の配信を止めていることの、覚える所（localStorage）。null なら、覚えない。 */
  readonly memory?: Memory;
  /** 本人が、作業データを書いたあとに、呼ぶ。only：この端末だけにあるか（同期していない）。 */
  readonly wrote?: (kind: SyncKindName, only: boolean) => void;
  /** 地図の置き場所との通信。 */
  readonly mapFetch?: MapsOptions['fetch'];
}

/** 覚える所。ブラウザが、使わせないとき（触れただけで投げるものがある）は、null。 */
function browserMemory(): Memory {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** 組み立てたもの。 */
export interface Device {
  /** 機能が、本人の作業データを、読む・書く口（DK-0059）。 */
  readonly records: Records;
  /** 入れ物のうち、画面が読む口（最後に同期した時刻・まだ届いていない数）と、古い行の片付け。 */
  readonly store: Pick<DeviceStore, 'state' | 'unsent' | 'tidy'>;
  /** 待たせているルートの下書きを、いま送る（編集の画面を離れたとき。待たせていなければ、何もしない）。 */
  sendDrafts(): void;
  /** 同期のつなぎ。読み込んだら、`open()` を呼ぶ。 */
  readonly sync: DeviceSync;
  /** ゲームの中のもの（キャラ・武器・聖遺物のセット）の表。読み込んだら、`open()` を呼ぶ（同期を選んでいなくても）。 */
  readonly catalog: CatalogShelf;
  /** 画像と地図を、出してよいか（配信を止めていないか）。読み込んだら、`open()` を呼ぶ。 */
  readonly materials: Materials;
  /** 表のものの、画像の引き方（配信を止めていれば、場所を返さない）。 */
  readonly pictures: Pictures;
  /** 地図の絵とデータの引き方（配信を止めていれば、何も返さない）。地図を出す画面を開いたら、`open()` を呼ぶ。 */
  readonly maps: Maps;
  /** 片付ける（聞くのをやめ、回す仕掛けを止めて、保存を閉じる）。このあとは、使わない。 */
  close(): void;
}

/** 本物の部品で、組み立てる。 */
export function assembleDevice(options: AssembleOptions = {}): Device {
  const name = options.name ?? LOCAL_DB_NAME;
  const client = options.client ?? createApiClient();
  const clock = options.clock ?? systemClock;
  const page = options.page ?? globalThis.document;
  const frame = options.frame ?? globalThis.window;
  // 保存の知らせは、つなぎが出来る前には、来ない（保存を開くのは、初めて読み書きしたとき）。
  const wired: { sync: DeviceSync | null } = { sync: null };
  const db = new LocalDb(name, {
    ...(options.indexedDB === undefined ? {} : { indexedDB: options.indexedDB }),
    ...(options.IDBKeyRange === undefined ? {} : { IDBKeyRange: options.IDBKeyRange }),
    displaced: (why) => {
      wired.sync?.displaced(why);
    },
  });
  // 待たせている下書きを、やめる関数（待たせていなければ、null）。送れば、下書きも、ほかの種類も、一緒に届く。
  let waiting: (() => void) | null = null;
  const send = (): void => {
    waiting?.();
    waiting = null;
    runner.poke();
  };
  const sendDrafts = (): void => {
    if (waiting !== null) send();
  };
  const store = new DeviceStore(db, {
    changed: (kinds) => {
      if (Array.from(kinds).every((kind) => kind === ('routeDraft' satisfies SyncKindName))) waiting ??= clock.after(DRAFT_SEND_MS, send);
      else send();
    },
  });
  const runner = new SyncRunner({
    store,
    transport: httpTransport({ client, account: async () => (await store.link())?.account ?? null, clock }),
    hold: options.locks === undefined ? webLocksHold(`${name}:sync`) : webLocksHold(`${name}:sync`, options.locks),
    bell: channelBell(`${name}:sync`),
    clock,
    visible: () => page.visibilityState !== 'hidden',
  });
  const sync = new DeviceSync({ db, store, runner, client, bell: channelLinkBell(`${name}:link`), clock });
  wired.sync = sync;
  const catalog = new CatalogShelf({ db, client, clock });
  const visible = (): boolean => page.visibilityState !== 'hidden';
  const hostname = options.hostname ?? globalThis.location?.hostname ?? '';
  const memory = options.memory === undefined ? browserMemory() : options.memory;
  const materials = new Materials({ client, clock, visible, memory });
  const pictures = new Pictures({ catalog, materials, clock, memory, origin: neighborOriginOf(hostname, 'pictures') });
  const maps = new Maps({ materials, clock, memory, origin: neighborOriginOf(hostname, 'mapdata'), ...(options.mapFetch === undefined ? {} : { fetch: options.mapFetch }) });
  const online = (): void => {
    sync.wake();
    void catalog.wake();
    void materials.wake();
    pictures.wake();
    void maps.wake();
  };
  const shown = (): void => {
    if (visible()) online();
    // 裏に回った：このあと、止められるかもしれない。
    else sendDrafts();
  };
  page.addEventListener('visibilitychange', shown);
  frame.addEventListener('online', online);
  return {
    records: new Records(db, store, () => clock.now(), (kind) => options.wrote?.(kind, sync.status().link !== 'on')),
    store,
    sendDrafts,
    sync,
    catalog,
    materials,
    pictures,
    maps,
    close: () => {
      page.removeEventListener('visibilitychange', shown);
      frame.removeEventListener('online', online);
      sync.close();
      materials.close();
      pictures.close();
      db.close();
    },
  };
}
