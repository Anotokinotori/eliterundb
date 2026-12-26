import { categoryOf, type ListedRecord, type RecordCondition, recordListOf, type RecordMode, type RecordSummary } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import { createApiClient } from '../../api/client.ts';
import { FakeClock } from '../../sync/fakes.ts';
import { listingOf, noneWhy, onShow, type Own } from './listing.ts';
import { readListing } from './use-listing.ts';

// 自分の記録が、一覧にどう載っているか（DK-0175）。

const COSTS = { characters: { limited5: ['L'], standard5: [], other: ['O'] }, weapons: { limited5: [], standard5: [], other: ['o'] } };
type Like = { ms?: number; who?: string; mode?: RecordMode; on?: RecordCondition; legacy?: boolean; seats?: number };
function summary({ ms = 600_000, mode = 'solo', on, legacy = false, seats = 1 }: Like): RecordSummary {
  const none = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
  const made = categoryOf(mode, 'npui', on === undefined ? none : { ...none, [on]: true });
  if (!made.has) throw new Error(made.why);
  return {
    rules: legacy ? { kind: 'legacy', label: '古い決まり' } : { kind: 'current', category: made.value, tools: null, blessing: null },
    gameVersion: null,
    date: null,
    totalMs: ms,
    video: { kind: 'link' },
    team: Array.from({ length: seats }, () => ({ character: 'L', constellation: 0, weapon: { weapon: 'o', refinement: 1 } })),
    shows: { splits: false, route: false, tsurumi: false, artifacts: false, loadExcluded: false, description: false },
  } as unknown as RecordSummary;
}
const listed = (id: string, like: Like = {}): ListedRecord => ({ id, runners: [{ id: like.who ?? 'me', name: { ja: '走', romaji: 'Run' } }], publishedAt: 1, loadExcludedMs: 5, source: null, summary: summary(like) });
const mine = (id: string, like: Like = {}, state: Partial<Own['records'][number]> = {}) => ({ id, hidden: false, dropped: null, source: null, summary: summary(like), ...state });
const DROPPED = { dropped: { at: 1, dueAt: 2, erasing: false } };
const own = (...records: Own['records']): Own => ({ runner: { id: 'me', name: { ja: '走', romaji: 'Run' } }, records });
const page = (...records: readonly ListedRecord[]) => ({ records, costs: COSTS, after: null, next: null });
const list = (...records: readonly ListedRecord[]) => recordListOf([page(...records)]);
const shown = (of: Own, all: ReturnType<typeof list>) => { const one = listingOf(of, all); return one && [one.id, one.rank]; };

describe('見せる1行', () => {
  it('順位は、一覧の全部から数える。同じタイムは同じ順位・同じ人の記録も、それぞれ数える', () => {
    const all = list(listed('a', { ms: 100, who: 'x' }), listed('b', { ms: 200, who: 'y' }), listed('m', { ms: 200 }), listed('c', { ms: 150, who: 'x' }));
    expect(shown(own(mine('m')), all)).toEqual(['m', 3]);
    expect(listingOf(own(mine('m')), all)).toMatchObject({ loadExcludedMs: 5, low: true, runners: [{ id: 'me' }] });
  });

  it('いくつもあれば、前面の区分・順位・速さの順に、先に来る物。古い決まりは、順位なしで、いちばん後', () => {
    const ley = listed('ley', { ms: 10, on: 'leyline' });
    const front = listed('front', { ms: 300 });
    const coop = listed('coop', { ms: 350, mode: 'coop', seats: 4 }); // front より遅いが、順位は上
    const old = listed('old', { ms: 1, legacy: true });
    const first = listed('x', { ms: 100, who: 'x' });
    const all = list(old, ley, front, coop, first);
    const of = (...ids: string[]) => shown(own(...ids.map((id) => mine(id))), all);
    expect(of('old', 'ley', 'front', 'coop')).toEqual(['coop', 1]);
    expect(of('old', 'ley', 'front')).toEqual(['front', 2]);
    expect(of('old', 'ley')).toEqual(['ley', 1]);
    expect(of('old')).toEqual(['old', null]);
    // 同じ順位なら、速いほう。
    expect(shown(own(mine('a'), mine('b')), list(listed('a', { ms: 90 }), listed('b', { ms: 80, mode: 'coop', seats: 4 })))).toEqual(['b', 1]);
  });

  it('隠された・取り下げた記録は、一覧にまだ残っていても、見せない。1つも無ければ、その訳', () => {
    const records = own(mine('a', {}, { hidden: true }), mine('b', {}, DROPPED), mine('c'));
    expect(onShow(records).map(({ id }) => id)).toEqual(['c']);
    expect(shown(records, list(listed('a', { ms: 1 }), listed('b', { ms: 2 }), listed('c', { ms: 3 })))).toEqual(['c', 3]);
    expect([noneWhy(own()), noneWhy(own(mine('b', {}, DROPPED))), noneWhy(own(mine('b', {}, DROPPED), mine('a', {}, { hidden: true }))), noneWhy(own(mine('b', {}, { ...DROPPED, hidden: true })))]).toEqual(['none', 'dropped', 'hidden', 'dropped']);
  });

  it('一覧を読めなければ、順位なし。一覧の中に、1つも無ければ、null', () => {
    expect(shown(own(mine('slow', { ms: 9 }), mine('fast', { ms: 5 })), null)).toEqual(['fast', null]);
    expect(shown(own(mine('new')), list(listed('a')))).toBeNull();
  });
});

describe('読みに行く', () => {
  /** 道ごとに、答えを順に返す（さいごの答えを、くり返す）。 */
  function bench(answers: { own: readonly (() => Response)[]; shown?: readonly (() => Response)[] }) {
    const asked: string[] = [];
    const client = createApiClient({
      baseUrl: 'https://site.test',
      fetch: async (input, init) => {
        const name = new Request(input, init).url.endsWith('/records/own') ? 'own' : 'shown';
        const before = asked.filter((one) => one.startsWith(name)).length;
        asked.push(name === 'own' ? `own ${new Headers(init?.headers).get('x-account')}` : name);
        const of = answers[name] ?? [];
        return of[Math.min(before, of.length - 1)]?.() ?? Response.error();
      },
    });
    return { asked, read: () => readListing(client, new FakeClock(0), 'a1') };
  }
  const ok = (body: unknown) => () => Response.json(body);
  const stopped = () => Response.json({ error: 'feature-stopped' }, { status: 503 });

  it('だれのつもりかを書いて聞く。出ている記録が無ければ、一覧は読まない', async () => {
    const { asked, read } = bench({ own: [ok(own(mine('b', {}, DROPPED)))] });
    expect(await read()).toEqual({ at: 'none', why: 'dropped' });
    expect(asked).toEqual(['own a1']);
  });

  it('一覧に、まだ無ければ、1度だけ両方を読み直す。それでも無ければ、順位は読めなかったとする', async () => {
    const late = bench({ own: [ok(own(mine('m')))], shown: [ok(page(listed('a'))), ok(page(listed('m')))] });
    expect(await late.read()).toMatchObject({ at: 'listed', listing: { id: 'm', rank: 1 }, me: 'me', miss: null });
    expect(late.asked).toEqual(['own a1', 'shown', 'own a1', 'shown']);
    const never = bench({ own: [ok(own(mine('m')))], shown: [ok(page(listed('a')))] });
    expect(await never.read()).toMatchObject({ at: 'listed', listing: { id: 'm', rank: null }, miss: 'far' });
    expect(never.asked).toHaveLength(4);
  });

  it('読めなかった訳を、記録と順位とで、分けて返す', async () => {
    expect(await bench({ own: [stopped] }).read()).toEqual({ at: 'unread', miss: 'stopped' });
    expect(await bench({ own: [() => Response.error()] }).read()).toEqual({ at: 'unread', miss: 'far' });
    const { asked, read } = bench({ own: [ok(own(mine('m')))], shown: [stopped] });
    expect(await read()).toMatchObject({ at: 'listed', listing: { id: 'm', rank: null }, miss: 'stopped' });
    expect(asked).toEqual(['own a1', 'shown']);
  });
});
