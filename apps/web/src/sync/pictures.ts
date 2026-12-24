// ゲームの中のもの（キャラ・武器・聖遺物のセット）の画像の、画面の側（DK-0102・DK-0104・DK-0106）。
//
// 画面は、`shown().src(…)` の答えを、画像の部品（ui/image.tsx の `Picture`）の `src` に、そのまま渡す。
// - 空の文字を返すとき（部品は、枠を保って、画像の無い形になる。通信も、出ない）：配信を止めている（materials.ts）・表に無い（承認の前の
//   ものも）・作っていない形（旅人の縦長の絵など）・置き場所の分からない住所で開いている。
// - 止めていれば、端末に控えてある画像も、出さない（場所を返さないので、ブラウザは、控えも見ない）。
// - 止まっているのを見た端末では、戻ったあとも、表を取り直して、この画面の表が、サーバーと同じだと分かるまで、場所を返さない（止めている
//   あいだに外した画像が、ブラウザの控えには、残っている）。はじめの表（コードの中）が違うときは、画面を読み込み直すまで。開き直した画面に
//   も効くように、端末に覚える。
import { type ArtifactSetKey, type ArtifactSlot, type CharacterKey, type PictureForm, pictureFileOf, picturePath, type WeaponKey } from '@eliterundb/domain';
import type { CatalogShelf } from './catalog.ts';
import { type Materials, type Memory, noteIn } from './materials.ts';
import type { Clock } from './runner.ts';

/** 戻ったあと、表が、届かないか、この画面のコードと合わないとき、取り直すまでの間。続くあいだは、2倍ずつ（`PICTURES_GAP_MAX_MS` まで）。 */
export const PICTURES_GAP_MS = 60_000;
export const PICTURES_GAP_MAX_MS = 60 * 60_000;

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
  readonly catalog: Pick<CatalogShelf, 'shown' | 'subscribe' | 'renew'>;
  readonly materials: Pick<Materials, 'on' | 'subscribe'>;
  readonly clock: Clock;
  readonly memory: Memory;
  /** 置き場所の出どころ（neighbor.ts の `neighborOriginOf`）。null なら、どの画像も出さない。 */
  readonly origin: string | null;
}

export class Pictures {
  readonly #options: PicturesOptions;
  readonly #origin: string | null;
  /** 作ってある答えと、そのもと。もとが変わるまで、同じ値を返す。 */
  #made: { readonly on: boolean; readonly catalog: ReturnType<CatalogShelf['shown']>; readonly shown: PicturesShown } | null = null;
  readonly #note: ReturnType<typeof noteIn>;
  readonly #heard = new Set<() => void>();
  /** 止まっているのを見てから、この画面の表が、サーバーと同じだと、まだ分かっていないか。 */
  #past: boolean;
  /** 表を取り直している途中の印。止まったら、外す（その答えは、直す前のものかもしれないので、使わない）。 */
  #asking: object | null = null;
  /** さいごの取り直しが、届かなかったか。 */
  #unreached = false;
  /** 間があくのを待っている、取り直しの予定を、取り消す。 */
  #unplan: (() => void) | null = null;
  #gap = PICTURES_GAP_MS;

  constructor(options: PicturesOptions) {
    this.#options = options;
    this.#origin = options.origin;
    this.#note = noteIn(options.memory, 'eliterundb:picture-list', 'past');
    // 前の画面が見た「止まっている」が、まだ残っているときも、同じに扱う（戻ったと聞いたときに、覚える）。
    this.#past = this.#note.on() || !options.materials.on('pictures');
    // 画面が閉じていても効くように、`subscribe` を待たない（ほかの聞き手より、先に呼ばれる）。
    options.materials.subscribe(() => {
      if (options.materials.on('pictures')) {
        // ほかのタブが、先に確かめて、覚えを消していても、この画面が確かめ終えるまでは、覚えておく。
        if (this.#past) this.#note.set(true);
        this.#start();
      } else {
        this.#past = true;
        this.#note.set(true);
        this.#asking = null;
        this.#cancel();
      }
    });
  }

  /** 今の引き方。止めているかと、表が変わるまで、同じ値を返す（React の `useSyncExternalStore` に、`subscribe` と一緒に渡せる）。 */
  readonly shown = (): PicturesShown => {
    const on = this.#options.materials.on('pictures') && !this.#past;
    const catalog = this.#options.catalog.shown();
    if (this.#made?.on !== on || this.#made.catalog !== catalog) this.#made = { on, catalog, shown: { src: (of, form, slot) => (on ? this.#place(catalog.catalog, of, form, slot) : '') } };
    return this.#made.shown;
  };

  /** 止めているかか、表が変わったら、呼ぶ（変わっていないのに、呼ぶこともある。値は、同じまま）。返す関数で、やめる。 */
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#heard.add(heard);
    const forgets = [this.#options.materials.subscribe(heard), this.#options.catalog.subscribe(heard)];
    this.#start();
    return () => {
      this.#heard.delete(heard);
      forgets.forEach((forget) => forget());
    };
  };

  /** 画面に戻った・つながった。戻ったあとの表が、届いていなければ、間を待たずに、取り直す。 */
  readonly wake = (): void => {
    if (!this.#unreached) return;
    this.#cancel();
    this.#start();
  };

  /** やめる（取り直す予定を、取り消す）。 */
  readonly close = (): void => {
    this.#asking = null;
    this.#cancel();
  };

  #cancel(): void {
    this.#unplan?.();
    this.#unplan = null;
    this.#unreached = false;
    this.#gap = PICTURES_GAP_MS;
  }

  /** 戻ったあとの表を、まだ確かめていなければ、取り直し始める（途中か、予定があれば、何もしない）。 */
  #start(): void {
    if (this.#past && this.#asking === null && this.#unplan === null && this.#options.materials.on('pictures')) void this.#renew();
  }

  async #renew(): Promise<void> {
    const asking = {};
    this.#asking = asking;
    const got = await this.#options.catalog.renew();
    // 待っているあいだに、また止まった。
    if (this.#asking !== asking) return;
    this.#asking = null;
    this.#unreached = got === 'offline';
    if (got !== 'same' && got !== 'unkept') {
      this.#unplan = this.#options.clock.after(this.#gap, () => {
        this.#unplan = null;
        this.#start();
      });
      this.#gap = Math.min(2 * this.#gap, PICTURES_GAP_MAX_MS);
      return;
    }
    this.#cancel();
    this.#past = false;
    // 端末に、表を覚えられなかったら、開き直した画面には、古い表が残っているかもしれないので、また確かめる。
    if (got === 'same') this.#note.set(false);
    for (const heard of this.#heard) {
      // 聞き手の誤りで、ほかの聞き手を、止めない。
      try {
        heard();
      } catch (error) {
        console.error(error);
      }
    }
  }

  #place(catalog: ReturnType<CatalogShelf['shown']>['catalog'], of: PictureOf, form: PictureForm, slot?: ArtifactSlot): string {
    const entry = of.kind === 'character' ? catalog.character(of.key) : of.kind === 'weapon' ? catalog.weapon(of.key) : catalog.artifactSet(of.key);
    const file = entry === null ? null : pictureFileOf(entry.icon, form, slot);
    return file === null || this.#origin === null ? '' : `${this.#origin}${picturePath(file)}`;
  }
}
