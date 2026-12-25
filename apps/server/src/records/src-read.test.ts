import { afterEach, describe, expect, test, vi } from 'vitest';
import { type FakeRun, fakeSrc, runLike } from './fake-src.ts';
import { readNext, readRunBy, SRC_MAX_BYTES, SRC_PAGE, SRC_READS_MAX, SRC_RUNS_URL, SRC_SETTLE_MS, SRC_WAIT_MS, type SrcPlace, type SrcReading } from './src-read.ts';

// speedrun.com の順位表を読みに行く所（DK-0163）。もとの場所は、作り物（fake-src.ts）。

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
/** `n` 番めに確かめられた走りの時刻（1時間ごと。1,000 番めでも、今より前）。 */
const at = (n: number) => NOW - 2_000 * HOUR + n * HOUR;
const runs = (count: number, from = 1): FakeRun[] => Array.from({ length: count }, (_, i) => runLike(from + i, at(from + i)));
const START: SrcPlace = { seenUntil: 0, position: 0 };
const ids = (reading: SrcReading) => reading.runs.map((run) => Number(run.id.slice(1)));
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);

async function read(site: ReturnType<typeof fakeSrc>, from: SrcPlace, now = NOW): Promise<SrcReading> {
  const reading = await readNext(site.get, from, now);
  if (typeof reading === 'string') throw new Error(reading);
  return reading;
}
/** 終わりまで、続けて読む。 */
async function readAll(site: ReturnType<typeof fakeSrc>, from: SrcPlace = START): Promise<{ readonly seen: readonly number[]; readonly last: SrcPlace; readonly rounds: number }> {
  const seen: number[] = [];
  let place = from;
  for (let rounds = 1; ; rounds++) {
    const reading = await read(site, place);
    seen.push(...ids(reading));
    place = reading.next;
    if (reading.runs.length === 0) return { seen, last: place, rounds };
    if (rounds > 100) throw new Error('endless');
  }
}

describe('続きを読む（readNext）', () => {
  test('決まった場所へ、決まったものだけを送る（転送には、付いて行かない）', async () => {
    const site = fakeSrc(runs(3));
    await read(site, { seenUntil: at(2), position: 2 });
    expect(site.asked).toStrictEqual([
      {
        url: 'https://www.speedrun.com/api/v1/runs?game=kdkqg32d&status=verified&orderby=verify-date&direction=asc&max=20&offset=1&embed=players',
        init: { headers: { Accept: 'application/json', 'User-Agent': 'record-list-reader/1.0' }, redirect: 'manual', signal: expect.any(AbortSignal) },
      },
    ]);
  });

  test('はじめから終わりまで、どの走りも、1度ずつ、確かめられた順に。1回に読みに行くのは、1度だけ', async () => {
    for (const count of [0, 1, 2, SRC_PAGE - 1, SRC_PAGE, SRC_PAGE + 1, 2 * SRC_PAGE, 47]) {
      const site = fakeSrc(runs(count));
      const { seen, last, rounds } = await readAll(site);
      expect(seen, String(count)).toStrictEqual(numbers(1, count));
      expect(last, String(count)).toStrictEqual(count === 0 ? START : { seenUntil: at(count), position: count });
      expect(site.asked.length, String(count)).toBe(rounds);
    }
  });

  test('続きがあるページでは、いちばん後ろの走りを、次に回す。`more` は、次に読めるものがあるか', async () => {
    const site = fakeSrc(runs(30));
    const first = await read(site, START);
    expect([ids(first), first.next, first.more]).toStrictEqual([numbers(1, 19), { seenUntil: at(19), position: 19 }, true]);
    const second = await read(site, first.next);
    expect([ids(second), second.next, second.more]).toStrictEqual([numbers(20, 30), { seenUntil: at(30), position: 30 }, false]);
  });

  test('同じ時刻に確かめられた走りは、分けない', async () => {
    const list = runs(40);
    // 18〜22 番めが、同じ時刻（はじめのページの終わりを、またぐ）。
    for (const n of numbers(18, 22)) list[n - 1] = runLike(n, at(18));
    const site = fakeSrc(list);
    const first = await read(site, START);
    expect([ids(first), first.next]).toStrictEqual([numbers(1, 17), { seenUntil: at(17), position: 17 }]);
    const second = await read(site, first.next);
    expect(ids(second)).toStrictEqual(numbers(18, 35));
    expect((await readAll(site)).seen).toStrictEqual(numbers(1, 40));
  });

  test('新しい走りが、いちばん後ろの時刻の分だけなら、その1つ前から読み直す', async () => {
    const list = runs(50);
    for (const n of numbers(30, 40)) list[n - 1] = runLike(n, at(30));
    const site = fakeSrc(list);
    // 20〜39 番めのページで、新しいのは、30 番めから（どれも同じ時刻）。
    const reading = await read(site, { seenUntil: at(29), position: 21 });
    expect([ids(reading), site.asked.length]).toStrictEqual([numbers(30, 47), 2]);
  });

  test('1ページが、まるごと同じ時刻なら、分けずには読めない（`broken`）。終わりのページなら、読める', async () => {
    const same = (count: number) => numbers(1, count).map((n) => runLike(n, at(1)));
    expect(await readNext(fakeSrc(same(SRC_PAGE)).get, START, NOW)).toBe('broken');
    expect(await readNext(fakeSrc([runLike(900, at(0)), ...same(SRC_PAGE)]).get, { seenUntil: at(0), position: 1 }, NOW)).toBe('broken');
    expect(ids(await read(fakeSrc(same(SRC_PAGE - 1)), START)).length).toBe(SRC_PAGE - 1);
  });

  test('確かめられてから、決めた長さがたつまで、出さない（その後ろも）', async () => {
    const [old, edge, fresh] = [runLike(1, NOW - HOUR), runLike(2, NOW - SRC_SETTLE_MS), runLike(3, NOW - SRC_SETTLE_MS + 1_000)];
    const site = fakeSrc([old, edge, fresh]);
    const reading = await read(site, START);
    expect([ids(reading), reading.next, reading.more]).toStrictEqual([[1, 2], { seenUntil: NOW - SRC_SETTLE_MS, position: 2 }, false]);
    expect(ids(await read(site, reading.next))).toStrictEqual([]);
    expect(ids(await read(site, reading.next, NOW + 1_000))).toStrictEqual([3]);
    // 1ページの分が、どれも新しいとき：続きが読めるとは、言わない。
    const busy = fakeSrc([old, ...numbers(10, 40).map((n) => runLike(n, NOW - 1_000))]);
    expect(await read(busy, { seenUntil: NOW - HOUR, position: 1 })).toMatchObject({ runs: [], more: false });
  });

  test('前に見た走りが消えて、場所がずれても、見ていない走りを、飛ばさない・繰り返さない', async () => {
    for (const [seen, gone] of [[60, 1], [60, 5], [60, 25], [60, 59], [60, 60], [300, 1], [300, 150], [300, 299], [1300, 300], [2, 1], [1, 1]] as const) {
      const site = fakeSrc(runs(seen + 30).filter((_, i) => i >= gone));
      const { seen: found } = await readAll(site, { seenUntil: at(seen), position: seen });
      expect(found, `${seen} ${gone}`).toStrictEqual(numbers(seen + 1, seen + 30));
      // 途中の消え方でも、後ろの消え方でも、同じ。
      const holes = fakeSrc(runs(seen + 3).filter((_, i) => i >= seen || i % 2 === 0));
      expect((await readAll(holes, { seenUntil: at(seen), position: seen })).seen, `${seen} 1つおき`).toStrictEqual(numbers(seen + 1, seen + 3));
    }
  });

  test('少しのずれなら、1度戻るだけで、見つかる', async () => {
    for (const gone of [1, 5, 18]) {
      const site = fakeSrc(runs(600).slice(gone));
      expect((await read(site, { seenUntil: at(600), position: 600 })).next).toStrictEqual({ seenUntil: at(600), position: 600 - gone });
      expect(site.asked.length, String(gone)).toBe(2);
    }
  });

  test('見た走りが消えて、新しい走りも無い：何も返さず、場所だけが、今の終わりになる', async () => {
    const site = fakeSrc(runs(50).slice(3));
    expect(await read(site, { seenUntil: at(50), position: 50 })).toStrictEqual({ runs: [], next: { seenUntil: at(50), position: 47 }, more: false });
    expect(await read(fakeSrc([]), { seenUntil: at(50), position: 50 })).toMatchObject({ runs: [], next: { position: 0 } });
  });

  test('前より前の所に、走りが増えて、場所が後ろへずれても、続きを見つける', async () => {
    const list = [...numbers(500, 544).map((n) => runLike(n, at(1))), ...runs(25)];
    const { seen } = await readAll(fakeSrc(list), { seenUntil: at(10), position: 10 });
    expect(seen).toStrictEqual(numbers(11, 25));
  });

  test('ページごとに、古さが違っても（覚えられた答え）、境目が1ページの中に見えるまで、読み直す。飛ばさない', async () => {
    // 前に 40 まで見た。そのあと、5つ消えた。はじめの2回は、消える前の姿が返る。
    const [before, after] = [runs(60), runs(60).slice(5)];
    const site = fakeSrc([...after]);
    for (const old of [0, 1, 2, 3, 4]) {
      let turn = 0;
      const get: typeof site.get = (url, init) => (site.runs.splice(0, site.runs.length, ...((turn += 1) <= old ? before : after)), site.get(url, init));
      const reading = await readNext(get, { seenUntil: at(40), position: 21 }, NOW);
      if (typeof reading === 'string') throw new Error(reading);
      expect(ids(reading)[0], String(old)).toBe(41);
    }
  });

  test('読みに行く回数に、上限がある（境目が、いつまでも見つからなければ、`broken`）', async () => {
    let turn = 0;
    // 聞くたびに、場所の前の走りが、新しくなったり、古くなったりする。
    const site = fakeSrc([], (url) => {
      const offset = Number(url.searchParams.get('offset'));
      const data = numbers(1, SRC_PAGE).map((n) => runLike(n, at((turn += 1) > 0 && site.asked.length % 2 === 1 ? 500 + n : n)));
      return new Response(JSON.stringify({ data, pagination: { offset, max: SRC_PAGE, size: SRC_PAGE } }));
    });
    expect(await readNext(site.get, { seenUntil: at(100), position: 5_000 }, NOW)).toBe('broken');
    expect(site.asked.length).toBeLessThanOrEqual(SRC_READS_MAX);
  });
});

describe('読めない・形の違う答え', () => {
  const page = (data: readonly unknown[], pagination: object = {}) => ({ data, pagination: { offset: 0, max: SRC_PAGE, size: data.length, ...pagination } });
  const answer = (value: unknown, init?: ResponseInit) => () => new Response(typeof value === 'string' ? value : JSON.stringify(value), init);
  const good = runs(2);
  const CASES: Readonly<Record<string, readonly [() => Response | Promise<Response>, string]>> = {
    届かない: [() => Promise.reject(new Error('down')), 'unreachable'],
    時間切れ: [() => Promise.reject(new DOMException('late', 'TimeoutError')), 'unreachable'],
    要求が多い: [answer('', { status: 429 }), 'busy'],
    '要求が多い（もとの場所の書き方）': [answer({ status: 420 }, { status: 420, statusText: 'Calm' }), 'busy'],
    落ちている: [answer('oops', { status: 503 }), 'unreachable'],
    無い: [answer({}, { status: 404 }), 'unreachable'],
    転送: [answer('', { status: 302, headers: { location: 'https://example.com/' } }), 'unreachable'],
    大きすぎる: [answer(`"${'x'.repeat(SRC_MAX_BYTES)}"`), 'unreachable'],
    'JSON でない': [answer('<html>'), 'broken'],
    空: [answer(''), 'broken'],
    包みが違う: [answer(good), 'broken'],
    数が合わない: [answer(page(good, { size: 3 })), 'broken'],
    聞いた場所と違う: [answer(page(good, { offset: 20 })), 'broken'],
    聞いた数と違う: [answer(page(good, { max: 200 })), 'broken'],
    多すぎる: [answer(page(runs(SRC_PAGE + 1))), 'broken'],
    順が崩れている: [answer(page([...good].reverse())), 'broken'],
    時刻が無い: [answer(page([good[0], { ...good[1], status: { status: 'verified', 'verify-date': null } }])), 'broken'],
    ほかのゲームが混ざる: [answer(page([good[0], { ...good[1], game: 'other000' }])), 'broken'],
    確かめ待ちが混ざる: [answer(page([good[0], { ...good[1], status: { status: 'new', 'verify-date': null } }])), 'broken'],
  };
  test.each(Object.entries(CASES))('%s', async (_name, [odd, failure]) => {
    expect(await readNext(fakeSrc(good, odd).get, START, NOW)).toBe(failure);
  });

  test('1つの走りの中身が違うだけなら、その1つに訳が付いて、ほかは読める', async () => {
    const reading = await read(fakeSrc([...good, runLike(3, at(3), { category: 'zzzzzzzz' }), runLike(4, at(4))]), START);
    expect(reading.runs.map(({ read: one }) => ('why' in one ? one.why : 'ok'))).toStrictEqual(['ok', 'ok', 'category', 'ok']);
  });
});

describe('待つ長さ', () => {
  afterEach(() => vi.restoreAllMocks());

  test('何回読みに行っても、合わせて、決めた長さまで。過ぎたら、`unreachable`', async () => {
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    // 前に見た走りが、たくさん消えた：戻りながら、何回か読みに行く。3回めの答えが、来ない。
    let turn = 0;
    const slow = fakeSrc(runs(60), () => ((turn += 1) === 3 ? new Promise<never>((_, reject) => late.signal.addEventListener('abort', () => reject(late.signal.reason as Error))) : null));
    const from: SrcPlace = { seenUntil: at(5), position: 60 };
    const reading = readNext(slow.get, from, NOW);
    await vi.waitFor(() => expect(turn).toBe(3));
    late.abort(new DOMException('late', 'TimeoutError'));
    expect(await reading).toBe('unreachable');
    expect(slow.asked.map(({ init }) => init?.signal)).toStrictEqual([late.signal, late.signal, late.signal]);
    expect(timeout.mock.calls).toStrictEqual([[SRC_WAIT_MS]]);
  });

  test('番号を指して読むときも、同じ長さまで', async () => {
    const late = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(late.signal);
    const site = fakeSrc(runs(1));
    await readRunBy(site.get, 'r0000001');
    expect(site.asked[0]?.init?.signal).toBe(late.signal);
    expect(timeout.mock.calls).toStrictEqual([[SRC_WAIT_MS]]);
  });
});

describe('番号を指して読む（readRunBy）', () => {
  const site = fakeSrc([...runs(2), { ...runLike(3, at(3)), status: { status: 'rejected', examiner: 'x', 'verify-date': '' } }, { ...runLike(4, at(4)), game: 'other000' }]);
  test('一覧で読んだのと、同じもの。無い・確かめられていない・ほかのゲームなら、`gone`', async () => {
    expect(await readRunBy(site.get, 'r0000002')).toStrictEqual((await read(site, START).catch(() => null))?.runs[1] ?? (await read(fakeSrc(runs(2)), START)).runs[1]);
    expect(site.asked.some(({ url }) => url === `${SRC_RUNS_URL}/r0000002?embed=players`)).toBe(true);
    for (const id of ['r0000003', 'r0000004', 'r0000009']) expect(await readRunBy(site.get, id), id).toBe('gone');
  });

  test('違う走りが返ったら、`broken`。読めなければ、その訳', async () => {
    expect(await readRunBy(fakeSrc([], () => new Response(JSON.stringify({ data: runLike(2, at(2)) }))).get, 'r0000001')).toBe('broken');
    expect(await readRunBy(fakeSrc([], () => new Response('[]')).get, 'r0000001')).toBe('broken');
    expect(await readRunBy(fakeSrc([], () => new Response('', { status: 429 })).get, 'r0000001')).toBe('busy');
    expect(await readRunBy(fakeSrc([], () => new Response('', { status: 500 })).get, 'r0000001')).toBe('unreachable');
  });
});
