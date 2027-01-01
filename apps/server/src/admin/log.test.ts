import { ADMIN_ACTIONS } from '@eliterundb/api-contract';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { NEW_CHARACTER } from '../catalog/fake-source.ts';
import { createAccount } from '../login/accounts.ts';
import type { Admin, AdminLogin } from '../login/admin.ts';
import { checkedAdmin } from '../login/fake-admin.ts';
import { startSession } from '../login/session.ts';
import { takeBackup } from '../recovery/backups.ts';
import { setDailyLimit } from '../records/daily.ts';
import { approve, bareLike, contentLike, nameLike, runnerPerson, sent } from '../records/fake-records.ts';
import { fakeSrc, runLike } from '../records/fake-src.ts';
import { amendRequest, declineRequest, eraseRecord, fixRecord, hideRecord, showRecord } from '../records/moderate.ts';
import { eraseSeat, placeRecord } from '../records/place.ts';
import { hideRecordsOf, renameRunner } from '../records/runners.ts';
import { linkRunner, partRunner } from '../records/src-link.ts';
import { lookAtNext, takeNext } from '../records/src-place.ts';
import type { CutBindings } from '../recovery/cuts.ts';
import { reapplyCuts } from '../recovery/reapply.ts';
import { restoreBackup } from '../recovery/restore.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { grant, invite, refuse, revoke, uninvite } from './admission.ts';
import { approveFound, declineFound, setCost, withdrawEntry } from './catalog.ts';
import { decideKinds, reviewKinds } from './enemyKinds.ts';
import { eraseCopyOf, holdSyncOf, keepCopyOf, releaseSyncOf, rewindCopyOf, unlinkDeviceOf } from './copies.ts';
import { forgetNumbers, LIST_MAX, listLog, LOG_NUMBER_KEEP_MS } from './log.ts';
import { lift, signOut, suspend } from './measures.ts';
import { attachNumber, detachNumber } from './numbers.ts';
import { resumeSite, setNotice, stopSite } from './site.ts';
import { cancelWithdrawalOf } from './withdrawals.ts';

// 管理者の操作の履歴（DK-0075）。共有のデータは、試験の実行環境の D1（手元の入れ物）。
// 措置の操作（止める・外す・ログインを切る）が入れる行は、measures.test.ts でも見る。
// 利用者ごとの入れ物を相手にした操作（DK-0080）が入れる行は、copies.test.ts でも見る（入れ物は、試験の実行環境の、本物の Durable Object）。

const db: SharedDb = env.DB;
/** 切ったもの・消したものの記録（DK-0083。中身は、recovery/ の試験が見る）。 */
const CUTS: CutBindings = { CUTS: env.CUTS };
const BY = { account: 'acc-admin' } as Admin;
const NOW = 1_800_000_000_000;
const EPOCH = '2026-01-01';
const ONE = { discordId: '800000000000000001', name: 'runner.one' };
const TWO = { discordId: '800000000000000002', name: 'Nelly#1337' };
/** D1 を、何度も読み書きする試験の、待ち時間の上限。 */
const D1_HEAVY_MS = 30_000;

type LogRow = { at: number; actor: string; action: string; account_id: string | null; discord_id: string | null; ends_at: number | null };
const logged = async () => (await db.prepare(`SELECT at, actor, action, account_id, discord_id, ends_at FROM admin_log ORDER BY id`).all<LogRow>()).results;
const row = (at: number, action: string, target: { account?: string; discord?: string }): LogRow => ({ at, actor: 'acc-admin', action, account_id: target.account ?? null, discord_id: target.discord ?? null, ends_at: null });

beforeAll(async () => {
  await migrate(db);
});

beforeEach(async () => {
  await db.prepare(`DELETE FROM accounts`).run();
  await db.prepare(`DELETE FROM invitations`).run();
  await db.prepare(`DELETE FROM suspensions`).run();
  await db.prepare(`DELETE FROM admin_log`).run();
});

test('履歴に残す操作の名前は、45（足したら、ここで見える。前からある名前は、変えない）', () => {
  expect(ADMIN_ACTIONS).toStrictEqual(['grant', 'refuse', 'revoke', 'invite', 'uninvite', 'suspend', 'lift', 'sign-out', 'device-unlink', 'copy-erase', 'copy-keep', 'sync-hold', 'sync-release', 'withdrawal-cancel', 'recovery-apply', 'recovery-restore', 'copy-restore', 'catalog-approve', 'catalog-decline', 'catalog-withdraw', 'catalog-cost', 'map-kinds', 'record-approve', 'record-decline', 'record-amend', 'record-fix', 'record-hide', 'record-show', 'record-erase', 'runner-hide', 'runner-rename', 'post-limit-on', 'post-limit-off', 'record-place', 'seat-erase', 'number-detach', 'number-attach', 'site-stop', 'site-resume', 'notice-set', 'notice-clear', 'src-place', 'src-seen', 'runner-link', 'runner-part']);
});

describe('入室の操作（DK-0073）が、履歴に入れる行', () => {
  test('通す：申請のある人を通したときに、1行（相手は、アカウントの番号）。申請の無い人・2回め・無い番号では、入らない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const open = await createAccount(db, 'open', TWO, false, NOW);
    for (const id of [open, 'acc-none']) expect(await grant(CUTS, db, BY, id, NOW + 1), id).toBe(false);
    expect(await logged()).toStrictEqual([]);
    expect(await grant(CUTS, db, BY, one, NOW + 2)).toBe(true);
    expect(await grant(CUTS, db, BY, one, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 2, 'grant', { account: one })]);
  });

  test('通す：同時に、いくつ来ても、履歴は、1行', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const got = await Promise.all(Array.from({ length: 5 }, (_, i) => grant(CUTS, db, BY, one, NOW + 1 + i)));
    expect(got.filter(Boolean)).toHaveLength(1);
    expect(await logged()).toHaveLength(1);
  });

  test('断る：申請を消したときに、1行。申請の無い人・2回めでは、入らない', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    expect(await refuse(db, BY, 'acc-none', NOW + 1)).toBe(false);
    expect(await refuse(db, BY, one, NOW + 2)).toBe(true);
    expect(await refuse(db, BY, one, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 2, 'refuse', { account: one })]);
  });

  test('取り消す：入室の欄を消したときに、1行。入室の前の人・2回め・無い番号では、入らない', async () => {
    const one = await createAccount(db, 'token', ONE, true, NOW);
    const pending = await createAccount(db, 'approval', TWO, true, NOW);
    for (const id of [pending, 'acc-none']) expect(await revoke(CUTS, db, BY, id, NOW + 1), id).toBe(false);
    expect(await revoke(CUTS, db, BY, one, NOW + 2)).toBe(true);
    expect(await revoke(CUTS, db, BY, one, NOW + 3)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 2, 'revoke', { account: one })]);
  });

  test('控えを入れる・消す：変わったときに、1行ずつ（相手は、Discord の番号）。前からある番号を入れる・無い番号を消す、では、入らない', async () => {
    expect(await uninvite(db, BY, ONE.discordId, NOW)).toBe(false);
    expect(await invite(db, BY, ONE.discordId, NOW + 1)).toBe(true);
    expect(await invite(db, BY, ONE.discordId, NOW + 2)).toBe(false);
    expect(await invite(db, BY, TWO.discordId, NOW + 3)).toBe(true);
    expect(await uninvite(db, BY, ONE.discordId, NOW + 4)).toBe(true);
    expect(await uninvite(db, BY, ONE.discordId, NOW + 5)).toBe(false);
    expect(await logged()).toStrictEqual([row(NOW + 1, 'invite', { discord: ONE.discordId }), row(NOW + 3, 'invite', { discord: TWO.discordId }), row(NOW + 4, 'uninvite', { discord: ONE.discordId })]);
  });

  test('だれが、は、渡された管理者の、アカウントの番号', async () => {
    await invite(db, { account: 'acc-another' } as Admin, ONE.discordId, NOW);
    expect((await logged()).map((one) => one.actor)).toStrictEqual(['acc-another']);
  });

  test('履歴に、名前は、入らない（申請のときのユーザー名を、写さない）。相手のアカウントを消しても、行は、残る', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    await grant(CUTS, db, BY, one, NOW + 1);
    await revoke(CUTS, db, BY, one, NOW + 2);
    await db.prepare(`DELETE FROM accounts`).run();
    const all = (await db.prepare(`SELECT * FROM admin_log ORDER BY id`).all()).results;
    expect(all).toHaveLength(2);
    expect(JSON.stringify(all)).not.toContain('runner');
    expect(Object.keys(all[0] ?? {}).sort()).toStrictEqual(['account_id', 'action', 'actor', 'at', 'discord_id', 'ends_at', 'id', 'subject']);
  });
});

describe('履歴を読む（listLog）', () => {
  test('新しい順に、行の番号・時刻・だれが・何を・相手・期限。変える操作の、どれもが、決めた名前で入る', async () => {
    expect(await listLog(db, BY)).toStrictEqual({ entries: [], more: false });
    const one = await createAccount(db, 'approval', ONE, true, NOW);
    const two = await createAccount(db, 'approval', TWO, true, NOW);
    await startSession(db, one, EPOCH, NOW);
    await invite(db, BY, ONE.discordId, NOW + 1);
    await uninvite(db, BY, ONE.discordId, NOW + 2);
    await refuse(db, BY, two, NOW + 3);
    await grant(CUTS, db, BY, one, NOW + 4);
    await revoke(CUTS, db, BY, one, NOW + 5);
    await suspend(CUTS, db, BY, TWO.discordId, NOW + 9000, NOW + 6);
    await lift(CUTS, db, BY, TWO.discordId, NOW + 7);
    await signOut(db, BY, one, NOW + 8);
    // 利用者ごとの入れ物を相手にした操作は、入口が作った管理者の値そのものだけを受ける（名乗らせた値は、入れ物への道が、止める）。
    await db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-admin', '800000000000000009', ?, NULL)`).bind(NOW).run();
    const checked = await checkedAdmin(db, { account: 'acc-admin', discordId: '800000000000000009', epoch: EPOCH, now: NOW });
    await unlinkDeviceOf(env, db, checked, one, 'device-1', NOW + 9);
    await eraseCopyOf(env, db, checked, one, NOW + 10);
    await keepCopyOf(env, db, checked, one, NOW + 11);
    await holdSyncOf(env, db, checked, one, NOW + 12);
    await releaseSyncOf(env, db, checked, one, NOW + 13);
    await db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?, ?, ?, NULL)`).bind(one, NOW, NOW + 9000).run();
    await cancelWithdrawalOf(CUTS, db, BY, one, NOW + 14);
    // 記録の当て直し（DK-0083）。相手の欄は、どれも空。写しから戻したときも。
    const halted = { DB: db, ...CUTS, BACKUPS: env.BACKUPS, HALT: 'site' };
    expect(await reapplyCuts(halted, BY, false, NOW + 15)).toMatchObject({ records: expect.any(Number) });
    // 写しから戻した（DK-0091）。写しに無い、写したあとの行は、無くなる。
    await takeBackup(halted, BY, NOW + 16);
    expect(await restoreBackup(halted, BY, { takenAt: NOW + 16, anyway: false }, NOW + 17)).toMatchObject({ at: NOW + 18 });
    // 相手の写しを、前の時点に戻した（DK-0094）。手元の実行環境では、入れ物で落ちて、行だけが残る。
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await expect((async () => rewindCopyOf(env, db, checked, one, { to: NOW + 18 }, NOW + 19))()).rejects.toThrow('failed');
    // ゲームの表の操作（DK-0101）。相手は、人でなく、表のもの。
    await db.prepare(`DELETE FROM catalog_entries`).run();
    await db.prepare(`INSERT INTO catalog_entries (kind, key, found, found_at) VALUES ('character', '10000999', ?, ?)`).bind(JSON.stringify(NEW_CHARACTER), NOW).run();
    const character = { kind: 'character', key: '10000999' } as const;
    await declineFound(db, BY, character, NOW, NOW + 20);
    await approveFound(db, BY, character, NOW, 'limited5', NOW + 21);
    await setCost(db, BY, character, 'standard5', NOW + 22);
    await withdrawEntry(db, BY, character, NOW + 23);
    // 地図の敵の種類の分類（DK-0116）。相手は、決めた中身の行の番号。
    await db.prepare(`DELETE FROM enemy_kind_sets`).run();
    const { stamp, items } = await reviewKinds(db, BY);
    expect(await decideKinds(db, BY, stamp, Object.fromEntries(items.map(({ id, proposed }) => [id, proposed])), NOW + 24)).toBe(true);
    // 公開する記録と申請（DK-0135）。相手は、出した人と、番号。
    const runner = await runnerPerson(db, 'acc-runner', '800000000000000003', 'Runner');
    const [refused, id] = [await sent(db, runner, contentLike({ video: 'video000001' })), await sent(db, runner)];
    await declineRequest(db, BY, { id: refused, revision: 1 }, 'video', NOW + 25);
    await amendRequest(db, BY, { id, revision: 1 }, contentLike({ gameVersion: '6.3' }).content, NOW + 26);
    await approve(db, id, 2, NOW + 27);
    await fixRecord(CUTS, db, BY, { id, revision: 1 }, contentLike({ gameVersion: '6.4' }).content, NOW + 28);
    await hideRecord(CUTS, db, BY, id, NOW + 29);
    await showRecord(CUTS, db, BY, { id, revision: 2 }, NOW + 30);
    // 走者と、投稿の制限（DK-0146〜DK-0148）。走者の相手は、その人のアカウントと、走者の番号。
    const who = (await db.prepare(`SELECT id FROM runners`).first<{ id: string }>())?.id ?? '';
    expect(await hideRecordsOf(CUTS, db, BY, who, NOW + 31)).toStrictEqual({ hidden: 1 });
    expect(await renameRunner(CUTS, db, BY, { id: who, seen: nameLike('Runner'), name: nameLike('Fixed') }, NOW + 32)).toHaveProperty('renamed');
    await setDailyLimit(db, BY, true, NOW + 33);
    await setDailyLimit(db, BY, false, NOW + 34);
    await eraseRecord(CUTS, db, BY, id, NOW + 35);
    // 代わりに置いた記録と、消した席（DK-0153・DK-0154）。相手は、出した人と、記録の番号・席のアカウント。
    const seat = '800000000000000004';
    await db.prepare(`INSERT INTO invitations (discord_id, invited_at) VALUES (?, ?)`).bind(seat, NOW).run();
    const done = await placeRecord(db, BY, { discordId: seat, name: nameLike('Seat'), content: bareLike().content }, NOW + 36);
    if (!('placed' in done)) throw new Error(done.refused);
    await db.prepare(`DELETE FROM records`).run();
    expect(await eraseSeat(CUTS, db, BY, done.placed.accountId, NOW + 37)).toStrictEqual({ erased: true });
    // 番号の付け替え（DK-0155）。相手は、アカウントと、外した番号・付けた番号。
    expect(await detachNumber(CUTS, db, BY, { accountId: 'acc-runner', discordId: '800000000000000003' }, NOW + 38)).toHaveProperty('detached');
    expect(await attachNumber(db, BY, { accountId: 'acc-runner', discordId: '800000000000000005' }, NOW + 39)).toHaveProperty('attached');
    // サイトの停止と、知らせ（DK-0159・DK-0160）。相手は、止めた物の名前・知らせの種類（文は、入れない）。
    await stopSite(CUTS, db, BY, 'records', NOW + 40);
    expect(await resumeSite(CUTS, db, BY, 'records', NOW + 41)).toStrictEqual({ resumed: true });
    await setNotice(db, BY, 'accident', 'the sync is slow', NOW + 42);
    await setNotice(db, BY, 'accident', null, NOW + 43);
    const site = fakeSrc([runLike(1, NOW - 9_000_000)]);
    const looked = await lookAtNext(CUTS, db, BY, site.get, NOW + 44);
    const [run] = 'runs' in looked ? looked.runs : [];
    expect(await takeNext(CUTS, db, BY, site.get, { stamp: 'stamp' in looked ? looked.stamp : '', place: [run?.id ?? ''] }, NOW + 44)).toMatchObject({ placed: [{ id: run?.id }], left: [] });
    // speedrun.com の走者を、結び付けた・外した（DK-0166）。相手は、結び付いた先のアカウントと、走者の番号。
    const outside = run !== undefined && 'record' in run.read ? run.read.runner : '';
    expect(await linkRunner(CUTS, db, BY, { id: outside, to: { accountId: 'acc-runner' }, name: null }, NOW + 45)).toHaveProperty('linked');
    expect(await partRunner(CUTS, db, BY, { id: outside, accountId: 'acc-runner' }, NOW + 46)).toHaveProperty('parted');
    const listed = await listLog(db, BY);
    expect([listed.entries.length, listed.more]).toStrictEqual([45, false]);
    expect(listed.entries.map((entry) => entry.id)).toStrictEqual(listed.entries.map((entry) => entry.id).sort((a, b) => b - a));
    expect(listed.entries.map(({ id: _id, ...rest }) => rest)).toStrictEqual([
      { at: NOW + 46, actor: 'acc-admin', action: 'runner-part', accountId: 'acc-runner', discordId: null, endsAt: null, subject: `runner:${outside}` },
      { at: NOW + 45, actor: 'acc-admin', action: 'runner-link', accountId: 'acc-runner', discordId: null, endsAt: null, subject: `runner:${outside}` },
      { at: NOW + 44, actor: 'acc-admin', action: 'src-seen', accountId: null, discordId: null, endsAt: null, subject: `src:${NOW - 9_000_000}` },
      { at: NOW + 44, actor: 'acc-admin', action: 'src-place', accountId: null, discordId: null, endsAt: null, subject: `record:${run !== undefined && 'record' in run.read ? run.read.record : ''}` },
      { at: NOW + 43, actor: 'acc-admin', action: 'notice-clear', accountId: null, discordId: null, endsAt: null, subject: 'accident' },
      { at: NOW + 42, actor: 'acc-admin', action: 'notice-set', accountId: null, discordId: null, endsAt: null, subject: 'accident' },
      { at: NOW + 41, actor: 'acc-admin', action: 'site-resume', accountId: null, discordId: null, endsAt: null, subject: 'records' },
      { at: NOW + 40, actor: 'acc-admin', action: 'site-stop', accountId: null, discordId: null, endsAt: null, subject: 'records' },
      { at: NOW + 39, actor: 'acc-admin', action: 'number-attach', accountId: 'acc-runner', discordId: '800000000000000005', endsAt: null, subject: null },
      { at: NOW + 38, actor: 'acc-admin', action: 'number-detach', accountId: 'acc-runner', discordId: '800000000000000003', endsAt: null, subject: null },
      { at: NOW + 37, actor: 'acc-admin', action: 'seat-erase', accountId: done.placed.accountId, discordId: null, endsAt: null, subject: null },
      { at: NOW + 36, actor: 'acc-admin', action: 'record-place', accountId: done.placed.accountId, discordId: null, endsAt: null, subject: `record:${done.placed.id}` },
      { at: NOW + 35, actor: 'acc-admin', action: 'record-erase', accountId: 'acc-runner', discordId: null, endsAt: null, subject: `record:${id}` },
      ...['post-limit-off', 'post-limit-on'].map((action, i) => ({ at: NOW + 34 - i, actor: 'acc-admin', action, accountId: null, discordId: null, endsAt: null, subject: null })),
      ...['runner-rename', 'runner-hide'].map((action, i) => ({ at: NOW + 32 - i, actor: 'acc-admin', action, accountId: 'acc-runner', discordId: null, endsAt: null, subject: `runner:${who}` })),
      ...['record-show', 'record-hide', 'record-fix', 'record-approve', 'record-amend'].map((action, i) => ({ at: NOW + 30 - i, actor: 'acc-admin', action, accountId: 'acc-runner', discordId: null, endsAt: null, subject: `record:${id}` })),
      { at: NOW + 25, actor: 'acc-admin', action: 'record-decline', accountId: 'acc-runner', discordId: null, endsAt: null, subject: `record:${refused}` },
      { at: NOW + 24, actor: 'acc-admin', action: 'map-kinds', accountId: null, discordId: null, endsAt: null, subject: '1' },
      { at: NOW + 23, actor: 'acc-admin', action: 'catalog-withdraw', accountId: null, discordId: null, endsAt: null, subject: 'character:10000999' },
      { at: NOW + 22, actor: 'acc-admin', action: 'catalog-cost', accountId: null, discordId: null, endsAt: null, subject: 'character:10000999:standard5' },
      { at: NOW + 21, actor: 'acc-admin', action: 'catalog-approve', accountId: null, discordId: null, endsAt: null, subject: 'character:10000999:limited5' },
      { at: NOW + 20, actor: 'acc-admin', action: 'catalog-decline', accountId: null, discordId: null, endsAt: null, subject: 'character:10000999' },
      { at: NOW + 19, actor: 'acc-admin', action: 'copy-restore', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 18, actor: 'acc-admin', action: 'recovery-restore', accountId: null, discordId: null, endsAt: null, subject: null },
      { at: NOW + 15, actor: 'acc-admin', action: 'recovery-apply', accountId: null, discordId: null, endsAt: null, subject: null },
      { at: NOW + 14, actor: 'acc-admin', action: 'withdrawal-cancel', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 13, actor: 'acc-admin', action: 'sync-release', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 12, actor: 'acc-admin', action: 'sync-hold', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 11, actor: 'acc-admin', action: 'copy-keep', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 10, actor: 'acc-admin', action: 'copy-erase', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 9, actor: 'acc-admin', action: 'device-unlink', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 8, actor: 'acc-admin', action: 'sign-out', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 7, actor: 'acc-admin', action: 'lift', accountId: null, discordId: TWO.discordId, endsAt: null, subject: null },
      { at: NOW + 6, actor: 'acc-admin', action: 'suspend', accountId: null, discordId: TWO.discordId, endsAt: NOW + 9000, subject: null },
      { at: NOW + 5, actor: 'acc-admin', action: 'revoke', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 4, actor: 'acc-admin', action: 'grant', accountId: one, discordId: null, endsAt: null, subject: null },
      { at: NOW + 3, actor: 'acc-admin', action: 'refuse', accountId: two, discordId: null, endsAt: null, subject: null },
      { at: NOW + 2, actor: 'acc-admin', action: 'uninvite', accountId: null, discordId: ONE.discordId, endsAt: null, subject: null },
      { at: NOW + 1, actor: 'acc-admin', action: 'invite', accountId: null, discordId: ONE.discordId, endsAt: null, subject: null },
    ]);
    // 入った名前は、決めた一覧の、全部（どの操作も、入れている・一覧に無い名前を、入れていない）。
    expect([...new Set(listed.entries.map((entry) => entry.action))].sort()).toStrictEqual([...ADMIN_ACTIONS].sort());
  });

  test('新しい順は、入れた順（行の番号）で決める。時刻が、戻っていても・同じでも、あとに入れた行が、先に出る', async () => {
    await invite(db, BY, ONE.discordId, NOW + 5);
    await invite(db, BY, TWO.discordId, NOW);
    await uninvite(db, BY, ONE.discordId, NOW);
    expect((await listLog(db, BY)).entries.map(({ at, action, discordId }) => ({ at, action, discordId }))).toStrictEqual([
      { at: NOW, action: 'uninvite', discordId: ONE.discordId },
      { at: NOW, action: 'invite', discordId: TWO.discordId },
      { at: NOW + 5, action: 'invite', discordId: ONE.discordId },
    ]);
  });

  test('読んでも、何も変わらない（行を足さない・消さない）', async () => {
    await invite(db, BY, ONE.discordId, NOW);
    const before = await logged();
    await listLog(db, BY);
    await listLog(db, BY);
    expect(await logged()).toStrictEqual(before);
  });

  /** 行を、まとめて足す。 */
  const fill = (count: number, at = NOW) => db.batch(Array.from({ length: count }, (_, i) => db.prepare(`INSERT INTO admin_log (at, actor, action, subject) VALUES (?, 'acc-admin', 'notice-set', 'accident')`).bind(at + i)));
  const ids = async () => (await db.prepare(`SELECT id FROM admin_log ORDER BY id DESC`).all<{ id: number }>()).results.map(({ id }) => id);

  test.each([
    [LIST_MAX, [LIST_MAX]],
    [LIST_MAX + 1, [LIST_MAX, 1]],
    [LIST_MAX * 2 + 1, [LIST_MAX, LIST_MAX, 1]],
  ])(
    `%i 件を、新しいほうから ${LIST_MAX} 件ずつ読むと、%j 件。抜けも、重なりも無い`,
    async (count, pages) => {
      await fill(count);
      const read: number[] = [];
      for (const [page, size] of pages.entries()) {
        const { entries, more } = await listLog(db, BY, read.at(-1));
        expect([entries.length, more]).toStrictEqual([size, page < pages.length - 1]);
        read.push(...entries.map(({ id }) => id));
      }
      expect(read).toStrictEqual(await ids());
    },
    D1_HEAVY_MS,
  );

  test('続きを読むあいだに、新しい行が入っても、続きは、替わらない。いちばん古い行より前は、空', async () => {
    await fill(LIST_MAX + 2);
    const before = await ids();
    const first = await listLog(db, BY);
    await fill(5, NOW + 9000);
    const then = await listLog(db, BY, first.entries.at(-1)?.id);
    expect([...first.entries, ...then.entries].map(({ id }) => id)).toStrictEqual(before);
    expect(await listLog(db, BY, before.at(-1))).toStrictEqual({ entries: [], more: false });
  });

  test('読む行は、履歴の長さによらず、1枚の分だけ', async () => {
    await fill(LIST_MAX * 3);
    const all = await ids();
    const reads: number[] = [];
    const counting: SharedDb = {
      batch: () => {
        throw new Error('must not be used');
      },
      prepare: (sql) => {
        const statement = db.prepare(sql);
        return { ...statement, bind: (...values: unknown[]) => ({ all: async () => { const got = await (statement.bind(...values) as D1PreparedStatement).all(); reads.push(got.meta.rows_read); return got; } }) } as unknown as ReturnType<SharedDb['prepare']>;
      },
    };
    for (const before of [undefined, all[LIST_MAX - 1], all[LIST_MAX * 2 - 1]]) await listLog(counting, BY, before);
    expect(reads).toStrictEqual([LIST_MAX + 1, LIST_MAX + 1, LIST_MAX]);
  });
});

describe('保存期間の過ぎた行の、Discord の番号の欄を、空にする（forgetNumbers。DK-0082）', () => {
  const KEEP = 1000;

  test('長さが null のあいだは（今の値）、何も空にしない。共有のデータにも、触らない', async () => {
    expect(LOG_NUMBER_KEEP_MS).toBeNull();
    await invite(db, BY, ONE.discordId, 1);
    const before = await logged();
    const untouchable: SharedDb = {
      prepare: () => {
        throw new Error('must not be used');
      },
      batch: () => {
        throw new Error('must not be used');
      },
    };
    await forgetNumbers(untouchable, NOW);
    await forgetNumbers(untouchable, NOW, null);
    expect(await logged()).toStrictEqual(before);
  });

  test('行の時刻から数えて、ちょうど・過ぎた行だけ、番号の欄を空にする。ほかの欄も、行も、残る。番号の無い行は、変わらない。何回行っても、同じ', async () => {
    const one = await createAccount(db, 'approval', ONE, true, NOW - KEEP - 9);
    await grant(CUTS, db, BY, one, NOW - KEEP - 2);
    await suspend(CUTS, db, BY, ONE.discordId, NOW + 9000, NOW - KEEP - 1);
    await invite(db, BY, TWO.discordId, NOW - KEEP);
    await uninvite(db, BY, TWO.discordId, NOW - KEEP + 1);
    const before = await logged();
    expect(before.map((entry) => entry.discord_id)).toStrictEqual([null, ONE.discordId, TWO.discordId, TWO.discordId]);
    await forgetNumbers(db, NOW, KEEP);
    const after = before.map((entry, i) => (i === 1 || i === 2 ? { ...entry, discord_id: null } : entry));
    expect(await logged()).toStrictEqual(after);
    await forgetNumbers(db, NOW, KEEP);
    expect(await logged()).toStrictEqual(after);
    // 履歴の一覧も、読める。止めそのものは、効いたまま。
    expect((await listLog(db, BY)).entries.map((entry) => entry.discordId)).toStrictEqual([TWO.discordId, null, null, null]);
    expect((await db.prepare(`SELECT discord_id FROM suspensions`).all()).results).toStrictEqual([{ discord_id: ONE.discordId }]);
  });
});

test('型：履歴は、パスキーの確かめが効いている管理者（Admin）として、だけ、読める', () => {
  const login = {} as AdminLogin;
  const calls = [
    // @ts-expect-error パスキーの確かめの前の管理者は、渡せない。
    () => listLog(db, login),
    // @ts-expect-error 印の無い値も、渡せない。
    () => listLog(db, { account: 'acc-admin' }),
  ];
  expect(calls).toHaveLength(2);
});
