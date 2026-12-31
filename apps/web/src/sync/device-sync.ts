// 端末の側の、同期のつなぎ（DK-0078）。端末の入れ物（DK-0057）・回す仕掛け（DK-0058）・API の窓口（DK-0064）を結ぶ。
// 回す仕掛けを `start`・`stop` するのは、ここだけ（画面は、ここの口を呼ぶ）。
//
// - 回し始めるのは、本人が、同期を選んだあとだけ（DATA-DEC-0004）。選んだことは、端末の保存に覚える（入れ物の `link`）。
//   画面を開いたとき（`open`）は、その覚えが `on` のときにだけ、回し始める。ここを作っただけ・ログインしただけでは、要求を出さない。
// - どの要求にも、どのアカウントのつもりかを書く（@eliterundb/api-contract の account.ts）。本人の操作には、画面が、そのとき見せている
//   アカウントの番号を渡す（この端末を外すときと、同期の要求〔transport.ts〕では、この保存を、つないだ人）。ほかのタブで、ログインが
//   入れ替わっていたら、サーバーが断る（見せている人と、効く相手が、食い違わない）。
// - 同期を選ぶ（`connect`）：この保存が、別のアカウントの写しに、つないだことがあれば、つながない →
//   つなぐ道（DK-0077）を呼ぶ → 覚える → 回し始める。つなぐ道を呼ぶのは、`connect` だけ（画面は、本人の操作にだけ、つなぐ）。
// - この端末を外す（`disconnect`）：回す仕掛けを止める → 外す道を呼ぶ → 覚える。端末の中身は、消さない。
// - サーバーに、つながれていない、と断られたら（回す仕掛けの `unlinked`。外された・サーバーの写しを消す予約がある）：そう覚えて（`cut`）、止める。読み込み直しても、
//   回し始めない。つなぎ直すのは、本人が、もう一度 `connect` を選んだときだけ（勝手には、つなぐ道を呼ばない）。
// - 通されなくなって止まったあと（ログインが切れた・入室の欄が無い・利用を止められている・退会の予約がある・同期を止められている）の、始め直し：
//   画面を開いたとき（`open`）。開いたままのタブでは、画面に戻った・つながったとき（`wake`）に、止まってから `HALT_RETRY_MS` が
//   過ぎていれば。本人が「もう一度試す」を選んだとき（`retry`）と、退会の予約を取り消したとき（`cancelWithdrawal`）、また通ると画面が知ったとき（`cleared`）は、待たない。
//   時計では、始め直さない。
// - 退会（`withdraw`。DK-0082）は、サーバーに、予約を置く道を呼ぶだけ。端末の覚えも、中身も、変えない（取り消せば、続きから）。
// - 端末の中身を消す（`erase`）のは、本人が、そう選んだときだけ。外す・外された・ログアウトした、では、消さない。
//   サーバーの写しを消す（`eraseCopy`。DK-0079）ときも、消さない（消すのは、サーバーの側だけ。予約を置く道を呼ぶ）。
// - 答えを待つのは、どれも、`REPLY_WAIT` まで（過ぎたら `offline`）。どれも、もう一度送っても、同じ結果になる。
//   届いていて、答えだけが無かったとき：つなぐは、押し直せば `linked`。外す・写しを消す予約は、仕掛けが回るので、次の要求が断られて `cut` になる。
//   退会だけは、届いていれば、ログインが切れていて、2度めは `signed-out` で断られる。答えの無かったあとなら、`unsure` と言う。
// - ほかのタブとは、知らせ合う（`LinkBell`）。つないだ・外した・外された：覚えを読み直して、回す仕掛けを、合わせる。
//   消す：保存を閉じて、開き直さない（DK-0061）。
import { ACCOUNT_HEADER, type ApiReply, type DeviceTraits, deviceTraitsOf, type RefusedCode } from '@eliterundb/api-contract';
import { ask, REPLY_WAIT } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import { wipe, type Displaced, type LocalDb } from '../store/db.ts';
import type { DeviceStore, Link } from '../store/sync-store.ts';
import type { Clock, SyncRunner, SyncStatus } from './runner.ts';

/**
 * 通されなくなって止まったあと、画面に戻った・つながった、で、始め直すまでに、空ける間（根拠の無い決め。DK-0078）。
 * 止まった訳（ログインが切れた・入室の欄が無い・利用を止められている・退会の予約がある・同期を止められている）が、いつ片付くかは、端末には、分からない
 * （止めの期限も、知らされない）。画面に戻るたびに、通らない要求を出さないように、間を空ける。
 */
export const HALT_RETRY_MS = 15 * 60_000;

/** ほかのタブへの知らせ。`changed`：同期を選んだことの覚えが、変わった。`wiped`：この端末の中身を、消す。 */
export type LinkNews = 'changed' | 'wiped';

/** タブのあいだで、つなぎの様子を知らせ合う道。自分が知らせたものは、自分には聞こえない。 */
export interface LinkBell {
  tell(news: LinkNews): void;
  /** 聞き始める。返す関数で、やめる。 */
  listen(heard: (news: LinkNews) => void): () => void;
}

/**
 * うまくいかなかった訳（つなぐ・外す・一覧で、同じ）。
 * - `signed-out`：ログインしていない（切れた）。`not-admitted`：入室を許可されていない。`suspended`：利用を、止められている。
 * - `withdrawing`：退会の予約がある（取り消すまで、通らない。DK-0082）。
 * - `switched`：今のログインが、画面が見せている人（この端末を外すときは、この保存を、つないだ人）では、ない（ほかのタブで、ログインが
 *   替わった）。何も、変わっていない。ログインの今を読み直して、だれの物かを、出し直す。
 * - `busy`：今は、受けない（止めている・休んでいる・その日の枠・要求が続きすぎた）。`retryAfterMs` は、言われた待ち時間（言われなければ null）。
 * - `offline`：届かなかった（あとで、やり直せる）。
 * - `failed`：そのほか（この画面か、サーバーの誤り・版の食い違い・端末の保存を、読み書きできなかった）。読み込み直しを、案内する。
 */
export type Trouble =
  | { readonly type: 'signed-out' | 'not-admitted' | 'suspended' | 'withdrawing' | 'switched' | 'offline' | 'failed' }
  | { readonly type: 'busy'; readonly retryAfterMs: number | null };

/**
 * 同期を選んだ結果。
 * - `linked`：つないで、回し始めた（もう、つないであったときも）。
 * - `full`：つないでおける数が、いっぱい（一覧を見せて、外してから、つなぐ。DK-0077）。
 * - `erasing`：サーバーの写しを消す予約があるので、つながない（取り消してから、つなぐ。`keepCopy`。DK-0079）。
 * - `other-account`：この端末の保存は、別のアカウントの写しに、つないだことがある。つながない
 *   （つなぐには、本人が、この端末の中身を消してから。`erase`）。
 */
export type Connected = { readonly type: 'linked' | 'full' | 'erasing' | 'other-account' } | Trouble;

/** この端末を外した結果。`unlinked`：外した（一覧に、もう無かったときも）。端末の中身は、残る。 */
export type Disconnected = { readonly type: 'unlinked' } | Trouble;

/** 端末を外した結果（一覧の画面から）。`removed`：外す道が、答えた。`was` は、一覧にあって、外したか（もう無ければ、偽）。 */
export type Removed = { readonly type: 'removed'; readonly was: boolean } | Trouble;

/** つないだ端末の1台。`here` は、この端末か（この保存を、つないだ人の一覧でだけ、付く）。`traits` は、その端末が言った手がかり（分からなければ、null。DK-0185）。 */
export interface ListedDevice {
  readonly device: string;
  readonly linkedAt: number;
  readonly traits: DeviceTraits | null;
  readonly here: boolean;
}

/** サーバーの写しを消す予約（DK-0079）。`requestedAt` は、選んだ時刻。`dueAt` は、サーバーが消す時刻（どちらも、1970 年からのミリ秒）。 */
export interface CopyErasing {
  readonly requestedAt: number;
  readonly dueAt: number;
}

/** つないだ端末の一覧の、答えの中身。 */
interface Listing<Device> {
  /** つないだ順。 */
  readonly devices: readonly Device[];
  /** つないでおける数。 */
  readonly limit: number;
  /** 写しを消す予約（無ければ、null）。 */
  readonly erasing: CopyErasing | null;
  /** 管理者が、この人の同期を止めた時刻（1970 年からのミリ秒。止めていなければ、null。DK-0081）。 */
  readonly heldSince: number | null;
}

/** つないだ端末の一覧。 */
export type Listed = ({ readonly type: 'listed' } & Listing<ListedDevice>) | Trouble;

/**
 * さいごに分かった、サーバーの一覧のこと。読んだときと、ここから替えたときに、新しくなる（開いているあいだだけ、覚える）。
 * - `devices`：つないだ端末。まだ読んでいなければ、null。`full`：もう、つなげる数が、いっぱい。
 * - `erasing`：写しを消す予約。無ければ、false。まだ分からなければ、null。`dueAt` は、消す時刻（あることだけが分かっていれば、null）。
 */
export interface Seen {
  readonly devices: readonly ListedDevice[] | null;
  readonly full: boolean;
  readonly erasing: { readonly dueAt: number | null } | false | null;
}
const UNSEEN: Seen = { devices: null, full: false, erasing: null };

/** サーバーの写しを消す、と選んだ結果。`erasing`：予約が、置いてある（もう、置いてあったときも。そのときは、前の時刻のまま）。 */
export type CopyErased = ({ readonly type: 'erasing' } & CopyErasing) | Trouble;

/** 写しを消す予約を、取り消した結果。`kept`：取り消す道が、答えた。`was` は、予約があって、取り消したか（無ければ・もう消えていれば、偽）。 */
export type CopyKept = { readonly type: 'kept'; readonly was: boolean } | Trouble;

/**
 * 退会を選んだ結果（DK-0082）。`withdrawing`：予約が、置いてある（もう、置いてあったときも。そのときは、前の時刻のまま）。`dueAt` は、サーバーが消す時刻。
 * `unsure`：前に送った答えが来ないまま、もう一度送ったら、ログインが切れていた。予約は、置かれているかもしれない（入り直すと、分かる）。
 */
export type Withdrawn = { readonly type: 'withdrawing'; readonly requestedAt: number; readonly dueAt: number } | { readonly type: 'unsure' } | Trouble;

/** 退会の予約を、取り消した結果。`cancelled`：取り消す道が、答えた。`was` は、予約があって、取り消したか（無ければ・もう消し始めていれば、偽）。 */
export type WithdrawalCancelled = { readonly type: 'cancelled'; readonly was: boolean } | Trouble;

/**
 * 画面に出すための、様子。
 * - `link`：`none` まだ、同期を選んでいない（覚えを読む前も。画面は、入れ物の `link()` も見る）。`on` 選んで、つないである。`off` 本人が、この端末を外した。
 *   `cut` サーバーに、つながれていない、と断られた（ほかの端末から外された・別のアカウントでログインしている・
 *   サーバーの写しを消す予約がある〔この端末で、そう選んだときは、断られる前に、そう覚える〕・写しが、もう消えた）。
 * - `account`：つないだ（つないでいた）先のアカウントの番号。`none` なら null。ログインの今の番号と違えば、
 *   この端末の保存は、別のアカウントのもの（`connect` は、`other-account` を返す）。
 * - `sync`：回す仕掛けの様子（`link` が `on` でなければ、`stopped`）。
 * - `displaced`：この保存が、このタブでは、もう使えない訳（読み込み直しを、案内する。DK-0061）。使えるなら null。
 */
export interface DeviceSyncStatus {
  readonly link: 'none' | Link['phase'];
  readonly account: string | null;
  readonly sync: SyncStatus;
  readonly displaced: Displaced | null;
}

const FAILED: Trouble = { type: 'failed' };
/** 直るまで、待つ（待ち時間は、言われない）。 */
const WAIT: Trouble = { type: 'busy', retryAfterMs: null };

/**
 * 断りの名前ごとの、訳。約束事に、名前が増えたら、ここに足すまで、型の確かめで止まる（どう扱うかを、決めずに、通さない）。
 */
const REFUSED: Readonly<Record<RefusedCode | 'unknown', Trouble>> = {
  'signed-out': { type: 'signed-out' },
  'not-admitted': { type: 'not-admitted' },
  suspended: { type: 'suspended' },
  withdrawing: { type: 'withdrawing' },
  // 止めている・休んでいる：運営が戻すまで、通らない。
  maintenance: WAIT,
  'feature-stopped': WAIT,
  'feature-resting': WAIT,
  'other-account': { type: 'switched' },
  // ここが呼ぶ道は、返さない名前か、同じ要求を送り直しても、通らない断り。
  'bad-request': FAILED,
  'too-large': FAILED,
  'cross-origin': FAILED,
  'not-found': FAILED,
  'not-admin': FAILED,
  'passkey-needed': FAILED,
  unlinked: FAILED,
  'sync-held': FAILED,
  unknown: FAILED,
};

/** どのアカウントのつもりで送るか。 */
function meantFor(account: string): { readonly headers: Record<string, string> } {
  return { headers: { [ACCOUNT_HEADER]: account } };
}

/** うまくいかなかった答えを、訳に当てる。 */
function troubleOf(reply: Exclude<ApiReply<unknown>, { readonly type: 'ok' }>): Trouble {
  if (reply.type === 'offline') return { type: 'offline' };
  if (reply.type === 'busy') return { type: 'busy', retryAfterMs: reply.retryAfterMs };
  // 表に無い名前（型の外の値）は、知らない断りとして扱う。
  return Object.hasOwn(REFUSED, reply.code) ? REFUSED[reply.code] : FAILED;
}

// 答えの本文は、形の確かめの前の値（api/ask.ts）。使う欄だけを、ここで確かめる（合わなければ、null）。

function fieldOf(body: unknown, name: string): unknown {
  return typeof body === 'object' && body !== null && Object.hasOwn(body, name) ? (body as Readonly<Record<string, unknown>>)[name] : undefined;
}

/** 真偽の欄を、1つ。 */
function flagOf(body: unknown, name: string): boolean | null {
  const flag = fieldOf(body, name);
  return typeof flag === 'boolean' ? flag : null;
}

/** 予約の欄（写しを消す・退会）。無ければ（欄が無い・null）、null。形が違えば、undefined。 */
function erasingOf(value: unknown): CopyErasing | null | undefined {
  if (value === undefined || value === null) return null;
  const requestedAt = fieldOf(value, 'requestedAt');
  const dueAt = fieldOf(value, 'dueAt');
  return typeof requestedAt === 'number' && typeof dueAt === 'number' ? { requestedAt, dueAt } : undefined;
}

/** 一覧の答え。 */
function listingOf(body: unknown): Listing<Omit<ListedDevice, 'here'>> | null {
  const rows = fieldOf(body, 'devices');
  const limit = fieldOf(body, 'limit');
  const erasing = erasingOf(fieldOf(body, 'erasing'));
  // 止めた時刻の欄は、無ければ（前の版のサーバー）、止めていないものとして読む。
  const heldSince = fieldOf(body, 'heldSince') ?? null;
  if (!Array.isArray(rows) || typeof limit !== 'number' || erasing === undefined || (heldSince !== null && typeof heldSince !== 'number')) return null;
  const devices: Omit<ListedDevice, 'here'>[] = [];
  for (const row of rows as readonly unknown[]) {
    const device = fieldOf(row, 'device');
    const linkedAt = fieldOf(row, 'linkedAt');
    if (typeof device !== 'string' || typeof linkedAt !== 'number') return null;
    devices.push({ device, linkedAt, traits: deviceTraitsOf(fieldOf(row, 'traits')) });
  }
  return { devices, limit, erasing, heldSince };
}

/** `start` し直せば、通るかもしれない止まり方か（本人のログインし直し・退会の予約の取り消し・運営の操作・止めの期限で、片付く）。 */
function restartable(sync: SyncStatus): boolean {
  return sync.state === 'blocked' && (sync.why === 'signed-out' || sync.why === 'not-admitted' || sync.why === 'suspended' || sync.why === 'withdrawing' || sync.why === 'sync-held');
}

/** 組み立てるときに、渡すもの。 */
export interface DeviceSyncParts {
  /** 端末の保存（消すときと、ほかのタブに消されるときに、使う）。 */
  readonly db: LocalDb;
  readonly store: Pick<DeviceStore, 'name' | 'link' | 'linkAs' | 'unlinkHere' | 'cutOff'>;
  readonly runner: Pick<SyncRunner, 'start' | 'stop' | 'wake' | 'retry' | 'pause' | 'resume' | 'status' | 'subscribe'>;
  readonly client: ApiClient;
  readonly bell: LinkBell;
  readonly clock: Pick<Clock, 'now'>;
}

/** 端末の側の、同期のつなぎ。操作の `shown` は、画面が、そのとき見せているアカウントの番号（ログインの今の答えの `id`）。 */
export class DeviceSync {
  readonly #db: LocalDb;
  readonly #store: DeviceSyncParts['store'];
  readonly #runner: DeviceSyncParts['runner'];
  readonly #client: ApiClient;
  readonly #bell: LinkBell;
  readonly #clock: Pick<Clock, 'now'>;
  readonly #listeners = new Set<(status: DeviceSyncStatus) => void>();
  /** 聞くのを、やめる関数（回す仕掛けの様子・ほかのタブの知らせ）。 */
  readonly #deaf: (() => void)[] = [];
  /** 同期を選んだことの覚えの、写し（正本は、端末の保存）。 */
  #link: Link | null = null;
  #displaced: Displaced | null = null;
  /** 通されなくなって、止まった時刻（止まっていなければ null）。止まったままのあいだは、変えない。 */
  #haltedAt: number | null = null;
  /**
   * 退会の予約を取り消した答えが、やりとりの最中に着いた（`cancelWithdrawal`）。取り消す前に出た要求が、まだ飛んでいて、あとから、
   * 退会の予約がある、と断られうる。次に、様子が変わるまでだけ、真（`#watch` が、読んで、下ろす）。
   */
  #lateRefusal = false;
  #hearing = false;
  #closed = false;
  #seen: { readonly account: string; readonly seen: Seen } = { account: '', seen: UNSEEN };
  /** `#seen` が、替わった回数。 */
  #turn = 0;
  /** `#seen` が替わったことを、まだ伝えていない。 */
  #news = false;
  /** 退会を送って、答えが来なかった人。 */
  #unanswered: string | null = null;
  /** 覚えを読み書きする仕事を、1つずつ、順に行う。 */
  #queue: Promise<unknown> = Promise.resolve();
  #status: DeviceSyncStatus;

  constructor(parts: DeviceSyncParts) {
    this.#db = parts.db;
    this.#store = parts.store;
    this.#runner = parts.runner;
    this.#client = parts.client;
    this.#bell = parts.bell;
    this.#clock = parts.clock;
    this.#status = { link: 'none', account: null, sync: parts.runner.status(), displaced: null };
    this.#deaf.push(
      parts.runner.subscribe((sync) => {
        this.#watch(sync);
      }),
    );
  }

  /** 今の様子。 */
  status(): DeviceSyncStatus {
    return this.#status;
  }

  /** さいごに分かった、`shown` の人の一覧のこと（読みには行かない）。替わるまでは、同じ物を返す。 */
  seen(shown: string): Seen {
    return this.#seen.account === shown ? this.#seen.seen : UNSEEN;
  }

  /** 様子が変わるたびに、呼ぶ（一覧のことが分かったときも）。返す関数で、やめる。 */
  subscribe(listener: (status: DeviceSyncStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  /**
   * 画面を開いたとき（読み込むたびに、1回）。同期を選んだことの覚えを読み、つないであれば（`on`）、回し始める。
   * 選んでいなければ、何も送らない（端末の保存の名前も、決めない）。端末の保存を読めなければ、投げる。
   */
  async open(): Promise<void> {
    await this.#serial(async () => {
      // 保存が、もう使えなくなっていても、聞き始める（ほかのタブが、消す、と知らせたら、保存を、開き直さないようにする）。
      this.#listen();
      await this.#settle();
    });
  }

  /**
   * 本人が、同期を選んだ（「このスマホをつなぐ」「バックアップする」。DATA-DEC-0004）。本人の操作にだけ、つなぐ。
   * この保存が、別のアカウントのものでなければ、この端末の保存の名前で、つなぐ道を呼ぶ。つながったら、覚えて、回し始める。投げない。
   * `traits` は、一覧で見分けるための、この端末の手がかり（画面が読む。DK-0185）。
   */
  async connect(shown: string, traits: DeviceTraits | null = null): Promise<Connected> {
    return this.#serial(async (): Promise<Connected> => {
      if (this.#unusable()) return FAILED;
      try {
        this.#listen();
        const before = await this.#store.link();
        // この保存の台帳と中身は、前に、つないだ人の写しに対するもの。別の人の写しに、つなぐと、2人のデータが、混ざる。
        if (before !== null && before.account !== shown) return { type: 'other-account' };
        // 覚えを読んでいるあいだに、このタブが閉じた・保存が、使えなくなった。名前を決めず、つなぐ道も、呼ばない。
        if (this.#unusable()) return FAILED;
        // 保存の名前は、ここで、初めて決まる（つなぐ道に渡すので）。
        const device = await this.#store.name();
        // 名前を決めているあいだに、このタブが閉じた・保存が、使えなくなった。つなぐ道を、呼ばない（決めた名前は、保存に残る）。
        if (this.#unusable()) return FAILED;
        const reply = await ask((init) => this.#client.api.sync.devices.link.$post({ json: { device, ...(traits && { traits }) } }, { init, ...meantFor(shown) }), REPLY_WAIT);
        if (reply.type !== 'ok') return troubleOf(reply);
        const linked = flagOf(reply.body, 'linked');
        if (linked === null) return FAILED;
        // 足されなかった：写しを消す予約があるか（DK-0079）、一覧が、いっぱい。
        if (!linked) {
          const erasing = flagOf(reply.body, 'erasing') === true;
          this.#see(shown, erasing ? { erasing: this.seen(shown).erasing || { dueAt: null } } : { full: true, erasing: false });
          return { type: erasing ? 'erasing' : 'full' };
        }
        // つなぐ道を待っているあいだに、このタブが閉じた・保存が、使えなくなった。覚えず、回し始めない。
        // 一覧に足した行は、残る。読み込み直して、選び直すと、保存の名前が、同じなら、その行に、つながる
        // （ほかのタブが、端末の中身を消したあとなら、名前が、新しくなり、前の行は、本人が外すまで、一覧に残る）。
        if (this.#unusable()) return FAILED;
        if (!(await this.#store.linkAs(shown))) {
          // 待っているあいだに、ほかのタブが、この保存を、別のアカウントの写しに、つないだ。今、足した行を、外す
          // （外せなくても、そのタブの要求は、今のログインの人の写しには、入らない。どのアカウントのつもりかが、書いてある）。
          await this.#unlink(device, shown);
          return { type: 'other-account' };
        }
        // 覚えを書いているあいだに、このタブが閉じた・保存が、使えなくなった。回す仕掛けは、もう止めてある。回し始めない
        // （覚えは、書いてある。読み込み直すと、つないである端末として、回し始める）。
        if (this.#unusable()) return FAILED;
        const { devices } = this.seen(shown);
        this.#note(shown, { full: false, erasing: false, devices: devices && [...devices.filter((row) => row.device !== device), { device, linkedAt: this.#clock.now(), traits, here: true }] });
        this.#link = { account: shown, phase: 'on' };
        this.#runner.start();
        this.#publish();
        this.#bell.tell('changed');
        return { type: 'linked' };
      } catch (error) {
        // 端末の保存を、読み書きできなかった。
        console.error(error);
        return FAILED;
      }
    });
  }

  /**
   * 本人が、この端末を外す、と選んだ。回す仕掛けを止めてから、外す道を呼び、外した、と覚える。端末の中身は、残す
   * （サーバーの写しにも、触らない。DATA-DEC-0012@r2）。外せなかったら、つないであった仕掛けを、回し直して、訳を返す。投げない。
   * 外すのは、この保存を、つないだ人の一覧から（今のログインが、その人でなければ、`switched`）。
   */
  async disconnect(): Promise<Disconnected> {
    return this.#serial(async () => this.#unlinkHere());
  }

  /**
   * つないだ端末の一覧（DK-0077）。この端末の行には、`here` が付く。投げない。
   * 入れ物を、まだ持たない人が呼ぶと、サーバーに、中身の無い入れ物が出来る（DK-0077 の副作用）。いつ呼ぶかは、画面が決める。
   */
  async devices(shown: string, again = false): Promise<Listed> {
    if (this.#unusable()) return FAILED;
    const turn = this.#turn;
    try {
      const reply = await ask((init) => this.#client.api.sync.devices.$get(undefined, { init, ...meantFor(shown) }), REPLY_WAIT);
      if (reply.type !== 'ok') return troubleOf(reply);
      const listing = listingOf(reply.body);
      if (listing === null) return FAILED;
      const here = await this.#here(shown);
      // 読んでいるあいだに、替わった（ここから外した・つないだなど）。答えは、替える前の一覧かもしれないので、1度だけ、読み直す。
      if (turn !== this.#turn && !again) return await this.devices(shown, true);
      const devices = listing.devices.map((row) => ({ ...row, here: row.device === here }));
      this.#see(shown, { devices, full: devices.length >= listing.limit, erasing: listing.erasing === null ? false : { dueAt: listing.erasing.dueAt } });
      return { type: 'listed', ...listing, devices };
    } catch (error) {
      console.error(error);
      return FAILED;
    }
  }

  /**
   * 一覧の端末を、外す（同じ人の、どの端末でも）。その人の写しにつないだ、この端末なら、`disconnect` と同じ（回す仕掛けを止めて、覚える）。
   * 本人の操作にだけ、つなぐ。投げない。
   */
  async remove(shown: string, device: string): Promise<Removed> {
    return this.#serial(async (): Promise<Removed> => {
      if (this.#unusable()) return FAILED;
      try {
        if (device === (await this.#here(shown))) {
          const done = await this.#unlinkHere();
          return done.type === 'unlinked' ? { type: 'removed', was: true } : done;
        }
        // 覚えを読んでいるあいだに、このタブが閉じた・保存が、使えなくなった。外す道を、呼ばない。
        if (this.#unusable()) return FAILED;
        const reply = await this.#unlink(device, shown);
        if (reply.type !== 'ok') return troubleOf(reply);
        const was = flagOf(reply.body, 'unlinked');
        if (was === null) return FAILED;
        this.#see(shown, this.#without(shown, device));
        return { type: 'removed', was };
      } catch (error) {
        console.error(error);
        return FAILED;
      }
    });
  }

  /**
   * 本人が、サーバーの写しを消す、と選んだ（DK-0079）。予約を置く道を呼ぶ。本人の操作にだけ、つなぐ。投げない。
   * - サーバーは、その場では、消さない（消すのは、`dueAt`。それまでは、`keepCopy` で、取り消せる）。予約があるあいだ、
   *   サーバーは、どの端末の同期の要求も、受けない。
   * - 道が通ったら、この端末が、つないであれば（`on`）、外された、と覚えて（`cut`）、回す仕掛けを止める（次の要求の断りを、
   *   待たない）。端末の中身は、消さない。ほかの端末は、次の同期の要求が断られたときに、`cut` になる。
   * - 同期を選んでいない端末・外した端末からも、呼べる（覚えは、変えない。保存の名前も、決めない）。
   */
  async eraseCopy(shown: string): Promise<CopyErased> {
    return this.#serial(async (): Promise<CopyErased> => {
      if (this.#unusable()) return FAILED;
      this.#listen();
      const reply = await ask((init) => this.#client.api.sync.copy.erase.$post(undefined, { init, ...meantFor(shown) }), REPLY_WAIT);
      if (reply.type !== 'ok') return troubleOf(reply);
      const erasing = erasingOf(fieldOf(reply.body, 'erasing'));
      if (erasing === null || erasing === undefined) return FAILED;
      // 道は、通った（予約は、置かれている）。ここでは、見直さずに、覚えを書きに行く（道を呼ぶ・回し始める・消す、のどれでもない）。
      // 書けなくても（待っているあいだに、保存が閉じた）、予約が置いてある、と答える。つないだままの覚えが残っていれば、
      // 次の同期の要求が断られたときに、`cut` になる。
      try {
        const changed = await this.#store.cutOff();
        await this.#settle();
        if (changed) this.#bell.tell('changed');
      } catch (error) {
        console.error(error);
      }
      this.#see(shown, { erasing: { dueAt: erasing.dueAt } });
      return { type: 'erasing', ...erasing };
    });
  }

  /**
   * 本人が、写しを消す予約を、取り消した（DK-0079）。取り消す道を呼ぶ。本人の操作にだけ、つなぐ。投げない。
   * この端末の覚えは、変えない（外された、と覚えた端末は、そのまま。つなぎ直すのは、本人が、`connect` を選んだとき）。
   */
  async keepCopy(shown: string): Promise<CopyKept> {
    return this.#serial(async (): Promise<CopyKept> => {
      if (this.#unusable()) return FAILED;
      const reply = await ask((init) => this.#client.api.sync.copy.keep.$post(undefined, { init, ...meantFor(shown) }), REPLY_WAIT);
      if (reply.type !== 'ok') return troubleOf(reply);
      const kept = flagOf(reply.body, 'kept');
      if (kept === null) return FAILED;
      this.#see(shown, { erasing: false });
      return { type: 'kept', was: kept };
    });
  }

  /**
   * 本人が、退会を選んだ（DK-0082）。予約を置く道を呼ぶ。本人の操作にだけ、つなぐ。投げない。
   * - サーバーは、その場では、消さない（消すのは、`dueAt` のあと。止める切り替えで、後ろへ、ずれることがある）。通ったら、この人の
   *   ログインは、どの端末でも、切れている。取り消すには、ログインし直して、`cancelWithdrawal`。
   * - この端末の覚えも、中身も、変えない。回す仕掛けは、次の要求が `signed-out` で断られて、止まる。まだ届いていない変更があるか
   *   （入れ物の `unsent`）は、呼ぶ前に、画面が見せる。
   * - 同期を選んでいない端末からも、呼べる。
   */
  async withdraw(shown: string): Promise<Withdrawn> {
    return this.#serial(async (): Promise<Withdrawn> => {
      if (this.#unusable()) return FAILED;
      const reply = await ask((init) => this.#client.api.withdrawal.request.$post(undefined, { init, ...meantFor(shown) }), REPLY_WAIT);
      if (reply.type !== 'ok') {
        const trouble = troubleOf(reply);
        if (trouble.type === 'signed-out' && this.#unanswered === shown) return { type: 'unsure' };
        if (trouble.type === 'offline') this.#unanswered = shown;
        return trouble;
      }
      this.#unanswered = null;
      const withdrawing = erasingOf(fieldOf(reply.body, 'withdrawing'));
      return withdrawing === null || withdrawing === undefined ? FAILED : { type: 'withdrawing', ...withdrawing };
    });
  }

  /**
   * 本人が、退会の予約を、取り消した（DK-0082）。取り消す道を呼ぶ。本人の操作にだけ、つなぐ。投げない。
   * 道が答えたら（管理者が、先に取り消していたときも）、通されなくなって止まっている仕掛けを、待たずに、始め直す。
   * やりとりの最中だったら、そのやりとりが、退会の予約がある、と断られて止まったときに、1回だけ、始め直す（取り消す前に出た要求の
   * 断りが、あとから着く。`#watch`）。また断られたら、止まる。
   */
  async cancelWithdrawal(shown: string): Promise<WithdrawalCancelled> {
    return this.#serial(async (): Promise<WithdrawalCancelled> => {
      if (this.#unusable()) return FAILED;
      const reply = await ask((init) => this.#client.api.withdrawal.cancel.$post(undefined, { init, ...meantFor(shown) }), REPLY_WAIT);
      if (reply.type !== 'ok') return troubleOf(reply);
      const was = flagOf(reply.body, 'cancelled');
      if (was === null) return FAILED;
      this.#unanswered = null;
      if (this.#running()) {
        const sync = this.#runner.status();
        if (restartable(sync)) this.#runner.start();
        else this.#lateRefusal = sync.state === 'syncing';
      }
      return { type: 'cancelled', was };
    });
  }

  /**
   * 画面に戻った・つながった（`visibilitychange`・`online`）。通されなくなって止まっていれば、止まってから `HALT_RETRY_MS` が
   * 過ぎているときにだけ、始め直す（要求を、1つ出す）。ほかは、回す仕掛けの `wake`。
   */
  wake(): void {
    if (!this.#running()) return;
    if (!restartable(this.#runner.status())) {
      this.#runner.wake();
      return;
    }
    if (this.#haltedAt !== null && this.#clock.now() - this.#haltedAt < HALT_RETRY_MS) return;
    this.#runner.start();
  }

  /**
   * 本人が「今すぐ試す」「もう一度試す」を選んだ。通されなくなって止まっていれば、待たずに、始め直す。ほかは、回す仕掛けの `retry`。
   * 本人の操作にだけ、つなぐ（時計や、画面の出入りからは、呼ばない）。画面が古い（`reload`）ときは、何もしない（読み込み直す）。
   */
  retry(): void {
    if (!this.#running()) return;
    if (restartable(this.#runner.status())) this.#runner.start();
    else this.#runner.retry();
  }

  /** `shown` の人が、また通ると分かった（ほかのタブで、入り直した・退会の予約を取り消した、など）。通されなくなって止まっていれば、待たずに、始め直す。 */
  cleared(shown: string): void {
    if (this.#running() && this.#link?.account === shown && restartable(this.#runner.status())) this.#runner.start();
  }

  /** 計測を始めるとき（MEAS-DEC-0015）。回す仕掛けを止める。同期を選んでいなくても、効く。 */
  pause(): void {
    this.#runner.pause();
  }

  /** 計測を止めたあと。 */
  resume(): void {
    this.#runner.resume();
  }

  /**
   * 本人が、この端末の中身を消す、と選んだ（DK-0061）。回す仕掛けを止め、ほかのタブに知らせてから、保存ごと消す。
   * サーバーの写しにも、つないだ端末の一覧にも、触らない（この端末の行は、本人が外すまで、一覧に残る）。
   * - まだ届いていない変更・ごみ箱・退避も、消える（呼ぶ前に、画面が、本人に伝える）。
   * - 終わったら、真を返す。このあと、このタブの保存は、使えない（画面は、読み込み直す。読み込み直すと、新しい名前の、
   *   つないでいない保存になる）。この保存が、もう使えなくなっていたら（`displaced`。回す仕掛けが止まるのを、待っているあいだに、
   *   そうなったときも）、消さずに、偽を返す。
   * - ほかのタブが、保存を閉じないあいだは、終わらない。そのとき、`blocked` を呼ぶ（ほかのタブを閉じるように、案内する）。
   * - 消せなかったら、投げる（回す仕掛けは、止めたまま。ほかのタブは、保存を閉じている。読み込み直す）。
   */
  async erase(blocked?: () => void): Promise<boolean> {
    return this.#serial(async () => {
      if (this.#unusable()) return false;
      this.#listen();
      await this.#runner.stop();
      // 止まるのを待っているあいだに、このタブが閉じた・保存が、使えなくなった（ほかのタブが、版を上げた・消した）。消さない。
      if (this.#unusable()) return false;
      this.#bell.tell('wiped');
      if (blocked !== undefined) this.#db.on('blocked', blocked);
      await wipe(this.#db);
      this.#link = null;
      this.displaced('deleted');
      return true;
    });
  }

  /**
   * この保存が、このタブでは、もう使えなくなった（`LocalDb` の `displaced` を、ここにつなぐ。DK-0061）。
   * 回す仕掛けを止めて、様子に出す。このあと、つなぐ・外す・消すは、何もしない（読み込み直す）。
   * 待っている途中の操作も、このあとは、回し始めず、道を呼ばず、消さない（`#unusable`）。
   * 1回だけ。ただし、版の知らせ（`upgraded`・`newer`）のあとに、消されたら、`deleted` に替える（画面が、中身を外すため）。
   */
  displaced(why: Displaced): void {
    if (this.#displaced === 'deleted' || (this.#displaced !== null && why !== 'deleted')) return;
    this.#displaced = why;
    void this.#runner.stop();
    this.#publish();
  }

  /**
   * 片付ける（回す仕掛けを止めて、聞くのをやめる）。聞き手には、止まった様子まで出す。このあとは、使わない
   * （待っている途中の操作も、このあとは、回し始めない）。
   */
  close(): void {
    this.#closed = true;
    void this.#runner.stop();
    for (const deaf of this.#deaf.splice(0)) deaf();
    this.#listeners.clear();
  }

  // ---- 中 ----

  /** 覚えを読み書きする仕事を、前の仕事が終わってから、行う（つなぐ・外す・外された・ほかのタブの知らせが、入り混じらない）。 */
  async #serial<R>(work: () => Promise<R>): Promise<R> {
    const run = this.#queue.then(work, work);
    this.#queue = run.catch(() => {});
    return run;
  }

  /**
   * このタブでは、もう、何もしない（片付けた・保存が、使えなくなった）。操作の入口で見る。待ったあとも、次に、道を呼ぶ・
   * 回し始める・消す前に、見直す（待っているあいだに、`close`・`displaced` が来て、回す仕掛けを、止めてあるかもしれない）。
   */
  #unusable(): boolean {
    return this.#closed || this.#displaced !== null;
  }

  /** 同期を選んで、つないであり、保存も使えるか。 */
  #running(): boolean {
    return !this.#unusable() && this.#link?.phase === 'on';
  }

  /** ほかのタブの知らせを、聞き始める（1回だけ）。 */
  #listen(): void {
    if (this.#hearing || this.#closed) return;
    this.#hearing = true;
    this.#deaf.push(
      this.#bell.listen((news) => {
        this.#heard(news);
      }),
    );
  }

  /** 外す道を呼ぶ。 */
  #unlink(device: string, account: string) {
    return ask((init) => this.#client.api.sync.devices.unlink.$post({ json: { device } }, { init, ...meantFor(account) }), REPLY_WAIT);
  }

  /** その人の一覧での、この端末の保存の名前。この保存を、その人の写しに、つないだことが無ければ、null（名前を、決めない）。 */
  async #here(shown: string): Promise<string | null> {
    return (await this.#store.link())?.account === shown ? this.#store.name() : null;
  }

  /** 覚えを読んで、回す仕掛けを、それに合わせる。 */
  async #settle(): Promise<void> {
    if (this.#unusable()) return;
    const link = await this.#store.link();
    // 読んでいるあいだに、このタブが閉じた・保存が、使えなくなった。回す仕掛けは、もう止めてある。始め直さない。
    if (this.#unusable()) return;
    // ほかのタブが、つないだ・外した。前に読んだ「いっぱい」は、もう当たらない。つながったなら、写しを消す予約も、もう無い。
    if (link !== null && link.phase !== this.#link?.phase) this.#note(link.account, { full: false, ...(link.phase === 'on' && { erasing: false }) });
    this.#link = link;
    // 止まっていたら、始め直す（ほかのタブが、つなぎ直した）。もう回っていれば、何も起きない。
    if (link?.phase === 'on') this.#runner.start();
    else await this.#runner.stop();
    this.#publish();
  }

  /** この端末を外す（`disconnect` と、この端末を指した `remove`）。 */
  async #unlinkHere(): Promise<Disconnected> {
    if (this.#unusable()) return FAILED;
    /** 止める前の覚え（外せなかったときに、戻す）。 */
    let stopped: Link | null = null;
    try {
      this.#listen();
      const before = await this.#store.link();
      // 一度も、つないでいない。外すものが無い。
      if (before === null) return { type: 'unlinked' };
      // 先に止める（外したあとに飛んだ要求が、つながれていない、と断られて、外された、と覚えないように）。
      await this.#runner.stop();
      stopped = before;
      const device = await this.#store.name();
      // 止まるのを待っているあいだに、このタブが閉じた・保存が、使えなくなった。外す道を、呼ばない（回し直しも、しない）。
      if (this.#unusable()) return FAILED;
      const reply = await this.#unlink(device, before.account);
      if (reply.type !== 'ok') return troubleOf(reply);
      if (flagOf(reply.body, 'unlinked') === null) return FAILED;
      // 外す道は、通った。ここでは、見直さずに、覚えを書きに行く（道を呼ぶ・回し始める・消す、のどれでもない）。
      // - 保存が、開いていれば、外した、と覚える。
      // - 待っているあいだに、保存が閉じていたら（組み立ての片付けは、保存も閉じる。使えなくなったときも、閉じている）、
      //   書けずに、投げて、`failed`。サーバーの行は、もう無い。ほかのタブにも、知らせない。
      //   - 保存が残っていれば（片付けた・ほかのタブが、版を上げた）、覚えは、つないだまま。次に開いたタブは、要求を1つ出して、
      //     つながれていない、と断られ、外された、と覚える（DK-0078 の「止めないもの」）。
      //   - ほかのタブが、端末の中身を消したときは、覚えも、保存ごと消えている（食い違いは、残らない）。
      await this.#store.unlinkHere();
      stopped = null;
      this.#link = { account: before.account, phase: 'off' };
      this.#note(before.account, this.#without(before.account, device));
      this.#publish();
      this.#bell.tell('changed');
      return { type: 'unlinked' };
    } catch (error) {
      console.error(error);
      return FAILED;
    } finally {
      // 外せなかった。つないであったなら、回し直す。
      if (stopped !== null && !this.#unusable()) {
        this.#link = stopped;
        if (stopped.phase === 'on') this.#runner.start();
        this.#publish();
      }
    }
  }

  /** 回す仕掛けの様子が、変わった。 */
  #watch(sync: SyncStatus): void {
    // 退会の予約を取り消したときに飛んでいた要求が、あとから、予約がある、と断られた。もう古い断りなので、始め直す（印は、
    // 先に下ろすので、1回だけ）。ほかの様子に変わったら（済んだ・計測で止めた・ほかのタブに渡った・外した）、次の要求は、
    // 取り消したあとに出るので、印は、使わずに下ろす。
    const late = this.#lateRefusal;
    this.#lateRefusal = false;
    if (late && sync.state === 'blocked' && sync.why === 'withdrawing' && this.#running()) {
      this.#runner.start();
      return;
    }
    // 止まった時刻は、止まったときに、置く。止まったままのあいだは、様子が出直しても、置き直さない。
    // 計測で止めているあいだ（`paused`）も、消さない（止めて、戻しただけで、始め直しの間を、数え直さない）。
    if (restartable(sync)) this.#haltedAt ??= this.#clock.now();
    else if (sync.state !== 'paused') this.#haltedAt = null;
    this.#publish();
    if (sync.state === 'blocked' && sync.why === 'unlinked') {
      void this.#serial(async () => this.#cut()).catch((error: unknown) => {
        console.error(error);
      });
    }
  }

  /** サーバーに、つながれていない、と断られた。そう覚えて、止める（読み込み直しても、回し始めない）。 */
  async #cut(): Promise<void> {
    if (this.#unusable()) return;
    // 順番を待っているあいだに、本人が、つなぎ直した・外した。もう、古い知らせ。
    const sync = this.#runner.status();
    if (sync.state !== 'blocked' || sync.why !== 'unlinked') return;
    const changed = await this.#store.cutOff();
    await this.#settle();
    if (changed) this.#bell.tell('changed');
  }

  /** ほかのタブの知らせ。 */
  #heard(news: LinkNews): void {
    if (news === 'wiped') {
      // ほかのタブが、この端末の中身を消す。保存を閉じて、開き直さない（保存の知らせが届かないタブでも。DK-0061）。
      this.#db.abandon();
      this.displaced('deleted');
      return;
    }
    void this.#serial(async () => this.#settle()).catch((error: unknown) => {
      console.error(error);
    });
  }

  #publish(): void {
    const next: DeviceSyncStatus = {
      link: this.#link?.phase ?? 'none',
      account: this.#link?.account ?? null,
      sync: this.#runner.status(),
      displaced: this.#displaced,
    };
    const same = JSON.stringify(next) === JSON.stringify(this.#status);
    if (same && !this.#news) return;
    this.#news = false;
    if (!same) this.#status = next;
    this.#tell();
  }
  /** 一覧のことが、替わった。伝えるのは、次の `#publish`（つなぎの様子と、一緒に替わる所で、2度伝えない）。返すもの：替わったか。 */
  #note(shown: string, part: Partial<Seen>): boolean {
    const before = this.seen(shown);
    const seen = { ...before, ...part };
    if (JSON.stringify(seen) === JSON.stringify(before)) return false;
    this.#seen = { account: shown, seen };
    this.#turn += 1;
    this.#news = true;
    return true;
  }
  #see(shown: string, part: Partial<Seen>): void {
    if (this.#note(shown, part)) this.#publish();
  }
  /** 1台、一覧から外れた。 */
  #without(shown: string, device: string): Partial<Seen> {
    const { devices } = this.seen(shown);
    return { full: false, devices: devices && devices.filter((row) => row.device !== device) };
  }
  #tell(): void {
    const next = this.#status;
    for (const listener of this.#listeners) {
      // 聞き手の誤りで、つなぎを止めない。
      try {
        listener(next);
      } catch (error) {
        console.error(error);
      }
      // 聞き手が、その場で、ここを呼んで、様子が、また変わった。新しい様子は、もう、全員に渡してある。
      if (this.#status !== next) return;
    }
  }
}

/**
 * タブのあいだの知らせ（BroadcastChannel）。通り道は、聞き始めたときに開き、聞くのをやめたときに閉じる。
 * 知らせられるのは、聞いているあいだだけ（つなぎは、`open` から `close` まで、聞いている）。聞き手は、1つ。
 */
export function channelLinkBell(name: string): LinkBell {
  let open: BroadcastChannel | null = null;
  return {
    tell: (news) => {
      open?.postMessage(news);
    },
    listen: (heard) => {
      const channel = new BroadcastChannel(name);
      const on = (event: MessageEvent): void => {
        if (event.data === 'changed' || event.data === 'wiped') heard(event.data);
      };
      channel.addEventListener('message', on);
      open?.close();
      open = channel;
      return () => {
        channel.removeEventListener('message', on);
        channel.close();
        if (open === channel) open = null;
      };
    },
  };
}
