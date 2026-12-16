import { describe, expect, it } from 'vitest';
import { edit, erase, incoming, newMemoryDevice, newMemoryServer, outgoing, purge, serve, type MemoryDevice } from './memory.ts';
import { markRestored } from './server.ts';
import { ROOMY, TEST_KINDS, newWorld, scramble, type Trace } from './testing.ts';

// 本物の入れ物の試験は、模型に行った操作の記録（`world.trace`）を、入れ物に流して、1手ごとに、模型の姿と見比べる（DK-0055）。
// ここでは、その記録が、流し直すのに足りていることを、模型どうしで確かめる。

const DEVICES = 3;

function traceOf(seed: number, restores: boolean): readonly Trace[] {
  const world = newWorld(DEVICES, TEST_KINDS, ROOMY, true);
  scramble(world, seed, 140, restores);
  return world.trace ?? [];
}

describe('操作の記録', () => {
  it('記録した操作を、新しい模型に流し直すと、1手ごとに、同じ姿になる', () => {
    const seen = new Set<string>();
    for (const [seed, restores] of [
      [1, false],
      [2, false],
      [3, false],
      [1001, true],
      [1002, true],
      [1003, true],
    ] as const) {
      let server = newMemoryServer('e0');
      const devices: MemoryDevice[] = Array.from({ length: DEVICES }, (_, index) => newMemoryDevice(`device-${index}`));
      const at = (index: number): MemoryDevice => devices[index] as MemoryDevice;
      for (const entry of traceOf(seed, restores)) {
        seen.add(entry.op);
        switch (entry.op) {
          case 'edit':
            devices[entry.device] = edit(TEST_KINDS, at(entry.device), entry.kind, entry.id, entry.value);
            expect(at(entry.device)).toEqual(entry.after);
            break;
          case 'erase':
            devices[entry.device] = erase(at(entry.device), entry.kind, entry.id);
            expect(at(entry.device)).toEqual(entry.after);
            break;
          case 'outgoing': {
            const out = outgoing(TEST_KINDS, at(entry.device));
            devices[entry.device] = out.device;
            expect(out.request).toEqual(entry.request);
            expect(out.device).toEqual(entry.after);
            break;
          }
          case 'incoming':
            devices[entry.device] = incoming(TEST_KINDS, at(entry.device), entry.request, entry.response);
            expect(at(entry.device)).toEqual(entry.after);
            if (entry.response.status === 'ok') for (const result of entry.response.results) seen.add(result.outcome);
            seen.add(entry.response.status);
            break;
          case 'serve': {
            const served = serve(TEST_KINDS, server, entry.request, entry.now, entry.quota, entry.pullBytes);
            server = served.server;
            if (entry.pullBytes !== undefined && entry.response.status === 'ok' && entry.response.more) seen.add('paged');
            expect(served.response).toEqual(entry.response);
            expect(server).toEqual(entry.after);
            break;
          }
          case 'purge':
            server = purge(server, entry.now);
            expect(server).toEqual(entry.after);
            break;
          case 'restore':
            server = { meta: markRestored(entry.snapshot.meta, entry.epoch), items: entry.snapshot.items };
            expect(server).toEqual(entry.after);
            break;
        }
      }
    }
    // でたらめな操作が、入れ物の手順を、ひととおり通っている。
    expect([...seen].sort()).toEqual(
      ['applied', 'conflict', 'duplicate', 'edit', 'erase', 'gone', 'incoming', 'kept', 'ok', 'outgoing', 'paged', 'purge', 'restore', 'resync', 'serve', 'stale'].sort(),
    );
  });
});
