import { DAY_MS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Admin } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { dailyLimit, setDailyLimit } from './daily.ts';
import { approve, bareLike, breaking, BY, contentLike, everything, forgetRecords, freshKey, NOW, personOf, published, racing, routeLike, runnerPerson, sent } from './fake-records.ts';
import { dropRecord } from './published.ts';
import { cancelRequest, resend, sendFix, sendRecord } from './requests.ts';
import { WAITING_MAX } from './rules.ts';

// 1日1投稿の切り替えと、申請を受ける所の数え方（DK-0148）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
/** 次の日になる時刻（日本時間の朝5時）。`NOW` は、日本時間の 17 時。 */
const NEXT = NOW + 12 * HOUR;
let me: Insider;
let other: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  other = await runnerPerson(db, 'acc-2', '2', 'Bun');
});

const video = (n: number) => `video${String(n).padStart(6, '0')}`;
let videos = 100;
/** 新しい記録の申請（動画は、呼ぶたびに別）。 */
const send = (account = me, now = NOW, what = bareLike({ video: video((videos += 1)) })) => sendRecord(db, account, freshKey(), what, now);
const idOf = (answer: Awaited<ReturnType<typeof send>>): string => {
  if (!('sent' in answer)) throw new Error(answer.refused);
  return answer.sent.id;
};
const switches = async () => (await db.prepare(`SELECT at, actor, action, account_id, subject FROM admin_log WHERE action LIKE 'post-limit-%' ORDER BY id`).all()).results;
const sentOn = async () => (await db.prepare(`SELECT sent_on FROM runners WHERE account_id = 'acc-1'`).first<{ sent_on: string | null }>())?.sent_on;
/** 何も変わらずに、その答えになる。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown, name = ''): Promise<void> {
  const before = await everything(db);
  expect(await work(), name).toStrictEqual(answer);
  expect(await everything(db), name).toBe(before);
}
const TODAY = { refused: 'today' };

describe('切り替え', () => {
  test('はじめは、外してある。効かせると時刻が入り、外すと無くなる。変わったときだけ、履歴に1行（相手は、空）', async () => {
    expect(await dailyLimit(db, BY)).toStrictEqual({ since: null });
    await unchanged(() => setDailyLimit(db, BY, false, NOW), { since: null });
    expect(await setDailyLimit(db, BY, true, NOW + 1)).toStrictEqual({ since: NOW + 1 });
    await unchanged(() => setDailyLimit(db, { account: 'acc-second' } as Admin, true, NOW + 2), { since: NOW + 1 });
    expect(await dailyLimit(db, BY)).toStrictEqual({ since: NOW + 1 });
    expect(await setDailyLimit(db, BY, false, NOW + 3)).toStrictEqual({ since: null });
    expect(await dailyLimit(db, BY)).toStrictEqual({ since: null });
    const line = { actor: 'acc-admin', account_id: null, subject: null };
    expect(await switches()).toStrictEqual([{ at: NOW + 1, action: 'post-limit-on', ...line }, { at: NOW + 3, action: 'post-limit-off', ...line }]);
  });

  test('途中で落ちたら、投げて、切り替わらない', async () => {
    for (const on of [true, false]) {
      const before = await everything(db);
      for (const n of [0, 1, 2]) await expect(setDailyLimit(breaking(db, n), BY, on, NOW)).rejects.toThrow();
      expect(await everything(db)).toBe(before);
      await setDailyLimit(db, BY, on, NOW);
    }
  });
});

describe('新しい記録の申請', () => {
  test('外してあれば、1日に、いくつでも受ける。走者の行は、変わらない', async () => {
    for (let n = 0; n < 3; n++) expect(await send()).toHaveProperty('sent');
    expect(await sentOn()).toBeNull();
  });

  test('効かせていれば、1人1日1つ。次の日（日本時間の朝5時から）は、また1つ。ほかの人の分は、数えない。外せば、すぐ、受ける', async () => {
    await setDailyLimit(db, BY, true, NOW);
    expect(await send()).toHaveProperty('sent');
    expect(await sentOn()).toBe('2027-01-15');
    for (const now of [NOW, NEXT - 1]) await unchanged(() => send(me, now), TODAY);
    expect(await send(other)).toHaveProperty('sent');
    expect(await send(me, NEXT)).toHaveProperty('sent');
    expect(await sentOn()).toBe('2027-01-16');
    await unchanged(() => send(me, NEXT), TODAY);
    // 時計が戻っても、もう1つにはならない。
    await unchanged(() => send(me, NOW), TODAY);
    await setDailyLimit(db, BY, false, NEXT);
    expect(await send(me, NEXT)).toHaveProperty('sent');
  });

  test('取り消しても・断られても・承認されても、その日の分は、戻らない', async () => {
    await setDailyLimit(db, BY, true, NOW);
    const id = idOf(await send());
    await cancelRequest(db, me, id);
    await unchanged(send, TODAY);
    const declined = idOf(await send(me, NEXT));
    await db.prepare(`UPDATE record_requests SET declined_at = 1, declined_for = 'other' WHERE id = ?`).bind(declined).run();
    await unchanged(() => send(me, NEXT), TODAY);
    const done = idOf(await send(me, NEXT + DAY_MS));
    expect(await approve(db, done, 1, NEXT + DAY_MS)).toBe(true);
    await unchanged(() => send(me, NEXT + DAY_MS), TODAY);
  });

  test('直す申請・出し直しは、数えず、止めない。同じ `key` の送り直しは、前の申請を返す', async () => {
    const shown = await published(db, me);
    const waits = await sent(db, me, contentLike({ video: video(1) }));
    const third = await published(db, other, contentLike({ video: video(4) }));
    await setDailyLimit(db, BY, true, NOW);
    expect(await sendFix(db, me, freshKey(), { id: shown, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW)).toHaveProperty('sent');
    expect(await resend(db, me, { id: waits, revision: 1 }, contentLike({ video: video(1), gameVersion: '9.9' }), NOW)).toHaveProperty('sent');
    expect(await sentOn()).toBeNull();
    const [key, what] = [freshKey(), bareLike({ video: video(2) })];
    const first = await sendRecord(db, me, key, what, NOW);
    await unchanged(() => sendRecord(db, me, key, what, NOW + 1), first);
    // その日の分を使ったあとも、直す申請と、出し直しは、受ける。
    const second = await published(db, other);
    await db.prepare(`UPDATE runners SET sent_on = '2027-01-15'`).run();
    expect(await sendFix(db, other, freshKey(), { id: second, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW)).toHaveProperty('sent');
    expect(await resend(db, me, { id: waits, revision: 2 }, contentLike({ video: video(1) }), NOW)).toHaveProperty('sent');
    // 受けなかった訳にも、その日の分は、出ない。
    const dropped = () => dropRecord(env, db, other, third, NOW);
    expect(await sendFix(racing(db, dropped), other, freshKey(), { id: third, revision: 1 }, contentLike({ video: video(4), gameVersion: '9.9' }), NOW)).toStrictEqual({ refused: 'changed' });
    // 効かせる前に受けた申請の、送り直しも、数えない。
    await setDailyLimit(db, BY, false, NOW);
    const [oldKey, old] = [freshKey(), bareLike({ video: video(3) })];
    const early = await sendRecord(db, me, oldKey, old, NEXT);
    await setDailyLimit(db, BY, true, NEXT);
    await unchanged(() => sendRecord(db, me, oldKey, old, NEXT + 1), early);
    expect(await send(me, NEXT + 1)).toHaveProperty('sent');
  });

  test('同時に、いくつ来ても、受けるのは1つ', async () => {
    await setDailyLimit(db, BY, true, NOW);
    const answers = await Promise.all([1, 2, 3].map(() => send()));
    expect(answers.filter((answer) => 'sent' in answer)).toHaveLength(1);
    expect(answers.filter((answer) => 'refused' in answer)).toStrictEqual([TODAY, TODAY]);
  });

  test('受けなかった申請は、その日の分を、使わない。受けない訳は、名前・同じ動画・ルートの番号が、先。待っている申請の数が、後', async () => {
    const theirs = routeLike();
    await published(db, other, contentLike({ route: theirs }));
    await setDailyLimit(db, BY, true, NOW);
    const nameless = await personOf(db, 'acc-3', '3');
    expect(await send(nameless)).toStrictEqual({ refused: 'no-name' });
    await unchanged(() => send(me, NOW, contentLike({ date: '2027-02-01' })), { refused: 'date' });
    await unchanged(() => send(me, NOW, contentLike({ route: theirs })), { refused: 'route' });
    const id = idOf(await send(me, NOW, contentLike()));
    await unchanged(() => send(me, NOW, contentLike()), { refused: 'twice', other: { kind: 'request', id } });
    await unchanged(() => send(me, NOW, contentLike({ video: video(5), route: theirs })), { refused: 'route' });
    await setDailyLimit(db, BY, false, NOW);
    for (let n = 1; n < WAITING_MAX; n++) await send();
    await unchanged(send, { refused: 'full' });
    await setDailyLimit(db, BY, true, NOW);
    await unchanged(send, TODAY);
    await unchanged(() => send(me, NEXT), { refused: 'full' });
    expect(await sentOn()).toBe('2027-01-15');
  });
});
