// ゲームの表の確認待ちの、画面に出す言葉と、いまの表との違い。
import { type CatalogEntry, type CatalogFacts, catalogId, type CostClass } from '@eliterundb/domain';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { ELEMENT_NAMES, SAYS, WEAPON_TYPE_NAMES } from '../../game/labels.ts';
import { KIND_NAMES } from './log-words.ts';

/** 一覧と、その1件。 */
export type Review = OkBody<Awaited<ReturnType<ApiClient['api']['admin']['catalog']['$get']>>>;
export type Found = Review['waiting'][number];

/** 金数の分けを選ぶか：★5 の、キャラと武器だけ。 */
export const isCounted = (facts: CatalogFacts) => facts.kind !== 'artifactSet' && facts.rarity === 5;
export const COST_NAMES: Record<CostClass, string> = { limited5: '限定', standard5: '恒常', other: '数えない' };
const NOT_SET = '決まっていない';

const plain = (one: CatalogFacts | CatalogEntry): Readonly<Record<string, string>> => ({
  名前: one.name.ja,
  英語の名前: one.name.en,
  ...(one.kind === 'artifactSet' ? {} : { [SAYS.star]: `${SAYS.star}${one.rarity}` }),
  ...(one.kind === 'character' ? { 元素: one.element === null ? NOT_SET : ELEMENT_NAMES[one.element] } : {}),
  ...(one.kind === 'artifactSet' ? {} : { 武器の種類: one.weaponType === null ? NOT_SET : WEAPON_TYPE_NAMES[one.weaponType] }),
  絵: one.icon,
});
/** 1行で：「キャラ・★5・炎・片手剣」。 */
export function sortWord(one: CatalogFacts): string {
  const { 元素: element, 武器の種類: weapon } = plain(one);
  return [KIND_NAMES[one.kind], one.kind !== 'artifactSet' && `${SAYS.star}${one.rarity}`, element !== NOT_SET && element, weapon !== NOT_SET && weapon].filter(Boolean).join('・');
}
/** いまの表と違う所だけ。まだ表に無いものなら、null。 */
export function changesIn({ found, current }: Found): readonly { readonly what: string; readonly was: string; readonly now: string }[] | null {
  if (current === null) return null;
  const [was, now] = [plain(current), plain(found)];
  return Object.keys(now).flatMap((what) => (was[what] === now[what] ? [] : [{ what, was: was[what] ?? 'なし', now: now[what] ?? 'なし' }]));
}

/** この1件の、手元の一覧での今。redo：決め直している、載せないと決めた分も見る。 */
export const findIn = (all: Review | null, id: string, redo: boolean): Found | undefined => [...(all?.waiting ?? []), ...(redo ? (all?.declined ?? []) : [])].find(({ found }) => catalogId(found) === id);
/** 押した1件が、読み直した一覧に無いときの言葉。sent：届いたかもしれない操作。出しきれない分があれば、中身が変わって、後ろに回ったのかもしれない。 */
export function goneWord(name: string, sent: string | null, { waiting, waitingTotal }: Review): string {
  if (waitingTotal > waiting.length) return `${name}は、いま出している分に、もうありません。${sent === null ? '' : `${sent}が届いたか、`}ほかの端末で済んだか、中身が変わって、後ろに回っています`;
  return sent === null ? `${name}は、もう確認待ちにありませんでした` : `${name}は、もう確認待ちにありません。${sent}が届いたか、ほかの端末で済んでいます`;
}
/** 済ませた1件を、手元の一覧から外す。isDeclined：載せないと決めた分へ移す。 */
export function taken(was: Review, one: Found, isDeclined: boolean): Review {
  const others = (all: readonly Found[]) => all.filter(({ found }) => catalogId(found) !== catalogId(one.found));
  const [waiting, declined] = [others(was.waiting), others(was.declined)];
  return { ...was, waiting, waitingTotal: was.waitingTotal - (was.waiting.length - waiting.length), declined: isDeclined ? [...declined, one] : declined };
}
