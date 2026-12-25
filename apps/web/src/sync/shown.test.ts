import type { ApiReply } from '@eliterundb/api-contract';
import { type PartsList, type PartsListPage, type RecordList, type RecordListPage } from '@eliterundb/domain';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { FakeClock, tick } from './fakes.ts';
import { MOST_PAGES, readList, readParts, SHOWN_TIMEOUT_MS, TRIES } from './shown.ts';

// 記録の一覧と、集計に使う分を、端末が受け取る所（DK-0168）。サーバーと時計は、にせもの。

const START = 1_800_000_000_000;
const CHANGED = { refused: 'changed' };
/** 1回分。`id` が、中身。 */
const part = (id: string, after: string | null, next: string | null): PartsListPage => ({ records: [{ id, sets: null, tsurumi: null, route: null }], routes: [], after, next });
const COSTS = { characters: { limited5: [], standard5: [], other: [] }, weapons: { limited5: [], standard5: [], other: [] } };
const listed = (id: string, after: string | null, next: string | null) => ({ records: [{ id }], costs: after === null ? COSTS : null, after, next }) as unknown as RecordListPage;

/** `answers` を、順に返すサーバー（さいごの答えを、くり返す）。 */
function bench(...answers: readonly (() => Response | Promise<Response>)[]) {
  const asked: string[] = [];
  const signals: (AbortSignal | null | undefined)[] = [];
  const clock = new FakeClock(START);
  const client = createApiClient({
    fetch: (input, init) => {
      asked.push(String(input instanceof Request ? input.url : input));
      signals.push(init?.signal);
      return answers[Math.min(asked.length, answers.length) - 1]?.() ?? Response.error();
    },
  });
  return { asked, signals, clock, from: { client, clock } };
}
const json = (...bodies: readonly unknown[]) => bodies.map((body) => () => Response.json(body));
const idsOf = (reply: ApiReply<PartsList>) => (reply.type === 'ok' ? [...reply.body.records.keys()] : reply);

describe('全部をそろえる', () => {
  it('続きを、終わりまで聞いて、1つにして返す。一覧も、集計に使う分も', async () => {
    const parts = bench(...json(part('a', null, 'x.1'), part('b', 'x.1', 'y&2'), part('c', 'y&2', null)));
    expect(idsOf(await readParts(parts.from))).toStrictEqual(['a', 'b', 'c']);
    expect(parts.asked).toStrictEqual(['/api/records/shown/parts', '/api/records/shown/parts?after=x.1', '/api/records/shown/parts?after=y%262']);
    expect(parts.clock.planned()).toStrictEqual([]);
    const list = bench(...json(listed('a', null, 'x'), listed('b', 'x', null)));
    expect(await readList(list.from)).toMatchObject({ type: 'ok', body: { records: [{ id: 'a' }, { id: 'b' }], costs: COSTS } });
    expect(list.asked).toStrictEqual(['/api/records/shown', '/api/records/shown?after=x']);
  });

  it('途中で変わったら、はじめから聞き直す。前に受け取った分は、混ざらない', async () => {
    const { asked, from } = bench(...json(part('old', null, 'x'), CHANGED, part('a', null, 'y'), part('b', 'y', null)));
    expect(idsOf(await readParts(from))).toStrictEqual(['a', 'b']);
    expect(asked.map((path) => path.split('?')[1] ?? '')).toStrictEqual(['', 'after=x', '', 'after=y']);
  });

  it('変わり続けたら・そろわない答えが続いたら、あきらめる', async () => {
    const changing = bench(...json(CHANGED));
    expect(await readParts(changing.from)).toStrictEqual({ type: 'offline' });
    expect(changing.asked).toHaveLength(TRIES);
    const broken = bench(...json(part('b', 'x', null)));
    expect(await readParts(broken.from)).toStrictEqual({ type: 'offline' });
    expect(broken.asked).toHaveLength(TRIES);
  });

  it('断り・混み・届かないは、そのまま返す（続きの途中でも。そろわない分は、渡さない）', async () => {
    const first = json(part('a', null, 'x'));
    const cases: [() => Response, unknown][] = [
      [() => Response.json({ error: 'feature-stopped' }, { status: 503 }), { type: 'refused', code: 'feature-stopped' }],
      [() => new Response('', { status: 429, headers: { 'retry-after': '7' } }), { type: 'busy', retryAfterMs: 7_000 }],
      [() => Response.error(), { type: 'offline' }],
    ];
    for (const [answer, reply] of cases) {
      for (const before of [[], first]) {
        const { asked, from } = bench(...before, answer);
        expect(await readParts(from)).toStrictEqual(reply);
        expect(asked).toHaveLength(before.length + 1);
      }
    }
  });

  it('知らない形の答えは、投げずに、届かないのと同じ。聞き直さない', async () => {
    const [one, end] = [{ records: [], routes: [] }, { after: null, next: null }];
    const bodies = [null, 1, 'x', [], {}, { ...end }, { ...one }, { ...one, after: null, next: 3 }, { ...one, next: null }, { ...one, after: 3, next: null }, { refused: 'later' }, { records: [], ...end }, ...[null, {}, [null], [1], [{}], [{ id: 1 }]].flatMap((all) => [{ ...one, ...end, records: all }, { ...one, ...end, routes: all }])];
    for (const body of bodies) {
      const { asked, from } = bench(...json(body));
      expect(await readParts(from), JSON.stringify(body)).toStrictEqual({ type: 'offline' });
      expect(asked).toHaveLength(1);
    }
    for (const records of [undefined, null, {}, [null], [{}]]) expect(await readList(bench(...json({ ...listed('a', null, null), records })).from), JSON.stringify(records)).toStrictEqual({ type: 'offline' });
  });

  it('続きが終わらない答えでは、決めた回数で、やめる', async () => {
    let n = 0;
    const { asked, from } = bench(() => Response.json(part(`r${n}`, n === 0 ? null : `x${n - 1}`, `x${n++}`)));
    expect(await readParts(from)).toStrictEqual({ type: 'offline' });
    expect(asked).toHaveLength(MOST_PAGES);
  });

  it('1回ごとに、時間の上限で、やめる', async () => {
    const { clock, signals, from } = bench(...json(part('a', null, 'x')), () => new Promise<Response>((_, fail) => signals[1]?.addEventListener('abort', () => fail(new Error('aborted')))));
    const reading = readParts(from);
    while (signals.length < 2) await tick();
    expect(clock.planned()).toStrictEqual([START + SHOWN_TIMEOUT_MS]);
    clock.due(START + SHOWN_TIMEOUT_MS)?.run();
    expect(await reading).toStrictEqual({ type: 'offline' });
    expect(signals[0]?.aborted).toBe(false);
  });
});

it('型：そろえた一覧と、集計に使う分', () => {
  expectTypeOf(readList).returns.resolves.toEqualTypeOf<ApiReply<RecordList>>();
  expectTypeOf(readParts).returns.resolves.toEqualTypeOf<ApiReply<PartsList>>();
});
