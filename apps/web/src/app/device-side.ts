// あとから読む、端末の側の束の入口（DK-0140）。Dexie が入るので、枠からは、device.tsx が、この束ごと、あとから読む。
import type { Device } from '../sync/assemble.ts';
import type { Firsts } from './firsts.ts';
import type { SiteStatus } from './status.ts';
import { watchLive } from './watch.ts';

export { assembleDevice } from '../sync/assemble.ts';

/** 初回発見の印を、端末の保存とつなぐ。同期の覚えを読んだあと（`sync.open()` のあと）に、1回だけ呼ぶ。 */
export function connectFirsts({ records, store, sync }: Pick<Device, 'records' | 'store' | 'sync'>, firsts: Pick<Firsts, 'connect' | 'heard'>): void {
  let last: { times: Parameters<Firsts['heard']>[0]; synced: boolean } | null = null;
  // つないだばかりの端末には、ほかの端末で付けた印が、まだ届いていない。最初の1回りが済むまで待つ（出しても、すぐ消える）。
  const tell = () => {
    if (last && (last.synced || sync.status().link !== 'on')) firsts.heard(last.times);
  };
  sync.subscribe(tell);
  watchLive(
    async () => ({ times: await records.firstTimes(), synced: (await store.state()).syncedAt !== null }),
    (got) => {
      if (got) last = got.now;
      tell();
    },
  );
  firsts.connect((mark) => records.markOnce(mark));
}

/** ログインの今が、通る形に替わったら、断られて止まっていた同期を始め直す（DK-0191）。画面を開き直さずに、ほかのタブで入り直す・退会を取り消すことがある。 */
export function connectSession({ sync }: { sync: Pick<Device['sync'], 'cleared'> }, status: Pick<SiteStatus, 'shown' | 'subscribe'>): void {
  const look = () => {
    const { session } = status.shown();
    return session.state === 'in' && session.withdrawing === null && !session.suspended ? { id: session.id, admitted: session.admitted } : null;
  };
  let last = look();
  status.subscribe(() => {
    const now = look();
    if (now !== null && (now.id !== last?.id || now.admitted !== last.admitted)) sync.cleared(now.id);
    last = now;
  });
}
