import type { RunnerName } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import type { SyncStatus } from '../../sync/runner.ts';
import type { Seen } from '../../sync/device-sync.ts';
import { type Kept, type SyncSays, syncSays, type SyncSeen } from './sync-says.ts';

const at = (hour: number, minute = 0, day = 27) => new Date(2026, 11, day, hour, minute).getTime();
const NOW = at(8, 12);
const KEPT: Kept = { unsent: 0, syncedAt: at(8, 5), over: [], rejected: [], heavy: [] };
const SESSION = { id: 'a1', name: { ja: 'かなで', romaji: 'Kanade' } as RunnerName, withdrawing: null, suspended: false };
type Change = { sync?: SyncStatus; link?: 'none' | 'on' | 'off' | 'cut'; account?: string; kept?: Partial<Kept> | null; listed?: Partial<Seen> } & Partial<Omit<SyncSeen, 'kept' | 'status' | 'listed'>>;
/** 画面に出る字：1行め／補足／操作。 */
function said({ sync = { state: 'stopped' }, link = 'on', account = 'a1', kept = {}, listed, ...more }: Change): string[] {
  const got: SyncSays = syncSays({
    session: SESSION,
    status: { link, account: link === 'none' ? null : account, sync },
    trying: false,
    kept: kept && { ...KEPT, ...kept },
    listed: { devices: null, full: false, erasing: null, ...listed },
    stopped: false,
    device: 'pc',
    now: NOW,
    ...more,
  });
  return [got.says, got.more ?? '', got.act ? `[${got.act.label}] ${got.act.does}` : ''];
}
const SAFE = 'データは、この端末に残っています。';
const NOT_NOW = 'いま、同期できていません';
const ONLY_HERE = 'この端末には保存済み。ほかの端末には、まだです';
const RETRY = '[もう一度試す] retry';

describe('つないでいない端末', () => {
  const WHERE = 'つなぐと、「かなで」（Kanade）のアカウントに写しが残り、ほかの端末でも使えます。なくしても、同じDiscordで入り直せば戻ります。';
  it.each<[string, Change, string[]]>([
    ['PC', { link: 'none' }, ['このPCのデータは、このPCだけにあります', WHERE, '[バックアップする] connect']],
    ['スマホ', { link: 'none', device: 'phone' }, ['このスマホのデータは、このスマホだけにあります', WHERE, '[このスマホをつなぐ] connect']],
    ['タブレット', { link: 'none', device: 'tablet' }, ['このタブレットのデータは、このタブレットだけにあります', WHERE, '[このタブレットをつなぐ] connect']],
    [
      '種類が分からない・名前をまだ聞けていない',
      { link: 'none', device: null, session: { ...SESSION, name: null } },
      ['この端末のデータは、この端末だけにあります', WHERE.replace('「かなで」（Kanade）のアカウント', 'いまログインしているアカウント'), '[この端末をつなぐ] connect'],
    ],
    ['台数がいっぱい', { link: 'none', listed: { full: true } }, ['つないでいる端末が、いっぱいです', '「ほかの端末」で、使っていないものを外すと、つなげます。', '[バックアップする] connect']],
    ['自分で外した', { link: 'off' }, ['このPCは、外してあります', `${SAFE}いまからの変更は、ほかの端末に届きません。`, '[もう一度つなぐ] connect']],
    ['外された', { link: 'cut' }, ['このPCは、同期から外れています', SAFE, '[つなぎ直す] connect']],
    [
      '外された（つないだ端末が、1台も無い）',
      { link: 'cut', listed: { devices: [], erasing: false } },
      ['このPCは、同期から外れています', `${SAFE}いくつもの端末で使っていたときは、最後に使った端末から先に、つないでください。`, '[つなぎ直す] connect'],
    ],
    ['写しを消す予約', { link: 'cut', listed: { erasing: { dueAt: at(9, 0, 30) } } }, ['サーバーの写しを消す予約があります', `12月30日（水）に消える予定です。${SAFE}`, '[取り消して、つなぐ] keep']],
    ['写しを消す予約（日を読めない）', { link: 'none', listed: { full: true, erasing: { dueAt: null } } }, ['サーバーの写しを消す予約があります', SAFE, '[取り消して、つなぐ] keep']],
  ])('%s', (_what, change, words) => expect(said(change)).toEqual(words));
});

describe('つないだ端末', () => {
  const blocked = (why: Extract<SyncStatus, { state: 'blocked' }>['why']): SyncStatus => ({ state: 'blocked', why });
  const retrying = (why: Extract<SyncStatus, { state: 'retrying' }>['why'], when = NOW + 5000): SyncStatus => ({ state: 'retrying', why, at: when });
  const READY: SyncStatus = { state: 'ready', syncedAt: null };
  it.each<[string, Change, string[]]>([
    ['済んでいる', { sync: READY }, ['同期しています', '最後に同期：8:05', '']],
    ['前の日に済んだ', { sync: READY, kept: { syncedAt: at(23, 5, 26) } }, ['同期しています', '最後に同期：12月26日 23:05', '']],
    ['まだ済んだことが無い', { sync: { state: 'syncing' }, kept: { syncedAt: null } }, ['同期しています', '', '']],
    ['送っている途中', { sync: { state: 'syncing' }, kept: { unsent: 3 } }, ['同期しています', 'あと3件。', '']],
    ['ほかのタブが回している', { sync: { state: 'standby' } }, ['同期しています', '最後に同期：8:05', '']],
    ['ほかのタブが回していて、届いていない物がある', { sync: { state: 'standby' }, kept: { unsent: 2 } }, [ONLY_HERE, 'あと2件。', '']],
    ['計測中', { sync: { state: 'paused' }, kept: { unsent: 1 } }, ['計測のあいだ、同期を止めています', 'あと1件。', '']],
    ['圏外', { sync: retrying('offline'), kept: { unsent: 3 } }, [ONLY_HERE, 'つながりません。あと3件。まもなく、もう一度試します。', RETRY]],
    ['圏外（届いていない物は無い）', { sync: retrying('offline', at(8, 20)) }, [NOT_NOW, 'つながりません。8:20ごろ、もう一度試します。', RETRY]],
    ['混んでいる', { sync: retrying('busy', at(9, 0, 28)) }, [NOT_NOW, '混んでいます。12月28日 9:00ごろ、もう一度試します。', RETRY]],
    ['止めている', { sync: retrying('busy'), stopped: true }, [NOT_NOW, 'メンテナンス中です。まもなく、もう一度試します。', RETRY]],
    ['止めていて、圏外', { sync: retrying('offline'), stopped: true }, [NOT_NOW, 'つながりません。まもなく、もう一度試します。', RETRY]],
    ['進まない', { sync: retrying('stalled') }, [NOT_NOW, 'うまく進みません。まもなく、もう一度試します。', RETRY]],
    ['端末の保存を読み書きできない（保存済みとは言わない）', { sync: retrying('store'), kept: { unsent: 3 } }, [NOT_NOW, 'この端末の保存を、読み書きできません。あと3件。まもなく、もう一度試します。', RETRY]],
    ['試し直している', { sync: retrying('offline'), trying: true, kept: { unsent: 3 } }, [ONLY_HERE, 'もう一度、試しています。あと3件。', RETRY]],
    [
      'いっぱい',
      { sync: blocked('quota'), kept: { unsent: 3, over: [{ kind: 'route', count: 2 }, { kind: 'run', count: 1 }], heavy: [{ kind: 'artifactScan', count: 900 }, { kind: 'run', count: 40 }, { kind: 'route', count: 12 }, { kind: 'wishPool', count: 1 }] } },
      ['サーバーの写しが、いっぱいです', '入らなかったもの：ルート 2件・実走の記録 1件。場所を取っているもの：聖遺物の読み取り 900件・実走の記録 40件・ルート 12件 ほか。使わないものを消すと、送れます。', ''],
    ],
    ['いっぱい（ほかのタブが回している）', { sync: { state: 'standby' }, kept: { unsent: 1, over: [{ kind: 'route', count: 1 }] } }, ['サーバーの写しが、いっぱいです', '入らなかったもの：ルート 1件。使わないものを消すと、送れます。', '']],
    ['受け取られなかった物', { sync: READY, kept: { unsent: 1, rejected: [{ kind: 'route', count: 1 }] } }, ['送れなかったものがあります', 'ルート 1件。この端末には残っています。ほかは、同期しています。', '']],
    ['受け取られなかった物のほかにも、届いていない物がある', { sync: { state: 'standby' }, kept: { unsent: 6, rejected: [{ kind: 'route', count: 2 }, { kind: 'run', count: 1 }] } }, ['送れなかったものがあります', 'ルート 2件・実走の記録 1件。この端末には残っています。ほかに、あと3件。', '']],
    ['この画面だけ、止まっている', {}, [NOT_NOW, 'この画面では、同期が止まっています。', '[読み込み直す] reload']],
    ['この画面だけ、止まっていて、届いていない物がある', { kept: { unsent: 2 } }, [ONLY_HERE, 'この画面では、同期が止まっています。あと2件。', '[読み込み直す] reload']],
    ['画面が古い（中身を読めない）', { sync: blocked('unreadable') }, ['この画面が古いので、同期できません', SAFE, '[読み込み直す] reload']],
    ['画面が古い', { sync: blocked('reload') }, ['この画面が古いので、同期できません', SAFE, '[読み込み直す] reload']],
    ['ログインが切れた', { sync: blocked('signed-out') }, [NOT_NOW, `ログインを確かめられませんでした。${SAFE}`, RETRY]],
    ['入室の許可が無い', { sync: blocked('not-admitted') }, [NOT_NOW, SAFE, RETRY]],
    ['止められていたが、いまは止められていない', { sync: blocked('suspended') }, [NOT_NOW, SAFE, RETRY]],
    ['止まったあと、試し直している', { sync: blocked('withdrawing'), trying: true }, [NOT_NOW, 'もう一度、試しています。', RETRY]],
    ['運営が、同期だけを止めている', { sync: blocked('sync-held') }, ['運営が、同期を止めています', SAFE, RETRY]],
  ])('%s', (_what, change, words) => expect(said(change)).toEqual(words));
});

describe('アカウントと、保存のこと（つなぎの様子より先に言う）', () => {
  it.each<[string, Change, string[]]>([
    ['別のアカウントの物', { account: 'b2' }, ['このPCのデータは、前につないだ別のアカウントのものです', 'そのアカウントで入り直すと、続きから同期します。いまのアカウントで同期するには、先に、このPCのデータを消します。', '[このPCのデータを消す] erase']],
    ['別のアカウントの物（外してある）', { link: 'off', account: 'b2', device: 'phone' }, ['このスマホのデータは、前につないだ別のアカウントのものです', 'そのアカウントで入り直すと、続きから同期します。いまのアカウントで同期するには、先に、このスマホのデータを消します。', '[このスマホのデータを消す] erase']],
    ['退会の予約', { session: { ...SESSION, withdrawing: { dueAt: at(9, 0, 30) } } }, ['退会の手続き中なので、同期していません', SAFE, '']],
    ['利用を止められている', { link: 'none', session: { ...SESSION, suspended: true } }, ['このアカウントでは、同期を使えません', SAFE, '']],
    ['端末の保存が使えない', { kept: null }, ['端末の保存を使えないので、同期できません', '', '']],
  ])('%s', (_what, change, words) => expect(said(change)).toEqual(words));
});
