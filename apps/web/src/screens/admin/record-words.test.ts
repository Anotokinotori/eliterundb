import { describe, expect, test } from 'vitest';
import { applied, joined, longer, type One, type Ones, risksOf, stateOf, stateWord } from './record-words.ts';
import { codeIn, recordsAt, requestAt } from './spot.ts';

const ID = (n: number) => `c${String(n).padStart(11, '0')}`;
const SUMMARY = {} as One['summary'];
const one = (n: number, more: Partial<One> = {}): One => ({ id: ID(n), revision: 1, publishedAt: 1000 - n, changedAt: 0, hidden: false, dropped: null, summary: SUMMARY, description: null, link: null, hiddenAt: null, fixing: false, ...more });
const ones = (ns: readonly number[], more: Partial<Ones> = {}): Ones => ({
  runner: { id: 'b00000000001', name: { ja: '走る人', romaji: 'Runner' } },
  accountId: null,
  seat: false,
  nameOutdated: false,
  totals: { shown: 9, hidden: 1, dropped: 0 },
  records: ns.map((n) => one(n)),
  next: null,
  ...more,
});
const idsOf = (body: Ones | { refused: unknown }) => ('refused' in body ? null : body.records.map(({ id }) => Number(id.slice(1))));

describe('住所', () => {
  test('1件は、どこから来たかも持つ。形の違う番号は、作れない', () => {
    expect(recordsAt({})).toBe('/admin/records');
    expect(recordsAt({ list: 'hidden', runner: ID(1), record: ID(2) })).toBe(`/admin/records?list=hidden&runner=${ID(1)}&record=${ID(2)}`);
    expect(requestAt(ID(1))).toBe(`/admin/queue?request=${ID(1)}`);
    expect(() => recordsAt({ record: '../ops' })).toThrow();
  });
  test.each([
    [` ${ID(1)} `, ID(1)],
    [ID(1).toUpperCase(), ID(1)],
    ['カナデ', null],
    ['', null],
    [`${ID(1)} ${ID(2)}`, null],
  ])('番号1つか：%j', (typed, want) => expect(codeIn(typed)).toBe(want));
});

describe('様子', () => {
  const DROPPED = { at: 1, dueAt: 2, erasing: false };
  test.each([
    [{ hidden: false, dropped: null }, 'shown', '載っています'],
    [{ hidden: true, dropped: null }, 'hidden', '隠してあります'],
    [{ hidden: false, dropped: DROPPED }, 'dropped', '本人が、取り下げてあります'],
    [{ hidden: true, dropped: DROPPED }, 'dropped', '取り下げてあり、隠してもあります'],
  ])('%j', (it, state, word) => expect([stateOf(it), stateWord(it)]).toEqual([state, word]));
  test('前の姿に戻っているか、分からないときも、黙らない', () => {
    expect(risksOf({ outdated: false, nameOutdated: false })).toEqual([]);
    for (const [is, word] of [[true, '戻っています'], [null, '分かりません']] as const) {
      expect(risksOf({ outdated: is, nameOutdated: false })).toEqual([expect.stringContaining(word)]);
      expect(risksOf({ outdated: false, nameOutdated: is })).toEqual([expect.stringContaining(word)]);
    }
    expect(risksOf({ outdated: null, nameOutdated: true })).toHaveLength(2);
  });
});

describe('1人の並び', () => {
  const GONE = { refused: 'gone' } as const;
  test('読み直した1枚めに、手元の続きをつなぐ', () => {
    const was = ones([1, 2, 3, 4, 5], { next: '995:x' });
    expect(idsOf(joined(was, ones([0, 1, 2], { next: '998:y' })))).toEqual([0, 1, 2, 3, 4, 5]);
    expect(joined(was, ones([0, 1, 2], { next: '998:y' }))).toMatchObject({ next: '995:x' });
    expect(idsOf(joined(was, ones([1, 2])))).toEqual([1, 2]); // これで全部、と言われた
    expect(joined(ones([1, 2], { next: '998:x' }), ones([1, 2], { next: '998:x' }))).toMatchObject({ next: '998:x' });
    expect(joined<Ones | typeof GONE>(was, GONE)).toBe(GONE);
    expect(idsOf(joined<Ones | typeof GONE>(GONE, was))).toEqual([1, 2, 3, 4, 5]);
  });
  test('続きを足す。同じ1件は、新しいほうだけ', () => {
    expect(idsOf(longer(ones([1, 2], { next: 'x' }), ones([2, 3])))).toEqual([1, 2, 3]);
    expect(longer(ones([1, 2], { next: 'x' }), ones([3], { next: null })).next).toBeNull();
  });
  test('同じ時刻に載った分は、番号で並ぶ', () => {
    const at = (n: number) => one(n, { publishedAt: 5 });
    expect(idsOf(longer(ones([], { records: [at(3), at(2)] }), ones([], { records: [at(1)] })))).toEqual([3, 2, 1]);
  });
  test('隠すと、行を残したまま、数が移る。見せると、戻る', () => {
    const hid = applied(ones([1, 2, 3]), { what: 'hidden', id: ID(2), hidden: true }, 77);
    expect([idsOf(hid), hid.totals, hid.records[1]?.hidden, hid.records[1]?.hiddenAt]).toEqual([[1, 2, 3], { shown: 8, hidden: 2, dropped: 0 }, true, 77]);
    const back = applied(hid, { what: 'hidden', id: ID(2), hidden: false }, 99);
    expect([back.totals, back.records[1]?.hidden, back.records[1]?.hiddenAt]).toEqual([{ shown: 9, hidden: 1, dropped: 0 }, false, null]);
  });
  test('消すと、行も数も減る。並びに無い1件なら、替えない', () => {
    const was = ones([1, 2, 3]);
    expect([idsOf(applied(was, { what: 'erased', id: ID(1) }, 0)), applied(was, { what: 'erased', id: ID(1) }, 0).totals.shown]).toEqual([[2, 3], 8]);
    expect(applied(was, { what: 'erased', id: ID(9) }, 0)).toBe(was);
  });
  test('取り下げてある1件を隠しても、分けは変わらない', () => {
    const was = ones([], { records: [one(1, { dropped: { at: 1, dueAt: 2, erasing: false } })], totals: { shown: 0, hidden: 0, dropped: 1 } });
    expect(applied(was, { what: 'hidden', id: ID(1), hidden: true }, 5).totals).toEqual({ shown: 0, hidden: 0, dropped: 1 });
  });
  test('名前は、その人だけ', () => {
    const name = { ja: '新しい', romaji: 'New' };
    expect(applied(ones([1]), { what: 'named', runner: 'b00000000001', name }, 0).runner.name).toEqual(name);
    expect(applied(ones([1]), { what: 'named', runner: 'b00000000002', name }, 0).runner.name.ja).toBe('走る人');
  });
});
