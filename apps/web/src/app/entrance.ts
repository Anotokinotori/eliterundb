// 入室していない人に、入口だけを見せる（GTM-DEC-0005〜0010。DK-0172）。
//
// - ここが決めるのは、見せ方だけ。中のものを出すかは、サーバーが、道ごとに決める（DK-0070）。
// - 段は、サーバーの答えから決める。戻ってきた住所の `?login=` の名前からは、決めない（だれでも付けられる。DK-0071）。
// - 入口の鍵は、このタブのメモリだけに持つ。Discord へ出かけるあいだだけ、タブの覚えに置き、戻ったら、読んですぐ消す（DK-0173）。
import type { ApiReply, EntranceMode, LoginResult } from '@eliterundb/api-contract';
import { cut, type PageKey, PAGES, readAddress } from '@eliterundb/domain';
import { ask } from '../api/ask.ts';
import { ANSWER_WAIT, Asker } from '../api/asker.ts';
import type { ApiClient } from '../api/client.ts';
import type { TabMemory } from '../navigation/fresh.ts';
import { STILL_HERE } from './login.ts';
import type { DeviceMemory } from './memory.ts';
import type { Session, SiteStatus } from './status.ts';

/**
 * いま、どこにいるか。
 * - inside：中。soon：前に入れた人の、答えを待っている（枠と束は、先に用意する。中身は、まだ出さない）。
 * - asking：答えを待っている。unreached：届かなくて、分からない。
 * - out：ログインしていない（鍵 → 申請）。waiting：確認中（見送り・取り消しも、同じ。GTM-DEC-0008・0010）。naming：名前を決めていない。
 */
export type Door = 'inside' | 'soon' | 'asking' | 'unreached' | 'out' | 'waiting' | 'naming' | 'suspended' | 'withdrawing';
/** 中の画面（枠も）を、使えないか。 */
export const isOutside = (door: Door) => door !== 'inside' && door !== 'soon';

/** この端末で、前に入れたか。in：入れていた。was：入れていたが、ログインが切れた。left：入れていて、自分でログアウトした。 */
type Before = 'in' | 'was' | 'left' | null;
type DoorOf = { mode: EntranceMode; session: Session; before: Before; /** ログインから戻ったところ。 */ back?: boolean; /** 名前を、あとで決める。 */ later?: boolean };

export function doorOf({ mode, session, before, back = false, later = false }: DoorOf): Door {
  const gated = mode !== 'open';
  if (session.state !== 'in') {
    if (session.state === 'asking') return !gated && !back ? 'inside' : before === 'in' ? 'soon' : 'asking';
    if (!gated) return 'inside';
    if (session.state === 'out') return 'out';
    // 前に入れた人は、つながらなくても、この端末のデータを使える（ログインが切れていても。自分でログアウトした人は、別）。
    return before === 'in' || before === 'was' ? 'inside' : 'unreached';
  }
  const blocked = session.withdrawing ? 'withdrawing' : session.suspended ? 'suspended' : null;
  if (blocked) return gated ? blocked : 'inside';
  if (gated && !session.admitted) return 'waiting';
  return session.named || later ? 'inside' : 'naming';
}

/** 入口の画面（screens.ts の `enter`）を、枠が、どの住所でも出すときの、束の名前（frame/entry.tsx）。 */
export const ENTRY = 'enter';
/** 入室の前でも、そのまま読める画面か。 */
export const freeToRead = (page: PageKey | null) => page !== null && page !== ENTRY && (PAGES[page].open === true || PAGES[page].guest === true);

/** 管理者の画面か。 */
export const isDesk = (page: PageKey | null) => page !== null && PAGES[page].frame === 'admin';
/** 管理者の画面を、見せてよい人か（DK-0203）。入室・名前・サイトの停止は、見ない。通すかは、サーバーが、道ごとに決める。 */
export const isChief = (session: Session) => session.state === 'in' && session.admin;
/** 管理者の画面の頭を、枠が出すときの、束の名前（frame/desk-head.tsx）。 */
export const DESK = 'desk';

/** 鍵を確かめた答え。open：合っている。far：届かなかった。 */
type KeyAnswer = 'open' | 'wrong' | 'far' | 'busy' | 'stopped';
function keyAnswer(reply: ApiReply<{ opens: boolean }>): KeyAnswer {
  if (reply.type === 'ok') return reply.body.opens ? 'open' : 'wrong';
  if (reply.type === 'busy') return 'busy';
  if (reply.type !== 'refused') return 'far';
  // サイトを止めているあいだは、確かめる道だけが止まる。管理者は、このまま申請へ進める（合っているかは、ログインを始める道が見る。DK-0093）。
  if (reply.code === 'maintenance') return 'open';
  return reply.code === 'feature-stopped' ? 'stopped' : 'wrong';
}

export type EntranceNow = {
  readonly door: Door;
  /** 入れた鍵の字と、確かめたか。linked：リンクで来た鍵を、確かめている。 */
  readonly key: { readonly text: string; readonly at: KeyAnswer | 'none' | 'asking'; readonly linked?: true };
  /** この端末で、前に入れた（ログインを、先に勧める）。 */
  readonly known: boolean;
  /** 鍵なしでログインして、アカウントが無かった。 */
  readonly keyNeeded: boolean;
  /** 書きかけの名前。 */
  readonly draft: { readonly ja: string; readonly romaji: string };
};

const INSIDE = 'erd:inside';
const TRIP = 'erd:key';
const NO_KEY: EntranceNow['key'] = { text: '', at: 'none' };
const NO_NAME: EntranceNow['draft'] = { ja: '', romaji: '' };

/**
 * 開いた住所（`/enter#鍵`。大文字などの、入口に直る書き方でも）と、タブの覚えから、鍵を取り出す。どちらからも、消す。
 * href は、鍵を消した住所。tried：前に合っていた鍵を持って、Discord から戻った。
 */
export function takeKey(href: string, memory: TabMemory): { href: string; key: string | null; tried: boolean } {
  let kept: string | null = null;
  try {
    kept = memory?.getItem(TRIP) ?? null;
    memory?.removeItem(TRIP);
  } catch {
    // 覚えが使えなければ、もう一度、入れてもらう。
  }
  const { path, search, hash } = cut(href);
  if (hash === '' || readAddress(path).page !== ENTRY) return { href, key: kept, tried: kept !== null };
  const key = hash.slice(1).trim();
  return { href: `${path}${search}`, key: key === '' ? kept : key, tried: key === '' && kept !== null };
}
export type EntranceOptions = {
  mode: EntranceMode;
  status: Pick<SiteStatus, 'shown' | 'subscribe'>;
  client: ApiClient;
  memory: DeviceMemory;
  tab: TabMemory;
  /** ログインから戻ったなら、その結果。 */
  result: LoginResult | null;
};

export class Entrance {
  readonly mode: EntranceMode;
  readonly #options: EntranceOptions;
  readonly #heard = new Set<() => void>();
  #now: EntranceNow;
  #before: Before;
  #later = false;
  /** 書きかけの名前の、持ち主。 */
  #owner: string | null = null;
  /** 預けた鍵を、消す時計。 */
  #lent: ReturnType<typeof setTimeout> | undefined;
  /** いま入れてある鍵を、確かめる。 */
  readonly #keys = new Asker({
    send: () => ask(() => this.#options.client.api.login.key.$post({ json: { key: this.#now.key.text } })),
    wait: ANSWER_WAIT,
    late: () => this.#tell('far'),
    heard: (reply) => this.#tell(keyAnswer(reply)),
  });

  constructor(options: EntranceOptions) {
    this.#options = options;
    this.mode = options.mode;
    const kept = options.memory.get(INSIDE);
    this.#before = kept === 'in' || kept === 'was' || kept === 'left' ? kept : null;
    this.#now = { door: this.#door(), known: this.#before !== null, key: NO_KEY, keyNeeded: false, draft: NO_NAME };
    options.status.subscribe(this.#look);
  }

  readonly shown = () => this.#now;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };
  #set(next: Partial<EntranceNow>) {
    this.#now = { ...this.#now, ...next };
    for (const heard of this.#heard) heard();
  }
  #door = () => doorOf({ mode: this.mode, session: this.#options.status.shown().session, before: this.#before, back: this.#options.result !== null, later: this.#later });

  readonly #look = () => {
    const { session } = this.#options.status.shown();
    if (session.state === 'in') {
      // 前の人の書きかけを、別の人に見せない。
      if (this.#owner !== null && this.#owner !== session.id) {
        this.#later = false;
        this.#set({ draft: NO_NAME });
      }
      this.#owner = session.id;
      this.#dropKey(); // ログインしたら、もう要らない
    }
    const door = this.#door();
    if (session.state === 'in') this.#keep(door === 'inside' && session.named ? 'in' : null);
    else if (session.state === 'out' && this.#before !== null) {
      const left = session.left === true || session.elsewhere === true || this.#options.memory.get(INSIDE) === 'left'; // ほかのタブで、ログアウトした
      this.#keep(left ? 'left' : 'was');
    }
    const known = this.#before !== null;
    if (door !== this.#now.door || known !== this.#now.known) this.#set({ door, known });
  };
  #keep(before: Before) {
    if (this.mode === 'open' || before === this.#before) return;
    this.#before = before;
    this.#options.memory.set(INSIDE, before);
  }
  #dropKey() {
    this.#keys.drop();
    this.settle();
    if (this.#now.key !== NO_KEY || this.#now.keyNeeded) this.#set({ key: NO_KEY, keyNeeded: false });
  }

  /** 中を見せてよいか（束を読んでよいか）。 */
  readonly ready = () => !isOutside(this.#now.door);

  /** 鍵の欄に、字を入れた。 */
  readonly type = (text: string) => {
    this.#keys.drop();
    this.#set({ key: { text, at: 'none' } });
  };
  /** 鍵を確かめる。何度でも（GTM-DEC-0007）。 */
  readonly check = async (text = this.#now.key.text, linked = false): Promise<void> => {
    const key = text.trim();
    if (key === '') return;
    if (key !== this.#now.key.text) this.#keys.drop();
    this.#set({ key: { text: key, at: 'asking', ...(linked && { linked }) } });
    await this.#keys.ask();
  };
  #tell(at: KeyAnswer) {
    this.#set({ key: { text: this.#now.key.text, at } });
  }
  /** 前に合っていた鍵を持って、戻ってきた。gone：もう合わない。 */
  readonly retake = (key: string, gone: boolean) => this.#set({ key: { text: key, at: gone ? 'wrong' : 'open' } });
  /** ログインを始めたら、鍵が、もう合わなかった。 */
  readonly refuse = () => {
    this.#keys.drop();
    this.#tell('wrong');
  };
  /**
   * 鍵を渡して、Discord へ出かける：タブの覚えに預ける。覚えられなければ、戻ったときに、もう一度、入れてもらう。
   * 出かけられずに、ページが残っても、知らされないので、しばらくして、まだ居れば、消す。離れる時（pagehide）に預けると、Firefox では残らない：
   * `Cross-Origin-Opener-Policy` のあるページから、よそのサイトへ出る時に、ページの入れ物ごと替わる。
   */
  readonly lend = (key: string) => {
    this.#carry(key);
    clearTimeout(this.#lent);
    this.#lent = setTimeout(this.settle, STILL_HERE);
  };
  /** 預けた鍵を、消す。 */
  readonly settle = () => {
    clearTimeout(this.#lent);
    this.#carry(null);
  };
  #carry(key: string | null) {
    const { tab } = this.#options;
    try {
      if (key === null) tab?.removeItem(TRIP);
      else tab?.setItem(TRIP, key);
    } catch {
      // 上のとおり。
    }
  }
  /** 申請から、鍵の段へ戻る。入れた字は、残す。 */
  readonly back = () => this.type(this.#now.key.text);
  readonly needKey = () => this.#set({ keyNeeded: true });

  readonly write = (draft: EntranceNow['draft']) => this.#set({ draft });
  /** 名前を、いまは決められない（止めている・枠が尽きた）ので、決めずに入る。次に開いたときに、また聞く。 */
  readonly pass = () => {
    this.#later = true;
    this.#look();
  };
}
