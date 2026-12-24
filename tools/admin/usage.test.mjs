// 管理者の道具の、頭の使い方が、貼る中身の写し元を、使うサイトに載っている版の、そのファイルに決めているか（DK-0072・DK-0032）。
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
/** この置き場所の、全部のファイルとフォルダ（下のフォルダの中も）。 */
const all = readdirSync(here, { recursive: true }).map((name) => name.replaceAll('\\', '/')).sort();
// コンソールに貼る道具は、どれも、この置き場所のすぐ下の .js。
const tools = all.filter((name) => name.endsWith('.js'));

/** 使い方の 2。どの道具でも、ファイルの名前のほかは、同じ文。 */
const source = (name) =>
  [
    '//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、',
    `//      \`https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/${name}\` を開いて、中身を写す`,
    '//      （main の今の版と、手元の写しのファイルは、使わない）。',
  ].join('\n');

/** 頭の注釈（はじめの、// で始まる行の続き）。 */
function head(text) {
  const lines = text.split('\n');
  return lines.slice(0, lines.findIndex((line) => !line.startsWith('//'))).join('\n');
}

test('道具が、ある', () => assert.ok(tools.length >= 4, tools.join('・')));

test('道具と、その試験のほかは、置いていない（形の違う道具が、下の確かめから漏れない）', () => {
  assert.deepEqual(all.filter((name) => !/^[a-z0-9-]+(?:\.js|\.test\.mjs)$/.test(name)), []);
});

for (const name of tools) {
  test(`${name}：写し元は、使うサイトに載っている版の、そのファイルだけ`, () => {
    const text = readFileSync(join(here, name), 'utf8').replaceAll('\r\n', '\n');
    assert.equal(head(text).split(source(name)).length, 2);
    // ほかの写し元が、頭の残りにも、頭のあとの注釈にも、書いていない。注釈でない所では、住所だけを見る（`main` は、画面の部品の名前にもある）。
    const rest = text.replace(source(name), '');
    const notes = [...rest.matchAll(/\/\/.*|\/\*[^]*?\*\//g)].map(([note]) => note).join('\n');
    assert.doesNotMatch(notes, /\bmain\b|github|手元の写し/i);
    assert.doesNotMatch(rest, /github/i);
  });
}
