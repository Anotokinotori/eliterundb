import { describe, expect, test, vi } from 'vitest';
import { type FirstTable, Firsts, loggedIn } from './firsts.ts';
import type { Session, Status } from './status.ts';

const OUT: Session = { state: 'out' };
const IN: Session = { state: 'in', id: 'a1', admitted: true, suspended: false, withdrawing: false };
const TABLE: FirstTable = {
  login: { mark: 'open.login', usable: ({ features }) => !features.includes('login') },
  characters: { mark: 'open.characters', says: 'キャラの文' },
  bag: { mark: 'open.bag' },
  account: { mark: 'open.account', says: 'アカウントの文', usable: loggedIn },
};

function setUp({ session = OUT, marks, linked = true, table = TABLE }: { session?: Session; marks?: string[]; linked?: boolean; table?: FirstTable } = {}) {
  let status = { session, halted: null, features: [], busy: false, storage: null } as unknown as Status;
  const heard = new Set<() => void>();
  const firsts = new Firsts(table, { shown: () => status, subscribe: (one) => (heard.add(one), () => void heard.delete(one)) });
  const keep = vi.fn(async (_mark: string) => {});
  const told = vi.fn();
  firsts.subscribe(told);
  if (linked) firsts.connect(keep);
  if (marks) firsts.heard({ marks });
  return {
    firsts,
    keep,
    told,
    set: (next: Partial<Status>) => {
      status = { ...status, ...next };
      for (const one of heard) one();
    },
    fresh: () => [...firsts.shown().fresh].sort(),
    says: () => firsts.shown().note?.says ?? null,
    kept: () => keep.mock.calls.map(([mark]) => mark),
  };
}

describe('印', () => {
  test('入っていなければ、ログインの入口だけ。入れば、使える入口の全部', () => {
    const { fresh, set, kept } = setUp({ marks: [] });
    expect(fresh()).toEqual(['login']);
    set({ session: IN });
    expect(fresh()).toEqual(['account', 'bag', 'characters']);
    expect(kept()).toEqual(['open.login']);
    set({ session: OUT });
    expect(fresh()).toEqual([]); // 1度入ったら、ログインの入口には、もう付けない
  });

  test.each([
    ['聞いている途中', { state: 'asking' }],
    ['届かなかった', { state: 'unknown' }],
    ['まだ許可されていない', { ...IN, admitted: false }],
    ['利用を止められている', { ...IN, suspended: true }],
  ] as [string, Session][])('%s：どこにも付けない', (_, session) => {
    expect(setUp({ session, marks: [] }).fresh()).toEqual([]);
  });

  test('まだ使えない機能・使えなくなった保存・読めない印：付けない', () => {
    const one = setUp({ marks: [] });
    one.set({ features: ['login'] });
    expect(one.fresh()).toEqual([]);
    one.set({ features: [] });
    expect(one.fresh()).toEqual(['login']);
    one.set({ storage: 'closed' });
    expect(one.fresh()).toEqual([]);
    expect(setUp().fresh()).toEqual([]);
  });

  test('ほかの端末・ほかのタブで開いた分は、届いたら消える', () => {
    const { firsts, fresh } = setUp({ session: IN, marks: ['open.login'] });
    firsts.heard({ marks: ['open.bag', 'open.login'] });
    expect(fresh()).toEqual(['account', 'characters']);
  });

  test('変わらなければ、知らせない', () => {
    const { firsts, told, set } = setUp({ marks: [] });
    const before = firsts.shown();
    told.mockClear();
    firsts.heard({ marks: ['run.saved'] });
    set({ busy: true });
    expect(told).not.toHaveBeenCalled();
    expect(firsts.shown()).toBe(before);
  });

  test('数が同じでも、替わった物が違えば、知らせる', () => {
    const { fresh, told, set } = setUp({ marks: [], table: { login: { mark: 'open.login' }, bag: { mark: 'open.bag' } } });
    told.mockClear();
    set({ session: IN });
    expect([fresh(), told.mock.calls.length]).toEqual([['bag'], 1]);
  });
});

describe('初めて開いた画面', () => {
  test('印を1度だけ残し、文を出す。離れたら消え、2度めは出さない', () => {
    const { firsts, fresh, says, kept } = setUp({ session: IN, marks: ['open.login'] });
    firsts.arrive('characters');
    expect([fresh(), says(), kept()]).toEqual([['account', 'bag'], 'キャラの文', ['open.characters']]);
    firsts.arrive('characters'); // 選んだ物だけが替わった
    firsts.heard({ marks: ['open.characters', 'open.login'] }); // 自分の書いた印が、届いた
    expect(says()).toBe('キャラの文');
    firsts.arrive('bag');
    expect([says(), kept()]).toEqual([null, ['open.characters', 'open.bag']]);
    firsts.arrive('characters');
    expect(says()).toBe(null);
  });

  test('閉じたら、消える。同じ画面にいるあいだに印が届いても、また出ない', () => {
    const { firsts, says } = setUp({ marks: [] });
    firsts.arrive('characters');
    firsts.close();
    firsts.heard({ marks: ['open.characters'] });
    expect(says()).toBe(null);
  });

  test('前に開いたことがあれば、何も出さず、書かない', () => {
    const { firsts, says, kept } = setUp({ marks: ['open.characters'] });
    firsts.arrive('characters');
    expect([says(), kept()]).toEqual([null, []]);
  });

  test('印を読む前に着いたら、読めてから出す。読む前に離れても、開いたと数える', () => {
    const { firsts, says, kept } = setUp();
    firsts.arrive('bag');
    firsts.arrive('characters');
    expect([says(), kept()]).toEqual([null, []]);
    firsts.heard({ marks: [] });
    expect([says(), kept()]).toEqual(['キャラの文', ['open.bag', 'open.characters']]);
  });

  test('使えないあいだに開いても、数えない。そのまま使えるようになったら、数える', () => {
    const { firsts, says, kept, set } = setUp({ marks: ['open.login'] });
    firsts.arrive('account');
    expect([says(), kept()]).toEqual([null, []]);
    set({ session: IN });
    expect([says(), kept()]).toEqual(['アカウントの文', ['open.account']]);
  });

  test('使えないあいだに開いて、印を読む前に離れた画面も、数えない', () => {
    const { firsts, kept } = setUp();
    firsts.arrive('account');
    firsts.arrive('bag');
    firsts.heard({ marks: ['open.login'] });
    expect(kept()).toEqual(['open.bag']);
  });

  test('書けなくても、このタブでは、もう出さない。書く口が後から来たら、書く', async () => {
    const { firsts, fresh } = setUp({ session: IN, marks: ['open.login'], linked: false });
    firsts.arrive('bag');
    expect(fresh()).toEqual(['account', 'characters']);
    const wrote: string[] = [];
    firsts.connect((mark) => (wrote.push(mark), Promise.reject(new Error('書けない')))); // vi.fn は、誤りを、だまって受けてしまう
    await new Promise((done) => setTimeout(done)); // 受けていない誤りがあれば、ここで、試験が落ちる
    firsts.heard({ marks: ['open.login'] });
    expect([fresh(), wrote]).toEqual([['account', 'characters'], ['open.bag']]);
  });

  test('保存が使えなくなったら、吹き出しも消える', () => {
    const { firsts, says, set } = setUp({ marks: [] });
    firsts.arrive('characters');
    set({ storage: 'deleted' });
    expect(says()).toBe(null);
  });
});
