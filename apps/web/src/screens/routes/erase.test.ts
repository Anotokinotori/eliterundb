import type { Route } from '@eliterundb/domain';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mark, type Phone, World } from '../../routes/fakes.ts';
import { bringBack, eraseRoute } from './erase.ts';

const told = vi.hoisted(() => [] as { text: string; key?: string; action?: { label: string; onClick: () => void } }[]);
vi.mock('../../ui/notice-list.ts', () => ({ notify: (one: (typeof told)[number]) => told.push(one), clearFail: () => {} }));

let world: World;
let on: Phone;
let route: Route;
beforeEach(async () => {
  told.length = 0;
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
  told.at(-1)?.action?.onClick();
  await vi.waitFor(async () => expect([last(), await isThere()]).toEqual(['「あ」を戻しました', true]));
});
const bound = () => ({ get: on.records.get.bind(on.records), restoreTrash: on.records.restoreTrash.bind(on.records), remove: on.records.remove.bind(on.records) });
