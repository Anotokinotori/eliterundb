import { ownId, type Route, type RouteStop } from '@eliterundb/domain';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { mark, type Phone, World } from '../../routes/fakes.ts';
import { printOf } from './edit-says.ts';
import { readStart } from './edit-start.ts';

let world: World;
let on: Phone;
let route: Route;
let own: string;
beforeEach(async () => {
  world = new World();
  on = world.device();
  const saved = await on.keeper({ base: null, stops: mark(1) }).save({ name: 'あ' });
  if (saved.type !== 'saved') throw new Error(saved.type);
  route = saved.route;
  own = ownId(route.id) ?? '';
});
afterEach(() => world.close());
/** 直しかけを1つ作って、住所の番号を返す。 */
async function draft(start: Parameters<Phone['keeper']>[0], stops: readonly RouteStop[]) {
  const keeper = on.keeper(start);
  await keeper.keep(stops);
  return ownId(keeper.draft?.id ?? '') ?? '';
}
const shapeOf = (start: Awaited<ReturnType<typeof readStart>>) => (start.type === 'ready' ? [start.route, start.stops, start.base] : start.type);

it('新しいルートは、空から。いまの形からは、いまの版から（見る画面と、同じ印）', async () => {
  expect(shapeOf(await readStart(on.records, null, null))).toEqual([null, [], []]);
  const start = await readStart(on.records, own, null);
  expect([shapeOf(start), start.type === 'ready' && start.version]).toEqual([[route.id, mark(1), mark(1)], route.currentVersion]);
});

it('続きからは、その直しかけから。もとの形は、直しはじめた版', async () => {
  const base = { route: route.id, version: route.currentVersion };
  const asked = await draft({ base, stops: mark(1) }, mark(2));
  const start = await readStart(on.records, own, asked);
  expect([shapeOf(start), start.type === 'ready' && start.version]).toEqual([[route.id, mark(2), mark(1)], printOf(mark(2))]);
  await on.db.items.delete(['routeVersion', route.currentVersion]);
  expect(shapeOf(await readStart(on.records, own, asked))).toEqual([route.id, mark(2), null]); // もとの版が、手元に無い
  const fresh = await draft({ base: null, stops: [] }, mark(3));
  expect(shapeOf(await readStart(on.records, null, fresh))).toEqual([null, mark(3), []]);
  expect(shapeOf(await readStart(on.records, own, fresh))).toBe('lost'); // ほかのルートの直しかけは、開かない
  expect(shapeOf(await readStart(on.records, null, asked))).toBe('lost');
});

it('ルートが無い・中身が届いていない・直しかけが無い', async () => {
  expect(shapeOf(await readStart(on.records, '0123456789ab', null))).toBe('absent');
  expect(shapeOf(await readStart(on.records, own, '0123456789ab'))).toBe('lost');
  await on.db.items.delete(['routeVersion', route.currentVersion]);
  expect(shapeOf(await readStart(on.records, own, null))).toBe('late');
});
