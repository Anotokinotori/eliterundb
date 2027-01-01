// サイトの今（DK-0140）：だれがログインしているか・止めている物・混んでいるか・端末の保存が使えるか。枠が見せて、画面が読む。
//
// - ログインの答えは、ここの1つだけ。画面に出すアカウントの番号は、どれも、ここから取る（DK-0078）。
// - 聞くのは、開いたとき・画面に戻ったとき・ほかの要求が断られたとき（`listening` で包んだ fetch）と、見えているあいだ、間を空けて。
//   止めている・混んでいる・分からないあいだは、短い間で。
// - 止めている物は、`stopped`（載せた先の切り替えと、管理の画面のボタンを、合わせたもの。DK-0159）を読む。サーバーが読めなかったとき（null）は、
//   前の答えに、`halt`（切り替えの分）を足す。
import { API_FEATURES, type ApiFeature, type Notice, NOTICE_KINDS, readReply } from '@eliterundb/api-contract';
import { type PageKey, PAGES, type RunnerName } from '@eliterundb/domain';
import { ask, REPLY_WAIT } from '../api/ask.ts';
import { ANSWER_WAIT, Asker } from '../api/asker.ts';
import type { ApiClient } from '../api/client.ts';
import type { Displaced } from '../store/db.ts';
import type { DeviceMemory } from './memory.ts';

/** 退会を選んだ人と、その人のサーバーのデータが、消える予定の時刻。 */
export type Gone = { readonly id: string; readonly dueAt: number };
export type Session =
  /** 聞いている途中（長くて5秒）・届かなかった（前の答えが無いときだけ）。 */
  | { readonly state: 'asking' | 'unknown' }
  /** left：このタブで、本人がログアウトした。elsewhere：ほかのタブで、そうした。gone：退会を選んで、ログアウトした。 */
  | { readonly state: 'out'; readonly left?: true; readonly elsewhere?: true; readonly gone?: Gone }
  | {
      readonly state: 'in';
      readonly id: string;
      readonly admitted: boolean;
      readonly suspended: boolean;
      /** 退会の予約があれば、消す時刻。 */
      readonly withdrawing: { readonly dueAt: number } | null;
      /** 走者の名前。決めていないか、変えたあとの名前を、まだ聞けていなければ、null。 */
      readonly name: RunnerName | null;
      /** 名前を決めてあるか。 */
      readonly named: boolean;
      /** 管理者か。見せ方にだけ使う（通すかは、サーバーが決める。DK-0161）。 */
      readonly admin: boolean;
    };
/** 入っている人。 */
export type Entered = Extract<Session, { state: 'in' }>;

/** 1日の枠が尽きて止まる、使い道の1つ。`shown`：公開記録を見る。`submit`：記録の申請。 */
export type BusyPart = 'shown' | 'login' | 'sync' | 'submit' | 'ai';
const BUSY_PARTS: readonly BusyPart[] = ['shown', 'login', 'sync', 'submit', 'ai'];
/** API の道の頭 → 使い道。ほかの道（表や絵など）は、覚えている物で動くので、書かない。 */
const PART_OF: readonly (readonly [string, BusyPart])[] = [
  ['/api/sync', 'sync'],
  ['/api/login', 'login'],
  ['/api/records/shown', 'shown'],
  ['/api/records', 'submit'],
];
/** at：まだ止まっていると、いちばん後に見た時刻。back：枠が戻る見込みの時刻。parts：止まっている使い道。 */
export type Busy = { readonly at: number; readonly back: number; readonly parts: readonly BusyPart[] };

export type Status = {
  readonly session: Session;
  /** all：全部を止めている。site：管理者の画面のほかを止めている。null：止めていない（か、まだ分からない）。 */
  readonly halted: 'all' | 'site' | null;
  /** この端末で、前に聞けたときの `halted`。はじめの答えを待つあいだに、止めている画面の中身を見せないため。 */
  readonly before: 'all' | 'site' | null;
  /** 1つずつ止めている機能。 */
  readonly features: readonly ApiFeature[];
  /** 止めている物（上の2つ）を、聞けたか。asking：はじめの答えを待っている（長くて10秒）。unknown：まだ1度も聞けていない（上の2つは、分かった分だけ）。 */
  readonly stops: 'asking' | 'unknown' | 'known';
  /** 全体への知らせ（DK-0160）。サーバーが読めなかったとき・まだ聞いていないときは、前の答え（この端末で、前に聞けた分も）。 */
  readonly notices: readonly Notice[];
  /** 1日の枠が尽きて、止まっている使い道がある。 */
  readonly busy: Busy | null;
  /** 端末の保存：このタブでは、もう使えない（DK-0061）・はじめから開けない。 */
  readonly storage: Displaced | 'closed' | null;
};

/** サイトを終える知らせが出ているか。自分のデータを、ファイルで受け取る口は、このときだけ出す（OPS-DEC-0023。DK-0199）。 */
export const isClosing = ({ notices }: Pick<Status, 'notices'>) => notices.some(({ kind }) => kind === 'closing');

/** まるごと、1つの機能のものである画面：止めているあいだは、開いたときに知らせて、前の画面へ戻す。what：利用者に見せる、機能の名前。 */
export type PageFeatures = { readonly [Page in PageKey]?: { readonly feature: ApiFeature; readonly what: string } };

/** ほかのタブに、ログインが替わったことを伝える口（BroadcastChannel）。`left`：本人が離れた。端末の覚えからも分かるが、Firefox では、ほかのタブが書いたばかりの物が、まだ見えない。 */
type Bell = { postMessage(message: 'changed' | 'left'): void; addEventListener(type: 'message', heard: (event: { readonly data: unknown }) => void): void };
export type StatusOptions = {
  /** 聞くための窓口。`listening` で包んでいないもの（自分の答えで、聞き直しを重ねない）。 */
  client: ApiClient;
  bell: Bell | null;
  now: () => number;
  visible: () => boolean;
  /** この端末の覚え。 */
  memory: DeviceMemory;
};

/** はじめの答えを、待つ限り（ミリ秒）。つながりにくい所で、待っている印だけの画面を、続けない。過ぎても、答えは使う。 */
const WAIT = 10_000;
/** 画面に戻っても、これより短い間では、聞き直さない。 */
const REST = 60_000;
/** 見えているあいだ、聞き直す間：ふだんと、サイト全体を止めている・混んでいる・分からないあいだ。 */
export const LOOK = 10 * 60_000;
export const POLL = 5 * 60_000;
const DAY = 24 * 60 * 60_000;
/** 事故の知らせを、聞き直せないまま、出しておく限り。1日の枠が尽きると、これだけ答えないことがある。 */
const OLD = DAY;
/** この端末に覚えておく物：前に聞けた答えのうち、開いてすぐ使うもの（はじめの答えを待つあいだに、違う画面を見せない・帯が、あとから出て、中身を押し下げない）。 */
type Kept = Pick<Status, 'halted' | 'notices'> & { readonly told: number };
const KEPT = 'erd:site';
function keptIn(memory: DeviceMemory, now: number): Kept | null {
  try {
    const { halted, notices, told }: Partial<Kept> = JSON.parse(memory.get(KEPT) ?? '{}');
    if (typeof told !== 'number' || !Array.isArray(notices)) return null;
    const sound = notices.filter(({ kind, text, at }) => NOTICE_KINDS.includes(kind) && typeof text === 'string' && typeof at === 'number' && (kind !== 'accident' || Math.abs(now - told) <= OLD));
    return { halted: halted === 'all' || halted === 'site' ? halted : null, notices: sound, told };
  } catch {
    return null;
  }
}
/** 429 が返ったのは、1日の枠が尽きたからか。書いてある待ち時間が短ければ、その人の要求が続きすぎただけ。 */
export const dayOver = (retryAfterMs: number | null) => retryAfterMs === null || retryAfterMs >= 5 * 60_000;

export class SiteStatus {
  readonly #options: StatusOptions;
  readonly #heard = new Set<() => void>();
  #now: Status = { session: { state: 'asking' }, halted: null, features: [], stops: 'asking', notices: [], busy: null, storage: null, before: null };
  #lastAsked = -Infinity;
  /** 尽きた枠。until：戻る時刻（言われなければ null。サーバーがまた答えるまで）。whole：サーバーか、共有のデータの全部。parts：断られた使い道。 */
  #full: { at: number; until: number | null; back: number; whole: boolean; parts: Set<BusyPart> } | null = null;
  /** 全体への知らせを、いちばん後に聞けた時刻。 */
  #told = 0;
  /** 名前などを変えたあと、まだ聞き直せていない。 */
  #changed = false;
  /** ログインの答えが替わったと、分かった回数。 */
  #turns = 0;
  /** 止まっているかを、サーバーが読めなかった。次に答えるまで、そのまま（あいだの聞き直しが、届かなくても）。 */
  #unsure = false;
  /** 退会の予約が、置けたか分からないまま（unsure）。 */
  #doubt = false;
  /** ほかのタブで、本人が離れた。 */
  #elsewhere = false;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: StatusOptions) {
    this.#options = options;
    const kept = keptIn(options.memory, options.now());
    if (kept) {
      this.#now = { ...this.#now, before: kept.halted, notices: kept.notices };
      this.#told = kept.told;
    }
    options.bell?.addEventListener('message', ({ data }) => {
      this.#elsewhere ||= data === 'left'; // 入っていると分かるまで、忘れない
      void this.#afresh();
    });
  }

  readonly shown = () => this.#now;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };
  #set(next: Partial<Status>) {
    const changed = Object.entries(next).some(([name, value]) => JSON.stringify(this.#now[name as keyof Status]) !== JSON.stringify(value));
    if (!changed) return;
    this.#now = { ...this.#now, ...next };
    this.#tell();
  }
  #tell() {
    for (const heard of this.#heard) heard();
  }

  /** 開いたとき・画面に戻ったとき・つながったとき。 */
  readonly wake = () => {
    if (!this.#options.visible() || this.#options.now() - this.#lastAsked < REST) return;
    void this.askHealth();
    void this.askSession();
  };

  /** 429 が返った。part：断られた使い道（止めている物を聞いた答えなら、whole）。返すもの：1日の枠が尽きたのか。 */
  #ranOut(retryAfterMs: number | null, part: BusyPart | 'whole' | null): boolean {
    if (!dayOver(retryAfterMs)) return false;
    const now = this.#options.now();
    const until = retryAfterMs === null ? null : now + retryAfterMs;
    // 時刻を言わずに 429 を返すのは、載せた先（要求の数の、1日の枠）。戻るのは、次の UTC 0時（DK-0067）。
    const back = until ?? (Math.floor(now / DAY) + 1) * DAY;
    const parts = this.#full?.parts ?? new Set();
    if (part !== null && part !== 'whole') parts.add(part);
    this.#full = { at: now, until, back, whole: part === 'whole' || (this.#full?.whole ?? false), parts };
    return true;
  }
  #busy(): Busy | null {
    if (this.#full === null) return null;
    const { at, back, whole, parts } = this.#full;
    const stopped = BUSY_PARTS.filter((part) => whole || parts.has(part));
    return stopped.length ? { at, back, parts: stopped } : null;
  }

  /** 止めている物と、全体への知らせを、聞く。 */
  askHealth(): Promise<void> {
    this.#lastAsked = this.#options.now();
    return this.#health.ask();
  }
  readonly #health = new Asker({
    send: () => ask(() => this.#options.client.api.health.$get()),
    wait: WAIT,
    late: () => {
      if (this.#now.stops === 'asking') this.#set({ stops: 'unknown' });
      this.#later();
    },
    heard: (reply) => {
      const now = this.#options.now();
      let told = false;
      if (reply.type === 'busy') this.#ranOut(reply.retryAfterMs, 'whole');
      else if (reply.type === 'ok') {
        const { halt, notices } = reply.body;
        const stops = reply.body.stopped ?? null;
        this.#unsure = stops === null;
        const { halted, features } = this.#now;
        const of = ({ all, site }: { all: boolean; site: boolean }): Status['halted'] => (all ? 'all' : site ? 'site' : null);
        // サーバーは答えても、共有のデータの枠は、まだ戻っていないことがある（そのときは、止めている物を読めない）。読めているなら、止まっているのは、断られた使い道だけ。
        if (this.#full) this.#full = this.#full.until === null ? null : { ...this.#full, whole: stops === null };
        const next: Partial<Status> = stops === null ? { halted: of(halt) ?? halted, features: API_FEATURES.filter((name) => features.includes(name) || halt.features.includes(name)) } : { halted: of(stops), features: stops.features, stops: 'known' };
        told = Boolean(notices);
        this.#set({ ...next, notices: notices ?? this.#now.notices });
      }
      // 答えが読めなくても、見た時刻は進める（日付をまたぐと、「あすの」が外れる）。戻る見込みを過ぎたら、下げる：まだ尽きていれば、次に断られたときに、また出る。
      if (this.#full) this.#full = now < this.#full.back ? { ...this.#full, at: now } : null;
      if (told) this.#told = now;
      // 聞き直せないまま、古くなった事故の知らせは、下げる。終了の予告は、日付の決まった話なので、残す。
      else if (now - this.#told > OLD) this.#set({ notices: this.#now.notices.filter(({ kind }) => kind !== 'accident') });
      this.#set({ busy: this.#busy() });
      if (reply.type === 'ok') {
        const { halted, before, stops, notices } = this.#now;
        // まだ1度も読めていなければ、前の覚えを残す（読めなかっただけで、「止まっていない」と書き替えない）。
        const kept: Kept = { halted: stops === 'known' ? halted : (halted ?? before), notices, told: this.#told };
        this.#options.memory.set(KEPT, JSON.stringify(kept));
      }
      if (this.#now.stops === 'asking') this.#set({ stops: 'unknown' });
      this.#later();
    },
  });
  /** 見えているあいだ、間をおいて、聞き続ける。 */
  #later() {
    clearTimeout(this.#timer);
    this.#timer = setTimeout(
      () => {
        if (this.#options.visible()) void this.askHealth();
        else this.#lastAsked = -Infinity; // 戻ってきたら、すぐ聞く
      },
      this.#full || this.#now.halted || this.#unsure ? POLL : LOOK,
    );
  }

  /** だれがログインしているかを、聞く。返すもの：答えを映し終わるか、待つ限り（5秒）を過ぎたら、済む。 */
  askSession(): Promise<void> {
    return this.#session.ask();
  }
  /** いまのログインが、答えで分かった回数。 */
  #known = 0;
  readonly #session = new Asker({
    send: () => ask(() => this.#options.client.api.session.$get()),
    // 過ぎたら、前に入れた人は、中を使える（DK-0172）。
    wait: ANSWER_WAIT,
    late: () => {
      if (this.#now.session.state === 'asking') this.#set({ session: { state: 'unknown' } });
    },
    heard: (reply) => {
      const { session } = this.#now;
      if (reply.type === 'ok' || (reply.type === 'refused' && reply.code === 'signed-out')) this.#known += 1;
      if (reply.type === 'ok') {
        const { id, admitted, suspended, withdrawing } = reply.body;
        const { name, admin = false } = reply.body as Partial<typeof reply.body>; // 前の版のサーバーの答えには、無い
        this.#changed = false;
        this.#elsewhere = false;
        const [was, doubted] = [this.#now, this.#doubt];
        this.#doubt = false;
        this.#set({ session: { state: 'in', id, admitted, suspended, withdrawing: withdrawing && { dueAt: withdrawing.dueAt }, name: name ?? null, named: name !== null, admin } });
        if (doubted && this.#now === was) this.#tell(); // 前と同じ答えでも、分からなかったことが、いま分かった
      } else if (reply.type === 'refused' && reply.code === 'signed-out') {
        if (session.state !== 'out') this.#set({ session: { state: 'out', ...(this.#elsewhere && { elsewhere: true }) } });
      }
      // 届かなかったときは、前の答えのまま（つながっていないだけで、ログアウトしたことにしない）。変えたと分かっている名前だけは、出さない。
      else if (session.state === 'asking') this.#set({ session: { state: 'unknown' } });
      else if (session.state === 'in' && this.#changed) this.#set({ session: { ...session, name: null } });
      // 1日の枠が尽きている。どこまで止まっているかは、次の答えで分かる。
      if (reply.type === 'busy' && this.#ranOut(reply.retryAfterMs, 'login')) void this.askHealth();
    },
  });
  /** 前に聞き始めた答えを捨てて、聞き直す。 */
  #afresh(): Promise<void> {
    this.#turns += 1;
    this.#session.drop();
    this.#changed = true;
    return this.askSession();
  }
  /** ログインの答えが替わること（名前を決めた・変えた、退会を予約した・取り消した など）が、済んだあとに呼ぶ。ほかのタブにも伝える。 */
  readonly changed = (): Promise<void> => {
    this.tellOthers();
    return this.#afresh();
  };

  /**
   * いま入っている人を控える。返す関数は、その人が入ったままで、is がどれも、そのままかを答える（できなかった知らせの still。ui/notice-list.ts）。
   * 控えるときに、もう当たらない is は、見ない：画面がまだ古いまま押されて、できなかったときも、そう言う。
   */
  readonly stays = (...is: ((session: Entered) => boolean)[]) => {
    const { session: then } = this.#now;
    const held = then.state === 'in' ? is.filter((one) => one(then)) : [];
    return (): boolean => {
      const { session } = this.#now;
      return session.state === 'in' && then.state === 'in' && session.id === then.id && held.every((one) => one(session));
    };
  };

  /**
   * 自分の名前を、決める・変える。送る前に呼び、サーバーが返した名前を、返った関数に渡す：すぐ映し、ほかのタブにも伝える。
   * 待つあいだに、ログインの答えが替わっていたら（別の人・ログアウト・ほかのタブで変えた名前）、映さずに聞き直して、false を返す。
   * show：映す前にすることがあれば、済ませてから put を呼ぶ。
   */
  readonly naming = () => {
    const { session: before } = this.#now;
    const turns = this.#turns;
    return (name: RunnerName, show: (put: () => void) => void = (put) => put()): boolean => {
      const { session } = this.#now;
      if (session.state !== 'in' || before.state !== 'in' || session.id !== before.id || this.#turns !== turns) {
        void this.changed();
        return false;
      }
      show(() => {
        const wasAsking = this.#session.drop(); // 決める前に聞き始めた答えを、上に書かない
        this.#changed = false;
        this.#set({ session: { ...session, name, named: true } });
        this.tellOthers();
        if (wasAsking) void this.askSession(); // 捨てた答えが、ほかのことも言うはずだったかもしれない
      });
      return true;
    };
  };

  /** ログアウトする。返すもの：ログアウトしてあるか（答えが来なくても、ほかのタブで済んでいれば、そう）。 */
  async signOut(): Promise<boolean> {
    const reply = await ask((init) => this.#options.client.api.session['sign-out'].$post({}, { init }), REPLY_WAIT);
    const out = reply.type === 'ok' || (reply.type === 'refused' && reply.code === 'signed-out');
    if (out) this.#left();
    return this.#now.session.state === 'out';
  }
  /** 退会の予約が、置けた（DK-0082）。どの端末のログインも、もう切れている。 */
  readonly withdrew = (gone: Gone) => this.#left({ gone });
  /** 退会を頼んだ答えが、来なかった。ログインの今を、聞き直す（頼む前に聞き始めた答えは、使わない）。返すもの：まだ入っていると、いま分かったか。予約が置けていれば、ログインは、もう切れている。 */
  readonly stillIn = async (): Promise<boolean> => {
    this.#session.drop();
    const before = this.#known;
    await this.askSession();
    return this.#known > before && this.#now.session.state === 'in';
  };
  /**
   * 退会の予約が、置けたか分からない。返す関数は、まだ分からないかを答える。入っていると、新しい答えで分かれば、予約の有り無しも分かる。
   * ログインが切れていたと分かっても、まだ分からない：退会で切れたのか、ほかの訳か。
   */
  readonly unsure = (): (() => boolean) => {
    this.#doubt = true;
    return () => this.#doubt;
  };
  /** 本人が、このタブで離れた。「ログインが切れました」とは言わず、使っていた画面を残さない（frame/frame.tsx）。 */
  #left(more: { gone?: Gone } = {}) {
    this.#session.drop();
    this.#set({ session: { state: 'out', left: true, ...more } });
    this.#options.bell?.postMessage('left');
  }

  /** ログインの答えが、このタブで替わったこと（ログインして戻ってきた）を、ほかのタブに伝える。 */
  readonly tellOthers = () => this.#options.bell?.postMessage('changed');

  /** 端末の保存が使えない訳。`closed`（開けない）は、ほかの訳が分かっていれば、書かない（その訳で、開けなかった）。 */
  readonly storage = (storage: Status['storage']) => {
    if (storage !== 'closed' || this.#now.storage === null) this.#set({ storage });
  };

  /** ほかの要求の答えを聞いて、断られていたら、聞き直す fetch。 */
  readonly listening =
    (send: typeof fetch): typeof fetch =>
    async (input, init) => {
      const response = await send(input, init);
      if (response.status === 401 || response.status === 403) void this.askSession();
      if (response.status === 503) void this.askHealth();
      if (response.status === 429) {
        const reply = await readReply(response.clone());
        const { pathname } = new URL(typeof input === 'string' ? input : 'href' in input ? input.href : input.url, 'https://site.invalid');
        if (reply.type === 'busy') this.#ranOut(reply.retryAfterMs, PART_OF.find(([head]) => pathname.startsWith(head))?.[1] ?? null);
        void this.askHealth(); // どこまで止まっているかは、この答えで分かる
      }
      return response;
    };
}

/** この画面（見つからなければ null）は、止めているあいだ、出さないか。いつでも読める画面と、`site` のときの管理者の画面は、出す。 */
export function stopped(halted: Status['halted'], page: PageKey | null): boolean {
  if (halted === null) return false;
  const row = page === null ? null : PAGES[page];
  return !row?.open && !(row?.frame === 'admin' && halted === 'site');
}
