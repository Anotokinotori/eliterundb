import {
  FIRST_TIMES_ID,
  SYNC_KINDS,
  SYNC_LIMITS,
  edit,
  itemKey,
  newDeviceMeta,
  newMemoryDevice,
  newServerMeta,
  outgoing,
  requestOf,
  type MemoryServer,
  type ServerItem,
  type ServerMeta,
  syncResponseSchema,
  type SyncQuota,
  type SyncRequest,
  type SyncResponse,
} from '@eliterundb/sync';
import { ROOMY, TEST_KINDS, exchange, newWorld, pass, remove, scramble, settleAll, write, type Trace, type World } from '@eliterundb/sync/testing';
import { env, runInDurableObject } from 'cloudflare:test';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RUNNING } from '../fake-stops.ts';
import { SyncStore } from './sync-store.ts';

// 同期の入れ物（Durable Object の SQLite）が、模型（`@eliterundb/sync` の `memory.ts`）と同じ結果になることを確かめる（DK-0056）。
// 模型に行った操作の記録を、入れ物に流して、1手ごとに、答えと、持っている中身を見比べる。
// 決まりそのもの（何が残り、何が負けるか）は、`packages/sync` の試験が確かめている。
// 入れ物は、1件を、種類ごとの「まとまり」に入れて持つ。試験は、表をじかに読んで、まとまりから、1件を取り出す。
// 取り出すたびに、持ち方が崩れていないか（目次・一覧・大きさ・同じ1件が1か所だけにあること）も見る。

/** まとまりの一覧の1つ（台帳の行の中）。 */
interface Listed {
  n: number;
  kind: string;
  min: number;
  max: number;
  gone: number | null;
}

/** 台帳の行の中身。 */
interface Ledger {
  meta: ServerMeta;
  next: number;
  groups: Listed[];
}

/** まとまりの大きさの、始めの値（入れ物が持つ数と、同じ数を、ここにも書く。変えたら、下の「始めの大きさ」の試験が落ちる）。 */
const GROUP_SIZE = 100_000;
/** いま動かしている入れ物の、まとまりの大きさ（`inStore` が決める）。 */
let groupSize = GROUP_SIZE;

/** 端末が、いま送る、データの形の版（入れ物が受ける版。数を、ここに書かない）。 */
const FORMAT = requestOf(newDeviceMeta('d')).format;

const byKey = (a: ServerItem, b: ServerItem): number => (itemKey(a.kind, a.id) < itemKey(b.kind, b.id) ? -1 : 1);

/** まとまりの中身から、一覧の1つを作る（入れ物とは別に、試験が作る）。 */
function listed(n: number, inside: readonly ServerItem[]): Listed {
  const gone = inside.flatMap((item) => (item.deletedAt === null ? [] : [item.deletedAt]));
  const seqs = inside.map((item) => item.seq);
  return { n, kind: (inside[0] as ServerItem).kind, min: Math.min(...seqs), max: Math.max(...seqs), gone: gone.length === 0 ? null : Math.min(...gone) };
}

const tocOf = (inside: readonly ServerItem[]): string => JSON.stringify(inside.map((item) => [item.id, item.seq, item.deletedAt]));

/** まとまりの行を、じかに読む。 */
function groupsOf(sql: SqlStorage): { n: number; toc: string; body: string; inside: ServerItem[] }[] {
  const rows = sql.exec<{ n: number; toc: string; body: string }>('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray();
  return rows.map((row) => ({ ...row, inside: row.body.split('\n').map((line) => JSON.parse(line) as ServerItem) }));
}

/** 入れ物が持っている中身を、模型と同じ形で読む（試験が、表をじかに読む）。持ち方が崩れていたら、落とす。 */
function held(sql: SqlStorage): { meta: ServerMeta | null; items: ServerItem[] } {
  const ledgers = sql.exec<{ body: string }>('SELECT body FROM sync_ledger').toArray();
  const ledger = ledgers[0] === undefined ? null : (JSON.parse(ledgers[0].body) as Ledger);
  const items: ServerItem[] = [];
  const groups: Listed[] = [];
  const problems: string[] = [];
  for (const row of groupsOf(sql)) {
    if (row.toc !== tocOf(row.inside)) problems.push(`まとまり ${row.n}：目次が、中身と合わない`);
    if (new Set(row.inside.map((item) => item.kind)).size !== 1) problems.push(`まとまり ${row.n}：種類が、混ざっている`);
    if (row.inside.length > 1 && row.body.length > groupSize) problems.push(`まとまり ${row.n}：大きすぎる`);
    if (row.n >= (ledger?.next ?? 0)) problems.push(`まとまり ${row.n}：次に作る番号より、小さくない`);
    groups.push(listed(row.n, row.inside));
    items.push(...row.inside);
  }
  const keys = items.map((item) => itemKey(item.kind, item.id));
  if (new Set(keys).size !== keys.length) problems.push('同じ1件が、2か所にある');
  expect(problems).toEqual([]);
  // 台帳の行の一覧は、まとまりの行から作り直したものと、同じ。
  expect(ledger?.groups ?? []).toEqual(groups);
  return { meta: ledger?.meta ?? null, items: items.sort(byKey) };
}

function expected(server: MemoryServer): { meta: ServerMeta; items: ServerItem[] } {
  return { meta: server.meta, items: [...server.items.values()].sort(byKey) };
}

/**
 * 保存を、前の時点の中身に、置き換える（事業者の「前の時点に戻す」の代わり。試験が、表をじかに書く）。
 * まとまりは、種類ごとに、前から詰める（入れ物が、自分で作った並びでなくても、同じ結果になることも、見ることになる）。
 */
function rewind(sql: SqlStorage, snapshot: MemoryServer): void {
  sql.exec('DELETE FROM sync_groups');
  const kinds = new Map<string, ServerItem[]>();
  for (const item of snapshot.items.values()) kinds.set(item.kind, [...(kinds.get(item.kind) ?? []), item]);
  const groups: Listed[] = [];
  const close = (inside: readonly ServerItem[]): void => {
    if (inside.length === 0) return;
    const body = inside.map((item) => JSON.stringify(item)).join('\n');
    sql.exec('INSERT INTO sync_groups (n, toc, body) VALUES (?, ?, ?)', groups.length + 1, tocOf(inside), body);
    groups.push(listed(groups.length + 1, inside));
  };
  for (const all of kinds.values()) {
    let inside: ServerItem[] = [];
    for (const item of all) {
      const size = [...inside, item].reduce((sum, each) => sum + JSON.stringify(each).length + 1, -1);
      if (inside.length > 0 && size > groupSize) {
        close(inside);
        inside = [];
      }
      inside.push(item);
    }
    close(inside);
  }
  const ledger: Ledger = { meta: snapshot.meta, next: groups.length + 1, groups };
  sql.exec('INSERT INTO sync_ledger (id, body) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET body = excluded.body', JSON.stringify(ledger));
}

/** 入れ物が、保存に出した文を見る。`stopAt` 番めの、書く文で、止める（null なら、止めない）。 */
interface Probe {
  readonly cursors: { readonly rowsRead: number; readonly rowsWritten: number }[];
  writes: number;
  stopAt: number | null;
  /** まとまりの中身を読んだ文の数（目次だけを読んだ文は、数えない）。 */
  bodies: number;
}

/** 前に数えてから、入れ物が読んだ行と、書いた行の数（事業者が数える数。`rowsRead`・`rowsWritten`）。数えたら、0 に戻す。 */
function rowsOf(probe: Probe): { read: number; written: number } {
  const rows = { read: 0, written: 0 };
  for (const cursor of probe.cursors) {
    rows.read += cursor.rowsRead;
    rows.written += cursor.rowsWritten;
  }
  probe.cursors.length = 0;
  return rows;
}

function watched(storage: DurableObjectStorage, probe: Probe): DurableObjectStorage {
  const exec = (query: string, ...bindings: unknown[]): unknown => {
    if (/^\s*(INSERT|UPDATE|DELETE)\b/.test(query)) {
      probe.writes += 1;
      if (probe.stopAt !== null && probe.writes >= probe.stopAt) throw new Error('stopped by the test');
    }
    if (/^SELECT (toc, )?body FROM sync_groups/.test(query)) probe.bodies += 1;
    const cursor = storage.sql.exec(query, ...bindings);
    probe.cursors.push(cursor);
    return cursor;
  };
  return { sql: { exec }, transactionSync: <T>(run: () => T): T => storage.transactionSync(run) } as unknown as DurableObjectStorage;
}

let names = 0;
/** 新しい、空の入れ物の中で、`run` を動かす。 */
async function inStore<T>(
  run: (store: SyncStore, sql: SqlStorage, probe: Probe) => T,
  options: { readonly purgeChunk?: number; readonly groupSize?: number; readonly quota?: SyncQuota } = {},
): Promise<T> {
  names += 1;
  const stub = env.USER.get(env.USER.idFromName(`test-${names}`));
  return runInDurableObject(stub, (_instance, state) => {
    groupSize = options.groupSize ?? GROUP_SIZE;
    const probe: Probe = { cursors: [], writes: 0, stopAt: null, bodies: 0 };
    const { quota = ROOMY, ...rest } = options;
    const store = new SyncStore(watched(state.storage, probe), quota, { kinds: TEST_KINDS, newEpoch: () => 'e0', ...rest });
    return run(store, state.storage.sql, probe);
  });
}

/** 記録のうち、サーバーの操作を、入れ物に流して、1手ごとに見比べる。流した操作の数と、まとまりの数のいちばん多かったときを返す。 */
function replay(store: SyncStore, sql: SqlStorage, trace: readonly Trace[]): Record<string, number> {
  const counts: Record<string, number> = { groups: 0 };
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
    // 数える口（DK-0094）も、模型と同じ数で、壊れているとは、言わない（言うと、戻したあとに、止めを外せない）。
    const items = [...entry.after.items.values()];
    const kinds: Record<string, { live: number; gone: number; odd: number }> = {};
    for (const item of items) (kinds[item.kind] ??= { live: 0, gone: 0, odd: 0 })[item.value === null ? 'gone' : 'live'] += 1;
    expect(store.inspect()).toMatchObject({ whole: true, stray: 0, kinds, bytes: entry.after.meta.bytes });
    counts['groups'] = Math.max(counts['groups'] ?? 0, sql.exec<{ n: number }>('SELECT count(*) AS n FROM sync_groups').one().n);
  }
  return counts;
}

function traced(run: (world: World) => void, devices = 3): readonly Trace[] {
  const world = newWorld(devices, TEST_KINDS, ROOMY, true);
  run(world);
  return world.trace ?? [];
}

/** まとまりの大きさを、いろいろに変える（1件ずつ・2〜3件ずつ・十数件ずつ・始めの値）。 */
const SIZES = [1, 400, 2500, undefined] as const;
function sized(seed: number): { readonly groupSize?: number } {
  const size = SIZES[seed % SIZES.length];
  return size === undefined ? {} : { groupSize: size };
}

// でたらめな操作の試験は、種の数だけ、入れ物を作って、1手ごとに見比べる。かかる時間は、機械で大きく変わる
// （CI の同じコミットの2つの走りで、1.6 秒と、6.8 秒）。既定の上限（5 秒）では、遅い走りで、時間切れになるので、
// 上限を、長く取る（模型の試験・端末の入れ物の、同じ種類の試験と、同じ長さ）。確かめる中身は、時間によらない。
const LONG = { timeout: 300_000 };

describe('同期の入れ物（サーバー）は、模型と同じ結果になる', () => {
  it('でたらめな操作（書く・消す・届かない・掃除）', LONG, async () => {
    let paged = 0;
    const most = new Map<number | undefined, number>();
    for (let seed = 1; seed <= 24; seed++) {
      const trace = traced((world) => scramble(world, seed, 140, false));
      const counts = await inStore((store, sql) => replay(store, sql, trace), sized(seed));
      expect(counts['serve'], `seed ${seed}`).toBeGreaterThan(20);
      most.set(sized(seed).groupSize, Math.max(most.get(sized(seed).groupSize) ?? 0, counts['groups'] ?? 0));
      // 返す分を、小さく区切った答え（行が、あとのやりとりで届く）も、混ざっている。
      paged += trace.filter((entry) => entry.op === 'serve' && entry.pullBytes !== undefined && entry.response.status === 'ok' && entry.response.more).length;
    }
    expect(paged).toBeGreaterThan(20);
    // 小さいまとまりでは、1つの種類が、いくつものまとまりに分かれている。始めの大きさでは、種類ごとに1つ。
    expect(most.get(1)).toBeGreaterThan(Object.keys(TEST_KINDS).length);
    expect(most.get(undefined)).toBeLessThanOrEqual(Object.keys(TEST_KINDS).length);
  });

  it('でたらめな操作（サーバーを、前の時点に戻すことが混ざる）', LONG, async () => {
    let restores = 0;
    for (let seed = 1001; seed <= 1016; seed++) {
      const counts = await inStore((store, sql) => replay(store, sql, traced((world) => scramble(world, seed, 140, true))), sized(seed));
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
      // 端末0が、全部を送り終えてから、端末1が、まとまって受け取る（何回にも、分かれる）。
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
    // まとまりの大きさが、返す分の目安より、大きくても、小さくても、同じ。
    for (const size of [undefined, 20_000, 1]) {
      const counts = await inStore((store, sql) => replay(store, sql, trace), size === undefined ? {} : { groupSize: size });
      expect(counts['groups']).toBeGreaterThan(size === 1 ? 50 : 3);
    }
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
    for (const size of [undefined, 400, 1]) {
      await inStore(
        (store, sql) => {
          replay(store, sql, trace);
          expect(held(sql).items.map((item) => [item.id, item.value === null])).toEqual([
            ['n5', true],
            ['n6', false],
          ]);
          // もう、掃除するものは無い。
          expect(store.purge(Number.MAX_SAFE_INTEGER - 1)).toBe(1);
          expect(store.purge(Number.MAX_SAFE_INTEGER - 1)).toBe(0);
        },
        { purgeChunk: 2, ...(size === undefined ? {} : { groupSize: size }) },
      );
    }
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
    format: FORMAT,
    device: 'd',
    epoch: null,
    cursor: 0,
    full: false,
    batch: 0,
    changes: [],
    ...over,
  });
  type Change = SyncRequest['changes'][number];
  const put = (id: string, body = 'b', base = 0): Change => ({
    op: 'put',
    kind: 'note',
    id,
    base,
    own: {},
    whole: true,
    fields: { id, title: 't', body, tags: [] },
  });
  const gone = (id: string, base: number): Change => ({ op: 'delete', kind: 'note', id, base, own: {} });
  const sight = (name: string): Change => ({
    op: 'put',
    kind: 'sight',
    id: name,
    base: 0,
    own: {},
    whole: true,
    fields: { name, origin: 'entered', observedAt: 1, level: 1 },
  });
  /** まとまりごとの、入っている ID（番号の小さい順）。 */
  const layout = (sql: SqlStorage): string[][] => groupsOf(sql).map((group) => group.inside.map((item) => item.id));
  const applied = { status: 'ok', results: [{ outcome: 'applied' }] };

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

  it('1回の要求の途中で止まったら、何も書かれない', async () => {
    await inStore(
      (store, sql, probe) => {
        expect(store.serve(request({ batch: 1, changes: [put('a')] }), 5)).toMatchObject(applied);
        const before = held(sql);
        expect(before.meta?.seq).toBe(1);
        // b と c は、別のまとまりに入る（まとまりを、1件ずつにしてある）。書く文は、まとまり2つと、台帳。その1つずつで、止めてみる。
        const both = request({ epoch: 'e0', batch: 2, cursor: 1, changes: [put('b'), put('c')] });
        for (const at of [1, 2, 3]) {
          probe.writes = 0;
          probe.stopAt = at;
          expect(() => store.serve(both, 6)).toThrow(/stopped by the test/);
          // まとまりも、台帳（通し番号・送りの番号・まとまりの一覧）も、書かれていない。
          expect(held(sql)).toEqual(before);
        }
        // 止めなければ、同じ要求が、入る（止まったときに、送りの番号も、進んでいない）。
        probe.writes = 0;
        probe.stopAt = 4;
        expect(store.serve(both, 6)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }, { outcome: 'applied' }] });
        expect(held(sql).meta).toMatchObject({ seq: 3, batches: { d: { batch: 2, held: [true, true] } } });
        expect(layout(sql)).toEqual([['a'], ['b'], ['c']]);
      },
      { groupSize: 1 },
    );
  });

  it('台帳が、形に合わないときは、止まる（何も入れない）', async () => {
    const meta = { epoch: 'e0', lineage: {}, seq: 0, purged: 0, bytes: 0, batches: {} };
    const good = { meta, next: 1, groups: [] };
    const group = { n: 1, kind: 'note', min: 1, max: 1, gone: null };
    // 欄が足りない・番号が文字・知らない欄・送りの覚えの形が違う（受けた時刻や、中身の印が無い・名前の形が違う）。
    const brokenMeta = [
      { epoch: 'e0' },
      { ...meta, seq: '7' },
      { ...meta, extra: 1 },
      { ...meta, batches: { d: 3 } },
      { ...meta, batches: { d: { batch: 1, held: [true], mark: 1 } } },
      { ...meta, batches: { d: { batch: 1, held: [true], at: 0 } } },
      { ...meta, batches: { 'a b': { batch: 1, held: [true], at: 0, mark: 1 } } },
      { ...meta, bytes: -1 },
      // 値が、範囲の外：印が 32 ビットを越える・覚えが、1回の送りより長い・時刻が、負か、整数でない・前の世代の番号が、負か、整数でない。
      { ...meta, batches: { d: { batch: 1, held: [true], at: 0, mark: 2 ** 32 } } },
      { ...meta, batches: { d: { batch: 1, held: Array.from({ length: SYNC_LIMITS.requestChanges + 1 }, () => true), at: 0, mark: 1 } } },
      { ...meta, batches: { d: { batch: 1, held: [true], at: -1, mark: 1 } } },
      { ...meta, batches: { d: { batch: 1, held: [true], at: 0.5, mark: 1 } } },
      { ...meta, lineage: { old: -1 } },
      { ...meta, lineage: { old: 0.5 } },
      // 世代の名前が、通信の形に合わない（空・長すぎる）。答えに載せても、端末が読めない。
      { ...meta, epoch: '' },
      { ...meta, epoch: 'e'.repeat(65) },
      { ...meta, lineage: { ['e'.repeat(65)]: 0 } },
    ];
    const broken = [
      ...brokenMeta.map((each) => ({ ...good, meta: each })),
      // 前の形（台帳だけ）・まとまりの一覧や、次の番号が無い・知らない欄。
      meta,
      { meta, next: 1 },
      { meta, groups: [] },
      { ...good, extra: 1 },
      // 一覧の値が、範囲の外：次の番号が 0・まとまりの番号が 0・種類が空・番号が 0・消した時刻が負・欄が足りない・知らない欄。
      // （一覧のほかの所は、合っている形にする。まとまりが1つあるので、次の番号は 2。）
      { ...good, next: 0 },
      ...[
        { ...group, n: 0 },
        { ...group, kind: '' },
        { ...group, min: 0 },
        { ...group, max: 0 },
        { ...group, gone: -1 },
        { n: 1, kind: 'note', min: 1, max: 1 },
        { ...group, extra: 1 },
      ].map((each) => ({ ...good, next: 2, groups: [each] })),
    ];
    // 形の合っている一覧は、通る（上の一覧が、別の理由で止まっているのではないことを、見る）。
    await inStore((store, sql) => {
      store.serve(request(), 0);
      sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify({ ...good, next: 2, groups: [{ ...group, gone: 0 }] }));
      expect(store.purge(1)).toBe(0);
      expect(() => store.markRestored('e1')).not.toThrow();
    });
    for (const body of broken) {
      await inStore((store, sql) => {
        store.serve(request(), 0);
        sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(body));
        expect(() => store.serve(request({ epoch: 'e0', batch: 1, changes: [put('a')] }), 1)).toThrow();
        expect(() => store.purge(1)).toThrow();
        expect(() => store.markRestored('e1')).toThrow();
        expect(sql.exec('SELECT count(*) AS n FROM sync_groups').one()).toEqual({ n: 0 });
        expect(JSON.parse(sql.exec<{ body: string }>('SELECT body FROM sync_ledger').one().body)).toEqual(body);
        // 形に合う台帳なら、同じ要求が、入る。
        sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(good));
        expect(store.serve(request({ epoch: 'e0', batch: 1, changes: [put('a')] }), 1)).toMatchObject(applied);
      });
    }
  });

  it('一覧の番号が、次に作る番号とぶつかる・小さい順でない・重なる、番号の範囲が逆、のときは、止まる（まとまりを、上書きしない）', async () => {
    await inStore(
      (store, sql) => {
        expect(store.serve(request({ batch: 1, changes: [put('a'), put('b')] }), 0)).toMatchObject({ status: 'ok' });
        expect(layout(sql)).toEqual([['a'], ['b']]);
        const good = JSON.parse(sql.exec<{ body: string }>('SELECT body FROM sync_ledger').one().body) as Ledger;
        const [first, second] = good.groups as [Listed, Listed];
        expect([first.n, second.n, good.next]).toEqual([1, 2, 3]);
        const groups = sql.exec('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray();
        const broken: Ledger[] = [
          // 次に作る番号が、いまあるまとまりの番号と、同じ（足すと、b のまとまりを上書きする）。
          { ...good, next: 2 },
          // 小さい順でない。
          { ...good, groups: [second, first] },
          // 同じ番号が、2つ。
          { ...good, groups: [first, first, second] },
          // 番号の範囲が、逆。
          { ...good, groups: [first, { ...second, min: 3, max: 2 }] },
        ];
        for (const ledger of broken) {
          sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(ledger));
          expect(() => store.serve(request({ epoch: 'e0', cursor: 2, batch: 2, changes: [put('c')] }), 1)).toThrow();
          expect(() => store.serve(request({ device: 'other', epoch: 'e0' }), 1)).toThrow();
          expect(() => store.purge(1)).toThrow();
          expect(sql.exec('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray()).toEqual(groups);
        }
        sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(good));
        expect(store.serve(request({ epoch: 'e0', cursor: 2, batch: 2, changes: [put('c')] }), 1)).toMatchObject(applied);
        expect(layout(sql)).toEqual([['a'], ['b'], ['c']]);
      },
      { groupSize: 1 },
    );
  });

  it('一覧にあるまとまりの行が無い・目次と中身の数が合わないときは、止まる（何も書かない）', async () => {
    await inStore(
      (store, sql) => {
        expect(store.serve(request({ batch: 1, changes: [put('a'), put('b'), put('c')] }), 0)).toMatchObject({ status: 'ok' });
        expect(layout(sql)).toEqual([['a'], ['b'], ['c']]);
        const rows = sql.exec('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray();
        const ledger = sql.exec('SELECT body FROM sync_ledger').toArray();
        const same = (): void => {
          expect(sql.exec('SELECT body FROM sync_ledger').toArray()).toEqual(ledger);
        };
        const next = request({ epoch: 'e0', cursor: 3, batch: 2, changes: [put('d')] });
        const old = request({ device: 'other', epoch: 'e0', cursor: 0 });
        // いちばん新しいまとまり（新しい1件を足す先）の行が無い。
        sql.exec('DELETE FROM sync_groups WHERE n = 3');
        expect(() => store.serve(next, 1)).toThrow(/missing/);
        expect(() => store.serve(old, 1)).toThrow(/missing/);
        same();
        sql.exec('INSERT INTO sync_groups (n, toc, body) VALUES (3, ?, ?)', rows[2]?.['toc'], rows[2]?.['body']);
        // 前のまとまり（目次だけを読んで、探す）の行が無い。
        sql.exec('DELETE FROM sync_groups WHERE n = 1');
        expect(() => store.serve(next, 1)).toThrow(/missing/);
        same();
        sql.exec('INSERT INTO sync_groups (n, toc, body) VALUES (1, ?, ?)', rows[0]?.['toc'], rows[0]?.['body']);
        // 目次と、中身の行の数が合わない。
        sql.exec(`UPDATE sync_groups SET body = body || char(10) || body WHERE n = 3`);
        expect(() => store.serve(next, 1)).toThrow(/does not match its contents/);
        expect(() => store.serve(old, 1)).toThrow(/does not match its contents/);
        same();
        sql.exec('UPDATE sync_groups SET body = ? WHERE n = 3', rows[2]?.['body']);
        // 元に戻せば、入る。
        expect(store.serve(next, 1)).toMatchObject(applied);
        expect(layout(sql)).toEqual([['a'], ['b'], ['c'], ['d']]);
      },
      { groupSize: 1 },
    );
  });

  it('目次が、一覧と合わない・中身の1件が、目次と合わないときは、止まる（何も書かない）', async () => {
    await inStore(
      (store, sql) => {
        expect(store.serve(request({ batch: 1, changes: [put('a'), put('b')] }), 0)).toMatchObject({ status: 'ok' });
        expect(store.serve(request({ epoch: 'e0', cursor: 2, batch: 2, changes: [gone('b', 2)] }), 5)).toMatchObject({ status: 'ok' });
        expect(layout(sql)).toEqual([['a'], ['b']]);
        const ledger = JSON.parse(sql.exec<{ body: string }>('SELECT body FROM sync_ledger').one().body) as Ledger;
        const [first, second] = ledger.groups as [Listed, Listed];
        expect([first, second]).toEqual([
          { n: 1, kind: 'note', min: 1, max: 1, gone: null },
          { n: 2, kind: 'note', min: 3, max: 3, gone: 5 },
        ]);
        const rows = sql.exec<{ n: number; toc: string; body: string }>('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray();
        const [one, two] = rows as [(typeof rows)[number], (typeof rows)[number]];
        const reset = (): void => {
          sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(ledger));
          for (const row of rows) sql.exec('UPDATE sync_groups SET toc = ?, body = ? WHERE n = ?', row.toc, row.body, row.n);
        };
        const stops = (message: RegExp, runs: readonly (() => unknown)[]): void => {
          const before = [sql.exec('SELECT body FROM sync_ledger').toArray(), sql.exec('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray()];
          for (const run of runs) expect(run).toThrow(message);
          expect([sql.exec('SELECT body FROM sync_ledger').toArray(), sql.exec('SELECT n, toc, body FROM sync_groups ORDER BY n').toArray()]).toEqual(before);
          reset();
        };
        const create = (): unknown => store.serve(request({ epoch: 'e0', cursor: 3, batch: 3, changes: [put('c')] }), 6);
        const editA = (): unknown => store.serve(request({ epoch: 'e0', cursor: 3, batch: 3, changes: [put('a', 'new', 1)] }), 6);
        const pull = (): unknown => store.serve(request({ device: 'other', epoch: 'e0' }), 6);
        const purge = (): unknown => store.purge(5 + (SYNC_LIMITS.tombstoneDays + 1) * 86_400_000);
        const listing = (groups: Listed[]): void => {
          sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify({ ...ledger, groups }));
        };

        // 一覧の、いちばん小さい番号・いちばん大きい番号・消した時刻が、目次と違う（前のまとまりは、目次だけを読むときにも、確かめる）。
        listing([{ ...first, min: 2, max: 2 }, second]);
        stops(/group 1 does not match its listing/, [create, editA, pull]);
        listing([{ ...first, max: 2 }, second]);
        stops(/group 1 does not match its listing/, [create, editA, pull]);
        listing([first, { ...second, min: 2 }]);
        stops(/group 2 does not match its listing/, [create, editA, pull, purge]);
        listing([first, { ...second, gone: 4 }]);
        stops(/group 2 does not match its listing/, [create, pull, purge]);
        listing([first, { ...second, gone: null }]);
        stops(/group 2 does not match its listing/, [create, pull]);
        listing([{ ...first, gone: 0 }, second]);
        stops(/group 1 does not match its listing/, [create, pull, purge]);

        // 中身の1件が、目次と違う（ID・番号・消した時刻・種類）。その1件を読むときに、止まる。
        const tocOne = JSON.parse(one.toc) as [string, number, number | null][];
        const itemOne = JSON.parse(one.body) as ServerItem;
        const body = (item: object): void => {
          sql.exec('UPDATE sync_groups SET body = ? WHERE n = 1', JSON.stringify(item));
        };
        body({ ...itemOne, id: (JSON.parse(two.body) as ServerItem).id });
        stops(/group 1 does not match its contents/, [editA, pull]);
        body({ ...itemOne, seq: 2 });
        stops(/group 1 does not match its contents/, [editA, pull]);
        body({ ...itemOne, deletedAt: 0 });
        stops(/group 1 does not match its contents/, [editA, pull]);
        body({ ...itemOne, kind: 'seal' });
        stops(/group 1 does not match its contents/, [editA, pull]);
        expect(tocOne).toEqual([[itemOne.id, 1, null]]);
        // 掃除も、外す1件を、目次と見比べる。
        sql.exec('UPDATE sync_groups SET body = ? WHERE n = 2', JSON.stringify({ ...(JSON.parse(two.body) as ServerItem), deletedAt: 6 }));
        stops(/group 2 does not match its contents/, [purge]);

        // 元に戻せば、動く。
        expect(pull()).toMatchObject({ status: 'ok', rows: [{ seq: 1 }, { seq: 3 }] });
        expect(create()).toMatchObject(applied);
        expect(purge()).toBe(1);
        expect(layout(sql)).toEqual([['a'], ['c']]);
      },
      { groupSize: 1 },
    );
  });

  it('掃除の1回の数は、まとまりをまたいで数える（1つめのまとまりで外した分を、引いてから、次を外す）', async () => {
    await inStore(
      (store, sql) => {
        const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
        expect(store.serve(request({ batch: 1, changes: ids.map((id) => put(id)) }), 0)).toMatchObject({ status: 'ok' });
        expect(layout(sql)).toEqual([
          ['a', 'b', 'c'],
          ['d', 'e', 'f'],
        ]);
        // 1つめのまとまりに、古い印を1つ。2つめのまとまりに、それより新しい印を2つ。
        expect(store.serve(request({ epoch: 'e0', cursor: 6, batch: 2, changes: [gone('a', 1)] }), 1000)).toMatchObject(applied);
        const two = request({ epoch: 'e0', cursor: 7, batch: 3, changes: [gone('d', 4), gone('e', 5)] });
        expect(store.serve(two, 2000)).toMatchObject({ status: 'ok', results: [{ outcome: 'applied' }, { outcome: 'applied' }] });
        const later = 2000 + (SYNC_LIMITS.tombstoneDays + 1) * 86_400_000;
        // 1回に 2 つまで：1回めは、a と、2つめのまとまりから1つだけ。
        expect(store.purge(later)).toBe(2);
        expect(layout(sql)).toEqual([
          ['b', 'c'],
          ['e', 'f'],
        ]);
        expect(store.purge(later)).toBe(1);
        expect(layout(sql)).toEqual([['b', 'c'], ['f']]);
        expect(store.purge(later)).toBe(0);
        expect(held(sql).meta).toMatchObject({ seq: 9, purged: 9 });
      },
      { groupSize: 500, purgeChunk: 2 },
    );
  });

  it('入れ物に渡した上限を、決まりに渡す（1件の上限と、合計の上限）', async () => {
    await inStore(
      (store, sql) => {
        // 1件の大きさは、本文の長さ＋40 バイトほど。保存量には、1件ごとに、目安の 100 バイトが足される。
        // 1件の上限（300 バイト）を越える n1 は、入らない。合計の上限（700 バイト）を越える n3 も、入らない。そのあとの、小さい n4 は、入る。
        const bodies: [string, number][] = [['n0', 100], ['n1', 300], ['n2', 100], ['n3', 100], ['n4', 10]];
        const answer = store.serve(request({ batch: 1, changes: bodies.map(([id, length]) => put(id, 'x'.repeat(length))) }), 0);
        expect(answer).toMatchObject({
          status: 'quota',
          results: [{ outcome: 'applied' }, { outcome: 'invalid', why: 'size' }, { outcome: 'applied' }, { outcome: 'quota' }, { outcome: 'applied' }],
        });
        expect(held(sql).items.map((item) => item.id)).toEqual(['n0', 'n2', 'n4']);
      },
      { quota: { totalBytes: 700, itemBytes: 300 } },
    );
  });

  it('1回の要求で書く行は、変わったまとまりと、台帳の1行。読む行は、台帳と、触れるまとまり', async () => {
    await inStore((store, sql, probe) => {
      const rows = (run: () => unknown): { read: number; written: number } => {
        rowsOf(probe);
        run();
        return rowsOf(probe);
      };
      const ids = Array.from({ length: 25 }, (_, index) => `n${index}`);
      // 初めての要求（台帳も、まとまりも、まだ無い）で、25 件を作る：まとまり1つと、台帳。
      expect(rows(() => expect(store.serve(request({ batch: 1, changes: ids.map((id) => put(id)) }), 0)).toMatchObject({ status: 'ok' }))).toEqual({
        read: 3,
        written: 2,
      });
      expect(layout(sql)).toEqual([ids]);
      // 1件を直す・1件を消す・1件を足す：どれも、その1件のいるまとまりと、台帳。
      for (const [batch, change] of [put('n3', 'c', 4), gone('n4', 5), put('new')].entries()) {
        const one = request({ epoch: 'e0', cursor: 25 + batch, batch: batch + 2, changes: [change] });
        expect(rows(() => expect(store.serve(one, 1000)).toMatchObject(applied))).toEqual({ read: 4, written: 2 });
      }
      // 種類が2つ変われば、まとまり2つと、台帳。
      const two = request({ epoch: 'e0', cursor: 28, batch: 5, changes: [put('n5', 'c', 6), sight('s')] });
      expect(rows(() => expect(store.serve(two, 1000)).toMatchObject({ status: 'ok' }))).toEqual({ read: 5, written: 3 });
      // 送るものも、受け取るものも無い要求は、台帳の1行を読むだけ。
      expect(rows(() => expect(store.serve(request({ epoch: 'e0', cursor: 30 }), 1000)).toMatchObject({ status: 'ok', rows: [] }))).toEqual({ read: 1, written: 0 });
      // 別の端末が、全部を受け取る：台帳と、まとまり2つを読む。何も書かない。
      const other = request({ device: 'other', epoch: 'e0', cursor: 0 });
      expect(rows(() => expect(store.serve(other, 1000)).toMatchObject({ status: 'ok', more: false }))).toEqual({ read: 3, written: 0 });
      // 掃除するものが無ければ、台帳の1行を読むだけ。あれば、その印のあるまとまりと、台帳を書く。
      const late = 1000 + SYNC_LIMITS.tombstoneDays * 86_400_000;
      expect(rows(() => expect(store.purge(late - 1)).toBe(0))).toEqual({ read: 1, written: 0 });
      expect(rows(() => expect(store.purge(late)).toBe(1))).toEqual({ read: 4, written: 2 });
      expect(held(sql).items.map((item) => item.id)).not.toContain('n4');
    });
  });

  it('初めての要求が、受け取るだけでも、断るものでも、台帳を1回だけ書く（世代の名前を、決める）', async () => {
    // 受け取るだけ・形の版が違う・サーバーより先の番号を持つ・知らない世代。
    for (const first of [request(), request({ format: 999 }), request({ epoch: 'e0', cursor: 7 }), request({ epoch: 'other' })]) {
      await inStore((store, sql, probe) => {
        expect(store.serve(first, 0)).not.toBeNull();
        expect(rowsOf(probe)).toEqual({ read: 2, written: 1 });
        expect(held(sql)).toEqual({ meta: newServerMeta('e0'), items: [] });
        // 2回めからは、書かない。
        expect(store.serve(first, 0)).not.toBeNull();
        expect(rowsOf(probe)).toEqual({ read: 1, written: 0 });
      });
    }
  });

  it('始めの大きさのまとまりに、入らなくなったら、新しいまとまりに足す', async () => {
    await inStore((store, sql, probe) => {
      // 1件は、約 30,000 字。3件で、始めの大きさ（100,000 字）に収まり、4件めは、入らない。
      const big = (id: string): Change => put(id, 'x'.repeat(30_000));
      expect(store.serve(request({ batch: 1, changes: ['a', 'b', 'c'].map(big) }), 0)).toMatchObject({ status: 'ok' });
      expect(layout(sql)).toEqual([['a', 'b', 'c']]);
      rowsOf(probe);
      expect(store.serve(request({ epoch: 'e0', cursor: 3, batch: 2, changes: ['d', 'e'].map(big) }), 0)).toMatchObject({ status: 'ok' });
      // 前のまとまりは、読んだだけで、書かない。
      expect(rowsOf(probe)).toEqual({ read: 4, written: 2 });
      expect(layout(sql)).toEqual([
        ['a', 'b', 'c'],
        ['d', 'e'],
      ]);
      expect(groupsOf(sql).map((group) => group.body.length <= GROUP_SIZE)).toEqual([true, true]);
    });
  });

  it('前からある1件は、その場で書き換える。大きくなって、まとまりに入らなくなったら、いちばん新しいまとまりへ移す', async () => {
    await inStore(
      (store, sql, probe) => {
        // 1件は、149 字。500 字のまとまりに、3件まで入る。
        expect(store.serve(request({ batch: 1, changes: ['a', 'b', 'c', 'd'].map((id) => put(id)) }), 0)).toMatchObject({ status: 'ok' });
        expect(groupsOf(sql).map((group) => group.body.length)).toEqual([449, 149]);
        expect(layout(sql)).toEqual([['a', 'b', 'c'], ['d']]);
        let batch = 1;
        /** いまの番号を土台にして、1件を書き換える（`body` が null なら、消す）。入れ物が、読んだ行と、書いた行の数を返す。 */
        const send = (id: string, body: string | null): { read: number; written: number } => {
          const now = held(sql);
          const base = now.items.find((item) => item.id === id)?.seq ?? 0;
          batch += 1;
          rowsOf(probe);
          const change = body === null ? gone(id, base) : put(id, body, base);
          expect(store.serve(request({ epoch: 'e0', cursor: now.meta?.seq ?? 0, batch, changes: [change] }), 0)).toMatchObject(applied);
          return rowsOf(probe);
        };
        // 前のまとまりの1件を、同じ大きさで直す：その場で書き換える（並びも、変わらない）。
        // 読むのは、台帳・いちばん新しいまとまり・目次で探した1つ・見つけたまとまりの中身と、書く文2つ。書くのは、そのまとまりと、台帳。
        expect(send('b', 'c')).toEqual({ read: 6, written: 2 });
        expect(layout(sql)).toEqual([['a', 'b', 'c'], ['d']]);
        // 大きくして、まとまりに入らなくなる：いちばん新しいまとまりへ移す（元のまとまりと、移った先と、台帳を書く）。
        expect(send('a', 'x'.repeat(61))).toEqual({ read: 7, written: 3 });
        expect(layout(sql)).toEqual([['b', 'c'], ['d', 'a']]);
        expect(groupsOf(sql).map((group) => group.body.length)).toEqual([299, 359]);
        // 移った先にも入らなければ、新しいまとまりを作る。
        expect(send('b', 'x'.repeat(301))).toEqual({ read: 7, written: 3 });
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b']]);
        // 足す先が、いっぱいなら、新しいまとまりを作る（前のまとまりは、書かない）。
        expect(send('e', 'b')).toEqual({ read: 6, written: 2 });
        expect(send('f', 'b')).toEqual({ read: 7, written: 2 });
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b'], ['e', 'f']]);
        // いちばん古いまとまりの1件を直す：前のまとまりは、新しい順に、目次だけを読んで探す。中身を読むのは、いちばん新しいまとまりと、見つけたまとまりだけ。
        probe.bodies = 0;
        expect(send('c', 'c')).toEqual({ read: 8, written: 2 });
        expect(probe.bodies).toBe(2);
        // いちばん新しいまとまりの1件を直す：前のまとまりは、読まない。
        expect(send('f', 'c')).toEqual({ read: 4, written: 2 });
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b'], ['e', 'f']]);
        // いちばん新しいまとまりの1件が、大きくなって入らなくなったときも、同じ。
        expect(send('e', 'x'.repeat(301))).toEqual({ read: 5, written: 3 });
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b'], ['f'], ['e']]);
        // 1件だけのまとまりは、大きさを越えても、その場で書き換える。
        expect(send('e', 'x'.repeat(5000))).toEqual({ read: 4, written: 2 });
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b'], ['f'], ['e']]);
        expect(groupsOf(sql).at(-1)?.body.length).toBeGreaterThan(5000);
        // 小さくすれば、また、足せる。
        send('e', 'b');
        send('g', 'b');
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b'], ['f'], ['e', 'g']]);
        // 消した印も、その場に置く。掃除で、印を外す。空になったまとまりは、行ごと消える。
        send('d', null);
        send('c', null);
        expect(layout(sql)).toEqual([['c'], ['d', 'a'], ['b'], ['f'], ['e', 'g']]);
        rowsOf(probe);
        expect(store.purge(SYNC_LIMITS.tombstoneDays * 86_400_000)).toBe(2);
        // 読むのは、台帳・印のあるまとまり2つと、書く文3つ。書くのは、まとまり2つ（1つは、行を消す）と、台帳。
        expect(rowsOf(probe)).toEqual({ read: 6, written: 3 });
        expect(layout(sql)).toEqual([['a'], ['b'], ['f'], ['e', 'g']]);
        expect(held(sql).meta).toMatchObject({ seq: 17, purged: 17 });
      },
      { groupSize: 500 },
    );
  });

  it('まとまりの大きさは、ちょうどまでは、入る（1字でも越えたら、分ける・移す）', async () => {
    // 149 字の1件が2つと、あいだの改行で、299 字。
    await inStore(
      (store, sql) => {
        expect(store.serve(request({ batch: 1, changes: [put('a'), put('b')] }), 0)).toMatchObject({ status: 'ok' });
        expect(groupsOf(sql).map((group) => group.body.length)).toEqual([299]);
        // 同じ大きさで直すなら、その場で。
        expect(store.serve(request({ epoch: 'e0', cursor: 2, batch: 2, changes: [put('a', 'c', 1)] }), 0)).toMatchObject(applied);
        expect(layout(sql)).toEqual([['a', 'b']]);
        // 1字増やすと、移す。
        expect(store.serve(request({ epoch: 'e0', cursor: 3, batch: 3, changes: [put('a', 'cc', 3)] }), 0)).toMatchObject(applied);
        expect(layout(sql)).toEqual([['b'], ['a']]);
      },
      { groupSize: 299 },
    );
    await inStore(
      (store, sql) => {
        expect(store.serve(request({ batch: 1, changes: [put('a'), put('b')] }), 0)).toMatchObject({ status: 'ok' });
        expect(layout(sql)).toEqual([['a'], ['b']]);
      },
      { groupSize: 298 },
    );
  });

  it('いちばん新しいまとまりが、掃除で消えたら、その種類の、1つ前のまとまりに足す。種類のまとまりが無くなったら、新しく作る', async () => {
    await inStore(
      (store, sql) => {
        expect(store.serve(request({ batch: 1, changes: [put('a'), put('b'), sight('s')] }), 0)).toMatchObject({ status: 'ok' });
        expect(layout(sql)).toEqual([['a'], ['b'], ['s']]);
        expect(store.serve(request({ epoch: 'e0', cursor: 3, batch: 2, changes: [gone('b', 2)] }), 0)).toMatchObject(applied);
        expect(store.purge(SYNC_LIMITS.tombstoneDays * 86_400_000)).toBe(1);
        expect(layout(sql)).toEqual([['a'], ['s']]);
        // a を小さくしておいて、足す：a のいるまとまりに入る。番号は、使い回さない。
        expect(store.serve(request({ epoch: 'e0', cursor: 4, batch: 3, changes: [put('c')] }), 0)).toMatchObject(applied);
        expect(groupsOf(sql).map((group) => [group.n, group.inside.map((item) => item.id)])).toEqual([
          [1, ['a']],
          [3, ['s']],
          [4, ['c']],
        ]);
        // 種類のまとまりを、全部なくしてから、足す。
        expect(store.serve(request({ epoch: 'e0', cursor: 5, batch: 4, changes: [gone('a', 1), gone('c', 5)] }), 0)).toMatchObject({ status: 'ok' });
        expect(store.purge(SYNC_LIMITS.tombstoneDays * 86_400_000)).toBe(2);
        expect(layout(sql)).toEqual([['s']]);
        expect(store.serve(request({ epoch: 'e0', cursor: 7, batch: 5, changes: [put('z')] }), 0)).toMatchObject(applied);
        expect(groupsOf(sql).map((group) => [group.n, group.inside.map((item) => item.id)])).toEqual([
          [3, ['s']],
          [5, ['z']],
        ]);
      },
      { groupSize: 1 },
    );
  });

  it('全部を受け取り直す端末にも、1回に、少しのまとまりしか読まない（まとめて入れた1件は、番号の続いたまとまりに並ぶ）', async () => {
    await inStore(
      (store, sql, probe) => {
        // 約 150 字の1件を、120 件。2,000 字のまとまり（十数件ずつ）に、分かれる。
        for (let batch = 0; batch < 6; batch++) {
          const changes = Array.from({ length: 20 }, (_, index) => put(`n${batch * 20 + index}`));
          const epoch = batch === 0 ? null : 'e0';
          expect(store.serve(request({ epoch, cursor: batch * 20, batch: batch + 1, changes }), 0)).toMatchObject({ status: 'ok' });
        }
        const groups = groupsOf(sql).length;
        expect(groups).toBeGreaterThan(8);
        // 別の端末が、1,000 字ずつ、全部を受け取る。
        let cursor = 0;
        let most = 0;
        const got: string[] = [];
        for (let round = 0; round < 200; round++) {
          rowsOf(probe);
          const answer = store.serve(request({ device: 'other', epoch: 'e0', cursor }), 0, 1000);
          if (answer === null || answer.status !== 'ok') throw new Error('unexpected');
          most = Math.max(most, rowsOf(probe).read);
          got.push(...answer.rows.map((row) => row.id));
          cursor = answer.cursor;
          if (!answer.more) break;
        }
        expect(got).toEqual(Array.from({ length: 120 }, (_, index) => `n${index}`));
        // 台帳と、まとまり2つまで（区切りが、まとまりの境をまたぐとき）。
        expect(most).toBeLessThanOrEqual(3);
      },
      { groupSize: 2000 },
    );
  });

  it('掃除は、1回に、決めた数までしか消さない', async () => {
    for (const size of [undefined, 1]) {
      await inStore(
        (store, sql, probe) => {
          const ids = ['a', 'b', 'c', 'd', 'e'];
          store.serve(request({ batch: 1, changes: ids.map((id) => put(id)) }), 0);
          expect(store.serve(request({ epoch: 'e0', cursor: 5, batch: 2, changes: ids.map((id) => gone(id, 5)) }), 1000)).toMatchObject({ status: 'ok' });
          expect(held(sql).items.every((item) => item.value === null)).toBe(true);
          const late = 1000 + SYNC_LIMITS.tombstoneDays * 86_400_000;
          // 期限の前は、消さない。
          expect(store.purge(late - 1)).toBe(0);
          rowsOf(probe);
          expect([store.purge(late), held(sql).items.length]).toEqual([2, 3]);
          // 書くのは、印を外したまとまりと、台帳だけ（数に入らなかった印のまとまりは、読みも、書きもしない）。
          expect(rowsOf(probe)).toEqual(size === 1 ? { read: 6, written: 3 } : { read: 4, written: 2 });
          expect([store.purge(late), held(sql).items.length]).toEqual([2, 1]);
          expect([store.purge(late), held(sql).items.length]).toEqual([1, 0]);
          expect(store.purge(late)).toBe(0);
          expect(held(sql).meta).toMatchObject({ seq: 10, purged: 10, bytes: 0 });
        },
        { purgeChunk: 2, ...(size === undefined ? {} : { groupSize: size }) },
      );
    }
  });

  it('掃除は、いちばん古い印を持つまとまりから、消した時刻の古い順に消す（番号の順でも、名前の順でもない）', async () => {
    // まとまりが1つのとき（その中で、古い順）と、1件ずつのとき（古い印のまとまりから）。
    for (const size of [undefined, 1]) {
      await inStore(
        (store, sql) => {
          store.serve(request({ batch: 1, changes: [put('a'), put('b'), put('c')] }), 0);
          // a を、あとの時刻に、先に消す（番号は、a が小さい）。b を、前の時刻に、あとで消す。c は、消さない。
          expect(store.serve(request({ epoch: 'e0', cursor: 3, batch: 2, changes: [gone('a', 1)] }), 2000)).toMatchObject(applied);
          expect(store.serve(request({ epoch: 'e0', cursor: 4, batch: 3, changes: [gone('b', 2)] }), 1000)).toMatchObject(applied);
          expect(held(sql).items.map((item) => [item.id, item.seq, item.deletedAt])).toEqual([
            ['a', 4, 2000],
            ['b', 5, 1000],
            ['c', 3, null],
          ]);
          const late = 2000 + SYNC_LIMITS.tombstoneDays * 86_400_000;
          // b の期限だけが過ぎたときは、b だけ。
          expect([store.purge(late - 1000), held(sql).items.map((item) => item.id)]).toEqual([1, ['a', 'c']]);
          expect(store.purge(late - 1)).toBe(0);
          expect([store.purge(late), held(sql).items.map((item) => item.id)]).toEqual([1, ['c']]);
        },
        { purgeChunk: 1, ...(size === undefined ? {} : { groupSize: size }) },
      );
      await inStore(
        (store, sql) => {
          store.serve(request({ batch: 1, changes: [put('a'), put('b')] }), 0);
          expect(store.serve(request({ epoch: 'e0', cursor: 2, batch: 2, changes: [gone('a', 1)] }), 2000)).toMatchObject(applied);
          expect(store.serve(request({ epoch: 'e0', cursor: 3, batch: 3, changes: [gone('b', 2)] }), 1000)).toMatchObject(applied);
          const late = 2000 + SYNC_LIMITS.tombstoneDays * 86_400_000;
          // 両方の期限が過ぎていても、1回に1つなら、古い b から。
          expect([store.purge(late), held(sql).items.map((item) => item.id)]).toEqual([1, ['a']]);
          expect([store.purge(late), held(sql).items.map((item) => item.id)]).toEqual([1, []]);
        },
        { purgeChunk: 1, ...(size === undefined ? {} : { groupSize: size }) },
      );
    }
  });

  it('返す分の区切りを、大きく渡したら、その大きさまで読んで、返す', async () => {
    await inStore((store) => {
      const big = (id: string): Change => put(id, 'x'.repeat(25_000));
      ['a', 'b', 'c', 'd'].forEach((id, index) => {
        const epoch = index === 0 ? null : 'e0';
        expect(store.serve(request({ epoch, batch: index + 1, changes: [big(id)] }), index)).toMatchObject(applied);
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
      expect(held(sql)).toEqual({ meta: { ...before.meta, epoch: 'e'.repeat(64), lineage: { e0: 1 } }, items: before.items });
    });
    // 入れ物が作る名前が、形に合わないときも、台帳を作らずに、止まる。
    names += 1;
    const stub = env.USER.get(env.USER.idFromName(`test-${names}`));
    await runInDurableObject(stub, (_instance, state) => {
      const store = new SyncStore(state.storage, ROOMY, { kinds: TEST_KINDS, newEpoch: () => 'e'.repeat(65) });
      expect(() => store.serve(request(), 0)).toThrow();
      expect(() => store.markRestored()).toThrow();
      expect(state.storage.sql.exec('SELECT count(*) AS n FROM sync_ledger').one()).toEqual({ n: 0 });
    });
  });

  it('戻したあとの手続きは、まだ、だれも来ていない入れ物でも、世代を変える。まとまりの一覧は、変えない', async () => {
    await inStore((store, sql) => {
      store.markRestored('e1');
      expect(held(sql)).toEqual({ meta: { ...newServerMeta('e1'), lineage: { e0: 0 } }, items: [] });
      expect(store.serve(request({ batch: 1, changes: [put('a')] }), 0)).toMatchObject(applied);
      const before = groupsOf(sql);
      store.markRestored('e2');
      expect(groupsOf(sql)).toEqual(before);
      expect(held(sql).meta).toMatchObject({ epoch: 'e2', lineage: { e0: 0, e1: 1 }, seq: 1 });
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
  afterEach(() => {
    vi.restoreAllMocks();
  });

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
    // 入れ物は、つないだ端末の要求だけを受ける（DK-0077。確かめは、user/devices.test.ts と api-devices.test.ts）。先に、つなぐ。
    for (const stub of [first, second]) for (const device of ['device-1', 'device-2']) expect(await stub.linkDevice(device, RUNNING)).toBe('linked');
    const ask = async (stub: typeof first, body: unknown): Promise<SyncResponse | null> => {
      const reply = await stub.sync(new TextEncoder().encode(JSON.stringify(body)), RUNNING);
      return reply.ok ? syncResponseSchema.parse(JSON.parse(reply.text)) : null;
    };
    // 本物の種類の表で、確かめる。形に合わない中身は、断られる（入れ物は、何も入れない）。
    const refused = await ask(first, { format: FORMAT, device: 'device-1', epoch: null, cursor: 0, full: false, batch: 1, changes: [version] });
    expect(refused).toMatchObject({ status: 'ok', results: [{ outcome: 'invalid', why: 'shape' }], rows: [] });
    expect(await ask(first, { nope: true })).toBeNull();
    const epochs = new Set<string>();
    for (const stub of [first, second]) {
      const answer = await ask(stub, { format: FORMAT, device: 'device-2', epoch: null, cursor: 0, full: false, batch: 0, changes: [] });
      if (answer === null || answer.status !== 'ok') throw new Error('unexpected');
      expect(answer.rows).toEqual([]);
      epochs.add(answer.epoch);
    }
    // 世代の名前は、入れ物ごとに、でたらめに作る。
    expect(epochs.size).toBe(2);
  });

  it('答えたあとで、期限の過ぎた、消した印を掃除する（その答えには、まだ、印が載る）', async () => {
    const stub = env.USER.get(env.USER.idFromName('user-purge'));
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    const ask = async (body: unknown): Promise<SyncResponse | null> => {
      const reply = await stub.sync(new TextEncoder().encode(JSON.stringify(body)), RUNNING);
      return reply.ok ? syncResponseSchema.parse(JSON.parse(reply.text)) : null;
    };
    const first = await ask({ format: FORMAT, device: 'device-1', epoch: null, cursor: 0, full: false, batch: 0, changes: [] });
    if (first === null || first.status !== 'ok') throw new Error('unexpected');
    // 期限の過ぎた印を、1つ置く（本物の種類の中身を作らずに、入れ物の表に、じかに書く）。
    const old = Date.now() - (SYNC_LIMITS.tombstoneDays + 1) * 86_400_000;
    const tombstone: ServerItem = { kind: 'route', id: 'x', seq: 1, value: null, deletedAt: old, fieldSeq: {} };
    await runInDurableObject(stub, (_instance, state) => {
      const body = JSON.stringify(tombstone);
      state.storage.sql.exec('INSERT INTO sync_groups (n, toc, body) VALUES (1, ?, ?)', tocOf([tombstone]), body);
      const meta: ServerMeta = { epoch: first.epoch, lineage: {}, seq: 1, purged: 0, bytes: SYNC_LIMITS.rowBytes, batches: {} };
      const ledger: Ledger = { meta, next: 2, groups: [listed(1, [tombstone])] };
      state.storage.sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(ledger));
    });
    // 長く離れていた端末は、この答えで、印を受け取れる（先に掃除すると、受け取れない）。
    const answer = await ask({ format: FORMAT, device: 'device-1', epoch: first.epoch, cursor: 0, full: false, batch: 0, changes: [] });
    expect(answer).toMatchObject({ status: 'ok', purged: 0, rows: [{ kind: 'route', id: 'x', seq: 1, value: null, deletedAt: old }] });
    // 答えたあとには、印が消えて、台帳が直っている。
    groupSize = GROUP_SIZE;
    const after = await runInDurableObject(stub, (_instance, state) => held(state.storage.sql));
    expect(after).toMatchObject({ meta: { seq: 1, purged: 1, bytes: 0 }, items: [] });
  });

  it('掃除で落ちても、答えは返す（変更は、入っている）。記録には、掃除の頭の語で、種類の名前と、位置だけ。直れば、次の要求で、掃除する', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const stub = env.USER.get(env.USER.idFromName('user-purge-broken'));
    expect(await stub.linkDevice('device-1', RUNNING)).toBe('linked');
    const send = async (body: unknown): Promise<string | null> => {
      const reply = await stub.sync(new TextEncoder().encode(JSON.stringify(body)), RUNNING);
      return reply.ok ? reply.text : null;
    };
    const read = (text: string | null): SyncResponse | null => (text === null ? null : syncResponseSchema.parse(JSON.parse(text)));
    const first = read(await send({ format: FORMAT, device: 'device-1', epoch: null, cursor: 0, full: false, batch: 0, changes: [] }));
    if (first === null || first.status !== 'ok') throw new Error('unexpected');
    // 期限の過ぎた印を持つ、古いまとまりを置く。目次は、正しい。中身は、JSON として読めない文字（保存が、壊れた、という見立て）。
    const SECRET = 'ここの文字は、どこにも出ない';
    const old = Date.now() - (SYNC_LIMITS.tombstoneDays + 1) * 86_400_000;
    const tombstone: ServerItem = { kind: 'route', id: 'x', seq: 1, value: null, deletedAt: old, fieldSeq: {} };
    const meta: ServerMeta = { epoch: first.epoch, lineage: {}, seq: 1, purged: 0, bytes: SYNC_LIMITS.rowBytes, batches: {} };
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('INSERT INTO sync_groups (n, toc, body) VALUES (1, ?, ?)', tocOf([tombstone]), SECRET);
      const ledger: Ledger = { meta, next: 2, groups: [listed(1, [tombstone])] };
      state.storage.sql.exec('UPDATE sync_ledger SET body = ?', JSON.stringify(ledger));
    });
    const stored = (): Promise<{ ledger: Ledger; groups: { n: number; body: string }[] }> =>
      runInDurableObject(stub, (_instance, state) => ({
        ledger: JSON.parse(state.storage.sql.exec<{ body: string }>('SELECT body FROM sync_ledger').one().body) as Ledger,
        groups: state.storage.sql.exec<{ n: number; body: string }>('SELECT n, body FROM sync_groups ORDER BY n').toArray(),
      }));
    // 印を、もう受け取った端末（番号 1 まで）が、ほかの種類の変更を、1つ送る。要求の分は、壊れたまとまりを、読まない。読むのは、掃除だけ。
    const change = outgoing(SYNC_KINDS, edit(SYNC_KINDS, newMemoryDevice('device-1'), 'firstTimes', FIRST_TIMES_ID, { marks: ['tour.done'] })).request;
    const request = { ...change, epoch: first.epoch, cursor: 1 };
    const text = await send(request);
    expect(text).not.toContain(SECRET);
    expect(read(text)).toMatchObject({ status: 'ok', cursor: 2, purged: 0, results: [{ outcome: 'applied' }], rows: [{ kind: 'firstTimes', seq: 2 }] });
    // 変更は、入っている。壊れたまとまりは、そのまま（掃除は、何も書いていない）。
    const after = await stored();
    expect(after.ledger.meta).toMatchObject({ seq: 2, purged: 0 });
    expect(after.ledger.groups.map((group) => group.n)).toEqual([1, 2]);
    expect(after.groups[0]).toEqual({ n: 1, body: SECRET });
    // 記録には、掃除の頭の語と、種類の名前と、入れ物の中の位置。読めなかった文字は、出ない。
    expect(logged.mock.calls.map((call) => call.slice(0, 2))).toEqual([['user store cleanup failed', 'SyntaxError']]);
    expect(logged.mock.calls[0]?.slice(2).some((position) => /user\/sync-store\.ts:\d+:\d+$/.test(String(position)))).toBe(true);
    expect(JSON.stringify(logged.mock.calls)).not.toContain(SECRET);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('JSON');
    // 送り直しには、もう入っている、と答える。掃除は、また試して、また落ちる（要求のたびに、1行）。
    expect(read(await send(request))).toMatchObject({ status: 'ok', cursor: 2, purged: 0, results: [{ outcome: 'duplicate' }] });
    expect(logged.mock.calls.map((call) => call[0])).toEqual(['user store cleanup failed', 'user store cleanup failed']);
    // まとまりを直すと、次の要求のあとで、掃除される。記録は、増えない。
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec('UPDATE sync_groups SET body = ? WHERE n = 1', JSON.stringify(tombstone));
    });
    expect(read(await send({ format: FORMAT, device: 'device-1', epoch: first.epoch, cursor: 2, full: false, batch: 0, changes: [] }))).toMatchObject({ status: 'ok', purged: 0, rows: [] });
    const repaired = await stored();
    expect(repaired.ledger.meta).toMatchObject({ seq: 2, purged: 1 });
    expect(repaired.groups.map((group) => group.n)).toEqual([2]);
    expect(logged.mock.calls).toHaveLength(2);
  });
});
