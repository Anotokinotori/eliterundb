import { DAY_MS, type EpochMs, type RecordConditions, recordContentSchema, recordIdSchema, runDateOf, runnerIdSchema } from '@eliterundb/domain';
import { describe, expect, test } from 'vitest';
import { EVERY, guestLike, LOW, LOW_VALUES, NPUI, NPUI_VALUES, runLike, userLike } from './fake-src.ts';
import { isReadable, type Readable, SRC_NAME_MAX, srcRunOf, type Unfit } from './src-rules.ts';

// speedrun.com の走りを、ここの記録の形に直す所（DK-0163）。番号と意味の表は、ここで、もう1度書く（本体の表を写さない）。

const AT = 1_790_000_000_000;
const readOf = async (more: Parameters<typeof runLike>[2] = {}, n = 1): Promise<Readable | Unfit> => {
  const run = await srcRunOf(runLike(n, AT, more));
  if (run === null) throw new Error('not a run');
  return run.read;
};
const good = async (more: Parameters<typeof runLike>[2] = {}, n = 1): Promise<Readable> => {
  const read = await readOf(more, n);
  if (!isReadable(read)) throw new Error(`${read.why} ${read.about ?? ''}`);
  return read;
};

const NONE: RecordConditions = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
const [NO, YES] = [false, true];
const PICKUPS = ['npui', 'pua', 'pui'] as const;
const VERSIONS = ['5.0 - 5.8', 'Luna I - III', 'Luna IV - VII', 'Luna VIII', '7.0 - 7.1', '7.2+'];

/** 区分ごとの、変数と値の番号。並びは：回収（NPuI・PuA・PuI）・地脈（なし・あり）・飯（なし・あり）・道具（禁止・使える）・版（古い順）。 */
type Row = { readonly id: string; readonly on: Partial<RecordConditions>; readonly low?: true; readonly pickup: string | readonly [string, ...string[]]; readonly leyline?: readonly string[]; readonly food?: readonly string[]; readonly tools?: readonly string[]; readonly version: readonly [string, ...string[]] };
const TABLE: Readonly<Record<string, Row>> = {
  'WL9 NPuI': { id: 'zd316jy2', on: {}, pickup: 'npui', leyline: ['gnx6xrjn', 'qvveo26q', 'le2mzykl'], version: ['ylqx1km8', '13957kx1', 'qyzoez41', '12vd84kq', 'lr39opwl', '12vkx3dq', 'qkewx34q'] },
  'WL9 PuA': { id: '9kvem8jd', on: {}, pickup: 'pua', leyline: ['2lge7g68', '1928yo8q', '12vxmy4q'], version: ['onvywpwn', 'qoxw985q', 'ln8m680l', '1pypg6k1', '1dk5xzgl', '1pyzd8v1', 'q7536or1'] },
  'WL9 PuI': { id: 'rkl1q5qd', on: {}, pickup: 'pui', leyline: ['wl3jk3w8', '1pydom81', 'qkem0ykq'], version: ['ylpk2rj8', '139epor1', '10vjevwl', 'qkejx6yq', 'q8kpw66q', 'qke3m7dq', '1gn036ol'] },
  'WL9 低凸': { id: 'w207wqvk', on: {}, low: true, pickup: ['jlzpz5xn', '1928ye8q', '12vxmj4q', '1pydok81'], leyline: ['68k19dql', 'qznxez8q', 'lr3y4oml'], food: ['5lyvopjl', '14o7grvq', '1928y08q'], version: ['0nwy9w58', 'qvvw9krq', 'qj7ny7eq', 'q75j6zy1', 'qyz9gpd1', 'ln89jwnl', 'qzn2mwkq'] },
  'WL9 なんでもあり': { id: 'wdm3w5xk', on: { anything: true, leyline: true }, pickup: ['9l7yd19l', 'qkem0wkq', 'q75rd3d1', '1gn2d08l'], tools: ['ylpy4mjl', '13957nx1', 'qvveo56q'], version: ['2lgkq968', 'q5vep97l', 'lmo6joj1', 'qznpmymq', 'qj79k0oq', '1gn62y6l', 'q7536od1'] },
  'WL9 淵下宮': { id: 'xd1ygezd', on: { enkanomiya: true }, pickup: ['38dgroe8', '1pywzve1', 'qkek329q', 'q75eo0n1'], version: ['p85wo958', '12vekrvq', '1w4ow4oq', 'lr3pr62l', 'q65p60ol', 'qznwxk2q', '1gn0368l'] },
  WL8: { id: 'ndx6m31d', on: { wl8: true }, pickup: ['dlook3rl', 'q5vgzw2l', 'lx5eo241', '14o7gmvq'], leyline: ['wlegoxrn', 'q75rdmd1', '1gn2dz8l'], version: ['789ep45l', 'le2g56ml', 'q65rk53l', '1gn83oml', '10vpkzpl', 'q75orkp1', 'lr3krdwl'] },
  'WL8 低凸': { id: 'vdolo51d', on: { wl8: true }, low: true, pickup: ['yn20e10l', 'qznxe28q', 'lr3y4kml', '1dk3g85l'], leyline: ['rn1y34dn', 'qyzjog21', 'ln8zmjjl'], food: ['onv5m2wl', '1w45oxvq', 'qoxro6xq'], version: ['wl3v2ww8', 'lx5w9v31', 'qoxowxpq', 'q75j6kv1', 'lmop0k01', 'lr3dynol', 'qzn2mw8q'] },
  'WL8 なんでもあり': { id: 'wkpxo502', on: { wl8: true, anything: true, leyline: true }, pickup: ['6nj1wqpn', 'q8kd8v3q', 'qyzjo221', 'ln8zmvjl'], tools: ['0nwmqk58', 'le2mz7kl', 'q5vgzj2l'], version: ['wle3qpr8', '14oep5eq', '1397e9d1', '1gn83ynl', '1w49xp6q', '1dkn3rpl', 'lr3krdml'] },
};
const pick = (variable: readonly string[] | undefined, at: number): Record<string, string> => (variable === undefined ? {} : { [variable[0] ?? '']: variable[at + 1] ?? '' });

describe('区分・変数・値の表', () => {
  test.each(Object.entries(TABLE))('%s：どの値の組も、ここの決まりに直る', async (_name, { id, on, low = NO, pickup, leyline, food, tools, version }) => {
    const [pickups, sides] = [typeof pickup === 'string' ? undefined : pickup, [0, 1]];
    for (const [at, rule] of PICKUPS.entries()) {
      if (typeof pickup === 'string' && at > 0) continue;
      for (const hasLeyline of leyline === undefined ? [0] : sides) {
        for (const hasFood of food === undefined ? [0] : sides) {
          for (const tool of tools === undefined ? [0] : sides) {
            const values = { ...EVERY, ...pick(pickups, at), ...pick(leyline, hasLeyline), ...pick(food, hasFood), ...pick(tools, tool), ...pick(version, 5) };
            const read = await good({ category: id, values });
            expect(read.content.rules).toStrictEqual({
              kind: 'current',
              category: { mode: 'solo', pickup: typeof pickup === 'string' ? pickup : rule, conditions: { ...NONE, ...on, ...(hasLeyline === 1 ? { leyline: true } : {}), ...(hasFood === 1 ? { food: true } : {}) } },
              tools: tools === undefined ? null : ['restricted', 'unrestricted'][tool],
              blessing: false,
            });
            expect(read.source).toStrictEqual({ site: 'src', id: 'r0000001', low, mavuika: false });
          }
        }
      }
    }
    for (const [at, name] of VERSIONS.entries()) expect((await good({ category: id, values: { ...EVERY, ...pick(pickups, 0), ...pick(leyline, 0), ...pick(food, 0), ...pick(tools, 0), ...pick(version, at) } })).content.gameVersion).toBe(name);
  });

  test('どの区分でも：マーヴィカの有無・加護の有無。もとの場所での確かめの印は、どちらでも同じ', async () => {
    for (const [mavuika, is] of [['qzn7dk4q', YES], ['lr3wmn0l', NO]] as const) expect((await good({ values: { ...NPUI_VALUES, ylpk2jk8: mavuika } })).source.mavuika).toBe(is);
    for (const [theater, is] of [['q75rdyd1', YES], ['qkem0pkq', NO]] as const) expect((await good({ values: { ...NPUI_VALUES, ylqx1mm8: theater } })).content.rules).toMatchObject({ blessing: is });
    const both = await Promise.all(['1gn2dk8l', 'qznxeo8q'].map((mark) => good({ values: { ...NPUI_VALUES, gnx6xvjn: mark } })));
    expect(both[0]).toStrictEqual(both[1]);
  });

  test('古い決まり：呼び名は、もとの場所の字のまま。版も、加護も、付かない。低凸にも、しない。2人以上の決まりは、載せない', async () => {
    const old = (which: string, more: Record<string, string> = {}) => ({ category: 'zd39818d', values: { ...EVERY, ylqx1mm8: 'q75rdyd1', ylpk2jk8: 'qzn7dk4q', '68kw26q8': which, ...more } });
    for (const [which, label] of [
      ['12vep6dq', 'WL8 100EE PuI Cost8'],
      ['1dk75jpl', 'WL8 Enkanomiya PuI Cost36'],
      ['q65kp5vl', 'WL8 Enkanomiya NPuI Cost36 (Unrestricted)'],
      ['lr3w932l', 'WL8 400EE NPuI Cost10 (Early Rules)'],
    ] as const) {
      const read = await good(old(which));
      expect([read.content.rules, read.content.gameVersion, read.source]).toStrictEqual([{ kind: 'legacy', label }, null, { site: 'src', id: 'r0000001', low: false, mavuika: true }]);
    }
    for (const which of ['lmojpo81', 'qvvw9xwq', 'le2g5nzl']) expect(await readOf(old(which))).toStrictEqual({ why: 'coop', about: null });
  });
});

describe('載せられない走りは、その1つだけ、訳が付く', () => {
  const without = (id: string) => Object.fromEntries(Object.entries(NPUI_VALUES).filter(([key]) => key !== id));
  const CASES: Readonly<Record<string, readonly [Parameters<typeof runLike>[2], Unfit['why'], string | null]>> = {
    知らない区分: [{ category: 'zzzzzzzz' }, 'category', 'zzzzzzzz'],
    入れ物の持ち物の名前の区分: [{ category: 'constructor' }, 'category', 'constructor'],
    エリアごとの順位表: [{ level: 'lv000001' }, 'category', 'lv000001'],
    変数が足りない: [{ values: without('gnx6xrjn') }, 'rule', 'gnx6xrjn='],
    どの区分にもある変数が足りない: [{ values: without('ylpk2jk8') }, 'rule', 'ylpk2jk8='],
    知らない変数がある: [{ values: { ...NPUI_VALUES, zzzzzzzz: 'aaaaaaaa' } }, 'rule', 'zzzzzzzz=aaaaaaaa'],
    知らない値: [{ values: { ...NPUI_VALUES, ylqx1km8: 'zzzzzzzz' } }, 'rule', 'ylqx1km8=zzzzzzzz'],
    入れ物の持ち物の名前の値: [{ values: { ...NPUI_VALUES, ylqx1km8: 'toString' } }, 'rule', 'ylqx1km8=toString'],
    ほかの区分の変数: [{ values: LOW_VALUES }, 'rule', 'gnx6xrjn='],
    走者が2人: [{ players: { data: [userLike('u0000001', 'A'), userLike('u0000002', 'B')] } }, 'players', null],
    走者がいない: [{ players: { data: [] } }, 'players', null],
    走者がだれか分からない: [{ players: { data: [{ rel: 'other', name: 'A' }] } }, 'players', null],
    走者の番号の形が違う: [{ players: { data: [userLike('../x', 'A')] } }, 'players', null],
    名前が空: [{ players: { data: [guestLike('')] } }, 'name', null],
    名前に見えない字: [{ players: { data: [guestLike('a\u200bb')] } }, 'name', null],
    名前に向きを変える字: [{ players: { data: [userLike('u0000001', 'a\u202eb')] } }, 'name', null],
    名前に行の区切り: [{ players: { data: [guestLike('a\nb')] } }, 'name', null],
    名前の前後に空白: [{ players: { data: [guestLike(' a')] } }, 'name', null],
    名前が長い: [{ players: { data: [guestLike('a'.repeat(SRC_NAME_MAX + 1))] } }, 'name', null],
    動画が無い: [{ videos: null }, 'video', null],
    動画の並びが無い: [{ videos: { text: 'x' } }, 'video', null],
    動画の並びが空: [{ videos: { links: [] } }, 'video', null],
    動画が安全な場所でない: [{ videos: { links: [{ uri: 'http://example.com/a' }] } }, 'video', null],
    動画の場所の形が違う: [{ videos: { links: [{ uri: 'javascript:alert(1)' }] } }, 'video', null],
    日付の形が違う: [{ date: '2026/11/20' }, 'date', null],
    無い日付: [{ date: '2026-02-30' }, 'date', null],
    タイムが無い: [{ times: { realtime_t: 0 } }, 'time', null],
    タイムが負: [{ times: { realtime_t: -5 } }, 'time', null],
    タイムが大きすぎる: [{ times: { realtime_t: 1e12 } }, 'time', null],
    ロード除外がタイムより長い: [{ times: { realtime_t: 600, realtime_noloads_t: 601 } }, 'time', null],
    タイムが数でない: [{ times: { realtime_t: '600' as unknown as number } }, 'shape', null],
    値の並びでない: [{ values: null }, 'shape', null],
  };
  test.each(Object.entries(CASES))('%s', async (_name, [more, why, about]) => {
    expect(await readOf(more)).toStrictEqual({ why, about });
  });

  test('このゲームの、確かめられた走りの形でなければ、読まない（null）', async () => {
    const run = runLike(1, AT);
    expect(await srcRunOf(run)).toMatchObject({ id: 'r0000001', at: AT });
    for (const [name, raw] of Object.entries({
      ほかのゲーム: { ...run, game: 'other000' },
      まだ確かめられていない: { ...run, status: { ...run.status, status: 'new' } },
      断られた: { ...run, status: { ...run.status, status: 'rejected' } },
      時刻が無い: { ...run, status: { status: 'verified' } },
      時刻が空: { ...run, status: { ...run.status, 'verify-date': null } },
      時刻の形が違う: { ...run, status: { ...run.status, 'verify-date': 'yesterday' } },
      番号の形が違う: { ...run, id: '../../x' },
      入れ物でない: 'x',
      空: null,
    })) expect(await srcRunOf(raw), name).toBeNull();
  });
});

describe('直した中身', () => {
  test('使う欄だけが入る。中身は、記録の形の確かめを通る。編成・ルート・説明・区切りは無い', async () => {
    const read = await good({ date: null, times: { realtime_t: 1234.567 } });
    expect(read).toStrictEqual({
      record: expect.any(String),
      runner: expect.any(String),
      name: 'Runner 1',
      guest: false,
      content: {
        rules: { kind: 'current', category: { mode: 'solo', pickup: 'npui', conditions: NONE }, tools: null, blessing: false },
        gameVersion: '7.0 - 7.1',
        date: null,
        timing: { kind: 'total', totalMs: 1_234_567 },
        measuredBy: null,
        loadExcludedMs: null,
        video: { kind: 'youtube', id: 'vid00000001', startMs: null },
        team: null,
        route: null,
        tsurumi: null,
        description: null,
      },
      source: { site: 'src', id: 'r0000001', low: false, mavuika: false },
    });
    expect(recordContentSchema.parse(read.content)).toStrictEqual(read.content);
    expect(JSON.stringify(read)).not.toMatch(/一言|someone0/);
  });

  test('ロード除外の 0 は、値が無い。あれば、入る。動画は、はじめの1本。YouTube でない場所は、URL のまま', async () => {
    expect((await good({ times: { realtime_noloads_t: 590.5 } })).content.loadExcludedMs).toBe(590_500);
    const videos = (...uris: string[]) => ({ videos: { links: uris.map((uri) => ({ uri })) } });
    expect((await good(videos('https://www.youtube.com/watch?v=aaaaaaaaaaa&t=5', 'https://youtu.be/bbbbbbbbbbb'))).content.video).toStrictEqual({ kind: 'youtube', id: 'aaaaaaaaaaa', startMs: null });
    expect((await good(videos('https://www.twitch.tv/videos/123'))).content.video).toStrictEqual({ kind: 'link', url: 'https://www.twitch.tv/videos/123' });
  });

  test('走った日は、確かめられた時刻の1日後まで。それより先なら、分からない、とする（走りは、載せられる）', async () => {
    const day = (days: number) => runDateOf((AT + days * DAY_MS) as EpochMs);
    for (const [date, kept] of [['2020-09-28', '2020-09-28'], [day(0), day(0)], [day(1), day(1)], [day(2), null], ['2999-12-31', null]] as const) expect((await good({ date })).content.date, date).toBe(kept);
  });

  test('番号は、もとの番号から決まる：同じ走り・同じ人なら同じ。名前が変わっても同じ。登録した人と、同じ字のゲスト・大文字と小文字だけ違うゲストは、別の人', async () => {
    const runnerIn = async (player: unknown, n = 1) => (await good({ players: { data: [player] } }, n)).runner;
    const [a, b] = [await good({}, 1), await good({}, 6)];
    // 1 と 6 は、同じ人の、別の走り。
    expect([a.runner === b.runner, a.record === b.record]).toStrictEqual([true, false]);
    expect((await good({ date: null }, 1)).record).toBe(a.record);
    for (const id of [a.record, b.record]) expect(recordIdSchema.safeParse(id).success).toBe(true);
    expect(runnerIdSchema.safeParse(a.runner).success).toBe(true);
    expect(await runnerIn(userLike('u0000001', 'New Name'))).toBe(a.runner);
    const all = [await runnerIn(userLike('aki', 'Aki')), await runnerIn(guestLike('aki')), await runnerIn(guestLike('Aki')), await runnerIn(guestLike('AKI'))];
    expect(new Set(all).size).toBe(4);
    // 決まった値（作り方が変わると、もう載せた走りが、別の記録になる）。
    expect([a.record, a.runner, all[1]]).toStrictEqual(['40javhm4j4z0', 'v6br90mqk2jt', '8synnhfhnfj9']);
  });

  test('名前は、ここの名前の決まりに合わなくても、もとの場所の字のまま（長さ・見える字だけを見る）', async () => {
    for (const name of ['1st_Runner-long.name', 'あいうえおかきくけこさしすせそ', '名 前🚀', 'a'.repeat(SRC_NAME_MAX)]) expect(await good({ players: { data: [guestLike(name)] } })).toMatchObject({ name, guest: true });
  });

  test('低凸の区分は、もとの場所の側で分かっていることとして残る', async () => {
    expect((await good({ category: LOW, values: LOW_VALUES })).source.low).toBe(true);
    expect((await good({ category: NPUI })).source.low).toBe(false);
  });
});
