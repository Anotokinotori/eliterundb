import 'fake-indexeddb/auto';
import type { FirstTimes } from '@eliterundb/domain';
import { expect, test, vi } from 'vitest';
import type { Device } from '../sync/assemble.ts';
import { connectFirsts } from './device-side.ts';

const settled = () => new Promise((resolve) => setTimeout(resolve, 50));

/** 同期の様子を、途中で替えられる、端末の側。 */
function deviceOf(link: 'none' | 'on', syncedAt: number | null, firstTimes: () => Promise<FirstTimes>) {
  const heard = new Set<() => void>();
  const now = { link, syncedAt };
  const markOnce = vi.fn(async () => {});
  const device = {
    records: { firstTimes, markOnce },
    store: { state: async () => ({ syncedAt: now.syncedAt, held: null }) },
    sync: { status: () => ({ link: now.link }), subscribe: (one: () => void) => (heard.add(one), () => void heard.delete(one)) },
  } as unknown as Pick<Device, 'records' | 'store' | 'sync'>;
  return { device, markOnce, link: (next: 'none' | 'on') => { now.link = next; for (const one of heard) one(); } };
}

test('つないでいない・もう1回りした端末では、読めたら伝える。書く口は、印を足す口', async () => {
  for (const [link, syncedAt] of [['none', null], ['on', 1]] as const) {
    const { device, markOnce } = deviceOf(link, syncedAt, async () => ({ marks: ['open.bag'] }));
    const firsts = { connect: vi.fn(), heard: vi.fn() };
    connectFirsts(device, firsts);
    await settled();
    expect(firsts.heard).toHaveBeenLastCalledWith({ marks: ['open.bag'] });
    await firsts.connect.mock.calls[0]?.[0]('open.login');
    expect(markOnce).toHaveBeenCalledExactlyOnceWith('open.login');
  }
});

test('つないだばかりで、まだ1回りしていないあいだは、伝えない。つなぐのをやめたら、伝える', async () => {
  const { device, link } = deviceOf('on', null, async () => ({ marks: [] }));
  const firsts = { connect: vi.fn(), heard: vi.fn() };
  connectFirsts(device, firsts);
  await settled();
  expect(firsts.heard).not.toHaveBeenCalled();
  link('none');
  expect(firsts.heard).toHaveBeenCalledWith({ marks: [] });
});

test('読めなければ、伝えない（何も開いていないことにしない）', async () => {
  const { device, link } = deviceOf('none', null, async () => { throw new Error('読めない'); });
  const firsts = { connect: vi.fn(), heard: vi.fn() };
  connectFirsts(device, firsts);
  await settled();
  link('none');
  expect(firsts.heard).not.toHaveBeenCalled();
});
