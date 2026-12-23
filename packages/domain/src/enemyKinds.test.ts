import { expect, test } from 'vitest';
import { CATALOG_BASE } from './catalogBase.ts';
import { catalogVersionOf } from './catalogVersion.ts';
import { approvedKindsSchema } from './enemyKinds.ts';
import { ENEMY_PROPOSALS } from './enemyProposals.ts';

// 地図の敵の種類の、追加の分類（DK-0116）の形と、案の並び。

test('案は、番号の順で、重なりが無く、番号は、公式の形。名前に、前後の空きが無い', () => {
  const ids = ENEMY_PROPOSALS.map(({ id }) => id);
  expect(ids).toStrictEqual([...new Set(ids)].toSorted((a, b) => Number(a) - Number(b)));
  for (const { id, name } of ENEMY_PROPOSALS) expect([/^[1-9]\d*$/.test(id), name.trim()], id).toStrictEqual([true, name]);
  // 名前の無い種類は、名前で見張れないので、分けない。
  for (const { id, name, class: said } of ENEMY_PROPOSALS) if (name === '') expect(said, id).toBeNull();
});

test('承認した分類の形：時刻が無ければ、まだ決めていない。知らない区分・名前の無い行は、通さない', () => {
  expect(approvedKindsSchema.parse({ kinds: {} })).toStrictEqual({ at: null, kinds: {} });
  expect(approvedKindsSchema.parse({ at: 5, kinds: { 493: { name: '原海アベラント', class: 'normal' } } }).kinds).toHaveProperty('493');
  for (const wrong of [{ at: 'x', kinds: {} }, { at: 1 }, { kinds: { 1: 'elite' } }, { kinds: { 1: { name: 'x', class: 'other' } } }, { kinds: { 1: { class: 'elite' } } }]) expect(approvedKindsSchema.safeParse(wrong).success, JSON.stringify(wrong)).toBe(false);
});

test('ゲームの表の版：中身が同じなら、同じ。足した行か、もとの表が違えば、違う', async () => {
  const [row, other] = CATALOG_BASE;
  if (row === undefined || other === undefined) throw new Error('empty');
  const one = await catalogVersionOf([row], []);
  expect(one).toMatch(/^[0-9a-f]{16}$/);
  expect(await catalogVersionOf([{ ...row }], [])).toBe(one);
  for (const changed of [catalogVersionOf([other], []), catalogVersionOf([row, other], []), catalogVersionOf([row], [other])]) expect(await changed).not.toBe(one);
});
