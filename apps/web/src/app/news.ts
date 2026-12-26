// 本人への知らせ（管理者が、自分の記録や申請にしたこと。DK-0136）が、届いているか。総合メニューの印に使う（DK-0169）。中身を見せるのは、画面。
//
// - 「どこまで見たか」は、知らせの時刻1つで、この端末に覚える（同期しない）。サーバーの付けた時刻どうしを比べる（端末の時計は、使わない）。
// - 聞くのは、見せる画面があり、使えるアカウントで入っているときだけ。前に聞いてから REST たつまでは、聞かない：開くたび・タブごとに、要求を増やさない。
import { ACCOUNT_HEADER } from '@eliterundb/api-contract';
import { ask, REPLY_WAIT } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import { loggedIn } from './firsts.ts';
import type { DeviceMemory } from './memory.ts';
import type { SiteStatus } from './status.ts';

/** 見せる所の住所と、入口の名前。 */
export type NewsEntry = { readonly to: string; readonly label: string };
/** 知らせのうち、ここで使う分。 */
type Told = readonly { readonly at: number }[];
/** newest：届いている中で、いちばん新しい知らせの時刻。seen：見た中で。asked：聞いた時刻（端末の時計）。 */
type Kept = { readonly id: string; readonly newest: number; readonly seen: number; readonly asked: number };

const KEY = 'erd:news';
const MINUTE = 60_000;
const REST = 30 * MINUTE;

type NewsOptions = { entry: NewsEntry | null; status: Pick<SiteStatus, 'shown' | 'subscribe'>; client: ApiClient; memory: DeviceMemory; now: () => number };

export class News {
  readonly entry: NewsEntry | null;
  readonly #options: NewsOptions;
  readonly #heard = new Set<() => void>();
  #fresh = false;
  #asking = false;
  /** 最後に書いた覚え。端末に書けない（ブラウザが使わせない・いっぱい）ときも、間を空けるため：無いと、答えが来るたびに、また聞く。 */
  #own: Kept | null = null;

  constructor(options: NewsOptions) {
    this.#options = options;
    this.entry = options.entry;
    options.status.subscribe(this.look);
  }

  readonly fresh = () => this.#fresh;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };
  #show(fresh: boolean) {
    if (fresh === this.#fresh) return;
    this.#fresh = fresh;
    for (const heard of this.#heard) heard();
  }

  /** 入っているアカウントの覚え。ほかの人の分は、使わない。 */
  #kept(id: string): Kept {
    const own = this.#own?.id === id ? this.#own : { id, newest: 0, seen: 0, asked: 0 };
    try {
      const kept: Partial<Kept> = JSON.parse(this.#options.memory.get(KEY) ?? '{}');
      const { newest, seen, asked } = kept;
      return kept.id === id && typeof newest === 'number' && typeof seen === 'number' && typeof asked === 'number' && asked >= own.asked ? { id, newest, seen, asked } : own;
    } catch {
      return own;
    }
  }
  #keep(id: string, next: Partial<Kept>) {
    this.#own = { ...this.#kept(id), ...next };
    this.#options.memory.set(KEY, JSON.stringify(this.#own));
  }

  /** いまの覚えで見せ直し、間が空いていれば、聞く。サイトの今が替わったとき・画面に戻ったとき・ほかのタブが覚えを書いたときに呼ぶ。 */
  readonly look = () => {
    const status = this.#options.status.shown();
    const { session, storage } = status;
    if (storage === 'deleted') this.#options.memory.set(KEY, null); // この端末のデータを消した
    if (this.entry === null || session.state !== 'in' || !loggedIn(status) || storage === 'deleted') return this.#show(false);
    const { id } = session;
    const { newest, seen, asked } = this.#kept(id);
    this.#show(newest > seen);
    const stopped = status.stops !== 'known' || status.halted !== null || status.features.includes('own-records') || status.busy !== null;
    const now = this.#options.now();
    if (this.#asking || stopped || Math.abs(now - asked) < REST) return;
    this.#asking = true;
    this.#keep(id, { asked: now }); // 先に書く：いっしょに開いたほかのタブが、重ねて聞かない
    // だれのつもりで聞くかを書く：ほかのタブでログインが替わっていれば、サーバーが断る（この人の印に、ほかの人の知らせを使わない）。
    void ask((init) => this.#options.client.api.records.own.$get({}, { init, headers: { [ACCOUNT_HEADER]: id } }), REPLY_WAIT).then((reply) => {
      this.#asking = false;
      if (reply.type === 'ok') this.#keep(id, { newest: latest(reply.body.notices) });
      else if (reply.type === 'offline') this.#keep(id, { asked: now - REST + MINUTE }); // 届かなかっただけなら、次に戻ったときに
      this.look();
    });
  };

  /** 画面が、知らせの並びを見せた。 */
  readonly read = (notices: Told) => {
    const { session } = this.#options.status.shown();
    if (session.state !== 'in') return;
    const { seen } = this.#kept(session.id);
    const newest = latest(notices);
    this.#keep(session.id, { newest, seen: Math.max(seen, newest), asked: this.#options.now() });
    this.look();
  };
}
const latest = (notices: Told) => Math.max(0, ...notices.map(({ at }) => at));
