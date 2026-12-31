import { ENTRANCE_MODES, type EntranceMode } from '@eliterundb/api-contract';
import { PAGE_KEYS } from '@eliterundb/domain';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createApiClient } from '../api/client.ts';
import { type Door, doorOf, Entrance, freeToRead, isChief, isDesk, takeKey } from './entrance.ts';
import { STILL_HERE } from './login.ts';
import type { Session } from './status.ts';

const IN = (more: object = {}): Session => ({ state: 'in', id: 'a1', admitted: true, suspended: false, withdrawing: null, name: null, named: true, admin: false, ...more });
const OUT: Session = { state: 'out' };
const ASKING: Session = { state: 'asking' };
const UNKNOWN: Session = { state: 'unknown' };
const KEY = 'aaaabbbbccccddddeeeeffff';

/** 覚えの、作り物。 */
const memoryOf = (kept: Record<string, string> = {}) => ({
  kept,
  get: (name: string) => kept[name] ?? null,
  set: (name: string, value: string | null) => {
    if (value === null) delete kept[name];
    else kept[name] = value;
  },
});
afterEach(() => void vi.useRealTimers());

const tabOf = (kept: Record<string, string> = {}) => ({ kept, getItem: (name: string) => kept[name] ?? null, setItem: (name: string, value: string) => void (kept[name] = value), removeItem: (name: string) => { delete kept[name]; } });

test('管理者の画面は、管理者だけに。入室・名前・停止は、見ない', () => {
  expect(PAGE_KEYS.filter(isDesk)).toEqual(['adminQueue', 'adminReports', 'adminRecords', 'adminOps']);
  expect([isDesk(null), PAGE_KEYS.some((page) => isDesk(page) && freeToRead(page))]).toEqual([false, false]);
  const yes: Session[] = [IN({ admin: true }), IN({ admin: true, admitted: false, named: false }), IN({ admin: true, suspended: true })];
  expect([...yes, IN(), OUT, ASKING, UNKNOWN].map(isChief)).toEqual([true, true, true, false, false, false, false]);
});

describe('どこにいるか', () => {
  const door = (session: Session, more: { mode?: EntranceMode; before?: 'in' | 'was' | 'left' | null; back?: boolean; later?: boolean } = {}) => doorOf({ mode: 'approval', before: null, ...more, session });

  test.each<[string, Session, Door, Door]>([
    // [何か, ログインの今, 関所があるとき, 関所が無いとき]
    ['ログインしていない', OUT, 'out', 'inside'],
    ['自分でログアウトした', { state: 'out', left: true }, 'out', 'inside'],
    ['確認を待っている', IN({ admitted: false, named: false }), 'waiting', 'naming'],
    ['許可を取り消された（名前はある）', IN({ admitted: false }), 'waiting', 'inside'],
    ['許可が出て、名前がまだ', IN({ named: false }), 'naming', 'naming'],
    ['名前もある', IN(), 'inside', 'inside'],
    ['利用を止められている', IN({ suspended: true, named: false }), 'suspended', 'inside'],
    ['退会の予約がある', IN({ withdrawing: { dueAt: 1 }, suspended: true, admitted: false }), 'withdrawing', 'inside'],
  ])('%s', (_, session, gated, open) => {
    expect([door(session), door(session, { mode: 'token' }), door(session, { mode: 'open' })]).toEqual([gated, gated, open]);
    // 前に入れたことの覚えは、答えが届いたあとは、使わない。
    for (const before of ['in', 'was', 'left'] as const) expect(door(session, { before })).toBe(gated);
  });

  test('答えを待つあいだと、届かないとき：前に入れた人だけ、中を使える', () => {
    const table = ([null, 'in', 'was', 'left'] as const).map((before) => [door(ASKING, { before }), door(UNKNOWN, { before })]);
    expect(table).toEqual([
      ['asking', 'unreached'],
      ['soon', 'inside'],
      ['asking', 'inside'],
      ['asking', 'unreached'],
    ]);
    expect([door(ASKING, { mode: 'open' }), door(UNKNOWN, { mode: 'open' })]).toEqual(['inside', 'inside']);
    // 関所の無い形でも、ログインから戻ったところでは、名前決めが出るかを、待つ。
    expect(door(ASKING, { mode: 'open', back: true })).toBe('asking');
  });

  test('名前を、あとで決めることにした', () => {
    expect(door(IN({ named: false }), { later: true })).toBe('inside');
    expect(door(IN({ named: false, admitted: false }), { later: true })).toBe('waiting');
  });

  test('入室の前でも読める画面は、決まった4つだけ', () => {
    expect(PAGE_KEYS.filter(freeToRead)).toEqual(['terms', 'privacy', 'credits', 'about']);
    expect(freeToRead(null)).toBe(false);
  });
});

describe('鍵を、住所と覚えから取り出す', () => {
  test.each([
    [`/enter#${KEY}`, '/enter', KEY],
    [`/enter/#${KEY}`, '/enter/', KEY],
    [`/enter?login=cancelled#${KEY}`, '/enter?login=cancelled', KEY],
    [`/enter# ${KEY} `, '/enter', KEY],
    [`/Enter#${KEY}`, '/Enter', KEY],
    [`//enter#${KEY}`, '//enter', KEY],
    [`/%65nter?a#${KEY}`, '/%65nter?a', KEY],
    ['/enter#', '/enter', null],
    ['/enter', '/enter', null],
    [`/#${KEY}`, `/#${KEY}`, null],
    [`/terms#${KEY}`, `/terms#${KEY}`, null],
    ['/entering#x', '/entering#x', null],
  ])('%s', (href, rest, key) => {
    expect(takeKey(href, null)).toEqual({ href: rest, key, tried: false });
  });

  test('Discord へ出かけるあいだだけ、タブの覚えに置く。戻ったら、読んですぐ消す', () => {
    const { entrance, tab } = setUp();
    entrance.lend(KEY);
    expect(Object.values(tab.kept)).toEqual([KEY]);
    expect(takeKey('/?login=cancelled', tab)).toEqual({ href: '/?login=cancelled', key: KEY, tried: true });
    expect([tab.kept, takeKey('/', tab).key]).toEqual([{}, null]);
    // 新しいリンクを開いたら、そちらを使い、前の物は消す。
    entrance.lend(KEY);
    expect([takeKey('/enter#new', tab), tab.kept]).toEqual([{ href: '/enter', key: 'new', tried: false }, {}]);
  });
  test('出かけ始めても、ページが残っていれば、預けた鍵を消す', () => {
    vi.useFakeTimers();
    const { entrance, tab, become } = setUp({ session: OUT });
    const lent = () => Object.values(tab.kept);
    entrance.lend(KEY);
    vi.advanceTimersByTime(STILL_HERE - 1);
    expect(lent()).toEqual([KEY]);
    entrance.lend('second'); // もう一度、出かける。前の回の時計では、消さない
    vi.advanceTimersByTime(STILL_HERE - 1);
    expect(lent()).toEqual(['second']);
    vi.advanceTimersByTime(1);
    expect(lent()).toEqual([]);
    // 出かけたページが、そのまま生き返った。ほかのタブで、ログインできた。
    for (const done of [entrance.settle, () => become(IN({ admitted: false }))]) {
      entrance.lend(KEY);
      done();
      expect(lent()).toEqual([]);
    }
  });
  test('覚えが使えなくても、落ちない', () => {
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } };
    const { entrance } = setUp({ tab: broken });
    entrance.lend(KEY);
    entrance.settle();
    expect(takeKey('/enter', broken)).toEqual({ href: '/enter', key: null, tried: false });
  });
});

type Answer = { status: number; body: unknown; retry?: number } | null;
function setUp({ mode = 'approval' as EntranceMode, kept = {}, session = ASKING as Session, result = null as 'signed-in' | null, tab = tabOf() as Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> & { kept?: Record<string, string> } } = {}) {
  const heard = new Set<() => void>();
  let now = session;
  const status = { shown: () => ({ session: now }) as never, subscribe: (one: () => void) => (heard.add(one), () => void heard.delete(one)) };
  const sent: unknown[] = [];
  const next: { answer: Answer; held: Promise<void> | null } = { answer: { status: 200, body: { opens: true } }, held: null };
  const client = createApiClient({
    baseUrl: 'https://site.test',
    fetch: async (_, init) => {
      sent.push(JSON.parse(init?.body as string));
      const { answer, held } = next;
      await held;
      if (!answer) throw new TypeError('届かない');
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json', ...(answer.retry !== undefined && { 'retry-after': String(answer.retry) }) } });
    },
  });
  const memory = memoryOf(kept);
  const entrance = new Entrance({ mode, status, client, memory, tab, result });
  return { entrance, memory, tab: { kept: {}, ...tab }, sent, next, become: (one: Session) => { now = one; for (const tell of heard) tell(); }, door: () => entrance.shown().door };
}

describe('前に入れたことの覚え', () => {
  test('入れたら覚え、ログインが切れても、つながらないときは使える。自分でログアウトしたら、使えない', () => {
    const { memory, become, door, entrance } = setUp();
    expect([door(), entrance.ready()]).toEqual(['asking', false]);
    become(IN());
    expect([door(), entrance.ready(), memory.kept]).toEqual(['inside', true, { 'erd:inside': 'in' }]);
    become(OUT);
    expect([door(), entrance.ready(), entrance.shown().known, memory.kept]).toEqual(['out', false, true, { 'erd:inside': 'was' }]);
    become(IN());
    become({ state: 'out', left: true });
    expect([entrance.shown().known, memory.kept]).toEqual([true, { 'erd:inside': 'left' }]);
    become(OUT);
    expect(memory.kept, 'ほかの答えで、戻さない').toEqual({ 'erd:inside': 'left' });
  });
  test('ほかのタブでログアウトした：このタブの答えで、「切れた」に書き直さない', () => {
    const { memory, become } = setUp({ session: IN() });
    become(IN());
    memory.kept['erd:inside'] = 'left';
    become(OUT);
    expect(memory.kept).toEqual({ 'erd:inside': 'left' });
    become(IN());
    become({ state: 'out', elsewhere: true });
    expect(memory.kept, 'そのタブの書いた覚えが、まだ見えない').toEqual({ 'erd:inside': 'left' });
  });
  test('許可を取り消された・止められた・退会を予約した・名前がまだ：覚えを消す', () => {
    for (const session of [IN({ admitted: false }), IN({ suspended: true }), IN({ withdrawing: { dueAt: 1 } }), IN({ named: false })]) {
      const { memory, become, entrance } = setUp({ kept: { 'erd:inside': 'in' } });
      become(session);
      expect([memory.kept, entrance.shown().known]).toEqual([{}, false]);
    }
  });
  test('入ったことの無い人が、ログインしていないだけでは、何も覚えない。知らない値は、無いのと同じ。関所の無い形では、書かない', () => {
    const fresh = setUp({ kept: { 'erd:inside': 'yes' }, session: UNKNOWN });
    expect(fresh.door()).toBe('unreached');
    fresh.become(OUT);
    expect(fresh.entrance.shown().known).toBe(false);
    const open = setUp({ mode: 'open' });
    open.become(IN());
    expect(open.memory.kept).toEqual({});
  });
});

describe('入口の鍵', () => {
  test('確かめた答え', async () => {
    const { entrance, next, sent } = setUp({ session: OUT });
    const at = () => entrance.shown().key;
    await entrance.check(` ${KEY} `, true);
    expect([sent, at()]).toEqual([[{ key: KEY }], { text: KEY, at: 'open' }]);
    const answers: [Answer, string][] = [
      [{ status: 200, body: { opens: false } }, 'wrong'],
      [{ status: 400, body: { error: 'bad-request' } }, 'wrong'],
      [{ status: 503, body: { error: 'feature-stopped' } }, 'stopped'],
      [{ status: 503, body: { error: 'maintenance' } }, 'open'],
      [{ status: 429, body: {}, retry: 10 }, 'busy'],
      [null, 'far'],
    ];
    for (const [answer, want] of answers) {
      next.answer = answer;
      await entrance.check();
      expect(at(), JSON.stringify(answer)).toEqual({ text: KEY, at: want });
    }
    entrance.type('  ');
    await entrance.check();
    expect([sent.length, at().at]).toEqual([7, 'none']);
  });

  test('確かめているあいだに、書き替えた・ログインした：前の答えを、使わない', async () => {
    const { entrance, next, become } = setUp({ session: OUT });
    let go = () => {};
    next.held = new Promise((done) => (go = done));
    const first = entrance.check(KEY);
    entrance.type('別の字');
    go();
    await first;
    expect(entrance.shown().key).toEqual({ text: '別の字', at: 'none' });

    next.held = new Promise((done) => (go = done));
    const second = entrance.check(KEY);
    become(IN({ admitted: false }));
    go();
    await second;
    expect(entrance.shown()).toMatchObject({ door: 'waiting', key: { text: '', at: 'none' } });
  });

  test('確かめている途中で、別の鍵のリンクを開いた：新しいほうを送り、前の鍵の答えを、使わない。もう合わないと分かったあとも', async () => {
    const { entrance, next, sent } = setUp({ session: OUT });
    let go = () => {};
    next.held = new Promise((done) => (go = done));
    const first = entrance.check('前の鍵', true);
    Object.assign(next, { held: null, answer: { status: 200, body: { opens: false } } });
    await entrance.check(KEY, true);
    expect([sent, entrance.shown().key]).toEqual([[{ key: '前の鍵' }, { key: KEY }], { text: KEY, at: 'wrong' }]);
    go();
    await first;
    expect(entrance.shown().key).toEqual({ text: KEY, at: 'wrong' });

    Object.assign(next, { held: new Promise<void>((done) => (go = done)), answer: { status: 200, body: { opens: true } } });
    const last = entrance.check(KEY);
    entrance.refuse();
    go();
    await last;
    expect(entrance.shown().key).toEqual({ text: KEY, at: 'wrong' });
  });

  test('答えが来ないまま止まったら、届かなかったと言う。もう一度で、新しく送る。遅れて来た答えも、使う', async () => {
    vi.useFakeTimers();
    try {
      const { entrance, next, sent } = setUp({ session: OUT });
      const at = () => entrance.shown().key;
      let go = () => {};
      next.held = new Promise((done) => (go = done));
      void entrance.check(KEY, true);
      await vi.advanceTimersByTimeAsync(4_999);
      expect(at()).toEqual({ text: KEY, at: 'asking', linked: true });
      await vi.advanceTimersByTimeAsync(1);
      expect(at()).toEqual({ text: KEY, at: 'far' });
      const again = entrance.check();
      expect([sent.length, at()]).toEqual([2, { text: KEY, at: 'asking' }]);
      go();
      await again;
      expect(at()).toEqual({ text: KEY, at: 'open' });

      next.held = new Promise((done) => (go = done));
      void entrance.check(KEY);
      await vi.advanceTimersByTimeAsync(5_000);
      entrance.type('別の字');
      go();
      await vi.advanceTimersByTimeAsync(0);
      expect(at(), '書き替えたら、前の字の答えは、使わない').toEqual({ text: '別の字', at: 'none' });
    } finally {
      vi.useRealTimers();
    }
  });

  test('戻る・もう合わない・鍵なしで断られた。ログインしたら、忘れる', () => {
    const { entrance, become } = setUp({ session: OUT });
    entrance.retake(KEY, false);
    expect(entrance.shown().key).toEqual({ text: KEY, at: 'open' });
    entrance.back();
    expect(entrance.shown().key).toEqual({ text: KEY, at: 'none' });
    entrance.refuse();
    expect(entrance.shown().key).toEqual({ text: KEY, at: 'wrong' });
    entrance.retake(KEY, true);
    entrance.needKey();
    expect(entrance.shown()).toMatchObject({ key: { at: 'wrong' }, keyNeeded: true });
    become(IN({ admitted: false }));
    expect(entrance.shown()).toMatchObject({ key: { text: '', at: 'none' }, keyNeeded: false });
  });
});

describe('名前の書きかけ', () => {
  const draft = { ja: 'かなで', romaji: 'Kanade' };
  test('ログインが切れても残り、別の人には見せない', () => {
    const { entrance, become } = setUp();
    become(IN({ named: false }));
    entrance.write(draft);
    become(OUT);
    become(IN({ named: false }));
    expect(entrance.shown().draft).toEqual(draft);
    become(IN({ id: 'a2', named: false }));
    expect(entrance.shown().draft).toEqual({ ja: '', romaji: '' });
  });
  test('あとで決める：中に入れて、覚えは残さない（次に開いたときに、また聞く）。別の人には、効かない', () => {
    const { entrance, become, door, memory } = setUp();
    become(IN({ named: false }));
    entrance.pass();
    expect([door(), memory.kept]).toEqual(['inside', {}]);
    become(IN({ id: 'a2', named: false }));
    expect(door()).toBe('naming');
  });
});

test('関所の形は、3つとも見ている', () => expect(ENTRANCE_MODES).toEqual(['approval', 'token', 'open']));
