import { catalogOf, categoryOf, type CharacterKey, recordContentSchema, type WeaponKey } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { expect, test } from 'vitest';
import { fullName, weaponName } from '../../game/names.ts';
import { type Asked, changesOf, extrasOf, isCounted, longer, outlineOf, rejoined, renewed, rulesWord, sameFilm, type Waiting, type Whole } from './request-words.ts';

const catalog = catalogOf(CATALOG_BASE);
const row = (at: number, revision = 1) => ({ id: `r${at}`, askedAt: at, revision }) as Asked;
const page = (ats: readonly (number | Asked)[], next: string | null, total = 99): Waiting => ({ waiting: ats.map((at) => (typeof at === 'number' ? row(at) : at)), next, total });
const ids = ({ waiting }: Waiting) => waiting.map(({ id }) => id).join(' ');

test('一覧の続きは、後ろへ。同じ番号は、新しいほうに入れ替わる', () => {
  const all = longer(page([1, 2, 3], 'a'), page([row(3, 2), 4], 'b', 9));
  expect([ids(all), all.next, all.total, all.waiting[2]?.revision]).toEqual(['r1 r2 r3 r4', 'b', 9, 2]);
});

test('1枚めを読み直しても、手元の続きは残る。1枚めの範囲に無いものは、消える', () => {
  const was = page([1, 2, 3, 4, 5], 'c');
  const next = rejoined(was, page([1, 3], 'a', 7));
  expect([ids(next), next.next, next.total]).toEqual(['r1 r3 r4 r5', 'c', 7]);
  expect(rejoined(was, page([1, 3, 6], 'a')).next).toBe('a'); // 手元の続きを、越えた
  expect(rejoined(page([1, 2, 3], null), page([1, 2], 'a')).next).toBe('a'); // 終わりまで読んでいたが、そのあとに増えたかもしれない
  expect(ids(rejoined(was, page([1, 3], null)))).toBe('r1 r3'); // 全部が、1枚に入った
});

test('いまの全部の数を答えた一覧に並んでいた行だけが、確かに、数に入っている', () => {
  const counted = (all: Waiting) => all.waiting.filter((one) => isCounted(all, one)).map(({ id }) => id).join(' ');
  const next = rejoined(page([1, 2, 3, 4], 'c'), page([1, 2], 'a'));
  expect([counted(next), counted(longer(next, page([3, 4], 'b'))), counted(rejoined(longer(next, page([3, 4], 'b')), page([1, 2, 3, 4], null)))]).toEqual(['r1 r2', 'r3 r4', 'r1 r2 r3 r4']);
});

const category = categoryOf('solo', 'pui', { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false });
if (!category.has) throw new Error(category.why);
const member = { character: '10000089', level: null, constellation: 2, talents: { normal: null, skill: null, burst: null }, weapon: { weapon: '11513', level: null, refinement: 1 }, stats: null, artifacts: null };
const base = {
  rules: { kind: 'current', category: category.value, tools: null, blessing: false },
  gameVersion: '6.2', date: '2026-12-15', timing: { kind: 'total', totalMs: 1_234_560 }, measuredBy: null, loadExcludedMs: null,
  video: { kind: 'youtube', id: 'dQw4w9WgXcQ', startMs: null }, team: [member], route: null, tsurumi: null, description: null,
};
const content = (more: object = {}) => recordContentSchema.parse({ ...base, ...more });

test('直す申請は、違う所だけを、前と後で', () => {
  const was = content();
  expect(changesOf(catalog, was, content())).toEqual([]);
  const [who, weapon] = [fullName(catalog, '10000089' as CharacterKey), weaponName(catalog, '11513' as WeaponKey)];
  const now = content({ timing: { kind: 'splits', totalMs: 1_230_000, splits: [{ at: 1000, by: 'manual', loadMs: null }] }, description: '直した', team: [{ ...member, constellation: 3 }], tsurumi: { cycle: 'C', layout: null } });
  expect(changesOf(catalog, was, now)).toEqual([
    { what: 'タイム', was: '20:34.56', now: '20:30.00' },
    { what: '編成の1人め', was: `${who} 2凸・${weapon} R1`, now: `${who} 3凸・${weapon} R1` },
    { what: '説明', was: 'なし', now: '直した' },
    { what: '区切り', was: 'なし', now: 'あり' },
    { what: '鶴観の配置', was: 'なし', now: 'あり' },
  ]);
});

test('編成は、人数が同じなら、替わった人だけ。人数が違えば、全部', () => {
  const two = content({ team: [member, { ...member, constellation: 0 }] });
  expect(changesOf(catalog, two, content({ team: [member, { ...member, constellation: 6 }] })).map(({ what }) => what)).toEqual(['編成の2人め']);
  const [all, unknown] = [changesOf(catalog, content(), two), changesOf(catalog, two, content({ team: null }))];
  expect([all.map(({ what, was, now }) => [what, was.split('\n').length, now.split('\n').length]), unknown.map(({ now }) => now)]).toEqual([[['編成', 1, 2]], ['分からない']]);
});

test('中身を出さないものは、直したことだけを言う。動画は、始まりの位置だけなら、同じ動画', () => {
  const at = (ms: number) => content({ timing: { kind: 'splits', totalMs: 1_234_560, splits: [{ at: ms, by: 'manual', loadMs: null }] }, video: { ...base.video, startMs: ms } });
  expect(changesOf(catalog, at(1000), at(2000))).toEqual([
    { what: '動画の中の、始まり', was: '0:01.00', now: '0:02.00' },
    { what: '区切り', was: '前の中身', now: '直した中身' },
  ]);
  expect(sameFilm(outlineOf(at(1000)), outlineOf(at(2000)))).toBe(true);
  expect(sameFilm(outlineOf(content()), outlineOf(content({ video: { ...base.video, id: 'aaaaaaaaaaa' } })))).toBe(false);
});

test('ふつうの字では同じに見える違いも、違いとして出す', () => {
  const [time, start, load] = [(ms: number) => ({ timing: { kind: 'total', totalMs: ms } }), (ms: number) => ({ video: { ...base.video, startMs: ms } }), (ms: number) => ({ loadExcludedMs: ms })];
  expect([time, start, load].map((of) => changesOf(catalog, content(of(1_204_340)), content(of(1_204_345))))).toEqual(['タイム', '動画の中の、始まり', 'ロード除外'].map((what) => [{ what, was: '20:04.340', now: '20:04.345' }]));
  // 手元の表に無い物どうし（名前は、どちらも同じ字になる）・打った字が「無い」の字と同じ。
  const armed = (weapon: string) => ({ team: [{ ...member, weapon: { ...member.weapon, weapon } }] });
  const [was, now] = ['前の中身', '直した中身'];
  expect(changesOf(catalog, content(armed('19998')), content(armed('19999')))).toEqual([{ what: '編成の1人め', was, now }]);
  expect(changesOf(catalog, content({ team: [{ ...member, character: '10000998' }] }), content({ team: [{ ...member, character: '10000999' }] }))).toEqual([{ what: '編成の1人め', was, now }]);
  expect(changesOf(catalog, content({ description: 'なし' }), content())).toEqual([{ what: '説明', was, now }]);
  expect(changesOf(catalog, content({ gameVersion: '分からない' }), content({ gameVersion: null }))).toEqual([{ what: 'ゲームの版', was, now }]);
});

test('1件の全部のほうが新しければ、一覧の1行も、それに合わせる。古いか、もう無ければ、そのまま', () => {
  const one = { ...row(1), approvable: false, sameVideo: false } as Asked;
  const whole = (revision: number) => ({ owner: null, sameVideo: [{ kind: 'record', id: 'r9' }], request: { revision, askedAt: 99, content: content({ description: '直した' }) } }) as unknown as Whole;
  expect(renewed(one, whole(2))).toMatchObject({ id: 'r1', revision: 2, askedAt: 99, description: '直した', sameVideo: true, approvable: false });
  expect([renewed(one, whole(1)), renewed(one, { ...whole(2), request: null }), renewed(one, null)]).toEqual([one, one, one]);
});

test('ほかに出すものは、あるものだけ。添えたばかりのルートも、数える', () => {
  expect(extrasOf(content(), false)).toEqual([]);
  expect(extrasOf(content({ loadExcludedMs: 1_200_000 }), true)).toEqual(['ロード除外 20:00.00', 'ルート']);
  expect(extrasOf(content({ team: [{ ...member, level: 90, artifacts: { kind: 'pieces', pieces: [] } }] }), false)).toEqual(['聖遺物など']);
});

test('決まりは、部門に、選んだことを添える', () => {
  expect(rulesWord(content().rules)).toMatch(/・加護なし$/);
  expect(rulesWord({ kind: 'legacy', label: 'Cost 16' } as never)).toContain('Cost 16');
});
