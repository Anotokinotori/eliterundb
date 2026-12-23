// 管理者の道具の、頭の使い方が、貼る中身の写し元を、使うサイトに載っている版の、そのファイルに決めているか（DK-0072・DK-0032）。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// コンソールに貼る道具は、どれも .js（試験は .mjs）。名前の付け方が違う道具も、拾う。
const tools = readdirSync(here).filter((name) => name.endsWith('.js'));

/** 使い方の 2。どの道具でも、ファイルの名前のほかは、同じ文。 */
const source = (name) =>
  [
    '//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、',
    `//      \`https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/${name}\` を開いて、中身を写す`,
    '//      （main の今の版と、手元の写しのファイルは、使わない）。',
  ].join('\n');

/** 頭の注釈（はじめの、// で始まる行の続き）。 */
function head(name) {
  const lines = readFileSync(join(here, name), 'utf8').split(/\r?\n/);
  return lines.slice(0, lines.findIndex((line) => !line.startsWith('//'))).join('\n');
}

test('道具が、ある', () => assert.ok(tools.length >= 4, tools.join('・')));

for (const name of tools) {
  test(`${name}：写し元は、使うサイトに載っている版の、そのファイルだけ`, () => {
    const usage = head(name);
    assert.equal(usage.split(source(name)).length, 2);
    // ほかの写し元が、残っていない。
    const rest = usage.replace(source(name), '');
    assert.doesNotMatch(rest, /\bmain\b|github\.com/i);
  });
}
