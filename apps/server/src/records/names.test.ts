import { DAY_MS } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import type { Insider } from '../login/admit.ts';
import { migrate, type SharedDb } from '../shared/db.ts';
import { everything, forgetRecords, named, nameLike, NOW, personOf } from './fake-records.ts';
import { nameRunner } from './names.ts';
import { NAMES_PER_DAY } from './rules.ts';

// 走者の名前を、本人が決める所の、書かないときと、1日の数（DK-0149）。共有のデータは、試験の実行環境の D1（手元の入れ物）。

const db: SharedDb = env.DB;
const HOUR = 60 * 60 * 1000;
let me: Insider;

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
  me = await personOf(db, 'acc-1', '1');
});

/** 何も変わらずに、その答えになる。 */
async function unchanged(work: () => Promise<unknown>, answer: unknown): Promise<void> {
  const before = await everything(db);
  expect(await work()).toStrictEqual(answer);
  expect(await everything(db)).toBe(before);
}
const row = async () => (await db.prepare(`SELECT ja, romaji, made_at, named_on, named FROM runners WHERE account_id = 'acc-1'`).first()) ?? null;

test('今と同じ名前なら、何も書かない（何度でも）。日本語名だけ・ローマ字だけが違えば、変わる', async () => {
  const name = nameLike('Aki');
  const runner = await named(db, me, name);
  for (let n = 0; n <= NAMES_PER_DAY; n++) await unchanged(() => nameRunner(db, me, name, NOW + 1), { runner });
  const other = { ...name, ja: nameLike('Bun').ja };
  expect(await nameRunner(db, me, other, NOW + 1)).toStrictEqual({ runner: { id: runner.id, name: other } });
  expect(await nameRunner(db, me, nameLike('Bun'), NOW + 1)).toStrictEqual({ runner: { id: runner.id, name: nameLike('Bun') } });
  expect(await row()).toStrictEqual({ ...nameLike('Bun'), made_at: NOW, named_on: '2027-01-15', named: 2 });
});

test('変えるのは、1日に 5 回まで（はじめて決めるのは、数えない）。次の日（日本時間の朝5時から）は、また変えられる。ほかの人の分は、数えない', async () => {
  expect(NAMES_PER_DAY).toBe(5);
  await named(db, me, nameLike('First'));
  const letters = ['A', 'B', 'C', 'D', 'E'];
  for (const letter of letters) expect(await nameRunner(db, me, nameLike(letter), NOW), letter).toHaveProperty('runner');
  await unchanged(() => nameRunner(db, me, nameLike('F'), NOW), { refused: 'today' });
  await unchanged(() => nameRunner(db, me, nameLike('F'), NOW + 12 * HOUR - 1), { refused: 'today' });
  // 今と同じ名前なら、断らない。
  await unchanged(async () => 'runner' in (await nameRunner(db, me, nameLike('E'), NOW)), true);
  const other = await personOf(db, 'acc-2', '2');
  await named(db, other, nameLike('Aki'));
  await named(db, other, nameLike('Bun'));
  expect(await nameRunner(db, me, nameLike('F'), NOW + 12 * HOUR)).toHaveProperty('runner');
  expect(await row()).toMatchObject({ romaji: 'F', named_on: '2027-01-16', named: 1 });
  for (const letter of letters.slice(1)) await named(db, me, nameLike(letter), NOW + 12 * HOUR);
  await unchanged(() => nameRunner(db, me, nameLike('G'), NOW + DAY_MS), { refused: 'today' });
});

test('残り1回のときに、同時に来ても、変わるのは1回だけ', async () => {
  await named(db, me, nameLike('First'));
  await db.prepare(`UPDATE runners SET named_on = '2027-01-15', named = ?`).bind(NAMES_PER_DAY - 1).run();
  const answers = await Promise.all(['A', 'B', 'C'].map((letter) => nameRunner(db, me, nameLike(letter), NOW)));
  expect(answers.filter((answer) => 'runner' in answer)).toHaveLength(1);
  expect(await row()).toMatchObject({ named: NAMES_PER_DAY });
});
