import { STOP_NAMES, type StopName } from '@eliterundb/api-contract';
import { env, runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { Hono } from 'hono';
import { afterEach, expect, test, vi } from 'vitest';
import { WITHDRAW_WAIT_MS } from './account/withdrawal.ts';
import { resumeSite, stopSite } from './admin/site.ts';
import { QUIET_WATCH } from './catalog/fake-source.ts';
import { entry, type EntryBindings } from './entry.ts';
import { RUNNING, stoppedDb } from './fake-stops.ts';
import type { Admin } from './login/admin.ts';
import { CUT_KEEP_MS, listCuts } from './recovery/cuts.ts';
import { emptyShared, forgetBackups } from './recovery/fake-backups.ts';
import { forgetCuts, restore, snapshot, type Snapshot, watchedCuts } from './recovery/fake-cuts.ts';
import { reapplyCuts } from './recovery/reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './recovery/restore.ts';
import { failure } from './refuse.ts';
import { runScheduled } from './scheduled.ts';
import { migrate, type SharedDb } from './shared/db.ts';
import { ERASE_WAIT_MS } from './user/erasure.ts';
import type { UserStore } from './user/user-store.ts';

// ボタンで止める・戻す（DK-0156）を、でたらめな順で動かす：途中で落ちる・答えだけが失われる・重なる・読みが遅れて返る・共有のデータを
// 前の時点へ戻す（3とおり）。どのときも、要求が通るか・消す処理が動くかが、最後に押したとおりかを見る。共有のデータ・記録・写し・
// 利用者ごとの入れ物は、試験の実行環境の、本物。

const RUNS = 8;
const STEPS = 60;
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const START = 4_000_000_000_000;
const db: SharedDb = env.DB;
const BY = { account: 'acc-admin' } as Admin;
const READ = 'SELECT name FROM site_stops';
/** 押す名前（このコードの知らない名前も、表にあることがある）。 */
const NAMES = [...STOP_NAMES, 'old-name'] as readonly StopName[];

let now = START;
afterEach(async () => {
  vi.restoreAllMocks();
  await migrate(db);
  for (const table of ['accounts', 'site_stops', 'admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
});

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

const FEATURES = ['sync', 'records', 'withdrawal', 'catalog'] as const;
type Feature = (typeof FEATURES)[number];
const app = new Hono<{ Bindings: EntryBindings }>().onError((error) => failure(error));
for (const feature of FEATURES) app.get(`/${feature}`, entry({ feature, who: 'anyone' }), (c) => c.text('through'));

const rows = async () => Object.fromEntries((await db.prepare(`SELECT name, stopped_at FROM site_stops`).all<{ name: string; stopped_at: number }>()).results.map((row) => [row.name, row.stopped_at]));
const noted = async () => new Map((await listCuts(env)).filter(({ kind }) => kind === 'site-stop').map(({ id, at }) => [id, at]));

/** 書く取引だけを、落とす（`fails`：書かない・`late`：書けたのに、答えが失われる）。 */
const pressing = (how: 'fails' | 'late' | null): SharedDb => ({
  prepare: (sql) => db.prepare(sql),
  batch: async (statements) => {
    if (how === 'fails') throw new Error('fake: down');
    const answer = await db.batch(statements);
    if (how === 'late') throw new Error('fake: lost');
    return answer;
  },
});
/** 止める物を読む文を、`gate` まで返さない。`early`：先に読んでおく。 */
const gated = (gate: Promise<void>, early: boolean): SharedDb => ({
  prepare: (sql) => {
    if (sql !== READ) return db.prepare(sql);
    const all = async () => {
      if (!early) await gate;
      const answer = await db.prepare(sql).all();
      await gate;
      return answer;
    };
    return { all } as unknown as ReturnType<SharedDb['prepare']>;
  },
  batch: (statements) => db.batch(statements),
});

async function run(seed: number): Promise<Record<string, number>> {
  const random = randomFrom(seed);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  const done: Record<string, number> = {};
  const trail: string[] = [];
  const count = (what: string) => {
    done[what] = (done[what] ?? 0) + 1;
    trail.push(`${((now - START) / DAY).toFixed(2)} ${what}`);
  };

  now = START + seed * 1000 * DAY;
  await migrate(db);
  for (const table of ['accounts', 'site_stops', 'admin_log', 'pulse']) await db.prepare(`DELETE FROM ${table}`).run();
  await forgetCuts();
  await forgetBackups();
  const OPEN = { DB: db, USER: env.USER, CUTS: env.CUTS, BACKUPS: env.BACKUPS, ...QUIET_WATCH };
  const HALTED = { ...OPEN, HALT: 'site' };
  await runScheduled(OPEN, now);

  /** 止まっているはずの名前と、その時刻。 */
  let held = new Map<string, number>();
  /** 記録に、まだ入っていないかもしれない、止め。 */
  const unnoted = new Set<string>();
  /** 最後に押したのは「戻す」なのに、前の時点へ戻して、また止まった名前（別の写しを選び直すと、その写しのとおりになる）。 */
  let returned = new Set<string>();
  let saved: { readonly at: number; readonly taken: Snapshot; readonly names: ReadonlySet<string> } | null = null;

  /** ボタンの分で、その機能の道が止まるはずか。 */
  const stops = (feature: Feature, names: Iterable<string> = held.keys()) => [...names].some((name) => name === feature || name === 'site' || name === 'old-name');
  /** 通ったか（止まっていれば 503、分からなければ 500）。 */
  const send = async (feature: Feature, DB: SharedDb = db, HALT = '') => {
    const res = await app.request(`https://app.example/${feature}`, {}, { DB, HALT, SESSION_EPOCH: 'e' });
    expect((await res.text()) === 'through').toBe(res.status === 200);
    return res.status;
  };
  const same = async () => expect(await rows()).toStrictEqual(Object.fromEntries(held));

  /** 止める。`how`：書く取引が、どうなるか。`note`：記録が、どうなるか。 */
  const stop = async (name: StopName, how: 'fails' | 'late' | null, note: 'fails' | 'late' | null) => {
    const { CUTS } = watchedCuts(env.CUTS, note === null ? {} : { note });
    const pressed = stopSite({ CUTS }, pressing(how), BY, name, now);
    if (how === null) expect(await pressed).toStrictEqual({ stoppedAt: held.get(name) ?? now });
    else await expect(pressed).rejects.toThrow('fake');
    if (how === 'fails') return count('stop: nothing written');
    if (how === null && note !== 'fails') unnoted.delete(name);
    else if (!held.has(name)) unnoted.add(name);
    if (!held.has(name)) held.set(name, now);
    count(how === 'late' ? 'stop: the answer is lost' : note === null ? 'stop' : `stop: the log ${note}`);
  };
  const resume = async (name: StopName, how: 'fails' | 'late' | null, drop: 'fails' | 'late' | null) => {
    const { CUTS } = watchedCuts(env.CUTS, drop === null ? {} : { drop });
    const pressed = resumeSite({ CUTS }, pressing(how), BY, name, now);
    if (how === null) expect(await pressed).toStrictEqual({ resumed: held.has(name) });
    else await expect(pressed).rejects.toThrow('fake');
    if (how === 'fails') return count('resume: nothing written');
    held.delete(name);
    unnoted.delete(name);
    returned.delete(name);
    count(how === 'late' ? 'resume: the answer is lost' : drop === null ? 'resume' : `resume: the log ${drop}`);
  };
  const press = async (stopping: boolean, name: StopName) => {
    const how = random() < 0.1 ? 'fails' : random() < 0.1 ? 'late' : null;
    const log = random() < 0.12 ? 'fails' : random() < 0.08 ? 'late' : null;
    await (stopping ? stop : resume)(name, how, log);
    await same();
  };

  /** 消す時刻の来た、退会の人を1人置いて、時刻で動く処理を回す。 */
  const visit = async (broken: boolean) => {
    const id = `acc-${seed}-${trail.length}`;
    await db.batch([
      db.prepare(`INSERT INTO accounts (id, discord_id, created_at, admitted_at) VALUES (?1, 'discord-' || ?1, 1, 1)`).bind(id),
      db.prepare(`INSERT INTO withdrawals (account_id, requested_at, due_at, erasing_at) VALUES (?1, 1, ?2, NULL)`).bind(id, now),
    ]);
    const visited = runScheduled({ ...OPEN, DB: broken ? stoppedDb(db, { answer: 'fails' }).DB : db }, now);
    if (broken) await expect(visited).rejects.toThrow();
    else await visited;
    const due = (await db.prepare(`SELECT due_at FROM withdrawals WHERE account_id = ?`).bind(id).first<{ due_at: number }>())?.due_at ?? null;
    const paused = stops('withdrawal');
    expect(due).toBe(broken ? now : paused ? now + WITHDRAW_WAIT_MS : null);
    count(broken ? 'visit: unknown' : paused ? 'visit: postponed' : 'visit: erased');
    await db.prepare(`DELETE FROM withdrawals`).run();
    await db.prepare(`DELETE FROM accounts`).run();
    // 残す長さの中の止めは、どれも、記録にある（書けなかった分も、ここで入る）。
    const log = await noted();
    for (const [name, at] of held) if (at > now - CUT_KEEP_MS) expect(log.get(name), name).toBeGreaterThanOrEqual(at);
    unnoted.clear();
  };

  /** 写しを消す予約の期限に、目覚ましを鳴らす。 */
  const ring = async (broken: boolean) => {
    const stub = env.USER.get(env.USER.newUniqueId());
    await stub.linkDevice('device-1', RUNNING);
    const { dueAt } = await stub.eraseCopy(RUNNING);
    now = dueAt;
    if (broken) {
      await runInDurableObject<UserStore, void>(stub, (instance) => {
        const inside = instance as unknown as { env: Record<string, unknown> };
        inside.env = { ...inside.env, DB: stoppedDb(db, { answer: 'fails' }).DB };
      });
    }
    expect(await runDurableObjectAlarm(stub)).toBe(true);
    const [devices, due] = await runInDurableObject(stub, (_instance, { storage: { sql } }) => [sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sync_devices`).one().n, sql.exec<{ due_at: number }>(`SELECT due_at FROM copy_erasure`).toArray()[0]?.due_at ?? null]);
    const paused = stops('sync') || stops('withdrawal');
    expect([devices, due]).toStrictEqual(broken ? [1, dueAt] : paused ? [1, now + ERASE_WAIT_MS] : [0, null]);
    count(broken ? 'ring: unknown' : paused ? 'ring: postponed' : 'ring: erased');
  };

  /** 写しを取った時に、止まっていた名前（写しが増えるたびに、そのときの姿を覚える。支度の写しは、戻す前の姿）。 */
  const names = new Map<number, ReadonlySet<string>>();
  const remember = async () => {
    for (const { takenAt } of (await lookAt(HALTED, BY, undefined, now)).backups) if (!names.has(takenAt)) names.set(takenAt, new Set(held.keys()));
  };
  /** 戻したあと：止めていた物は、止まったまま。増えるのは、戻した先か、記録に、あったものだけ。 */
  const back = async (how: string, before: ReadonlySet<string>, log: ReadonlySet<string>, lost: ReadonlySet<string>) => {
    const after = await rows();
    await remember();
    for (const name of held.keys()) {
      if (lost.has(name)) count('back: a stop is lost with the data');
      else if (returned.has(name) && !(name in after)) count('back: a returned one is gone again');
      else expect(after, `${how} ${name}`).toHaveProperty(name);
      if (!before.has(name) && name in after) count('back: stopped again from the log');
    }
    for (const name of Object.keys(after)) {
      expect(before.has(name) || log.has(name), `${how} ${name}`).toBe(true);
      if (!held.has(name)) count('back: a resumed one is stopped again');
    }
    returned = new Set(Object.keys(after).filter((name) => !held.has(name) || returned.has(name)));
    held = new Map(Object.entries(after));
    unnoted.clear();
    for (const name of held.keys()) if (!log.has(name)) unnoted.add(name);
    saved = null;
    count(`back: ${how}`);
  };
  const rewind = async () => {
    if (saved === null) return;
    const { at, taken, names } = saved;
    const prepared = await prepareRollback(HALTED, BY, at, now);
    if (prepared === null || 'refused' in prepared) return count('back: refused');
    expect(prepared.noted).toBe(true);
    const log = new Set((await noted()).keys());
    await restore(db, taken);
    // 当て直すまでは、`HALT` で、止まっている。
    expect(await send('records', db, 'site')).toBe(503);
    now += 1;
    expect(await reapplyCuts(HALTED, BY, true, now)).toHaveProperty('changed');
    await back('rewound', names, log, new Set());
  };
  const copied = async (losing: boolean) => {
    const { backups } = await lookAt(HALTED, BY, undefined, now);
    const usable = backups.filter((one) => one.usable && !one.discarded);
    if (usable.length === 0) return count('back: no copy');
    const { takenAt } = pick(usable);
    if (!losing) {
      // 写しから戻す前の支度が、書けなかった記録を足す。
      expect(await restoreBackup(HALTED, BY, { takenAt, anyway: true }, now)).toHaveProperty('applied');
    } else {
      await emptyShared(db);
      expect(await restoreBackup(HALTED, BY, { takenAt, anyway: true }, now)).toHaveProperty('applied');
    }
    const log = new Set((await noted()).keys());
    const before = names.get(takenAt) ?? new Set<string>();
    await back(losing ? 'lost' : 'from a copy', before, log, losing ? new Set([...unnoted].filter((name) => !before.has(name))) : new Set());
  };
  await remember();

  const STEPS_OF: readonly (readonly [weight: number, step: () => Promise<unknown>])[] = [
    [8, () => press(true, pick(NAMES))],
    [9, () => press(false, held.size > 0 && random() < 0.8 ? (pick([...held.keys()]) as StopName) : pick(NAMES))],
    [
      8,
      async () => {
        const feature = pick(FEATURES);
        const how = pick(['real', 'real', 'fails'] as const);
        const HALT = pick(['', '', 'later', 'site', feature]);
        const halted = HALT === 'site' || HALT === feature;
        expect(await send(feature, how === 'real' ? db : stoppedDb(db, { answer: 'fails' }).DB, HALT)).toBe(halted ? 503 : how === 'fails' ? 500 : stops(feature) ? 503 : 200);
        count(halted ? 'ask: halted by the secret' : how === 'fails' ? 'ask: unknown' : stops(feature) ? 'ask: stopped' : 'ask: through');
      },
    ],
    [
      // 読みが返らないうちに、押される。押したあとの要求は、押したとおり。前からの要求は、読んだとおり。
      5,
      async () => {
        const feature = pick(FEATURES);
        const early = random() < 0.5;
        const before = stops(feature);
        let open: () => void = () => undefined;
        const first = send(feature, gated(new Promise((resolve) => (open = resolve)), early));
        // 先に読む形では、読み終わるのを待つ。
        await db.prepare(READ).all();
        const [stopping, name] = [random() < 0.6, pick(['site', feature, pick(NAMES)] as readonly StopName[])];
        await press(stopping, name);
        expect(await send(feature)).toBe(stops(feature) ? 503 : 200);
        open();
        const passed = (await first) === 200;
        expect(passed).toBe(early ? !before : !stops(feature));
        if (passed && stops(feature)) count('overlap: read before the stop');
        else count(early ? 'overlap: read early' : 'overlap: read late');
      },
    ],
    [
      // 2人が、同時に押す。どちらが残っても、そのあとの要求は、残ったとおり。
      3,
      async () => {
        const name = pick(NAMES);
        const both: readonly (() => Promise<unknown>)[] = [() => stopSite(env, db, BY, name, now), () => resumeSite(env, db, BY, name, now)];
        await Promise.all((random() < 0.5 ? both : both.toReversed()).map((run) => run()));
        held = new Map(Object.entries(await rows()));
        returned.delete(name);
        if (held.has(name)) unnoted.add(name);
        else unnoted.delete(name);
        for (const feature of FEATURES) expect(await send(feature)).toBe(stops(feature) ? 503 : 200);
        count(held.has(name) ? 'both at once: stopped' : 'both at once: resumed');
      },
    ],
    [4, async () => (await visit(random() < 0.3), remember())],
    [3, () => ring(random() < 0.3)],
    [2, async () => ((saved = { at: now, taken: await snapshot(db), names: new Set(held.keys()) }), (now += 1), count('save'))],
    [2, async () => (await takeNow(OPEN, BY, now), await remember(), count('copy'))],
    [2, rewind],
    [1.5, () => copied(false)],
    [1, () => copied(true)],
    [2, () => ((now += Math.floor(random() * 50) * DAY), Promise.resolve(count('days pass')))],
  ];
  const total = STEPS_OF.reduce((sum, [weight]) => sum + weight, 0);
  try {
    for (let i = 0; i < STEPS; i++) {
      now += 1 + Math.floor(random() * 2 * HOUR);
      let at = random() * total;
      await (STEPS_OF.find(([weight]) => (at -= weight) < 0) ?? STEPS_OF[0])?.[1]();
      await same();
    }
  } catch (error) {
    throw new Error(`種 ${seed}：\n${trail.slice(-25).join('\n')}\n${String((error as Error).message)}`, { cause: error });
  }
  return done;
}

test(
  `でたらめな順に ${STEPS} 回ずつ、${RUNS} とおり：要求は、最後に押したとおりに通り、止まっている・分からないあいだは消えず、前の時点へ戻しても、止めた物は、止まったまま`,
  async () => {
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const total: Record<string, number> = {};
    for (let seed = 1; seed <= RUNS; seed++) for (const [what, n] of Object.entries(await run(seed))) total[what] = (total[what] ?? 0) + n;
    // 見方が、空振りしていない。
    const asked = ['through', 'stopped', 'unknown', 'halted by the secret'].map((how) => `ask: ${how}`);
    const pressed = ['stop', 'resume'].flatMap((what) => [what, `${what}: nothing written`, `${what}: the answer is lost`, `${what}: the log fails`, `${what}: the log late`]);
    const crossed = ['overlap: read early', 'overlap: read late', 'overlap: read before the stop', 'both at once: stopped', 'both at once: resumed'];
    const erasing = ['visit', 'ring'].flatMap((what) => [`${what}: erased`, `${what}: postponed`, `${what}: unknown`]);
    const back = ['rewound', 'from a copy', 'lost', 'stopped again from the log', 'a resumed one is stopped again'].map((how) => `back: ${how}`);
    for (const what of [...asked, ...pressed, ...crossed, ...erasing, ...back]) expect(total[what] ?? 0, what).toBeGreaterThan(0);
  },
  120_000,
);
