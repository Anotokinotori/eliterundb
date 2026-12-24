import Dexie from 'dexie';
import { forceCloseDatabase, IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { LocalDb, NewerStoreError, SchemaDriftError, wipe, type Displaced, type LocalDbOptions } from './db.ts';
import { DeviceStore } from './sync-store.ts';

// 端末の保存を、同じタブの中の、ほかの接続（ほかのタブの代わり）と分け合うときの動き（DK-0061）の試験。
// IndexedDB は、試験のための、メモリの中の作り物（fake-indexeddb）。同じ作り物を渡した接続どうしが、同じ保存を開く。

type Factory = InstanceType<typeof IDBFactory>;

/** 今のコードの接続。 */
function opened(factory: Factory, displaced?: LocalDbOptions['displaced']): LocalDb {
  return new LocalDb('test', { indexedDB: factory, IDBKeyRange, ...(displaced === undefined ? {} : { displaced }) });
}

/** 新しい版のコード（版 6 で、表を1つ足した）の接続。 */
class Upgraded extends LocalDb {
  constructor(factory: Factory, displaced?: LocalDbOptions['displaced']) {
    super('test', { indexedDB: factory, IDBKeyRange, ...(displaced === undefined ? {} : { displaced }) });
    this.version(6).stores({ extra: 'k' });
  }
}

/** 新しい版のコード（版 6 で、版 5 までにある索引か表を、外した）の接続。 */
class Narrowed extends LocalDb {
  constructor(factory: Factory, drop: Record<string, string | null>, displaced?: LocalDbOptions['displaced']) {
    super('test', { indexedDB: factory, IDBKeyRange, ...(displaced === undefined ? {} : { displaced }) });
    this.version(6).stores(drop);
  }
}

/** 版を上げずに、索引を足してしまったコード（作る側の誤り）の接続。 */
class Drifted extends LocalDb {
  constructor(factory: Factory) {
    super('test', { indexedDB: factory, IDBKeyRange });
    this.version(3).stores({ notices: '++n, at, kind' });
  }
}

/** 開いている保存の、表と索引の名前（IndexedDB が、持っているもの）。 */
function shapeOf(db: Dexie): Record<string, string[]> {
  const idb = db.backendDB();
  const out: Record<string, string[]> = {};
  for (const name of [...idb.objectStoreNames].sort()) {
    out[name] = [...idb.transaction(name, 'readonly').objectStore(name).indexNames].sort();
  }
  return out;
}

/** ブラウザが、接続を閉じる（作り物の口。その型の宣言は、接続ではなく、接続の型そのものを取る形なので、合わせる）。 */
function closeByBrowser(db: LocalDb): void {
  forceCloseDatabase(db.backendDB() as unknown as Parameters<typeof forceCloseDatabase>[0]);
}

/** 失敗するはずの読み書きの、誤り（通ってしまったら、試験の失敗）。 */
async function failure(run: () => Promise<unknown>): Promise<Error> {
  return run().then(
    () => {
      throw new Error('通ってしまった');
    },
    (error: unknown) => error as Error,
  );
}

/** 読み書きが、閉じた接続の誤り（Dexie の DatabaseClosedError）で失敗する。その誤りを返す。 */
async function closedFor(db: LocalDb): Promise<Error & { inner?: unknown }> {
  const read = await failure(() => db.items.count());
  expect(read.name).toBe('DatabaseClosedError');
  const written = await failure(() => db.state.put({ name: 'state', syncedAt: 1, held: null }));
  expect(written.name).toBe('DatabaseClosedError');
  return read;
}

/** 保存の名前と版（作り物の IndexedDB が、持っているもの）。 */
async function stores(factory: Factory): Promise<{ name: string; version: number }[]> {
  return (await factory.databases()).map(({ name, version }) => ({ name: name ?? '', version: version ?? 0 }));
}

/** ほかの仕事に、順番を回しながら、`ready` が真になるまで待つ（なりそうになければ、投げる）。 */
async function until(ready: () => boolean): Promise<void> {
  for (let spins = 0; !ready(); spins++) {
    if (spins > 10_000) throw new Error('待ちきれない');
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

/** ほかの仕事に、順番を `spins` 回、回す。 */
async function spin(spins: number): Promise<void> {
  for (let index = 0; index < spins; index++) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

/** 8つの表の、行の数。 */
async function counts(db: LocalDb): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const table of db.tables) out[table.name] = await table.count();
  return out;
}

/** 8つの表の、どれにも、行を入れる。 */
async function fill(db: LocalDb): Promise<void> {
  const store = new DeviceStore(db, { newName: () => 'device-0' });
  await store.edit('route', 'r', { id: 'r' });
  await store.edit('route', 'q', { id: 'q' });
  await store.erase('route', 'q', 1);
  await store.outgoing();
  await store.settle({ syncedAt: 1 });
  await store.linkAs('account-0');
  await db.stash.add({ kind: 'route', id: 'r', value: { id: 'r' }, whole: true, why: 'lost', at: 1 });
  await db.notices.add({ kind: 'route', id: 'r', what: 'conflict', at: 1 });
  await db.catalog.put({ name: 'catalog', at: 1, version: 'v', entries: [] });
}

/** 新しい版のコードで、開く（ほかの接続が閉じなくて、待たされたら、blocked）。 */
async function upgrade(db: Upgraded): Promise<'opened' | 'blocked'> {
  return Promise.race([
    db.open().then(() => 'opened' as const),
    new Promise<'blocked'>((resolve) => {
      db.on('blocked', () => {
        resolve('blocked');
      });
    }),
  ]);
}

const TABLES = ['catalog', 'items', 'ledger', 'link', 'notices', 'stash', 'state', 'trash'];

describe('端末の保存を、ほかの接続と分け合う（db.ts）', () => {
  it('wipe：保存を丸ごと消す。ほかの接続には、displaced(deleted) が1回届き、閉じたまま（読み書きは失敗し、空の保存を作り直さない）', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const wiperTold: Displaced[] = [];
    const wiper = opened(factory, (why) => wiperTold.push(why));
    const other = opened(factory, (why) => told.push(why));
    const dbs = [wiper, other];
    try {
      await fill(wiper);
      expect(Object.keys(await counts(wiper)).sort()).toEqual(TABLES);
      expect(Object.values(await counts(other)).every((count) => count > 0)).toBe(true);
      await wipe(wiper);
      expect(told).toEqual(['deleted']);
      expect(wiperTold).toEqual([]);
      expect(await stores(factory)).toEqual([]);
      // 消した側も、ほかの接続も、閉じたまま（読み書きで、開き直さない）。
      for (const db of [wiper, other]) {
        expect(db.isOpen()).toBe(false);
        await closedFor(db);
        await failure(() => new DeviceStore(db).outgoing());
        expect(db.isOpen()).toBe(false);
      }
      expect(await stores(factory)).toEqual([]);
      expect(told).toEqual(['deleted']);
      // 新しい接続で開けば、8つの表は、どれも空で、使える。
      const fresh = opened(factory);
      dbs.push(fresh);
      expect(await counts(fresh)).toEqual(Object.fromEntries(TABLES.map((name) => [name, 0])));
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      await fill(fresh);
      expect(Object.values(await counts(fresh)).every((count) => count > 0)).toBe(true);
    } finally {
      for (const db of dbs) db.close();
    }
  });

  it('版を上げる（新しいコードが開く）：古いコードの接続に、displaced(upgraded) が1回届き、閉じたまま。上げた側は、待たされずに開き、中身は、そのまま', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const old = opened(factory, (why) => told.push(why));
    const upgraded = new Upgraded(factory);
    try {
      await fill(old);
      const before = await counts(old);
      const items = await old.items.toArray();
      expect(await upgrade(upgraded)).toBe('opened');
      expect(told).toEqual(['upgraded']);
      expect(upgraded.backendDB().version).toBe(60);
      expect(await upgraded.items.toArray()).toEqual(items);
      expect(await counts(upgraded)).toEqual({ ...before, extra: 0 });
      // 古い接続は、閉じたまま（開き直して、新しい版の保存を、古いコードで読み書きしない）。
      expect(old.isOpen()).toBe(false);
      await closedFor(old);
      expect(old.isOpen()).toBe(false);
      expect(told).toEqual(['upgraded']);
      // 上げた側は、ふつうに使える。
      await upgraded.table('extra').put({ k: 'a' });
      expect(await upgraded.table('extra').count()).toBe(1);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
    } finally {
      old.close();
      upgraded.close();
    }
  });

  it('版を上げたあとで、古いコードが開くと、displaced(newer) が1回届き、開くのは NewerStoreError で失敗する。新しい方の版と中身には、触らない', async () => {
    const factory = new IDBFactory();
    const upgraded = new Upgraded(factory);
    const told: Displaced[] = [];
    const upgradedTold: Displaced[] = [];
    const old = opened(factory, (why) => told.push(why));
    const late = new Upgraded(factory, (why) => upgradedTold.push(why));
    try {
      await upgrade(upgraded);
      await fill(upgraded);
      await upgraded.table('extra').put({ k: 'a' });
      await late.open();
      const before = { items: await upgraded.items.toArray(), counts: await counts(upgraded) };

      const error = await failure(() => old.open());
      expect(error).toBeInstanceOf(NewerStoreError);
      expect(error.name).toBe('NewerStoreError');
      expect(told).toEqual(['newer']);
      expect(old.isOpen()).toBe(false);
      // 読み書きは、閉じた接続の誤りで失敗する。その中に、NewerStoreError が入っている。
      expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
      // もう一度開いても、同じ。displaced は、1回だけ。
      expect(await failure(() => old.open())).toBeInstanceOf(NewerStoreError);
      expect(told).toEqual(['newer']);
      // 新しい方は、閉じられず、版も中身も、変わらない。
      expect(upgradedTold).toEqual([]);
      expect([upgraded.isOpen(), late.isOpen()]).toEqual([true, true]);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
      expect(await upgraded.items.toArray()).toEqual(before.items);
      expect(await counts(late)).toEqual(before.counts);
    } finally {
      old.close();
      upgraded.close();
      late.close();
    }
  });

  it('版を上げたあとで、古いコードが、open を呼ばずに、初めて読み書きしても、同じに失敗する（displaced(newer) は、1回）', async () => {
    const factory = new IDBFactory();
    const upgraded = new Upgraded(factory);
    const told: Displaced[] = [];
    const old = opened(factory, (why) => told.push(why));
    try {
      await upgrade(upgraded);
      expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
      expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
      expect(told).toEqual(['newer']);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
    } finally {
      old.close();
      upgraded.close();
    }
  });

  /** 接続 `db` を、その理由で、使えなくする。 */
  async function displace(why: Displaced, factory: Factory, db: LocalDb, others: LocalDb[]): Promise<void> {
    if (why === 'newer') {
      const upgraded = new Upgraded(factory);
      others.push(upgraded);
      expect(await upgrade(upgraded)).toBe('opened');
      expect(await failure(() => db.open())).toBeInstanceOf(NewerStoreError);
      return;
    }
    await db.items.count();
    if (why === 'upgraded') {
      const upgraded = new Upgraded(factory);
      others.push(upgraded);
      expect(await upgrade(upgraded)).toBe('opened');
      return;
    }
    const wiper = opened(factory);
    others.push(wiper);
    await wipe(wiper);
  }

  const WHYS: readonly Displaced[] = ['upgraded', 'deleted', 'newer'];

  it.each(WHYS)('先に %s を知らされたあとで、ほかのタブが保存を消す（abandon）：deleted は、まだなら、1回だけ届く。ほかの知らせは、もう届かず、読み書きは失敗したまま', async (why) => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const db = opened(factory, (one) => told.push(one));
    const others: LocalDb[] = [];
    try {
      await displace(why, factory, db, others);
      await failure(() => db.open());
      expect(told).toEqual([why]);
      db.abandon();
      db.abandon();
      await closedFor(db);
      const all = why === 'deleted' ? ['deleted'] : [why, 'deleted'];
      expect(told).toEqual(all);
      // 消したあとに、新しい版の保存ができていても、版の知らせは、出し直さない。
      const upgraded = new Upgraded(factory);
      others.push(upgraded);
      await upgraded.open();
      await failure(() => db.open());
      expect(told).toEqual(all);
    } finally {
      db.close();
      for (const other of others) other.close();
    }
  });

  it.each(WHYS)('displaced が投げても（%s）、接続は閉じたまま（誤りは、console.error に出す）', async (why) => {
    const factory = new IDBFactory();
    const boom = new Error('displaced の誤り');
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const displaced = vi.fn(() => {
      throw boom;
    });
    const db = opened(factory, displaced);
    const others: LocalDb[] = [];
    try {
      await displace(why, factory, db, others);
      expect(displaced.mock.calls).toEqual([[why]]);
      expect(error.mock.calls).toEqual([[boom]]);
      expect(db.isOpen()).toBe(false);
      await closedFor(db);
      expect(db.isOpen()).toBe(false);
      expect(displaced).toHaveBeenCalledTimes(1);
    } finally {
      error.mockRestore();
      db.close();
      for (const other of others) other.close();
    }
  });

  it.each(WHYS)('displaced（%s）の中で始めた読み書きも、失敗する（保存に、行は増えず、消された保存を、作り直さない）', async (why) => {
    const factory = new IDBFactory();
    const inside: Promise<string>[] = [];
    let db: LocalDb | null = null;
    db = opened(factory, () => {
      const target = db;
      if (target === null) return;
      const name = (error: unknown): string => (error as Error).name;
      inside.push(
        target.items.count().then(() => '読めた', name),
        target.state.put({ name: 'state', syncedAt: 99, held: null }).then(() => '書けた', name),
      );
    });
    const others: LocalDb[] = [];
    try {
      await displace(why, factory, db, others);
      expect(await Promise.all(inside)).toEqual(['DatabaseClosedError', 'DatabaseClosedError']);
      if (why === 'deleted') {
        expect(await stores(factory)).toEqual([]);
      } else {
        const [upgraded] = others;
        expect(await upgraded?.state.toArray()).toEqual([]);
        expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
      }
    } finally {
      db.close();
      for (const other of others) other.close();
    }
  });

  it.each(WHYS)('displaced を渡さなくても（%s）、同じに閉じたまま', async (why) => {
    const factory = new IDBFactory();
    const db = opened(factory);
    const others: LocalDb[] = [];
    try {
      await displace(why, factory, db, others);
      expect(db.isOpen()).toBe(false);
      await closedFor(db);
      expect(db.isOpen()).toBe(false);
      expect(await stores(factory)).toEqual(why === 'deleted' ? [] : [{ name: 'test', version: 60 }]);
    } finally {
      db.close();
      for (const other of others) other.close();
    }
  });

  it('閉じない接続（素の IndexedDB の接続）があるあいだ、wipe は終わらず、db.on(blocked) が呼ばれる。その接続が閉じたら、終わる', async () => {
    const factory = new IDBFactory();
    const db = opened(factory);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    let raw: IDBDatabase | null = null;
    try {
      await fill(db);
      raw = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = factory.open('test');
        request.onsuccess = () => {
          resolve(request.result);
        };
        request.onerror = () => {
          reject(request.error ?? new Error('開けない'));
        };
      });
      const blocked = vi.fn();
      db.on('blocked', blocked);
      let done = false;
      const wiping = wipe(db).then(() => {
        done = true;
      });
      await until(() => blocked.mock.calls.length > 0);
      await spin(50);
      expect(done).toBe(false);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      raw.close();
      await wiping;
      expect(done).toBe(true);
      expect(blocked).toHaveBeenCalledTimes(1);
      expect(await stores(factory)).toEqual([]);
    } finally {
      raw?.close();
      warn.mockRestore();
      db.close();
    }
  });
});

describe('新しい版の保存は、開く前に断る（db.ts）', () => {
  const DROPS: readonly (readonly [string, Record<string, string | null>, string, string[] | undefined])[] = [
    ['索引（知らせの at）', { notices: '++n' }, 'notices', []],
    ['表（ごみ箱）', { trash: null }, 'trash', undefined],
  ];

  it.each(DROPS)(
    '版 6 が、版 5 までにある%sを外していても、古いコードが開いたあと、保存の版と形は、変わらない（新しいコードには、何も届かず、そのまま使える。警告も出ない）',
    async (_name, drop, table, indexes) => {
      const factory = new IDBFactory();
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const told: Displaced[] = [];
      const newTold: Displaced[] = [];
      const upgraded = new Narrowed(factory, drop, (why) => newTold.push(why));
      const old = opened(factory, (why) => told.push(why));
      const dbs: LocalDb[] = [upgraded, old];
      try {
        await new DeviceStore(upgraded, { newName: () => 'device-0' }).edit('route', 'r', { id: 'r' });
        const shape = shapeOf(upgraded);
        expect(shape[table]).toEqual(indexes);
        const items = await upgraded.items.toArray();
        expect(items).toHaveLength(1);

        expect(await failure(() => old.open())).toBeInstanceOf(NewerStoreError);
        expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
        expect(told).toEqual(['newer']);
        // 新しいコードの接続は、閉じられず、版も形も中身も、そのまま。
        expect(newTold).toEqual([]);
        expect(upgraded.isOpen()).toBe(true);
        expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
        expect(shapeOf(upgraded)).toEqual(shape);
        expect(await upgraded.items.toArray()).toEqual(items);
        await upgraded.state.put({ name: 'state', syncedAt: 2, held: null });
        // 新しいコードを、開き直しても、ふつうに開く（自分の保存を、新しすぎる、とは言わない）。
        upgraded.close();
        const again = new Narrowed(factory, drop, (why) => newTold.push(why));
        dbs.push(again);
        await again.open();
        expect(shapeOf(again)).toEqual(shape);
        expect(await again.state.toArray()).toEqual([{ name: 'state', syncedAt: 2, held: null }]);
        expect(newTold).toEqual([]);
        expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
        expect(warn).not.toHaveBeenCalled();
      } finally {
        warn.mockRestore();
        for (const db of dbs) db.close();
      }
    },
  );

  it('ブラウザが接続を閉じたあと、ほかで版が上がっていれば、古いコードの次の読み書きは、失敗する（displaced(newer) が1回。新しい方には、触らない）', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const upgradedTold: Displaced[] = [];
    const old = opened(factory, (why) => told.push(why));
    const upgraded = new Upgraded(factory, (why) => upgradedTold.push(why));
    try {
      await fill(old);
      closeByBrowser(old);
      await until(() => !old.isOpen());
      expect(await upgrade(upgraded)).toBe('opened');
      await upgraded.table('extra').put({ k: 'a' });
      const before = { items: await upgraded.items.toArray(), counts: await counts(upgraded) };

      expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
      expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
      expect(old.isOpen()).toBe(false);
      expect(told).toEqual(['newer']);
      expect(upgradedTold).toEqual([]);
      expect(upgraded.isOpen()).toBe(true);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
      expect(await upgraded.items.toArray()).toEqual(before.items);
      expect(await counts(upgraded)).toEqual(before.counts);
    } finally {
      old.close();
      upgraded.close();
    }
  });

  it('abandon：開いていた接続を閉じて、このあと、開かない（読み書きも、open も、断る）。画面には、deleted を、1回だけ知らせる。保存は、消さない', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const db = opened(factory, (why) => told.push(why));
    const other = opened(factory);
    try {
      await fill(db);
      const before = await counts(other);
      db.abandon();
      expect(db.isOpen()).toBe(false);
      await closedFor(db);
      expect((await failure(() => db.open())).name).toBe('DatabaseClosedError');
      db.abandon();
      expect(told).toEqual(['deleted']);
      // 消すのは、知らせたタブ。ここは、閉じるだけ。
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      expect(await counts(other)).toEqual(before);
    } finally {
      db.close();
      other.close();
    }
  });

  it.each([false, true])(
    'ブラウザに接続を閉じられていたタブには、ほかのタブが保存を消しても、保存の知らせが届かない。そのままだと、次の読み書きで、空の保存を作り直す。abandon を呼んであれば（%s）、作り直さない',
    async (abandoned) => {
      const factory = new IDBFactory();
      const told: Displaced[] = [];
      const db = opened(factory, (why) => told.push(why));
      const wiper = opened(factory);
      try {
        await fill(db);
        closeByBrowser(db);
        await until(() => !db.isOpen());
        if (abandoned) db.abandon();
        await wipe(wiper);
        expect(await stores(factory)).toEqual([]);
        if (abandoned) {
          await closedFor(db);
          expect(told).toEqual(['deleted']);
          expect(await stores(factory)).toEqual([]);
        } else {
          // 知らされていないタブは、開き直して、空の保存を作る（中身は、無い）。
          expect(await db.items.count()).toBe(0);
          expect(told).toEqual([]);
          expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
        }
      } finally {
        db.close();
        wiper.close();
      }
    },
  );

  it('ブラウザが接続を閉じたあと、版が上がっていなければ、次の読み書きで、ふつうに開き直す（displaced は、届かない）', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const db = opened(factory, (why) => told.push(why));
    try {
      await fill(db);
      const before = await counts(db);
      closeByBrowser(db);
      await until(() => !db.isOpen());
      expect(await counts(db)).toEqual(before);
      expect(db.isOpen()).toBe(true);
      await db.state.put({ name: 'state', syncedAt: 7, held: null });
      expect(await db.state.get('state')).toEqual({ name: 'state', syncedAt: 7, held: null });
      expect(told).toEqual([]);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
    } finally {
      db.close();
    }
  });

  it('初めての保存を作れて（版 50）、消せる。名前の一覧のための、別の保存（__dbnames）は、作らない', async () => {
    const factory = new IDBFactory();
    const db = opened(factory);
    try {
      await db.open();
      expect(db.backendDB().version).toBe(50);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      await fill(db);
      expect(Object.values(await counts(db)).every((count) => count > 0)).toBe(true);
      await wipe(db);
      expect(await stores(factory)).toEqual([]);
    } finally {
      db.close();
    }
  });

  /** ブラウザの IndexedDB の入口のように、その入口の上でしか呼べない口（ほかの this で呼ぶと、投げる）。 */
  class BrandedFactory {
    readonly #inner: Factory;
    constructor(inner: Factory) {
      this.#inner = inner;
    }
    open(name: string, version?: number): IDBOpenDBRequest {
      return (version === undefined ? this.#inner.open(name) : this.#inner.open(name, version)) as unknown as IDBOpenDBRequest;
    }
    deleteDatabase(name: string): IDBOpenDBRequest {
      return this.#inner.deleteDatabase(name) as unknown as IDBOpenDBRequest;
    }
    databases(): Promise<IDBDatabaseInfo[]> {
      return this.#inner.databases();
    }
    cmp(first: unknown, second: unknown): number {
      return this.#inner.cmp(first, second);
    }
  }

  it('ブラウザの入口のように、その入口の上でしか呼べない口でも、作れて、消せて、新しい版の保存は、断る（包んだ入口は、ほかの口を、元の入口の上で呼ぶ）', async () => {
    const factory = new IDBFactory();
    const branded = new BrandedFactory(factory) as unknown as IDBFactory;
    const told: Displaced[] = [];
    const db = new LocalDb('test', { indexedDB: branded, IDBKeyRange });
    const old = new LocalDb('test', { indexedDB: branded, IDBKeyRange, displaced: (why) => told.push(why) });
    const upgraded = new Upgraded(factory);
    try {
      await fill(db);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      await wipe(db);
      expect(await stores(factory)).toEqual([]);
      expect(await upgrade(upgraded)).toBe('opened');
      expect(await failure(() => old.open())).toBeInstanceOf(NewerStoreError);
      expect(told).toEqual(['newer']);
      expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
    } finally {
      db.close();
      old.close();
      upgraded.close();
    }
  });

  /** Dexie の既定の入口（`Dexie.dependencies`）を、`factory` にしたあいだ、`run` を走らせる。 */
  async function withDefault(factory: Factory | null | undefined, run: () => Promise<void>): Promise<void> {
    const dependencies = Dexie.dependencies as { indexedDB: unknown; IDBKeyRange: unknown };
    const saved = { indexedDB: dependencies.indexedDB, IDBKeyRange: dependencies.IDBKeyRange };
    dependencies.indexedDB = factory;
    dependencies.IDBKeyRange = factory === undefined || factory === null ? factory : IDBKeyRange;
    try {
      await run();
    } finally {
      dependencies.indexedDB = saved.indexedDB;
      dependencies.IDBKeyRange = saved.IDBKeyRange;
    }
  }

  it('indexedDB を渡さなくても（Dexie の既定の入口を使う）、同じに作れて、新しい版の保存は、開く前に断る', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const dbs: LocalDb[] = [];
    await withDefault(factory, async () => {
      try {
        const first = new LocalDb('test');
        dbs.push(first);
        await fill(first);
        expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
        first.close();
        const upgraded = new Upgraded(factory);
        dbs.push(upgraded);
        expect(await upgrade(upgraded)).toBe('opened');
        const old = new LocalDb('test', { displaced: (why) => told.push(why) });
        dbs.push(old);
        expect(await failure(() => old.open())).toBeInstanceOf(NewerStoreError);
        expect(told).toEqual(['newer']);
        expect(await stores(factory)).toEqual([{ name: 'test', version: 60 }]);
      } finally {
        for (const db of dbs) db.close();
      }
    });
  });

  // Dexie は、入口が無ければ undefined、入口に触ると投げる環境では null を、既定の入口にしている。
  it.each([undefined, null])('IndexedDB が無い環境（既定の入口が %s）でも、作れる（開くと、Dexie の MissingAPIError）', async (missing) => {
    await withDefault(missing, async () => {
      const told: Displaced[] = [];
      const db = new LocalDb('test', { displaced: (why) => told.push(why) });
      try {
        expect((await failure(() => db.open())).name).toBe('MissingAPIError');
        expect(told).toEqual([]);
      } finally {
        db.close();
      }
    });
  });
});

describe('使えなくなった保存の、誤りと、開き直し（db.ts）', () => {
  it('開くのを断られたあとの読み書きの誤りは、外側の名前が、呼び方で違う（OpenFailedError・DatabaseClosedError）。理由は、inner で見分ける', async () => {
    const factory = new IDBFactory();
    const upgraded = new Upgraded(factory);
    const old = opened(factory);
    try {
      expect(await upgrade(upgraded)).toBe('opened');
      // 入れ物（DeviceStore）の操作は、どれも、書き込みのまとまりから始まる。断られた直後のそれは、OpenFailedError。
      const first: Error & { inner?: unknown } = await failure(() => old.transaction('rw', old.items, () => old.items.count()));
      expect(first.name).toBe('OpenFailedError');
      expect(first.inner).toBeInstanceOf(NewerStoreError);
      const second: Error & { inner?: unknown } = await failure(() => old.transaction('rw', old.items, () => old.items.count()));
      expect(second.name).toBe('DatabaseClosedError');
      expect(second.inner).toBeInstanceOf(NewerStoreError);
      expect((await closedFor(old)).inner).toBeInstanceOf(NewerStoreError);
      // 入れ物を通しても、同じ理由が、取り出せる。
      const late = opened(factory);
      try {
        const viaStore: Error & { inner?: unknown } = await failure(() => new DeviceStore(late).unsent());
        expect(viaStore.inner).toBeInstanceOf(NewerStoreError);
      } finally {
        late.close();
      }
    } finally {
      old.close();
      upgraded.close();
    }
  });

  it('消された保存・自分で消した保存は、open() を、じかに呼んでも、開かない（空の保存を、作り直さない）', async () => {
    const factory = new IDBFactory();
    const told: Displaced[] = [];
    const mine = opened(factory);
    const other = opened(factory, (why) => told.push(why));
    try {
      await fill(mine);
      await other.items.count();
      await wipe(mine);
      expect(told).toEqual(['deleted']);
      for (const db of [mine, other]) {
        expect((await failure(() => db.open())).name).toBe('DatabaseClosedError');
        await closedFor(db);
      }
      expect(await stores(factory)).toEqual([]);
      // 読み込み直したあとの、新しい入れ物は、作れる。
      const fresh = opened(factory);
      try {
        expect(await fresh.items.count()).toBe(0);
      } finally {
        fresh.close();
      }
    } finally {
      mine.close();
      other.close();
    }
  });
});

describe('表や索引の形と、版（db.ts）', () => {
  it('版 5 の形。表や索引を変えるときは、版を上げて、移す手順を足す（ここの期待だけを、書き換えない）', async () => {
    const db = opened(new IDBFactory());
    try {
      await db.open();
      expect(db.verno).toBe(5);
      expect(db.backendDB().version).toBe(50);
      expect(shapeOf(db)).toEqual({
        catalog: [],
        items: ['gone', 'unsent'],
        ledger: [],
        link: [],
        notices: ['at'],
        stash: ['[kind+id]', 'at'],
        state: [],
        trash: ['[kind+id]', 'at'],
      });
    } finally {
      db.close();
    }
  });

  it('版を上げずに、索引を足したコードは、前の形の保存を、開けない（SchemaDriftError）。保存の版と形は、変わらず、元のコードは、そのまま使える', async () => {
    const factory = new IDBFactory();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const db = opened(factory);
    const drifted = new Drifted(factory);
    try {
      await fill(db);
      const shape = shapeOf(db);
      db.close();
      expect(await failure(() => drifted.open())).toBeInstanceOf(SchemaDriftError);
      // 読み書きは、閉じた接続の誤り。その中に、理由が入る。
      const read = await failure(() => drifted.notices.count());
      expect(read.name).toBe('DatabaseClosedError');
      expect((read as Error & { inner?: unknown }).inner).toBeInstanceOf(SchemaDriftError);
      // Dexie が、その場で直して、保存の版を 51 に上げていない。
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      const again = opened(factory);
      try {
        await again.open();
        expect(shapeOf(again)).toEqual(shape);
        expect(await again.items.count()).toBeGreaterThan(0);
      } finally {
        again.close();
      }
    } finally {
      db.close();
      drifted.close();
      warn.mockRestore();
    }
  });

  it('版を上げずに、索引を足したコードでも、初めての保存は、作れる（直す所が無い）', async () => {
    const factory = new IDBFactory();
    const drifted = new Drifted(factory);
    try {
      await drifted.open();
      expect(await stores(factory)).toEqual([{ name: 'test', version: 50 }]);
      expect(shapeOf(drifted).notices).toEqual(['at', 'kind']);
    } finally {
      drifted.close();
    }
  });
});
