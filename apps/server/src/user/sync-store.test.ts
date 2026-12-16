import {
  SYNC_LIMITS,
  itemKey,
  newServerMeta,
  type MemoryServer,
  type ServerItem,
  type ServerMeta,
  syncResponseSchema,
  type SyncRequest,
  type SyncResponse,
} from '@eliterundb/sync';
import { ROOMY, TEST_KINDS, exchange, newWorld, pass, remove, scramble, settleAll, write, type Trace, type World } from '@eliterundb/sync/testing';
import { env, runInDurableObject } from 'cloudflare:test';
import { describe, expect, it } from 'vitest';
import { SyncStore } from './sync-store.ts';

// 同期の入れ物（Durable Object の SQLite）が、模型（`@eliterundb/sync` の `memory.ts`）と同じ結果になることを確かめる（DK-0056）。
// 模型に行った操作の記録を、入れ物に流して、1手ごとに、答えと、持っている中身を見比べる。
// 決まりそのもの（何が残り、何が負けるか）は、`packages/sync` の試験が確かめている。

type Row = { kind: string; id: string; seq: number; value: string | null; deleted_at: number | null; field_seq: string };

/** 入れ物が持っている中身を、模型と同じ形で読む（試験が、表をじかに読む）。 */
function held(sql: SqlStorage): { meta: ServerMeta | null; items: ServerItem[] } {
  const ledger = sql.exec<{ body: string }>('SELECT body FROM sync_ledger').toArray();
  const rows = sql.exec<Row>('SELECT kind, id, seq, value, deleted_at, field_seq FROM sync_items ORDER BY kind, id').toArray();
  return {
    meta: ledger[0] === undefined ? null : (JSON.parse(ledger[0].body) as ServerMeta),
    items: rows.map((row) => ({
      kind: row.kind,
      id: row.id,
      seq: row.seq,
      value: row.value === null ? null : JSON.parse(row.value),
      deletedAt: row.deleted_at,
      fieldSeq: JSON.parse(row.field_seq),
    })),
  };
}

function expected(server: MemoryServer): { meta: ServerMeta; items: ServerItem[] } {
  const items = [...server.items.values()].sort((a, b) => (itemKey(a.kind, a.id) < itemKey(b.kind, b.id) ? -1 : 1));
  return { meta: server.meta, items };
}

/** 保存を、前の時点の中身に、置き換える（事業者の「前の時点に戻す」の代わり。試験が、表をじかに書く）。 */
function rewind(sql: SqlStorage, snapshot: MemoryServer): void {
  sql.exec('DELETE FROM sync_items');
  for (const item of snapshot.items.values()) {
    sql.exec(
      'INSERT INTO sync_items (kind, id, seq, value, deleted_at, field_seq) VALUES (?, ?, ?, ?, ?, ?)',
      item.kind,
      item.id,
      item.seq,
      item.value === null ? null : JSON.stringify(item.value),
      item.deletedAt,
      JSON.stringify(item.fieldSeq),
    );
  }
  sql.exec('INSERT INTO sync_ledger (id, body) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body', JSON.stringify(snapshot.meta));
}

let names = 0;
/** 新しい、空の入れ物の中で、`run` を動かす。 */
async function inStore<T>(run: (store: SyncStore, sql: SqlStorage) => T, purgeChunk?: number): Promise<T> {
  names += 1;
  const stub = env.USER.get(env.USER.idFromName(`test-${names}`));
  return runInDurableObject(stub, (_instance, state) => {
    const options = { kinds: TEST_KINDS, newEpoch: () => 'e0', ...(purgeChunk === undefined ? {} : { purgeChunk }) };
    return run(new SyncStore(state.storage, ROOMY, options), state.storage.sql);
  });
}

/** 記録のうち、サーバーの操作を、入れ物に流して、1手ごとに見比べる。流した操作の数を返す。 */
function replay(store: SyncStore, sql: SqlStorage, trace: readonly Trace[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const entry of trace) {
    if (entry.op === 'serve') {
      expect(entry.quota).toBe(ROOMY);
      expect(store.serve(entry.request, entry.now, entry.pullBytes)).toEqual(entry.response);
    } else if (entry.op === 'purge') {
      // 1回に消す数を限っているので、無くなるまで繰り返す（終わらなければ、止める）。
      for (let rounds = 0; store.purge(entry.now) > 0; rounds++) {
        if (rounds > 1000) throw new Error('掃除が終わらない');
      }
    } else if (entry.op === 'restore') {
      rewind(sql, entry.snapshot);
      store.markRestored(entry.epoch);
    } else continue;
    counts[entry.op] = (counts[entry.op] ?? 0) + 1;
    // まだ、だれも来ていない入れ物は、台帳を持たない（模型は、始めから持つ）。
    const now = held(sql);
    expect({ meta: now.meta ?? newServerMeta('e0'), items: now.items }).toEqual(expected(entry.after));
  }
  return counts;
}

function traced(run: (world: World) => void, devices = 3): readonly Trace[] {
  const world = newWorld(devices, TEST_KINDS, ROOMY, true);
  run(world);
  return world.trace ?? [];
}

describe('同期の入れ物（サーバー）は、模型と同じ結果になる', () => {
  it('でたらめな操作（書く・消す・届かない・掃除）', async () => {
    let paged = 0;
    for (let seed = 1; seed <= 24; seed++) {
      const trace = traced((world) => scramble(world, seed, 140, false));
      const counts = await inStore((store, sql) => replay(store, sql, trace));
      expect(counts['serve'], `seed ${seed}`).toBeGreaterThan(20);
      // 返す分を、小さく区切った答え（行が、あとのやりとりで届く）も、混ざっている。
      paged += trace.filter((entry) => entry.op === 'serve' && entry.pullBytes !== undefined && entry.response.status === 'ok' && entry.response.more).length;
    }
    expect(paged).toBeGreaterThan(20);
  });

  it('でたらめな操作（サーバーを、前の時点に戻すことが混ざる）', async () => {
    let restores = 0;
    for (let seed = 1001; seed <= 1016; seed++) {
      const counts = await inStore((store, sql) => replay(store, sql, traced((world) => scramble(world, seed, 140, true))));
      restores += counts['restore'] ?? 0;
    }
    expect(restores).toBeGreaterThan(5);
  });

  it('返す分が多いときは、大きさの目安で区切り、続きがあるかを、正しく伝える', async () => {
    const big = (id: string, bytes: number) => ({ id, title: 't', body: 'x'.repeat(bytes), tags: [] });
    const trace = traced((world) => {
      // 小さいもの・目安より大きい1件・目安をまたぐ並び、を混ぜる。
      const sizes = [10, 60_000, 10, 30_000, 30_000, 20_000, 60_000, 47_000, 2000, 10];
      sizes.forEach((bytes, index) => write(world, 0, 'note', big(`n${index}`, bytes), `n${index}`));
      for (let index = 0; index < 40; index++) write(world, 0, 'note', big(`m${index}`, 3000), `m${index}`);
      // 端末0が、全部を送り終えてから、端末1が、まとめて受け取る（何回にも、分かれる）。
      for (let round = 0; round < 30; round++) exchange(world, 0);
      settleAll(world);
      // 最後の1件だけが、目安を越える並びも、通す。
      write(world, 0, 'note', big('tail-a', 30_000), 'tail-a');
      write(world, 0, 'note', big('tail-b', 30_000), 'tail-b');
      for (let round = 0; round < 4; round++) exchange(world, 0);
      settleAll(world);
    }, 2);
    const pages = trace.filter((entry) => entry.op === 'serve' && entry.response.status === 'ok' && entry.response.more);
    expect(pages.length).toBeGreaterThan(5);
    expect(SYNC_LIMITS.pullBytes).toBe(48_000);
    await inStore((store, sql) => replay(store, sql, trace));
  });

  it('掃除は、1回に消す数を限っても、繰り返せば、模型と同じになる', async () => {
    const trace = traced((world) => {
      for (let index = 0; index < 7; index++) write(world, 0, 'note', { id: `n${index}`, title: 't', body: 'b', tags: [] }, `n${index}`);
      settleAll(world);
      for (let index = 0; index < 5; index++) remove(world, 0, 'note', `n${index}`);
      settleAll(world);
      pass(world, 30);
      remove(world, 0, 'note', 'n5');
      settleAll(world);
      // 先の5つは、期限を過ぎる。あとの1つは、まだ。
      pass(world, 70);
      exchange(world, 1);
    }, 2);
    await inStore((store, sql) => {
      replay(store, sql, trace);
      expect(held(sql).items.map((item) => [item.id, item.value === null])).toEqual([
        ['n5', true],
        ['n6', false],
      ]);
      // もう、掃除するものは無い。
      expect(store.purge(Number.MAX_SAFE_INTEGER - 1)).toBe(1);
      expect(store.purge(Number.MAX_SAFE_INTEGER - 1)).toBe(0);
    }, 2);
  });

  it('種類が違えば、同じ ID でも、別の1件（読む・書く・掃除する、のどれも、種類と ID で引く）', async () => {
    const note = { id: 'x', title: 't', body: 'b', tags: [] };
    const sight = { name: 'x', origin: 'entered', observedAt: 1, level: 1 };
    const trace = traced((world) => {
      write(world, 0, 'note', note, 'x');
      write(world, 0, 'sight', sight, 'x');
      settleAll(world);
      // 片方を直して、もう片方を消す。
      write(world, 1, 'sight', { ...sight, level: 2 }, 'x');
      remove(world, 0, 'note', 'x');
      settleAll(world);
      // 消した印が掃除されても、同じ ID の、別の種類は、残る。
      pass(world, SYNC_LIMITS.tombstoneDays);
      write(world, 1, 'sight', { ...sight, level: 3 }, 'x');
      settleAll(world);
    }, 2);
    await inStore((store, sql) => {
      replay(store, sql, trace);
      expect(held(sql).items.map((item) => [item.kind, item.id, item.value])).toEqual([['sight', 'x', { ...sight, level: 3 }]]);
    });
  });
});

describe('同期の入れ物（サーバー）', () => {
  const request = (over: Partial<SyncRequest> = {}): SyncRequest => ({
    format: 1,
    device: 'd',
    epoch: null,
    cursor: 0,
    full: false,
    batch: 0,
    changes: [],
    ...over,
  });
  const put = (id: string): SyncRequest['changes'][number] => ({
    op: 'put',
    kind: 'note',
    id,
    base: 0,
    own: {},
    whole: true,
    fields: { id, title: 't', body: 'b', tags: [] },
  });

  it('形に合わない要求は、null を返して、何も書かない', async () => {
    await inStore((store, sql) => {
      // 入れ子が深すぎるものは、形の確かめの前に、断る。
      let deep: unknown = 'x';
      for (let depth = 0; depth < 5000; depth++) deep = { in: deep };
      const tooDeep = { ...request(), batch: 1, changes: [{ ...put('a'), fields: { id: 'a', title: 't', body: 'b', tags: [], deep } }] };
      for (const body of [null, 'x', {}, { ...request(), extra: 1 }, { ...request(), cursor: -1 }, { ...request(), changes: [{ op: 'put' }] }, tooDeep]) {
        expect(store.serve(body, 0)).toBeNull();
      }
      expect(held(sql)).toEqual({ meta: null, items: [] });
    });
  });

  it('表を作る手順は、何回呼んでも、中身を変えない', async () => {
    await inStore((store, sql) => {
      expect(store.serve(request({ batch: 1, changes: [put('a')] }), 5)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
      const before = held(sql);
      store.migrate();
      store.migrate();
      expect(held(sql)).toEqual(before);
      expect(sql.exec('SELECT version FROM schema_version').toArray()).toEqual([{ version: 1 }]);
    });
  });

  it('1回の要求の途中で止まったら、何も書かれない', async () => {
    await inStore((store, sql) => {
      expect(store.serve(request({ batch: 1, changes: [put('a')] }), 5)).toMatchObject({ status: 'ok' });
      expect(held(sql).meta?.seq).toBe(1);
      // 2件めを書く所で、止まるようにする（同じ番号を、別の1件が、もう持っている）。
      sql.exec("INSERT INTO sync_items (kind, id, seq, value, deleted_at, field_seq) VALUES ('note', 'zz', 3, '{}', NULL, '{}')");
      const withBlocker = held(sql);
      expect(() => store.serve(request({ epoch: 'e0', batch: 2, cursor: 1, changes: [put('b'), put('c')] }), 6)).toThrow(/UNIQUE/);
      // 1件めも、台帳（通し番号・送りの番号）も、書かれていない。
      expect(held(sql)).toEqual(withBlocker);
      // 止めていたものを外すと、同じ要求が、入る（止まったときに、送りの番号も、進んでいない）。
      sql.exec("DELETE FROM sync_items WHERE id = 'zz'");
      expect(store.serve(request({ epoch: 'e0', batch: 2, cursor: 1, changes: [put('b'), put('c')] }), 6)).toMatchObject({
        status: 'ok',
        results: [{ outcome: 'applied' }, { outcome: 'applied' }],
      });
      expect(held(sql).meta).toMatchObject({ seq: 3, batches: { d: { batch: 2, held: [true, true] } } });
    });
  });

  it('台帳が、形に合わないときは、止まる（何も入れない）', async () => {
    const good = { epoch: 'e0', lineage: {}, seq: 0, purged: 0, bytes: 0, batches: {} };
    // 欄が足りない・番号が文字・知らない欄・送りの覚えの形が違う（受けた時刻や、中身の印が無い・名前の形が違う）。
    const broken = [
      { epoch: 'e0' },
      { ...good, seq: '7' },
      { ...good, extra: 1 },
      { ...good, batches: { d: 3 } },
      { ...good, batches: { d: { batch: 1, held: [true], mark: 1 } } },
      { ...good, batches: { d: { batch: 1, held: [true], at: 0 } } },
      { ...good, batches: { 'a b': { batch: 1, held: [true], at: 0, mark: 1 } } },
      { ...good, bytes: -1 },
      // 値が、範囲の外：印が 32 ビットを越える・覚えが、1回の送りより長い・時刻が、負か、整数でない・前の世代の番号が、負か、整数でない。
      { ...good, batches: { d: { batch: 1, held: [true], at: 0, mark: 2 ** 32 } } },
      { ...good, batches: { d: { batch: 1, held: Array.from({ length: SYNC_LIMITS.requestChanges + 1 }, () => true), at: 0, mark: 1 } } },
      { ...good, batches: { d: { batch: 1, held: [true], at: -1, mark: 1 } } },
      { ...good, batches: { d: { batch: 1, held: [true], at: 0.5, mark: 1 } } },
      { ...good, lineage: { old: -1 } },
      { ...good, lineage: { old: 0.5 } },
      // 世代の名前が、通信の形に合わない（空・長すぎる）。答えに載せても、端末が読めない。
      { ...good, epoch: '' },
      { ...good, epoch: 'e'.repeat(65) },
      { ...good, lineage: { ['e'.repeat(65)]: 0 } },
    ];
    for (const body of broken) {
      await inStore((store, sql) => {
        store.serve(request(), 0);
        sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(body));
        expect(() => store.serve(request({ epoch: 'e0', batch: 1, changes: [put('a')] }), 1)).toThrow();
        expect(() => store.purge(1)).not.toThrow();
        expect(held(sql).items).toEqual([]);
        // 形に合う台帳なら、同じ要求が、入る。
        sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(good));
        expect(store.serve(request({ epoch: 'e0', batch: 1, changes: [put('a')] }), 1)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }] });
      });
    }
  });

  it('掃除は、1回に、決めた数までしか消さない', async () => {
    await inStore((store, sql) => {
      const ids = ['a', 'b', 'c', 'd', 'e'];
      store.serve(request({ batch: 1, changes: ids.map(put) }), 0);
      const gone = ids.map((id): SyncRequest['changes'][number] => ({ op: 'delete', kind: 'note', id, base: 5, own: {} }));
      expect(store.serve(request({ epoch: 'e0', cursor: 5, batch: 2, changes: gone }), 1000)).toMatchObject({ status: 'ok' });
      expect(held(sql).items.every((item) => item.value === null)).toBe(true);
      const late = 1000 + SYNC_LIMITS.tombstoneDays * 86_400_000;
      // 期限の前は、消さない。
      expect(store.purge(late - 1)).toBe(0);
      expect([store.purge(late), held(sql).items.length]).toEqual([2, 3]);
      expect([store.purge(late), held(sql).items.length]).toEqual([2, 1]);
      expect([store.purge(late), held(sql).items.length]).toEqual([1, 0]);
      expect(store.purge(late)).toBe(0);
      expect(held(sql).meta).toMatchObject({ seq: 10, purged: 10, bytes: 0 });
    }, 2);
  });

  it('掃除は、消した時刻の古いものから消す（番号の順でも、名前の順でもない）', async () => {
    await inStore((store, sql) => {
      store.serve(request({ batch: 1, changes: [put('a'), put('b')] }), 0);
      const gone = (id: string, base: number): SyncRequest['changes'][number] => ({ op: 'delete', kind: 'note', id, base, own: {} });
      // a を、あとの時刻に、先に消す（番号は、a が小さい）。b を、前の時刻に、あとで消す。
      expect(store.serve(request({ epoch: 'e0', cursor: 2, batch: 2, changes: [gone('a', 1)] }), 2000)).toMatchObject({ status: 'ok' });
      expect(store.serve(request({ epoch: 'e0', cursor: 3, batch: 3, changes: [gone('b', 2)] }), 1000)).toMatchObject({ status: 'ok' });
      expect(held(sql).items.map((item) => [item.id, item.seq, item.deletedAt])).toEqual([
        ['a', 3, 2000],
        ['b', 4, 1000],
      ]);
      const late = 2000 + SYNC_LIMITS.tombstoneDays * 86_400_000;
      expect([store.purge(late), held(sql).items.map((item) => item.id)]).toEqual([1, ['a']]);
      expect([store.purge(late), held(sql).items.map((item) => item.id)]).toEqual([1, []]);
    }, 1);
  });

  it('返す分の区切りを、大きく渡したら、その大きさまで読んで、返す', async () => {
    await inStore((store) => {
      const big = (id: string): SyncRequest['changes'][number] => ({
        op: 'put',
        kind: 'note',
        id,
        base: 0,
        own: {},
        whole: true,
        fields: { id, title: 't', body: 'x'.repeat(25_000), tags: [] },
      });
      ['a', 'b', 'c', 'd'].forEach((id, index) => {
        const epoch = index === 0 ? null : 'e0';
        expect(store.serve(request({ epoch, batch: index + 1, changes: [big(id)] }), index)).toMatchObject({ results: [{ outcome: 'applied' }] });
      });
      // ふだんの区切り（48 KB）では、途中で切れる。
      const usual = store.serve(request({ device: 'other', epoch: 'e0' }), 9);
      if (usual === null || usual.status !== 'ok') throw new Error('unexpected');
      expect([usual.rows.length, usual.more]).toEqual([1, true]);
      // 大きく渡したら、全部が、1回で返る。
      const wide = store.serve(request({ device: 'other', epoch: 'e0' }), 9, 200_000);
      if (wide === null || wide.status !== 'ok') throw new Error('unexpected');
      expect([wide.rows.map((row) => row.id), wide.more]).toEqual([['a', 'b', 'c', 'd'], false]);
    });
  });

  it('世代の名前が、通信の形に合わないときは、戻したあとの手続きを、断る（台帳は、そのまま）', async () => {
    await inStore((store, sql) => {
      store.serve(request({ batch: 1, changes: [put('a')] }), 0);
      const before = held(sql);
      expect(() => store.markRestored('e'.repeat(65))).toThrow();
      expect(() => store.markRestored('')).toThrow();
      expect(held(sql)).toEqual(before);
      store.markRestored('e'.repeat(64));
      expect(held(sql).meta).toMatchObject({ epoch: 'e'.repeat(64), lineage: { e0: 1 } });
    });
  });

  it('受け取るだけの要求は、台帳を書き換えない', async () => {
    await inStore((store, sql) => {
      store.serve(request({ batch: 1, changes: [put('a')] }), 5);
      const written = (): number => sql.exec<{ n: number }>('SELECT total_changes() AS n').one().n;
      const before = written();
      expect(store.serve(request({ device: 'other', epoch: 'e0', cursor: 0 }), 6)).toMatchObject({ status: 'ok', rows: [{ id: 'a' }] });
      expect(store.purge(7)).toBe(0);
      expect(written()).toBe(before);
    });
  });
});

describe('利用者ごとの入れ物（Durable Object）', () => {
  it('同期の要求を受ける。入れ物は、利用者ごとに分かれる', async () => {
    const versionId = '0b5c4f0e-3f0a-4a52-9d6c-0d3b6a1f2c11';
    const version = {
      op: 'put',
      kind: 'routeVersion',
      id: versionId,
      base: 0,
      own: {},
      whole: true,
      fields: { id: versionId },
    };
    const first = env.USER.get(env.USER.idFromName('user-a'));
    const second = env.USER.get(env.USER.idFromName('user-b'));
    const ask = async (stub: typeof first, body: unknown): Promise<SyncResponse | null> => {
      const text = await stub.sync(body);
      return text === null ? null : syncResponseSchema.parse(JSON.parse(text));
    };
    // 本物の種類の表で、確かめる。形に合わない中身は、断られる（入れ物は、何も入れない）。
    const refused = await ask(first, { format: 1, device: 'device-1', epoch: null, cursor: 0, full: false, batch: 1, changes: [version] });
    expect(refused).toMatchObject({ status: 'ok', results: [{ outcome: 'invalid', why: 'shape' }], rows: [] });
    expect(await ask(first, { nope: true })).toBeNull();
    const epochs = new Set<string>();
    for (const stub of [first, second]) {
      const answer = await ask(stub, { format: 1, device: 'device-2', epoch: null, cursor: 0, full: false, batch: 0, changes: [] });
      if (answer === null || answer.status !== 'ok') throw new Error('unexpected');
      expect(answer.rows).toEqual([]);
      epochs.add(answer.epoch);
    }
    // 世代の名前は、入れ物ごとに、でたらめに作る。
    expect(epochs.size).toBe(2);
  });

  it('答えたあとで、期限の過ぎた、消した印を掃除する（その答えには、まだ、印が載る）', async () => {
    const stub = env.USER.get(env.USER.idFromName('user-purge'));
    const ask = async (body: unknown): Promise<SyncResponse | null> => {
      const text = await stub.sync(body);
      return text === null ? null : syncResponseSchema.parse(JSON.parse(text));
    };
    const first = await ask({ format: 1, device: 'device-1', epoch: null, cursor: 0, full: false, batch: 0, changes: [] });
    if (first === null || first.status !== 'ok') throw new Error('unexpected');
    // 期限の過ぎた印を、1つ置く（本物の種類の中身を作らずに、入れ物の表に、じかに書く）。
    const old = Date.now() - (SYNC_LIMITS.tombstoneDays + 1) * 86_400_000;
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO sync_items (kind, id, seq, value, deleted_at, field_seq) VALUES ('route', 'x', 1, NULL, ?, '{}')`,
        old,
      );
      const ledger = { epoch: first.epoch, lineage: {}, seq: 1, purged: 0, bytes: SYNC_LIMITS.rowBytes, batches: {} };
      state.storage.sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(ledger));
    });
    // 長く離れていた端末は、この答えで、印を受け取れる（先に掃除すると、受け取れない）。
    const answer = await ask({ format: 1, device: 'device-1', epoch: first.epoch, cursor: 0, full: false, batch: 0, changes: [] });
    expect(answer).toMatchObject({ status: 'ok', purged: 0, rows: [{ kind: 'route', id: 'x', seq: 1, value: null, deletedAt: old }] });
    // 答えたあとには、印が消えて、台帳が直っている。
    const after = await runInDurableObject(stub, (_instance, state) => held(state.storage.sql));
    expect(after).toMatchObject({ meta: { seq: 1, purged: 1, bytes: 0 }, items: [] });
  });
});
