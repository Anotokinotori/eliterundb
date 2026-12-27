// 同期の節の言葉（DK-0181）：いまの様子から、答えの1行・補足・そのとき要る操作1つを決める。
//
// 答えるのは「この端末のデータは、ほかの端末でも使えるか。なくしても戻るか」。
// - 届かないと分かった・失敗しているのに、「同期しています」と言わない（DATA-DEC-0013）。送っている途中は、あと何件かを添える。
// - 端末の保存が無事なときは、残っていると言う。
import type { DeviceTraits } from '@eliterundb/api-contract';
import type { Session } from '../../app/status.ts';
import { whenWord } from '../../frame/band-words.ts';
import type { KindCounts, SyncGlance } from '../../store/records.ts';
import type { DeviceSyncStatus } from '../../sync/device-sync.ts';
import type { SyncStatus } from '../../sync/runner.ts';
import { KIND_NAMES } from './kind-names.ts';
import { hereWord } from './traits.ts';

/** connect：つなぐ。keep：写しを消す予約を取り消して、つなぐ。retry：もう一度試す。reload：読み込み直す。cancel：退会を取り消す。 */
export type SyncAct = 'connect' | 'keep' | 'retry' | 'reload' | 'cancel';
export type SyncSays = { readonly says: string; readonly more: string | null; readonly act: { readonly does: SyncAct; readonly label: string } | null };

/** 端末の保存から読んだ、同期の今。 */
export type Kept = Pick<SyncGlance, 'unsent' | 'syncedAt'> & NonNullable<SyncGlance['lists']>;

/** つないでいないとき、つなごうとしたか、一覧を読んで、分かったこと。full：台数がいっぱい。empty：つないだ端末が、1台も無い。dueAt：サーバーの写しを消す予約の時刻（読めなければ、null）。 */
export type Found = 'full' | 'empty' | { readonly dueAt: number | null };

export type SyncSeen = {
  readonly session: Pick<Extract<Session, { state: 'in' }>, 'id' | 'name' | 'withdrawing' | 'suspended'>;
  /** やりとりの途中（syncing）なら、sync には、その前の様子を入れ、trying を真にする。 */
  readonly status: Pick<DeviceSyncStatus, 'link' | 'account' | 'sync'>;
  readonly trying: boolean;
  /** 端末の保存。使えなければ、null。 */
  readonly kept: Kept | null;
  readonly found: Found | null;
  /** 運営が、同期の機能を止めている。 */
  readonly stopped: boolean;
  readonly device: DeviceTraits['kind'];
  readonly now: number;
};

const SAFE = 'データは、この端末に残っています。';
const RETRY = { does: 'retry', label: 'もう一度試す' } as const;
const RELOAD = { does: 'reload', label: '読み込み直す' } as const;
const NOT_NOW = 'いま、同期できていません';
const ONLY_HERE = 'この端末には保存済み。ほかの端末には、まだです';

export const dayWord = (at: number) => whenWord(at).split(' ')[0];
export const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();
/** きょうなら「8:12」、ほかの日なら「12月25日 14:05」。 */
const timeWord = (at: number, now: number) => (sameDay(at, now) ? whenWord(at).split(' ')[1] : whenWord(at));
/** 「ルート 2件・実走の記録 1件」。多い種類は、3つまで。 */
const countWords = (counts: KindCounts) => counts.slice(0, 3).map(({ kind, count }) => `${KIND_NAMES[kind]} ${count}件`).join('・') + (counts.length > 3 ? ' ほか' : '');
const line = (...parts: readonly (string | null | false)[]) => parts.filter(Boolean).join('') || null;

export function syncSays(seen: SyncSeen): SyncSays {
  const { session, status, kept, found, device } = seen;
  const here = hereWord(device);
  if (kept === null) return { says: '端末の保存を使えないので、同期できません', more: null, act: null };
  if (session.withdrawing) return { says: `${dayWord(session.withdrawing.dueAt)}に、サーバーのデータを消します`, more: `退会の予約があります。${SAFE}`, act: { does: 'cancel', label: '退会を取り消す' } };
  if (session.suspended) return { says: 'このアカウントでは、同期を使えません', more: SAFE, act: null };
  if (status.account !== null && status.account !== session.id) {
    return { says: `${here}のデータは、前につないだ別のアカウントのものです`, more: 'ここでは、このまま使えます。続きを同期するには、そのアカウントで入り直してください。', act: null };
  }
  if (status.link === 'on') return running(seen, kept);

  if (found !== null && typeof found === 'object') {
    return {
      says: 'サーバーの写しを消す予約があります',
      more: line(found.dueAt !== null && `${dayWord(found.dueAt)}に消えます。`, SAFE),
      act: { does: 'keep', label: '取り消して、つなぐ' },
    };
  }
  const again = status.link === 'cut' ? 'つなぎ直す' : 'もう一度つなぐ';
  const label = status.link !== 'none' ? again : device === 'pc' ? 'バックアップする' : `${here}をつなぐ`;
  const act = { does: 'connect', label } as const;
  if (found === 'full') return { says: 'つないでいる端末が、いっぱいです', more: '「ほかの端末」で、使っていないものを外すと、つなげます。', act };
  if (status.link === 'off') return { says: `${here}は、外してあります`, more: `${SAFE}いまからの変更は、ほかの端末に届きません。`, act };
  if (status.link === 'cut') {
    return { says: `${here}は、同期から外れています`, more: line(SAFE, found === 'empty' && 'いくつもの端末で使っていたときは、最後に使った端末から先に、つないでください。'), act };
  }
  const whose = session.name === null ? 'いまログインしているアカウント' : `「${session.name.ja}」（${session.name.romaji}）のアカウント`;
  return { says: `${here}のデータは、${here}だけにあります`, more: `つなぐと、${whose}に写しが残り、ほかの端末でも使えます。なくしても、同じDiscordで入り直せば戻ります。`, act };
}

const WHY: Readonly<Record<Extract<SyncStatus, { state: 'retrying' }>['why'], string>> = {
  offline: 'つながりません。',
  busy: '混んでいます。',
  stalled: 'うまく進みません。',
  store: 'この端末の保存を、読み書きできません。',
};

/** つないである。 */
function running({ status: { sync }, trying, stopped, now }: SyncSeen, { unsent, syncedAt, over, rejected, heavy }: Kept): SyncSays {
  const left = unsent > 0 ? `あと${unsent}件。` : null;
  if (sync.state === 'paused') return { says: '計測のあいだ、同期を止めています', more: left, act: null };
  // つないであるのに、この画面の回す仕掛けが終わっている（順番を決める仕掛けを使えない）。
  if (sync.state === 'stopped') return { says: unsent > 0 ? ONLY_HERE : NOT_NOW, more: line('この画面では、同期が止まっています。', left), act: RELOAD };
  if (sync.state === 'retrying') {
    const at = sync.at - now < 60_000 ? 'まもなく' : `${timeWord(sync.at, now)}ごろ`;
    return {
      // 端末の保存も読み書きできていなければ、保存済みとは言えない。
      says: unsent > 0 && sync.why !== 'store' ? ONLY_HERE : NOT_NOW,
      more: trying ? line('もう一度、試しています。', left) : line(sync.why === 'busy' && stopped ? 'メンテナンス中です。' : WHY[sync.why], left, `${at}、もう一度試します。`),
      act: RETRY,
    };
  }
  if (sync.state === 'blocked' && sync.why !== 'quota') {
    if (sync.why === 'unreadable' || sync.why === 'reload') return { says: 'この画面が古いので、同期できません', more: SAFE, act: RELOAD };
    if (sync.why === 'sync-held') return { says: '運営が、同期を止めています', more: SAFE, act: RETRY };
    return { says: NOT_NOW, more: trying ? 'もう一度、試しています。' : line(sync.why === 'signed-out' && 'ログインを確かめられませんでした。', SAFE), act: RETRY };
  }
  // ほかのタブが回しているあいだも、入らなかった物・受け取られなかった物は、端末の保存から分かる。
  if (sync.state === 'blocked' || over.length > 0) {
    return {
      says: 'サーバーの写しが、いっぱいです',
      more: line(over.length > 0 && `入らなかったもの：${countWords(over)}。`, heavy.length > 0 && `場所を取っているもの：${countWords(heavy)}。`, '使わないものを消すと、送れます。'),
      act: null,
    };
  }
  if (rejected.length > 0) {
    const rest = unsent - rejected.reduce((sum, { count }) => sum + count, 0);
    return { says: '送れなかったものがあります', more: `${countWords(rejected)}。この端末には残っています。${rest > 0 ? `ほかに、あと${rest}件。` : 'ほかは、同期しています。'}`, act: null };
  }
  if (sync.state === 'standby' && unsent > 0) return { says: ONLY_HERE, more: left, act: null };
  return { says: '同期しています', more: left ?? (syncedAt === null ? null : `最後に同期：${timeWord(syncedAt, now)}`), act: null };
}
