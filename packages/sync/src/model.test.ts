import { describe, expect, it } from 'vitest';
import type { DeviceEffect } from './device.ts';
import { jsonSize, type Json, type JsonObject } from './json.ts';
import { kindOf } from './kinds.ts';
import type { MemoryDevice, MemoryServer } from './memory.ts';
import {
  ROOMY,
  TEST_KINDS,
  alive,
  canon,
  exchange,
  newWorld,
  pass,
  random,
  remove,
  restore,
  settleAll,
  stored,
  write,
  type World,
} from './testing.ts';
import { WHOLE, itemKey } from './wire.ts';

// でたらめな操作を、種を決めて回す（DK-0055）。端末3台が、書く・消す・やりとりする（要求や返事が届かないこともある）。
// 日が過ぎて、消した印が掃除される。サーバーが、前の時点に戻る。
// 最後に、全部の端末を落ち着かせて、4つのことを確かめる。
// ① 全部の端末が、サーバーと同じ中身になる。
// ② 本人が書いた値は、サーバーに届いたか、その端末の退避かごみ箱に残っている（古い取り込みは、別）。
// ③ 消されたことを知らない変更では、消したものが戻らない。
// ④ だれも消していないものは、全部ある。

const DEVICES = 3;
const FIELD_KINDS = new Set(['note', 'range']);

interface Model {
  readonly world: World;
  readonly rand: () => number;
  /** 本人が、最後に書いた値（端末・1件・項目 → 値）。丸ごとを1つとして扱う種類は、項目が `*`。 */
  readonly wrote: Map<string, string>;
  /** 本人が足した、祈願の1件（端末・1件・持ち主・番号）。 */
  readonly added: Set<string>;
  /** 最後に書いたとき、その端末で、その1件が見えていなかった（消えていた・無かった）か。 */
  readonly blind: Map<string, boolean>;
  readonly written: Set<string>;
  readonly removed: Set<string>;
  readonly snapshots: MemoryServer[];
  restored: boolean;
  readonly log: string[];
}

function int(model: Model, below: number): number {
  return Math.floor(model.rand() * below);
}

function pick<T>(model: Model, list: readonly T[]): T {
  return list[int(model, list.length)] as T;
}

function device(model: Model, index: number): MemoryDevice {
  return model.world.devices[index] as MemoryDevice;
}

function nextValue(model: Model, kind: string, id: string, now: JsonObject | undefined): JsonObject | null {
  switch (kind) {
    case 'note': {
      const value: Record<string, Json> = { ...(now ?? { id, title: 't', body: 'b', tags: [] }) };
      for (let count = 1 + int(model, 2); count > 0; count--) {
        const field = pick(model, ['title', 'body', 'tags']);
        value[field] = field === 'tags' ? (int(model, 2) === 0 ? [] : [`g${int(model, 3)}`]) : `${field[0]}${int(model, 4)}`;
      }
      return value;
    }
    case 'range': {
      const low = typeof now?.['low'] === 'number' ? now['low'] : 0;
      const high = typeof now?.['high'] === 'number' ? now['high'] : 9;
      // 手元では、いつも、形に合うものを書く（下は、上を越えない）。別々の端末の変更が合わさると、合わなくなることがある。
      return int(model, 2) === 0 ? { id, low: int(model, high + 1), high } : { id, low, high: low + int(model, 10 - low) };
    }
    case 'sight': {
      if (int(model, 10) < 7) return { name: id, origin: 'imported', observedAt: 1000 + int(model, 60), level: int(model, 90) };
      const observedAt = typeof now?.['observedAt'] === 'number' ? now['observedAt'] : 1000 + int(model, 60);
      return { name: id, origin: 'entered', observedAt, level: int(model, 90) };
    }
    case 'tally': {
      const entry = 1 + int(model, 12);
      const owner = typeof now?.['owner'] === 'string' ? now['owner'] : int(model, 10) === 0 ? 'v' : 'u';
      // たまに、別の持ち主のものに、丸ごと替える（合わせられない）。
      if (int(model, 20) === 0) return { pool: id, owner: owner === 'u' ? 'v' : 'u', entries: [entry] };
      const entries = Array.isArray(now?.['entries']) ? (now['entries'] as number[]) : [];
      return { pool: id, owner, entries: [...new Set([...entries, entry])].sort((a, b) => a - b) };
    }
    default:
      // 変えない種類。同じ ID には、いつも、同じ中身。
      return now === undefined ? { id, text: `seal-${id}` } : null;
  }
}

function writeSomething(model: Model, index: number): void {
  const [kind, id] = pick(model, [
    ['note', 'a'],
    ['note', 'a'],
    ['note', 'b'],
    ['note', 'c'],
    ['range', 'r'],
    ['sight', 'hu'],
    ['sight', 'xq'],
    ['tally', 'p'],
    ['seal', 's1'],
    ['seal', 's2'],
  ] as const);
  const key = itemKey(kind, id);
  const now = alive(device(model, index))[key];
  const value = nextValue(model, kind, id, now);
  if (value === null) return;
  const at = `${index}|${key}`;

  // 見えていないものを書いた（作った・ごみ箱から戻した）なら、消されたことを知ったうえの変更。
  // 見えているものを書いたなら、まだ送っていない、知ったうえの変更の続きのときだけ、そう数える。
  const unsent = (device(model, index).items.get(key)?.dirty.length ?? 0) > 0;
  model.blind.set(at, now === undefined || (unsent && model.blind.get(at) === true));

  if (kind === 'tally') {
    const owner = value['owner'] as string;
    const entries = value['entries'] as number[];
    const before = now?.['owner'] === owner ? (now['entries'] as number[]) : [];
    // 本人が、手元で、自分で書き換えて無くした分は、数えない。
    for (const old of model.added) {
      const [, , oldOwner, oldEntry] = old.slice(at.length - key.length).split('|');
      if (old.startsWith(`${at}|`) && (oldOwner !== owner || !entries.includes(Number(oldEntry)))) model.added.delete(old);
    }
    for (const entry of entries) {
      if (!before.includes(entry)) model.added.add(`${at}|${owner}|${entry}`);
    }
  } else if (FIELD_KINDS.has(kind)) {
    for (const [field, next] of Object.entries(value)) {
      if (now === undefined || canon(now[field]) !== canon(next)) model.wrote.set(`${at}|${field}`, canon(next));
    }
  } else if (now === undefined || canon(now) !== canon(value)) {
    model.wrote.set(`${at}|${WHOLE}`, canon(value));
  }
  model.written.add(key);
  model.log.push(`write ${index} ${key} ${JSON.stringify(value)}`);
  write(model.world, index, kind, value, id);
}

function removeSomething(model: Model, index: number): void {
  const keys = Object.keys(alive(device(model, index)));
  if (keys.length === 0) return;
  const key = pick(model, keys);
  const [kind, id] = key.split('/') as [string, string];
  model.removed.add(key);
  model.log.push(`remove ${index} ${key}`);
  remove(model.world, index, kind, id);
}

/** サーバーと端末が持つものは、いつも、形の確かめを通る。台帳の数も、合っている。 */
function checkShapes(model: Model): void {
  const { world } = model;
  let bytes = 0;
  for (const [key, item] of world.server.items) {
    expect(itemKey(item.kind, item.id)).toBe(key);
    expect(item.seq).toBeLessThanOrEqual(world.server.meta.seq);
    for (const seq of Object.values(item.fieldSeq)) expect(seq).toBeLessThanOrEqual(item.seq);
    if (item.value === null) continue;
    bytes += jsonSize(item.value);
    expect(kindOf(world.kinds, item.kind)?.idOf(item.value)).toBe(item.id);
  }
  expect(world.server.meta.bytes).toBe(bytes);
  for (const one of world.devices) {
    for (const item of one.items.values()) {
      if (item.value !== null) expect(kindOf(world.kinds, item.kind)?.idOf(item.value)).toBe(item.id);
    }
  }
}

function talk(model: Model, index: number): void {
  const { world } = model;
  const before = world.server.items;
  const wasDeleted = (key: string): boolean => world.buried.has(key) && (before.get(key)?.value ?? null) === null;
  const buried = new Set(world.buried);
  const roll = int(model, 10);
  const lost = roll === 0 ? 'request' : roll === 1 ? 'response' : null;
  model.log.push(`talk ${index}${lost === null ? '' : ` (${lost} lost)`}`);
  exchange(world, index, lost);
  // ③ 消されていたものが、このやりとりで戻ったなら、この端末は、消えているのを見たうえで、書いている。
  if (!model.restored) {
    for (const [key, item] of world.server.items) {
      if (item.value !== null && buried.has(key) && wasDeleted(key)) {
        expect(model.blind.get(`${index}|${key}`), `revived ${key}`).toBe(true);
      }
    }
  }
  checkShapes(model);
}

function step(model: Model, restores: boolean): void {
  const index = int(model, DEVICES);
  const roll = int(model, 100);
  if (roll < 36) writeSomething(model, index);
  else if (roll < 44) removeSomething(model, index);
  else if (roll < 92) talk(model, index);
  else if (roll < 95) {
    const days = 30 + int(model, 80);
    model.log.push(`pass ${days} days`);
    pass(model.world, days);
  } else if (!restores) talk(model, index);
  else if (roll < 98 || model.snapshots.length === 0) {
    model.log.push('snapshot');
    model.snapshots.push(model.world.server);
  } else {
    model.log.push('restore');
    model.restored = true;
    restore(model.world, pick(model, model.snapshots));
  }
}

function covers(effect: DeviceEffect, kind: string, id: string, field: string, value: string): boolean {
  if ((effect.type !== 'stash' && effect.type !== 'trash') || effect.kind !== kind || effect.id !== id) return false;
  return field === WHOLE ? canon(effect.value) === value : canon(effect.value[field]) === value;
}

function checkEnd(model: Model): void {
  const { world } = model;
  settleAll(world, 300);
  checkShapes(model);
  const server = stored(world.server);

  // ① 全部の端末が、サーバーと同じ。送るものも、断られたものも、残っていない。
  world.devices.forEach((one, index) => {
    expect(alive(one), `device ${index}`).toEqual(server);
    expect([...one.items.values()].filter((item) => item.dirty.length > 0 || item.rejected !== null)).toEqual([]);
  });

  // ② 本人が書いた値は、サーバーに届いたか、その端末の退避かごみ箱にある。
  for (const [at, value] of model.wrote) {
    const [index, key, field] = at.split('|') as [string, string, string];
    const [kind, id] = key.split('/') as [string, string];
    const held = world.history.get(key) ?? [];
    const reached = held.some((seen) => (field === WHOLE ? canon(seen) : canon(seen[field])) === value);
    const kept = device(model, Number(index)).effects.some((effect) => covers(effect, kind, id, field, value));
    // 古い取り込みは、あとで見た状態に負けて、何も残さない（DK-0041）。
    const written = kind === 'sight' ? (JSON.parse(value) as JsonObject) : null;
    const stale =
      written !== null &&
      written['origin'] === 'imported' &&
      held.some((seen) => (seen['observedAt'] as number) >= (written['observedAt'] as number));
    expect(reached || kept || stale, `lost ${at} = ${value}`).toBe(true);
  }
  for (const at of model.added) {
    const [index, key, owner, entry] = at.split('|') as [string, string, string, string];
    const [kind, id] = key.split('/') as [string, string];
    const has = (value: JsonObject): boolean =>
      value['owner'] === owner && (value['entries'] as number[]).includes(Number(entry));
    const reached = (world.history.get(key) ?? []).some(has);
    const kept = device(model, Number(index)).effects.some(
      (effect) => (effect.type === 'stash' || effect.type === 'trash') && effect.kind === kind && effect.id === id && has(effect.value),
    );
    expect(reached || kept, `lost entry ${at}`).toBe(true);
  }

  // ④ だれも消していないものは、全部ある。
  for (const key of model.written) {
    if (!model.removed.has(key)) expect(Object.keys(server), `missing ${key}`).toContain(key);
  }
}

/** うまくいかなかったときに、いまの様子を、文字にする。 */
function dump(model: Model): string {
  const { world } = model;
  const lines = [`server ${JSON.stringify(world.server.meta)}`];
  world.devices.forEach((one, index) => {
    lines.push(`device ${index} ${JSON.stringify(one.meta)}`);
    for (const [key, item] of one.items) {
      const there = world.server.items.get(key);
      if (item.dirty.length > 0 || item.rejected !== null || canon(item.value) !== canon(there?.value ?? null)) {
        lines.push(`  ${key} here ${JSON.stringify(item)}`, `  ${key} there ${JSON.stringify(there ?? null)}`);
      }
    }
  });
  return lines.join('\n');
}

function run(seed: number, steps: number, restores: boolean): void {
  const rand = random(seed);
  const model: Model = {
    world: newWorld(DEVICES, TEST_KINDS, ROOMY),
    rand,
    wrote: new Map(),
    added: new Set(),
    blind: new Map(),
    written: new Set(),
    removed: new Set(),
    snapshots: [],
    restored: false,
    log: [],
  };
  try {
    for (let count = 0; count < steps; count++) step(model, restores);
    checkEnd(model);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`seed ${seed}: ${message}\n${model.log.slice(-25).join('\n')}\n${dump(model)}`, { cause: error });
  }
}

// 種の数が多いので、遅い機械（CI）でも終わるように、時間の上限を、長く取る。
const LONG = { timeout: 300_000 };

describe('でたらめな操作', () => {
  it('書く・消す・届かない・掃除が混ざっても、4つのことが守られる', LONG, () => {
    for (let seed = 1; seed <= 250; seed++) run(seed, 140, false);
  });

  it('サーバーを前の時点に戻すことが混ざっても、①②④が守られる', LONG, () => {
    for (let seed = 1001; seed <= 1200; seed++) run(seed, 140, true);
  });
});
