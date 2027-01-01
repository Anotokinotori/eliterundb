import { ADMIN_ACTIONS } from '@eliterundb/api-contract';
import { expect, test } from 'vitest';
import { ACTIONS, actionOf, byDay, dayWord, joined, type Log, type LogEntry, longer, targetsOf } from './log-words.ts';
import { lengthOf, oneLine, wrongIn } from './one-line.ts';

const row = (id: number, more: Partial<LogEntry> = {}): LogEntry => ({ id, at: 0, actor: 'a', action: 'grant', accountId: null, discordId: null, endsAt: null, subject: null, ...more });
const at = (...of: [number, number, number, number?, number?]) => new Date(...of).getTime();

test('操作の言葉：どれも1つずつ。その人の入れ物へ命じた6つは、「頼んだ」で終わり、ほかは、そう言わない', () => {
  const words = Object.values(ACTIONS);
  expect([words.length, new Set(words).size]).toEqual([ADMIN_ACTIONS.length, ADMIN_ACTIONS.length]);
  expect(ADMIN_ACTIONS.filter((action) => ACTIONS[action].includes('頼んだ'))).toEqual(['device-unlink', 'copy-erase', 'copy-keep', 'sync-hold', 'sync-release', 'copy-restore']);
  expect([actionOf('lift'), actionOf('gone'), actionOf('toString')]).toEqual(['利用の停止を外した', 'gone', 'toString']);
});

test.each<[string, Partial<LogEntry>, readonly object[]]>([
  ['アカウント', { accountId: 'acc' }, [{ word: 'アカウント', code: 'acc' }]],
  ['相手の無い操作', { action: 'post-limit-on' }, []],
  ['番号の消えた行', { action: 'lift' }, [{ word: 'Discord の番号は、もう消してあります' }]],
  ['期限のある停止', { action: 'suspend', discordId: '123', endsAt: at(2001, 0, 3, 9, 5) }, [{ word: 'Discord', code: '123' }, { word: '2001年1月3日（水） 9:05 まで' }]],
  ['番号の付け替え', { action: 'number-attach', accountId: 'acc', discordId: '123' }, [{ word: 'アカウント', code: 'acc' }, { word: 'Discord', code: '123' }]],
  ['記録', { action: 'record-hide', subject: 'record:abc', accountId: 'acc' }, [{ word: '記録', code: 'abc' }, { word: 'アカウント', code: 'acc' }]],
  ['走者', { action: 'runner-link', subject: 'runner:abc' }, [{ word: '走者', code: 'abc' }]],
  ['ゲームの表', { action: 'catalog-decline', subject: 'artifactSet:15001' }, [{ word: '聖遺物のセット', code: '15001' }]],
  ['金数の分け', { action: 'catalog-cost', subject: 'weapon:11509:standard5' }, [{ word: '武器（恒常の★5）', code: '11509' }]],
  ['敵の種類', { action: 'map-kinds', subject: '3' }, [{ word: '3回め' }]],
  ['止めた物', { action: 'site-stop', subject: 'map' }, [{ word: '地図' }]],
  ['知らせ', { action: 'notice-clear', subject: 'closing' }, [{ word: '終わる予定' }]],
  ['見た所まで', { action: 'src-seen', subject: `src:${at(2026, 6, 3, 14, 20)}` }, [{ word: '7月3日 14:20 の分まで' }]],
  ['知らない形', { action: 'gone', subject: 'odd' }, [{ code: 'odd' }]],
  ['知らない種類', { action: 'gone', subject: 'new:1:cost' }, [{ word: 'new（cost）', code: '1' }]],
])('相手：%s', (_, more, want) => {
  expect(targetsOf(row(1, more))).toEqual(want);
});

test('日ごとに、0時で分ける。並びは、そのまま。今年でなければ、年も', () => {
  const now = at(2027, 0, 2, 12);
  const list = [row(4, { at: at(2027, 0, 2, 0, 0) }), row(3, { at: at(2027, 0, 1, 23, 59) }), row(2, { at: at(2027, 0, 1) }), row(1, { at: at(2026, 11, 31, 23, 59) })];
  expect(byDay(list, now).map(({ day, entries }) => [day, entries.map(({ id }) => id)])).toEqual([['1月2日（土）', [4]], ['1月1日（金）', [3, 2]], ['2026年12月31日（木）', [1]]]);
  expect(dayWord(at(2027, 11, 31), now)).toBe('12月31日（金）');
  // 0時をまたいで、行の番号と時刻が逆でも、見出しは1日に1つ。新しい日が上。
  const crossed = [row(4, { at: at(2027, 0, 1, 23, 59) }), row(3, { at: at(2027, 0, 2, 0, 1) }), row(2, { at: at(2027, 0, 1, 23, 58) }), row(1, { at: at(2027, 0, 1, 23, 57) })];
  expect(byDay(crossed, now).map(({ day, entries }) => [day, entries.map(({ id }) => id)])).toEqual([['1月2日（土）', [3]], ['1月1日（金）', [4, 2, 1]]]);
});

const log = (from: number, to: number, more: boolean): Log => ({ entries: Array.from({ length: from - to + 1 }, (_, i) => row(from - i)), more });
const ids = ({ entries, more }: Log) => [entries.map(({ id }) => id), more];

test('読み直した1枚を、手元の分につなぐ：抜けも、重なりも無い。1枚より多く増えていたら、はじめから', () => {
  expect(ids(joined(log(6, 1, false), log(8, 5, true)))).toEqual(ids(log(8, 1, false))); // 読み足した分が、残る
  expect(ids(joined(log(6, 1, false), log(9, 6, true)))).toEqual(ids(log(9, 1, false))); // 手元の先頭が、1枚の終わり
  expect(ids(joined(log(6, 1, false), log(10, 7, true)))).toEqual(ids(log(10, 7, true))); // あいだは無いが、つながっているとは分からない
  expect(ids(joined(log(6, 3, true), log(6, 3, true)))).toEqual(ids(log(6, 3, true)));
  expect(ids(joined(log(2, 1, false), log(4, 1, false)))).toEqual(ids(log(4, 1, false)));
  expect(ids(joined(log(0, 1, false), log(2, 1, false)))).toEqual(ids(log(2, 1, false)));
  // 読み直した分のほうを使う（番号の欄が、空になっていることがある）。
  expect(joined({ entries: [row(1, { discordId: '123' })], more: false }, log(1, 1, false)).entries[0]?.discordId).toBeNull();
});

test('続きの1枚を、足す。待つあいだに、手元の終わりが替わっていたら、足さない', () => {
  expect(ids(longer(log(6, 4, true), 4, log(3, 1, false)))).toEqual(ids(log(6, 1, false)));
  expect(ids(longer(log(9, 7, true), 4, log(3, 1, false)))).toEqual(ids(log(9, 7, true)));
});

test('知らせの文を、1行に整える。ほかの字は、替えない', () => {
  expect(['  a  b ', 'a\nb', 'a \r\n\r\n　b\n', '\ta\tb', 'a\u2028b\u0085c', '\n \n', '<b>&amp;</b>'].map(oneLine)).toEqual(['a  b', 'a b', 'a b', 'a b', 'a b c', '', '<b>&amp;</b>']);
  expect([lengthOf('あ😀'), lengthOf('')]).toEqual([2, 0]);
});

test.each<[string, string, string | null, string | null]>([
  ['空', '', null, '文を書いてください。'],
  ['200字', 'あ'.repeat(200), null, null],
  ['絵文字で200字', '😀'.repeat(200), null, null],
  ['201字', '😀'.repeat(201), null, '200字までです。あと 1字、減らしてください。'],
  ['見えない字', 'a\u200bb', null, '出せない字が入っています（目に見えない字など）。その字を消してください。'],
  ['つないだ絵文字', '👨‍👩‍👧', null, null],
  ['同じ文', 'a', 'a', 'いま出ている文と、同じです。'],
  ['ちがう文', 'a', 'b', null],
])('出せるか：%s', (_, text, now, want) => {
  expect(wrongIn(text, now)).toBe(want);
});
