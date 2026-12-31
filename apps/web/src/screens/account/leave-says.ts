// 消す3つ（この端末のデータ・サーバーの写し・アカウント）の、押す前の言葉（DK-0189〜DK-0191）。何が消えて、何が残り、いつまで戻せるか。
import type { Entered } from '../../app/status.ts';
import { dueWord } from '../../frame/band-words.ts';
import type { Holdings } from '../../store/records.ts';
import type { DeviceSyncStatus, Seen } from '../../sync/device-sync.ts';
import { KIND_NAMES } from './kind-names.ts';
import { accountWord } from './sync-says.ts';

/** 確かめる窓に並べる、見出しと、その中身。 */
export type Lines = readonly (readonly [title: string, says: string])[];

/** 予約してから消えるまで。サーバーの決まりと同じ（写しを消す予約：DK-0079・退会：DK-0082）。置いたあとは、サーバーの答えの時刻を見せる。 */
const WAIT = 7 * 86_400_000;
const due = (now: number, undo: string) => `${dueWord(now + WAIT)}に消える予定です。${undo}`;

export const isEmpty = ({ made, trash, stash, link }: Holdings) => made.length + trash + stash === 0 && link === null;

const SHOWN = 4;
/** 「ルート 2件・実走の記録 1件・ほか 3件・ごみ箱 1件」。 */
function heldWords({ made, trash, stash }: Holdings): string {
  const rest = made.slice(SHOWN).reduce((sum, { count }) => sum + count, 0);
  const rows: [string, number][] = [...made.slice(0, SHOWN).map(({ kind, count }): [string, number] => [KIND_NAMES[kind], count]), ['ほか', rest], ['ごみ箱', trash], ['書き換わる前のもの', stash]];
  return rows.flatMap(([name, count]) => (count > 0 ? [`${name} ${count}件`] : [])).join('・') || '作ったものは、まだありません';
}

/** この端末のデータを消す：押す前の行。held：端末にある物（読めなければ、null）。 */
export const eraseRow = (held: Holdings | null) =>
  held && isEmpty(held) ? 'まだ、何もありません' : `作ったものも、ごみ箱も、全部消えます。${held && held.link === null ? 'ほかに写しが無いので、戻せません。' : 'サーバーの写しは、消しません。'}`;

/** 確かめる窓の中身。erasing：サーバーの写しも、消える予定か（写しを消す予約か、退会）。 */
export function eraseLines(held: Holdings | null, here: string, erasing: Seen['erasing']): Lines {
  if (held === null) return [['消えるもの', `${here}に保存したものの全部。いまは読めないので、数は分かりません。`]];
  const goes = ['消えるもの', heldWords(held)] as const;
  if (held.link === null) return [goes, ['残るもの', `ありません。${here}だけにあるので、戻せません。`]];
  if (erasing) return [goes, ['残るもの', `ほかの端末のデータ。サーバーの写しは、${erasing.dueAt === null ? '' : `${dueWord(erasing.dueAt)}に`}消える予定です。`]];
  const { made, unsent, link } = held;
  const lost = unsent > 0 ? `まだ届いていない ${unsent}件は、戻せません。` : '';
  const back = made.length === 0 ? '' : `${lost ? 'ほかは' : '作ったものは'}、${link.phase === 'cut' ? 'サーバーの写しが残っていれば、' : ''}同じアカウントでもう一度つなぐと、戻ります。`;
  return [goes, ['残るもの', 'サーバーの写しと、ほかの端末のデータ'], ...(lost + back ? [['戻すには', lost + back] as const] : [])];
}

/** サーバーの写しを消す：押す前の行と、押せるか。keep：予約を取り消す。null：この端末からは、消す物が無い。 */
export function copyRow(link: DeviceSyncStatus['link'], { devices, erasing }: Seen, here: string): { says: string; does: 'erase' | 'keep' | null } {
  if (erasing) return { says: `${erasing.dueAt === null ? '' : `${dueWord(erasing.dueAt)}に`}消える予定です。それまでは、取り消せます。`, does: 'keep' };
  // 一覧からは、写しがあるかは分からない（外した端末の写しも、残っている）。「写しは無い」とは言わない。
  if (link === 'none' && devices?.length === 0) return { says: `つないだ端末は、ありません。前に使った端末の写しを消すには、先に、${here}をつないでください。`, does: null };
  return { says: 'どの端末の同期も止まり、7日後に消えます。端末のデータは、残ります。', does: 'erase' };
}

export function copyLines(name: Entered['name'], count: number, now: number): Lines {
  return [
    ['消えるもの', `${accountWord(name)}の、サーバーの写し`],
    ['残るもの', 'それぞれの端末のデータ'],
    ...(count > 0 ? [['すぐに', `つないだ${count}台の、同期が止まります。`] as const] : []),
    ['いつ', due(now, 'それまでは、取り消せます。')],
  ];
}

export const withdrawRow = (here: string) => `公開の記録も、サーバーの写しも、消えます。${here}のデータは、残ります。`;

/** unsent：まだ届いていない数（つないでいなければ、0）。 */
export function withdrawLines(here: string, unsent: number, now: number): Lines {
  return [
    ['消えるもの', '名前・公開の記録とルート・サーバーの写し'],
    ['残るもの', `${here}のデータ${unsent > 0 ? `（まだ届いていない ${unsent}件は、${here}だけに残ります）` : ''}。ふたりの記録は、名前だけを外して、相方のために残します。`],
    ['すぐに', '公開の記録が見えなくなり、どの端末でもログアウトします。'],
    ['いつ', due(now, 'それまでにログインし直すと、取り消せます。')],
  ];
}
