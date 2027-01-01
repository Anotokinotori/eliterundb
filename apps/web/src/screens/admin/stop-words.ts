// 緊急停止の言葉（MOD-DEC-0004・MOD-DEC-0014。DK-0206）。使っている人から見て、何が止まるかで言う。
import type { StopName } from '@eliterundb/api-contract';

export type Words = { readonly name: string; /** 止めると、どうなるか。 */ readonly does: string };
export const WORDS: Record<StopName, Words> = {
  site: { name: 'サイト全体', does: 'どの画面も「メンテナンス中です」に替わります。管理の画面だけが、開けます。端末に保存したデータは、消えません。' },
  'shown-records': { name: '公開の記録', does: 'ホームの順位と、記録のページが、だれにも見えなくなります。申請と、自分の記録は、そのまま使えます。' },
  records: { name: '記録の申請', does: '新しい申請と、名前の変更が、できなくなります。いま載っている記録は、見えたままです。' },
  'own-records': { name: '自分の記録', does: '自分の記録と申請を、見ることも、引っ込めることも、できなくなります。' },
  sync: { name: '端末の同期', does: 'ほかの端末と、データがそろわなくなります。それぞれの端末の中では、そのまま使えます。' },
  withdrawal: { name: '退会', does: '退会の手続きも、取り消しも、できなくなります。期限の来た人のデータも、消さずに待ちます。' },
  pictures: { name: 'ゲームの画像', does: 'キャラ・武器・聖遺物の絵が消えて、文字だけになります。' },
  map: { name: '地図', does: '地図の絵と、地図の上の物が、出なくなります。' },
  catalog: { name: 'キャラと武器の表', does: '新しく足したキャラや武器が、届かなくなります。端末が覚えている分は、そのまま使えます。' },
};
/** 機能の並べ方。急いで止めることの多い物から。 */
export const GROUPS: readonly { readonly title: string; readonly names: readonly Exclude<StopName, 'site'>[] }[] = [
  { title: 'みんなに見えるもの', names: ['shown-records', 'records', 'own-records'] },
  { title: 'アカウントと端末', names: ['sync', 'withdrawal'] },
  { title: 'ゲームのもの', names: ['pictures', 'map', 'catalog'] },
];
/** 止めてある物の名前。いまの版に無い名前（前の版で止めた）は、そのまま出す。 */
export const nameOf = (name: string) => (Object.hasOwn(WORDS, name) ? WORDS[name as StopName].name : `いまの版に無いもの（${name}）`);
/** サイト全体を止める名前か。いまの版に無い名前は、サーバーが「サイト全体」として読む。 */
export const isWhole = (name: string) => name === 'site' || !Object.hasOwn(WORDS, name);
/** 止めると・止めたままだと、どうなるか。 */
export const doesOf = (name: string) => (Object.hasOwn(WORDS, name) ? WORDS[name as StopName].does : 'この名前が残っているあいだは、サイト全体が止まったままです。');

const heldWord = (name: string) => (name === 'later' ? 'あとでよい機能' : nameOf(name));

export type Halt = { readonly site: boolean; readonly later: boolean; readonly features: readonly string[] };
/** 設定（HALT）で止めている物の名前。ボタンでは、戻せない。 */
export const heldIn = ({ site, later, features }: Halt): readonly string[] => [...(site ? ['site'] : []), ...(later ? ['later'] : []), ...features];
/** 名前を並べる。同じ物は、1度だけ。 */
export const listed = (names: readonly string[]) => [...new Set(names)].map(heldWord).join('・');
/** いま止めている物の名前を並べる（ボタンと、設定の HALT の分）。無ければ、空。 */
export const offIn = ({ stops, halt }: { readonly stops: readonly { readonly name: string }[]; readonly halt: Halt }) => listed([...stops.map(({ name }) => name), ...heldIn(halt)]);
/** HALT に入れる値：いま入っている物を消さずに、並べる。 */
export const haltWith = (held: readonly string[], name: string) => [...new Set([...held, name])].join(' ');
