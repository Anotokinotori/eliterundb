import { joinContent, recordCost, runnerNameSchema, splitContent, withoutParts } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { listLog } from '../admin/log.ts';
import { readCosts } from '../catalog/entries.ts';
import { type CutKind, listCuts, noteCuts } from '../recovery/cuts.ts';
import { forgetCuts, watchedCuts } from '../recovery/fake-cuts.ts';
import { RECORD_STEPS } from '../recovery/records.ts';
import { migrate, type SharedDb, type SharedStatement } from '../shared/db.ts';
import { sweepUnlinked } from './erase.ts';
import { bareLike, breaking, BY, contentLike, everything, forgetRecords, freshKey, nameLike, NOW, published, racing, runnerPerson } from './fake-records.ts';
import { type FakeRun, fakeSrc, guestLike, LOW, LOW_VALUES, runLike, userLike } from './fake-src.ts';
import { eraseRecord, fixRecord, hideRecord, showRecord } from './moderate.ts';
import { sendRecord } from './requests.ts';
import { readForReview } from './review.ts';
import { hideRecordsOf, listHiddenRunners, listRecordsOf, renameRunner } from './runners.ts';
import { publicBody, shownPage, shownRecord, shownRunner } from './shown.ts';
import { SRC_PAGE } from './src-read.ts';
import { type Candidate, lookAtNext, lookAtRun, type Looked, placeRun, type Taken, takeNext } from './src-place.ts';
import { isReadable, type Readable, srcRunOf } from './src-rules.ts';

// speedrun.com の走りを、見て、載せる（DK-0163）。もとの場所は作り物、共有のデータと、切ったものの記録は、試験の実行環境の D1 と Durable Object。

const db: SharedDb = env.DB;
const CUTS = { CUTS: env.CUTS };
const HOUR = 60 * 60 * 1000;
const LATER = NOW + HOUR;
const at = (n: number) => NOW - 2_000 * HOUR + n * HOUR;
const runs = (count: number, from = 1): FakeRun[] => Array.from({ length: count }, (_, i) => runLike(from + i, at(from + i)));
const idOf = (n: number) => runLike(n, 0).id;
type Site = ReturnType<typeof fakeSrc>;

const rows = async (sql: string) => (await db.prepare(sql).all()).results;
const state = async () => (await rows(`SELECT seen_until, position FROM src_state`))[0] ?? null;
const recordIds = async () => (await rows(`SELECT id FROM records ORDER BY id`)).map((row) => row['id']);
const readOf = async (run: FakeRun): Promise<Readable> => {
  const read = (await srcRunOf(run))?.read;
  if (read === undefined || !isReadable(read)) throw new Error('unreadable');
  return read;
};

async function look(site: Site, now = NOW, on: SharedDb = db): Promise<Looked> {
  const looked = await lookAtNext(CUTS, on, BY, site.get, now);
  if ('failure' in looked) throw new Error(looked.failure);
  return looked;
}
const take = (site: Site, stamp: string, place: readonly string[], { now = NOW, on = db, cuts = CUTS }: { now?: number; on?: SharedDb; cuts?: { readonly CUTS: typeof env.CUTS } } = {}) => takeNext(cuts, on, BY, site.get, { stamp, place }, now);
/** 見て、選んだものを載せる。`chosen` を渡さなければ、読めた全部。 */
async function through(site: Site, chosen?: readonly number[], now = NOW): Promise<Taken> {
  const { stamp, runs: seen } = await look(site, now);
  const taken = await take(site, stamp, chosen === undefined ? seen.map((run) => run.id) : chosen.map(idOf), { now });
  if (!('placed' in taken)) throw new Error(JSON.stringify(taken));
  return taken;
}
async function lookOne(site: Site, n: number): Promise<{ readonly stamp: string; readonly run: Candidate }> {
  const looked = await lookAtRun(CUTS, db, BY, site.get, idOf(n));
  if (!('run' in looked)) throw new Error(JSON.stringify(looked));
  return looked;
}
const placeOne = (site: Site, n: number, stamp: string, { now = LATER, on = db } = {}) => placeRun(CUTS, on, BY, site.get, { id: idOf(n), stamp }, now);
/** `work` の答えが `answer` で、何も変わらない。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown, name = ''): Promise<void> {
  const before = await everything(db);
  expect(await work(), name).toStrictEqual(answer);
  expect(await everything(db), name).toBe(before);
}

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  await forgetCuts();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('続きを見て、選んだものを載せる', () => {
  test('見るだけでは、何も書かない。載せると、選んだ走りの記録・走者・つながり・履歴が入り、見た所まで進む。選ばなかった走りは、もう並ばない', async () => {
    const site = fakeSrc(runs(4));
    const before = await everything(db);
    const looked = await look(site);
    expect(await everything(db)).toBe(before);
    expect(looked).toStrictEqual({ stamp: expect.stringMatching(/^[0-9a-f]{32}$/), seenUntil: null, runs: expect.any(Array), more: false });
    const reads = await Promise.all(site.runs.map(readOf));
    expect(looked.runs).toStrictEqual(reads.map((read, i) => ({ id: idOf(i + 1), at: at(i + 1), read, standing: { held: false, twin: null, cuts: [], runner: null, linked: null, own: null, linkedBefore: null } })));

    expect(await take(site, looked.stamp, [1, 2, 4].map(idOf))).toStrictEqual({ placed: [1, 2, 4].map((n) => ({ id: idOf(n), record: reads[n - 1]?.record })), left: [] });
    expect(await state()).toStrictEqual({ seen_until: at(4), position: 4 });
    expect(new Set(await recordIds())).toStrictEqual(new Set([0, 1, 3].map((i) => reads[i]?.record)));
    expect(await rows(`SELECT revision, published_at, changed_at, shown_at, hidden_at, dropped_at, route_version FROM records LIMIT 1`)).toStrictEqual([{ revision: 1, published_at: NOW, changed_at: NOW, shown_at: null, hidden_at: null, dropped_at: null, route_version: null }]);
    expect(await rows(`SELECT id, account_id, ja, romaji, made_at, added_on, added FROM runners ORDER BY ja LIMIT 1`)).toStrictEqual([{ id: reads[0]?.runner, account_id: null, ja: 'Runner 1', romaji: 'Runner 1', made_at: NOW, added_on: null, added: 0 }]);
    const log = (await listLog(db, BY)).entries.map(({ at: when, actor, action, accountId, subject }) => [when, actor, action, accountId, subject]);
    expect(log[0]).toStrictEqual([NOW, BY.account, 'src-seen', null, `src:${at(4)}`]);
    expect(new Set(log.slice(1))).toStrictEqual(new Set([0, 1, 3].map((i) => [NOW, BY.account, 'src-place', null, `record:${reads[i]?.record}`])));

    const again = await look(site, LATER);
    expect([again.runs, again.seenUntil, again.more]).toStrictEqual([[], at(4), false]);
  });

  test('載せた記録は、だれにでも見える所に、出どころと一緒に出る（1件・走者・一覧・管理者の1件）', async () => {
    const low = runLike(2, at(2), { category: LOW, values: LOW_VALUES, players: { data: [guestLike('あき_1.x')] }, date: null });
    const site = fakeSrc([runLike(1, at(1)), low]);
    await through(site);
    const read = await readOf(low);
    const runner = { id: read.runner, name: { ja: 'あき_1.x', romaji: 'あき_1.x' } };
    const source = { site: 'src', id: idOf(2), low: true, mavuika: false };
    expect(runnerNameSchema.safeParse(runner.name).success).toBe(false);
    expect(await shownRecord(db, read.record)).toStrictEqual({ id: read.record, content: read.content, runners: [runner], publishedAt: NOW, source, route: null });
    expect(await shownRunner(db, read.runner)).toMatchObject({ ...runner, records: [{ id: read.record, publishedAt: NOW, source }] });
    const { records } = JSON.parse(publicBody((await shownPage(db, null, 10)).page)) as { records: { id: string; source: unknown; runners: unknown }[] };
    expect(records.find((record) => record.id === read.record)).toMatchObject({ source, runners: [runner] });
    expect(await readForReview(CUTS, db, BY, read.record)).toMatchObject({ owner: { accountId: null, runner }, source, sameVideo: [], outdated: false });
    expect(recordCost(read.content, await readCosts(db), source)).toMatchObject({ divisions: ['high', 'unlimited'], fitsCategory: true });
  });

  test('出どころは、決めた欄だけが出る（列に、ほかの欄があっても、どの答えにも出ない）', async () => {
    const site = fakeSrc(runs(1));
    const { record, runner, source } = await readOf(runLike(1, at(1)));
    await through(site);
    await db.prepare(`UPDATE records SET source = json_set(source, '$.other', 'not-shown')`).run();
    expect((await shownRecord(db, record))?.source).toStrictEqual(source);
    expect((await shownRunner(db, runner))?.records.map((one) => one.source)).toStrictEqual([source]);
    expect(JSON.stringify([await shownPage(db, null, 10), await readForReview(CUTS, db, BY, record)])).not.toContain('not-shown');
  });

  test('ほかの場所から読んでいない記録の出どころは、どこでも null。いまの記録の一覧に、混ざる', async () => {
    const id = await published(db, await runnerPerson(db, 'acc-1', 'discord-1', 'Aki'));
    await through(fakeSrc(runs(1)));
    expect([(await shownRecord(db, id))?.source, (await readForReview(CUTS, db, BY, id))?.source]).toStrictEqual([null, null]);
    const { records } = JSON.parse(publicBody((await shownPage(db, null, 10)).page)) as { records: { id: string; source: unknown }[] };
    expect(records.filter((record) => record.source === null)).toHaveLength(1);
  });

  test('続けて読むと、全部の走りが、1度ずつ載る。走者は、もとの場所の人ごとに1人', async () => {
    const site = fakeSrc(runs(47));
    const placed: string[] = [];
    for (let turn = 0; turn < 4; turn++) placed.push(...(await through(site)).placed.map(({ id }) => id));
    expect(placed).toStrictEqual(site.runs.map((run) => run.id));
    expect([(await recordIds()).length, (await rows(`SELECT id FROM runners`)).length, (await rows(`SELECT record_id FROM record_runners WHERE seat = 0`)).length]).toStrictEqual([47, 5, 47]);
    expect(await state()).toStrictEqual({ seen_until: at(47), position: 47 });
  });

  test('もういる走者の名前は、もとの場所で変わっても、書き換えない（候補には、両方が出る）。大文字と小文字だけ違うゲストは、別の走者', async () => {
    const site = fakeSrc([runLike(1, at(1), { players: { data: [userLike('user0001', 'Old')] } }), runLike(2, at(2), { players: { data: [guestLike('aki')] } })]);
    await through(site);
    const { runner } = await readOf(site.runs[0] as FakeRun);
    const renamed = await renameRunner(CUTS, db, BY, { id: runner, seen: { ja: 'Old', romaji: 'Old' } as never, name: nameLike('Fine') }, NOW + 1);
    expect(renamed).toMatchObject({ renamed: { name: { romaji: 'Fine' } } });
    await forgetCuts();
    site.runs.push(runLike(3, at(3), { players: { data: [userLike('user0001', 'New')] } }), runLike(4, at(4), { players: { data: [guestLike('Aki')] } }));
    const { runs: seen } = await look(site);
    expect(seen.map(({ read, standing }) => [(read as Readable).name, standing?.runner?.name.romaji ?? null])).toStrictEqual([['New', 'Fine'], ['Aki', null]]);
    await through(site);
    expect(await rows(`SELECT romaji FROM runners ORDER BY romaji`)).toStrictEqual([{ romaji: 'Aki' }, { romaji: 'Fine' }, { romaji: 'aki' }]);
    expect((await shownRunner(db, runner))?.records.length).toBe(2);
  });

  test('1つも選ばなければ、見た所だけが進む（見せる一覧の印も、変わらない）。走りが無ければ、何も書かない', async () => {
    const site = fakeSrc(runs(3));
    const mark = async () => (await rows(`SELECT mark FROM shown_mark`))[0]?.['mark'];
    const first = await mark();
    expect(await through(site, [])).toStrictEqual({ placed: [], left: [] });
    // 見せる一覧は、変わっていない（載せれば、変わる）。
    expect(await mark()).toBe(first);
    expect(await through(fakeSrc([...site.runs, runLike(4, at(4))]))).toMatchObject({ placed: [{ id: idOf(4) }] });
    expect(await mark()).not.toBe(first);
    await forgetRecords(db);
    expect(await through(site, [])).toStrictEqual({ placed: [], left: [] });
    expect([await recordIds(), await rows(`SELECT id FROM runners`), await state()]).toStrictEqual([[], [], { seen_until: at(3), position: 3 }]);
    const { stamp } = await look(site);
    await unchanged(() => take(site, stamp, []), { placed: [], left: [] });
  });

  test('見たあとに、読んだ中身が変わった・新しい走りが増えた・消えた・ほかの操作が先に進めた・見ていない番号を選んだ：`changed` で、何も変えない', async () => {
    const CHANGES: Readonly<Record<string, (site: Site) => unknown>> = {
      タイムが直った: (site) => site.runs.splice(1, 1, runLike(2, at(2), { times: { realtime_t: 700 } })),
      名前が変わった: (site) => site.runs.splice(1, 1, runLike(2, at(2), { players: { data: [userLike('u0000002', 'Other')] } })),
      確かめられた時刻が変わった: (site) => site.runs.splice(1, 1, runLike(2, at(2) + 1_000)),
      増えた: (site) => site.runs.push(runLike(9, at(9))),
      消えた: (site) => site.runs.pop(),
      先に進めた: (site) => through(site, [1]),
    };
    for (const [name, change] of Object.entries(CHANGES)) {
      await forgetRecords(db);
      const site = fakeSrc(runs(3));
      const { stamp } = await look(site);
      await change(site);
      await unchanged(() => take(site, stamp, [idOf(1)]), { refused: 'changed' }, name);
    }
    await forgetRecords(db);
    const site = fakeSrc(runs(3));
    await unchanged(async () => take(site, (await look(site)).stamp, [idOf(1), idOf(8)]), { refused: 'changed' });
    await unchanged(() => take(site, '0'.repeat(32), [idOf(1)]), { refused: 'changed' });
  });

  test('同じ操作が2度来ても、載るのは1度（あとのほうは `changed`）。重なっても、同じ', async () => {
    const site = fakeSrc(runs(5));
    const { stamp } = await look(site);
    const place = [1, 2, 3].map(idOf);
    const answers = await Promise.all([1, 2, 3, 4].map(() => take(site, stamp, place)));
    expect(answers.filter((answer) => 'placed' in answer).length).toBe(1);
    expect(answers.filter((answer) => 'refused' in answer)).toStrictEqual([1, 2, 3].map(() => ({ refused: 'changed' })));
    expect([(await recordIds()).length, (await rows(`SELECT id FROM admin_log`)).length]).toStrictEqual([3, 4]);
    await unchanged(() => take(site, stamp, place), { refused: 'changed' });
  });

  test('読んだあと、書く前に、ほかの操作が先に進めたら、何も変えない。同じ動画の申請・同じ走りの記録が入ったら、その1つだけ、載せない', async () => {
    const site = fakeSrc(runs(3));
    const { stamp } = await look(site);
    let after = '';
    const overtaken = racing(db, async () => {
      await through(site, [2]);
      after = await everything(db);
    });
    expect(await take(site, stamp, [idOf(1)], { on: overtaken })).toStrictEqual({ refused: 'changed' });
    expect(await everything(db)).toBe(after);

    await forgetRecords(db);
    const me = await runnerPerson(db, 'acc-1', 'discord-1', 'Aki');
    const [one, two] = [await lookOne(site, 1), (await readOf(runLike(2, at(2)))).content.video];
    const sneaked = racing(db, async () => {
      await placeOne(site, 1, one.stamp, { now: NOW });
      await sendRecord(db, me, freshKey(), bareLike({ video: two.kind === 'youtube' ? two.id : '' }), NOW);
    });
    const taken = await take(site, stamp, [1, 2, 3].map(idOf), { on: sneaked });
    expect(taken).toStrictEqual({ placed: [{ id: idOf(3), record: expect.any(String) }], left: [{ id: idOf(1), why: 'changed' }, { id: idOf(2), why: 'changed' }] });
    expect(await state()).toStrictEqual({ seen_until: at(3), position: 3 });
    // 載せなかった走りの、走者は、作らない。履歴は、入った記録の分だけ。
    expect((await rows(`SELECT romaji FROM runners WHERE account_id IS NULL ORDER BY romaji`)).map((row) => row['romaji'])).toStrictEqual(['Runner 1', 'Runner 3']);
    expect((await rows(`SELECT id FROM admin_log WHERE action = 'src-place'`)).length).toBe(2);
    expect(await rows(`SELECT record_id FROM record_runners WHERE seat = 0 GROUP BY record_id HAVING COUNT(*) > 1`)).toStrictEqual([]);
  });

  test('読んだあと、書く前に、見た所の時刻が同じまま、場所だけが動いたときも、`changed`。何も変えない', async () => {
    const site = fakeSrc(runs(3));
    await through(site, []);
    const more = fakeSrc(runs(5));
    const { stamp } = await look(more);
    let after = '';
    const moved = racing(db, async () => {
      await db.prepare(`UPDATE src_state SET position = position + 1`).run();
      after = await everything(db);
    });
    expect(await take(more, stamp, [idOf(4)], { on: moved })).toStrictEqual({ refused: 'changed' });
    expect(await everything(db)).toBe(after);
  });

  test('だれにもつながっていない、同じ番号の記録が、前からあるときは、つながない（履歴も、入れない）', async () => {
    const site = fakeSrc(runs(2));
    const { stamp } = await look(site);
    const one = await lookOne(site, 1);
    const orphaned = racing(db, async () => {
      await placeOne(site, 1, one.stamp, { now: NOW - 1 });
      await db.batch([db.prepare(`DELETE FROM record_runners`), db.prepare(`DELETE FROM admin_log`)]);
    });
    expect(await take(site, stamp, [1, 2].map(idOf), { on: orphaned })).toMatchObject({ placed: [{ id: idOf(2) }], left: [{ id: idOf(1), why: 'changed' }] });
    const [first, second] = [await readOf(runLike(1, at(1))), await readOf(runLike(2, at(2)))];
    expect(await rows(`SELECT record_id FROM record_runners`)).toStrictEqual([{ record_id: second.record }]);
    expect(await rows(`SELECT subject FROM admin_log WHERE action = 'src-place'`)).toStrictEqual([{ subject: `record:${second.record}` }]);
    expect(await recordIds()).toContain(first.record);
  });

  test('書く取引の、どの文で落ちても、何も変わらない', async () => {
    const site = fakeSrc(runs(3));
    const { stamp } = await look(site);
    for (let n = 0; n < 6; n++) {
      const before = await everything(db);
      await expect(take(site, stamp, [idOf(1), idOf(2)], { on: breaking(db, n) }), String(n)).rejects.toThrow();
      expect(await everything(db), String(n)).toBe(before);
    }
    expect(await take(site, stamp, [idOf(1), idOf(2)])).toMatchObject({ left: [] });
  });

  test('もとの場所が読めなければ、訳を返して、何も変えない（見るときも、載せるときも）', async () => {
    const good = fakeSrc(runs(3));
    const { stamp } = await look(good);
    for (const [status, failure] of [[429, 'busy'], [500, 'unreachable'], [200, 'broken']] as const) {
      const bad = fakeSrc(runs(3), () => new Response('{}', { status }));
      await unchanged(() => lookAtNext(CUTS, db, BY, bad.get, NOW), { failure });
      await unchanged(() => take(bad, stamp, [idOf(1)]), { failure });
      await unchanged(() => lookAtRun(CUTS, db, BY, bad.get, idOf(1)), { failure });
      await unchanged(() => placeOne(bad, 1, stamp), { failure });
    }
  });
});

describe('まとめては、載せないもの', () => {
  test('載せられない形の走りは、訳が出る。選んでも、その1つだけ、載らない', async () => {
    const site = fakeSrc([runLike(1, at(1)), runLike(2, at(2), { category: 'zzzzzzzz' })]);
    expect((await look(site)).runs[1]).toStrictEqual({ id: idOf(2), at: at(2), read: { why: 'category', about: 'zzzzzzzz' }, standing: null });
    expect(await through(site)).toStrictEqual({ placed: [{ id: idOf(1), record: expect.any(String) }], left: [{ id: idOf(2), why: 'unfit' }] });
    const none = fakeSrc([...site.runs, runLike(3, at(3), { players: { data: [] } })]);
    expect(await through(none)).toStrictEqual({ placed: [], left: [{ id: idOf(3), why: 'unfit' }] });
  });

  test('同じ動画の記録・申請・いっしょに選んだ走り（YouTube も、ほかの場所も）。先のほうが載る', async () => {
    const me = await runnerPerson(db, 'acc-1', 'discord-1', 'Aki');
    const video = (uri: string) => ({ videos: { links: [{ uri }] } });
    const clip = 'https://clips.twitch.tv/one';
    const record = await published(db, me, contentLike({ video: 'aaaaaaaaaaa' }));
    const asked = await sendRecord(db, me, freshKey(), { content: { ...bareLike().content, video: { kind: 'link', url: clip } }, route: null }, NOW);
    if (!('sent' in asked)) throw new Error('not sent');
    const site = fakeSrc([
      runLike(1, at(1), video('https://youtu.be/aaaaaaaaaaa?t=9')),
      runLike(2, at(2), video(clip)),
      runLike(3, at(3), video('https://youtu.be/bbbbbbbbbbb')),
      runLike(4, at(4), video('https://www.youtube.com/watch?v=bbbbbbbbbbb')),
      runLike(5, at(5), video('https://clips.twitch.tv/two')),
      runLike(6, at(6), video('https://clips.twitch.tv/two')),
    ]);
    const { runs: seen } = await look(site);
    expect(seen.map(({ standing }) => standing?.twin)).toStrictEqual([{ kind: 'record', id: record }, { kind: 'request', id: asked.sent.id }, null, null, null, null]);
    const { placed, left } = await through(site);
    expect([placed.map(({ id }) => id), left]).toStrictEqual([[idOf(3), idOf(5)], [1, 2, 4, 6].map((n) => ({ id: idOf(n), why: 'twin' }))]);
    // 先のほうを選ばなければ、あとのほうが載る。
    await forgetRecords(db);
    expect((await through(site, [4])).placed.map(({ id }) => id)).toStrictEqual([idOf(4)]);
  });

  test('番号を指して、先に載せた走り（`held`）', async () => {
    const site = fakeSrc(runs(2));
    expect(await placeOne(site, 1, (await lookOne(site, 1)).stamp)).toMatchObject({ placed: { id: idOf(1) } });
    const { runs: seen } = await look(site);
    expect(seen.map(({ standing }) => [standing?.held, standing?.twin])).toStrictEqual([[true, null], [false, null]]);
    expect(await through(site)).toMatchObject({ placed: [{ id: idOf(2) }], left: [{ id: idOf(1), why: 'held' }] });
  });

  test('同じ番号の申請が、待っている（`held`）。番号を指しても、載らない', async () => {
    const me = await runnerPerson(db, 'acc-1', 'discord-1', 'Aki');
    await sendRecord(db, me, freshKey(), bareLike({ video: 'aaaaaaaaaaa' }), NOW);
    const site = fakeSrc(runs(2));
    await db.prepare(`UPDATE record_requests SET id = ?1`).bind((await readOf(runLike(1, at(1)))).record).run();
    expect(await through(site)).toMatchObject({ placed: [{ id: idOf(2) }], left: [{ id: idOf(1), why: 'held' }] });
    const { stamp } = await lookOne(site, 1);
    await unchanged(() => placeOne(site, 1, stamp), { refused: 'held' });
  });

  test.each(['record-hide', 'record-erase', 'record-fix', 'record-narrow', 'record-drop', 'runner-name', 'runner-erase'] as const)('その記録か走者の、切ったものの記録がある：%s', async (kind) => {
    const site = fakeSrc(runs(2));
    const read = await readOf(site.runs[0] as FakeRun);
    await noteCuts(CUTS, [{ kind, id: kind.startsWith('runner') ? read.runner : read.record, at: NOW - 5, until: null }]);
    expect((await look(site)).runs.map(({ standing }) => standing?.cuts)).toStrictEqual([[kind], []]);
    expect(await through(site)).toMatchObject({ placed: [{ id: idOf(2) }], left: [{ id: idOf(1), why: 'cut' }] });
  });

  test.each(['ここにあるもの', '切ったものの記録'])('調べているあいだに、消す操作が終わっても、載せない（先に読んだのが、%s）', async (first) => {
    const site = fakeSrc(runs(2));
    expect(await placeOne(site, 1, (await lookOne(site, 1)).stamp)).toHaveProperty('placed');
    const [one, two] = [await readOf(runLike(1, at(1))), await readOf(runLike(2, at(2)))];
    const { stamp } = await look(site);
    // 片方の答えのあとに、消し終える。
    const then = async <T>(answer: Promise<T>): Promise<T> => {
      const value = await answer;
      expect(await eraseRecord(CUTS, db, BY, one.record, LATER)).toStrictEqual({ erased: true });
      return value;
    };
    const watched = (statement: SharedStatement): SharedStatement => ({ bind: (...values) => watched(statement.bind(...values)), first: () => statement.first(), all: <T>() => then(statement.all<T>()), run: () => statement.run() });
    const on: SharedDb = { prepare: (sql) => (first === 'ここにあるもの' && sql.includes('twin_record') ? watched(db.prepare(sql)) : db.prepare(sql)), batch: (statements) => db.batch(statements) };
    const cuts = first === 'ここにあるもの' ? CUTS : ({ CUTS: { ...watchedCuts(env.CUTS).CUTS, get: () => ({ list: () => then(listCuts(CUTS)) }) } } as unknown as typeof CUTS);
    expect(await take(site, stamp, [1, 2].map(idOf), { on, cuts })).toMatchObject({ placed: [{ id: idOf(2) }], left: [{ id: idOf(1), why: 'held' }] });
    expect(await recordIds()).toStrictEqual([two.record]);
  });

  test('切ったものの記録が読めなければ、投げる（何も載せない・進まない）', async () => {
    const site = fakeSrc(runs(2));
    const { stamp } = await look(site);
    const before = await everything(db);
    const broken = watchedCuts(env.CUTS, { list: 'fails' }) as unknown as typeof CUTS;
    await expect(lookAtNext(broken, db, BY, site.get, NOW)).rejects.toThrow();
    await expect(take(site, stamp, [idOf(1)], { cuts: broken })).rejects.toThrow();
    await expect(placeRun(broken, db, BY, site.get, { id: idOf(1), stamp }, NOW)).rejects.toThrow();
    expect(await everything(db)).toBe(before);
  });
});

describe('番号を指して、1つずつ載せる', () => {
  test('見送った走りを、あとから載せる。見た所は、進めない・戻さない', async () => {
    const site = fakeSrc(runs(3));
    await through(site, [1]);
    const seen = await state();
    const { stamp, run } = await lookOne(site, 2);
    expect(run).toMatchObject({ id: idOf(2), at: at(2), standing: { held: false, twin: null, cuts: [], runner: null } });
    expect(await placeOne(site, 2, stamp)).toStrictEqual({ placed: { id: idOf(2), record: (await readOf(site.runs[1] as FakeRun)).record } });
    expect(await state()).toStrictEqual(seen);
    expect((await listLog(db, BY)).entries[0]).toMatchObject({ action: 'src-place', at: LATER });
    await unchanged(() => placeOne(site, 2, stamp), { refused: 'changed' });
    const again = await lookOne(site, 2);
    await unchanged(() => placeOne(site, 2, again.stamp), { refused: 'held' });
  });

  test('無い走り（`gone`）・載せられない形（`unfit`）・見たあとに変わった（`changed`。ここにあるものが変わったときも）：何も変えない', async () => {
    const site = fakeSrc([runLike(1, at(1)), runLike(2, at(2), { category: 'zzzzzzzz' })]);
    await unchanged(() => lookAtRun(CUTS, db, BY, site.get, idOf(7)), { refused: 'gone' });
    await unchanged(() => placeOne(site, 7, '0'.repeat(32)), { refused: 'gone' });
    await unchanged(async () => placeOne(site, 2, (await lookOne(site, 2)).stamp), { refused: 'unfit' });
    const { stamp } = await lookOne(site, 1);
    const { record } = await readOf(site.runs[0] as FakeRun);
    await noteCuts(CUTS, [{ kind: 'record-hide', id: record, at: NOW, until: null }]);
    await unchanged(() => placeOne(site, 1, stamp), { refused: 'changed' });
    await forgetCuts();
    await published(db, await runnerPerson(db, 'acc-1', 'discord-1', 'Aki'), contentLike({ video: 'vid00000001' }));
    await unchanged(() => placeOne(site, 1, stamp), { refused: 'changed' });
  });

  test('同じ動画のものがあっても、見たうえでなら、載せる', async () => {
    const id = await published(db, await runnerPerson(db, 'acc-1', 'discord-1', 'Aki'), contentLike({ video: 'vid00000001' }));
    const site = fakeSrc(runs(1));
    const { stamp, run } = await lookOne(site, 1);
    expect(run.standing?.twin).toStrictEqual({ kind: 'record', id });
    expect(await placeOne(site, 1, stamp)).toMatchObject({ placed: { id: idOf(1) } });
    expect((await recordIds()).length).toBe(2);
  });

  test.each(['record-erase', 'runner-erase'] as const)('消したことが残っているあいだは、載せない：%s', async (kind) => {
    const site = fakeSrc(runs(1));
    const read = await readOf(site.runs[0] as FakeRun);
    await noteCuts(CUTS, [{ kind, id: kind === 'runner-erase' ? read.runner : read.record, at: NOW - 5, until: null }]);
    await unchanged(async () => placeOne(site, 1, (await lookOne(site, 1)).stamp), { refused: 'erased' });
  });

  test('隠した・直した・狭めた・名前を直したことが残っていても、見たうえでなら、載せる。前の時点に戻したあとの当て直しでも、隠れない・変わらない', async () => {
    const site = fakeSrc(runs(1));
    const read = await readOf(site.runs[0] as FakeRun);
    const kinds: readonly CutKind[] = ['record-hide', 'record-fix', 'record-narrow', 'runner-name'];
    await noteCuts(CUTS, kinds.map((kind) => ({ kind, id: kind === 'runner-name' ? read.runner : read.record, at: NOW, until: null })));
    const { stamp, run } = await lookOne(site, 1);
    expect(run.standing?.cuts).toStrictEqual([...kinds].sort());
    expect(await placeOne(site, 1, stamp)).toMatchObject({ placed: { record: read.record } });
    const [shown, cuts] = [await shownRecord(db, read.record), await listCuts(CUTS)];
    expect(shown?.content).toStrictEqual(read.content);
    await db.batch(kinds.flatMap((kind) => RECORD_STEPS[kind as keyof typeof RECORD_STEPS](db, JSON.stringify(cuts.filter((cut) => cut.kind === kind)), LATER)));
    expect(await shownRecord(db, read.record)).toStrictEqual(shown);
    // そのあとに隠した分は、隠れる。
    await hideRecord(CUTS, db, BY, read.record, LATER + 5);
    await db.prepare(`UPDATE records SET hidden_at = NULL`).run();
    await db.batch([RECORD_STEPS['record-hide'](db, JSON.stringify((await listCuts(CUTS)).filter((cut) => cut.kind === 'record-hide')), LATER + 9)].flat());
    expect(await shownRecord(db, read.record)).toBeNull();
  });

  test('見たあと、書く前に、同じ走りが載ったら、`changed`。どの文で落ちても、何も変わらない', async () => {
    const site = fakeSrc(runs(1));
    const { stamp } = await lookOne(site, 1);
    for (let n = 0; n < 4; n++) {
      const before = await everything(db);
      await expect(placeOne(site, 1, stamp, { on: breaking(db, n) }), String(n)).rejects.toThrow();
      expect(await everything(db), String(n)).toBe(before);
    }
    const overtaken = racing(db, () => placeOne(site, 1, stamp));
    expect(await placeOne(site, 1, stamp, { on: overtaken, now: LATER + 1 })).toStrictEqual({ refused: 'changed' });
    expect([(await recordIds()).length, (await rows(`SELECT id FROM admin_log`)).length, (await rows(`SELECT record_id FROM record_runners`)).length]).toStrictEqual([1, 1, 1]);
  });
});

describe('載せた記録への、管理者の操作', () => {
  test('隠す・見せる・直す・走者の一覧・まとめて隠す・名前を直す（ここの名前の決まりに合わない名前も）が、アカウントの無い走者の記録にも効く。出どころは、残る', async () => {
    const site = fakeSrc([runLike(1, at(1), { players: { data: [guestLike('あき_1.x')] } }), runLike(2, at(2), { players: { data: [guestLike('あき_1.x')] } })]);
    await through(site);
    const [one, two] = (await Promise.all(site.runs.map(readOf))) as [Readable, Readable];
    const name = { ja: 'あき_1.x', romaji: 'あき_1.x' };
    expect(await hideRecord(CUTS, db, BY, one.record, NOW + 1)).toStrictEqual({ hidden: true });
    expect(await shownRecord(db, one.record)).toBeNull();
    expect(await showRecord(CUTS, db, BY, { id: one.record, revision: 1 }, NOW + 2)).toStrictEqual({ shown: true });
    // 編成は、足せる（聖遺物は、任意の部分なので、足せない）。
    const full = contentLike().content.team;
    const { team } = joinContent(withoutParts(splitContent(contentLike().content), ['artifacts']));
    expect(await fixRecord(CUTS, db, BY, { id: one.record, revision: 1 }, { ...one.content, team: full }, NOW + 3)).toBe('unfit');
    expect(await fixRecord(CUTS, db, BY, { id: one.record, revision: 1 }, { ...one.content, team }, NOW + 3)).toStrictEqual({ fixed: { revision: 2 } });
    expect(await shownRecord(db, one.record)).toMatchObject({ content: { team }, source: one.source });
    expect(await listRecordsOf(CUTS, db, BY, { id: one.runner, state: 'shown', after: null })).toMatchObject({ runner: { id: one.runner, name }, accountId: null, seat: false, totals: { shown: 2, hidden: 0, dropped: 0 } });
    expect(await hideRecordsOf(CUTS, db, BY, one.runner, NOW + 4)).toStrictEqual({ hidden: 2 });
    expect(await listHiddenRunners(CUTS, db, BY)).toMatchObject({ runners: [{ runner: { id: one.runner }, accountId: null, hidden: 2 }], total: 1 });
    expect(await renameRunner(CUTS, db, BY, { id: one.runner, seen: name as never, name: nameLike('Aki') }, NOW + 5)).toMatchObject({ renamed: { name: nameLike('Aki') } });
    expect(await showRecord(CUTS, db, BY, { id: two.record, revision: 1 }, NOW + 6)).toStrictEqual({ shown: true });
    expect(await shownRecord(db, two.record)).toMatchObject({ runners: [{ name: nameLike('Aki') }], source: two.source });
  });

  test('編成の無い、飯ありの区分の記録も、管理者が直せる', async () => {
    const food = runLike(1, at(1), { category: LOW, values: { ...LOW_VALUES, '5lyvopjl': '1928y08q' } });
    await through(fakeSrc([food]));
    const { record, content } = await readOf(food);
    expect(content.rules).toMatchObject({ category: { conditions: { food: true } } });
    expect(await fixRecord(CUTS, db, BY, { id: record, revision: 1 }, { ...content, date: '2026-11-19' as never }, NOW + 1)).toStrictEqual({ fixed: { revision: 2 } });
  });

  test('消すと、記録は消え、走者は、1日に1回の後始末で消える（ほかの記録があれば、残る。アカウントのある走者は、記録が無くても残る）。消した走りは、もう並ばない', async () => {
    await runnerPerson(db, 'acc-1', 'discord-1', 'Aki');
    const site = fakeSrc([1, 2, 6].map((n) => runLike(n, at(n))));
    await through(site);
    const reads = await Promise.all(site.runs.map(readOf));
    const left = async () => (await rows(`SELECT romaji FROM runners ORDER BY romaji`)).map((row) => row['romaji']);
    for (const n of [0, 1]) expect(await eraseRecord(CUTS, db, BY, String(reads[n]?.record), NOW + 1)).toStrictEqual({ erased: true });
    expect(await left()).toStrictEqual(['Aki', 'Runner 1', 'Runner 2']);
    await sweepUnlinked(db);
    expect([await left(), await recordIds()]).toStrictEqual([['Aki', 'Runner 1'], [reads[2]?.record]]);
    expect((await look(site)).runs).toStrictEqual([]);
    expect(await placeOne(site, 1, (await lookOne(site, 1)).stamp)).toStrictEqual({ refused: 'erased' });
  });

  test('走者の後始末にも、1回の上限がある', async () => {
    await through(fakeSrc(runs(4)), [1, 2, 3, 4]);
    await db.prepare(`DELETE FROM records`).run();
    for (const count of [3, 2, 1]) {
      await sweepUnlinked(db, 1);
      expect((await rows(`SELECT id FROM runners`)).length).toBe(count);
    }
  });
});

test('文の数と、読む・書く行の数（記録 1,000 件・切ったものの記録があるときの、20 件の1回）', async () => {
  const site = fakeSrc(runs(1_025));
  await db.batch([
    db.prepare(`WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1000) INSERT INTO records (id, core, extras, board, total_ms, video, link, revision, published_at, changed_at) SELECT 'x' || i, '{}', '{}', 'b', 1, 'v' || i, IIF(i % 100 = 0, 'https://example.com/' || i, NULL), 1, 1, 1 FROM n`),
    db.prepare(`INSERT INTO src_state (one, seen_until, position) VALUES (1, ${at(1_000)}, 1000)`),
  ]);
  const seen = { statements: 0, read: 0, written: 0 };
  const batch = async <T>(statements: D1PreparedStatement[]) => {
    const all = await env.DB.batch<T>(statements);
    for (const { meta } of all) Object.assign(seen, { statements: seen.statements + 1, read: seen.read + meta.rows_read, written: seen.written + meta.rows_written });
    return all;
  };
  const single = (statement: D1PreparedStatement): SharedStatement => ({
    bind: (...values) => single(statement.bind(...values)),
    first: async <T>() => (await batch<T>([statement]))[0]?.results[0] ?? null,
    all: async <T>() => ({ results: (await batch<T>([statement]))[0]?.results ?? [] }),
    run: () => batch([statement]),
  });
  // まとめて送る文は、`bind` のあとのものが来るので、そのまま、元の文を覚えておく。
  const real = new WeakMap<object, D1PreparedStatement>();
  const kept = (statement: D1PreparedStatement): SharedStatement => {
    const one = { ...single(statement), bind: (...values: unknown[]) => kept(statement.bind(...values)) };
    real.set(one, statement);
    return one;
  };
  const counted: SharedDb = { prepare: (sql) => kept(env.DB.prepare(sql)), batch: (statements) => batch(statements.map((one) => real.get(one) as D1PreparedStatement)) };
  const totals = () => {
    const total = { ...seen };
    Object.assign(seen, { statements: 0, read: 0, written: 0 });
    return total;
  };
  const looked = await look(site, NOW, counted);
  const seeing = totals();
  expect(await take(site, looked.stamp, looked.runs.map((run) => run.id), { on: counted })).toMatchObject({ left: [] });
  const placing = totals();
  expect([looked.runs.length, seeing.statements, seeing.written, placing.statements]).toStrictEqual([SRC_PAGE - 2, 2, 0, 8]);
  // 記録の全部（1,000 件）を、走りごとには、読まない。
  expect([seeing.read < 100, placing.read < 1_500, placing.written < 300]).toStrictEqual([true, true, true]);
});
