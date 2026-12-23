// ゲームの中のもの（キャラ・武器・聖遺物のセット）の画像の、画面の側（DK-0102・DK-0104・DK-0106）。
//
// 画面は、`shown().src(…)` の答えを、画像の部品（ui/image.tsx の `Picture`）の `src` に、そのまま渡す。
// - 空の文字を返すとき（部品は、枠を保って、画像の無い形になる。通信も、出ない）：配信を止めている（materials.ts）・表に無い（承認の前の
//   ものも）・作っていない形（旅人の縦長の絵など）・置き場所の分からない住所で開いている。
// - 止めていれば、端末に控えてある画像も、出さない（場所を返さないので、ブラウザは、控えも見ない）。
import { type ArtifactSetKey, type ArtifactSlot, type CharacterKey, type PictureForm, pictureFileOf, picturePath, picturesOriginOf, type WeaponKey } from '@eliterundb/domain';
import type { CatalogShelf } from './catalog.ts';
import type { Materials } from './materials.ts';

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
  readonly materials: Pick<Materials, 'on' | 'subscribe'>;
  /** 開いているサイトの、ホストの名前。 */
  readonly hostname: string;
}

export class Pictures {
  readonly #options: PicturesOptions;
  readonly #origin: string | null;
  /** 作ってある答えと、そのもと。もとが変わるまで、同じ値を返す。 */
  #made: { readonly on: boolean; readonly catalog: ReturnType<CatalogShelf['shown']>; readonly shown: PicturesShown } | null = null;

  constructor(options: PicturesOptions) {
    this.#options = options;
    this.#origin = picturesOriginOf(options.hostname);
  }

  /** 今の引き方。止めているかと、表が変わるまで、同じ値を返す（React の `useSyncExternalStore` に、`subscribe` と一緒に渡せる）。 */
  readonly shown = (): PicturesShown => {
    const on = this.#options.materials.on('pictures');
    const catalog = this.#options.catalog.shown();
    if (this.#made?.on !== on || this.#made.catalog !== catalog) this.#made = { on, catalog, shown: { src: (of, form, slot) => (on ? this.#place(catalog.catalog, of, form, slot) : '') } };
    return this.#made.shown;
  };

  /** 止めているかか、表が変わったら、呼ぶ（変わっていないのに、呼ぶこともある。値は、同じまま）。返す関数で、やめる。 */
  readonly subscribe = (heard: () => void): (() => void) => {
    const forgets = [this.#options.materials.subscribe(heard), this.#options.catalog.subscribe(heard)];
    return () => forgets.forEach((forget) => forget());
  };

  #place(catalog: ReturnType<CatalogShelf['shown']>['catalog'], of: PictureOf, form: PictureForm, slot?: ArtifactSlot): string {
    const entry = of.kind === 'character' ? catalog.character(of.key) : of.kind === 'weapon' ? catalog.weapon(of.key) : catalog.artifactSet(of.key);
    const file = entry === null ? null : pictureFileOf(entry.icon, form, slot);
    return file === null || this.#origin === null ? '' : `${this.#origin}${picturePath(file)}`;
  }
}
