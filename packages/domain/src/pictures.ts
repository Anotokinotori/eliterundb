// ゲームの中のもの（キャラ・武器・聖遺物のセット）の画像の、形・ファイルの名前・置き場所の住所（DK-0102・DK-0104）。
//
// - 画像は、サイトとは別の置き場所（apps/pictures の Worker）から配る。作る道具・サーバー・画面が、ここの同じ名前を使う。
// - ファイルは、`/<形>/<絵の名前>.webp`。絵の名前は、表（catalog.ts の `icon`）から決まるので、画面は、表のほかに、何も取りに行かない。
// - 形の作り方（大きさ・圧縮）を変えるときは、形の名前も替える（控えている画像と、前の画面が使う名前を、変えない）。
// ほかのものを読み込まない（部品を入れていない所で動く道具も、このファイルを、じかに読む）。
import type { ArtifactSlot } from './game.ts';

/**
 * 画像の形と、収める大きさ（画素）。元の絵が小さければ、引き伸ばさない。
 * - `small`：画面の上で 72px まで（顔・武器・聖遺物の、ふつうの大きさ。2倍の細かさの画面に、足りる）。
 * - `large`：それより大きく出す所（元の絵の大きさまで）。
 * - `tall`：キャラの縦長の絵。
 */
export const PICTURE_FORMS = {
  small: { width: 144, height: 144 },
  large: { width: 256, height: 256 },
  tall: { width: 320, height: 1024 },
} as const;
export type PictureForm = keyof typeof PICTURE_FORMS;

/** 画像1枚：形と、元の絵の名前（取得元の、拡張子を除いた、ファイルの名前）。 */
export interface PictureFile {
  readonly form: PictureForm;
  readonly name: string;
}

/** 置き場所の中の道。 */
export const picturePath = ({ form, name }: PictureFile): string => `/${form}/${name}.webp`;

const FACE = /^UI_AvatarIcon_/;
/** 縦長の絵の無いキャラ（旅人の2人と、ドールの2人）。 */
const NO_TALL = /^UI_AvatarIcon_(?:Player|Mannequin)/;
const tallOf = (icon: string): string => icon.replace(FACE, 'UI_Gacha_AvatarIcon_');

/** 聖遺物の絵の名前の、終わりの数字（部位）。 */
const SLOT_MARKS: Readonly<Record<ArtifactSlot, string>> = { flower: '4', plume: '2', sands: '5', goblet: '1', circlet: '3' };
const PIECE = /^(UI_RelicIcon_\d+_)\d$/;
const pieceOf = (icon: string, slot: ArtifactSlot): string => icon.replace(PIECE, `$1${SLOT_MARKS[slot]}`);

/**
 * 表の絵の名前1つから作る、画像の全部。
 * - キャラ：顔の2つの形と、縦長の絵。
 * - 聖遺物のセット：表の絵が、花なら、5つの部位の全部。花の無いセット（冠だけ）は、その部位だけ。
 */
export function pictureFilesOf(icon: string): readonly PictureFile[] {
  const names = icon === pieceOf(icon, 'flower') && PIECE.test(icon) ? (Object.keys(SLOT_MARKS) as ArtifactSlot[]).map((slot) => pieceOf(icon, slot)) : [icon];
  const files = names.flatMap((name): PictureFile[] => [{ form: 'small', name }, { form: 'large', name }]);
  return FACE.test(icon) && !NO_TALL.test(icon) ? [...files, { form: 'tall', name: tallOf(icon) }] : files;
}

/** 表の絵の名前と、使う形（聖遺物は、部位も。省けば、表の絵）から、画像1枚。作っていないものなら、null。 */
export function pictureFileOf(icon: string, form: PictureForm, slot?: ArtifactSlot): PictureFile | null {
  const name = form === 'tall' ? tallOf(icon) : slot === undefined ? icon : pieceOf(icon, slot);
  return pictureFilesOf(icon).find((file) => file.form === form && file.name === name) ?? null;
}

/** 元の絵の、取得元（UI-DEC-0069）。前から順に、試す。2つめは、予備（縦長の絵は、無い）。使ってよい名前は、承認した表と、確認待ちのものだけ。 */
export const pictureSourcesOf = (name: string): readonly string[] => [
  `https://enka.network/ui/${name}.png`,
  `https://gi.yatta.moe/assets/UI/${name.startsWith('UI_RelicIcon_') ? 'reliquary/' : ''}${name}.png`,
];

/** 手元で動かすときの、置き場所のポート（apps/pictures/wrangler.jsonc の `dev`）。 */
export const PICTURES_PORT = 8281;

/**
 * サイトのホストの名前から、画像の置き場所の出どころ。
 * 検証用の環境と本番は、同じ組み立て物を、違うアカウントに載せる（DK-0032）ので、住所を、組み立てるときに決めずに、ここで作る：
 * サイトの Worker（`www`）と、同じアカウントの、隣の Worker（`pictures`）。
 * どちらの形でもない住所なら、null（画像を出さない）。応答のヘッダー（apps/web/public/_headers）も、同じ住所だけを開ける。
 */
export function picturesOriginOf(hostname: string): string | null {
  if (hostname === 'localhost') return `http://localhost:${PICTURES_PORT}`;
  const account = /^www\.([a-z0-9-]+)\.workers\.dev$/.exec(hostname)?.[1];
  return account === undefined ? null : `https://pictures.${account}.workers.dev`;
}
