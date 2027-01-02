import type { Route } from '@eliterundb/domain';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mark, type Phone, World } from '../../routes/fakes.ts';
import { bringBack, dropDraft, eraseRoute } from './erase.ts';

const cleared = vi.hoisted(() => [] as string[]);
const told = vi.hoisted(() => [] as { text: string; key?: string; action?: { label: string; onClick: () => void } }[]);
vi.mock('../../ui/notice-list.ts', () => ({ notify: (one: (typeof told)[number]) => told.push(one), clearFail: (key: string) => cleared.push(key) }));

let world: World;
let on: Phone;
let route: Route;
beforeEach(async () => {
  told.length = 0;
  cleared.length = 0;
  world = new World();
  on = world.device();
  const saved = await on.keeper({ base: null, stops: mark(1) }).save({ name: 'あ' });
  if (saved.type !== 'saved') throw new Error(saved.type);
  route = saved.route;
});
afterEach(() => world.close());
const last = () => told.at(-1)?.text;
const isThere = async () => (await on.records.get('route', route.id)) !== undefined;

it('消すと、［元に戻す］が付く。押すと、同じルートが戻る', async () => {
  await eraseRoute(on.records, route);
  expect([await isThere(), last(), told[0]?.action?.label]).toEqual([false, '「あ」を消しました', '元に戻す']);
  told[0]?.action?.onClick();
  await vi.waitFor(() => expect(last()).toBe('「あ」を戻しました'));
  expect(await on.records.get('route', route.id)).toEqual(route);
});

it('もう戻っている・ごみ箱から消えている・前の形・読めない、のどれでも、そう言う', async () => {
  await eraseRoute(on.records, route);
  await bringBack(on.records, route.id, 'あ');
  await bringBack(on.records, route.id, 'あ');
  expect(last()).toBe('「あ」は、もう戻っています');
  await on.records.remove('route', route.id);
  const [row] = (await on.records.putAside('route', route.id)).trash;
  const stuck = (got: 'missing' | 'outdated') => ({ get: async () => undefined, remove: async () => undefined, putAside: async () => ({ trash: [row], stash: [] }), restoreTrash: async () => got }) as never;
  await bringBack(stuck('outdated'), route.id, 'あ');
  expect(last()).toBe('「あ」は、前の形のデータなので、戻せません');
  await bringBack(stuck('missing'), route.id, 'あ');
  expect(last()).toBe('「あ」は、ごみ箱から消えていて、戻せません');
  for (const { n } of await on.records.trash()) await on.records.discard('trash', n);
  await bringBack(on.records, route.id, 'あ');
  expect([last(), await isThere()]).toEqual(['「あ」は、ごみ箱から消えていて、戻せません', false]);
});

it('戻せなかったら、もう一度、押せる', async () => {
  await eraseRoute(on.records, route);
  const failing = { ...bound(), putAside: vi.fn(async () => { throw new Error('読めない'); }) };
  await bringBack(failing as never, route.id, 'あ');
  expect([last(), told.at(-1)?.action?.label]).toEqual(['「あ」を戻せませんでした', 'もう一度']);
  failing.putAside.mockImplementation(async () => (await on.records.putAside('route', route.id)) as never);
  const [key, before] = [told.at(-1)?.key, cleared.length];
  told.at(-1)?.action?.onClick();
  await vi.waitFor(async () => expect([last(), await isThere()]).toEqual(['「あ」を戻しました', true]));
  expect([key !== undefined, cleared.slice(before)]).toEqual([true, [key]]); // 出したままの失敗の知らせを、片付ける
});

it('生きているルートの上に、ごみ箱の古い行を、戻さない。戻すのは、そのルートの、いちばん新しい行', async () => {
  await on.records.remove('route', route.id);
  await on.records.restoreTrash((await on.records.trash())[0]?.n ?? 0);
  await on.records.put('route', { ...route, name: '新しい名前' });
  await on.db.trash.add({ kind: 'route', id: route.id, value: route, why: 'here', at: 1 } as never);
  await bringBack(on.records, route.id, 'あ');
  expect([(await on.records.get('route', route.id))?.name, last(), (await on.records.trash()).length]).toEqual(['新しい名前', '「新しい名前」は、もう戻っています', 1]);
  // ほかのルートを、あとから消してあっても、そちらは戻さない。
  const other = await on.keeper({ base: null, stops: mark(2) }).save({ name: 'い' });
  if (other.type !== 'saved') throw new Error(other.type);
  await on.records.remove('route', route.id);
  await on.records.remove('route', other.route.id);
  await bringBack(on.records, route.id, 'あ');
  expect([(await on.records.list('route')).map(({ name }) => name), last()]).toEqual([['新しい名前'], '「新しい名前」を戻しました']);
});

it('直しかけを捨てると、［元に戻す］が付く。押すと、同じ中身が戻る。戻せなければ、もう一度、押せる', async () => {
  const keeper = on.keeper({ base: { route: route.id, version: route.currentVersion }, stops: mark(1) });
  await keeper.keep(mark(2));
  const draft = keeper.draft;
  if (draft === null) throw new Error('直しかけが無い');
  let isStuck = true;
  const together: typeof on.records.together = (...all) => (isStuck ? Promise.reject(new Error('書けない')) : on.records.together(...all));
  await dropDraft({ remove: on.records.remove.bind(on.records), together }, draft);
  expect([await on.records.list('routeDraft'), last(), told[0]?.action?.label]).toEqual([[], '直しかけを捨てました', '元に戻す']);
  told[0]?.action?.onClick();
  await vi.waitFor(() => expect([last(), told.at(-1)?.action?.label]).toEqual(['直しかけを戻せませんでした', 'もう一度']));
  isStuck = false;
  told.at(-1)?.action?.onClick();
  await vi.waitFor(() => expect(last()).toBe('直しかけを戻しました'));
  expect((await on.records.list('routeDraft')).map(({ base, stops }) => ({ base, stops }))).toEqual([{ base: draft.base, stops: mark(2) }]);
});
const bound = () => ({ get: on.records.get.bind(on.records), restoreTrash: on.records.restoreTrash.bind(on.records), remove: on.records.remove.bind(on.records) });
