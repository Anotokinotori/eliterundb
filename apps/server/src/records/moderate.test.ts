import { type RecordContent, recordContentSchema } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, expectTypeOf, test, vi } from 'vitest';
import { QUIET_WATCH } from '../catalog/fake-source.ts';
import type { Admin } from '../login/admin.ts';
import type { Insider } from '../login/admit.ts';
import { type Cut, type CutKind, listCuts } from '../recovery/cuts.ts';
import { forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { reapplyCuts } from '../recovery/reapply.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approveRequest } from './approve.ts';
import { approve, bareLike, breaking, BY, contentLike, everything, forgetRecords, freshKey, NOW, published, racing, routeLike, runnerPerson, sent } from './fake-records.ts';
import { amendRequest, declineRequest, eraseRecord, fixRecord, hideRecord, mayRewrite, showRecord } from './moderate.ts';
import { readOwn } from './own.ts';
import { narrowRecord } from './published.ts';
import { cancelRequest, resend, sendFix } from './requests.ts';
import { shownRecord } from './shown.ts';

// 公開する記録と申請への、管理者の操作（DK-0135）。共有のデータと、切ったものの記録は、試験の実行環境の D1 と Durable Object（手元の入れ物）。

const db: SharedDb = env.DB;
const HALTED = { DB: env.DB, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, HALT: 'site', ...QUIET_WATCH };
const LATE = NOW + 1000;
const cut = (kind: CutKind, id: string, at: number): Cut => ({ kind, id, at, until: null });
const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const actions = async () => (await rows(`SELECT action, account_id, subject FROM admin_log ORDER BY id`)).map((row) => Object.values(row).join(' '));
const seenBy = async (id: string) => (await shownRecord(db, id))?.content ?? null;
/** 部分を1つ、書き換えた中身。 */
const edited = (content: RecordContent, more: Partial<Record<keyof RecordContent, unknown>>): RecordContent => recordContentSchema.parse({ ...content, ...more });

let me: Insider;
let other: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
  me = await runnerPerson(db, 'acc-1', '1', 'Aki');
  other = await runnerPerson(db, 'acc-2', '2', 'Bun');
});
afterEach(() => {
  vi.restoreAllMocks();
});

/** `work` の答えが `answer` で、記録の表も、履歴も、変わらない。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown, name = ''): Promise<void> {
  const before = await everything(db);
  expect(await work(), name).toStrictEqual(answer);
  expect(await everything(db), name).toBe(before);
}
/** 当て直しても、何も変わらない（切ったものの記録と、行の時刻が、そろっている）。 */
async function settled(): Promise<void> {
  const before = await everything(db, 'admin_log');
  const applied = await reapplyCuts(HALTED, BY, false, NOW + 1_000_000);
  expect(applied !== null && 'changed' in applied && Object.values(applied.changed).every((n) => n === 0)).toBe(true);
  expect(await everything(db, 'admin_log')).toBe(before);
}
/** 直す申請を、出す（申請の `revision` は、`NOW` から）。 */
const asks = async (id: string, revision: number, more = {}): Promise<void> => {
  expect(await sendFix(db, me, freshKey(), { id, revision }, contentLike({ gameVersion: '9.9', ...more }), NOW)).toMatchObject({ sent: { id } });
};

describe('断る', () => {
  test('断られた時刻と訳が付き、承認できなくなる。出し直すと、また待つ。履歴に1行', async () => {
    const [id, stays] = [await sent(db, me), await sent(db, me, contentLike({ video: 'video000001' }))];
    const before = await readOwn(db, me, stays);
    expect(await declineRequest(db, BY, { id, revision: 1 }, 'video', LATE)).toBe(true);
    expect((await readOwn(db, me, id))?.request).toMatchObject({ revision: 1, declined: { at: LATE, for: 'video' } });
    expect(await actions()).toStrictEqual([`record-decline acc-1 record:${id}`]);
    expect(await readOwn(db, me, stays)).toStrictEqual(before);
    await unchanged(() => approve(db, id, 1), false);
    expect(await resend(db, me, { id, revision: 1 }, contentLike(), LATE)).toMatchObject({ sent: { revision: 2 } });
    expect(await approve(db, id, 2)).toBe(true);
  });

  test('見たあとに変わった・もう断った・無い番号は、false。利用を止められている人・退会を予約した人の申請も、断れる', async () => {
    const id = await sent(db, me);
    await unchanged(() => declineRequest(db, BY, { id, revision: 2 }, 'time', LATE), false);
    await unchanged(() => declineRequest(db, BY, { id: '000000000000', revision: 1 }, 'time', LATE), false);
    await db.prepare(`INSERT INTO suspensions VALUES ('1', 1, NULL)`).run();
    await db.prepare(`INSERT INTO withdrawals VALUES ('acc-1', 1, 2, NULL)`).run();
    expect(await declineRequest(db, BY, { id, revision: 1 }, 'time', LATE)).toBe(true);
    await unchanged(() => declineRequest(db, BY, { id, revision: 1 }, 'other', LATE + 1), false);
  });
});

test('直してよい中身：同じ中身・出していない部分を足す・ルートを替える・本人が申請できない形にするのは、だめ', () => {
  const route = routeLike();
  const { content } = contentLike({ route });
  const bare = bareLike().content;
  const legacy = edited(bare, { rules: { kind: 'legacy', label: '前の決まり' }, date: null });
  const cases: readonly (readonly [string, RecordContent, RecordContent, boolean])[] = [
    ['同じ中身', content, contentLike({ route }).content, false],
    ['いつも出すものを直す', content, edited(content, { gameVersion: '9.9' }), true],
    ['説明を外す', content, edited(content, { description: null }), true],
    ['説明を書き換える', content, edited(content, { description: '直した' }), true],
    ['説明を足す', bare, edited(bare, { description: '足した' }), false],
    ['区切りを足す', bare, edited(bare, { timing: content.timing, measuredBy: 'desktop' }), false],
    ['鶴観を足す', bare, edited(bare, { tsurumi: content.tsurumi }), false],
    ['聖遺物を足す', edited(bare, { team: contentLike().content.team?.map((one) => ({ ...one, level: null, talents: { normal: null, skill: null, burst: null }, stats: null, artifacts: null, weapon: one.weapon === null ? null : { ...one.weapon, level: null } })) }), edited(bare, { team: content.team }), false],
    ['ロード除外タイムを足す', bare, edited(bare, { loadExcludedMs: 1000 }), false],
    ['ルートを外す', content, edited(content, { route: null }), true],
    ['ルートを足す', bare, edited(bare, { route: content.route }), false],
    ['ルートの版を替える', content, edited(content, { route: { route: route.route.id, version: routeLike({ version: 2 }).version.id } }), false],
    ['ほかのルートに替える', content, edited(content, { route: { route: routeLike({ route: 2 }).route.id, version: route.version.id } }), false],
    ['走った日を消す', content, edited(content, { date: null }), false],
    ['古い決まりの記録（走った日が無い）を直す', legacy, edited(legacy, { gameVersion: '9.9' }), true],
  ];
  for (const [name, before, after, may] of cases) expect(mayRewrite(before, after), name).toBe(may);
});

describe('待っている申請の中身を直す', () => {
  test('中身と大きさが替わり、`revision` が進み、送られた時刻は変わらない。承認すると、直した中身が載る。本人の出し直しは、読み直してから', async () => {
    const route = routeLike();
    const { content } = contentLike({ route });
    const id = await sent(db, me, contentLike({ route }));
    const after = edited(content, { gameVersion: '9.9', description: null });
    expect(await amendRequest(db, BY, { id, revision: 1 }, after, LATE)).toStrictEqual({ amended: { revision: 2 } });
    const read = await readOwn(db, me, id);
    expect(read?.request).toMatchObject({ content: after, route, revision: 2, askedAt: NOW, declined: null });
    expect(await rows(`SELECT bytes = LENGTH(CAST(core || extras || route AS BLOB)) AS fits FROM record_requests`)).toStrictEqual([{ fits: 1 }]);
    expect(await actions()).toStrictEqual([`record-amend acc-1 record:${id}`]);
    expect(await resend(db, me, { id, revision: 1 }, contentLike({ route }), LATE)).toStrictEqual({ refused: 'changed' });
    expect(await approve(db, id, 1)).toBe(false);
    expect(await approve(db, id, 2)).toBe(true);
    expect(await seenBy(id)).toStrictEqual(after);
  });

  test('ルートを外すと、添えたルートも、申請から消える（承認しても、公開しない）', async () => {
    const what = contentLike({ route: routeLike() });
    const id = await sent(db, me, what);
    expect(await amendRequest(db, BY, { id, revision: 1 }, edited(what.content, { route: null }), LATE)).toHaveProperty('amended');
    expect((await readOwn(db, me, id))?.request?.route).toBeNull();
    expect(await rows(`SELECT bytes = LENGTH(CAST(core || extras || description AS BLOB)) AS fits FROM record_requests`)).toStrictEqual([{ fits: 1 }]);
    expect(await approve(db, id, 2)).toBe(true);
    expect(await rows(`SELECT id FROM public_route_ids`)).toStrictEqual([]);
  });

  test('受けない（何も変わらない）：無い・見たあとに変わった・断ってある・合わない直し方・日付・区分・同じ動画の、ほかの記録と申請', async () => {
    const { content } = contentLike();
    const next = edited(content, { gameVersion: '9.9' });
    const [id, twin] = [await sent(db, me), await sent(db, me, contentLike({ video: 'video000001' }))];
    const unfit = contentLike({ conditions: { food: true }, team: [{ ...content.team?.[0], constellation: 6 }] }).content;
    const to = (after: RecordContent, revision = 1, which = id) => () => amendRequest(db, BY, { id: which, revision }, after, NOW);
    await unchanged(to(next, 1, '000000000000'), { refused: 'gone' });
    await unchanged(to(next, 2), { refused: 'changed' });
    await unchanged(to(content), 'unfit');
    await unchanged(to(edited(content, { date: '2027-01-17' })), { refused: 'date' });
    // 走った日が、明日までなら、受ける形（ここでは、同じ動画で断られる）。
    await unchanged(to(edited(content, { date: '2027-01-16', video: { kind: 'youtube', id: 'video000001', startMs: null } })), { refused: 'twice', other: { kind: 'request', id: twin } });
    await unchanged(to(unfit), { refused: 'category' });
    expect(await approve(db, twin, 1)).toBe(true);
    await unchanged(to(edited(content, { video: { kind: 'youtube', id: 'video000001', startMs: null } })), { refused: 'twice', other: { kind: 'record', id: twin } });
    await declineRequest(db, BY, { id, revision: 1 }, 'video', NOW);
    await unchanged(to(next), { refused: 'changed' });
  });

  test('直す申請：載っている記録と、同じか、出す範囲だけの違いになる直し方は、受けない', async () => {
    const id = await published(db, me);
    await asks(id, 1);
    const { content } = contentLike();
    await unchanged(() => amendRequest(db, BY, { id, revision: NOW }, content, LATE), 'unfit');
    await unchanged(() => amendRequest(db, BY, { id, revision: NOW }, edited(content, { description: null }), LATE), 'unfit');
    expect(await amendRequest(db, BY, { id, revision: NOW }, edited(content, { gameVersion: '8.8' }), LATE)).toStrictEqual({ amended: { revision: NOW + 1 } });
    expect(await seenBy(id)).toStrictEqual(content);
  });

  test('見てから書くまでに、本人が出し直した・取り消した・ほかの管理者が断った・同じ動画の申請が入った：何も変えずに、断る', async () => {
    const next = edited(contentLike().content, { gameVersion: '9.9' });
    const moved = edited(contentLike().content, { video: { kind: 'youtube', id: 'video000009', startMs: null } });
    for (const [after, work] of [
      [next, (id: string) => resend(db, me, { id, revision: 1 }, contentLike({ gameVersion: '7.7' }), NOW)],
      [next, (id: string) => cancelRequest(db, me, id)],
      [next, (id: string) => declineRequest(db, BY, { id, revision: 1 }, 'video', NOW)],
      [moved, () => sent(db, me, contentLike({ video: 'video000009' }))],
    ] as const) {
      const id = await sent(db, me);
      expect(await amendRequest(racing(db, () => work(id)), BY, { id, revision: 1 }, after, LATE)).toStrictEqual({ refused: 'changed' });
      expect((await actions()).filter((line) => line.startsWith('record-amend'))).toStrictEqual([]);
      expect((await readOwn(db, me, id))?.request?.content).not.toStrictEqual(after);
      await cancelRequest(db, me, id);
    }
  });
});

describe('見たあとに、申請が別のものに替わっていれば、何も変えない', () => {
  /** 直す申請を出して、画面に出る番号と `revision` を返す。 */
  const looked = async (id: string, gameVersion: string, now: number) => {
    const one = await readOwn(db, me, id);
    expect(await sendFix(db, me, freshKey(), { id, revision: one?.record?.revision ?? 0 }, contentLike({ gameVersion }), now)).toHaveProperty('sent');
    return { id, revision: (await readOwn(db, me, id))?.request?.revision ?? 0 };
  };

  test.each<[string, (seen: { id: string; revision: number }) => Promise<unknown>]>([
    ['取り消して、出し直した', ({ id }) => cancelRequest(db, me, id)],
    ['承認されたあとに、また出した', (seen) => approveRequest(env, db, BY, seen, NOW + 1)],
    ['記録のほうが直されたあとに、また出した', async ({ id }) => { await fixRecord(env, db, BY, { id, revision: 1 }, edited(contentLike().content, { gameVersion: '8.8' }), NOW + 1); await cancelRequest(db, me, id); }],
  ])('直す申請を、%s（承認する・断る・直す・出し直す）', async (_name, work) => {
    const id = await published(db, me);
    const first = await looked(id, '9.9', NOW);
    expect(await work(first)).not.toBe(false);
    const second = await looked(id, '7.7', LATE);
    const [before, next] = [await listCuts(env), edited(contentLike().content, { gameVersion: '6.6' })];
    // 1 は、この記録を、はじめに載せたときの申請。
    for (const old of [first, { id, revision: 1 }]) {
      await unchanged(() => approveRequest(env, db, BY, old, LATE + 1), false);
      await unchanged(() => declineRequest(db, BY, old, 'video', LATE + 1), false);
      await unchanged(() => amendRequest(db, BY, old, next, LATE + 1), { refused: 'changed' });
      await unchanged(() => resend(db, me, old, contentLike({ gameVersion: '6.6' }), LATE + 1), { refused: 'changed' });
    }
    expect(await listCuts(env)).toStrictEqual(before);
    expect(await approveRequest(env, db, BY, second, LATE + 1)).toBe(true);
    expect((await seenBy(id))?.gameVersion).toBe('7.7');
  });
});

describe('載っている記録の中身を直す', () => {
  test('中身が替わり、`revision` と中身の変わった時刻が進む。掲載した時刻は、変わらない。ほかの記録も、変わらない', async () => {
    const [id, second] = [await published(db, me, contentLike({ route: routeLike() })), await published(db, me, contentLike({ video: 'video000001' }))];
    const before = await readOwn(db, me, second);
    const after = edited(contentLike().content, { gameVersion: '9.9', description: null, date: '2027-01-16' });
    await db.prepare(`DELETE FROM admin_log`).run();
    expect(await fixRecord(env, db, BY, { id, revision: 1 }, after, LATE)).toStrictEqual({ fixed: { revision: 2 } });
    expect((await readOwn(db, me, id))?.record).toStrictEqual({ id, revision: 2, publishedAt: NOW, changedAt: LATE, hidden: false, dropped: null, content: after });
    expect(await rows(`SELECT route_version, board IS NOT NULL AS board FROM records WHERE id = '${id}'`)).toStrictEqual([{ route_version: null, board: 1 }]);
    expect(await seenBy(id)).toStrictEqual(after);
    expect(await readOwn(db, me, second)).toStrictEqual(before);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, LATE)]);
    expect(await actions()).toStrictEqual([`record-fix acc-1 record:${id}`]);
    await settled();
  });

  test('待っている直す申請は、`fixed` として断る（ほかの申請と、もう断ってあるものは、そのまま）。隠れている記録は、隠れたまま', async () => {
    const id = await published(db, me);
    const waits = await sent(db, me, contentLike({ video: 'video000001' }));
    await asks(id, 1);
    await hideRecord(env, db, BY, id, NOW + 5);
    expect(await fixRecord(env, db, BY, { id, revision: 1 }, edited(contentLike().content, { gameVersion: '8.8' }), LATE)).toStrictEqual({ fixed: { revision: 2 } });
    expect(await readOwn(db, me, id)).toMatchObject({ record: { hidden: true, changedAt: LATE }, request: { declined: { at: LATE, for: 'fixed' } } });
    expect((await readOwn(db, me, waits))?.request?.declined).toBeNull();
    await unchanged(() => approve(db, id, NOW), false);
    // もう断ってある申請の、断った時刻と訳は、変わらない。
    await fixRecord(env, db, BY, { id, revision: 2 }, edited(contentLike().content, { gameVersion: '7.7' }), LATE + 1);
    expect((await readOwn(db, me, id))?.request?.declined).toStrictEqual({ at: LATE, for: 'fixed' });
    await settled();
  });

  test('受けない（何も変わらず、切ったものの記録にも、入れない）：無い・見たあとに変わった・合わない直し方・日付・区分・同じ動画', async () => {
    const { content } = contentLike();
    const [id, twin] = [await published(db, me), await sent(db, me, contentLike({ video: 'video000001' }))];
    const unfit = contentLike({ conditions: { food: true }, team: [{ ...content.team?.[0], constellation: 6 }] }).content;
    const to = (after: RecordContent, revision = 1, which = id) => () => fixRecord(env, db, BY, { id: which, revision }, after, NOW);
    await unchanged(to(edited(content, { gameVersion: '9.9' }), 1, '000000000000'), { refused: 'gone' });
    await unchanged(to(edited(content, { gameVersion: '9.9' }), 2), { refused: 'changed' });
    await unchanged(to(content), 'unfit');
    await unchanged(to(edited(content, { date: '2027-01-17' })), { refused: 'date' });
    await unchanged(to(unfit), { refused: 'category' });
    await unchanged(to(edited(content, { video: { kind: 'youtube', id: 'video000001', startMs: null } })), { refused: 'twice', other: { kind: 'request', id: twin } });
    expect(await listCuts(env)).toStrictEqual([]);
  });

  test('ほかの人の、同じ動画の記録は、妨げない。アカウントの無い走者の記録も、直せる（履歴の相手は、空）', async () => {
    await published(db, other, contentLike({ video: 'video000001' }));
    const id = await published(db, me);
    await db.prepare(`UPDATE runners SET account_id = NULL WHERE account_id = 'acc-1'`).run();
    await db.prepare(`DELETE FROM admin_log`).run();
    const moved = edited(contentLike().content, { video: { kind: 'youtube', id: 'video000001', startMs: null } });
    expect(await fixRecord(env, db, BY, { id, revision: 1 }, moved, LATE)).toHaveProperty('fixed');
    expect(await rows(`SELECT account_id, subject FROM admin_log`)).toStrictEqual([{ account_id: null, subject: `record:${id}` }]);
  });

  test('見てから書くまでに、本人が狭めた・同じ動画の申請が入った：何も変えずに、断る。引っ込めた部分は、戻らない。待っている直す申請も、そのまま', async () => {
    const id = await published(db, me);
    await asks(id, 1);
    const { content } = contentLike();
    const next = edited(content, { gameVersion: '9.9' });
    expect(await fixRecord(env, racing(db, () => narrowRecord(env, db, me, id, ['description'], NOW + 1)), BY, { id, revision: 1 }, next, LATE)).toStrictEqual({ refused: 'changed' });
    expect(await seenBy(id)).toStrictEqual({ ...content, description: null });
    expect((await readOwn(db, me, id))?.request?.declined).toBeNull();
    // 本人が狭めた時刻は、直した記録の時刻まで、進んでいる：当て直しても、変わらない。
    await settled();
    const moved = edited(content, { description: null, video: { kind: 'youtube', id: 'video000001', startMs: null } });
    expect(await fixRecord(env, racing(db, () => sent(db, me, contentLike({ video: 'video000001' }))), BY, { id, revision: 2 }, moved, LATE)).toStrictEqual({ refused: 'changed' });
    expect(await seenBy(id)).toStrictEqual({ ...content, description: null });
    expect((await actions()).filter((line) => line.startsWith('record-fix'))).toStrictEqual([]);
  });
});

describe('隠す・見せる', () => {
  test('隠すと、だれにも見えず、本人には隠れていると分かる。見せると、同じ中身が、見せた時刻を変わった時刻として、また見える', async () => {
    const id = await published(db, me);
    await db.prepare(`DELETE FROM admin_log`).run();
    expect(await hideRecord(env, db, BY, id, LATE)).toStrictEqual({ hidden: true });
    expect([await shownRecord(db, id), (await readOwn(db, me, id))?.record?.hidden]).toStrictEqual([null, true]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, LATE)]);
    await unchanged(() => hideRecord(env, db, BY, id, LATE + 1), { hidden: true });
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, LATE)]);
    expect(await showRecord(env, db, BY, { id, revision: 1 }, LATE + 2)).toStrictEqual({ shown: true });
    expect(await shownRecord(db, id)).toMatchObject({ content: contentLike().content, publishedAt: NOW });
    expect((await readOwn(db, me, id))?.record?.changedAt).toBe(LATE + 2);
    expect(await listCuts(env)).toStrictEqual([]);
    await unchanged(() => showRecord(env, db, BY, { id, revision: 1 }, LATE + 3), { shown: true });
    expect(await actions()).toStrictEqual([`record-hide acc-1 record:${id}`, `record-show acc-1 record:${id}`]);
  });

  test('無い番号は `gone`。見たあとに中身が変わっていれば `changed`、直す申請が待っていれば `waiting` で、見せない。断るか、承認すれば、見せる', async () => {
    for (const work of [() => hideRecord(env, db, BY, '000000000000', NOW), () => showRecord(env, db, BY, { id: '000000000000', revision: 1 }, NOW)]) await unchanged(work, { refused: 'gone' });
    const id = await published(db, me);
    await hideRecord(env, db, BY, id, LATE);
    await narrowRecord(env, db, me, id, ['description'], LATE + 1);
    await unchanged(() => showRecord(env, db, BY, { id, revision: 1 }, LATE + 2), { refused: 'changed' });
    await asks(id, 2, { description: null });
    await unchanged(() => showRecord(env, db, BY, { id, revision: 2 }, LATE + 2), { refused: 'waiting' });
    await unchanged(() => showRecord(env, db, BY, { id, revision: 1 }, LATE + 2), { refused: 'changed' });
    expect(await declineRequest(db, BY, { id, revision: NOW }, 'rules', LATE + 3)).toBe(true);
    // 切ったものの記録は、隠した時刻のまま（見せていない）。
    expect(await listCuts(env)).toContainEqual(cut('record-hide', id, LATE));
    expect(await showRecord(env, db, BY, { id, revision: 2 }, LATE + 4)).toStrictEqual({ shown: true });
    expect(await seenBy(id)).toStrictEqual({ ...contentLike().content, description: null });
    // 承認すると、直した中身で、見せられる。
    await hideRecord(env, db, BY, id, LATE + 5);
    expect(await resend(db, me, { id, revision: NOW }, contentLike({ gameVersion: '9.9' }), LATE + 6)).toHaveProperty('sent');
    expect(await approve(db, id, NOW + 1, LATE + 7)).toBe(true);
    expect(await shownRecord(db, id)).toBeNull();
    expect(await showRecord(env, db, BY, { id, revision: 3 }, LATE + 8)).toStrictEqual({ shown: true });
    expect(await seenBy(id)).toStrictEqual(contentLike({ gameVersion: '9.9' }).content);
    await settled();
  });

  test('隠れているあいだに狭めても、変わった時刻は、見せるときに進む', async () => {
    const id = await published(db, me);
    await hideRecord(env, db, BY, id, LATE);
    await narrowRecord(env, db, me, id, ['splits'], LATE + 1);
    expect((await readOwn(db, me, id))?.record?.changedAt).toBe(NOW);
    await showRecord(env, db, BY, { id, revision: 2 }, LATE + 2);
    expect((await readOwn(db, me, id))?.record?.changedAt).toBe(LATE + 2);
  });

  test('時計が戻っても、続けて押しても、隠した・見せた・変わった時刻は、行った順に大きくなる。どの時点で当て直しても、変わらない', async () => {
    const id = await published(db, me);
    const times = async () => Object.values((await rows(`SELECT hidden_at, shown_at, changed_at FROM records`))[0] ?? {});
    await hideRecord(env, db, BY, id, LATE);
    await settled();
    await showRecord(env, db, BY, { id, revision: 1 }, NOW - 5);
    expect(await times()).toStrictEqual([null, LATE + 1, LATE + 1]);
    await settled();
    // 隠すのは、入れるときから、その時刻（入れるのは、1回で済む）。
    const { CUTS, happened } = watchedCuts(env.CUTS);
    await hideRecord({ CUTS }, db, BY, id, NOW - 5);
    expect(happened).toStrictEqual(['cuts note']);
    expect(await times()).toStrictEqual([LATE + 2, LATE + 1, LATE + 1]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, LATE + 2)]);
    await settled();
    // 直す時刻が、隠した時刻より先でも、見せた時刻は、そのあと。
    await fixRecord(env, db, BY, { id, revision: 1 }, edited(contentLike().content, { gameVersion: '9.9' }), LATE + 50);
    await showRecord(env, db, BY, { id, revision: 2 }, NOW);
    expect(await times()).toStrictEqual([null, LATE + 3, LATE + 51]);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, LATE + 50)]);
    await settled();
  });

  test.each([[6, 18], [18, 6]])('2人が、同時に隠しても（先に効くのが %i、あとが %i）：行の時刻は、記録の新しいほうに、そろう。履歴は1行。そのあと見せれば、当て直しても、見えたまま', async (first, second) => {
    const id = await published(db, me);
    expect(await hideRecord(env, racing(db, () => hideRecord(env, db, BY, id, NOW + first)), BY, id, NOW + second)).toStrictEqual({ hidden: true });
    expect(await rows(`SELECT hidden_at FROM records`)).toStrictEqual([{ hidden_at: NOW + 18 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, NOW + 18)]);
    expect((await actions()).filter((line) => line.startsWith('record-hide'))).toHaveLength(1);
    await settled();
    expect(await showRecord(env, db, BY, { id, revision: 1 }, NOW + 10)).toStrictEqual({ shown: true });
    expect(await listCuts(env)).toStrictEqual([]);
    await settled();
    expect(await shownRecord(db, id)).not.toBeNull();
  });

  test('隠す途中で、ほかの管理者が見せた：あとの操作は、隠す。記録も、隠したほうが残る', async () => {
    const id = await published(db, me);
    // 出ているのを見て、記録に入れたあとに、もう1つの隠しと、見せたのが、入った。
    const work = async () => {
      await hideRecord(env, db, BY, id, NOW + 20);
      await showRecord(env, db, BY, { id, revision: 1 }, NOW + 21);
    };
    await hideRecord(env, racing(db, work), BY, id, NOW + 12);
    expect(await rows(`SELECT hidden_at, shown_at FROM records`)).toStrictEqual([{ hidden_at: NOW + 22, shown_at: NOW + 21 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, NOW + 22)]);
    await settled();
    // 隠れているのを見たあとに、見せた（記録には、まだ何も入れていない）。
    await hideRecord(env, racing(db, () => showRecord(env, db, BY, { id, revision: 1 }, NOW + 30)), BY, id, NOW + 25);
    expect(await rows(`SELECT hidden_at, shown_at FROM records`)).toStrictEqual([{ hidden_at: NOW + 31, shown_at: NOW + 30 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, NOW + 31)]);
    await settled();
    expect(await shownRecord(db, id)).toBeNull();
  });

  test('見せたすぐあとに、ほかの管理者が隠した：見せるときに消す記録は、その隠しの分だけ。あとの隠しの記録は、残る', async () => {
    const id = await published(db, me);
    await hideRecord(env, db, BY, id, NOW + 10);
    // 見せる取引のあと、記録を消す前に、隠す。
    const real = watchedCuts(env.CUTS).CUTS.get(undefined as never);
    const between = { CUTS: { idFromName: () => null, get: () => ({ ...real, drop: async (...args: Parameters<typeof real.drop>) => { await hideRecord(env, db, BY, id, NOW + 5); await real.drop(...args); } }) } };
    await showRecord(between, db, BY, { id, revision: 1 }, NOW + 100);
    expect(await rows(`SELECT hidden_at, shown_at FROM records`)).toStrictEqual([{ hidden_at: NOW + 101, shown_at: NOW + 100 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, NOW + 101)]);
    await settled();
  });

  test('順：隠すのは、記録が先。見せるのは、記録が後。記録に書けなくても、操作は効く。消せずに残った隠しの記録は、当て直しても、効かない', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const id = await published(db, me);
    const seen: unknown[] = [];
    const real = watchedCuts(env.CUTS).CUTS.get(undefined as never);
    const look = async (name: string) => { seen.push(name, (await rows(`SELECT hidden_at IS NULL AS on_view FROM records`))[0]); };
    const peeking = { CUTS: { idFromName: () => null, get: () => ({ ...real, note: async (cuts: readonly Cut[]) => { await look('note'); await real.note(cuts); }, drop: () => look('drop') }) } };
    await hideRecord(peeking, db, BY, id, NOW + 1);
    await showRecord(peeking, db, BY, { id, revision: 1 }, NOW + 2);
    expect(seen).toStrictEqual(['note', { on_view: 1 }, 'drop', { on_view: 1 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-hide', id, NOW + 1)]);
    await settled();
    const failing = watchedCuts(env.CUTS, { note: 'fails' });
    expect(await hideRecord(failing, db, BY, id, NOW + 3)).toStrictEqual({ hidden: true });
    expect(await fixRecord(failing, db, BY, { id, revision: 1 }, edited(contentLike().content, { gameVersion: '9.9' }), NOW + 4)).toHaveProperty('fixed');
    expect(error.mock.calls.map((call) => call[0] as string)).toStrictEqual(['cut log failed', 'cut log failed']);
    expect(await shownRecord(db, id)).toBeNull();
  });
});

describe('中身の変わった時刻と、直した記録', () => {
  test('時計が戻っていても、前の時刻より大きい（承認・直す）。入れるのは、書き換える前に、1回', async () => {
    const id = await published(db, me);
    const { CUTS, happened } = watchedCuts(env.CUTS);
    await asks(id, 1);
    expect(await approveRequest({ CUTS }, db, BY, { id, revision: NOW }, NOW - 9)).toBe(true);
    expect(await fixRecord({ CUTS }, db, BY, { id, revision: 2 }, edited(contentLike().content, { gameVersion: '8.8' }), NOW - 9)).toStrictEqual({ fixed: { revision: 3 } });
    expect(happened).toStrictEqual(['cuts note', 'cuts note']);
    expect(await rows(`SELECT changed_at FROM records`)).toStrictEqual([{ changed_at: NOW + 2 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, NOW + 2)]);
    await settled();
  });

  test('見てから書くまでに、ほかの操作で時刻が進んでいた：行の時刻で、もう1度、入れる（承認・直す）', async () => {
    const id = await published(db, me);
    await hideRecord(env, db, BY, id, NOW + 1);
    // 見せるのは、`revision` を進めずに、変わった時刻だけを進める。
    await fixRecord(env, racing(db, () => showRecord(env, db, BY, { id, revision: 1 }, NOW + 50)), BY, { id, revision: 1 }, edited(contentLike().content, { gameVersion: '8.8' }), NOW + 5);
    expect(await rows(`SELECT changed_at, shown_at FROM records`)).toStrictEqual([{ changed_at: NOW + 51, shown_at: NOW + 50 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, NOW + 51)]);
    await asks(id, 2);
    // 申請に関わらない操作で、時刻だけが進んだ。
    await approveRequest(env, racing(db, () => db.prepare(`UPDATE records SET changed_at = ?`).bind(NOW + 90).run()), BY, { id, revision: NOW }, NOW + 60);
    expect(await rows(`SELECT changed_at, revision FROM records`)).toStrictEqual([{ changed_at: NOW + 91, revision: 3 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, NOW + 91)]);
    await settled();
  });

  test.each([[6, 18], [18, 6]])('同じ申請を、2人が同時に承認しても（先に効くのが %i、あとが %i）：行の時刻は、記録の新しいほうに、そろう。効くのは1回・履歴は1行（隠れている記録でも、同じ）', async (first, second) => {
    for (const hidden of [false, true]) {
      const id = await published(db, me);
      if (hidden) await hideRecord(env, db, BY, id, NOW + 1);
      await asks(id, 1);
      expect(await approveRequest(env, racing(db, async () => expect(await approve(db, id, NOW, NOW + first)).toBe(true)), BY, { id, revision: NOW }, NOW + second)).toBe(false);
      expect(await rows(`SELECT changed_at, revision FROM records WHERE id = '${id}'`)).toStrictEqual([{ changed_at: NOW + 18, revision: 2 }]);
      expect((await listCuts(env)).filter(({ kind }) => kind === 'record-fix')).toStrictEqual([cut('record-fix', id, NOW + 18)]);
      expect((await actions()).filter((line) => line === `record-approve acc-1 record:${id}`)).toHaveLength(2);
      await settled();
      await eraseRecord(env, db, BY, id, NOW + 30);
      await forgetCuts();
    }
  });

  test.each([[6, 18], [18, 6]])('同じ直しを、2人が同時にしても（先に効くのが %i、あとが %i）：行の時刻は、記録の新しいほうに、そろう。効くのは1回・履歴は1行', async (first, second) => {
    const id = await published(db, me);
    const fix = (on: SharedDb, at: number) => fixRecord(env, on, BY, { id, revision: 1 }, edited(contentLike().content, { gameVersion: '8.8' }), at);
    expect(await fix(racing(db, () => fix(db, NOW + first)), NOW + second)).toStrictEqual({ refused: 'changed' });
    expect(await rows(`SELECT changed_at, revision FROM records`)).toStrictEqual([{ changed_at: NOW + 18, revision: 2 }]);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, NOW + 18)]);
    expect((await actions()).filter((line) => line.startsWith('record-fix'))).toHaveLength(1);
    await settled();
  });

  test('承認する途中で、本人が取り消した：行は、時刻も、変わらない。直した記録は、残る。はじめから承認できない申請では、入れない', async () => {
    const id = await published(db, me);
    await asks(id, 1);
    const before = await rows(`SELECT * FROM records`);
    expect(await approveRequest(env, racing(db, () => cancelRequest(db, me, id)), BY, { id, revision: NOW }, LATE)).toBe(false);
    expect(await rows(`SELECT * FROM records`)).toStrictEqual(before);
    expect(await listCuts(env)).toStrictEqual([cut('record-fix', id, LATE)]);
    await forgetCuts();
    await asks(id, 1);
    expect(await approveRequest(env, db, BY, { id, revision: NOW + 1 }, LATE)).toBe(false);
    await db.prepare(`INSERT INTO suspensions VALUES ('1', 1, NULL)`).run();
    expect(await approveRequest(env, db, BY, { id, revision: NOW }, LATE)).toBe(false);
    expect(await listCuts(env)).toStrictEqual([]);
  });

  test('承認する途中で、ほかの管理者が断った：効くのは、断ったほうだけ。履歴にも、断ったことだけ', async () => {
    const id = await sent(db, me);
    expect(await approveRequest(env, racing(db, () => declineRequest(db, BY, { id, revision: 1 }, 'video', NOW)), BY, { id, revision: 1 }, NOW + 1)).toBe(false);
    expect(await actions()).toStrictEqual([`record-decline acc-1 record:${id}`]);
    expect(await rows(`SELECT id FROM records`)).toStrictEqual([]);
  });

  test('新しい記録の承認では、直した記録を、入れない', async () => {
    await published(db, me);
    expect(await listCuts(env)).toStrictEqual([]);
  });
});

describe('消す', () => {
  test('記録に書いてから、行を消す（直す申請も、消える）。ほかの記録と、使ったルートの番号は、残る。2回めは `gone`', async () => {
    const [id, stays] = [await published(db, me, contentLike({ route: routeLike() })), await published(db, me, contentLike({ video: 'video000001' }))];
    await asks(id, 1);
    await db.prepare(`DELETE FROM admin_log`).run();
    const seen: unknown[] = [];
    const real = watchedCuts(env.CUTS).CUTS.get(undefined as never);
    const peeking = { CUTS: { idFromName: () => null, get: () => ({ ...real, note: async (cuts: readonly Cut[]) => { seen.push((await rows(`SELECT COUNT(*) AS n FROM records`))[0]); await real.note(cuts); } }) } };
    expect(await eraseRecord(peeking, db, BY, id, LATE)).toStrictEqual({ erased: true });
    expect(seen).toStrictEqual([{ n: 2 }]);
    expect(await rows(`SELECT id FROM records`)).toStrictEqual([{ id: stays }]);
    expect(await rows(`SELECT id FROM record_requests`)).toStrictEqual([]);
    expect(await rows(`SELECT record_id FROM record_runners`)).toStrictEqual([{ record_id: stays }]);
    expect(await rows(`SELECT id FROM public_route_ids`)).toHaveLength(2);
    expect(await listCuts(env)).toStrictEqual([cut('record-erase', id, LATE)]);
    expect(await actions()).toStrictEqual([`record-erase acc-1 record:${id}`]);
    await unchanged(() => eraseRecord(env, db, BY, id, LATE + 1), { refused: 'gone' });
  });

  test('記録に書けなければ、投げて、何も変えない。無い番号では、記録に書かない', async () => {
    const id = await published(db, me);
    const before = await everything(db);
    await expect(eraseRecord(watchedCuts(env.CUTS, { note: 'fails' }), db, BY, id, LATE)).rejects.toThrow();
    await expect(eraseRecord({}, db, BY, id, LATE)).rejects.toThrow();
    expect(await everything(db)).toBe(before);
    await unchanged(() => eraseRecord(env, db, BY, '000000000000', LATE), { refused: 'gone' });
    expect(await listCuts(env)).toStrictEqual([]);
  });
});

test('どの文が落ちても、共有のデータは、何も変わらない（文を1つずつ、落ちる文に替える）', async () => {
  const [id, hidden, asked] = [await published(db, me), await published(db, me, contentLike({ video: 'video000001' })), await sent(db, me, contentLike({ video: 'video000002' }))];
  await asks(id, 1);
  await hideRecord(env, db, BY, hidden, NOW + 1);
  const next = (video: string) => contentLike({ video, gameVersion: '8.8' }).content;
  const works: readonly (readonly [number, (on: SharedDb) => Promise<unknown>])[] = [
    [2, (on) => declineRequest(on, BY, { id: asked, revision: 1 }, 'video', LATE)],
    [2, (on) => amendRequest(on, BY, { id: asked, revision: 1 }, next('video000002'), LATE)],
    [4, (on) => fixRecord(env, on, BY, { id, revision: 1 }, contentLike({ gameVersion: '8.8' }).content, LATE)],
    [3, (on) => hideRecord(env, on, BY, id, LATE)],
    [3, (on) => showRecord(env, on, BY, { id: hidden, revision: 1 }, LATE)],
    [2, (on) => eraseRecord(env, on, BY, id, LATE)],
  ];
  const before = await everything(db);
  for (const [i, [count, work]] of works.entries()) {
    for (let broken = 0; broken < count; broken++) await expect(work(breaking(db, broken)), `${i} ${broken}`).rejects.toThrow();
    expect(await everything(db), String(i)).toBe(before);
  }
  // 直す申請の承認（書き換え・記録の時刻をそろえる文も）。
  for (let broken = 0; broken < 9; broken++) await expect(approveRequest(env, breaking(db, broken), BY, { id, revision: NOW }, LATE), String(broken)).rejects.toThrow();
  expect(await everything(db)).toBe(before);
  // どの操作も、落ちる文が無ければ、効く（文の数が、合っている）。
  for (const [count, work] of works) await work(breaking(db, count));
  expect(await everything(db)).not.toBe(before);
});

test('受けるのは、パスキーの確かめが効いている管理者だけ（型）', () => {
  expectTypeOf(hideRecord).parameter(2).toEqualTypeOf<Admin>();
  expectTypeOf(eraseRecord).parameter(2).toEqualTypeOf<Admin>();
  expectTypeOf(approveRequest).parameter(2).toEqualTypeOf<Admin>();
  // @ts-expect-error ログインした人の値は、渡せない。
  const wrong = () => hideRecord(env, db, me, 'x', NOW);
  expect(wrong).toBeTypeOf('function');
});
