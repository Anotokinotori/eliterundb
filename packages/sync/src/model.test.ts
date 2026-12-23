import { describe, expect, it } from 'vitest';
import type { DeviceEffect } from './device.ts';
import type { JsonObject } from './json.ts';
import { kindOf } from './kinds.ts';
import type { MemoryDevice, MemoryServer } from './memory.ts';
import { costOf } from './server.ts';
import {
  RANDOM_TARGETS,
  ROOMY,
  TEST_KINDS,
  alive,
  canon,
  exchange,
  newWorld,
  pass,
  random,
  randomValue,
  remove,
  restore,
  settleAll,
  stored,
  write,
  type World,
} from './testing.ts';
import { DELETED, WHOLE, itemKey } from './wire.ts';

// でたらめな操作を、種を決めて回す（DK-0055）。端末3台が、書く・消す・やりとりする（要求や返事が届かないこともある）。
// 日が過ぎて、消した印が掃除される。サーバーが、前の時点に戻る。サーバーの答えが、小さく区切られて、行が、あとから届くこともある。
// 最後に、全部の端末を落ち着かせて、4つのことを確かめる。
// ① 全部の端末が、サーバーと同じ中身になる。
// ② 本人が書いた値は、サーバーに届いたか、その端末の退避かごみ箱に残っている（古い取り込みは、別）。
// ③ 消されたことを知らない変更では、消したものが戻らない。
//    知らない端末とは、その1件を、生きたまま持っていて（サーバーに届いていた・受け取っていた）、消されたのを、まだ受け取っていない端末。
//    手元でも消している端末（消すのを送っている途中・消してから作り直そうとしている）と、その1件を持っていない端末が、
//    同じ名前で作るのは、別（消えているのを見たうえの変更・別のもの）。
//    合わせるものは、消して作り直したあとも、消したときに入っていた分が、知らない端末の中身と合わさって、戻らない
//    （足す番号を、2回は同じにしない回で見る。消した印が掃除されたあとで作り直したものは、サーバーが、消したことを覚えていないので、別）。
// ④ だれも消していないものは、全部ある。

const DEVICES = 3;
const FIELD_KINDS = new Set(['note', 'range']);

type Targets = readonly (readonly [kind: string, id: string])[];

interface Model {
  readonly world: World;
  readonly rand: () => number;
  /** 本人が、最後に書いた値（端末・1件・項目 → 値）。丸ごとを1つとして扱う種類は、項目が `*`。 */
  readonly wrote: Map<string, string>;
  /** 本人が足した、祈願の1件（端末・1件・持ち主・番号）。 */
  readonly added: Set<string>;
  /**
   * その端末の、まだ届いていない書き込みが、消えているのを見たうえ（その端末で、見えていなかった：消えていた・無かった）のものか。
   * サーバーで、その1件が消されたら、それを持っていた端末は、もう、見たうえではない（消されたことを、まだ知らない）。
   */
  readonly blind: Map<string, boolean>;
  /**
   * その端末の「入れる」変更に、サーバーが、生きている1件を持って答えた（端末・1件）。答えが届かなかったときも、数える。
   * その端末の手元から、その1件が無くなったら（消した・消されたのを受け取った）、外す（同じ名前で、あとから作るものは、別のもの）。
   */
  readonly reached: Set<string>;
  readonly written: Set<string>;
  readonly removed: Set<string>;
  readonly snapshots: MemoryServer[];
  /** 書く相手（種類と ID）と、合わせるものに足す番号の幅。 */
  readonly targets: Targets;
  readonly entries: number;
  /** 合わせるものが、サーバーで消されたときに、入っていた分（1件 → 持ち主・番号）。消した印が掃除されたら、外す。 */
  readonly dead: Map<string, Set<string>>;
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

function writeSomething(model: Model, index: number): void {
  const [kind, id] = pick(model, model.targets);
  const key = itemKey(kind, id);
  const now = alive(device(model, index))[key];
  const value = randomValue(model.rand, kind, id, now, model.entries);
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
  forget(model, index);
}

/** 手元から無くなった1件は、もう「サーバーに届いていた」に数えない。 */
function forget(model: Model, index: number): void {
  for (const at of model.reached) {
    const [who, key] = at.split('|') as [string, string];
    if (Number(who) === index && (device(model, index).items.get(key)?.value ?? null) === null) model.reached.delete(at);
  }
}

/** 合わせるものの、中に入っている分（持ち主・番号）。 */
function entriesOf(value: JsonObject | null | undefined): string[] {
  return ((value?.['entries'] ?? []) as number[]).map((entry) => `${value?.['owner'] as string}|${entry}`);
}

/** サーバーと端末が持つものは、いつも、形の確かめを通る。台帳の数も、合っている。 */
function checkShapes(model: Model): void {
  const { world } = model;
  let bytes = 0;
  for (const [key, item] of world.server.items) {
    expect(itemKey(item.kind, item.id)).toBe(key);
    expect(item.seq).toBeLessThanOrEqual(world.server.meta.seq);
    for (const seq of Object.values(item.fieldSeq)) expect(seq).toBeLessThanOrEqual(item.seq);
    bytes += costOf(item);
    if (item.value === null) continue;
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
  // たまに、サーバーの答えを、小さく区切る（変更への答えは届くが、行は、あとのやりとりで届く）。
  world.pullBytes = int(model, 4) === 0 ? 150 + int(model, 500) : undefined;
  model.log.push(`talk ${index}${lost === null ? '' : ` (${lost} lost)`}${world.pullBytes === undefined ? '' : ` (page ${world.pullBytes})`}`);
  exchange(world, index, lost);
  world.pullBytes = undefined;
  // ③ 消されていたものが、このやりとりで戻ったなら、この端末は、消えているのを見たうえで、書いている。
  if (!model.restored) {
    for (const [key, item] of world.server.items) {
      if (item.value !== null && buried.has(key) && wasDeleted(key)) {
        expect(model.blind.get(`${index}|${key}`), `revived ${key}`).toBe(true);
      }
    }
  }
  // ③ 合わせるものを消したときに入っていた分は、作り直したあとも、戻らない。
  if (model.entries > 1000 && !model.restored) {
    for (const [key, item] of world.server.items) {
      if (item.kind !== 'tally') continue;
      const dead = model.dead.get(key) ?? new Set();
      expect(entriesOf(item.value).filter((entry) => dead.has(entry)), `back in ${key}`).toEqual([]);
      if (item.value === null) model.dead.set(key, new Set([...dead, ...entriesOf(before.get(key)?.value)]));
    }
  }
  // このやりとりで消されたものを、生きたまま持っている端末（サーバーに届いていた・受け取っていた）は、消されたことを、まだ知らない。
  // 手元でも消している端末（消すのを送っている途中のもの・消してから、作り直そうとしているものも）は、消えているのを見たうえで、書いている。
  for (const [key, item] of world.server.items) {
    if (item.value !== null || (before.get(key)?.value ?? null) === null) continue;
    world.devices.forEach((one, other) => {
      const at = `${other}|${key}`;
      const here = one.items.get(key);
      const sending = one.meta.pending?.changes.some((change) => change.op === 'delete' && itemKey(change.kind, change.id) === key);
      const deleting = sending === true || (here !== undefined && (here.value === null || here.dirty.includes(DELETED)));
      if (other !== index && !deleting && (model.reached.has(at) || here?.known === true)) model.blind.set(at, false);
    });
  }
  const answered = world.answered;
  if (answered !== null && (answered.response.status === 'ok' || answered.response.status === 'quota')) {
    for (const change of answered.request.changes) {
      const key = itemKey(change.kind, change.id);
      if (change.op === 'put' && (world.server.items.get(key)?.value ?? null) !== null) model.reached.add(`${index}|${key}`);
    }
  }
  forget(model, index);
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
    for (const key of model.dead.keys()) if (!model.world.server.items.has(key)) model.dead.delete(key);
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

function run(seed: number, steps: number, restores: boolean, targets: Targets = RANDOM_TARGETS, entries = 12): void {
  const rand = random(seed);
  const model: Model = {
    world: newWorld(DEVICES, TEST_KINDS, ROOMY),
    rand,
    wrote: new Map(),
    added: new Set(),
    blind: new Map(),
    reached: new Set(),
    written: new Set(),
    removed: new Set(),
    snapshots: [],
    targets,
    entries,
    dead: new Map(),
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
    for (let seed = 1; seed <= 400; seed++) run(seed, 140, false);
  });

  it('合わせるものを、消して、作り直すのが続いても、4つのことが守られる（消した分は、戻らない）', LONG, () => {
    const targets = [['tally', 'p'], ['tally', 'p'], ['tally', 'q'], ['note', 'a']] as const;
    for (let seed = 2001; seed <= 2300; seed++) run(seed, 140, false, targets, 1_000_000_000);
  });

  it('サーバーを前の時点に戻すことが混ざっても、①②④が守られる', LONG, () => {
    for (let seed = 1001; seed <= 1300; seed++) run(seed, 140, true);
  });
});
