import { describe, expect, it } from 'vitest';
import { categoryOf, PICKUP_RULES, type RecordRules } from './category.ts';
import { RECORD_PARTS, recordChange, recordContentSchema, recordCost, submittedRecordSchema, type RecordContent, type RecordPart } from './record.ts';
import { coreTeam, joinContent, NO_EXTRAS, partsShown, recordSummary, splitContent, withoutAllParts, withoutParts } from './recordParts.ts';
import { costCatalog } from './testing.ts';

// 記録の中身の、分け方（DK-0124）。でたらめな中身は、どれも、記録の中身の形の確かめを通したもの。
// 乱数は、種を固定した小さなもの（mulberry32）。落ちたら、回の番号で、同じ中身をもう一度作れる。

const ROUNDS = 600;

function seeded(seed: number) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    pick: <T,>(...list: readonly T[]) => list[int(0, list.length - 1)] as T,
    /** 半分は null。 */
    maybe: <T,>(make: () => T): T | null => (next() < 0.5 ? null : make()),
  };
}
type Random = ReturnType<typeof seeded>;

const ID = { route: '0f8fad5b-d9cb-469f-a165-70867728950e', version: '7c9e6679-7425-40de-944b-e07fc1f90ae7' };
const both = (base10: number) => ({ base10, total10: base10 + 5 });

function randomRules({ int, pick, maybe }: Random): RecordRules {
  if (int(0, 4) === 0) return { kind: 'legacy', label: 'Cost 16' };
  const none = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
  const category = categoryOf(pick('solo', 'coop'), pick(...PICKUP_RULES), { ...none, [pick('leyline', 'wl8', 'enkanomiya')]: true });
  if (!category.has) throw new Error(category.why);
  return { kind: 'current', category: category.value, tools: null, blessing: maybe(() => int(0, 1) === 1) };
}

function randomMember({ int, pick, maybe }: Random) {
  return {
    character: `L-char-${int(0, 9)}`,
    level: maybe(() => int(1, 90)),
    constellation: maybe(() => int(0, 6)),
    talents: { normal: maybe(() => int(1, 10)), skill: maybe(() => int(1, 10)), burst: maybe(() => int(1, 10)) },
    weapon: maybe(() => ({ weapon: `S-weapon-${int(0, 9)}`, level: maybe(() => int(1, 90)), refinement: maybe(() => int(1, 5)) })),
    stats: maybe(() => ({ hp: both(int(0, 999)), atk: both(1), def: both(2), elementalMastery10: 3, critRate10: 50, critDamage10: 500, energyRecharge10: 1000, bonuses: [] })),
    artifacts: maybe(() => pick({ kind: 'pieces', pieces: [] }, { kind: 'sets', sets: [{ set: 'set-a', count: int(1, 5) }] })),
  };
}

/** でたらめな、記録の中身。 */
function randomContent(random: Random): RecordContent {
  const { int, pick, maybe } = random;
  const splits = maybe(() => Array.from({ length: int(0, 5) }, (_, i) => ({ at: (i + 1) * 1000, by: 'load', loadMs: int(1, 900) })));
  const loads = (splits ?? []).reduce((sum, split) => sum + split.loadMs, 0);
  return recordContentSchema.parse({
    rules: randomRules(random),
    gameVersion: maybe(() => '6.2'),
    date: maybe(() => '2026-12-15'),
    timing: splits === null ? { kind: 'total', totalMs: 60_000 } : { kind: 'splits', totalMs: 60_000, splits },
    measuredBy: splits === null ? null : maybe(() => pick('desktop', 'manual', 'video')),
    loadExcludedMs: maybe(() => (splits === null ? int(1, 60_000) : 60_000 - loads)),
    video: pick({ kind: 'youtube', id: 'dQw4w9WgXcQ', startMs: maybe(() => int(0, 9) * 1000) }, { kind: 'link', url: `https://www.twitch.tv/videos/${int(1, 999)}` }),
    team: maybe(() => Array.from({ length: int(1, 4) }, () => randomMember(random))),
    route: maybe(() => ID),
    tsurumi: maybe(() => pick({ cycle: 'C', layout: null }, { cycle: null, layout: 'CBCCCBCCCB' })),
    description: maybe(() => `説明\n${int(0, 9)}`),
  });
}

/** でたらめな中身を、回の番号を添えて、渡す。 */
function rounds(body: (content: RecordContent, random: Random, round: string) => void): void {
  const random = seeded(0x5eed_2026);
  for (let i = 0; i < ROUNDS; i++) body(randomContent(random), random, `${i} 回め`);
}
/** サーバーに置いて、読み直したあと（JSON にして、戻す）。 */
const stored = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

/** 部分ごとの、`RecordContent` で見た中身（無いことは null）。 */
function partOf(content: RecordContent, part: RecordPart): unknown {
  if (part === 'splits') return content.timing.kind === 'splits' ? [content.timing.splits, content.measuredBy] : null;
  if (part === 'loadExcluded') return content.loadExcludedMs;
  if (part !== 'artifacts') return content[part];
  const { build } = splitContent(content).extras;
  return build;
}

describe('分けて、戻す', () => {
  it('どんな中身でも、分けて、JSON にして、戻すと、もとと同じ', () => {
    rounds((content, _random, round) => {
      const parts = splitContent(content);
      expect(joinContent(stored(parts)), round).toStrictEqual(content);
      expect(joinContent(parts), round).toStrictEqual(content);
    });
  });

  it('同じ中身は、いつも、同じ文字になる（JSON にして読み直した中身を、分け直しても）', () => {
    rounds((content, _random, round) => {
      const text = JSON.stringify(splitContent(content));
      expect(JSON.stringify(splitContent(joinContent(JSON.parse(text)))), round).toBe(text);
    });
  });

  it('いつも出すものの中に、引っ込められる部分の中身・説明・ほかの場所の動画の URL は、入らない', () => {
    const team = [{ character: 'char-a', level: 87, constellation: 1, talents: { normal: 6, skill: 7, burst: 8 }, weapon: { weapon: 'weapon-a', level: 86, refinement: 2 }, stats: null, artifacts: { kind: 'sets', sets: [{ set: 'set-a', count: 4 }] } }];
    const content = recordContentSchema.parse({
      rules: { kind: 'legacy', label: 'Cost 16' },
      gameVersion: null,
      date: '2026-12-15',
      timing: { kind: 'splits', totalMs: 60_000, splits: [{ at: 1234, by: 'load', loadMs: 567 }] },
      measuredBy: 'video',
      loadExcludedMs: 59_433,
      video: { kind: 'link', url: 'https://www.twitch.tv/videos/999' },
      team,
      route: ID,
      tsurumi: { cycle: '呼び方', layout: 'CBCCCBCCCB' },
      description: '説明の文',
    });
    const { core, link } = splitContent(content);
    expect(core).toStrictEqual({
      rules: { kind: 'legacy', label: 'Cost 16' },
      gameVersion: null,
      date: '2026-12-15',
      totalMs: 60_000,
      video: { kind: 'link' },
      team: [{ character: 'char-a', constellation: 1, weapon: { weapon: 'weapon-a', refinement: 2 } }],
    });
    expect(link).toBe('https://www.twitch.tv/videos/999');
    const text = JSON.stringify(recordSummary(splitContent(content)));
    for (const word of ['1234', '567', '59433', 'twitch', '87', '86', 'set-a', ID.route, ID.version, '呼び方', 'CBCC', '説明']) expect(text, word).not.toContain(word);
  });

  it('編成の足す分には、キャラ・凸・武器の名前と精錬を、もう1度は書かない。足す分の無い人は null、だれにも無ければ全体が null', () => {
    rounds((content, _random, round) => {
      const { core, extras } = splitContent(content);
      if (extras.build === null) return;
      expect(extras.build.length, round).toBe(core.team?.length);
      expect(extras.build.some((build) => build !== null), round).toBe(true);
      const text = JSON.stringify(extras.build);
      for (const word of ['character', 'constellation', 'refinement', 'L-char', 'S-weapon']) expect(text, round).not.toContain(word);
    });
  });

  it('ほかの場所の動画なのに、URL の無い組は、投げる', () => {
    const parts = splitContent(recordContentSchema.parse({ rules: { kind: 'legacy', label: 'a' }, gameVersion: null, date: null, timing: { kind: 'total', totalMs: 1 }, measuredBy: null, loadExcludedMs: null, video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' }, team: null, route: null, tsurumi: null, description: null }));
    expect(() => joinContent({ ...parts, link: null })).toThrow('link');
  });
});

describe('引っ込める', () => {
  it('選んだ部分だけが無くなり、ほかは、変わらない。変わり方は、選んだ部分を引っ込めた、になる（どの部分の組でも）', () => {
    rounds((content, { int }, round) => {
      const remove = RECORD_PARTS.filter(() => int(0, 1) === 1);
      const after = recordContentSchema.parse(joinContent(stored(withoutParts(splitContent(content), remove))));
      for (const part of RECORD_PARTS) expect(partOf(after, part), `${round} ${part}`).toStrictEqual(remove.includes(part) ? null : partOf(content, part));
      const removed = remove.filter((part) => partOf(content, part) !== null);
      expect(recordChange(content, after), round).toStrictEqual(removed.length === 0 ? { kind: 'same' } : { kind: 'scope', added: [], removed });
    });
  });

  it('全部を引っ込めるのは、部分を全部選んだのと同じ。もとの組は、書き換えない', () => {
    rounds((content, _random, round) => {
      const parts = splitContent(content);
      const before = JSON.stringify(parts);
      const bare = withoutAllParts(parts);
      expect(bare, round).toStrictEqual(withoutParts(parts, RECORD_PARTS));
      expect(bare, round).toStrictEqual({ core: parts.core, extras: NO_EXTRAS, description: null, link: parts.link });
      expect(Object.values(partsShown(bare)), round).toStrictEqual(RECORD_PARTS.map(() => false));
      expect(JSON.stringify(parts), round).toBe(before);
    });
  });

  it('じかに申請できる中身は、どの部分を引っ込めても、じかに申請できる形のまま', () => {
    let seen = 0;
    rounds((content, { int }, round) => {
      if (!submittedRecordSchema.safeParse(content).success) return;
      seen++;
      const after = joinContent(withoutParts(splitContent(content), RECORD_PARTS.filter(() => int(0, 1) === 1)));
      expect(submittedRecordSchema.safeParse(after).success, round).toBe(true);
    });
    expect(seen).toBeGreaterThan(10);
  });
});

describe('一覧に出す形', () => {
  it('いつも出すものと、どの部分が出ているかの印', () => {
    rounds((content, _random, round) => {
      const parts = splitContent(content);
      const { shows, ...core } = recordSummary(parts);
      expect(core, round).toStrictEqual(parts.core);
      expect(shows, round).toStrictEqual(Object.fromEntries(RECORD_PARTS.map((part) => [part, partOf(content, part) !== null])));
    });
  });

  it('いつも出す編成だけから出した金数は、中身の全部から出したものと、同じ', () => {
    rounds((content, _random, round) => {
      const { core } = splitContent(content);
      expect(recordCost({ rules: core.rules, team: coreTeam(core) }, costCatalog, null), round).toStrictEqual(recordCost(content, costCatalog, null));
    });
  });
});
