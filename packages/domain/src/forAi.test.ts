import { describe, expect, it } from 'vitest';
import { has } from './basis.ts';
import { againstBestAtTheTime, routeStanding } from './best.ts';
import {
  AI_KINDS,
  ALL_SHARED,
  againstBestForAi,
  aiKindSchema,
  aiSharingSchema,
  artifactScanForAi,
  characterBuildForAi,
  characterEquipmentForAi,
  enteredArtifactForAi,
  onlyShared,
  ownedCharacterForAi,
  referenceSegmentForAi,
  routeDraftForAi,
  routeForAi,
  routeStandingForAi,
  routeVersionForAi,
  runForAi,
  wishPoolForAi,
  type AiKind,
  type AiSharing,
  type ForAi,
  type RouteStandingForAi,
  type RunForAi,
  type WishPoolForAi,
} from './forAi.ts';
import { characterBuildSchema } from './build.ts';
import { referenceSegmentSchema } from './reference.ts';
import { artifactScanSchema, characterEquipmentSchema, enteredArtifactSchema, ownedCharacterSchema } from './roster.ts';
import { routeDraftSchema, routeSchema } from './route.ts';
import { jst, run, version } from './testing.ts';
import { runDateOf } from './time.ts';
import { wishPoolSchema } from './wish.ts';

// AIに見せる種類と、AIに見せる形（DK-0051）。
const NOT_SHARED = { has: false, why: 'not-shared' };
const without = (...kinds: AiKind[]): AiSharing => ({ ...ALL_SHARED, ...Object.fromEntries(kinds.map((kind) => [kind, false])) });
const shown = <T>(result: ForAi<T>): T => {
  if (!result.has) throw new Error(result.why);
  return result.value;
};
/** どの種類を外すかの、全部の組み合わせ。 */
const everySharing: AiSharing[] = Array.from({ length: 2 ** AI_KINDS.length }, (_, bits) =>
  aiSharingSchema.parse(Object.fromEntries(AI_KINDS.map((kind, index) => [kind, (bits & (1 << index)) === 0]))),
);

const ID = {
  a: '0f8fad5b-d9cb-469f-a165-70867728950e',
  b: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  c: '16fd2706-8baf-433b-82eb-8c7fada847da',
};
const UID = '800000001';
const AT = jst('2026-12-01T12:00:00');
const PIECE = {
  set: 'set-a',
  slot: 'circlet',
  rarity: 5,
  level: 20,
  main: { stat: 'critRate', value10: 311 },
  subs: [{ stat: 'critDamage', value10: 210 }],
};
const STATS = {
  hp: { base10: 130_000, total10: 205_113 },
  atk: { base10: 8_470, total10: 21_034 },
  def: { base10: 7_630, total10: 9_021 },
  elementalMastery10: 800,
  critRate10: 702,
  critDamage10: 1_884,
  energyRecharge10: 1_130,
  bonuses: [{ stat: 'pyroDamage', value10: 466 }],
};
const STATE = {
  character: 'char-a',
  level: 90,
  constellation: 2,
  talents: { normal: 1, skill: 9, burst: 10 },
  weapon: { weapon: 'weapon-a', level: 90, refinement: 1 },
  stats: STATS,
};
const full = characterBuildSchema.parse({ ...STATE, artifacts: { kind: 'pieces', pieces: [PIECE] } });
const bare = characterBuildSchema.parse({ ...STATE, character: 'char-b', stats: null, artifacts: null });

const v1 = version('W', 3, 'W');
const withTeam = run(v1, 100_000, [[40_000, 2_000]], { team: [full, bare], kills: 402 });
const withoutTeam = run(null, 90_000);
const owned = ownedCharacterSchema.parse({ ...STATE, observedAt: AT, origin: 'imported' });
const equipment = characterEquipmentSchema.parse({ character: 'char-a', artifacts: { kind: 'pieces', pieces: [PIECE] }, observedAt: AT, origin: 'imported' });
const scan = artifactScanSchema.parse({
  observedAt: AT,
  pieces: [
    { piece: PIECE, equippedBy: 'char-a' },
    { piece: { ...PIECE, slot: 'flower', main: { stat: 'hp', value10: 47_800 } }, equippedBy: null },
  ],
});
const entered = enteredArtifactSchema.parse({ id: ID.a, piece: PIECE, observedAt: AT });
const route = routeSchema.parse({ id: v1.route, name: 'いつものルート', currentVersion: v1.id, createdAt: AT });
const draft = routeDraftSchema.parse({ id: ID.b, origin: 'ai', base: null, name: null, createdAt: AT, stops: [] });
const segment = referenceSegmentSchema.parse({ id: ID.c, from: 'own', route: v1.route, version: v1.id, first: 0, last: 1, note: null, createdAt: AT });
const pool = wishPoolSchema.parse({
  pool: 'character',
  uid: UID,
  server: 'asia',
  entries: [{ id: '1700000000000000001', time: '2026-12-01T19:03:11', type: 301, rarity: 5, item: { kind: 'character', character: 'char-a' }, gap: 4, gapComplete: false }],
  end: { lastId: '1700000000000000009', since: 2, complete: true },
  coveredFrom: '2026-11-30T08:00:00',
  importedAt: AT,
});

describe('種類と、本人の選び', () => {
  it('種類は、6つ。知らない種類は、断る', () => {
    expect(AI_KINDS).toEqual(['runs', 'routes', 'characters', 'artifacts', 'wishes', 'plans']);
    for (const kind of AI_KINDS) expect(aiKindSchema.safeParse(kind).success).toBe(true);
    for (const bad of ['tsurumi', 'Runs', '', null]) expect(aiKindSchema.safeParse(bad).success).toBe(false);
  });

  it('選びは、どの種類も、必ず持つ。欠けた種類・知らない種類・真偽でない値は、断る', () => {
    expect(Object.keys(ALL_SHARED).sort()).toEqual([...AI_KINDS].sort());
    expect(aiSharingSchema.parse(ALL_SHARED)).toEqual(ALL_SHARED);
    expect(everySharing).toHaveLength(64);
    for (const kind of AI_KINDS) {
      const { [kind]: _dropped, ...missing } = ALL_SHARED;
      expect(aiSharingSchema.safeParse(missing).success).toBe(false);
      for (const bad of [null, 1, 'true', undefined]) expect(aiSharingSchema.safeParse({ ...ALL_SHARED, [kind]: bad }).success).toBe(false);
    }
    expect(aiSharingSchema.safeParse({ ...ALL_SHARED, tsurumi: true }).success).toBe(false);
  });

  it('最初の選びは、全部を見せる', () => {
    for (const kind of AI_KINDS) expect(ALL_SHARED[kind]).toBe(true);
  });
});

describe('種類で絞る', () => {
  it('挙げた種類を、全部見せると選んでいるときだけ、出す', () => {
    expect(onlyShared(['runs'], ALL_SHARED, 5)).toEqual({ has: true, value: 5 });
    expect(onlyShared(['runs', 'characters'], without('wishes'), 5)).toEqual({ has: true, value: 5 });
    expect(onlyShared(['runs', 'characters'], without('characters'), 5)).toEqual(NOT_SHARED);
    expect(onlyShared(['runs', 'characters'], without('runs'), 5)).toEqual(NOT_SHARED);
    // 値が無いこと（null）と、見せないことは、別。
    expect(onlyShared(['runs'], ALL_SHARED, null)).toEqual({ has: true, value: null });
  });

  it('形ごとに、決まった種類を外したときだけ、丸ごと見せない', () => {
    const cases: readonly (readonly [string, AiKind, (sharing: AiSharing) => ForAi<unknown>])[] = [
      ['実走', 'runs', (sharing) => runForAi(withTeam, sharing)],
      ['ルート', 'routes', (sharing) => routeForAi(route, sharing)],
      ['ルートの版', 'routes', (sharing) => routeVersionForAi(v1, sharing)],
      ['下書き', 'routes', (sharing) => routeDraftForAi(draft, sharing)],
      ['参考区間', 'routes', (sharing) => referenceSegmentForAi(segment, sharing)],
      ['手持ちのキャラ', 'characters', (sharing) => ownedCharacterForAi(owned, sharing)],
      ['キャラの、いまの状態', 'characters', (sharing) => characterBuildForAi(full, sharing)],
      ['キャラの装備', 'artifacts', (sharing) => characterEquipmentForAi(equipment, sharing)],
      ['スキャンの結果', 'artifacts', (sharing) => artifactScanForAi(scan, sharing)],
      ['手で入れた聖遺物', 'artifacts', (sharing) => enteredArtifactForAi(entered, sharing)],
      ['祈願履歴', 'wishes', (sharing) => wishPoolForAi(pool, sharing)],
    ];
    for (const [name, kind, view] of cases) {
      for (const sharing of everySharing) {
        const result = view(sharing);
        expect(result.has, `${name} ${JSON.stringify(sharing)}`).toBe(sharing[kind]);
        if (!result.has) expect(result).toEqual(NOT_SHARED);
      }
    }
  });

  it('中に、ほかの種類の分を持たない形は、そのまま出す', () => {
    expect(routeForAi(route, ALL_SHARED)).toEqual({ has: true, value: route });
    expect(routeVersionForAi(v1, without('runs', 'characters', 'artifacts', 'wishes', 'plans'))).toEqual({ has: true, value: v1 });
    expect(routeDraftForAi(draft, ALL_SHARED)).toEqual({ has: true, value: draft });
    expect(referenceSegmentForAi(segment, ALL_SHARED)).toEqual({ has: true, value: segment });
    expect(enteredArtifactForAi(entered, without('characters'))).toEqual({ has: true, value: entered });
  });
});

describe('実走', () => {
  it('全部を見せるなら、編成も、そのまま', () => {
    const { team, ...rest } = withTeam;
    const view = shown(runForAi(withTeam, ALL_SHARED));
    const { team: teamView, ...restView } = view;
    expect(restView).toEqual(rest);
    expect(teamView).toEqual({
      has: true,
      value: [
        { ...full, stats: { has: true, value: full.stats }, artifacts: { has: true, value: full.artifacts } },
        { ...bare, stats: { has: true, value: null }, artifacts: { has: true, value: null } },
      ],
    });
    expect(team).toHaveLength(2);
  });

  it('鶴観の状態と、倒した数は、編成を見せなくても、そのまま出る', () => {
    const tsurumi = { cycle: 'A2', layout: null, entered: true, fullRound: true };
    const checked = run(v1, 100_000, [[40_000, 2_000]], { kills: 402, tsurumi, team: [full] });
    for (const sharing of [ALL_SHARED, without('characters')]) {
      const view = shown(runForAi(checked, sharing));
      expect(view.tsurumi).toEqual(tsurumi);
      expect(view.kills).toBe(402);
    }
  });

  it('「キャラと武器」を外すと、編成を、丸ごと見せない（「聖遺物」を見せていても）。ほかは、そのまま', () => {
    for (const sharing of [without('characters'), without('characters', 'artifacts')]) {
      const view = shown(runForAi(withTeam, sharing));
      expect(view.team).toEqual(NOT_SHARED);
      const text = JSON.stringify(view);
      for (const hidden of ['char-a', 'char-b', 'weapon-a', 'set-a', 'critRate']) expect(text).not.toContain(hidden);
      expect(view.timing).toEqual(withTeam.timing);
      expect(view.kills).toBe(402);
      expect(view.route).toEqual(withTeam.route);
    }
  });

  it('「聖遺物」を外すと、編成の、聖遺物と能力値だけを見せない', () => {
    const view = shown(runForAi(withTeam, without('artifacts')));
    const { stats: _stats, artifacts: _artifacts, ...state } = full;
    const { stats: _bareStats, artifacts: _bareArtifacts, ...bareState } = bare;
    expect(view.team).toEqual({
      has: true,
      value: [
        { ...state, stats: NOT_SHARED, artifacts: NOT_SHARED },
        // 値が無い（null）ものも、見せないと選んだなら、見せない方で出す（有るか無いかも、見せない）。
        { ...bareState, stats: NOT_SHARED, artifacts: NOT_SHARED },
      ],
    });
    const text = JSON.stringify(view);
    for (const hidden of ['set-a', 'critRate', '205113', 'pyroDamage']) expect(text).not.toContain(hidden);
    for (const kept of ['char-a', 'weapon-a']) expect(text).toContain(kept);
  });

  it('編成を残していない実走は、null（見せないこととは、別）', () => {
    expect(shown(runForAi(withoutTeam, ALL_SHARED)).team).toEqual({ has: true, value: null });
    expect(shown(runForAi(withoutTeam, without('artifacts'))).team).toEqual({ has: true, value: null });
    expect(shown(runForAi(withoutTeam, without('characters'))).team).toEqual(NOT_SHARED);
  });

  it('使ったルートの版の ID は、「ルート」を外しても、出る', () => {
    expect(shown(runForAi(withTeam, without('routes'))).route).toEqual({ route: v1.route, version: v1.id });
  });

  it('もとの実走を、書き換えない。もとの形は、見せる形として渡せない（型で止まる）', () => {
    const before = JSON.stringify(withTeam);
    for (const sharing of everySharing) runForAi(withTeam, sharing);
    expect(JSON.stringify(withTeam)).toBe(before);
    // @ts-expect-error -- 編成を、選びで絞っていない形は、AIに見せる形ではない
    const leaked: RunForAi = withTeam;
    expect(leaked).toBe(withTeam);
  });
});

describe('キャラと、聖遺物', () => {
  it('手持ちのキャラ：「聖遺物」を外すと、能力値だけを見せない', () => {
    const { stats, ...state } = owned;
    expect(shown(ownedCharacterForAi(owned, ALL_SHARED))).toEqual({ ...state, stats: { has: true, value: stats } });
    expect(shown(ownedCharacterForAi(owned, without('artifacts')))).toEqual({ ...state, stats: NOT_SHARED });
    expect(JSON.stringify(ownedCharacterForAi(owned, without('artifacts')))).not.toContain('205113');
  });

  it('手で入れた値は、手で入れたものとして出る', () => {
    const enteredOwned = ownedCharacterSchema.parse({ ...STATE, stats: null, observedAt: AT, origin: 'entered' });
    expect(shown(ownedCharacterForAi(enteredOwned, ALL_SHARED)).origin).toBe('entered');
    const enteredEquipment = characterEquipmentSchema.parse({ ...equipment, origin: 'entered' });
    expect(shown(characterEquipmentForAi(enteredEquipment, ALL_SHARED)).origin).toBe('entered');
    expect(shown(ownedCharacterForAi(owned, ALL_SHARED)).origin).toBe('imported');
    expect(shown(characterEquipmentForAi(equipment, ALL_SHARED)).origin).toBe('imported');
  });

  it('キャラの、いまの状態：「聖遺物」を外すと、聖遺物と能力値だけを見せない', () => {
    const { stats, artifacts, ...state } = full;
    expect(shown(characterBuildForAi(full, ALL_SHARED))).toEqual({ ...state, stats: { has: true, value: stats }, artifacts: { has: true, value: artifacts } });
    expect(shown(characterBuildForAi(full, without('artifacts')))).toEqual({ ...state, stats: NOT_SHARED, artifacts: NOT_SHARED });
  });

  it('キャラの装備：「キャラと武器」を外すと、着けているキャラだけを見せない', () => {
    const { character, ...rest } = equipment;
    expect(shown(characterEquipmentForAi(equipment, ALL_SHARED))).toEqual({ ...rest, character: { has: true, value: character } });
    const view = characterEquipmentForAi(equipment, without('characters'));
    expect(shown(view)).toEqual({ ...rest, character: NOT_SHARED });
    expect(JSON.stringify(view)).not.toContain('char-a');
    expect(JSON.stringify(view)).toContain('set-a');
  });

  it('スキャンの結果：「キャラと武器」を外すと、着けているキャラだけを見せない。着けていないものは、null のまま', () => {
    const [worn, free] = scan.pieces;
    expect(shown(artifactScanForAi(scan, ALL_SHARED))).toEqual({
      observedAt: scan.observedAt,
      pieces: [
        { piece: worn?.piece, equippedBy: { has: true, value: 'char-a' } },
        { piece: free?.piece, equippedBy: null },
      ],
    });
    const view = artifactScanForAi(scan, without('characters'));
    expect(shown(view)).toEqual({
      observedAt: scan.observedAt,
      pieces: [
        { piece: worn?.piece, equippedBy: NOT_SHARED },
        { piece: free?.piece, equippedBy: null },
      ],
    });
    expect(JSON.stringify(view)).not.toContain('char-a');
  });
});

describe('祈願履歴', () => {
  it('ゲームのアカウントの番号は、どの選びでも、出ない。ほかは、そのまま', () => {
    const { uid, ...rest } = pool;
    expect(uid).toBe(UID);
    const view = shown(wishPoolForAi(pool, ALL_SHARED));
    expect(view).toEqual(rest);
    expect(Object.keys(view).sort()).toEqual(['coveredFrom', 'end', 'entries', 'importedAt', 'pool', 'server']);
    for (const sharing of everySharing) expect(JSON.stringify(wishPoolForAi(pool, sharing))).not.toContain(UID);
    // 「キャラと武器」を外しても、引いたものは、祈願履歴の側のこととして、出る。
    expect(JSON.stringify(wishPoolForAi(pool, without('characters')))).toContain('char-a');
  });

  it('新しい値を返す（もとの値を、そのまま返さない）。終わりの無いものは、null', () => {
    const view = shown(wishPoolForAi(pool, ALL_SHARED));
    expect(view.entries).not.toBe(pool.entries);
    expect(view.entries[0]).not.toBe(pool.entries[0]);
    expect(view.entries[0]?.item).not.toBe(pool.entries[0]?.item);
    expect(view.end).not.toBe(pool.end);
    expect(shown(wishPoolForAi({ ...pool, end: null }, ALL_SHARED)).end).toBeNull();
  });

  it('番号を持つ形は、そのままでは、AIに見せる形として渡せない（型で止まる）', () => {
    // @ts-expect-error -- 番号（uid）を持つ形は、AIに見せる形ではない
    const leaked: WishPoolForAi = pool;
    expect(leaked).toBe(pool);
    const view: WishPoolForAi = shown(wishPoolForAi(pool, ALL_SHARED));
    expect('uid' in view).toBe(false);
  });
});

describe('計算の答えの中の実走', () => {
  const startedEarlier = jst('2026-12-10T21:00:00');
  const earlier = run(v1, 110_000, undefined, { startedAt: startedEarlier, date: runDateOf(startedEarlier), team: [bare] });
  const startedLater = jst('2026-12-11T21:00:00');
  const later = run(v1, 100_000, [[40_000, 2_000]], { startedAt: startedLater, date: runDateOf(startedLater), team: [full, bare] });
  const made = <T, W extends string>(result: { readonly has: true; readonly value: T } | { readonly has: false; readonly why: W }): T => {
    if (!result.has) throw new Error(result.why);
    return result.value;
  };
  const standing = made(routeStanding([earlier, later], v1.route));
  const against = made(againstBestAtTheTime(later, [earlier, later]));

  it('ルートのまとめ・当時の自己ベストとの比べ：「実走の履歴」を外すと、丸ごと見せない。中の実走は、実走と同じ落とし方', () => {
    expect(standing.best).toBe(later);
    expect(against).toEqual({ kind: 'compared', best: earlier, differenceMs: -10_000 });
    for (const sharing of everySharing) {
      const view = routeStandingForAi(standing, sharing);
      const compared = againstBestForAi(against, sharing);
      expect(view.has).toBe(sharing.runs);
      expect(compared.has).toBe(sharing.runs);
      if (!view.has || !compared.has) {
        expect(view).toEqual(NOT_SHARED);
        expect(compared).toEqual(NOT_SHARED);
        continue;
      }
      const laterView = shown(runForAi(later, sharing));
      expect(view.value).toEqual({ best: laterView, last: laterView, recent: standing.recent, all: standing.all });
      expect(compared.value).toEqual({ kind: 'compared', best: shown(runForAi(earlier, sharing)), differenceMs: -10_000 });
    }
  });

  it('自己ベストと前回が別の実走で、直近と全部の平均が違う答えでも、欄を取り違えない', () => {
    const on = (day: number, totalMs: number, team: readonly unknown[]) => {
      const startedAt = jst(`2026-12-0${day}T21:00:00`);
      return run(v1, totalMs, undefined, { startedAt, date: runDateOf(startedAt), team });
    };
    // 完走 6 走。いちばん古い走が、自己ベスト。直近の平均は、新しい 5 走。
    const oldest = on(1, 95_000, [full]);
    const newest = on(6, 110_000, [bare]);
    const many = [oldest, on(2, 130_000, [bare]), on(3, 120_000, [bare]), on(4, 125_000, [bare]), on(5, 115_000, [bare]), newest];
    const wide = made(routeStanding(many, v1.route));
    expect(wide.best).toBe(oldest);
    expect(wide.last).toBe(newest);
    expect(wide.recent).not.toEqual(wide.all);
    for (const sharing of [ALL_SHARED, without('characters'), without('artifacts')]) {
      expect(shown(routeStandingForAi(wide, sharing))).toEqual({
        best: shown(runForAi(oldest, sharing)),
        last: shown(runForAi(newest, sharing)),
        recent: wide.recent,
        all: wide.all,
      });
    }
  });

  it('「キャラと武器」「聖遺物」を外した人の答えに、編成の中身は、出ない', () => {
    const cases: readonly (readonly [AiSharing, readonly string[]])[] = [
      [without('characters'), ['char-a', 'char-b', 'weapon-a', 'set-a', 'critRate']],
      [without('artifacts'), ['set-a', 'critRate', '205113', 'pyroDamage']],
    ];
    for (const [sharing, hidden] of cases) {
      const text = JSON.stringify([routeStandingForAi(standing, sharing), againstBestForAi(against, sharing)]);
      for (const word of hidden) expect(text).not.toContain(word);
      expect(text).toContain('100000');
    }
  });

  it('それより前の実走が無い答え（first）は、そのまま', () => {
    expect(againstBestForAi({ kind: 'first' }, ALL_SHARED)).toEqual({ has: true, value: { kind: 'first' } });
    expect(againstBestForAi({ kind: 'first' }, without('runs'))).toEqual(NOT_SHARED);
  });

  it('余計な欄を持つ答えを渡しても、決まった欄だけを写す', () => {
    const paddedStanding = { ...standing, memo: 'char-z' };
    expect(JSON.stringify(routeStandingForAi(paddedStanding, ALL_SHARED))).not.toContain('char-z');
    const paddedFirst = { kind: 'first' as const, memo: 'char-z' };
    expect(JSON.stringify(againstBestForAi(paddedFirst, ALL_SHARED))).not.toContain('char-z');
    const paddedCompared = { ...against, memo: 'char-z' };
    expect(JSON.stringify(againstBestForAi(paddedCompared, without('characters')))).not.toContain('char-z');
  });

  it('もとの答えを、種類で絞っただけでは、見せる形として渡せない（型で止まる）', () => {
    // @ts-expect-error -- 中の実走の編成を、選びで絞っていない
    const leaked: ForAi<RouteStandingForAi> = onlyShared(['runs'], ALL_SHARED, standing);
    expect(leaked.has).toBe(true);
  });
});

describe('型と、写し方で止めること', () => {
  it('AIに見せる値は、ここの関数を通さずには、作れない', () => {
    // @ts-expect-error -- 選びを見ずに作った値は、AIに見せる値ではない
    const skipped: ForAi<typeof route> = has(route);
    expect(skipped.has).toBe(true);
  });

  it('種類を1つも挙げずには、通せない', () => {
    // @ts-expect-error -- 種類が空だと、いつも見せることになる
    const always = onlyShared([], without('runs', 'routes', 'characters', 'artifacts', 'wishes', 'plans'), 5);
    expect(always.has).toBe(true);
  });

  it('余計な欄を持つ値を渡しても、決まった欄だけを写す', () => {
    // 型の上では、手持ちのキャラとして通るが、聖遺物の欄も持っている値。
    const padded = { ...full, observedAt: AT, origin: 'imported' as const };
    const ownedView = ownedCharacterForAi(padded, without('artifacts'));
    expect(JSON.stringify(ownedView)).not.toContain('set-a');
    expect(Object.keys(shown(ownedView)).sort()).toEqual(['character', 'constellation', 'level', 'observedAt', 'origin', 'stats', 'talents', 'weapon']);

    const paddedRun = { ...withTeam, memo: 'char-z' };
    expect(JSON.stringify(runForAi(paddedRun, without('characters')))).not.toContain('char-z');
    const paddedBuild = { ...full, memo: 'set-z' };
    expect(JSON.stringify(characterBuildForAi(paddedBuild, without('artifacts')))).not.toContain('set-z');
    const paddedEquipment = { ...equipment, memo: 'char-z' };
    expect(JSON.stringify(characterEquipmentForAi(paddedEquipment, without('characters')))).not.toContain('char-z');
    const paddedScan = { ...scan, memo: 'char-z' };
    expect(JSON.stringify(artifactScanForAi(paddedScan, without('characters')))).not.toContain('char-z');
  });

  it('見せない答えは、書き換えられない（どの答えも、同じ1つを分け合っている）', () => {
    const hidden = runForAi(withTeam, without('runs'));
    expect(Object.isFrozen(hidden)).toBe(true);
  });
});
