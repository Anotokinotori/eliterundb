import { describe, expect, it } from 'vitest';
import { type Look, type Place, readLook, type Thing, Work, type WorkStage } from './work.ts';

/** 台のかわり：言われたことを書き留めて、見ている所だけを持つ。 */
class FakeStage {
  said: unknown[] = [];
  now: Look | null;
  rests = new Set<() => void>();
  constructor(now: Look | null = null) {
    this.now = now;
  }
  look = () => this.now && { ...this.now, box: [this.now.x - 100, this.now.y - 100, this.now.x + 100, this.now.y + 100] };
  shown = () => ({ map: this.now?.map ?? null });
  show = (map: string, at: { spot?: { x: number; y: number }; fit?: number[]; zoom: number }) => {
    this.said.push(['show', map, at.fit ?? [at.spot?.x, at.spot?.y], at.zoom]);
    const [x, y] = at.spot ? [at.spot.x, at.spot.y] : [((at.fit?.[0] ?? 0) + (at.fit?.[2] ?? 0)) / 2, ((at.fit?.[1] ?? 0) + (at.fit?.[3] ?? 0)) / 2];
    this.now = { map, x, y, zoom: at.zoom, floor: null };
  };
  whole = () => void this.said.push(['whole']);
  pick = (floor: string | null) => {
    this.said.push(['pick', floor]);
    if (this.now) this.now = { ...this.now, floor };
  };
  onRest = (heard: () => void) => {
    this.rests.add(heard);
    return () => void this.rests.delete(heard);
  };
  /** 利用者が動かして、止まった。 */
  move(x: number, y: number) {
    this.now = { ...(this.now as Look), x, y };
    for (const heard of this.rests) heard();
  }
  as = () => this as unknown as WorkStage;
}
class FakeMemory {
  all = new Map<string, unknown>();
  keep = (key: string, name: string, value: unknown) => void this.all.set(`${key} ${name}`, JSON.parse(JSON.stringify(value)));
  kept = (key: string, name: string) => this.all.get(`${key} ${name}`) ?? null;
  leaves = new Set<() => void>();
  onLeave = (write: () => void) => {
    this.leaves.add(write);
    return () => void this.leaves.delete(write);
  };
}
/** 選びは、数1つ。見せる所は、その数の 1000 倍。0 は、全体（見せる所も、広い）。 */
const thing = (id: string, version = '1', most = 9): Thing<number> => ({
  id,
  version,
  start: 0,
  read: (kept) => (typeof kept === 'number' && kept <= most ? kept : undefined),
  placeOf: (pick): Place => ({ map: 'm', box: pick === 0 ? [0, 0, 5000, 5000] : [pick * 1000, 0, pick * 1000, 0] }),
});
/** 選びの無い物（一覧など）。 */
const LIST: Thing<null> = { id: 'list', version: '', start: null, read: () => null, placeOf: () => null };
const setUp = (stage = new FakeStage()) => {
  const memory = new FakeMemory();
  const work = new Work('w', memory);
  const leave = work.join(stage.as());
  return { memory, work, stage, leave };
};
const pickOf = (work: Work) => [work.shown().id, work.shown().pick, work.shown().by];

describe('作業の場所の中心', () => {
  it('はじめて出す物は、全体を見せる。選んだら寄る。見えていれば、動かさない', () => {
    const { work, stage } = setUp();
    work.open('k1', thing('a'));
    expect([pickOf(work), stage.said]).toEqual([['a', 0, 'start'], [['show', 'm', [0, 0, 5000, 5000], -1]]]);
    stage.said = [];
    work.choose(3, 'panel');
    expect([pickOf(work), stage.said]).toEqual([['a', 3, 'panel'], [['show', 'm', [3000, 0, 3000, 0], -1]]]);
    stage.said = [];
    work.choose(3, 'panel');
    work.choose(7, 'map'); // 地図で選んだ所は、見えている
    expect([pickOf(work), stage.said]).toEqual([['a', 7, 'map'], []]);
  });

  it('端に近すぎる所は、見えていないとみる。寄り方は、いまのまま', () => {
    const { work, stage } = setUp(new FakeStage({ map: 'm', x: 1090, y: 0, zoom: 0.5, floor: null }));
    work.open('k1', thing('a'));
    stage.now = { map: 'm', x: 1090, y: 0, zoom: 0.5, floor: null };
    stage.said = [];
    work.choose(1, 'panel');
    expect(stage.said).toEqual([['show', 'm', [1000, 0, 1000, 0], 0.5]]);
  });

  it('同じ物・同じ版なら、別の本文でも、選びも地図も、いまのまま。着いた1件に、いまの形を書き直す', () => {
    const { work, stage, memory } = setUp();
    work.open('k1', thing('a'));
    work.save();
    work.open('k2', thing('a'));
    work.choose(3, 'panel');
    stage.move(3050, 10);
    stage.said = [];
    work.open('k1', thing('a')); // 戻る
    work.save();
    expect([pickOf(work).slice(0, 2), stage.said]).toEqual([['a', 3], []]);
    expect(memory.kept('k1', 'work.w')).toMatchObject({ pick: 3, look: { x: 3050, y: 10 } });
  });

  it('物が違えば、選びも地図も、その1件の覚えから。離れるときに、出ていく1件へ書く', () => {
    const { work, stage } = setUp();
    work.open('k1', thing('a'));
    work.choose(3, 'panel');
    stage.now = { map: 'm', x: 3070, y: 5, zoom: -1, floor: 'b1' }; // 止まる知らせは、まだ
    work.open('k2', thing('b'));
    expect(pickOf(work)).toEqual(['b', 0, 'start']);
    stage.said = [];
    work.open('k1', thing('a'));
    expect([pickOf(work), stage.said]).toEqual([['a', 3, 'back'], [['show', 'm', [3070, 5], -1], ['pick', 'b1']]]);
  });

  it('戻った先の版が違うか、選びが合わなければ、どちらも戻さず、はじめから', () => {
    for (const next of [thing('a', '2'), thing('a', '1', 2)]) {
      const { work, stage } = setUp();
      work.open('k1', thing('a'));
      work.choose(3, 'panel');
      work.open('k2', thing('b'));
      stage.said = [];
      work.open('k1', next);
      expect([pickOf(work), stage.said]).toEqual([['a', 0, 'start'], [['show', 'm', [0, 0, 5000, 5000], -1]]]);
    }
  });

  it('覚えが、別の物のものなら、使わない（新しい1件には、前の1件の覚えが、写っていることがある）', () => {
    const { work, stage, memory } = setUp();
    memory.keep('k2', 'work.w', { id: 'a', version: '1', pick: 3, look: { map: 'm', x: 3010, y: 20, zoom: -1, floor: null } });
    work.open('k2', thing('b'));
    expect([pickOf(work), stage.said]).toEqual([['b', 0, 'start'], [['show', 'm', [0, 0, 5000, 5000], -1]]]);
  });

  it('見ているあいだに、版だけが替わったら、選びは、はじめから。地図は、動かさない', () => {
    const { work, stage } = setUp();
    work.open('k1', thing('a'));
    work.choose(3, 'panel');
    stage.said = [];
    work.open('k1', thing('a', '2'));
    expect([pickOf(work), stage.said]).toEqual([['a', 0, 'start'], []]);
  });

  it('直すのと一緒に選ぶと、新しい版でも、選びが残る。見せる所は、新しい中身で決める。地図で直したなら、動かさない', () => {
    const { work, stage } = setUp();
    const moved = (version: string, y: number): Thing<number> => ({ ...thing('a', version), placeOf: (pick) => ({ map: 'm', box: [pick * 1000, y, pick * 1000, y] }) });
    work.open('k1', thing('a'));
    work.choose(4, 'panel');
    stage.said = [];
    work.choose(4, 'map', moved('draft-1', 7000));
    expect([work.shown(), stage.said]).toEqual([{ id: 'a', version: 'draft-1', pick: 4, by: 'map' }, []]);
    work.renew(thing('a')); // 前の中身で描いた分が、あとから来ても
    work.choose(4, 'panel');
    work.open('k1', moved('draft-1', 7000));
    work.choose(5, 'panel', moved('draft-2', 9000));
    expect(stage.said).toEqual([['show', 'm', [4000, 7000, 4000, 7000], -1], ['show', 'm', [5000, 9000, 5000, 9000], -1]]);
  });

  it('地図があとから来たら、そのとき見せるはずの所から。来なくても、選べて、覚える', () => {
    const memory = new FakeMemory();
    const work = new Work('w', memory);
    work.open('k1', thing('a'));
    work.choose(3, 'panel');
    expect(memory.kept('k1', 'work.w')).toMatchObject({ id: 'a', pick: 3, look: null });
    const stage = new FakeStage();
    const leave = work.join(stage.as());
    expect(stage.said).toEqual([['show', 'm', [3000, 0, 3000, 0], -1]]);
    stage.move(3010, 20);
    leave();
    const again = new FakeStage();
    work.join(again.as());
    expect(again.said[0]).toEqual(['show', 'm', [3010, 20], -1]);
  });

  it('戻った先の見ていた所は、地図が来るまで、覚えから消えない', () => {
    const memory = new FakeMemory();
    const look = { map: 'm', x: 1, y: 2, zoom: 0, floor: null };
    memory.keep('k1', 'work.w', { id: 'a', version: '1', pick: 2, look });
    const work = new Work('w', memory);
    work.open('k1', thing('a'));
    work.save();
    expect([pickOf(work), memory.kept('k1', 'work.w')]).toEqual([['a', 2, 'back'], { id: 'a', version: '1', pick: 2, look }]);
  });

  it('動いている途中で、離れても（外す・ページを離れる）、着く先を覚える', () => {
    const { work, stage, memory } = setUp();
    work.open('k1', thing('a'));
    const goes = (x: number) => void (stage.now = { map: 'm', x, y: 5, zoom: -1, floor: null }); // 止まる知らせは、まだ
    goes(3010);
    for (const write of memory.leaves) write();
    expect(memory.kept('k1', 'work.w')).toMatchObject({ look: { x: 3010, y: 5 } });
    goes(3020);
    work.join(stage.as())(); // 載せ直して、外す
    expect(memory.kept('k1', 'work.w')).toMatchObject({ look: { x: 3020, y: 5 } });
  });

  it('地図のデータが、まだ届いていないあいだに離れても、見ていた所を、忘れない', () => {
    const memory = new FakeMemory();
    const look = { map: 'm', x: 1, y: 2, zoom: 0, floor: null };
    memory.keep('k1', 'work.w', { id: 'a', version: '1', pick: 2, look });
    const work = new Work('w', memory);
    const stage = new FakeStage();
    stage.show = () => {}; // 一覧が、まだ無い
    const leave = work.join(stage.as());
    work.open('k1', thing('a'));
    work.save();
    leave();
    expect(memory.kept('k1', 'work.w')).toEqual({ id: 'a', version: '1', pick: 2, look });
    const later = new FakeStage();
    work.join(later.as());
    expect(later.said[0]).toEqual(['show', 'm', [1, 2], 0]);
  });

  it('地図のデータが、あとから届いて、動かしたあとで、地図が止まったら、さいごに見ていた所を、忘れない（はじめに見せるはずだった所も、書かない）', () => {
    const { work, stage, memory } = setUp();
    const look = { map: 'm', x: 1, y: 2, zoom: 0, floor: null };
    const kept = () => (memory.kept('k1', 'work.w') as { look: unknown }).look;
    memory.keep('k1', 'work.w', { id: 'a', version: '1', pick: 2, look });
    stage.show = () => {}; // 一覧が、まだ無い
    work.open('k1', thing('a'));
    stage.now = look; // 届いた
    stage.move(7, 8);
    expect(kept()).toEqual({ ...look, x: 7, y: 8 });
    stage.now = null; // 止まった
    for (const write of memory.leaves) write();
    expect(kept()).toEqual({ ...look, x: 7, y: 8 });
    // 止まっているあいだに、別の物へ移ったら、その物の所から。戻ると、見ていた所。
    work.open('k2', thing('b'));
    work.save();
    expect(memory.kept('k2', 'work.w')).toMatchObject({ id: 'b', look: null });
    work.open('k1', thing('a'));
    work.save();
    expect(kept()).toEqual({ ...look, x: 7, y: 8 });
  });

  it('地図が止まっているあいだに、載せ直しても、見ていた所から', () => {
    const memory = new FakeMemory();
    const work = new Work('w', memory);
    const stage = new FakeStage();
    const leave = work.join(stage.as());
    work.open('k1', thing('a'));
    stage.move(7, 8);
    stage.now = null;
    leave();
    const later = new FakeStage();
    work.join(later.as());
    expect(later.said[0]).toEqual(['show', 'm', [7, 8], -1]);
  });

  it('地図が止まっているあいだに、別の物へ移ってから載せ直すと、その物の所から（前の物で見ていた所に、しない）', () => {
    const { work, stage, leave } = setUp();
    stage.now = { map: 'm', x: 1, y: 2, zoom: 0, floor: null };
    work.open('k1', thing('a'));
    stage.move(7, 8);
    stage.now = null; // 止まった。見せることも、できない
    stage.show = () => {};
    work.open('k2', { ...thing('b'), start: 3 });
    leave();
    const later = new FakeStage();
    work.join(later.as());
    expect(later.said).toEqual([['show', 'm', [3000, 0, 3000, 0], -1]]);
  });

  it('見せる所の無い物では、地図は、いまのまま。まだ何も見せていなければ、全体', () => {
    const { work, stage } = setUp();
    work.open('k1', LIST);
    expect(stage.said).toEqual([['whole']]);
    work.open('k2', thing('a'));
    stage.said = [];
    work.open('k3', LIST);
    expect(stage.said).toEqual([]);
  });

  it('選びの無い物（一覧など）でも、戻ると・開き直すと、見ていた所へ', () => {
    const { work, stage, memory } = setUp(new FakeStage({ map: 'm', x: 0, y: 0, zoom: -2, floor: null }));
    work.open('k1', LIST);
    stage.move(400, 30);
    work.open('k2', thing('a'));
    stage.said = [];
    work.open('k1', LIST);
    const back = [['show', 'm', [400, 30], -2], ['pick', null]];
    expect([pickOf(work), stage.said]).toEqual([['list', null, 'back'], back]);
    const again = new Work('w', memory);
    again.open('k1', LIST);
    const fresh = new FakeStage();
    again.join(fresh.as());
    expect(fresh.said).toEqual(back);
  });

  it('選びが null のこともある物：覚えの null は、選びの1つ。形が合わないのとは、別', () => {
    const one = (id: string): Thing<string | null> => ({ id, version: '1', start: 'はじめ', read: (kept) => (kept === null || typeof kept === 'string' ? kept : undefined), placeOf: () => null });
    const { work, memory } = setUp();
    work.open('k1', one('a'));
    work.choose(null, 'panel');
    work.open('k2', one('b'));
    work.open('k1', one('a'));
    expect(pickOf(work)).toEqual(['a', null, 'back']);
    memory.keep('k3', 'work.w', { id: 'b', version: '1', pick: 3, look: null });
    work.open('k3', one('b'));
    expect(pickOf(work)).toEqual(['b', 'はじめ', 'start']);
  });

  it('次の中身が届くのを待つあいだに動かした地図は、前の1件に書かない。届いたら、その物の所から', () => {
    const { work, stage, memory } = setUp();
    work.open('k1', thing('a'));
    work.choose(3, 'panel');
    stage.move(3010, 20);
    work.wait('k2');
    stage.move(9000, 9000);
    work.save();
    expect([memory.kept('k1', 'work.w'), memory.kept('k2', 'work.w')]).toMatchObject([{ id: 'a', pick: 3, look: { x: 3010, y: 20 } }, null]);
    stage.said = [];
    work.open('k2', thing('b'));
    work.save();
    expect([pickOf(work), stage.said]).toEqual([['b', 0, 'start'], [['show', 'm', [0, 0, 5000, 5000], -1]]]);
    expect(memory.kept('k2', 'work.w')).toMatchObject({ id: 'b' });
    stage.said = [];
    work.open('k1', thing('a'));
    expect([pickOf(work), stage.said[0]]).toEqual([['a', 3, 'back'], ['show', 'm', [3010, 20], -1]]);
  });

  it('待っているあいだに、同じ物が届いたか、同じ1件のまま、中身だけが無くなったら、いまのまま', () => {
    const { work, stage, memory } = setUp();
    work.open('k1', thing('a'));
    work.choose(3, 'panel');
    work.wait('k1');
    stage.move(3010, 20);
    expect(memory.kept('k1', 'work.w')).toMatchObject({ look: { x: 3010 } });
    work.wait('k2');
    stage.said = [];
    work.open('k2', thing('a'));
    work.save();
    expect([pickOf(work).slice(0, 2), stage.said]).toEqual([['a', 3], []]);
    expect(memory.kept('k2', 'work.w')).toMatchObject({ pick: 3, look: { x: 3010 } });
  });

  it('名前が違えば、覚えも別。形の違う覚えは、使わない', () => {
    const memory = new FakeMemory();
    const [one, two] = [new Work('one', memory), new Work('two', memory)];
    for (const work of [one, two]) work.open('k1', thing('a'));
    one.choose(1, 'panel');
    two.choose(2, 'panel');
    expect([memory.kept('k1', 'work.one'), memory.kept('k1', 'work.two')]).toMatchObject([{ pick: 1 }, { pick: 2 }]);
    for (const wrong of [null, 'x', {}, { map: 'm', x: 1, y: 2, zoom: null, floor: null }, { map: 'm', x: 1, y: 2, zoom: 1, floor: 3 }, { map: 1, x: 1, y: 2, zoom: 1, floor: null }]) expect(readLook(wrong)).toBeNull();
  });
});
