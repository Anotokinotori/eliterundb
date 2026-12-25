import { env, evictDurableObject, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { CUT_SCHEMA, type CutLog } from './cut-log.ts';
import { type Cut, CUT_KEEP_MS, CUT_KINDS, CUT_LOG_NAME, type CutKind, TOPIC_OF } from './cuts.ts';

// 切ったもの・消したものの記録の、入れ物（DK-0083）。試験の実行環境の、本物の Durable Object。

const NOW = 1_800_000_000_000;
let run = 0;
let log: DurableObjectStub<CutLog>;
const cut = (kind: CutKind, id: string, at: number, until: number | null = null): Cut => ({ kind, id, at, until });
const all = async (): Promise<Cut[]> => [...(await log.list())];

beforeEach(() => {
  run += 1;
  log = env.CUTS.get(env.CUTS.idFromName(`cut-log-${run}`));
});

afterEach(() => {
  vi.restoreAllMocks();
});

test('Worker の設定の縛り（CUTS）が、この入れ物のクラス。名前は、決めた1つ（変えると、前の記録を、読まなくなる）', async () => {
  expect(CUT_LOG_NAME).toBe('cuts');
  expect(await env.CUTS.get(env.CUTS.idFromName(CUT_LOG_NAME)).list()).toStrictEqual([]);
});

describe('入れる（note）', () => {
  test('種類・番号・時刻・期限（走者の結び付きだけは、相手も）が、残る。事がらごとに、1行（同じ番号でも、事がらが違えば、別の行）', async () => {
    const cuts = [cut('revoke', 'a', NOW), cut('withdraw', 'a', NOW + 1, NOW + 9), cut('copy-erase', 'a', NOW + 2), cut('suspend', 'a', NOW + 3, NOW + 8), cut('suspend', 'b', NOW + 4), { ...cut('runner-link', 'p', NOW + 5), other: 'a' }];
    await log.note(cuts);
    expect(await all()).toStrictEqual(cuts);
    const columns = await runInDurableObject(log, (_instance, state) => state.storage.sql.exec<{ name: string }>(`SELECT name FROM pragma_table_info('cuts')`).toArray().map((column) => column.name));
    expect(columns).toStrictEqual(['topic', 'id', 'kind', 'at', 'until', 'other']);
    // 相手も、時刻の新しいほうに、置き換わる（外したときは、無くなる）。
    await log.note([{ ...cut('runner-link', 'p', NOW + 4), other: 'b' }]);
    expect((await all()).find((one) => one.id === 'p')?.other).toBe('a');
    await log.note([cut('runner-part', 'p', NOW + 6)]);
    expect((await all()).find((one) => one.id === 'p')).toStrictEqual(cut('runner-part', 'p', NOW + 6));
  });

  test('新しい時刻のものだけが、書き換える。同じ時刻・古い時刻は、何も変えない（何回入れても・順が入れ替わっても、同じ）', async () => {
    const [older, newer] = [cut('suspend', 'a', NOW, null), cut('suspend', 'a', NOW + 1, NOW + 5)];
    await log.note([older]);
    await log.note([cut('suspend', 'a', NOW, NOW + 99)]);
    expect(await all()).toStrictEqual([older]);
    await log.note([newer]);
    await log.note([older]);
    await log.note([newer]);
    expect(await all()).toStrictEqual([newer]);
    // 1回の中で、順が逆でも、同じ。
    await log.note([cut('suspend', 'b', NOW + 1, 7), cut('suspend', 'b', NOW, null)]);
    expect((await all()).find((one) => one.id === 'b')).toStrictEqual(cut('suspend', 'b', NOW + 1, 7));
  });

  test('退会の、置く・取り消すは、新しいほうが残る', async () => {
    await log.note([cut('withdraw', 'a', NOW, NOW + 7)]);
    await log.note([cut('stay', 'a', NOW + 1)]);
    expect(await all()).toStrictEqual([cut('stay', 'a', NOW + 1)]);
    await log.note([cut('withdraw', 'a', NOW + 2, NOW + 9)]);
    await log.note([cut('stay', 'a', NOW + 2)]);
    expect(await all()).toStrictEqual([cut('withdraw', 'a', NOW + 2, NOW + 9)]);
  });

  test('記録の、取り下げる・戻すは、新しいほうが残る。消し始めた（record-erase）は、時刻によらず勝ち、ほかの種類では、書き換わらない。走者を消した記録・ほかの事がらは、別の行', async () => {
    await log.note([cut('record-drop', 'a', NOW), cut('record-hide', 'a', NOW), cut('record-narrow', 'a', NOW), cut('record-fix', 'a', NOW), cut('runner-erase', 'a', NOW)]);
    await log.note([cut('record-return', 'a', NOW + 1)]);
    const life = async () => (await all()).filter((one) => TOPIC_OF[one.kind] === 'record-life');
    expect(await life()).toStrictEqual([cut('record-return', 'a', NOW + 1)]);
    expect(await all()).toHaveLength(5);
    await log.note([cut('record-erase', 'a', NOW - 9)]);
    await log.note([cut('record-drop', 'a', NOW + 5), cut('record-return', 'a', NOW + 6)]);
    expect(await life()).toStrictEqual([cut('record-erase', 'a', NOW - 9)]);
    await log.note([cut('record-erase', 'a', NOW + 7), cut('runner-erase', 'a', NOW + 7)]);
    expect((await all()).filter(({ at }) => at === NOW + 7).map(({ kind }) => kind).sort()).toStrictEqual(['record-erase', 'runner-erase']);
  });

  test('消し始めた（erase）は、時刻によらず勝ち、ほかの種類では、書き換わらない', async () => {
    await log.note([cut('withdraw', 'a', NOW + 5, NOW + 9)]);
    await log.note([cut('erase', 'a', NOW)]);
    expect(await all()).toStrictEqual([cut('erase', 'a', NOW)]);
    await log.note([cut('stay', 'a', NOW + 6), cut('withdraw', 'a', NOW + 7, NOW + 8)]);
    expect(await all()).toStrictEqual([cut('erase', 'a', NOW)]);
    // やり直した分は、時刻が進む（残す長さを、数え直す）。古い分では、戻らない。
    await log.note([cut('erase', 'a', NOW + 8)]);
    await log.note([cut('erase', 'a', NOW + 7)]);
    expect(await all()).toStrictEqual([cut('erase', 'a', NOW + 8)]);
  });

  test('1つが入らなければ、その回の分は、どれも入らない。落ちたことは、決まった語と、位置だけ。値は、出さない', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const caught = await runInDurableObject(log, (instance) => {
      try {
        instance.note([cut('revoke', 'a', NOW), { ...cut('revoke', 'secret-id', NOW), at: 'secret-at' as unknown as number }]);
        return null;
      } catch (thrown) {
        return String(thrown);
      }
    });
    expect(caught).toBe('Error: failed');
    expect(await all()).toStrictEqual([]);
    expect(error.mock.calls[0]?.[0]).toBe('cut log failed');
    expect(JSON.stringify(error.mock.calls)).not.toContain('secret');
  });
});

describe('消す（drop・sweep）', () => {
  test('drop：その相手の、その事がらだけ。時刻が、渡した時刻までのもの', async () => {
    await log.note([cut('suspend', 'a', NOW), cut('revoke', 'a', NOW), cut('suspend', 'b', NOW)]);
    await log.drop('suspension', 'a', NOW - 1);
    expect(await all()).toHaveLength(3);
    await log.drop('suspension', 'a', NOW);
    await log.drop('suspension', 'a', NOW);
    expect(await all()).toStrictEqual([cut('revoke', 'a', NOW), cut('suspend', 'b', NOW)]);
  });

  test('sweep：残す長さの過ぎたもの（ちょうども）と、期限の過ぎた止め（ちょうども）。退会の消す時刻は、見ない', async () => {
    await log.note([cut('revoke', 'old', NOW), cut('revoke', 'new', NOW + 1), cut('suspend', 'ended', NOW + 1, NOW + 50), cut('suspend', 'going', NOW + 1, NOW + 51), cut('suspend', 'ban', NOW + 1), cut('withdraw', 'due', NOW + 1, NOW + 2)]);
    await log.sweep(NOW, NOW + 50);
    expect((await all()).map((one) => one.id).sort()).toStrictEqual(['ban', 'due', 'going', 'new']);
  });
});

test('どの種類も、事がらが決まっていて、退会の3つ・記録の取り下げの3つ・走者の結び付きの2つだけが、同じ事がら（1行を、書き換え合う）', () => {
  expect(TOPIC_OF).toStrictEqual({
    revoke: 'admission', suspend: 'suspension', withdraw: 'withdrawal', stay: 'withdrawal', erase: 'withdrawal', 'copy-erase': 'copy',
    'record-drop': 'record-life', 'record-return': 'record-life', 'record-erase': 'record-life', 'record-hide': 'record-shown', 'record-narrow': 'record-narrow', 'record-fix': 'record-content', 'runner-link': 'runner-link', 'runner-part': 'runner-link', 'runner-erase': 'runner', 'runner-name': 'runner-name', 'number-detach': 'number', 'site-stop': 'site',
  });
  expect(CUT_KINDS).toStrictEqual(Object.keys(TOPIC_OF));
});

describe('共有のデータの印（seen・saw。DK-0090）', () => {
  /** 復元の並びを、[戻した先, 戻した時刻, 開けたか] で。 */
  const seen = async () => {
    const { at, restores } = await log.seen();
    return [at, restores.map((one) => [one.to, one.at, one.opened])];
  };

  test('はじめは、無い。値は、進むだけ。復元の無い印は、並びを変えない', async () => {
    expect(await seen()).toStrictEqual([null, []]);
    for (const at of [NOW, NOW + 5, NOW + 2]) await log.saw({ at, to: null, restoredAt: null }, true);
    expect(await seen()).toStrictEqual([NOW + 5, []]);
  });

  test('開けているのを見た時刻は、別に覚える。止めているあいだの印では、進まない。戻らない', async () => {
    const openAt = async () => (await log.seen()).openAt;
    expect(await openAt()).toBeNull();
    await log.saw({ at: NOW, to: null, restoredAt: null }, false);
    expect(await openAt()).toBeNull();
    for (const [at, open, seenOpen] of [[NOW + 1, true, NOW + 1], [NOW + 9, false, NOW + 1], [NOW + 10, true, NOW + 10], [NOW + 5, true, NOW + 10]] as const) {
      await log.saw({ at, to: null, restoredAt: null }, open);
      expect(await openAt(), String(at)).toBe(seenOpen);
    }
    expect(await seen()).toStrictEqual([NOW + 10, []]);
  });

  test('復元を、1回分ずつ覚える（同じ復元は、何度見ても、1つ）。開けたのを見たら、どれも、開けたものにする。閉じても、戻らない', async () => {
    await log.saw({ at: NOW + 10, to: NOW, restoredAt: NOW + 10 }, false);
    await log.saw({ at: NOW + 11, to: NOW, restoredAt: NOW + 10 }, false);
    expect(await seen()).toStrictEqual([NOW + 11, [[NOW, NOW + 10, false]]]);
    await log.saw({ at: NOW + 12, to: NOW, restoredAt: NOW + 10 }, true);
    await log.saw({ at: NOW + 20, to: NOW + 15, restoredAt: NOW + 20 }, false);
    expect(await seen()).toStrictEqual([NOW + 20, [[NOW + 15, NOW + 20, false], [NOW, NOW + 10, true]]]);
  });

  test('開ける前に選び直したら、前の、まだ開けていない復元は、並びから消える。開けた復元は、消えない（捨てた期間は、開けるまで、覚えたまま）', async () => {
    await log.saw({ at: NOW + 10, to: NOW, restoredAt: NOW + 10 }, true);
    await log.saw({ at: NOW + 20, to: NOW - 5, restoredAt: NOW + 20 }, false);
    expect((await seen())[1]).toStrictEqual([[NOW - 5, NOW + 20, false], [NOW, NOW + 10, true]]);
    // 選び直した：開けた復元の、あとの時点へ。
    await log.saw({ at: NOW + 30, to: NOW + 15, restoredAt: NOW + 30 }, false);
    expect((await seen())[1]).toStrictEqual([[NOW + 15, NOW + 30, false], [NOW, NOW + 10, true]]);
    await log.saw({ at: NOW + 31, to: NOW + 15, restoredAt: NOW + 30 }, true);
    expect((await seen())[1]).toStrictEqual([[NOW + 15, NOW + 30, true], [NOW, NOW + 10, true]]);
  });

  test('開けたら、その復元の期間が、すっかり覆う、前の復元は、並びから消える。覆わないものは、残る', async () => {
    await log.saw({ at: NOW + 10, to: NOW, restoredAt: NOW + 10 }, true);
    await log.saw({ at: NOW + 20, to: NOW + 10, restoredAt: NOW + 20 }, true);
    expect((await seen())[1]).toStrictEqual([[NOW + 10, NOW + 20, true], [NOW, NOW + 10, true]]);
    await log.saw({ at: NOW + 30, to: NOW + 9, restoredAt: NOW + 30 }, true);
    expect((await seen())[1]).toStrictEqual([[NOW + 9, NOW + 30, true], [NOW, NOW + 10, true]]);
    await log.saw({ at: NOW + 40, to: NOW, restoredAt: NOW + 40 }, true);
    expect((await seen())[1]).toStrictEqual([[NOW, NOW + 40, true]]);
  });

  test('残す長さの過ぎた復元は、消す。消したあとに、共有のデータの印が、まだ持っていても、足し直さない', async () => {
    await log.saw({ at: NOW, to: NOW - 5, restoredAt: NOW }, true);
    const later = NOW + CUT_KEEP_MS;
    await log.sweep(later - 1 - CUT_KEEP_MS, later - 1);
    expect((await seen())[1]).toHaveLength(1);
    await log.sweep(later - CUT_KEEP_MS, later);
    await log.saw({ at: later, to: NOW - 5, restoredAt: NOW }, true);
    expect(await seen()).toStrictEqual([later, []]);
  });
});

describe('利用者1人分の入れ物を、前の時点に戻した分（DK-0094）', () => {
  const start = (store: string, at: number) => log.startCopyRestore(store, { at, to: at - 10, erasedAt: null });
  const rows = async (store: string) => (await log.copyRestores(store)).map(({ at, undo, outcome, openedAt }) => [at, undo, outcome, openedAt]);

  test('入れ物ごとに、新しい順。同じ番号は、書き換えない。印・結果・外した時刻を、あとから足す。戻らなかった分も、残る（外した時刻は、付かない）', async () => {
    await log.startCopyRestore('a', { at: NOW, to: NOW - 5, erasedAt: NOW - 9 });
    await log.startCopyRestore('a', { at: NOW, to: 1, erasedAt: null });
    expect(await log.copyRestores('a')).toStrictEqual([{ at: NOW, to: NOW - 5, erasedAt: NOW - 9, undo: null, outcome: null, openedAt: null }]);
    await start('a', NOW + 1);
    await start('b', NOW + 2);
    await log.undoOfCopyRestore('a', NOW, 'mark');
    await log.endCopyRestore('a', NOW, 'landed');
    await log.endCopyRestore('a', NOW + 1, 'stayed');
    await start('a', NOW + 3);
    await log.endCopyRestore('a', NOW + 3, 'broken');
    expect(await rows('a')).toStrictEqual([[NOW + 3, null, 'broken', null], [NOW + 1, null, 'stayed', null], [NOW, 'mark', 'landed', null]]);
    // 外した時刻は、まだ付いていない分にだけ、付く。ほかの入れ物には、付かない。
    await log.openCopyRestores('a', NOW + 4);
    await start('a', NOW + 5);
    await log.openCopyRestores('a', NOW + 6);
    expect(await rows('a')).toStrictEqual([[NOW + 5, null, null, NOW + 6], [NOW + 3, null, 'broken', NOW + 4], [NOW + 1, null, 'stayed', null], [NOW, 'mark', 'landed', NOW + 4]]);
    expect(await rows('b')).toStrictEqual([[NOW + 2, null, null, null]]);
  });

  test('掃除（sweep）は、決めた時刻までの分を、消す。結果の出ていない分は、消さない', async () => {
    await start('a', NOW - 1);
    await start('a', NOW);
    await start('a', NOW + 1);
    await start('b', NOW);
    await log.endCopyRestore('a', NOW - 1, 'stayed');
    await log.endCopyRestore('a', NOW, 'landed');
    await log.endCopyRestore('a', NOW + 1, 'landed');
    await log.sweep(NOW, NOW);
    expect([await rows('a'), await rows('b')]).toStrictEqual([[[NOW + 1, null, 'landed', null]], [[NOW, null, null, null]]]);
  });
});

test('表の形の版は、5つ（済んだ行は、書き換えない）。動き直しても、記録は残る', async () => {
  expect(CUT_SCHEMA).toStrictEqual([
    [`CREATE TABLE cuts (topic TEXT NOT NULL, id TEXT NOT NULL, kind TEXT NOT NULL, at INTEGER NOT NULL, until INTEGER, PRIMARY KEY (topic, id)) STRICT, WITHOUT ROWID`],
    [`CREATE TABLE pulse (id INTEGER PRIMARY KEY CHECK (id = 1), at INTEGER NOT NULL) STRICT`, `CREATE TABLE restores (back_at INTEGER PRIMARY KEY, back_to INTEGER NOT NULL, opened INTEGER NOT NULL) STRICT`],
    [`CREATE TABLE copy_restores (store TEXT NOT NULL, back_at INTEGER NOT NULL, back_to INTEGER NOT NULL, erased_at INTEGER, undo TEXT, outcome TEXT, opened_at INTEGER, PRIMARY KEY (store, back_at)) STRICT, WITHOUT ROWID`],
    [`ALTER TABLE pulse ADD COLUMN open_at INTEGER`],
    [`ALTER TABLE cuts ADD COLUMN other TEXT`],
  ]);
  await log.note([cut('revoke', 'a', NOW)]);
  await evictDurableObject(log);
  expect(await env.CUTS.get(env.CUTS.idFromName(`cut-log-${run}`)).list()).toStrictEqual([cut('revoke', 'a', NOW)]);
});
