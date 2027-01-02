import { describe, expect, test } from 'vitest';
import { after, type Entry, entryOf, isOtherFilm, type Listed, sieveOf } from './find.ts';

const ID = (kind: string, n: number) => `${kind}${String(n).padStart(11, '0')}`;
const listed = (n: number, ja: string, romaji: string, totalMs: number, video: object = { kind: 'youtube', id: `film${String(n).padStart(7, '0')}`, startMs: null }) =>
  ({ id: ID('c', n), runners: [{ id: ID('b', n), name: { ja, romaji } }], publishedAt: 0, loadExcludedMs: null, source: null, summary: { totalMs, video } }) as unknown as Listed;
const ALL: readonly Entry[] = [listed(1, 'かなで', 'Kanade', 1_201_340), listed(2, 'ミナト', 'Minato', 1_207_000), listed(3, '20の人', 'Twenty 20', 3_723_450), listed(4, 'かなで２', 'Kanade 2', 1_201_340, { kind: 'link' })].map(entryOf);
const found = (typed: string) => {
  const sieve = sieveOf(typed);
  return sieve === null ? null : ALL.filter(sieve).map(({ record }) => Number(record.id.slice(1)));
};

describe('載っている記録を絞る', () => {
  test.each<[string, number[] | null]>([
    ['', null],
    ['  ', null],
    ['カナデ', [1, 4]],
    ['かなで2', [4]],
    ['ｋａｎａｄｅ', [1, 4]],
    ['みなと', [2]],
    ['20:', [1, 2, 4]],
    ['20:01', [1, 4]],
    ['20：01.3', [1, 4]], // 全角
    ['20:01.35', []],
    ['1:02:03.45', [3]],
    ['20', [3]], // `:` が無ければ、名前
    ['かなで 20:01', [1, 4]],
    ['かなで 20:07', []],
    ['https://www.youtube.com/watch?v=film0000002&t=5s', [2]],
    ['https://youtu.be/film0000001', [1]],
    [ID('c', 3), [3]],
    [ID('B', 2).toUpperCase(), [2]],
    ['、', []], // 記号だけ：だれにも合わせない
    ['いない', []],
  ])('%j', (typed, want) => expect(found(typed)).toEqual(want));

  test.each([
    ['https://www.twitch.tv/videos/1', true],
    ['https://youtu.be/film0000001', false],
    ['かなで', false],
  ])('ほかの場所の動画の住所か：%j', (typed, want) => expect(isOtherFilm(typed)).toBe(want));

  test('済んだことを、映す', () => {
    const left = (did: Parameters<typeof after>[1]) => after(ALL, did).map(({ record }) => Number(record.id.slice(1)));
    expect(left({ what: 'hidden', id: ID('c', 1), hidden: true })).toEqual([2, 3, 4]);
    expect(left({ what: 'hidden', id: ID('c', 1), hidden: false })).toEqual([1, 2, 3, 4]);
    expect(left({ what: 'erased', id: ID('c', 2) })).toEqual([1, 3, 4]);
    expect(left({ what: 'all-hidden', runner: ID('b', 3) })).toEqual([1, 2, 4]);
    const named = after(ALL, { what: 'named', runner: ID('b', 1), name: { ja: '直した', romaji: 'Fixed' } });
    expect(named.filter(sieveOf('直した') ?? (() => false)).map(({ record }) => record.id)).toEqual([ID('c', 1)]);
  });
});
