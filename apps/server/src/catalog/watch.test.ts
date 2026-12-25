import { type CatalogEntry, type CatalogFacts, catalogEntrySchema, catalogOf } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';
import { stopsBy, unsureBy } from '../fake-stops.ts';
import type { Admin } from '../login/admin.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { approvedCatalog, factsText, readCatalog } from './entries.ts';
import { fakeData, fakeSource, NEW_CHARACTER, NEW_SET, NEW_WEAPON } from './fake-source.ts';
import { CATALOG_EVERY_MS, CATALOG_WATCH_NAME, type CatalogBindings, CHANGES_MAX, checkNow, isDue, look, SOURCE_MAX_BYTES, visitCatalog } from './watch.ts';

// 取得元を見に行き、表と違うものを、確認待ちに並べる（DK-0101）。取得元は、作り物。共有のデータと、入れ物は、試験の実行環境の本物。

const db: SharedDb = env.DB;
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

type Row = { kind: string; key: string; entry: string | null; found: string | null; found_at: number | null; declined_at: number | null };
const rows = async () => (await db.prepare(`SELECT * FROM catalog_entries ORDER BY kind, key`).all<Row>()).results;
const state = () => db.prepare(`SELECT checked_at, failure, failed_at, missing, unreadable FROM catalog_state`).first();
const found = (facts: CatalogFacts, at: number): Row => ({ kind: facts.kind, key: facts.key, entry: null, found: factsText(facts), found_at: at, declined_at: null });
const seenAt = (at: number, rest: object = {}) => ({ checked_at: at, failure: null, failed_at: null, missing: '[]', unreadable: '[]', ...rest });
const inBase = (key: string): CatalogEntry => CATALOG_BASE.find((entry) => entry.key === key) as CatalogEntry;
const renamed = (key: string, ja: string): CatalogEntry => ({ ...inBase(key), name: { ...inBase(key).name, ja } }) as CatalogEntry;
/** その行の並びの取得元を、見に行く。 */
const lookAt = (at: number, ...more: readonly (CatalogEntry | CatalogFacts)[]) => look(db, fakeSource(fakeData(...more)).get, at);
const approve = (entry: CatalogEntry) => db.prepare(`INSERT INTO catalog_entries (kind, key, entry) VALUES (?1, ?2, ?3) ON CONFLICT (kind, key) DO UPDATE SET entry = excluded.entry, found = NULL, found_at = NULL`).bind(entry.kind, entry.key, JSON.stringify(entry)).run();

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  for (const table of ['catalog_entries', 'catalog_state']) await db.prepare(`DELETE FROM ${table}`).run();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('並べる', () => {
  test('はじめの表と同じなら、何も並べない。見終えた時刻が残る', async () => {
    expect(await lookAt(NOW)).toBeNull();
    expect(await rows()).toStrictEqual([]);
    expect(await state()).toStrictEqual(seenAt(NOW));
  });

  test('新しいものは、確認待ちに並ぶ。表は、変わらない。2度め・同時に見に行っても、見つけた時刻は、はじめのまま', async () => {
    const before = await approvedCatalog(db);
    expect(await Promise.all([lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, NEW_SET), lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, NEW_SET)])).toStrictEqual([null, null]);
    const waiting = [found(NEW_SET, NOW), found(NEW_CHARACTER, NOW), found(NEW_WEAPON, NOW)];
    expect(await rows()).toStrictEqual(waiting);
    await lookAt(NOW + HOUR, NEW_CHARACTER, NEW_WEAPON, NEW_SET);
    expect(await rows()).toStrictEqual(waiting);
    expect(await approvedCatalog(db)).toStrictEqual(before);
    expect((await readCatalog(db)).catalog.character(NEW_CHARACTER.key as never)).toBeNull();
  });

  test('名前だけが変わったら、前の中身のまま、変わったことが並ぶ。もとに戻れば、外れる', async () => {
    await lookAt(NOW, renamed('10000089', '別の名前'));
    expect(await rows()).toStrictEqual([found(renamed('10000089', '別の名前'), NOW)]);
    expect((await readCatalog(db)).catalog.character('10000089' as never)?.name.ja).toBe('フリーナ');
    await lookAt(NOW + 1, renamed('10000089', 'もっと別の名前'));
    expect(await rows()).toStrictEqual([found(renamed('10000089', 'もっと別の名前'), NOW + 1)]);
    await lookAt(NOW + 2);
    expect(await rows()).toStrictEqual([]);
  });

  test('承認したものは、もう並ばない。承認したあとに、中身が変われば、並ぶ（承認した中身は、そのまま）', async () => {
    const entry = catalogEntrySchema.parse({ ...NEW_CHARACTER, cost: 'limited5' });
    await lookAt(NOW, NEW_CHARACTER);
    await approve(entry);
    await lookAt(NOW + 1, NEW_CHARACTER);
    expect((await rows()).map((row) => row.found)).toStrictEqual([null]);
    const changed = { ...NEW_CHARACTER, name: { ja: '直した名前', en: 'Test Person' } } as CatalogFacts;
    await lookAt(NOW + 2, changed);
    expect(await rows()).toStrictEqual([{ ...found(changed, NOW + 2), entry: JSON.stringify(entry) }]);
    await lookAt(NOW + 3, NEW_CHARACTER);
    expect(await rows()).toStrictEqual([{ ...found(changed, 0), entry: JSON.stringify(entry), found: null, found_at: null }]);
  });

  test('断ったものは、断ったまま。中身が変わったときだけ、もう1度、確認待ちに戻る', async () => {
    await lookAt(NOW, NEW_WEAPON);
    await db.prepare(`UPDATE catalog_entries SET declined_at = ?`).bind(NOW + 1).run();
    await lookAt(NOW + 2, NEW_WEAPON);
    expect(await rows()).toStrictEqual([{ ...found(NEW_WEAPON, NOW), declined_at: NOW + 1 }]);
    const changed = { ...NEW_WEAPON, rarity: 5 } as CatalogFacts;
    await lookAt(NOW + 3, changed);
    expect(await rows()).toStrictEqual([found(changed, NOW + 3)]);
  });

  test('置いてある文字の並びが違っても（前の版のコードが書いた）、中身が同じなら、触らない', async () => {
    const { kind, key, ...rest } = NEW_WEAPON as unknown as Record<string, unknown>;
    await db.prepare(`INSERT INTO catalog_entries (kind, key, found, found_at, declined_at) VALUES ('weapon', '11999', ?, ?, ?)`).bind(JSON.stringify({ ...rest, key, kind }), NOW, NOW + 1).run();
    await lookAt(NOW + 2, NEW_WEAPON);
    expect(await rows()).toMatchObject([{ found_at: NOW, declined_at: NOW + 1 }]);
  });

  test('読めない行は、番号だけが、様子に残る。ほかは、並ぶ', async () => {
    const data = fakeData(NEW_CHARACTER, NEW_WEAPON);
    (data.weapons['11999'] ?? {})['Rarity'] = 9;
    expect(await look(db, fakeSource(data).get, NOW)).toBeNull();
    expect((await rows()).map((row) => row.key)).toStrictEqual(['10000999']);
    expect(await state()).toStrictEqual(seenAt(NOW, { unreadable: '["weapon:11999"]' }));
  });

  test('はじめの表のものの、変わった名前を承認したら、もう並ばない', async () => {
    const entry = renamed('10000089', '別の名前');
    await lookAt(NOW, entry);
    await approve(entry);
    await lookAt(NOW + 1, entry);
    expect((await rows()).map((row) => row.found)).toStrictEqual([null]);
  });

  test('重なって見に行って、あとの回が、同じ中身を並べ直しても、見つけた時刻と、断ったことは、残る', async () => {
    const late: SharedDb = {
      prepare: (sql) => db.prepare(sql),
      batch: async (statements) => {
        // この回が、表を読んでから、書くまでのあいだに、ほかの回が並べて、管理者が断った。
        await lookAt(NOW, NEW_WEAPON);
        await db.prepare(`UPDATE catalog_entries SET declined_at = ?`).bind(NOW + 1).run();
        return db.batch(statements as Parameters<typeof db.batch>[0]);
      },
    };
    expect(await look(late, fakeSource(fakeData(NEW_WEAPON)).get, NOW + 2)).toBeNull();
    expect(await rows()).toStrictEqual([{ ...found(NEW_WEAPON, NOW), declined_at: NOW + 1 }]);
  });

  test('並べる数は、上限ちょうどまで', async () => {
    const many = (count: number) => Array.from({ length: count }, (_, i) => ({ ...NEW_WEAPON, key: `1${1000 + i}`, name: { ja: `剣${i}`, en: `Sword ${i}` } }) as unknown as CatalogFacts);
    expect(await lookAt(NOW, ...many(CHANGES_MAX + 1))).toBe('jump');
    expect(await rows()).toStrictEqual([]);
    expect(await lookAt(NOW + 1, ...many(CHANGES_MAX))).toBeNull();
    expect(await rows()).toHaveLength(CHANGES_MAX);
  });
});

describe('取得元がおかしいとき：何も並べず、表は前のまま、様子に残る', () => {
  test('少し消えても（1割まで）、表からは消さず、番号を残す。新しいものは、並ぶ', async () => {
    const data = fakeData(NEW_SET);
    delete data.avatars['10000089'];
    delete data.relics.Sets['15001'];
    expect(await look(db, fakeSource(data).get, NOW)).toBeNull();
    expect(await state()).toStrictEqual(seenAt(NOW, { missing: '["character:10000089","artifactSet:15001"]' }));
    expect((await rows()).map((row) => row.key)).toStrictEqual(['15999']);
    const { catalog } = await readCatalog(db);
    expect([catalog.character('10000089' as never)?.name.ja, catalog.artifactSet('15001' as never)?.name.ja]).toStrictEqual(['フリーナ', '剣闘士のフィナーレ']);
  });

  test('確認待ちのものと、断ったものが、取得元から消えても、残す。番号は、表のものより先に、様子に出る。消えた数には、数えない', async () => {
    await lookAt(NOW, NEW_CHARACTER, NEW_WEAPON, NEW_SET);
    await db.prepare(`UPDATE catalog_entries SET declined_at = ? WHERE kind = 'weapon'`).bind(NOW + 1).run();
    const before = await rows();
    const data = fakeData(NEW_SET);
    delete data.avatars['10000089'];
    expect(await look(db, fakeSource(data).get, NOW + 2)).toBeNull();
    expect(await rows()).toStrictEqual(before);
    expect(await state()).toStrictEqual(seenAt(NOW + 2, { missing: '["character:10000999","weapon:11999","character:10000089"]' }));
    // 種類のどれかが、全部消えても（jump）、同じに出る。戻れば、消える。
    const setless = fakeData(NEW_CHARACTER, NEW_WEAPON);
    setless.relics.Sets = {};
    expect(await look(db, fakeSource(setless).get, NOW + 3)).toBe('jump');
    expect(JSON.parse(String((await state())?.['missing'])).slice(0, 2)).toStrictEqual(['artifactSet:15999', 'artifactSet:10001']);
    await lookAt(NOW + 4, NEW_CHARACTER, NEW_WEAPON, NEW_SET);
    expect(await state()).toStrictEqual(seenAt(NOW + 4));
  });

  test('表にあって、変わりを待っているものが、消えても、番号は、1度だけ出る', async () => {
    await lookAt(NOW, renamed('10000089', '別の名前'));
    expect(await rows()).toHaveLength(1);
    const gone = fakeData();
    delete gone.avatars['10000089'];
    expect(await look(db, fakeSource(gone).get, NOW + 1)).toBeNull();
    expect((await state())?.['missing']).toBe('["character:10000089"]');
  });

  test('消えた確認待ちのものが、どれだけ多くても、jump にしない（表のものは、消えていない）', async () => {
    const many = Array.from({ length: CHANGES_MAX }, (_, i) => ({ ...NEW_SET, key: `${16000 + i}`, name: { ja: `組${i}`, en: `Set ${i}` } }) as unknown as CatalogFacts);
    await lookAt(NOW, ...many);
    expect(await lookAt(NOW + 1)).toBeNull();
    expect([(await rows()).length, JSON.parse(String((await state())?.['missing'])).length]).toStrictEqual([CHANGES_MAX, 50]);
  });

  test('消えてよいのは、種類ごとに、ちょうど1割まで。様子に残す番号は、50 まで', async () => {
    const sets = CATALOG_BASE.filter(({ kind }) => kind === 'artifactSet');
    const without = (count: number) => {
      const data = fakeData();
      for (const { key } of sets.slice(0, count)) delete data.relics.Sets[key];
      return fakeSource(data).get;
    };
    const tenth = Math.floor(sets.length / 10);
    expect([await look(db, without(tenth), NOW), await look(db, without(tenth + 1), NOW + 1)]).toStrictEqual([null, 'jump']);
    expect(await look(db, without(sets.length), NOW + 2)).toBe('jump');
    expect(JSON.parse(String((await state())?.['missing']))).toStrictEqual(sets.slice(0, 50).map(({ key }) => `artifactSet:${key}`));
  });

  test('急に半分になった・名前が空になった・1種類だけが消えた、は jump', async () => {
    const half = fakeData(NEW_CHARACTER);
    for (const key of Object.keys(half.weapons).filter((_, i) => i % 2 === 0)) delete half.weapons[key];
    const nameless = fakeData(NEW_CHARACTER);
    nameless.locs['ja'] = {};
    const setless = fakeData(NEW_CHARACTER);
    setless.relics.Sets = {};
    for (const [i, data] of [half, nameless, setless].entries()) {
      expect(await look(db, fakeSource(data).get, NOW + i)).toBe('jump');
      expect(await rows()).toStrictEqual([]);
      expect(await state()).toMatchObject({ checked_at: null, failure: 'jump', failed_at: NOW });
    }
  });

  const odd: readonly (readonly [string, 'unreachable' | 'broken', () => Response | Promise<Response>])[] = [
    ['つながらない', 'unreachable', () => Promise.reject(new TypeError('no network'))],
    ['404', 'unreachable', () => new Response('404: Not Found', { status: 404 })],
    ['500', 'unreachable', () => new Response('{}', { status: 500 })],
    ['ほかの所へ移す答え', 'unreachable', () => new Response(null, { status: 302, headers: { Location: 'https://example.com/' } })],
    ['大きすぎる', 'unreachable', () => new Response(new Uint8Array(SOURCE_MAX_BYTES + 1))],
    ['途中で切れた流れ', 'unreachable', () => new Response(new ReadableStream({ pull: (controller) => controller.error(new Error('cut')) }))],
    ['JSON でない', 'broken', () => new Response('<html></html>')],
    ['途中で切れた JSON', 'broken', () => new Response('{"a": {')],
    ['上の作りが違う', 'broken', () => new Response('[]')],
    ['空', 'broken', () => new Response('')],
  ];
  test.each(odd)('4つのうち、どの1つでも、%s → %s', async (_name, failure, answer) => {
    for (const file of ['avatars', 'weapons', 'relics', 'locs'] as const) {
      const { get } = fakeSource(fakeData(NEW_CHARACTER), { [file]: answer });
      expect(await look(db, get, NOW), file).toBe(failure);
    }
    expect(await rows()).toStrictEqual([]);
    expect(await state()).toStrictEqual({ checked_at: null, failure, failed_at: NOW, missing: null, unreadable: null });
  });

  test('落ち始めた時刻は、続けて落ちるあいだ、はじめのまま。見終えた時刻は、残る。直れば、消える', async () => {
    const down = fakeSource(fakeData(), { locs: () => new Response(null, { status: 503 }) });
    const text = fakeSource(fakeData(), { locs: () => new Response('x') });
    await lookAt(NOW);
    await look(db, down.get, NOW + 1);
    await look(db, text.get, NOW + 2);
    expect(await state()).toStrictEqual(seenAt(NOW, { failure: 'broken', failed_at: NOW + 1 }));
    await lookAt(NOW + 3);
    expect(await state()).toStrictEqual(seenAt(NOW + 3));
  });

  test('共有のデータの側で落ちたら、投げる（取得元のせいにしない）。何も、半分にならない', async () => {
    const failing: SharedDb = { prepare: (sql) => db.prepare(sql), batch: () => Promise.reject(new Error('down')) };
    await expect(look(failing, fakeSource(fakeData(NEW_CHARACTER)).get, NOW)).rejects.toThrow('down');
    expect([await rows(), await state()]).toStrictEqual([[], null]);
  });
});

test('取得元に送るのは、4つの決まったアドレスと、決まったヘッダーだけ', async () => {
  const { asked, get } = fakeSource(fakeData());
  await look(db, get, NOW);
  expect(asked.map(({ url }) => url)).toStrictEqual(['avatars', 'weapons', 'relics', 'locs'].map((file) => `https://raw.githubusercontent.com/EnkaNetwork/API-docs/master/store/gi/${file}.json`));
  for (const { init } of asked) expect(init).toStrictEqual({ headers: { Accept: 'application/json', 'User-Agent': 'game-catalog-check/1.0' }, redirect: 'manual', signal: expect.any(AbortSignal) });
});

test('見に行く時：見終えたことが無ければ、いつでも。1時間ごとの声かけなら、6回め。落ちた回は、数えない', async () => {
  expect(await isDue(db, NOW)).toBe(true);
  await look(db, fakeSource(fakeData(), { avatars: () => new Response('x') }).get, NOW);
  expect(await isDue(db, NOW + 1)).toBe(true);
  await lookAt(NOW);
  // 声かけは、少しずれる。
  expect([1, 2, 3, 4, 5, 6].map((hours) => NOW + hours * HOUR - 60_000).map((at) => at - NOW >= CATALOG_EVERY_MS)).toStrictEqual([false, false, false, false, false, true]);
  expect([await isDue(db, NOW + CATALOG_EVERY_MS - 1), await isDue(db, NOW + CATALOG_EVERY_MS)]).toStrictEqual([false, true]);
});

describe('表の版', () => {
  test('中身から決まる。同じ中身なら、同じ。1つでも違えば、違う。取り消せば、もとの版', async () => {
    const first = (await approvedCatalog(db)).version;
    expect(first).toMatch(/^[0-9a-f]{16}$/);
    const entry = catalogEntrySchema.parse({ ...NEW_CHARACTER, cost: 'limited5' });
    await approve(entry);
    const second = await approvedCatalog(db);
    expect(second.entries).toStrictEqual([entry]);
    await approve({ ...entry, cost: 'standard5' } as CatalogEntry);
    const third = (await approvedCatalog(db)).version;
    expect(new Set([first, second.version, third]).size).toBe(3);
    await db.prepare(`DELETE FROM catalog_entries`).run();
    expect((await approvedCatalog(db)).version).toBe(first);
  });

  test('はじめの表の中身も、版に入る（作り直したら、承認が同じでも、版が変わる）', async () => {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([CATALOG_BASE, []]))));
    expect((await approvedCatalog(db)).version).toBe(Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join(''));
  });

  test('サーバーの計算が引く表は、画面が、はじめの表に答えを重ねた表と、同じ（版も）', async () => {
    await approve(catalogEntrySchema.parse({ ...NEW_CHARACTER, cost: 'limited5' }));
    await approve({ ...inBase('10000089'), cost: 'standard5' } as CatalogEntry);
    const [server, answer] = [await readCatalog(db), await approvedCatalog(db)];
    const device = catalogOf(CATALOG_BASE, answer.entries);
    expect(server.version).toBe(answer.version);
    for (const kind of ['characters', 'weapons', 'artifactSets'] as const) expect(server.catalog[kind]).toStrictEqual(device[kind]);
    expect([server.catalog.costs.character('10000999' as never), server.catalog.costs.character('10000089' as never)]).toStrictEqual(['limited5', 'standard5']);
  });

  test('読めない行（新しい版のコードが書いた形）は、飛ばす。ほかは、答える', async () => {
    const entry = catalogEntrySchema.parse({ ...NEW_WEAPON, cost: 'other' });
    await approve(entry);
    await db.prepare(`INSERT INTO catalog_entries (kind, key, entry) VALUES ('pet', '1', '{"kind":"pet"}'), ('weapon', '2', 'nope')`).run();
    expect((await approvedCatalog(db)).entries).toStrictEqual([entry]);
  });
});

describe('入れ物（CatalogWatch）', () => {
  const BY = { account: 'acc-admin' } as Admin;
  const bindings = env as unknown as CatalogBindings;

  test('見に行く時だけ、取りに行く。今すぐ、なら、いつでも', async () => {
    const { asked, get } = fakeSource(fakeData(NEW_CHARACTER));
    vi.stubGlobal('fetch', get);
    await visitCatalog(bindings, stopsBy(), NOW);
    expect(asked).toHaveLength(4);
    await visitCatalog(bindings, stopsBy(), NOW + HOUR);
    expect(asked).toHaveLength(4);
    expect(await checkNow(bindings, BY, NOW + HOUR)).toBeNull();
    expect(asked).toHaveLength(8);
    expect(await rows()).toStrictEqual([found(NEW_CHARACTER, NOW)]);
  });

  test('取得元の側で落ちたら、訳を返す（投げない）。共有のデータの側で落ちたら、決まった文だけを投げる', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new Error('secret-9f3c')));
    await visitCatalog(bindings, stopsBy(), NOW);
    expect(await checkNow(bindings, BY, NOW)).toBe('unreachable');
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    await db.prepare(`ALTER TABLE catalog_state RENAME TO catalog_state_away`).run();
    try {
      const thrown = await runInDurableObject(env.CATALOG.get(env.CATALOG.idFromName(CATALOG_WATCH_NAME)), (instance) =>
        instance.visit(NOW, false).then(
          () => null,
          (caught: unknown) => caught,
        ),
      );
      expect(String(thrown)).toBe('Error: failed');
      expect(error.mock.calls[0]?.[0]).toBe('catalog failed');
      expect(JSON.stringify(error.mock.calls)).not.toContain('catalog_state');
    } finally {
      await db.prepare(`ALTER TABLE catalog_state_away RENAME TO catalog_state`).run();
    }
  });

  test('止めているあいだ・あとでよいものを休んでいるあいだ・この機能を止めているあいだは、声をかけない。縛りが無ければ、投げる', async () => {
    const visited: string[] = [];
    const CATALOG = { idFromName: (name: string) => name, get: () => ({ visit: async () => (visited.push('visit'), null) }) };
    for (const HALT of ['all', 'site', 'later', 'catalog', 'unreadable value']) await visitCatalog({ CATALOG }, stopsBy(HALT), NOW);
    for (const names of [['site'], ['catalog'], ['sync', 'catalog'], ['unknown']]) await visitCatalog({ CATALOG }, stopsBy(undefined, names), NOW);
    // 分からない回も、声をかけない。
    for (const HALT of [undefined, 'sync', 'site']) await visitCatalog({ CATALOG }, unsureBy(HALT), NOW);
    expect(visited).toStrictEqual([]);
    for (const HALT of [undefined, 'off', 'sync']) await visitCatalog({ CATALOG }, stopsBy(HALT), NOW);
    await visitCatalog({ CATALOG }, stopsBy(undefined, ['sync']), NOW);
    expect(visited).toHaveLength(4);
    await expect(visitCatalog({}, stopsBy(), NOW)).rejects.toThrow('not bound');
  });
});
