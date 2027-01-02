import { Dexie } from 'dexie';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Route, RouteDraft, RouteVersion } from '@eliterundb/domain';
import { watchLive } from '../app/watch.ts';
import { mark, markOf, Phone, twoPhones, World } from './fakes.ts';
import { readLost, readNewDrafts, readRoute } from './route-drafts.ts';
import { bringDraftBack, copyRoute, renameRoute, type RouteKeeper, type Saved } from './route-keeper.ts';

let world: World;
const worlds: World[] = [];
const start = async () => {
  world = new World();
  worlds.push(world);
  return twoPhones(world);
};
afterEach(() => {
  for (const made of worlds.splice(0)) made.close();
});

/** 保存できた答え。 */
function done(saved: Saved): { readonly route: Route; readonly version: RouteVersion } {
  if (saved.type !== 'saved') throw new Error(saved.type);
  return saved;
}
const draftsOn = async (phone: Phone): Promise<RouteDraft[]> => phone.records.list('routeDraft');
const versionsOn = async (phone: Phone): Promise<number[]> => (await phone.records.list('routeVersion')).map(markOf).toSorted((a, b) => a - b);
const currentOn = async (phone: Phone, route: Route): Promise<number | null> => {
  const view = await readRoute(phone.records, route.id);
  return view?.version ? markOf(view.version) : null;
};
/** ルートを開いたときに見える、中身の数：直しかけ・別案・負けた分。 */
const seenOn = async (phone: Phone, route: Route) => {
  const view = await readRoute(phone.records, route.id);
  return { ongoing: view?.ongoing.map(markOf), plans: view?.plans.map(markOf), lost: (await readLost(phone.records, route.id)).map(({ draft }) => markOf(draft)) };
};
/** 保存と同じ形の、ほかの端末の保存。 */
const saveOn = async (phone: Phone, route: Route, n: number): Promise<RouteKeeper> => {
  const keeper = await phone.edit(route);
  await keeper.keep(mark(n));
  done(await keeper.save());
  return keeper;
};
/** 次の取引の、終わるまぎわに、`work` を割り込ませる。返すのは、その答えを待つ関数。 */
const during = <Answer>(phone: Phone, work: () => Promise<Answer>): (() => Promise<Answer | undefined>) => {
  let late: Promise<Answer> | undefined;
  const whole = phone.records.together.bind(phone.records);
  const spy = vi.spyOn(phone.records, 'together').mockImplementationOnce(async (body) =>
    whole(async (hand) => {
      const answer = await body(hand);
      late = work();
      return answer;
    }),
  );
  return async () => {
    spy.mockRestore();
    return late;
  };
};

describe('下書きを、自動で残す', () => {
  it('開いただけ・直していないだけでは、作らない。変わったら1件作り、あとは書き換える', async () => {
    const { a, route, first } = await start();
    const keeper = await a.edit(route);
    expect(await keeper.keep(mark(1))).toBe('none');
    expect(await draftsOn(a)).toEqual([]);
    expect(await keeper.keep(mark(2))).toBe('kept');
    await keeper.keep(mark(3));
    const [draft, ...more] = await draftsOn(a);
    expect([more, draft]).toEqual([[], expect.objectContaining({ origin: 'own', name: null, base: { route: route.id, version: first.id }, stops: mark(3) })]);
    expect(await currentOn(a, route)).toBe(1);
  });
  it('書いているあいだに続けて渡しても、さいごの姿が残る', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await Promise.all([2, 3, 4, 5].map((n) => keeper.keep(mark(n))));
    expect((await draftsOn(a)).map(markOf)).toEqual([5]);
  });
  it('閉じても、続きから直せる', async () => {
    const { a, route } = await start();
    await (await a.edit(route)).keep(mark(2));
    const view = await readRoute(a.records, route.id);
    const again = a.resume(view?.ongoing[0] as RouteDraft);
    expect(await again.keep(mark(3))).toBe('kept');
    expect((await draftsOn(a)).map(markOf)).toEqual([3]);
    done(await again.save());
    expect([await draftsOn(a), await currentOn(a, route)]).toEqual([[], 3]);
  });
  it('続きから開いて、何もせずに離れても、直しかけは、そのまま。もとの版も、その下書きのもの', async () => {
    const { a, b, route, first } = await start();
    await (await a.edit(route)).keep(mark(2));
    await saveOn(b, route, 3);
    await b.sync();
    await a.sync();
    const [draft] = await draftsOn(a);
    await a.resume(draft as RouteDraft).leave();
    expect([await draftsOn(a), draft?.base?.version]).toEqual([[draft], first.id]);
    // そのあいだの、ほかの端末の保存に、気づく。
    expect((await a.resume(draft as RouteDraft).save()).type).toBe('moved');
  });
  it('離れる取引の途中で、直した姿が来ても、下書きに残る', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    await keeper.keep(mark(1));
    const late = during(a, () => keeper.keep(mark(7)));
    await keeper.leave();
    expect([await late(), (await draftsOn(a)).map(markOf)]).toEqual(['kept', [7]]);
  });
  it('中身のほかが1つでも違えば、ほかの人の下書きとみて、書かない', async () => {
    const { a, route, first } = await start();
    const other = '6fa459ea-ee8a-4ca4-894e-db77e160355e';
    const changes: object[] = [{ name: '案' }, { origin: 'ai' }, { createdAt: first.createdAt }, { base: null }, { base: { route: route.id, version: other } }, { base: { route: other, version: first.id } }];
    for (const change of changes) {
      const keeper = await a.edit(route);
      await keeper.keep(mark(2));
      const row = { ...(keeper.draft as RouteDraft), ...change };
      await a.records.put('routeDraft', row);
      expect([change, await keeper.keep(mark(3))]).toEqual([change, 'apart']);
      expect(await a.records.get('routeDraft', row.id)).toEqual(row);
    }
  });
  it('ほかのルートの下書き・負けた分は、混ざらない。今の版と同じ中身になった直しかけは、見せない', async () => {
    const { a, b, route } = await start();
    const { route: other } = done(await a.keeper({ base: null, stops: mark(9) }).save());
    for (const [to, n] of [[route, 2], [other, 3]] as const) await (await a.edit(to)).keep(mark(n));
    await a.keeper({ base: null, stops: [] }).keep(mark(4));
    expect([(await seenOn(a, route)).ongoing, (await seenOn(a, other)).ongoing, (await readNewDrafts(a.records)).ongoing.map(markOf)]).toEqual([[2], [3], [4]]);
    await saveOn(b, route, 2);
    await b.sync();
    await a.sync();
    expect((await seenOn(a, route)).ongoing).toEqual([]);
    for (const { id } of await draftsOn(a)) await a.records.remove('routeDraft', id);
    // 自分で消した分は、負けた分ではない。
    expect([await readLost(a.records, route.id), await readLost(a.records, other.id), await readLost(a.records, null)]).toEqual([[], [], []]);
  });
  it('書けなかったら投げ、離れるときに、もう1度書く', async () => {
    const { a, route } = await start();
    let isFull = true;
    const records: Phone['records'] = Object.create(a.records, { together: { value: (work: never) => (isFull ? Promise.reject(new Error('full')) : a.records.together(work)) }, putAside: { value: (kind: 'routeDraft', id: string) => a.records.putAside(kind, id) } });
    const view = await readRoute(a.records, route.id);
    const keeper = a.keeper({ base: { route: route.id, version: view?.version?.id as RouteVersion['id'] }, stops: mark(1) }, records);
    await expect(keeper.keep(mark(2))).rejects.toThrow('full');
    isFull = false;
    await keeper.leave();
    expect([(await draftsOn(a)).map(markOf), a.sends]).toEqual([[2], 1]);
  });
  it('下書きに書けなかったあとで保存しても、残るのは、画面の姿（さいごに書けた下書きの姿ではない）', async () => {
    const { a, route } = await start();
    const presses: ((keeper: RouteKeeper) => Promise<Saved>)[] = [async (keeper) => keeper.save(), async (keeper) => keeper.saveAsNew(), async (keeper) => keeper.setAside('案')];
    for (const [n, press] of presses.entries()) {
      const keeper = await a.edit(route);
      await keeper.keep(mark(10 + n));
      const full = vi.spyOn(a.records, 'together').mockRejectedValueOnce(new Error('full'));
      await expect(keeper.keep(mark(20 + n))).rejects.toThrow('full');
      full.mockRestore();
      const saved = await press(keeper);
      expect(markOf(saved.type === 'aside' ? saved.draft : done(saved).version)).toBe(20 + n);
      expect((await seenOn(a, route)).ongoing).toEqual([]);
    }
  });
  it('もとと同じ中身に戻した直しかけは、見せず、離れるときに消す。ごみ箱の一覧にも出さない', async () => {
    const { a, b, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    await keeper.keep(mark(1));
    expect(await seenOn(a, route)).toEqual({ ongoing: [], plans: [], lost: [] });
    // 今の版が、替わっていても。
    await saveOn(b, route, 3);
    await b.sync();
    await a.sync();
    expect([await currentOn(a, route), (await seenOn(a, route)).ongoing]).toEqual([3, []]);
    await keeper.leave();
    expect([await draftsOn(a), (await a.records.trash()).length, (await a.records.leftovers()).trash]).toEqual([[], 1, []]);
    const fresh = a.keeper({ base: null, stops: [] });
    await fresh.keep(mark(5));
    await fresh.keep([]);
    await fresh.leave();
    expect([await draftsOn(a), (await a.records.leftovers()).trash]).toEqual([[], []]);
    // 離れたあとで、また直しても、ほかの分と分かれたことには、ならない。
    expect([await fresh.keep([]), await fresh.keep(mark(6)), (await draftsOn(a)).map(markOf)]).toEqual(['none', 'kept', [6]]);
    const again = a.resume((await draftsOn(a))[0] as RouteDraft);
    await again.keep([]);
    await again.leave();
    expect([await again.keep([]), await draftsOn(a)]).toEqual(['none', []]);
  });
});

describe('変更を保存する', () => {
  it('新しい版が今の版になり、下書きは無くなる。前の版は残り、名前は変わらない', async () => {
    const { a, route, first } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    await a.records.put('route', { ...route, name: '別の名前' });
    const { version, route: now } = done(await keeper.save());
    expect([version.parent, now.name, now.currentVersion]).toEqual([first.id, '別の名前', version.id]);
    expect([await draftsOn(a), await versionsOn(a), await a.records.get('route', route.id)]).toEqual([[], [1, 2], now]);
  });
  it('続けて押しても、あとでもう1度押しても、版は1つ。そのまま直して、また保存できる', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    const [one, two] = await Promise.all([keeper.save(), keeper.save()]);
    expect([one.type, two]).toEqual(['saved', one]);
    expect((await keeper.save()).type).toBe('same');
    expect([await versionsOn(a), await keeper.keep(mark(2))]).toEqual([[1, 2], 'none']);
    expect(await keeper.keep(mark(3))).toBe('kept');
    expect(done(await keeper.save()).version.parent).toBe(done(one).version.id);
  });
  it('保存の途中で、別の操作を押しても、中身が変わってから押しても、どちらも、そのとおりに行う', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    const [saved, aside, again, more] = await Promise.all([keeper.save(), keeper.setAside('案'), keeper.setAside('案'), keeper.setAside('別の案')]);
    expect([saved.type, aside.type, again === aside, more.type]).toEqual(['saved', 'aside', true, 'aside']);
    // 前の操作が済んだあとでも、まだ済んでいない操作の二度押しは、1度だけ。
    const before = keeper.save();
    const pressed = keeper.setAside('3つめの案');
    await before;
    expect(keeper.setAside('3つめの案')).toBe(pressed);
    await pressed;
    expect([await currentOn(a, route), new Set((await draftsOn(a)).map(({ name }) => name))]).toEqual([2, new Set(['案', '別の案', '3つめの案'])]);
    const other = await a.edit(route);
    await other.keep(mark(3));
    const first = other.save();
    // 1つめの保存が、始まってから。
    await Promise.resolve();
    await Promise.resolve();
    const [, one, two, made] = await Promise.all([other.keep(mark(4)), first, other.save(), other.saveAsNew()]);
    expect([markOf(done(one).version), markOf(done(two).version), done(two).version.parent]).toEqual([3, 4, done(one).version.id]);
    expect([await currentOn(a, route), await currentOn(a, done(made).route), (await seenOn(a, route)).ongoing]).toEqual([4, 4, []]);
  });
  it('保存・別案の取引の途中で、直した姿が来ても、下書きに残る', async () => {
    const { a, route } = await start();
    const presses: ((keeper: RouteKeeper) => Promise<Saved>)[] = [async (keeper) => keeper.save(), async (keeper) => keeper.saveAsNew(), async (keeper) => keeper.setAside('案')];
    for (const [n, press] of presses.entries()) {
      const keeper = await a.edit(route);
      await keeper.keep(mark(10 + n));
      const late = during(a, () => keeper.keep(mark(20 + n)));
      await press(keeper);
      expect([n, await late()]).toEqual([n, 'kept']);
      expect((await draftsOn(a)).filter(({ name }) => name === null).map(markOf)).toContain(20 + n);
    }
  });
  it('取引の途中で落ちたら、何も変わらない。もう1度押せる', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    const fail = (): never => {
      throw new Error('crash');
    };
    a.db.trash.hook('creating', fail);
    await expect(keeper.save()).rejects.toThrow();
    a.db.trash.hook('creating').unsubscribe(fail);
    expect([(await draftsOn(a)).map(markOf), await versionsOn(a), await currentOn(a, route)]).toEqual([[2], [1], 1]);
    done(await keeper.save());
    expect([await draftsOn(a), await versionsOn(a), await currentOn(a, route)]).toEqual([[], [1, 2], 2]);
  });
  it('今の版が替わっていれば、書かずに moved。本人が選べば、替えた版をもとにして保存する', async () => {
    const { a, b, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    await saveOn(b, route, 3);
    await b.sync();
    await a.sync();
    const moved = await keeper.save();
    if (moved.type !== 'moved') throw new Error(moved.type);
    expect([moved.current && markOf(moved.current), (await draftsOn(a)).map(markOf), await currentOn(a, route)]).toEqual([3, [2], 3]);
    // 答えるあいだに、また替わった。
    await saveOn(a, route, 4);
    const again = await keeper.save({ over: moved.route.currentVersion });
    if (again.type !== 'moved') throw new Error(again.type);
    const { version } = done(await keeper.save({ over: again.route.currentVersion }));
    expect([version.parent, await currentOn(a, route), await draftsOn(a)]).toEqual([again.route.currentVersion, 2, []]);
  });
  it('前の版の中身で直しはじめると、直さなくても、保存で moved。中身が今の版と同じなら、same', async () => {
    const { a, route, first } = await start();
    await saveOn(a, route, 2);
    const back = a.keeper({ base: { route: route.id, version: first.id }, stops: first.stops });
    const moved = await back.save();
    if (moved.type !== 'moved') throw new Error(moved.type);
    await back.keep(mark(2));
    expect((await back.save()).type).toBe('same');
    expect([await draftsOn(a), await versionsOn(a)]).toEqual([[], [1, 2]]);
    await back.keep(mark(1));
    expect(done(await back.save()).version.parent).toBe(moved.route.currentVersion);
  });
  it('版が替わっていても、中身が、見ていた版と同じなら、聞かずに保存する', async () => {
    const { a, b, route, first } = await start();
    const keeper = await a.edit(route);
    await saveOn(b, route, 9);
    const back = await b.edit(route);
    await back.keep(mark(1));
    const { version } = done(await back.save());
    await b.sync();
    await a.sync();
    await keeper.keep(mark(2));
    expect(done(await keeper.save()).version.parent).toBe(version.id);
    // 前の版から始めて、その版が、今の版と同じ中身のときも。
    await keeper.keep(mark(1));
    done(await keeper.save());
    const old = a.keeper({ base: { route: route.id, version: first.id }, stops: first.stops });
    await old.keep(mark(3));
    expect([(await old.save()).type, await currentOn(a, route)]).toEqual(['saved', 3]);
  });
  it('見ていた版か、今の版が、この端末に無ければ、くらべられないので、聞く', async () => {
    for (const missing of ['見ていた版', '今の版']) {
      const { a, b, route, first } = await start();
      const keeper = await a.edit(route);
      await keeper.keep(mark(2));
      await saveOn(b, route, 9);
      await b.sync();
      await a.sync();
      const { version } = (await readRoute(a.records, route.id)) ?? {};
      if (!version) throw new Error('今の版が、届いていない');
      await a.db.items.delete(['routeVersion', missing === '今の版' ? version.id : first.id]);
      const answer = await keeper.save();
      expect([missing, answer.type, (await a.records.get('route', route.id))?.currentVersion]).toEqual([missing, 'moved', version.id]);
    }
  });
  it('新しいルートは、ルートと最初の版を作る。名前が無ければ、空いている番号', async () => {
    const { a } = await start();
    const make = async (n: number, name?: string) => {
      const keeper = a.keeper({ base: null, stops: [] });
      await keeper.keep(mark(n));
      const saved = done(await keeper.save(name === undefined ? {} : { name }));
      expect((await keeper.save()).type).toBe('same');
      return saved;
    };
    const made = [await make(2), await make(3, 'ルート 3'), await make(4), await make(5)];
    expect(made.map(({ route }) => route.name)).toEqual(['ルート 1', 'ルート 3', 'ルート 2', 'ルート 4']);
    expect(made.every(({ version }) => version.parent === null)).toBe(true);
    expect([await draftsOn(a), (await a.records.list('route')).length]).toEqual([[], 5]);
  });
  it('別のルートとして残すと、もとのルートは、そのまま。まるごと写しても、同じ', async () => {
    const { a, route, first } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    const made = done(await keeper.saveAsNew());
    expect([made.route.id === route.id, await currentOn(a, route), await currentOn(a, made.route), await draftsOn(a)]).toEqual([false, 1, 2, []]);
    await keeper.keep(mark(3));
    expect(done(await keeper.save()).route.id).toBe(made.route.id);
    const copy = await copyRoute(a.records, { ...route, name: 'あ'.repeat(80) }, first, world.now());
    expect([copy.name, await currentOn(a, copy)]).toEqual([`${'あ'.repeat(76)}のコピー`, 1]);
    // つながった絵文字（国の旗は、7つの文字でできている）の途中では、切らない。
    const flag = '\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}';
    const names = [`${'あ'.repeat(73)}${flag}`, `${'あ'.repeat(69)}${flag}い`, `${'あ'.repeat(75)} いう`];
    const copies = await Promise.all(names.map(async (name) => copyRoute(a.records, { ...route, name }, first, world.now())));
    expect(copies.map((one) => one.name)).toEqual([`${'あ'.repeat(73)}のコピー`, `${'あ'.repeat(69)}${flag}のコピー`, `${'あ'.repeat(75)}のコピー`]);
  });
});

it('名前を変えても、そのあいだに替わった今の版は、そのまま。消してあれば、変えない', async () => {
  const { a, route } = await start();
  await saveOn(a, route, 2);
  expect(await renameRoute(a.records, route.id, '新しい名前')).toBe(true);
  expect([(await a.records.get('route', route.id))?.name, await currentOn(a, route)]).toEqual(['新しい名前', 2]);
  await a.records.remove('route', route.id);
  expect([await renameRoute(a.records, route.id, 'また'), await a.records.get('route', route.id)]).toEqual([false, undefined]);
});

describe('別案', () => {
  it('写して作り、直しかけは片付ける。別案を直しても、別案のまま。今のルートにもできる', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    const aside = await keeper.setAside('案その1');
    if (aside.type !== 'aside') throw new Error(aside.type);
    expect(await seenOn(a, route)).toEqual({ ongoing: [], plans: [2], lost: [] });
    const plan = a.resume(aside.draft);
    await plan.keep(mark(3));
    expect((await draftsOn(a)).map((draft) => [draft.name, markOf(draft)])).toEqual([['案その1', 3]]);
    const second = await plan.setAside('案その2');
    expect([second.type, (await seenOn(a, route)).plans]).toEqual(['aside', [3, 3]]);
    // 画面を作り直さずに、直し続けても、別案には書かない。
    await plan.keep(mark(4));
    expect(await seenOn(a, route)).toEqual({ ongoing: [4], plans: [3, 3], lost: [] });
    await plan.keep(mark(1));
    await plan.leave();
    done(await a.resume((await draftsOn(a)).find(({ name }) => name === '案その1') as RouteDraft).save());
    expect([await currentOn(a, route), (await draftsOn(a)).map(({ name }) => name)]).toEqual([3, ['案その2']]);
  });
  it('AI の案は、直しかけにも別案にも数えず、直しても、AI の案のまま。採ると、今のルートになって、消える', async () => {
    const { a, route, first } = await start();
    const idea: RouteDraft = { id: '16fd2706-8baf-433b-82eb-8c7fada847da' as RouteDraft['id'], origin: 'ai', base: { route: route.id, version: first.id }, name: null, createdAt: world.now(), stops: mark(7) };
    await a.records.put('routeDraft', idea);
    const view = await readRoute(a.records, route.id);
    expect([view?.ongoing, view?.plans, view?.ideas.map(markOf)]).toEqual([[], [], [7]]);
    const keeper = a.resume(idea);
    await keeper.keep(mark(8));
    expect((await readRoute(a.records, route.id))?.ideas.map(markOf)).toEqual([8]);
    done(await keeper.save());
    expect([await currentOn(a, route), await draftsOn(a)]).toEqual([8, []]);
  });
});

it('見張り（watchLive）の中で読むと、ルート・版・下書き・負けた分・戻す一覧が変わるたびに、読み直す', async () => {
  const { a, b, route } = await start();
  const before = { ...Dexie.dependencies };
  Object.assign(Dexie.dependencies, { indexedDB: new IDBFactory(), IDBKeyRange });
  const got: unknown[] = [];
  const read = async () => {
    const view = await readRoute(a.records, route.id);
    return [view?.route.name, view?.version && markOf(view.version), view?.ongoing.map(markOf)];
  };
  const stops = [
    watchLive(read, (one) => (got[0] = one?.now)),
    watchLive(() => readLost(a.records, route.id), (one) => (got[1] = one?.now.map(({ draft }) => markOf(draft)))),
    watchLive(() => a.records.leftovers(), (one) => (got[2] = one?.now.trash.length)),
    watchLive(async () => a.records.holdings(), (one) => (got[3] = one?.now.trash)),
  ];
  const seen = async (...want: unknown[]): Promise<void> => vi.waitFor(() => expect(got).toEqual(want));
  try {
    await seen(['もとのルート', 1, []], [], 0, 0);
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    await seen(['もとのルート', 1, [2]], [], 0, 0);
    await a.sync();
    await b.sync();
    await b.resume((await draftsOn(b))[0] as RouteDraft).save();
    await b.sync();
    await keeper.keep(mark(3));
    await a.sync();
    await seen(['もとのルート', 2, []], [3], 1, 1);
    await a.records.put('route', { ...(await a.records.get('route', route.id)) as Route, name: '別の名前' });
    await keeper.leave();
    await seen(['別の名前', 2, [3]], [], 1, 1);
    await a.resume((await draftsOn(a))[0] as RouteDraft).saveAsNew();
    // 版になった中身は、戻す一覧からも、消える。
    await seen(['別の名前', 2, []], [], 0, 0);
  } finally {
    for (const stop of stops) stop();
    Object.assign(Dexie.dependencies, before);
  }
});

it('もとと同じ中身でも、別案と AI の案は、離れるときに消さない', async () => {
  const { a, route, first } = await start();
  for (const change of [{ name: '案' }, { origin: 'ai' as const }]) {
    const draft: RouteDraft = { id: '16fd2706-8baf-433b-82eb-8c7fada847da' as RouteDraft['id'], origin: 'own', base: { route: route.id, version: first.id }, name: null, createdAt: world.now(), stops: mark(1), ...change };
    await a.records.put('routeDraft', draft);
    await a.resume(draft).leave();
    expect(await draftsOn(a)).toEqual([draft]);
  }
});

describe('出来事が重なったとき', () => {
  it('2台が同じ下書きを持ち、片方が別案にし、もう片方が直し続けても、別案の中身は、替わらない', async () => {
    const { a, b, route } = await start();
    const mine = await a.edit(route);
    await mine.keep(mark(2));
    await a.sync();
    await b.sync();
    const theirs = b.resume((await draftsOn(b))[0] as RouteDraft);
    await theirs.setAside('案');
    await mine.keep(mark(3));
    await b.sync();
    await a.sync();
    await mine.leave();
    await a.sync();
    await b.sync();
    for (const phone of [a, b]) expect(await seenOn(phone, route)).toEqual({ ongoing: [3], plans: [2], lost: [] });
  });
  it('2つのタブでも、同じ', async () => {
    const { a, route } = await start();
    const mine = await a.edit(route);
    await mine.keep(mark(2));
    await a.resume((await draftsOn(a))[0] as RouteDraft).setAside('案');
    expect(await mine.keep(mark(3))).toBe('apart');
    expect(await seenOn(a, route)).toEqual({ ongoing: [3], plans: [2], lost: [] });
  });
  it('画面が版を読んだあとに、ほかの端末の保存が届いても、下書きのもとは、画面の見ていた版', async () => {
    const { a, b, route, first } = await start();
    const mine = await a.edit(route);
    await saveOn(b, route, 2);
    await b.sync();
    await a.sync();
    await mine.keep(mark(3));
    expect((await draftsOn(a))[0]?.base?.version).toBe(first.id);
    expect((await mine.save()).type).toBe('moved');
    expect(await currentOn(a, route)).toBe(2);
  });
  it('相手が保存して片付けた下書きを、つながらずに直していた：閉じていれば、負けた分として返り、開いたままなら、離れるときに下書きになる', async () => {
    const { a, b, route } = await start();
    await (await a.edit(route)).keep(mark(2));
    await a.sync();
    await b.sync();
    const theirs = b.resume((await draftsOn(b))[0] as RouteDraft);
    await theirs.keep(mark(3));
    done(await a.resume((await draftsOn(a))[0] as RouteDraft).save());
    await a.sync();
    await b.sync();
    expect([await currentOn(b, route), await seenOn(b, route), await readLost(b.records, null)]).toEqual([2, { ongoing: [], plans: [], lost: [3] }, []]);
    await theirs.leave();
    expect(await seenOn(b, route)).toEqual({ ongoing: [3], plans: [], lost: [] });
    expect((await b.resume((await draftsOn(b))[0] as RouteDraft).save()).type).toBe('moved');
  });
  it('同じ下書きを2台で直して負けた分も、同じ', async () => {
    const { a, b, route } = await start();
    await (await a.edit(route)).keep(mark(2));
    await a.sync();
    await b.sync();
    const [mine, theirs] = [a.resume((await draftsOn(a))[0] as RouteDraft), b.resume((await draftsOn(b))[0] as RouteDraft)];
    await mine.keep(mark(3));
    await theirs.keep(mark(4));
    await a.sync();
    await b.sync();
    expect(await seenOn(b, route)).toEqual({ ongoing: [3], plans: [], lost: [4] });
    await theirs.leave();
    expect(await seenOn(b, route)).toEqual({ ongoing: [4, 3], plans: [], lost: [] });
    // 負けた分を、本人が選んで、続きから直す形（画面が使う）。
    for (const { id } of await draftsOn(b)) await b.records.remove('routeDraft', id);
    const [lost] = await readLost(b.records, route.id);
    expect(await b.keeper({ base: lost?.draft.base ?? null, stops: [] }).keep(lost?.draft.stops ?? [])).toBe('kept');
    expect([await seenOn(b, route), (await draftsOn(b))[0]?.base]).toEqual([{ ongoing: [4], plans: [], lost: [] }, lost?.draft.base]);
  });
  it('前の形の行（点の列が読めない）は、負けた分に出さず、ほかの負けた分は出す', async () => {
    const { a, route, first } = await start();
    const row = { kind: 'routeDraft', id: '16fd2706-8baf-433b-82eb-8c7fada847da', at: 1, why: 'gone' as const };
    const draft = { id: row.id, origin: 'own', base: { route: route.id, version: first.id }, name: null, createdAt: first.createdAt, stops: mark(5) };
    await a.db.trash.bulkAdd([{ ...row, value: { ...draft, stops: [null] } }, { ...row, value: { id: row.id } }, { ...row, value: draft }]);
    expect((await readLost(a.records, route.id)).map((lost) => markOf(lost.draft))).toEqual([5]);
  });
  it('前の形の行があっても、離れるときに投げず、負けた自分の分を、新しい下書きにする', async () => {
    const { a, route } = await start();
    const mine = await a.edit(route);
    await mine.keep(mark(2));
    const [draft] = await draftsOn(a);
    if (!draft) throw new Error('下書きが、無い');
    const row = { kind: 'routeDraft', id: draft.id, at: 1, why: 'gone' as const };
    // 新しい行から見るので、読めない行を、あとに足す。
    await a.db.trash.bulkAdd([{ ...row, value: { ...draft } }, { ...row, value: { id: draft.id } }, { ...row, value: { ...draft, stops: [null] } }]);
    await a.records.put('routeDraft', { ...draft, stops: mark(9) });
    await mine.leave();
    expect((await draftsOn(a)).map(markOf).toSorted((x, y) => x - y)).toEqual([2, 9]);
  });
  it('負けたあとで、勝ったほうが保存されて片付いても、負けた分は返る。離れるのが2回でも、下書きは1つ', async () => {
    const { a, b, route } = await start();
    await (await a.edit(route)).keep(mark(2));
    await a.sync();
    await b.sync();
    const [mine, theirs] = [a.resume((await draftsOn(a))[0] as RouteDraft), b.resume((await draftsOn(b))[0] as RouteDraft)];
    await mine.keep(mark(3));
    await theirs.keep(mark(4));
    await a.sync();
    await b.sync();
    done(await mine.save());
    await a.sync();
    await b.sync();
    expect([await currentOn(b, route), await seenOn(b, route)]).toEqual([3, { ongoing: [], plans: [], lost: [4] }]);
    await theirs.leave();
    await theirs.leave();
    expect(await seenOn(b, route)).toEqual({ ongoing: [4], plans: [], lost: [] });
  });
  it('負けた分と同じ中身が、もう今の版なら、離れるときに、下書きにしない', async () => {
    const { a, b, route } = await start();
    const mine = await a.edit(route);
    await mine.keep(mark(2));
    await a.sync();
    await b.sync();
    const theirs = b.resume((await draftsOn(b))[0] as RouteDraft);
    await theirs.keep(mark(3));
    await mine.keep(mark(3));
    done(await mine.save());
    await a.sync();
    await b.sync();
    await theirs.leave();
    expect([await draftsOn(b), await seenOn(b, route)]).toEqual([[], { ongoing: [], plans: [], lost: [] }]);
  });
  it('前に負けた分があっても、いまの中身が、見たうえで直された分なら、作り直さない', async () => {
    const { a, b, route } = await start();
    await (await a.edit(route)).keep(mark(2));
    await a.sync();
    await b.sync();
    const both = async () => [a.resume((await draftsOn(a))[0] as RouteDraft), b.resume((await draftsOn(b))[0] as RouteDraft)] as const;
    const [mine, theirs] = await both();
    await mine.keep(mark(3));
    await theirs.keep(mark(4));
    await a.sync();
    await b.sync();
    const [, again] = await both();
    await again.keep(mark(5));
    await b.sync();
    await a.sync();
    await (await both())[0].keep(mark(6));
    await a.sync();
    await b.sync();
    await again.leave();
    expect(await seenOn(b, route)).toEqual({ ongoing: [6], plans: [], lost: [4] });
  });
  it('相手が、自分の直しを見たうえで直した・保存した分は、開いたままの画面が、作り直さない', async () => {
    const { a, b, route } = await start();
    const mine = await a.edit(route);
    await mine.keep(mark(2));
    await a.sync();
    await b.sync();
    const theirs = b.resume((await draftsOn(b))[0] as RouteDraft);
    await theirs.keep(mark(3));
    await b.sync();
    await a.sync();
    await mine.leave();
    expect(await seenOn(a, route)).toEqual({ ongoing: [3], plans: [], lost: [] });
    done(await theirs.save());
    await b.sync();
    await a.sync();
    await mine.leave();
    expect([await seenOn(a, route), await currentOn(a, route)]).toEqual([{ ongoing: [], plans: [], lost: [] }, 3]);
    // そこから直したら、分かれる。
    expect(await mine.keep(mark(4))).toBe('apart');
  });
  it('保存のすぐあとに、相手の直しが届いても、その中身は、下書きとして残る', async () => {
    const { a, b, route } = await start();
    await (await a.edit(route)).keep(mark(2));
    await a.sync();
    await b.sync();
    await b.resume((await draftsOn(b))[0] as RouteDraft).keep(mark(3));
    await b.sync();
    // A の、はじめの取引が終わった所で、受け取る。
    let isFirst = true;
    const records: Phone['records'] = Object.create(a.records, {
      together: {
        value: async (work: never) => {
          const answer: unknown = await a.records.together(work);
          if (isFirst) {
            isFirst = false;
            await a.sync();
          }
          return answer;
        },
      },
    });
    const [draft] = await draftsOn(a);
    done(await a.keeper({ draft: draft as RouteDraft }, records).save());
    await a.sync();
    await b.sync();
    for (const phone of [a, b]) expect([await currentOn(phone, route), (await seenOn(phone, route)).ongoing]).toEqual([2, [3]]);
  });
  it('2つのタブが、同時に保存しても、替わるのは1つだけ', async () => {
    const { a, route } = await start();
    const tabs = [await a.edit(route), await a.edit(route)];
    await Promise.all(tabs.map((tab, n) => tab.keep(mark(n + 2))));
    const answers = await Promise.all(tabs.map((tab) => tab.save()));
    expect(answers.map(({ type }) => type).toSorted()).toEqual(['moved', 'saved']);
    expect([(await versionsOn(a)).length, (await draftsOn(a)).length]).toEqual([2, 1]);
  });
  it('2台とも、つながらずに保存したら、版は両方残り、今の版は、先に届いたほう', async () => {
    const { a, b, route } = await start();
    await saveOn(a, route, 2);
    await saveOn(b, route, 3);
    await a.sync();
    await b.sync();
    await a.sync();
    for (const phone of [a, b]) expect([await versionsOn(phone), await currentOn(phone, route)]).toEqual([[1, 2, 3], 2]);
  });
  it('つながらずに保存したルートが、消されていたら、版は残り、ルートの行は、その端末のごみ箱から戻せる', async () => {
    const { a, b, route } = await start();
    await a.records.remove('route', route.id);
    await saveOn(b, route, 3);
    await a.sync();
    await b.sync();
    await a.sync();
    expect([await readRoute(b.records, route.id), await versionsOn(a), await versionsOn(b)]).toEqual([null, [1, 3], [1, 3]]);
    const [row, ...more] = (await b.records.trash()).filter(({ kind }) => kind === 'route');
    expect([row?.why, more, await b.records.restoreTrash(row?.n as number)]).toEqual(['gone', [], 'done']);
    await b.sync();
    await a.sync();
    for (const phone of [a, b]) expect(await currentOn(phone, route)).toBe(3);
  });
  it('もとの無い同じ直しかけを、2台で保存したら、ルートが2つできる（どちらも使える）', async () => {
    const { a, b, route } = await start();
    await a.keeper({ base: null, stops: [] }).keep(mark(2));
    await a.sync();
    await b.sync();
    for (const phone of [a, b]) done(await phone.resume((await draftsOn(phone))[0] as RouteDraft).save());
    for (const phone of [a, b, a]) await phone.sync();
    for (const phone of [a, b]) {
      const made = (await phone.records.list('route')).filter(({ id }) => id !== route.id);
      expect([await Promise.all(made.map(async (one) => currentOn(phone, one))), await draftsOn(phone)]).toEqual([[2, 2], []]);
    }
  });
  it('消されたルートには保存できず、別のルートとして残せる。消したルートは生き返らず、戻せば、版も別案も使える', async () => {
    const { a, b, route } = await start();
    await (await a.edit(route)).setAside('案');
    await a.sync();
    await b.sync();
    const [mine, theirs] = [await a.edit(route), await b.edit(route)];
    await mine.keep(mark(2));
    await theirs.keep(mark(3));
    await a.records.remove('route', route.id);
    expect((await mine.save()).type).toBe('gone');
    const made = [done(await mine.saveAsNew()), done(await theirs.saveAsNew())];
    for (const phone of [a, b, a]) await phone.sync();
    for (const phone of [a, b]) {
      expect(await readRoute(phone.records, route.id)).toBeNull();
      expect([await currentOn(phone, made[0]?.route as Route), await currentOn(phone, made[1]?.route as Route)]).toEqual([2, 3]);
    }
    const row = (await a.records.trash()).find(({ kind }) => kind === 'route');
    expect(await a.records.restoreTrash(row?.n as number)).toBe('done');
    expect([await currentOn(a, route), await seenOn(a, route)]).toEqual([1, { ongoing: [], plans: [1], lost: [] }]);
  });
});

describe('直しかけを捨てる', () => {
  it('捨てると、消える。順番を待っている keep も、離れるときも、同じ中身を、また作らない。戻すと、同じ中身の1件になる', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    const waiting = keeper.keep(mark(3));
    const dropped = await keeper.discard();
    await waiting;
    await keeper.keep(mark(3));
    await keeper.leave();
    expect([await draftsOn(a), dropped && markOf(dropped), dropped?.base?.route]).toEqual([[], 3, route.id]);
    const back = await bringDraftBack(a.records, dropped as RouteDraft);
    expect([(await draftsOn(a)).map(markOf), back.createdAt, back.id === dropped?.id, await currentOn(a, route)]).toEqual([[3], dropped?.createdAt, false, 1]);
  });
  it('捨てたあとで直したら、もとの版から、新しい直しかけになる', async () => {
    const { a, route, first } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    await keeper.discard();
    expect([await keeper.keep(mark(4)), (await draftsOn(a)).map(({ base, stops }) => [base?.version, markOf({ stops })])]).toEqual(['kept', [[first.id, 4]]]);
  });
  it('直していなければ、捨てる物は無い。まだ書けていない姿も、捨てたものとして返す', async () => {
    const { a, route } = await start();
    expect(await (await a.edit(route)).discard()).toBeNull();
    const keeper = await a.edit(route);
    vi.spyOn(a.records, 'together').mockRejectedValueOnce(new Error('書けない'));
    await expect(keeper.keep(mark(5))).rejects.toThrow('書けない');
    const dropped = await keeper.discard();
    await keeper.leave();
    expect([dropped && markOf(dropped), await draftsOn(a)]).toEqual([5, []]);
  });
  it('ほかのタブが、同じ行に書いていたら、その行には、触らない', async () => {
    const { a, route } = await start();
    const first = await a.edit(route);
    await first.keep(mark(2));
    const other = a.resume((await draftsOn(a))[0] as RouteDraft);
    await other.keep(mark(6));
    await first.discard();
    await first.leave();
    expect((await draftsOn(a)).map(markOf)).toEqual([6]);
  });
  it('消せなければ、投げる。直しかけは残り、もう1度、捨てられる', async () => {
    const { a, route } = await start();
    const keeper = await a.edit(route);
    await keeper.keep(mark(2));
    vi.spyOn(a.records, 'together').mockRejectedValueOnce(new Error('書けない'));
    await expect(keeper.discard()).rejects.toThrow('書けない');
    expect((await draftsOn(a)).map(markOf)).toEqual([2]);
    await keeper.discard();
    expect(await draftsOn(a)).toEqual([]);
  });
});
