// 初回発見の印（UI-DEC-0008。DK-0164）：まだ開いていない入口はどれか・初めて開いた画面で、短く何を言うか。表は screens/firsts.ts。
//
// - 済んだことの覚えは、端末の保存の印（DK-0063）。ここは Dexie を読まない：届いた印を heard で受け、書く口を connect で受ける（つなぐのは device-side.ts）。
// - 分からないあいだ（保存を読む前・読めない・ログインと、止めている物を聞いている途中）は、何も出さない。出してすぐ消える印を、見せないため。
import type { FirstTimes, OnceMark, PageKey } from '@eliterundb/domain';
import { type PageFeatures, type SiteStatus, type Status, stopped } from './status.ts';

/** 入口：その画面の名前か、ログイン。 */
export type FirstKey = PageKey | 'login';
export type FirstRow = {
  /** 端末に残す、印の名前。1度配ったら、替えない（替えると、開いたことのある人に、また出る）。 */
  readonly mark: OnceMark;
  /** 初めて開いた画面で出す、短い1文。できることだけを言う（次にすることを、勧めない）。 */
  readonly says?: string;
  /** いま使えるか。使えないあいだは、印を付けず、開いても数えない。省くと、いつでも使える。止めている物が分かるまでは、聞かれない（使えないとみる）。サイトの全部を止めているかは、書かなくてよい。 */
  readonly usable?: (status: Status) => boolean;
};
export type FirstTable = { readonly [Key in FirstKey]?: FirstRow };

/** ログインが要る機能の `usable`：入っていて、使ってよいアカウントか。 */
export const loggedIn = ({ session }: Pick<Status, 'session'>) => session.state === 'in' && session.admitted && !session.suspended;

type Shown = {
  /** まだ開いていない入口。 */
  readonly fresh: ReadonlySet<FirstKey>;
  /** 出している吹き出し。 */
  readonly note: { readonly page: PageKey; readonly says: string } | null;
};

export class Firsts {
  readonly #table: FirstTable;
  readonly #status: Pick<SiteStatus, 'shown' | 'subscribe'>;
  readonly #features: PageFeatures;
  readonly #heard = new Set<() => void>();
  /** 端末にある印。null：まだ分からない。 */
  #marks: readonly OnceMark[] | null = null;
  /** このタブで済ませた印。書けなくても、このタブでは、もう出さない。 */
  readonly #done = new Set<OnceMark>();
  readonly #kept = new Set<OnceMark>();
  #keep: ((mark: OnceMark) => Promise<void>) | null = null;
  /** 描けて、いまも出ている画面。counted：開いたことを、もう数えたか。 */
  #here: { readonly page: PageKey; counted: boolean } | null = null;
  #shown: Shown = { fresh: new Set(), note: null };

  /** features：まるごと、1つの機能のものである画面。止めているあいだは、使えないとみる（表の行に、書かなくてよい）。 */
  constructor(table: FirstTable, status: Pick<SiteStatus, 'shown' | 'subscribe'>, features: PageFeatures = {}) {
    this.#table = table;
    this.#status = status;
    this.#features = features;
    status.subscribe(this.#look);
  }

  readonly shown = () => this.#shown;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };

  /** 印を書く口を、受け取る。 */
  connect(keep: (mark: OnceMark) => Promise<void>) {
    this.#keep = keep;
    this.#look();
  }
  /** 端末の印を読んだ・替わった（同期で、ほかの端末の印が届いたときも）。 */
  heard({ marks }: FirstTimes) {
    this.#marks = marks;
    this.#look();
  }

  /** 画面が描けたときに呼ぶ（束が届かない・描けない画面は、開いたと数えない）。 */
  arrive(page: PageKey) {
    this.moved(page);
    if (this.#here) return; // 選んだ物だけが替わった
    this.#here = { page, counted: false };
    this.#look(null);
  }
  /** 住所の画面が替わったときに呼ぶ（見つからない画面なら null）。描けない画面・見つからない画面は、arrive に来ないので、前の画面から離れたことを、これで知る。 */
  moved(page: PageKey | null) {
    const left = this.#here;
    if (left === null || left.page === page) return;
    if (!left.counted && this.#usable(left.page)) this.#finish(left.page); // 印を読む前に、もう次へ移った
    this.#here = null;
    this.#look(null);
  }
  /** 吹き出しを閉じる。 */
  readonly close = () => this.#look(null);

  /** いま使えるか。分からなければ、使えないとみる。 */
  #usable(key: FirstKey): boolean {
    const row = this.#table[key];
    const status = this.#status.shown();
    if (row === undefined || status.storage !== null || status.stops === 'asking') return false;
    if (key === 'login' ? status.halted === 'all' : stopped(status.halted, key)) return false; // ログインの道は、`site` では止まらない（DK-0065）
    const mine = key === 'login' ? undefined : this.#features[key];
    if (mine && status.features.includes(mine.feature)) return false;
    return row.usable === undefined || (status.stops === 'known' && row.usable(status));
  }
  #opened(mark: OnceMark) {
    return this.#done.has(mark) || (this.#marks?.includes(mark) ?? false);
  }
  #finish(key: FirstKey) {
    const row = this.#table[key];
    if (row) this.#done.add(row.mark);
  }

  readonly #look = (note = this.#shown.note) => {
    const status = this.#status.shown();
    const marks = this.#marks;
    let says = note && this.#usable(note.page) ? note : null;
    // ログインの入口は、出かけただけでは済んだことにしない。入れたときに、済む。
    if (status.session.state === 'in') this.#finish('login');
    const here = this.#here;
    if (here && !here.counted && marks !== null && this.#usable(here.page)) {
      here.counted = true;
      const row = this.#table[here.page];
      if (row && !this.#opened(row.mark)) {
        this.#finish(here.page);
        if (row.says !== undefined) says = { page: here.page, says: row.says };
      }
    }
    const fresh = new Set(
      (Object.keys(this.#table) as FirstKey[]).filter((key) => {
        const row = this.#table[key];
        return row && marks !== null && !this.#opened(row.mark) && this.#usable(key) && (key === 'login' ? status.session.state === 'out' : loggedIn(status));
      }),
    );
    if (marks !== null && this.#keep) {
      for (const mark of this.#done) {
        if (marks.includes(mark) || this.#kept.has(mark)) continue;
        this.#kept.add(mark);
        this.#keep(mark).catch(() => {}); // 書けなければ、次に開いたときに、また出る
      }
    }
    if (says === this.#shown.note && fresh.size === this.#shown.fresh.size && [...fresh].every((key) => this.#shown.fresh.has(key))) return;
    this.#shown = { fresh, note: says };
    for (const heard of this.#heard) heard();
  };
}
