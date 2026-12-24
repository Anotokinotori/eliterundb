import { RECORD_PARTS, type RecordPart, recordSummary, splitContent, withoutParts } from '@eliterundb/domain';
import { env } from 'cloudflare:test';
import { beforeAll, beforeEach, expect, test } from 'vitest';
import { migrate, type SharedDb } from '../shared/db.ts';
import { contentOf, contentValues, sizeOf, summaryColumns, summaryOf, type SummaryRow } from './content.ts';
import { bareLike, contentLike, forgetRecords, largeLike, NOW, published, routeLike, runnerPerson, VIDEO } from './fake-records.ts';
import { narrowRecord } from './published.ts';

const db: SharedDb = env.DB;
const row = (id: string) => db.prepare(`SELECT * FROM records WHERE id = ?`).bind(id).first<{ core: string; extras: string; description: string | null; link: string | null; route_version: string | null; revision: number }>();

beforeAll(async () => {
  await migrate(db);
});
beforeEach(async () => {
  await forgetRecords(db);
});

test('列の値：4つに分けた中身と、引くための欄（区分・総タイム・動画の番号・ルートの版）。読み戻すと、同じ中身', () => {
  const route = routeLike();
  const { content } = contentLike({ route });
  const [core, extras, description, link, board, totalMs, video, routeVersion] = contentValues(content);
  const parts = splitContent(content);
  expect([JSON.parse(core), JSON.parse(extras), description, link]).toStrictEqual([parts.core, parts.extras, parts.description, null]);
  expect([totalMs, video, routeVersion]).toStrictEqual([600_000, VIDEO, route.version.id]);
  expect(board).toContain('npui');
  expect(contentOf({ core, extras, description, link })).toStrictEqual(content);
  // 取り込んだ記録：古い決まり（区分が無い）・ほかの場所の動画。
  const old = contentLike({ rules: { kind: 'legacy', label: 'Cost 16' } }).content;
  const linked = { ...old, video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } } as typeof old;
  const values = contentValues(linked);
  expect(values.slice(3)).toStrictEqual(['https://www.twitch.tv/videos/1', null, 600_000, null, null]);
  expect(values[0]).not.toContain('twitch');
});

test('狭めたあとの中身は、どの部分の組でも、分けた中身から引っ込めたものと、同じ文字。一覧の形も、中身から作ったものと同じ', { timeout: 60_000 }, async () => {
  const account = await runnerPerson(db, 'acc-1', '1', 'Aki');
  const route = routeLike();
  const { content } = contentLike({ route });
  const id = await published(db, account, { content, route });
  const [core, extras, description, , , , , version] = contentValues(content);
  for (let bits = 0; bits < 2 ** RECORD_PARTS.length; bits++) {
    const parts: RecordPart[] = RECORD_PARTS.filter((_, i) => (bits >> i) % 2 === 1);
    await db.prepare(`UPDATE records SET extras = ?, description = ?, route_version = ?, revision = 1 WHERE id = ?`).bind(extras, description, version, id).run();
    await narrowRecord(env, db, account, id, parts, NOW);
    const after = withoutParts(splitContent(content), parts);
    const now = await row(id);
    expect([now?.core, now?.extras, now?.description, now?.route_version], parts.join()).toStrictEqual([core, JSON.stringify(after.extras), after.description, after.extras.route?.version ?? null]);
    expect(now?.revision).toBe(parts.length === 0 ? 1 : 2);
    const listed = await db.prepare(`SELECT ${summaryColumns('r')} FROM records AS r WHERE r.id = ?`).bind(id).first<SummaryRow>();
    expect(listed === null ? null : summaryOf(listed), parts.join()).toStrictEqual(recordSummary(after));
  }
});

test('大きさは、中身とルートの、UTF-8 のバイト', () => {
  const { content, route } = largeLike();
  const values = contentValues(content);
  const text = JSON.stringify(route);
  expect(sizeOf(values, text)).toBe(new TextEncoder().encode([values[0], values[1], values[2], text].join('')).length);
  expect(sizeOf(contentValues(bareLike().content), null)).toBeLessThan(1_000);
});
