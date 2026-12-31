import type { RunnerName } from '@eliterundb/domain';
import { describe, expect, it } from 'vitest';
import type { Holdings } from '../../store/records.ts';
import type { Seen } from '../../sync/device-sync.ts';
import { copyLines, copyRow, eraseLines, eraseRow, isEmpty, type Known, withdrawLines } from './leave-says.ts';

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

  const GOES = '消えるもの：ルート 12件・実走の記録 3件';
  const HERE = '残るもの：サーバーの写し・ほかの端末のデータ・公開の記録';
  const MAYBE = '残るもの：ほかの端末のデータ。サーバーの写しと、公開の記録も、まだあれば、残ります。';
  const DUE = '残るもの：ほかの端末のデータと、公開の記録。サーバーの写しは、1月3日（土）に消える予定です。';
  /** 退会では、公開の記録も消える。 */
  const LEFT = '残るもの：ほかの端末のデータ。サーバーの写しと、公開の記録は、1月3日（土）に消える予定です。';
  const BACK = '戻すには：作ったものは、サーバーの写しが残っていれば、同じアカウントでもう一度つなぐと、戻ります。';
  const NEVER = '戻すには：ほかに写しが無いので、戻せません。';
  const LATER = 'それも、1月3日（土）に消える予定です。';
  const [WHEN, IN] = [at(3, 0), { account: 'a1', erasing: null }];
  it.each<[string, Holdings | null, Known, string[]]>([
    ['つないだことが無い：戻せない', { ...MADE, trash: 1, stash: 2 }, IN, [`${GOES}・ごみ箱 1件・書き換わる前のもの 2件`, '残るもの：公開の記録だけ', NEVER]],
    ['つないだことが無く、ログインもしていない：公開の記録があるかは、分からない', MADE, { account: null, erasing: null }, [GOES, NEVER]],
    ['つないだことが無い、退会の手続き中の人：公開の記録も、消える', MADE, { ...IN, gone: { id: 'a1', dueAt: WHEN } }, [GOES, `残るもの：公開の記録だけ。${LATER}`, NEVER]],
    ['つないだことが無く、退会を選んで、いま離れた', MADE, { account: null, erasing: null, gone: { id: 'a1', dueAt: WHEN } }, [GOES, `残るもの：公開の記録だけ。${LATER}`, NEVER]],
    ['全部、届いている', LINKED, { ...IN, erasing: false }, [GOES, HERE, '戻すには：作ったものは、同じアカウントでもう一度つなぐと、戻ります。']],
    ['届いていない物がある', { ...LINKED, unsent: 2 }, IN, [GOES, HERE, '戻すには：まだ届いていない 2件は、戻せません。ほかは、同じアカウントでもう一度つなぐと、戻ります。']],
    ['どれも届いていない：戻る物は無い', { ...LINKED, unsent: 15 }, IN, [GOES, HERE, '戻すには：まだ届いていない 15件は、戻せません。']],
    ['写しも消える予定：戻るとは言わない', { ...LINKED, unsent: 2 }, { ...IN, erasing: { dueAt: WHEN } }, [GOES, DUE]],
    ['写しも消える予定（いつかは、まだ分からない）', LINKED, { ...IN, erasing: { dueAt: null } }, [GOES, '残るもの：ほかの端末のデータと、公開の記録。サーバーの写しは、消える予定です。']],
    ['退会の手続き中の人', LINKED, { ...IN, gone: { id: 'a1', dueAt: WHEN } }, [GOES, LEFT]],
    ['退会を選んで、いま離れた', LINKED, { account: null, erasing: null, gone: { id: 'a1', dueAt: WHEN } }, [GOES, LEFT]],
    // 写しが、いまあるかは、分からない。
    ['外された', { ...LINKED, link: link('cut') }, IN, [GOES, MAYBE, BACK]],
    ['外してある（写しを消す予約は、ほかの端末からも置ける）', { ...LINKED, link: link('off') }, { ...IN, erasing: false }, [GOES, MAYBE, BACK]],
    ['ログインしていない', { ...LINKED, unsent: 2 }, { account: null, erasing: null }, [GOES, MAYBE, '戻すには：まだ届いていない 2件は、戻せません。ほかは、サーバーの写しが残っていれば、同じアカウントでもう一度つなぐと、戻ります。']],
    // いま入っている人と、つないだ人が違う：いまの人の予約は、この端末の写しのことではない。
    ['ほかの人の物', LINKED, { account: 'b2', erasing: { dueAt: WHEN }, gone: { id: 'b2', dueAt: WHEN } }, [GOES, MAYBE, BACK.replace('同じ', '前につないだ')]],
    ['ほかの人が、退会を選んで離れた', LINKED, { account: null, erasing: null, gone: { id: 'b2', dueAt: WHEN } }, [GOES, MAYBE, BACK.replace('同じ', '前につないだ')]],
    ['作ったものは無い', { ...NOTHING, trash: 1, link: link('on') }, IN, ['消えるもの：ごみ箱 1件', HERE]],
    ['つないだだけ', { ...NOTHING, link: link('on') }, IN, ['消えるもの：作ったものは、まだありません', HERE]],
    ['保存を読めない', null, IN, ['消えるもの：このPCに保存したものの全部。いまは読めないので、数は分かりません。']],
  ])('窓：%s', (_what, held, known, says) => expect(words(eraseLines(held, 'このPC', known))).toEqual(says));

  it('種類が多ければ、多い順に4つと、残りの数', () => {
    const made = (['run', 'route', 'artifactScan', 'wishPool', 'routeDraft', 'ownedCharacter'] as const).map((kind, index) => ({ kind, count: 9 - index }));
    expect(words(eraseLines({ ...NOTHING, made }, 'このPC', IN))[0]).toBe('消えるもの：実走の記録 9件・ルート 8件・聖遺物の読み取り 7件・祈願の履歴 6件・ほか 9件');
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
      '残るもの：それぞれの端末のデータと、公開の記録',
      'すぐに：つないだ3台の、同期が止まります。',
      'いつ：1月3日（日）に消える予定です。それまでは、取り消せます。',
    ]);
    expect(words(copyLines(null, 0, at(27)))).toEqual(['消えるもの：いまログインしているアカウントの、サーバーの写し', '残るもの：それぞれの端末のデータと、公開の記録', 'いつ：1月3日（日）に消える予定です。それまでは、取り消せます。']);
  });
});

it('退会：届いていない数は、あるときだけ言う', () => {
  const kept = (unsent: number) => words(withdrawLines('このPC', unsent, at(27)))[1];
  expect(kept(0)).toBe('残るもの：このPCのデータ。ふたりの記録は、名前だけを外して、相方のために残します。');
  expect(kept(2)).toBe('残るもの：このPCのデータ（まだ届いていない 2件は、このPCだけに残ります）。ふたりの記録は、名前だけを外して、相方のために残します。');
  expect(words(withdrawLines('このPC', 0, at(27)))[3]).toBe('いつ：1月3日（日）に消える予定です。それまでにログインし直すと、取り消せます。');
});
