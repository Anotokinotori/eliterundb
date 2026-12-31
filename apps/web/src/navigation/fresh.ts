// サイトの新しい版が載ったか（DK-0141）。
//
// 見るのは、最初の HTML（`/`）が指す束の名前（中身から決まる）。開いたときの HTML の名前と違えば、新しい版が載っている。
// 静的なファイルを1つ取り直すだけなので、Worker を動かさない。名前の無い所（手元のサーバー）では、いつも「同じ」になる。

/** newer：新しい版がある。same：いまの版のまま（サイトには、つながる）。unknown：分からない（電波が無い・おかしな答え）。 */
export type Freshness = 'newer' | 'same' | 'unknown';

/** HTML の中の、束の名前。 */
export const bundleNames = (html: string) => [...new Set(html.match(/\/assets\/[\w.-]+/g) ?? [])].sort().join(' ');

/** タブの覚えと履歴に書く住所からは、`#` を落とす（限定公開の鍵が入ることがある）。 */
export const withoutHash = (href: string) => href.replace(/#.*$/s, '');

/** このタブの覚え（sessionStorage）。使えなければ null。 */
export type TabMemory = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
export type FreshOptions = {
  /** 開いたときの、束の名前。 */
  mine: string;
  fetch: (input: string, init: RequestInit) => Promise<Response>;
  memory: TabMemory;
  /** このページが読んだ束の、住所。 */
  bundles: () => readonly string[];
  reload: () => void;
  now: () => number;
};

const KEY = 'erd:reloaded';
/** 「同じ」と分かってから、もう一度見るまで。続けて聞かれても、取りに行くのは1度。 */
const SETTLED = 60_000;
/** 答えを待つ限り。待つあいだ、見つからない画面の答えが、出ないため。 */
const PATIENCE = 5000;

export class Fresh {
  readonly #options: FreshOptions;
  readonly #heard = new Set<() => void>();
  #asking: Promise<Freshness> | null = null;
  #found: { names: string; at: number } | null = null;

  constructor(options: FreshOptions) {
    this.#options = options;
  }

  /** 新しい版が載っていると、分かっているか。 */
  readonly newer = () => this.#found !== null && this.#found.names !== this.#options.mine;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };

  /**
   * ページを読み込み直す。先に、読んだ束を頼み直し、すぐに取りやめる。
   * Safari は、束の答えに1度 HTML が来ると（載せ替えの途中など）、読み込み直しても、その答えを使い続ける。頼み直すと、覚えた答えを捨てる。
   * 答えは、待たない。頼みも、残さない：答えが来ないと、つなぐ先がふさがり、読み込み直しの要求が出られない（Chromium の、HTTP/1.1）。
   */
  readonly reload = () => {
    const stop = new AbortController();
    for (const bundle of this.#options.bundles()) this.#options.fetch(bundle, { cache: 'no-cache', signal: stop.signal }).catch(() => {});
    stop.abort();
    this.#options.reload();
  };

  /** anew：分かったばかりでも、もう一度見る（いま、つながるかを知りたいとき）。 */
  look(anew = false): Promise<Freshness> {
    if (!anew && this.newer()) return Promise.resolve('newer');
    if (!anew && this.#found && this.#options.now() - this.#found.at < SETTLED) return Promise.resolve('same');
    this.#asking ??= this.#ask().finally(() => (this.#asking = null));
    return this.#asking;
  }

  async #ask(): Promise<Freshness> {
    try {
      // 控えは使わない：Firefox は、電波が無いと、確かめ直す決まりの控えも、そのまま返す（つながると、読み違える）。
      const response = await this.#options.fetch('/', { cache: 'no-store', signal: AbortSignal.timeout(PATIENCE) });
      const names = response.ok ? bundleNames(await response.text()) : '';
      if (!names && this.#options.mine) return 'unknown'; // サイトの HTML ではない（間に入った、別のページなど）
      this.#found = { names, at: this.#options.now() };
    } catch {
      return 'unknown';
    }
    if (!this.newer()) return 'same';
    for (const heard of this.#heard) heard();
    return 'newer';
  }

  /** 新しい版があれば、ページを、1度だけ、読み込み直す（once）。may は、見に行った、そのあとに聞く（待つあいだに、書き始めることがある）。 */
  async reloadOnce(what: string, may = () => true): Promise<boolean> {
    return (await this.look()) === 'newer' && this.once(what, may);
  }

  /**
   * ページを読み込み直す。1つの版の、1つの物で、1度だけ（直らないのに、くり返さない）。サイトを見に行ったあとに呼ぶ。
   * what：何のためか。知らない物のある住所か、届かなかった束の名前。
   * may：読み込み直してよいか。
   * 返すもの：読み込み直し始めたか。
   */
  once(what: string, may = () => true): boolean {
    if (!may()) return false;
    const { memory } = this.#options;
    const mark = `${this.#found?.names} ${withoutHash(what)}`;
    try {
      if (!memory) return false; // 覚えられないなら、くり返しを止められない
      const done: unknown = JSON.parse(memory.getItem(KEY) ?? '[]');
      const marks = Array.isArray(done) ? done : [];
      if (marks.includes(mark)) return false;
      memory.setItem(KEY, JSON.stringify([...marks.slice(-20), mark]));
    } catch {
      return false;
    }
    this.reload();
    return true;
  }
}

/** このタブの覚え（sessionStorage）。ブラウザが使わせないときは、null。 */
export function tabMemory(): TabMemory {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

/** いま開いているページの、Fresh。入口の束が動いた、すぐあとに作る（あとから足される `<link>` を、数えないため）。 */
export const pageFresh = () =>
  new Fresh({
    mine: bundleNames(document.head.innerHTML),
    fetch: (input, init) => fetch(input, init),
    memory: tabMemory(),
    bundles: () => [...document.querySelectorAll<HTMLLinkElement>('link[rel=modulepreload]')].map(({ href }) => href),
    reload: () => location.reload(),
    now: () => Date.now(),
  });
