// メモリの中だけで動く、サーバーと端末（DK-0055）。
//
// 入れ物（サーバーの保存・端末の保存）が守る手順を、ここに、いちばん小さい形で書く。本物の入れ物は、同じ手順を、
// 1回の書き込みの中で行う。試験は、この模型の上で、筋書きと、でたらめな操作を回す。
import {
  applyResponse,
  buildOutbox,
  finishFullPull,
  isForgettable,
  newDeviceMeta,
  rebase,
  removeLocal,
  requestOf,
  sweepAbsent,
  writeLocal,
  type DeviceEffect,
  type DeviceItem,
  type DeviceMeta,
  type Step,
} from './device.ts';
import type { JsonObject } from './json.ts';
import { kindOf, type SyncKinds } from './kinds.ts';
import {
  afterPurge,
  applyBatch,
  gate,
  isPurgeable,
  newServerMeta,
  pageRows,
  respond,
  type ServerMeta,
  type SyncQuota,
} from './server.ts';
import { itemKey, type ServerItem, type SyncRequest, type SyncResponse } from './wire.ts';

/** メモリの中のサーバー（1人分）。 */
export interface MemoryServer {
  readonly meta: ServerMeta;
  readonly items: ReadonlyMap<string, ServerItem>;
}

export function newMemoryServer(epoch: string): MemoryServer {
  return { meta: newServerMeta(epoch), items: new Map() };
}

/**
 * 端末からの要求を、1つ受ける。だれのデータかは、呼ぶ側が、ログインから決める（ここは、1人分）。
 * `request` は、`readRequest` を通したもの（本物の入れ物は、受け取った本文を、まず `readRequest` に通す）。
 * `pullBytes` は、試験が、返す分を小さく区切るときにだけ渡す。
 */
export function serve(
  kinds: SyncKinds,
  server: MemoryServer,
  request: SyncRequest,
  now: number,
  quota: SyncQuota,
  pullBytes?: number,
): { readonly server: MemoryServer; readonly response: SyncResponse } {
  const refused = gate(server.meta, request);
  if (refused !== null) return { server, response: refused };
  const applied = applyBatch(kinds, server.meta, server.items, request, now, quota);
  const items = new Map(server.items);
  for (const item of applied.written) items.set(itemKey(item.kind, item.id), item);
  const after = [...items.values()].filter((item) => item.seq > request.cursor).sort((a, b) => a.seq - b.seq);
  const page = pageRows(after, true, request.cursor, applied.meta.seq, pullBytes);
  return { server: { meta: applied.meta, items }, response: respond(applied, page) };
}

/** 決めた日数が過ぎた、消した印を掃除する。 */
export function purge(server: MemoryServer, now: number): MemoryServer {
  const removed = [...server.items.values()].filter((item) => isPurgeable(item, now));
  if (removed.length === 0) return server;
  const items = new Map(server.items);
  for (const item of removed) items.delete(itemKey(item.kind, item.id));
  return { meta: afterPurge(server.meta, removed), items };
}

/** メモリの中の端末。`effects` は、ごみ箱・退避・知らせに入れたもの（入った順）。 */
export interface MemoryDevice {
  readonly meta: DeviceMeta;
  readonly items: ReadonlyMap<string, DeviceItem>;
  readonly effects: readonly DeviceEffect[];
}

/** `device` は、この端末の保存の名前（本物の入れ物は、保存を作るときに、でたらめな名前を決める）。 */
export function newMemoryDevice(device: string): MemoryDevice {
  return { meta: newDeviceMeta(device), items: new Map(), effects: [] };
}

/** 種類 → ID の順（文字の符号の順）。IndexedDB の、組のキーの並びと、同じ。 */
function byName(a: DeviceItem, b: DeviceItem): number {
  if (a.kind !== b.kind) return a.kind < b.kind ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function put(items: Map<string, DeviceItem>, key: string, item: DeviceItem | null): void {
  if (item === null) items.delete(key);
  else items.set(key, item);
}

/** 手元で、1件を作る・書き換える・ごみ箱から戻す。 */
export function edit(kinds: SyncKinds, device: MemoryDevice, kind: string, id: string, value: JsonObject): MemoryDevice {
  const rule = kindOf(kinds, kind);
  if (rule === undefined) return device;
  const key = itemKey(kind, id);
  const items = new Map(device.items);
  items.set(key, writeLocal(rule, items.get(key), kind, id, value));
  return { ...device, items };
}

/** 手元で、1件を消す。 */
export function erase(device: MemoryDevice, kind: string, id: string): MemoryDevice {
  const key = itemKey(kind, id);
  const item = device.items.get(key);
  if (item === undefined) return device;
  const step = removeLocal(item);
  const items = new Map(device.items);
  put(items, key, step.item);
  return { ...device, items, effects: [...device.effects, ...step.effects] };
}

/**
 * 次の要求を作る。返事を受けていない送りがあれば、同じ送りを、もう一度出す。
 * 大きすぎて、送らない1件（`barred`）は、断られた印を付けて残し、知らせを足す（送る順に）。
 */
export function outgoing(
  kinds: SyncKinds,
  device: MemoryDevice,
): { readonly device: MemoryDevice; readonly request: SyncRequest } {
  const dirty = [...device.items.values()].filter((item) => item.dirty.length > 0);
  const built = buildOutbox(kinds, device.meta, dirty);
  const items = new Map(device.items);
  for (const item of built.drop) items.delete(itemKey(item.kind, item.id));
  for (const step of built.barred) items.set(itemKey(step.item.kind, step.item.id), step.item);
  const effects = built.barred.length === 0 ? device.effects : [...device.effects, ...built.barred.flatMap((step) => step.effects)];
  return { device: { ...device, meta: built.meta, items, effects }, request: requestOf(built.meta) };
}

/**
 * サーバーの答えを、手元に合わせる。
 * 全部の1件に当てる手順（世代が変わったときの土台の下げ・受け取り終えたあとの片付け・消したことの覚えの片付け）は、種類 → ID の順に回す。
 */
export function incoming(
  kinds: SyncKinds,
  device: MemoryDevice,
  request: SyncRequest,
  response: SyncResponse,
): MemoryDevice {
  const reconciled = applyResponse(kinds, device.meta, device.items, request, response);
  let meta = reconciled.meta;
  const items = new Map(device.items);
  const effects = [...device.effects, ...reconciled.effects];
  for (const [key, item] of reconciled.items) put(items, key, item);
  const each = (change: (item: DeviceItem) => Step): void => {
    // 種類 → ID の順に回す。本物の入れ物は、キー（種類と ID の組）の順に読むので、ごみ箱に入る順が、同じになる。
    for (const [key, item] of [...items].sort(([, a], [, b]) => byName(a, b))) {
      const step = change(item);
      put(items, key, step.item);
      effects.push(...step.effects);
    }
  };
  const at = reconciled.rebaseAt;
  if (at !== null) each((item) => ({ item: rebase(item, at), effects: [] }));
  if (reconciled.sweep) {
    each((item) => sweepAbsent(item, meta.pass));
    meta = finishFullPull(meta);
  }
  each((item) => ({ item: isForgettable(item, meta.purged) ? null : item, effects: [] }));
  return { meta, items, effects };
}
