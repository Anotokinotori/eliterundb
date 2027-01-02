// 直しはじめる姿を、端末の保存から読む（DK-0226）。
import { ownId, type RouteDraft, type RouteId, type RouteStop } from '@eliterundb/domain';
import { readByNumber } from '../../routes/route-drafts.ts';
import type { RouteStart } from '../../routes/route-keeper.ts';
import type { Records } from '../../store/records.ts';
import { printOf } from './edit-says.ts';

export interface Ready {
  readonly type: 'ready';
  /** 直すルート。まだルートになっていなければ null。 */
  readonly route: RouteId | null;
  readonly start: RouteStart;
  readonly stops: readonly RouteStop[];
  /** もとの形（新しいルートなら空。手元に無ければ null）。 */
  readonly base: readonly RouteStop[] | null;
  /** 中身の印。見る画面が出していた形なら、その版の番号：地図も選びも、そのまま続く。直しかけなら、中身の印（`printOf`）：読み込み直しても、見ていた所から続く。 */
  readonly version: string;
}
/** `absent`：ルートが無い。`late`：中身が、まだ届いていない。`lost`：指した直しかけが無い。 */
export type Start = Ready | { readonly type: 'absent' | 'late' | 'lost' };

/** `own`：住所の番号（新しいルートなら null）。`asked`：続きから直す下書きの番号（いまの形からなら null）。 */
export async function readStart(records: Pick<Records, 'get' | 'list' | 'putAside'>, own: string | null, asked: string | null): Promise<Start> {
  const view = own === null ? null : await readByNumber(records, own);
  if (own !== null && view === null) return { type: 'absent' };
  const route = view?.route.id ?? null;
  if (asked !== null) {
    const isAsked = ({ id, base }: RouteDraft) => ownId(id) === asked && (base?.route ?? null) === route;
    const draft = (await records.list('routeDraft')).find(isAsked);
    if (draft === undefined) return { type: 'lost' };
    const base = draft.base === null ? [] : ((await records.get('routeVersion', draft.base.version))?.stops ?? null);
    return { type: 'ready', route, start: { draft }, stops: draft.stops, base, version: printOf(draft.stops) };
  }
  if (view === null) return { type: 'ready', route: null, start: { base: null, stops: [] }, stops: [], base: [], version: '' };
  const { version } = view;
  if (version === null) return { type: 'late' };
  return { type: 'ready', route, start: { base: { route: view.route.id, version: version.id }, stops: version.stops }, stops: version.stops, base: version.stops, version: version.id };
}
