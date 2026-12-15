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
import {
  itemKey,
  syncRequestSchema,
  syncResponseSchema,
  type ServerItem,
  type SyncRequest,
  type SyncResponse,
} from './wire.ts';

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
 * 端末 N 台と、サーバー。
 * - `history`：サーバーが、一度でも持った中身（1件の名前 → 中身の列）。
 * - `buried`：サーバーが、一度でも消した印を持った1件。
 */
export interface World {
  kinds: SyncKinds;
  quota: SyncQuota;
  server: MemoryServer;
  devices: MemoryDevice[];
  now: number;
  epochs: number;
  history: Map<string, JsonObject[]>;
  buried: Set<string>;
  last: (SyncResponse | null)[];
}

export function newWorld(devices: number, kinds: SyncKinds = TEST_KINDS, quota: SyncQuota = ROOMY): World {
  return {
    kinds,
    quota,
    server: newMemoryServer('e0'),
    devices: Array.from({ length: devices }, () => newMemoryDevice()),
    now: 1_800_000_000_000,
    epochs: 0,
    history: new Map(),
    buried: new Set(),
    last: Array.from({ length: devices }, () => null),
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

/** 通信に載せたのと同じに、文字にしてから読み直し、形の確かめに通す。 */
function overWire<T>(schema: z.ZodType<T>, value: T): T {
  return schema.parse(JSON.parse(JSON.stringify(value)));
}

/**
 * 端末 `index` が、サーバーと1回やりとりする。
 * - `lost` が `request` なら、要求が届かない。`response` なら、サーバーは受けたが、返事が届かない。
 */
export function exchange(world: World, index: number, lost: 'request' | 'response' | null = null): SyncResponse | null {
  const out = outgoing(world.kinds, world.devices[index] as MemoryDevice);
  world.devices[index] = out.device;
  if (lost === 'request') return null;
  const request: SyncRequest = overWire(syncRequestSchema, out.request);
  const served = serve(world.kinds, world.server, `device-${index}`, request, world.now, world.quota);
  for (const item of served.server.items.values()) {
    if (world.server.items.get(itemKey(item.kind, item.id)) !== item) note(world, item);
  }
  world.server = served.server;
  const response = overWire(syncResponseSchema, served.response);
  if (lost === 'response') return null;
  world.devices[index] = incoming(world.kinds, out.device, out.request, response);
  world.last[index] = response;
  return response;
}

export function write(world: World, index: number, kind: string, value: JsonObject, itemId: string): void {
  world.devices[index] = edit(world.kinds, world.devices[index] as MemoryDevice, kind, itemId, value);
}

export function remove(world: World, index: number, kind: string, itemId: string): void {
  world.devices[index] = erase(world.devices[index] as MemoryDevice, kind, itemId);
}

/** 日を進めて、消した印を掃除する。 */
export function pass(world: World, days: number): void {
  world.now += days * DAY;
  world.server = purge(world.server, world.now);
}

/** サーバーを、前に取っておいた姿に戻し、世代を変える。 */
export function restore(world: World, snapshot: MemoryServer): void {
  world.epochs += 1;
  world.server = { meta: markRestored(snapshot.meta, `e${world.epochs}`), items: snapshot.items };
}

function quiet(device: MemoryDevice): boolean {
  return (
    device.meta.pending === null &&
    !device.meta.full &&
    [...device.items.values()].every((item) => item.dirty.length === 0 || item.rejected !== null)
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
