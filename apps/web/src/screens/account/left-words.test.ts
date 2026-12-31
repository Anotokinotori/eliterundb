import { catalogOf, type PublishItem } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { type JsonObject, SYNC_KINDS, type SyncKindName } from '@eliterundb/sync';
import { describe, expect, it } from 'vitest';
import { KEEPING } from '../../store/sync-store.ts';
import { isMissed, KEPT_DAYS, type Leftover, leftWords, STUCK } from './left-words.ts';

const CATALOG = catalogOf(CATALOG_BASE);
const AT = new Date(2026, 11, 20, 8, 5).getTime();
const WAS = new Date(2026, 10, 3, 21, 30).getTime();
const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const TWO = '6fa459ea-ee8a-4ca4-894e-db77e160355e';
const PIECE = { set: '15006', slot: 'circlet', rarity: 5, level: 20, main: { stat: 'critRate', value10: 311 }, subs: [{ stat: 'critDamage', value10: 210 }] };
const RUN = {
  id: ID,
  date: '2026-12-05',
  startedAt: null,
  route: null,
  outcome: 'finished',
  source: 'entered',
  timing: { kind: 'total', totalMs: 1_966_210 },
  kills: null,
  tsurumi: { cycle: null, layout: null, entered: null, fullRound: null },
  team: null,
};
const DRAFT = { id: ID, origin: 'own', base: null, name: '北まわり', createdAt: WAS, stops: [] };

type Change = { why?: Leftover['why']; now?: object | null; whole?: boolean };
const row = (kind: SyncKindName, value: object, { why = 'here', now = null, whole }: Change = {}) =>
  ({ n: 1, at: AT, kind, id: 'x', value, now, why, ...(whole !== undefined && { whole }) }) as unknown as Leftover;
const said = (...given: Parameters<typeof row>) => {
  const { name, more } = leftWords(row(...given), CATALOG);
  return [name, more];
};
const GONE = '12月20日 8:05 に消した';

describe('残っている物の呼び名', () => {
  it.each<[SyncKindName, object, string]>([
    ['route', { id: ID, name: 'いつものルート', currentVersion: TWO, createdAt: WAS }, 'いつものルート'],
    ['routeVersion', { id: ID, route: TWO, parent: null, createdAt: WAS, stops: [] }, '11月3日 21:30の版'],
    ['routeDraft', DRAFT, '北まわり'],
    ['run', RUN, '12月5日の実走 32:46.21'],
    ['referenceSegment', { id: ID, from: 'own', route: ID, version: TWO, first: 0, last: 1, note: '北の崖を先に\n入れ替えられそう', createdAt: WAS }, '北の崖を先に'],
    ['enteredArtifact', { id: ID, piece: PIECE, observedAt: WAS }, '燃え盛る炎の魔女（理の冠）'],
    ['ownedCharacter', { character: '10000106', level: 90, constellation: 2, talents: { normal: 1, skill: 9, burst: 10 }, weapon: { weapon: '11401', level: 90, refinement: 1 }, stats: null, observedAt: WAS, origin: 'entered' }, 'Mavuika'],
    ['characterEquipment', { character: '10000106', artifacts: { kind: 'pieces', pieces: [] }, observedAt: WAS, origin: 'entered' }, 'Mavuika'],
    ['artifactScan', { observedAt: WAS, pieces: [] }, '11月3日 21:30の読み取り'],
    ['publishChoices', { route: false, artifacts: true }, 'ルート・聖遺物'],
  ])('%s', (kind, value, name) => {
    expect(SYNC_KINDS[kind].idOf(value as JsonObject), '見本が、種類の形に合う').not.toBeNull();
    const [got, more] = said(kind, value);
    expect(got).toBe(name);
    expect(more).toMatch(new RegExp(` · ${GONE}$`));
  });
  it('祈願は、種類ごとの呼び名', () => {
    expect(said('wishPool', { pool: 'chronicled' })).toEqual(['集録', `祈願の履歴 · ${GONE}`]);
  });

  it('値から呼べない物は、種類の名前だけ', () => {
    expect(said('routeDraft', { ...DRAFT, name: null })).toEqual(['ルートの下書き', GONE]);
    expect(said('publishChoices', {})[0]).toBe('公開する項目の選び');
    expect(said('firstTimes', {})[0]).toBe('はじめての印');
    // 前の形の値でも、並びは止まらない。
    expect(said('run', { date: 5 })).toEqual(['実走の記録', GONE]);
  });
  it('表に無いキャラ・長いメモ', () => {
    expect(said('ownedCharacter', { character: 'new-one' })[0]).toBe('不明なキャラ');
    expect(said('referenceSegment', { note: '長'.repeat(40) })[0]).toBe('長'.repeat(40));
    expect(said('referenceSegment', { note: '長'.repeat(41) })[0]).toBe(`${'長'.repeat(40)}…`);
    // 2つの符号で1字（か＋濁点）は、途中で切らない。
    expect(said('referenceSegment', { note: `${'長'.repeat(39)}\u304b\u3099長` })[0]).toBe(`${'長'.repeat(39)}\u304b\u3099…`);
  });

  it('書き換わった項目だけの行は、ほかの項目を、いまの値から補う', () => {
    const lost = { why: 'lost', whole: false } as const;
    expect(said('run', { kills: 400 }, { ...lost, now: RUN })).toEqual(['12月5日の実走 32:46.21', '実走の記録の一部 · 12月20日 8:05 に、ほかの端末の変更と重なって、入らなかった']);
    expect(said('routeDraft', { name: '前の名前' }, { ...lost, now: DRAFT })[0]).toBe('前の名前');
    expect(said('run', { kills: 400 }, lost)[0]).toBe('実走の記録の一部');
    // 公開する項目は、負けた項目だけを言う。
    const choices = { route: true, splits: false } satisfies Partial<Record<PublishItem, boolean>>;
    expect(said('publishChoices', { tsurumi: false }, { ...lost, now: choices })).toEqual(['鶴観の配置', expect.stringMatching(/^公開する項目の選び · /)]);
    // 丸ごとの行には、いまの値を混ぜない。
    expect(said('routeDraft', { ...DRAFT, name: null }, { why: 'replaced', whole: true, now: DRAFT })[0]).toBe('ルートの下書き');
  });
});

describe('いつ・なぜ残っているか', () => {
  it.each<[Leftover['why'], string, boolean]>([
    ['here', 'に消した', false],
    ['elsewhere', 'に、ほかの端末で消した', false],
    ['gone', 'に、ほかの端末で消してあったので、入らなかった', true],
    ['lost', 'に、ほかの端末の変更と重なって、入らなかった', true],
    ['replaced', 'に、ほかの端末で書き換わる前の中身', false],
    ['restored', 'に、戻して書き換わる前の中身', false],
  ])('%s', (why, words, missed) => {
    const one = row('routeDraft', DRAFT, { why });
    expect(leftWords(one, CATALOG).more).toBe(`ルートの下書き · 12月20日 8:05 ${words}`);
    expect(isMissed(one)).toBe(missed);
  });
  it('消したのに、いまもある物は、そう言う（書き換わる前の物は、あるのがふつうなので、言わない）', () => {
    expect(said('routeDraft', DRAFT, { now: DRAFT })[1]).toBe(`ルートの下書き · ${GONE}。いまも、残っている`);
    expect(said('routeDraft', DRAFT, { why: 'replaced', whole: true, now: DRAFT })[1]).not.toContain('いまも');
  });
  it('画面で言う日数は、残す日数と同じ', () => expect(KEPT_DAYS * 24 * 60 * 60_000).toBe(KEEPING.ms));
  it('戻せない訳は、どれも違う文。あとで戻せるのは、もとの1件が無いときだけ', () => {
    expect(new Set(Object.values(STUCK).map(({ says }) => says)).size).toBe(4);
    expect(Object.entries(STUCK).filter(([, { again }]) => again).map(([why]) => why)).toEqual(['absent']);
  });
});
