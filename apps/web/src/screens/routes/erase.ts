// ルートを消す・戻す（DK-0220）。知らせの［元に戻す］は、画面を移ったあとにも押せるので、画面の外に置く。
import type { Route, RouteId } from '@eliterundb/domain';
import type { Records } from '../../store/records.ts';
import { clearFail, notify } from '../../ui/notice-list.ts';

type Bin = Pick<Records, 'get' | 'remove' | 'restoreTrash' | 'putAside'>;
const FAIL = 'route.back';

/** 消して、［元に戻す］の付いた知らせを出す。消せなければ、投げる。 */
export async function eraseRoute(records: Bin, { id, name }: Route): Promise<void> {
  await records.remove('route', id);
  notify({ text: `「${name}」を消しました`, action: { label: '元に戻す', onClick: () => void bringBack(records, id, name) } });
}

/** 消したルートを戻す。どう終わっても、そう言う（ほかのタブで、先に戻した・期間が過ぎて無くなった、も）。name は、押したときの名前：知らせを出したあとで替わっていたら、いまの名前で言う。 */
export async function bringBack(records: Bin, id: RouteId, name: string): Promise<void> {
  clearFail(FAIL);
  const again = { label: 'もう一度', onClick: () => void bringBack(records, id, name) };
  try {
    const row = (await records.putAside('route', id)).trash[0];
    const got = row === undefined || (await records.get('route', id)) !== undefined ? 'missing' : await records.restoreTrash(row.n);
    // 見ているあいだに、行が替わったのかもしれない。いまあるかで言う。
    const now = await records.get('route', id);
    if (got === 'done') notify({ text: `「${now?.name ?? name}」を戻しました` });
    else if (now !== undefined) notify({ text: `「${now.name}」は、もう戻っています` });
    else notify({ tone: 'fail', key: FAIL, text: got === 'missing' ? `「${name}」は、ごみ箱から消えていて、戻せません` : `「${name}」は、前の形のデータなので、戻せません` });
  } catch {
    notify({ tone: 'fail', key: FAIL, text: `「${name}」を戻せませんでした`, action: again });
  }
}
