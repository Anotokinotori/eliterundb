// 試験のための、種類の表と、端末 N 台とサーバーの模型。試験からだけ使う。
import type { Computed, EpochMs } from '@eliterundb/domain';
import { z } from 'zod';
import type { DeviceEffect, DeviceItem } from './device.ts';
import type { Json, JsonObject } from './json.ts';
import { merged, observed, written, type SyncKinds } from './kinds.ts';
import {
  edit,
  erase,
  incoming,
  newMemoryDevice,
  newMemoryServer,
  outgoing,
  purge,
  serve,
  type MemoryDevice,
  type MemoryServer,
} from './memory.ts';
import { markRestored, type SyncQuota } from './server.ts';
import { itemKey, readRequest, readResponse, type ServerItem, type SyncRequest, type SyncResponse } from './wire.ts';

const id = z.string().min(1).max(40);

/** 本人が書くもの。項目ごとに見比べる。 */
export const noteSchema = z.strictObject({ id, title: z.string(), body: z.string(), tags: z.array(z.string()) });
export type Note = z.infer<typeof noteSchema>;

/** 本人が書くもの。項目をまたぐ決まり（下は、上を越えない）を持つ。 */
export const rangeSchema = z
  .strictObject({ id, low: z.int(), high: z.int() })
  .refine((range) => range.low <= range.high, { path: ['high'] });

/** 作ったら変えないもの。 */
export const sealSchema = z.strictObject({ id, text: z.string() });

/** 取り込み直せるもの。名前ごとに1つ。 */
export const sightSchema = z.strictObject({
  name: id,
  origin: z.enum(['imported', 'entered']),
  observedAt: z.int().min(0),
  level: z.int(),
});
export type Sight = z.infer<typeof sightSchema>;

/** 端末どうしで合わせるもの。持ち主が違えば、合わせられない。 */
export const tallySchema = z.strictObject({ pool: id, owner: z.string(), entries: z.array(z.int()) });
export type Tally = z.infer<typeof tallySchema>;

function mergeTallies(a: Tally, b: Tally): Computed<Tally, string> {
  if (a.owner !== b.owner) return { has: false, why: 'different-owner' };
  const entries = [...new Set([...a.entries, ...b.entries])].sort((x, y) => x - y);
  return { has: true, value: { ...a, entries } };
}

/** 試験の種類の表。4つの決まりを、1つずつ持つ。 */
export const TEST_KINDS = {
  note: written(noteSchema, (note) => note.id, 'fields'),
  range: written(rangeSchema, (range) => range.id, 'fields'),
  seal: written(sealSchema, (seal) => seal.id, 'frozen'),
  sight: observed(
    sightSchema as unknown as z.ZodType<Sight & { readonly observedAt: EpochMs }>,
    (sight) => sight.name,
    (sight) => sight.origin === 'imported',
  ),
  tally: merged(tallySchema, (tally) => tally.pool, mergeTallies),
} as const satisfies SyncKinds;

export const ROOMY: SyncQuota = { totalBytes: 50_000_000, itemBytes: 2_000_000 };
export const DAY = 86_400_000;

/**
 * 模型に行った操作と、そのあとの模型の姿（模型の値は、書き換えないので、そのまま持てる）。
 * 本物の入れ物（端末の保存・サーバーの保存）の試験が、同じ操作を入れ物に流して、姿を見比べる（DK-0055）。
 */
export type Trace =
  | { readonly op: 'edit'; readonly device: number; readonly kind: string; readonly id: string; readonly value: JsonObject; readonly after: MemoryDevice }
  | { readonly op: 'erase'; readonly device: number; readonly kind: string; readonly id: string; readonly after: MemoryDevice }
  | { readonly op: 'outgoing'; readonly device: number; readonly request: SyncRequest; readonly after: MemoryDevice }
  | {
      readonly op: 'incoming';
      readonly device: number;
      readonly request: SyncRequest;
      readonly response: SyncResponse;
      readonly after: MemoryDevice;
    }
  | {
      readonly op: 'serve';
      readonly request: SyncRequest;
      readonly now: number;
      readonly quota: SyncQuota;
      /** 1回に返す大きさの目安を、小さくしたときの値（ふだんは、無い）。 */
      readonly pullBytes: number | undefined;
      readonly response: SyncResponse;
      readonly after: MemoryServer;
    }
  | { readonly op: 'purge'; readonly now: number; readonly after: MemoryServer }
  | { readonly op: 'restore'; readonly epoch: string; readonly snapshot: MemoryServer; readonly after: MemoryServer };

/**
 * 端末 N 台と、サーバー。
 * - `history`：サーバーが、一度でも持った中身（1件の名前 → 中身の列）。
 * - `buried`：サーバーが、一度でも消した印を持った1件。
 * - `answered`：最後のやりとりで、サーバーが受けた要求と、作った答え（答えが、端末に届かなかったときも）。
 * - `pullBytes`：サーバーが、1回に返す大きさの目安を、小さくする（行が、あとから届く場面を作る）。ふだんは、渡さない。
 */
export interface World {
  /** 入れ物に同じ操作を流して、模型と見比べるための記録。取らないときは、null。 */
  trace: Trace[] | null;
  kinds: SyncKinds;
  quota: SyncQuota;
  server: MemoryServer;
  devices: MemoryDevice[];
  now: number;
  epochs: number;
  history: Map<string, JsonObject[]>;
  buried: Set<string>;
  last: (SyncResponse | null)[];
  answered: { readonly request: SyncRequest; readonly response: SyncResponse } | null;
  pullBytes: number | undefined;
}

export function newWorld(devices: number, kinds: SyncKinds = TEST_KINDS, quota: SyncQuota = ROOMY, trace = false): World {
  return {
    trace: trace ? [] : null,
    kinds,
    quota,
    server: newMemoryServer('e0'),
    devices: Array.from({ length: devices }, (_, index) => newMemoryDevice(`device-${index}`)),
    now: 1_800_000_000_000,
    epochs: 0,
    history: new Map(),
    buried: new Set(),
    last: Array.from({ length: devices }, () => null),
    answered: null,
    pullBytes: undefined,
  };
}

/** 項目の並びによらない、値の書き方（同じ値なら、同じ文字になる）。 */
export function canon(value: Json | undefined): string {
  if (value === undefined) return 'undefined';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  const object = value as JsonObject;
  return `{${Object.keys(object)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${canon(object[key])}`)
    .join(',')}}`;
}

function note(world: World, item: ServerItem): void {
  const key = itemKey(item.kind, item.id);
  if (item.value === null) {
    world.buried.add(key);
    return;
  }
  world.history.set(key, [...(world.history.get(key) ?? []), item.value]);
}

/** 通信に載せたのと同じに、文字にしてから読み直し、受け取る側の確かめに通す。 */
function overWire<T>(read: (body: unknown) => T | null, value: T): T {
  const got = read(JSON.parse(JSON.stringify(value)));
  if (got === null) throw new Error('形に合わない');
  return got;
}

/**
 * 端末 `index` が、サーバーと1回やりとりする。
 * - `lost` が `request` なら、要求が届かない。`response` なら、サーバーは受けたが、返事が届かない。
 */
export function exchange(world: World, index: number, lost: 'request' | 'response' | null = null): SyncResponse | null {
  const out = outgoing(world.kinds, world.devices[index] as MemoryDevice);
  world.devices[index] = out.device;
  world.trace?.push({ op: 'outgoing', device: index, request: out.request, after: out.device });
  world.answered = null;
  if (lost === 'request') return null;
  const request: SyncRequest = overWire(readRequest, out.request);
  const served = serve(world.kinds, world.server, request, world.now, world.quota, world.pullBytes);
  for (const item of served.server.items.values()) {
    if (world.server.items.get(itemKey(item.kind, item.id)) !== item) note(world, item);
  }
  world.server = served.server;
  world.trace?.push({
    op: 'serve',
    request,
    now: world.now,
    quota: world.quota,
    pullBytes: world.pullBytes,
    response: served.response,
    after: served.server,
  });
  const response = overWire(readResponse, served.response);
  world.answered = { request, response };
  if (lost === 'response') return null;
  const after = incoming(world.kinds, out.device, out.request, response);
  world.devices[index] = after;
  world.trace?.push({ op: 'incoming', device: index, request: out.request, response, after });
  world.last[index] = response;
  return response;
}

export function write(world: World, index: number, kind: string, value: JsonObject, itemId: string): void {
  const after = edit(world.kinds, world.devices[index] as MemoryDevice, kind, itemId, value);
  world.devices[index] = after;
  world.trace?.push({ op: 'edit', device: index, kind, id: itemId, value, after });
}

export function remove(world: World, index: number, kind: string, itemId: string): void {
  const after = erase(world.devices[index] as MemoryDevice, kind, itemId);
  world.devices[index] = after;
  world.trace?.push({ op: 'erase', device: index, kind, id: itemId, after });
}

/** 日を進めて、消した印を掃除する。 */
export function pass(world: World, days: number): void {
  world.now += days * DAY;
  world.server = purge(world.server, world.now);
  world.trace?.push({ op: 'purge', now: world.now, after: world.server });
}

/** サーバーを、前に取っておいた姿に戻し、世代を変える。 */
export function restore(world: World, snapshot: MemoryServer): void {
  world.epochs += 1;
  const epoch = `e${world.epochs}`;
  world.server = { meta: markRestored(snapshot.meta, epoch), items: snapshot.items };
  world.trace?.push({ op: 'restore', epoch, snapshot, after: world.server });
}

function quiet(device: MemoryDevice): boolean {
  return (
    device.meta.pending === null &&
    !device.meta.full &&
    [...device.items.values()].every((item) => item.dirty.length === 0 || item.rejected !== null || item.over)
  );
}

/** 全部の端末が、送るものも受け取るものも無くなるまで、やりとりを繰り返す。落ち着かなければ、例外。 */
export function settleAll(world: World, rounds = 60): void {
  for (let round = 0; round < rounds; round++) {
    let moved = false;
    world.devices.forEach((before, index) => {
      const response = exchange(world, index);
      const after = world.devices[index] as MemoryDevice;
      const more = response !== null && response.status !== 'reload' && (response.status === 'resync' || response.more);
      if (more || !quiet(after) || after.meta.cursor !== before.meta.cursor) moved = true;
    });
    if (!moved) return;
  }
  throw new Error('落ち着かない');
}

/** 端末の、生きている1件（名前 → 中身）。 */
export function alive(device: MemoryDevice): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  for (const [key, item] of [...device.items].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (item.value !== null) out[key] = item.value;
  }
  return out;
}

/** サーバーの、生きている1件（名前 → 中身）。 */
export function stored(server: MemoryServer): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  for (const [key, item] of [...server.items].sort(([a], [b]) => (a < b ? -1 : 1))) {
    if (item.value !== null) out[key] = item.value;
  }
  return out;
}

export function item(world: World, index: number, kind: string, itemId: string): DeviceItem | undefined {
  return (world.devices[index] as MemoryDevice).items.get(itemKey(kind, itemId));
}

export function effects<T extends DeviceEffect['type']>(
  world: World,
  index: number,
  type: T,
): Extract<DeviceEffect, { type: T }>[] {
  return (world.devices[index] as MemoryDevice).effects.filter(
    (effect): effect is Extract<DeviceEffect, { type: T }> => effect.type === type,
  );
}

type Stashed = Omit<Extract<DeviceEffect, { type: 'stash' }>, 'why'>;

function stashed(world: World, index: number, why: 'lost' | 'replaced'): Stashed[] {
  return effects(world, index, 'stash')
    .filter((effect) => effect.why === why)
    .map(({ why: _why, ...rest }) => rest);
}

/** 退避のうち、まだ届いていない手元の値が、負けたもの。 */
export function lost(world: World, index: number): Stashed[] {
  return stashed(world, index, 'lost');
}

/** 退避のうち、届いていた値が、ほかの端末の変更で書き換わる前のもの。 */
export function replaced(world: World, index: number): Stashed[] {
  return stashed(world, index, 'replaced');
}

/** 種を決めた、小さな乱数（mulberry32）。 */
export function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = state;
    mixed = Math.imul(mixed ^ (mixed >>> 15), mixed | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** でたらめな操作が書く相手（種類と ID）。よく書くものは、2回入れてある。 */
export const RANDOM_TARGETS = [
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
] as const;

/**
 * でたらめな操作で書く、次の値（`now` は、手元の、いまの値）。書かないときは、null。
 * 手元では、いつも、形に合うものを書く。別々の端末の変更が合わさると、合わなくなることがある。
 * `entries` は、合わせるものに足す番号の幅（大きくすると、同じ番号を、2回は足さない）。
 */
export function randomValue(
  rand: () => number,
  kind: string,
  id: string,
  now: JsonObject | undefined,
  entries = 12,
): JsonObject | null {
  const int = (below: number): number => Math.floor(rand() * below);
  const pick = <T>(list: readonly T[]): T => list[int(list.length)] as T;
  switch (kind) {
    case 'note': {
      const value: Record<string, Json> = { ...(now ?? { id, title: 't', body: 'b', tags: [] }) };
      for (let count = 1 + int(2); count > 0; count--) {
        const field = pick(['title', 'body', 'tags']);
        value[field] = field === 'tags' ? (int(2) === 0 ? [] : [`g${int(3)}`]) : `${field[0]}${int(4)}`;
      }
      return value;
    }
    case 'range': {
      const low = typeof now?.['low'] === 'number' ? now['low'] : 0;
      const high = typeof now?.['high'] === 'number' ? now['high'] : 9;
      // 手元では、いつも、形に合うものを書く（下は、上を越えない）。別々の端末の変更が合わさると、合わなくなることがある。
      return int(2) === 0 ? { id, low: int(high + 1), high } : { id, low, high: low + int(10 - low) };
    }
    case 'sight': {
      if (int(10) < 7) return { name: id, origin: 'imported', observedAt: 1000 + int(60), level: int(90) };
      const observedAt = typeof now?.['observedAt'] === 'number' ? now['observedAt'] : 1000 + int(60);
      return { name: id, origin: 'entered', observedAt, level: int(90) };
    }
    case 'tally': {
      const entry = 1 + int(entries);
      const owner = typeof now?.['owner'] === 'string' ? now['owner'] : int(10) === 0 ? 'v' : 'u';
      // たまに、別の持ち主のものに、丸ごと替える（合わせられない）。
      if (int(20) === 0) return { pool: id, owner: owner === 'u' ? 'v' : 'u', entries: [entry] };
      const held = Array.isArray(now?.['entries']) ? (now['entries'] as number[]) : [];
      return { pool: id, owner, entries: [...new Set([...held, entry])].sort((a, b) => a - b) };
    }
    default:
      // 変えない種類。同じ ID には、いつも、同じ中身。
      return now === undefined ? { id, text: `seal-${id}` } : null;
  }
}

/**
 * でたらめな操作を、世界に流す（書く・消す・やりとりする〔要求や返事が、届かないこともある。答えが、小さく区切られることもある〕・
 * 日が過ぎる・サーバーが戻る）。
 * ここでは、何も確かめない。本物の入れ物の試験が、`world.trace` の操作を入れ物に流して、模型と見比べるのに使う。
 * 決まりそのものの確かめは、`model.test.ts`。
 */
export function scramble(world: World, seed: number, steps: number, restores: boolean): void {
  const rand = random(seed);
  const int = (below: number): number => Math.floor(rand() * below);
  const snapshots: MemoryServer[] = [];
  for (let count = 0; count < steps; count++) {
    const index = int(world.devices.length);
    const roll = int(100);
    if (roll < 36) {
      const [kind, id] = RANDOM_TARGETS[int(RANDOM_TARGETS.length)] as (typeof RANDOM_TARGETS)[number];
      const value = randomValue(rand, kind, id, alive(world.devices[index] as MemoryDevice)[itemKey(kind, id)]);
      if (value !== null) write(world, index, kind, value, id);
    } else if (roll < 44) {
      const keys = Object.keys(alive(world.devices[index] as MemoryDevice));
      if (keys.length > 0) {
        const [kind, id] = (keys[int(keys.length)] as string).split('/') as [string, string];
        remove(world, index, kind, id);
      }
    } else if (roll < 92 || (!restores && roll >= 95)) {
      const lost = int(10);
      world.pullBytes = int(4) === 0 ? 150 + int(500) : undefined;
      exchange(world, index, lost === 0 ? 'request' : lost === 1 ? 'response' : null);
      world.pullBytes = undefined;
    } else if (roll < 95) pass(world, 30 + int(80));
    else if (roll < 98 || snapshots.length === 0) snapshots.push(world.server);
    else restore(world, snapshots[int(snapshots.length)] as MemoryServer);
  }
}
