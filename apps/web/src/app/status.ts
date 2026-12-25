// サイトの今（DK-0140）：だれがログインしているか・止めている物・混んでいるか・端末の保存が使えるか。枠が見せて、画面が読む。
//
// - ログインの答えは、ここの1つだけ。画面に出すアカウントの番号は、どれも、ここから取る（DK-0078）。
// - 聞くのは、開いたとき・画面に戻ったとき・ほかの要求が断られたとき（`listening` で包んだ fetch）。止めているあいだと、止めているかが
//   分からないあいだは、間を空けて聞き直す。
// - 止めている物は、`stopped`（載せた先の切り替えと、管理の画面のボタンを、合わせたもの。DK-0159）を読む。サーバーが読めなかったとき（null）は、
//   前の答えに、`halt`（切り替えの分）を足す。
import { API_FEATURES, type ApiFeature, type Notice, readReply } from '@eliterundb/api-contract';
import { type PageKey, PAGES } from '@eliterundb/domain';
import { ask } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import type { Displaced } from '../store/db.ts';

export type Session =
  /** 聞いている途中・届かなかった（前の答えが無いときだけ）。 */
  | { readonly state: 'asking' | 'unknown' }
  | { readonly state: 'out' }
  | { readonly state: 'in'; readonly id: string; readonly admitted: boolean; readonly suspended: boolean; readonly withdrawing: boolean };

export type Status = {
  readonly session: Session;
  /** all：全部を止めている。site：管理者の画面のほかを止めている。null：止めていない（か、まだ分からない）。 */
  readonly halted: 'all' | 'site' | null;
  /** 1つずつ止めている機能。 */
  readonly features: readonly ApiFeature[];
  /** 止めている物（上の2つ）を、聞けたか。asking：はじめの答えを待っている。unknown：まだ1度も聞けていない（上の2つは、分かった分だけ）。 */
  readonly stops: 'asking' | 'unknown' | 'known';
  /** 全体への知らせ（DK-0160）。サーバーが読めなかったとき・まだ聞いていないときは、前の答え（はじめは、空）。 */
  readonly notices: readonly Notice[];
  /** 1日の枠が尽きて、サーバーか、共有のデータが、答えない。 */
  readonly busy: boolean;
  /** 端末の保存：このタブでは、もう使えない（DK-0061）・はじめから開けない。 */
  readonly storage: Displaced | 'closed' | null;
};

/** ほかのタブに、ログインが替わったことを伝える口（BroadcastChannel）。 */
type Bell = { postMessage(message: string): void; addEventListener(type: 'message', heard: () => void): void };
export type StatusOptions = {
  /** 聞くための窓口。`listening` で包んでいないもの（自分の答えで、聞き直しを重ねない）。 */
  client: ApiClient;
  bell: Bell | null;
  now: () => number;
  visible: () => boolean;
};

/** 画面に戻っても、これより短い間では、聞き直さない。 */
const REST = 60_000;
/** 止めている・混んでいる・分からないあいだに、聞き直す間。 */
const POLL = 5 * 60_000;
/** 429 に書いてある待ち時間が、これより短ければ、その人の要求が続きすぎただけ（1日の枠が尽きたのではない）。 */
const BRIEF = 5 * 60_000;

export class SiteStatus {
  readonly #options: StatusOptions;
  readonly #heard = new Set<() => void>();
  #now: Status = { session: { state: 'asking' }, halted: null, features: [], stops: 'asking', notices: [], busy: false, storage: null };
  #lastAsked = -Infinity;
  /** 枠が戻る時刻。言われなければ null（サーバーがまた答えるまで）。 */
  #busyUntil: number | null = 0;
  /** 止まっているかを、サーバーが読めなかった。次に答えるまで、そのまま（あいだの聞き直しが、届かなくても）。 */
  #unsure = false;
  #asking: { health: Promise<void> | null; session: Promise<void> | null } = { health: null, session: null };
  /** ログアウトや、ほかのタブの知らせで、進む。前に聞き始めた答えを、あとから上に書かない。 */
  #turn = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(options: StatusOptions) {
    this.#options = options;
    options.bell?.addEventListener('message', () => {
      this.#turn++;
      this.#asking.session = null;
      void this.askSession();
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
    for (const heard of this.#heard) heard();
  }

  /** 開いたとき・画面に戻ったとき・つながったとき。 */
  readonly wake = () => {
    if (!this.#options.visible() || this.#options.now() - this.#lastAsked < REST) return;
    void this.askHealth();
    void this.askSession();
  };

  /** 429 が返った。 */
  #full(retryAfterMs: number | null) {
    if (retryAfterMs !== null && retryAfterMs < BRIEF) return;
    this.#busyUntil = retryAfterMs === null ? null : this.#options.now() + retryAfterMs;
    this.#set({ busy: true });
  }

  /** 止めている物を、聞く。 */
  askHealth(): Promise<void> {
    this.#lastAsked = this.#options.now();
    this.#asking.health ??= (async () => {
      const reply = await ask(() => this.#options.client.api.health.$get());
      this.#asking.health = null;
      if (reply.type === 'busy') this.#full(reply.retryAfterMs);
      else if (reply.type === 'ok') {
        const { halt, notices } = reply.body;
        const stops = reply.body.stopped ?? null;
        this.#unsure = stops === null;
        const { halted, features } = this.#now;
        const of = ({ all, site }: { all: boolean; site: boolean }) => (all ? 'all' : site ? 'site' : null);
        // サーバーが答えても、共有のデータの枠が、まだ戻っていないことがある。
        const busy = this.#busyUntil !== null && this.#options.now() < this.#busyUntil;
        this.#set({
          busy,
          ...(stops === null ? { halted: of(halt) ?? halted, features: API_FEATURES.filter((name) => features.includes(name) || halt.features.includes(name)) } : { halted: of(stops), features: stops.features, stops: 'known' }),
          notices: notices ?? this.#now.notices,
        });
      }
      if (this.#now.stops === 'asking') this.#set({ stops: 'unknown' });
      clearTimeout(this.#timer);
      if (this.#now.busy || this.#now.halted || this.#unsure) {
        this.#timer = setTimeout(() => {
          if (this.#options.visible()) void this.askHealth();
          else this.#lastAsked = -Infinity; // 戻ってきたら、すぐ聞く
        }, POLL);
      }
    })();
    return this.#asking.health;
  }

  /** だれがログインしているかを、聞く。 */
  askSession(): Promise<void> {
    const turn = this.#turn;
    this.#asking.session ??= (async () => {
      const reply = await ask(() => this.#options.client.api.session.$get());
      if (turn !== this.#turn) return;
      this.#asking.session = null;
      if (reply.type === 'ok') {
        const { id, admitted, suspended, withdrawing } = reply.body;
        this.#set({ session: { state: 'in', id, admitted, suspended, withdrawing: withdrawing !== null } });
      } else if (reply.type === 'refused' && reply.code === 'signed-out') this.#set({ session: { state: 'out' } });
      // 届かなかったときは、前の答えのまま（つながっていないだけで、ログアウトしたことにしない）。
      else if (this.#now.session.state === 'asking') this.#set({ session: { state: 'unknown' } });
    })();
    return this.#asking.session;
  }

  /** ログアウトする。返すもの：できたか。 */
  async signOut(): Promise<boolean> {
    const reply = await ask(() => this.#options.client.api.session['sign-out'].$post());
    const out = reply.type === 'ok' || (reply.type === 'refused' && reply.code === 'signed-out');
    if (out) {
      this.#turn++;
      this.#asking.session = null;
      this.#set({ session: { state: 'out' } });
      this.#options.bell?.postMessage('changed');
    }
    return out;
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
        if (reply.type === 'busy') this.#full(reply.retryAfterMs);
        void this.askHealth();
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
