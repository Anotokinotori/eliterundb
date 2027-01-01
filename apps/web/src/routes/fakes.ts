// ルートの下書きと保存の試験の道具：本物の入れ物（IndexedDB の作り物の上）を持つ端末を、いくつか、模型のサーバーにつなぐ。
import type { EpochMs, MapId, Route, RouteDraft, RouteStop, RouteVersion } from '@eliterundb/domain';
import { newMemoryServer, serve, SYNC_KINDS } from '@eliterundb/sync';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { LocalDb } from '../store/db.ts';
import { Records } from '../store/records.ts';
import { DeviceStore } from '../store/sync-store.ts';
import { RouteKeeper, type RouteStart } from './route-keeper.ts';

const QUOTA = { totalBytes: 10_000_000, itemBytes: 1_000_000 };

/** 中身を、数で見分けられる点の列。 */
export const mark = (n: number): RouteStop[] => [{ kind: 'enemyGroup', at: { map: '2' as MapId, floor: null, x: n, y: 0 }, name: null, plannedCount: 1 }];
export const markOf = ({ stops }: { readonly stops: readonly RouteStop[] }): number => stops[0]?.at.x ?? 0;

export class World {
  server = newMemoryServer('epoch');
  #now = 1_800_000_000_000;
  readonly #open: LocalDb[] = [];
  readonly now = (): EpochMs => (this.#now += 1) as EpochMs;

  device(): Phone {
    const db = new LocalDb('routes', { indexedDB: new IDBFactory(), IDBKeyRange });
    this.#open.push(db);
    return new Phone(this, db);
  }

  close(): void {
    for (const db of this.#open) db.close();
  }
}

/** 端末1台。同じ端末の2つのタブは、1つの `Phone` から、`RouteKeeper` を2つ作る。 */
export class Phone {
  readonly #world: World;
  readonly db: LocalDb;
  readonly store: DeviceStore;
  readonly records: Records;
  sends = 0;

  constructor(world: World, db: LocalDb) {
    this.#world = world;
    this.db = db;
    this.store = new DeviceStore(db);
    this.records = new Records(db, this.store, world.now);
  }

  keeper(start: RouteStart, records: Pick<Records, 'together' | 'list' | 'putAside'> = this.records): RouteKeeper {
    return new RouteKeeper({ records, now: this.#world.now, send: () => (this.sends += 1) }, start);
  }

  /** 画面が、ルートの今の版から、直しはじめる。 */
  async edit(route: Route): Promise<RouteKeeper> {
    const now = (await this.records.get('route', route.id)) as Route;
    const version = (await this.records.get('routeVersion', now.currentVersion)) as RouteVersion;
    return this.keeper({ base: { route: now.id, version: version.id }, stops: version.stops });
  }

  /** 続きから、直す。 */
  resume(draft: RouteDraft): RouteKeeper {
    return this.keeper({ base: draft.base, stops: draft.stops, draft });
  }

  /** つないで、送るものと、受け取るものが、無くなるまで回す。 */
  async sync(): Promise<void> {
    for (let more = true; more; ) {
      const request = await this.store.outgoing();
      const { server, response } = serve(SYNC_KINDS, this.#world.server, request, this.#world.now(), QUOTA);
      this.#world.server = server;
      const got = await this.store.incoming(request, JSON.parse(JSON.stringify(response)), this.#world.now());
      more = got.more || request.changes.length > 0;
    }
  }

  /** この端末の、どこかにある中身（下書き・版・ごみ箱・退避）の数。 */
  async marks(): Promise<Set<number>> {
    const { records } = this;
    const values: object[] = [...(await records.list('routeDraft')), ...(await records.list('routeVersion')), ...[...(await records.trash()), ...(await records.stash())].map(({ value }) => value)];
    return new Set(values.flatMap((value) => ('stops' in value ? [markOf(value as RouteDraft)] : [])));
  }
}

/** ルート1つ（中身は 1）を持つ端末が2台。どちらも、届いている。 */
export async function twoPhones(world: World): Promise<{ readonly a: Phone; readonly b: Phone; readonly route: Route; readonly first: RouteVersion }> {
  const [a, b] = [world.device(), world.device()];
  const saved = await a.keeper({ base: null, stops: mark(1) }).save({ name: 'もとのルート' });
  if (saved.type !== 'saved') throw new Error(saved.type);
  await a.sync();
  await b.sync();
  return { a, b, route: saved.route, first: saved.version };
}
