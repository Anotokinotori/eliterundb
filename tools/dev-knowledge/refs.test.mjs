import test from 'node:test';
import assert from 'node:assert/strict';
import { dkRefs, knowledgeRefs, sections } from './refs.mjs';

test('Knowledge の番号を、省いた書き方も開いて読む', () => {
  assert.deepEqual(knowledgeRefs('（AAA-DEC-0001・0002@r3〜0004）'), ['AAA-DEC-0001', 'AAA-DEC-0002@r3', 'AAA-DEC-0004']);
  // 項目の番号をはさんでも、後ろの省いた番号を落とさない
  assert.deepEqual(knowledgeRefs('AAA-DEC-0051@r2 の5・0055'), ['AAA-DEC-0051@r2', 'AAA-DEC-0055']);
  assert.deepEqual(knowledgeRefs('AAA-DEC-0010の2〜4・0011'), ['AAA-DEC-0010', 'AAA-DEC-0011']);
  // 項目の番号は、決定の番号と取り違えない
  assert.deepEqual(knowledgeRefs('AAA-DEC-0018 の1・9、BB2-DEC-0008@r2'), ['AAA-DEC-0018', 'BB2-DEC-0008@r2']);
  assert.deepEqual(knowledgeRefs('AAA-DEC-0019 の4〜6 と 2026 年'), ['AAA-DEC-0019']);
});

// 試験の中の番号が、本物の決め事への参照として確かめられないように、文字を組み立てて作る。
const dk = (n, rev = '') => `DK-${String(n).padStart(4, '0')}${rev}`;

test('決め事の番号は、範囲も開く', () => {
  assert.deepEqual([...dkRefs(`${dk(2)}〜${dk(5)} と ${dk(14, '@r2')}`)], [dk(2), dk(3), dk(4), dk(5), dk(14)]);
});

test('文書を、決め事の節とその外に分ける', () => {
  const s = sections(['# 題', '前書き AAA-DEC-0001', `### ${dk(1)} 一つ目`, '- 本文', `### ${dk(2, '@r2')} 二つ目`, '- 本文', '## 別の節', '外の文'].join('\n'));
  assert.deepEqual(
    s.map((x) => [x.dk, x.rev, x.line]),
    [
      [null, '', 1],
      [dk(1), '', 3],
      [dk(2), '@r2', 5],
      [null, '', 7],
    ],
  );
});
