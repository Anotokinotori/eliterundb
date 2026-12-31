import type { RunnerName } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import type { Holdings } from '../../store/records.ts';
import type { Seen } from '../../sync/device-sync.ts';
import { copyLines, copyRow, eraseLines, eraseRow, isEmpty, withdrawLines } from './leave-says.ts';

const NOTHING: Holdings = { made: [], unsent: 0, trash: 0, stash: 0, link: null };
const MADE: Holdings = { ...NOTHING, made: [{ kind: 'route', count: 12 }, { kind: 'run', count: 3 }], unsent: 15 };
const link = (phase: 'on' | 'off' | 'cut') => ({ account: 'a1', phase });
const LINKED: Holdings = { ...MADE, unsent: 0, link: link('on') };
const at = (day: number, month = 11) => new Date(2026, month, day, 9).getTime();
const words = (lines: readonly (readonly [string, string])[]) => lines.map((line) => line.join('：'));

describe('この端末のデータを消す', () => {
  it.each<[string, Holdings | null, string]>([
    ['何も無い', NOTHING, 'まだ、何もありません'],
    ['つないだことが無い', MADE, '作ったものも、ごみ箱も、全部消えます。ほかに写しが無いので、戻せません。'],
    ['つないである', LINKED, '作ったものも、ごみ箱も、全部消えます。サーバーの写しは、消しません。'],
    ['保存を読めない（写しが無い、とは言わない）', null, '作ったものも、ごみ箱も、全部消えます。サーバーの写しは、消しません。'],
  ])('行：%s', (_what, held, says) => expect(eraseRow(held)).toBe(says));

  it('ごみ箱や、つないだ覚えだけでも、何も無いとは言わない', () => {
    expect([NOTHING, { ...NOTHING, trash: 1 }, { ...NOTHING, stash: 1 }, { ...NOTHING, link: link('off') }].map(isEmpty)).toEqual([true, false, false, false]);
  });

  it.each<[string, Holdings | null, Seen['erasing'], string[]]>([
    ['つないだことが無い：戻せない', { ...MADE, trash: 1, stash: 2 }, null, ['消えるもの：ルート 12件・実走の記録 3件・ごみ箱 1件・書き換わる前のもの 2件', '残るもの：ありません。このPCだけにあるので、戻せません。']],
    ['全部、届いている', LINKED, false, ['消えるもの：ルート 12件・実走の記録 3件', '残るもの：サーバーの写しと、ほかの端末のデータ', '戻すには：作ったものは、同じアカウントでもう一度つなぐと、戻ります。']],
    ['届いていない物がある', { ...LINKED, unsent: 2 }, null, ['消えるもの：ルート 12件・実走の記録 3件', '残るもの：サーバーの写しと、ほかの端末のデータ', '戻すには：まだ届いていない 2件は、戻せません。ほかは、同じアカウントでもう一度つなぐと、戻ります。']],
    ['外された：写しが残っているかは、分からない', { ...LINKED, link: link('cut') }, null, ['消えるもの：ルート 12件・実走の記録 3件', '残るもの：サーバーの写しと、ほかの端末のデータ', '戻すには：作ったものは、サーバーの写しが残っていれば、同じアカウントでもう一度つなぐと、戻ります。']],
    ['写しも消える予定：戻るとは言わない', { ...LINKED, unsent: 2 }, { dueAt: at(3, 0) }, ['消えるもの：ルート 12件・実走の記録 3件', '残るもの：ほかの端末のデータ。サーバーの写しは、1月3日（土）に消える予定です。']],
    ['写しも消える予定（いつかは、まだ分からない）', LINKED, { dueAt: null }, ['消えるもの：ルート 12件・実走の記録 3件', '残るもの：ほかの端末のデータ。サーバーの写しは、消える予定です。']],
    ['作ったものは無い', { ...NOTHING, trash: 1, link: link('on') }, null, ['消えるもの：ごみ箱 1件', '残るもの：サーバーの写しと、ほかの端末のデータ']],
    ['つないだだけ', { ...NOTHING, link: link('on') }, null, ['消えるもの：作ったものは、まだありません', '残るもの：サーバーの写しと、ほかの端末のデータ']],
    ['保存を読めない', null, null, ['消えるもの：このPCに保存したものの全部。いまは読めないので、数は分かりません。']],
  ])('窓：%s', (_what, held, erasing, says) => expect(words(eraseLines(held, 'このPC', erasing))).toEqual(says));

  it('種類が多ければ、多い順に4つと、残りの数', () => {
    const made = (['run', 'route', 'artifactScan', 'wishPool', 'routeDraft', 'ownedCharacter'] as const).map((kind, index) => ({ kind, count: 9 - index }));
    expect(words(eraseLines({ ...NOTHING, made }, 'このPC', null))[0]).toBe('消えるもの：実走の記録 9件・ルート 8件・聖遺物の読み取り 7件・祈願の履歴 6件・ほか 9件');
  });
});

describe('サーバーの写しを消す', () => {
  const SEEN: Seen = { devices: null, full: false, erasing: null };
  const ROW = { device: 'd', linkedAt: 0, traits: null, here: false } as unknown as NonNullable<Seen['devices']>[number];
  const CAN = 'どの端末の同期も止まり、7日後に消えます。端末のデータは、残ります。';
  it.each<[string, Parameters<typeof copyRow>[0], Partial<Seen>, string, string | null]>([
    ['まだ読んでいない：あるかは分からないので、押せる', 'none', {}, CAN, 'erase'],
    ['つないだ端末がある', 'none', { devices: [ROW] }, CAN, 'erase'],
    ['つないだ端末は無いが、この端末は、つないだことがある', 'off', { devices: [] }, CAN, 'erase'],
    ['つないだことも、つないだ端末も無い', 'none', { devices: [] }, 'つないだ端末は、ありません。前に使った端末の写しを消すには、先に、このPCをつないでください。', null],
    ['予約がある', 'cut', { erasing: { dueAt: at(30) } }, '12月30日（水）に消える予定です。それまでは、取り消せます。', 'keep'],
    ['予約がある（いつかは、まだ分からない）', 'none', { devices: [], erasing: { dueAt: null } }, '消える予定です。それまでは、取り消せます。', 'keep'],
  ])('行：%s', (_what, phase, seen, says, does) => expect(copyRow(phase, { ...SEEN, ...seen }, 'このPC')).toEqual({ says, does }));

  it('窓：だれの写しか・何台が止まるか・いつ消えるか', () => {
    expect(words(copyLines({ ja: 'かなで', romaji: 'Kanade' } as RunnerName, 3, at(27)))).toEqual([
      '消えるもの：「かなで」（Kanade）のアカウントの、サーバーの写し',
      '残るもの：それぞれの端末のデータ',
      'すぐに：つないだ3台の、同期が止まります。',
      'いつ：1月3日（日）に消える予定です。それまでは、取り消せます。',
    ]);
    expect(words(copyLines(null, 0, at(27)))).toEqual(['消えるもの：いまログインしているアカウントの、サーバーの写し', '残るもの：それぞれの端末のデータ', 'いつ：1月3日（日）に消える予定です。それまでは、取り消せます。']);
  });
});

it('退会：届いていない数は、あるときだけ言う', () => {
  const kept = (unsent: number) => words(withdrawLines('このPC', unsent, at(27)))[1];
  expect(kept(0)).toBe('残るもの：このPCのデータ。ふたりの記録は、名前だけを外して、相方のために残します。');
  expect(kept(2)).toBe('残るもの：このPCのデータ（まだ届いていない 2件は、このPCだけに残ります）。ふたりの記録は、名前だけを外して、相方のために残します。');
  expect(words(withdrawLines('このPC', 0, at(27)))[3]).toBe('いつ：1月3日（日）に消える予定です。それまでにログインし直すと、取り消せます。');
});
