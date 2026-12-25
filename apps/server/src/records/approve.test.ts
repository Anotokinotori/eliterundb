import { DAY_MS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approveRequest } from './approve.ts';
import { approve, breaking, BY, contentLike, everything, forgetRecords, freshKey, NOW, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { readOwn } from './own.ts';
import { sendFix } from './requests.ts';

// 承認する文（DK-0126）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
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

/** 承認できず、何も変わらない。 */
async function refused(id: string, revision: number, name = ''): Promise<void> {
  const before = await everything(db);
  expect(await approve(db, id, revision), name).toBe(false);
  expect(await everything(db), name).toBe(before);
}

test('新しい記録：申請の中身の列が、そのまま写り、出した人が席 0 になり、ルートが公開され、申請の行が消える', async () => {
  const route = routeLike();
  const what = contentLike({ route });
  const id = await sent(db, me, what);
  const columns = `core, extras, description, link, board, total_ms, video, route_version`;
  const asked = await db.prepare(`SELECT ${columns} FROM record_requests`).first();
  expect(await approve(db, id, 1, NOW + 3)).toBe(true);
  expect(await db.prepare(`SELECT ${columns} FROM records`).first()).toStrictEqual(asked);
  expect(await readOwn(db, me, id)).toStrictEqual({ source: null, record: { id, revision: 1, publishedAt: NOW + 3, changedAt: NOW + 3, hidden: false, dropped: null, content: what.content }, request: null });
  expect((await db.prepare(`SELECT s.record_id, s.seat, n.account_id FROM record_runners AS s JOIN runners AS n ON n.id = s.runner_id`).all()).results).toStrictEqual([{ record_id: id, seat: 0, account_id: 'acc-1' }]);
  expect((await db.prepare(`SELECT i.id, n.account_id FROM public_route_ids AS i JOIN runners AS n ON n.id = i.runner_id ORDER BY i.id`).all()).results).toStrictEqual([
    { id: route.route.id, account_id: 'acc-1' },
    { id: route.version.id, account_id: 'acc-1' },
  ]);
  expect(await db.prepare(`SELECT id, name, reuse FROM public_routes`).first()).toStrictEqual({ id: route.route.id, name: route.route.name, reuse: 1 });
  const version = await db.prepare(`SELECT * FROM public_route_versions`).first<{ stops: string }>();
  expect({ ...version, stops: JSON.parse(version?.stops ?? '') }).toStrictEqual({ id: route.version.id, route_id: route.route.id, stops: route.version.stops, published_at: NOW + 3 });
  expect((await db.prepare(`SELECT at, actor, action, account_id, subject FROM admin_log`).all()).results).toStrictEqual([{ at: NOW + 3, actor: 'acc-admin', action: 'record-approve', account_id: 'acc-1', subject: `record:${id}` }]);
  // もう1度は、何も起きない。
  await refused(id, 1);
});

test('ルートを使っていない申請では、ルートの表に、何も入らない', async () => {
  await published(db, me);
  for (const table of ['public_route_ids', 'public_routes', 'public_route_versions']) expect((await db.prepare(`SELECT * FROM ${table}`).all()).results, table).toStrictEqual([]);
});

describe('承認できない申請（何も変わらない）', () => {
  test('見た `revision` と違う・断られた・無い番号', async () => {
    const id = await sent(db, me);
    await refused(id, 2);
    await refused('000000000000', 1);
    await db.prepare(`UPDATE record_requests SET declined_at = 1`).run();
    await refused(id, 1);
  });

  test('出した人が、退会の予約をしている・利用を止められている。取り消す・期限が過ぎると、承認できる', async () => {
    const id = await sent(db, me);
    await db.prepare(`INSERT INTO withdrawals VALUES ('acc-1', 1, 2, NULL)`).run();
    await refused(id, 1, '退会の予約');
    await db.prepare(`DELETE FROM withdrawals`).run();
    for (const until of [null, NOW + 1]) {
      await db.prepare(`INSERT INTO suspensions VALUES ('1', 1, ?) ON CONFLICT (discord_id) DO UPDATE SET ends_at = excluded.ends_at`).bind(until).run();
      await refused(id, 1, `止め ${until}`);
    }
    await db.prepare(`UPDATE suspensions SET ends_at = ?`).bind(NOW).run();
    expect(await approve(db, id, 1)).toBe(true);
  });

  test('ルートの番号を、申請したあとに、ほかの人が先に使った。版の中身が、公開したものと違う', async () => {
    const id = await sent(db, me, contentLike({ route: routeLike() }));
    const theirs = await sent(db, other, contentLike({ route: routeLike({ version: 2 }) }));
    expect(await approve(db, theirs, 1)).toBe(true);
    await refused(id, 1);
    // 自分の2つの申請が、同じ版の番号で、違う中身。
    const [first, second] = [await sent(db, me, contentLike({ video: 'video000001', route: routeLike({ route: 5, version: 5 }) })), await sent(db, me, contentLike({ video: 'video000002', route: routeLike({ route: 5, version: 5, mark: 7 }) }))];
    expect(await approve(db, first, 1)).toBe(true);
    await refused(second, 1);
  });

  test('直す申請：出した人が、席 0 でなくなった', async () => {
    const id = await published(db, me);
    await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9' }), NOW);
    await db.prepare(`UPDATE record_runners SET runner_id = (SELECT id FROM runners WHERE account_id = 'acc-2')`).run();
    await refused(id, NOW);
  });
});

test('直す申請：掲載した時刻と、席と、隠した印は、変わらない。申請の行だけが消え、ほかの記録は、変わらない', async () => {
  const [id, second] = [await published(db, me), await published(db, me, contentLike({ video: 'video000001' }))];
  await db.prepare(`UPDATE records SET hidden_at = 5 WHERE id = ?`).bind(id).run();
  const before = await readOwn(db, me, second);
  await sendFix(db, me, freshKey(), { id, revision: 1 }, contentLike({ gameVersion: '9.9', route: routeLike() }), NOW + DAY_MS);
  expect(await approve(db, id, NOW + DAY_MS, NOW + DAY_MS)).toBe(true);
  expect(await db.prepare(`SELECT revision, published_at, changed_at, hidden_at, route_version FROM records WHERE id = ?`).bind(id).first()).toStrictEqual({ revision: 2, published_at: NOW, changed_at: NOW + DAY_MS, hidden_at: 5, route_version: routeLike().version.id });
  expect((await db.prepare(`SELECT COUNT(*) AS n FROM record_runners`).first<{ n: number }>())?.n).toBe(2);
  expect(await readOwn(db, me, second)).toStrictEqual(before);
});

test('どの文が落ちても、何も変わらない（文を1つずつ、落ちる文に替える）', async () => {
  const id = await sent(db, me, contentLike({ route: routeLike() }));
  const before = await everything(db);
  // 履歴・書き換え・記録・席・ルートの3つ・申請を消す。
  for (let broken = 0; broken < 8; broken++) {
    await expect(approveRequest(env, breaking(db, broken), BY, { id, revision: 1 }, NOW)).rejects.toThrow();
    expect(await everything(db), String(broken)).toBe(before);
  }
  expect(await approveRequest(env, breaking(db, 8), BY, { id, revision: 1 }, NOW)).toBe(true);
});
