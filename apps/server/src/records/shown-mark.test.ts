import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';
import { cancelWithdrawal, requestWithdrawal } from '../account/withdrawal.ts';
import { approveFound, setCost } from '../admin/catalog.ts';
import { NEW_CHARACTER } from '../catalog/fake-source.ts';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { setDailyLimit } from './daily.ts';
import { approve, BY, contentLike, forgetRecords, freshKey, nameLike, NOW, published, routeLike, runnerPerson, sent } from './fake-records.ts';
import { hideRecord } from './moderate.ts';
import { nameRunner } from './names.ts';
import { dropRecord, narrowRecord, returnRecord } from './published.ts';
import { sendFix } from './requests.ts';
import { hideRecordsOf, renameRunner } from './runners.ts';
import { partsPage, shownPage } from './shown.ts';
import { holds, nextOf, placeOf, readMark, tagOf } from './shown-mark.ts';

// 一覧が変わっていないことの印（DK-0144）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
let me: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await runnerPerson(db, 'acc-1', '100000000000000001', 'Aki');
});

/** `work` の前と後で、印が変わったか。 */
async function moves(work: () => Promise<unknown>): Promise<boolean> {
  const before = await readMark(db);
  await work();
  const after = await readMark(db);
  expect([before, after].every((mark) => /^[0-9A-F]{32}$/.test(mark ?? ''))).toBe(true);
  return before !== after;
}
const run = (sql: string, ...values: unknown[]) => db.prepare(sql).bind(...values).run();

describe('引き金', () => {
  test('一覧と、集計に使う分の文が読む表の、どれにも、足す・書き換える・消すの3つがある（文は、動かして集める。表は、SQLite が開くもので見る）', async () => {
    const asked: [sql: string, values: unknown[]][] = [];
    const spy: SharedDb = {
      prepare: (sql) => {
        const at = asked.push([sql, []]) - 1;
        const made = db.prepare(sql);
        const bind = made.bind.bind(made);
        return Object.assign(made, { bind: (...values: unknown[]) => ((asked[at] = [sql, values]), bind(...values)) });
      },
      batch: (statements) => db.batch(statements),
    };
    for (const read of [shownPage, partsPage]) {
      await read(spy, null, 10);
      await read(spy, { publishedAt: NOW, id: '000000000000' }, 10);
    }
    const { results: roots } = await db.prepare(`SELECT rootpage, tbl_name FROM sqlite_master WHERE rootpage > 0`).all<{ rootpage: number; tbl_name: string }>();
    const read = new Set<string>();
    for (const [sql, values] of asked) {
      const { results } = await db.prepare(`EXPLAIN ${sql}`).bind(...values).all<{ opcode: string; p2: number }>();
      for (const { p2 } of results.filter(({ opcode }) => /^(?:OpenRead|ReopenIdx)$/.test(opcode))) read.add(roots.find(({ rootpage }) => rootpage === p2)?.tbl_name ?? `root ${p2}`);
    }
    const tables = [...read].filter((table) => table !== 'shown_mark').sort();
    expect(tables).toStrictEqual(['catalog_entries', 'public_route_versions', 'public_routes', 'record_runners', 'records', 'runners', 'withdrawals']);
    const { results: triggers } = await db.prepare(`SELECT tbl_name, sql FROM sqlite_master WHERE type = 'trigger'`).all<{ tbl_name: string; sql: string }>();
    for (const table of tables) {
      for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
        // 列を並べる形（`UPDATE OF`）・条件の付いた形は、数えない。
        const whole = triggers.filter((one) => one.tbl_name === table && one.sql.includes(` AFTER ${event} ON ${table} BEGIN UPDATE shown_mark SET mark = hex(randomblob(16)); END`));
        expect(whole.length, `${table} ${event}`).toBe(1);
      }
    }
    expect(triggers).toHaveLength(tables.length * 3);
  });

  test('一覧と、集計に使う分の文が読む表の行を、足す・書き換える・消すと、印が変わる。1行も変わらなかった文では、変わらない', async () => {
    const id = await published(db, me);
    const steps: readonly (readonly [string, ...unknown[]])[] = [
      [`INSERT INTO withdrawals VALUES ('acc-1', 1, 2, NULL)`],
      [`UPDATE withdrawals SET due_at = 3`],
      [`DELETE FROM withdrawals`],
      [`INSERT INTO runners (id, ja, romaji, made_at, added) VALUES ('other', 'x', 'X', 1, 0)`],
      [`UPDATE runners SET ja = 'y' WHERE id = 'other'`],
      [`INSERT INTO record_runners VALUES (?, 1, 'other')`, id],
      [`UPDATE record_runners SET seat = 2 WHERE seat = 1`],
      [`DELETE FROM record_runners WHERE seat = 2`],
      [`DELETE FROM runners WHERE id = 'other'`],
      [`INSERT INTO catalog_entries (kind, key) VALUES ('character', '1')`],
      [`UPDATE catalog_entries SET declined_at = 1`],
      [`DELETE FROM catalog_entries`],
      [`INSERT INTO records SELECT 'copy', core, extras, description, link, board, total_ms, video, route_version, hidden_at, dropped_at, due_at, erasing_at, narrowed_at, revision, published_at, changed_at, returned_at, shown_at, source, placed_as FROM records`],
      [`UPDATE records SET hidden_at = 1 WHERE id = 'copy'`],
      [`DELETE FROM records WHERE id = 'copy'`],
      [`INSERT INTO public_routes SELECT 'route', id, 'x', 0 FROM runners`],
      [`UPDATE public_routes SET name = 'y'`],
      [`INSERT INTO public_route_versions VALUES ('version', 'route', '[]', 1)`],
      [`UPDATE public_route_versions SET stops = '[1]'`],
      [`DELETE FROM public_route_versions`],
      [`DELETE FROM public_routes`],
    ];
    for (const [sql, ...values] of steps) expect(await moves(() => run(sql, ...values)), sql).toBe(true);
    for (const sql of [`UPDATE records SET hidden_at = 1 WHERE id = 'none'`, `DELETE FROM runners WHERE id = 'none'`, `UPDATE accounts SET created_at = 2`, `INSERT INTO invitations VALUES ('9', 1)`, `DELETE FROM invitations`]) expect(await moves(() => run(sql)), sql).toBe(false);
  });

  test('操作ごとに：退会の予約・取り消し・名前・申請の承認・狭める・取り下げる・戻す・隠す・名前を直すで、変わる。申請を出しただけ・同じ名前を決めただけ・投稿の制限を入れただけでは、変わらない', async () => {
    const id = await published(db, me, contentLike({ route: routeLike() }));
    expect(await moves(() => sent(db, me, contentLike({ video: 'video000001' })))).toBe(false);
    expect(await moves(() => published(db, me, contentLike({ video: 'video000002' })))).toBe(true);
    expect(await moves(() => requestWithdrawal(env, db, me, NOW))).toBe(true);
    expect(await moves(() => cancelWithdrawal(env, db, me, NOW))).toBe(true);
    expect(await moves(() => nameRunner(db, me, nameLike('Newer', '新しい名'), NOW))).toBe(true);
    expect(await moves(() => narrowRecord(env, db, me, id, ['splits'], NOW))).toBe(true);
    expect(await moves(() => dropRecord(env, db, me, id, NOW))).toBe(true);
    expect(await moves(() => returnRecord(env, db, me, id, NOW))).toBe(true);
    expect(await moves(() => hideRecord(env, db, BY, id, NOW))).toBe(true);
    const own = (await db.prepare(`SELECT id FROM runners`).first<{ id: string }>())?.id ?? '';
    expect(await moves(() => renameRunner(env, db, BY, { id: own, seen: nameLike('Newer', '新しい名'), name: nameLike('Fixed') }, NOW))).toBe(true);
    expect(await moves(() => nameRunner(db, me, nameLike('Fixed'), NOW))).toBe(false);
    expect(await moves(() => hideRecordsOf(env, db, BY, own, NOW))).toBe(true);
    // 1件も残っていない・同じ名前なら、書かない。
    expect(await moves(() => hideRecordsOf(env, db, BY, own, NOW))).toBe(false);
    expect(await moves(() => renameRunner(env, db, BY, { id: own, seen: nameLike('Fixed'), name: nameLike('Fixed') }, NOW))).toBe(false);
    expect(await moves(() => setDailyLimit(db, BY, true, NOW))).toBe(false);
    // 制限があるあいだの申請は、出した日を、走者の行に書く。
    expect(await moves(() => sent(db, me, contentLike({ video: 'video000003' })))).toBe(true);
  });

  test('集計に使う分の3つ（聖遺物・鶴観の配置・ルート）は、どれを直しても・引っ込めても、変わる', async () => {
    const id = await published(db, me, contentLike({ route: routeLike() }));
    const [member] = contentLike().content.team ?? [];
    for (const [revision, change] of [{ team: [{ ...member, artifacts: { kind: 'sets', sets: [{ set: '14002', count: 4 }] } }] }, { tsurumi: { cycle: null, layout: 'AAAAAAAAAA' } }, { route: routeLike({ version: 2 }) }].entries()) {
      const { content, route } = contentLike({ route: routeLike(), ...change });
      const done = await sendFix(db, me, freshKey(), { id, revision: revision + 1 }, { content, route }, NOW);
      if (typeof done === 'string' || !('sent' in done)) throw new Error(JSON.stringify(done));
      expect(await moves(() => approve(db, done.sent.id, done.sent.revision)), String(revision)).toBe(true);
    }
    for (const part of ['artifacts', 'tsurumi', 'route'] as const) expect(await moves(() => narrowRecord(env, db, me, id, [part], NOW)), part).toBe(true);
  });

  test('見つけたキャラを承認する・分けを直すと、変わる', async () => {
    const { kind, key } = NEW_CHARACTER;
    await run(`INSERT INTO catalog_entries (kind, key, found, found_at) VALUES (?, ?, ?, 5)`, kind, key, JSON.stringify(NEW_CHARACTER));
    const item = { kind, key } as Parameters<typeof approveFound>[2];
    expect(await moves(() => expect(approveFound(db, BY, item, 5, 'limited5', NOW)).resolves.toBe(true))).toBe(true);
    expect(await moves(() => expect(setCost(db, BY, item, 'standard5', NOW)).resolves.toBe(true))).toBe(true);
    await run(`DELETE FROM catalog_entries`);
  });

  test('アカウントを消して、つながりで消える行でも、変わる（記録の無い人の、名前だけ・予約だけでも）', async () => {
    expect(await moves(() => run(`DELETE FROM accounts WHERE id = 'acc-1'`))).toBe(true);
    await run(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES ('acc-2', '2', 1, 1)`);
    await run(`INSERT INTO withdrawals VALUES ('acc-2', 1, 2, NULL)`);
    expect(await moves(() => run(`DELETE FROM accounts WHERE id = 'acc-2'`))).toBe(true);
  });

  test('落ちた取引では、もとのまま。印の行が無くても、書く文は、通る', async () => {
    await published(db, me);
    expect(await moves(() => expect(db.batch([db.prepare(`UPDATE records SET hidden_at = 1`), db.prepare(`INSERT INTO schema_versions VALUES (1)`)])).rejects.toThrow())).toBe(false);
    const { results } = await db.prepare(`SELECT * FROM shown_mark`).all<{ one: number; mark: string }>();
    expect(results).toHaveLength(1);
    await run(`DELETE FROM shown_mark`);
    await run(`UPDATE records SET hidden_at = 1`);
    expect(await readMark(db)).toBeNull();
    await run(`INSERT INTO shown_mark VALUES (1, ?)`, results[0]?.mark);
  });
});

describe('要約', () => {
  const [A, B] = ['A'.repeat(32), 'B'.repeat(32)];
  const COMMIT = 'c'.repeat(40);

  test('ETag は、弱い形。載せた版か、印が違えば、違う。どちらかが無ければ、付けない。印の値は、入らない', async () => {
    const tag = await tagOf(COMMIT, A);
    expect(tag).toMatch(/^W\/"[0-9a-f]{32}"$/);
    expect(await tagOf(COMMIT, A)).toBe(tag);
    expect(new Set([tag, await tagOf(COMMIT, B), await tagOf('d'.repeat(40), A)]).size).toBe(3);
    expect([await tagOf(null, A), await tagOf(COMMIT, null)]).toStrictEqual([null, null]);
    expect(tag?.toUpperCase()).not.toContain(A);
  });

  test('If-None-Match：いくつか並んでいても・強い形に書き直されていても、合う。無い・違う・`*` は、合わない', async () => {
    const tag = 'W/"0123"';
    for (const sentTag of [tag, '"0123"', `"zz", ${tag}`, `${tag} ,W/"zz"`]) expect(holds(sentTag, tag), sentTag).toBe(true);
    for (const sentTag of [null, '', '*', '0123', 'W/"012"', 'W/"01234"', '"W/"0123""']) expect(holds(sentTag, tag), String(sentTag)).toBe(false);
  });

  test('続きの値：場所を、そのまま読み戻せる。印か、場所が違えば、別の値。印が無ければ、要約は空', async () => {
    const place = { publishedAt: NOW, id: '0123456789ab' };
    const next = await nextOf(A, place);
    expect(next).toMatch(/^1800000000000\.0123456789ab\.[0-9a-f]{32}$/);
    expect(next.length).toBeLessThanOrEqual(64);
    expect(placeOf(next)).toStrictEqual(place);
    expect(new Set([next, await nextOf(B, place), await nextOf(A, { ...place, publishedAt: NOW + 1 }).then((other) => other.replace(String(NOW + 1), String(NOW))), await nextOf(null, place)]).size).toBe(4);
    expect(await nextOf(null, place)).toBe('1800000000000.0123456789ab.');
    expect(placeOf('1800000000000.0123456789ab.')).toStrictEqual(place);
    for (const bad of ['', 'x', '1.2', '01.0123456789ab.', '-1.0123456789ab.', '1.5.0123456789ab.', '1e9.0123456789ab.', '1.0123456789aB.', '1.0123456789a.', `1.0123456789ab.${'0'.repeat(31)}`, `1.0123456789ab.${'0'.repeat(33)}`, `${next} `, `${next}\n`, '9999999999999999.0123456789ab.'])
      expect(placeOf(bad), JSON.stringify(bad)).toBeNull();
  });
});
