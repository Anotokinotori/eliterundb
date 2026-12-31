// 戻せる物の言葉（DK-0187）：何が・いつ・なぜ残っているか。
import { PUBLISH_ITEMS, type Catalog, type WishPoolKey } from '@eliterundb/domain';
import type { SyncKindName, SyncValues } from '@eliterundb/sync';
import { whenWord } from '../../frame/band-words.ts';
import { SLOT_NAMES } from '../../game/labels.ts';
import { fullName, setName } from '../../game/names.ts';
import type { Leftovers } from '../../store/records.ts';
import type { Restored } from '../../store/sync-store.ts';
import { timeText } from '../../ui/time-text.ts';
import { KIND_NAMES } from './kind-names.ts';
import { PUBLISH_NAMES } from './publish-names.ts';

export type Leftover = Leftovers['trash' | 'stash'][number];

/** 残す日数（store/sync-store.ts の KEEPING と同じ。試験が比べる）。 */
export const KEPT_DAYS = 30;

const POOLS: Readonly<Record<WishPoolKey, string>> = { novice: '初心者向け', standard: '通常', character: 'キャラ', weapon: '武器', chronicled: '集録' };

/** 長いメモの、はじめの1行。 */
function firstLine(note: string): string {
  const letters = Array.from(new Intl.Segmenter('ja').segment(note.split('\n')[0] ?? ''), ({ segment }) => segment);
  return letters.length > 40 ? `${letters.slice(0, 40).join('')}…` : letters.join('');
}

/** 値からの呼び名。無ければ（名前を付けていない・1人に1つの物）、種類の名前だけで呼ぶ。 */
const NAMES: { readonly [Kind in SyncKindName]?: (value: SyncValues[Kind], catalog: Catalog) => string | null } = {
  publishChoices: (chosen) => PUBLISH_ITEMS.filter((item) => chosen[item] !== undefined).map((item) => PUBLISH_NAMES[item]).join('・'),
  routeVersion: ({ createdAt }) => `${whenWord(createdAt)}の版`,
  route: ({ name }) => name,
  routeDraft: ({ name }) => name,
  run: ({ date, timing }) => {
    const [, month, day] = date.split('-').map(Number);
    const { main, rest } = timeText(timing.totalMs, 2);
    return `${month}月${day}日の実走 ${main}${rest}`;
  },
  referenceSegment: ({ note }) => note && firstLine(note),
  enteredArtifact: ({ piece }, catalog) => `${setName(catalog, piece.set)}（${SLOT_NAMES[piece.slot][1]}）`,
  ownedCharacter: ({ character }, catalog) => fullName(catalog, character),
  characterEquipment: ({ character }, catalog) => fullName(catalog, character),
  artifactScan: ({ observedAt }) => `${whenWord(observedAt)}の読み取り`,
  wishPool: ({ pool }) => POOLS[pool],
};

/** 1件の全部ではなく、書き換わった項目だけの行か。公開する項目は、その項目が、そのまま呼び名になるので、分けない。 */
const isPart = (row: Leftover) => 'whole' in row && !row.whole && row.kind !== 'publishChoices';

function nameOf(row: Leftover, catalog: Catalog): string | null {
  const { kind, value, now } = row;
  const whole = isPart(row) ? { ...now, ...value } : value;
  try {
    return (NAMES[kind] as ((value: unknown, catalog: Catalog) => string | null) | undefined)?.(whole, catalog) || null;
  } catch {
    return null; // 前の形の値
  }
}

const WHY: Readonly<Record<Leftover['why'], string>> = {
  here: 'に消した',
  elsewhere: 'に、ほかの端末で消した',
  gone: 'に、ほかの端末で消してあったので、入らなかった',
  lost: 'に、ほかの端末の変更と重なって、入らなかった',
  replaced: 'に、ほかの端末で書き換わる前の中身',
  restored: 'に、戻して書き換わる前の中身',
};

export function leftWords(row: Leftover, catalog: Catalog): { readonly name: string; readonly more: string } {
  const kind = `${KIND_NAMES[row.kind]}${isPart(row) ? 'の一部' : ''}`;
  const name = nameOf(row, catalog);
  const still = 'whole' in row || row.now === null ? '' : '。いまも、残っている';
  return { name: name ?? kind, more: `${name === null ? '' : `${kind} · `}${whenWord(row.at)} ${WHY[row.why]}${still}` };
}

/** 本人の変更が、入らなかった行か。 */
export const isMissed = ({ why }: Leftover) => why === 'lost' || why === 'gone';

/** 戻せなかった訳。again：あとで、戻せることがある。 */
export const STUCK: Readonly<Record<Exclude<Restored, 'done' | 'missing'>, { readonly says: string; readonly again: boolean }>> = {
  absent: { says: 'もとの1件が消えています。ごみ箱にあれば、先に戻してください。', again: true },
  unreadable: { says: '前の形のデータなので、戻せません。', again: false },
  older: { says: 'いまのデータのほうが新しいので、戻せません。', again: false },
  frozen: { says: 'いまのデータと入れ替えられないので、戻せません。', again: false },
};
