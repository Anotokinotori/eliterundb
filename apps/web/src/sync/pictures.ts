// ゲームの中のもの（キャラ・武器・聖遺物のセット）の画像の、画面の側（DK-0102・DK-0104・DK-0106）。
//
// 画面は、`shown().src(…)` の答えを、画像の部品（ui/image.tsx の `Picture`）の `src` に、そのまま渡す。
// - 空の文字を返すとき（部品は、枠を保って、画像の無い形になる。通信も、出ない）：配信を止めている・表に無い（承認の前のものも）・
//   作っていない形（旅人の縦長の絵など）・置き場所の分からない住所で開いている。
// - 配信を止めているかは、サーバーに聞く（`GET /api/pictures`）：使い始めたとき・画面に戻った・つながったときと、画面に出ているあいだ
//   `PICTURES_ASK_MS` ごと。止めていれば、端末に控えてある画像も、出さない（場所を返さないので、ブラウザは、控えも見ない）。
// - 聞けなかった（つながらない・サーバーの不調）ときは、前に聞いた答えのまま。止めている、と聞いたことは、端末に覚えて、
//   開き直したときの、はじめの表示から効かせる（すぐに読めるように、localStorage に置く。使えなければ、覚えないだけ）。
import { type ArtifactSetKey, type ArtifactSlot, type CharacterKey, type PictureForm, pictureFileOf, picturePath, picturesOriginOf, type WeaponKey } from '@eliterundb/domain';
import { ask } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import type { CatalogShelf } from './catalog.ts';
import type { Clock } from './runner.ts';

/** 画面に出ているあいだ、聞き直す間。止めてから、開いたままの画面に効くまでの、いちばん長い時間。 */
export const PICTURES_ASK_MS = 5 * 60_000;
/** 画面に戻ったときに、前に聞いてから、これより短ければ、聞き直さない。 */
export const PICTURES_GAP_MS = 60_000;
/** 1回の通信の、時間の上限。 */
export const PICTURES_TIMEOUT_MS = 10_000;

/** 覚えの名前と値（止めているあいだだけ、ある）。 */
export const PICTURES_MEMORY = 'eliterundb:pictures';
const STOPPED = 'stopped';

/** 画像を引く、表のもの。 */
export type PictureOf = { readonly kind: 'character'; readonly key: CharacterKey } | { readonly kind: 'weapon'; readonly key: WeaponKey } | { readonly kind: 'artifactSet'; readonly key: ArtifactSetKey };

/** 今の、画像の引き方。 */
export interface PicturesShown {
  /**
   * 画像の場所。無ければ、空の文字。
   * - `form`：使う形（画面の上で、72px までなら `small`、それより大きければ `large`、キャラの縦長の絵は `tall`）。
   * - `slot`：聖遺物の部位（省けば、セットの代表の絵。花。花の無いセットは、冠）。
   */
  readonly src: (of: PictureOf, form: PictureForm, slot?: ArtifactSlot) => string;
}

export interface PicturesOptions {
  readonly catalog: Pick<CatalogShelf, 'shown' | 'subscribe'>;
  readonly client: ApiClient;
  readonly clock: Clock;
  /** 開いているサイトの、ホストの名前。 */
  readonly hostname: string;
  /** 覚える所（localStorage）。使えなければ、null。 */
  readonly memory: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** 画面に出ているか。 */
  readonly visible: () => boolean;
}

export class Pictures {
  readonly #options: PicturesOptions;
  readonly #origin: string | null;
  readonly #heard = new Set<() => void>();
  #on: boolean;
  /** 作ってある答えと、そのもと。もとが変わるまで、同じ値を返す。 */
  #made: { readonly on: boolean; readonly catalog: ReturnType<CatalogShelf['shown']>; readonly shown: PicturesShown } | null = null;
  #opened = false;
  #asking = false;
  /** さいごに聞き始めた時刻と、それに、答えが返ったか。 */
  #tried: number | null = null;
  #answered = false;
  #cancel: () => void = () => {};

  constructor(options: PicturesOptions) {
    this.#options = options;
    this.#origin = picturesOriginOf(options.hostname);
    this.#on = !this.#remembered();
  }

  /** 今の引き方。止めているかと、表が変わるまで、同じ値を返す（React の `useSyncExternalStore` に、`subscribe` と一緒に渡せる）。 */
  readonly shown = (): PicturesShown => {
    const on = this.#on;
    const catalog = this.#options.catalog.shown();
    if (this.#made?.on !== on || this.#made.catalog !== catalog) this.#made = { on, catalog, shown: { src: (of, form, slot) => (on ? this.#place(catalog.catalog, of, form, slot) : '') } };
    return this.#made.shown;
  };

  /** 止めているかか、表が変わったら、呼ぶ。返す関数で、やめる。 */
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#heard.add(heard);
    const forget = this.#options.catalog.subscribe(heard);
    return () => {
      this.#heard.delete(heard);
      forget();
    };
  };

  /** 使い始める（画面を読み込んだとき）。 */
  readonly open = (): Promise<void> => {
    this.#opened = true;
    return this.#ask();
  };

  /** 画面に戻った・つながった。前に聞いてから、間があいているか、前のが、届いていなければ、聞く。 */
  readonly wake = (): Promise<void> => {
    if (!this.#opened) return Promise.resolve();
    const passed = this.#options.clock.now() - (this.#tried ?? 0);
    // 先の時刻は（時計が戻った）、間があいたものとして扱う。間が短いときは、前に聞いたあとの予定が、残っている。
    return this.#answered && passed >= 0 && passed < PICTURES_GAP_MS ? Promise.resolve() : this.#ask();
  };

  /** やめる（聞き直す予定を、取り消す）。 */
  readonly close = (): void => {
    this.#opened = false;
    this.#cancel();
  };

  #place(catalog: ReturnType<CatalogShelf['shown']>['catalog'], of: PictureOf, form: PictureForm, slot?: ArtifactSlot): string {
    const entry = of.kind === 'character' ? catalog.character(of.key) : of.kind === 'weapon' ? catalog.weapon(of.key) : catalog.artifactSet(of.key);
    const file = entry === null ? null : pictureFileOf(entry.icon, form, slot);
    return file === null || this.#origin === null ? '' : `${this.#origin}${picturePath(file)}`;
  }

  /** 次に聞く予定を、1つだけ置く。画面に出ていないときは、聞かずに、戻るのを待つ（`wake`）。 */
  #plan(ms: number): void {
    this.#cancel();
    this.#cancel = this.#options.clock.after(ms, () => {
      if (this.#opened && this.#options.visible()) void this.#ask();
    });
  }

  async #ask(): Promise<void> {
    if (this.#asking) return;
    this.#asking = true;
    const { client, clock } = this.#options;
    this.#tried = clock.now();
    const flight = new AbortController();
    const cancel = clock.after(PICTURES_TIMEOUT_MS, () => flight.abort());
    const reply = await ask(() => client.api.pictures.$get(undefined, { init: { signal: flight.signal } })).finally(cancel);
    this.#asking = false;
    const on: unknown = reply.type === 'ok' ? (reply.body as { readonly on?: unknown } | null)?.on : null;
    this.#answered = typeof on === 'boolean';
    if (typeof on === 'boolean') this.#set(on);
    if (this.#opened) this.#plan(PICTURES_ASK_MS);
  }

  #set(on: boolean): void {
    if (on === this.#on) return;
    this.#on = on;
    try {
      if (on) this.#options.memory?.removeItem(PICTURES_MEMORY);
      else this.#options.memory?.setItem(PICTURES_MEMORY, STOPPED);
    } catch {
      // 覚えられなくても、このタブでは、効く。
    }
    for (const heard of this.#heard) {
      // 聞き手の誤りで、ほかの聞き手を、止めない。
      try {
        heard();
      } catch (error) {
        console.error(error);
      }
    }
  }

  #remembered(): boolean {
    try {
      return this.#options.memory?.getItem(PICTURES_MEMORY) === STOPPED;
    } catch {
      return false;
    }
  }
}
