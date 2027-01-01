import type { Route, RouteDraft, RouteVersionId } from '@eliterundb/domain';
import { expect, it } from 'vitest';
import { mark, markOf, twoPhones, World, type Phone } from './fakes.ts';
import { readLost, readNewDrafts, readRoute } from './route-drafts.ts';
import type { RouteKeeper, Saved } from './route-keeper.ts';

// 2台と、それぞれ2つのタブで、直す・保存する・別案にする・離れる・落ちる・消す・戻す・つなぐ、を、でたらめに混ぜる（種は固定）。
// 1手ごとに見ること：
// - 本人が直した中身（そのあと、本人がさらに直したものは、除く）が、画面・下書き・版・負けた分のどこかに、見える形である。
// - 今の版が替わるのは、本人が見ていた版（か、それと同じ中身の版）からだけ。版は、減らない。別案の中身は、その別案を直した人の分だけ。

interface Tab {
  readonly phone: Phone;
  keeper: RouteKeeper | null;
  content: number;
  /** 画面が見ていた、今の版（新しいルートなら null）。 */
  seen: RouteVersionId | null;
}

function dice(seed: number) {
  let state = seed;
  const next = (): number => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
  };
  return { upTo: (most: number) => Math.floor(next() * most), pick: <Item>(items: readonly Item[]): Item => items[Math.floor(next() * items.length)] as Item };
}

async function live(seed: number, steps: number, count: Record<string, number>): Promise<void> {
  const world = new World();
  const { a, b, route } = await twoPhones(world);
  const phones = [a, b];
  const tabs: Tab[] = phones.flatMap((phone) => [0, 1].map(() => ({ phone, keeper: null, content: 1, seen: null })));
  const { upTo, pick } = dice(seed);
  let made = 1;
  /** 本人が直した中身のうち、そのあと、さらに直したもの。 */
  const passed = new Set<number>();
  const plans = new Map<string, Set<number>>();
  const routes = new Set<Route['id']>([route.id]);
  const brought = new Set<unknown>();
  let versions = 1;

  const began = (tab: Tab, keeper: RouteKeeper, content: number, seen: RouteVersionId | null): void => {
    Object.assign(tab, { keeper, content, seen });
  };
  const resume = (tab: Tab, draft: RouteDraft): void => began(tab, tab.phone.resume(draft), markOf(draft), draft.base?.version ?? null);
  const open = async (tab: Tab): Promise<void> => {
    const { records } = tab.phone;
    // 同じルートに、集める。
    const id = upTo(4) > 0 ? route.id : pick([...routes]);
    const view = await readRoute(records, id);
    const loose = await readNewDrafts(records);
    const way = upTo(6);
    const draft = way === 0 ? loose.ongoing[0] : way < 4 ? view?.ongoing[0] : view?.plans[0];
    if (draft !== undefined) return resume(tab, draft);
    if (way === 0) return began(tab, tab.phone.keeper({ base: null, stops: [] }), 0, null);
    if (view?.version) began(tab, tab.phone.keeper({ base: { route: id, version: view.version.id }, stops: view.version.stops }), markOf(view.version), view.version.id);
  };
  const contentOf = async ({ phone }: Tab, id: RouteVersionId | null): Promise<unknown> => {
    const version = id === null ? null : await phone.records.get('routeVersion', id);
    return version ? markOf(version) : id;
  };
  const answered = async (tab: Tab, keeper: RouteKeeper, press: Promise<Saved>, seen: RouteVersionId | null): Promise<void> => {
    const saved = await press;
    count[saved.type] = (count[saved.type] ?? 0) + 1;
    if (saved.type === 'saved') {
      versions += 1;
      routes.add(saved.route.id);
      // 替えたのは、見ていた版か、それと同じ中身の版だけ。
      expect([await contentOf(tab, saved.version.parent), markOf(saved.version)]).toEqual([await contentOf(tab, seen), tab.content]);
      tab.seen = saved.version.id;
    } else if (saved.type === 'same') tab.seen = saved.version.id;
    else if (saved.type === 'aside') {
      plans.set(saved.draft.id, new Set([tab.content]));
      tab.keeper = null;
    } else if (saved.type === 'gone') await answered(tab, keeper, keeper.saveAsNew(), null);
    else if (upTo(3) > 0) await answered(tab, keeper, keeper.save({ over: saved.route.currentVersion }), saved.route.currentVersion);
  };
  const noted = ({ draft }: RouteKeeper, content: number): void => {
    if (draft !== null && draft.name !== null) plans.set(draft.id, (plans.get(draft.id) ?? new Set()).add(content));
  };
  const act = async (tab: Tab): Promise<void> => {
    const { keeper } = tab;
    if (keeper === null) return open(tab);
    const way = upTo(12);
    if (way < 5) {
      passed.add(tab.content);
      tab.content = made += 1;
      const answer = await keeper.keep(mark(tab.content));
      count[answer] = (count[answer] ?? 0) + 1;
      noted(keeper, tab.content);
    } else if (way < 8) await answered(tab, keeper, keeper.save(), tab.seen);
    else if (way === 8) await answered(tab, keeper, keeper.setAside(`案 ${made}`), null);
    else {
      tab.keeper = null;
      if (way === 9) {
        await keeper.leave();
        noted(keeper, tab.content);
      } else count.crash = (count.crash ?? 0) + 1;
    }
  };
  const look = async (): Promise<void> => {
    const shown = new Set(tabs.filter(({ keeper }) => keeper !== null).map(({ content }) => content));
    for (const { records } of phones) {
      for (const list of [await records.list('routeDraft'), await records.list('routeVersion')]) for (const value of list) shown.add(markOf(value));
      for (const id of [null, ...routes]) for (const { draft } of await readLost(records, id)) shown.add(markOf(draft));
      for (const draft of await records.list('routeDraft')) if (draft.name !== null) expect(plans.get(draft.id)).toContain(markOf(draft));
    }
    const missing = Array.from({ length: made }, (_, n) => n + 1).filter((n) => !passed.has(n) && !shown.has(n));
    expect(missing).toEqual([]);
  };

  let before = world.server;
  for (let step = 0; step < steps; step += 1) {
    const way = upTo(14);
    if (way < 9) await act(pick(tabs));
    // 2つのタブで、同時に。
    else if (way < 11) await Promise.all([act(tabs[0] as Tab), act(tabs[1] as Tab)]);
    else if (way === 11) await pick(phones).sync();
    else if (way === 12) for (const phone of [a, b, a]) await phone.sync();
    else {
      const { records } = pick(phones);
      const gone = (await records.trash()).find(({ kind }) => kind === 'route');
      if (gone !== undefined) {
        // 生きているルートの上に、古い行を戻すと、今の版も、その行のものになる（本人の操作。替えられた値は、退避に残る）。
        if ((await records.get('route', gone.id)) !== undefined) brought.add((gone.value as Route).currentVersion);
        await records.restoreTrash(gone.n);
      }
      else if (upTo(3) === 0) await records.remove('route', pick([...routes]));
    }
    await look();
    for (const id of routes) {
      const [from, to] = [before, world.server].map(({ items }) => (items.get(`route/${id}`)?.value as Route | null | undefined)?.currentVersion);
      if (from === undefined || to === undefined || from === to) continue;
      // 新しい今の版から、もとをたどると、前の今の版がある。
      let at: unknown = to;
      while (typeof at === 'string' && at !== from && !brought.has(at)) at = world.server.items.get(`routeVersion/${at}`)?.value?.parent;
      expect([from, ...brought]).toContain(at);
    }
    before = world.server;
  }
  for (const phone of [a, b, a]) await phone.sync();
  const all = await Promise.all(phones.map(async ({ records }) => [await records.list('route'), await records.list('routeVersion'), await records.list('routeDraft')]));
  expect(all[0]).toEqual(all[1]);
  expect(all[0]?.[1]).toHaveLength(versions);
  world.close();
}

const count: Record<string, number> = {};
it.each([1, 2, 3, 4, 5, 6, 7, 8])('でたらめな出来事の続きで、失う・黙って替わる、が起きない（%i）', async (seed) => {
  for (let round = 0; round < 4; round += 1) await live(seed * 1000 + round, 50, count);
});
it('上の続きに、どの答えも、落ちるのも、出ている', () => {
  expect(Object.keys(count).toSorted()).toEqual(['apart', 'aside', 'crash', 'gone', 'kept', 'moved', 'same', 'saved']);
});
