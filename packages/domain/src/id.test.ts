import { describe, expect, expectTypeOf, it } from 'vitest';
import {
  enteredArtifactIdSchema,
  newId,
  newShortId,
  recordIdSchema,
  referenceSegmentIdSchema,
  routeDraftIdSchema,
  routeIdSchema,
  routeVersionIdSchema,
  runIdSchema,
  runnerIdSchema,
  shortIdFrom,
  type RecordId,
  type RouteDraftId,
  type RouteId,
  type RouteVersionId,
  type RunId,
  type RunnerId,
} from './id.ts';

// ID の決まり（DK-0035）：UUID の v4 だけを通す。種類の区別は、型の上だけ。
const schemas = [
  ['ルート', routeIdSchema],
  ['ルートの版', routeVersionIdSchema],
  ['下書き', routeDraftIdSchema],
  ['実走', runIdSchema],
  ['手で入れた聖遺物', enteredArtifactIdSchema],
  ['参考区間', referenceSegmentIdSchema],
] as const;

// 4つめの組の先頭（variant）が 8・9・a・b の、どれも v4。
const v4 = [
  '0f8fad5b-d9cb-469f-a165-70867728950e',
  '7c9e6679-7425-40de-944b-e07fc1f90ae7',
  '16fd2706-8baf-433b-82eb-8c7fada847da',
  'b5c3d4e6-1f2a-4b3c-bd4e-5f6a7b8c9d0e',
];

const notV4: readonly unknown[] = [
  // 別の版
  'c232ab00-9414-11ec-b3c8-1869b9f0a8e6',
  'a3bb189e-8bf9-3888-9912-ace4e6543002',
  '886313e1-3b8a-5372-9b90-0c9aee199e5d',
  '01890a5d-ac96-774b-bcce-b302099a8057',
  '00000000-0000-0000-0000-000000000000',
  'ffffffff-ffff-ffff-ffff-ffffffffffff',
  // v4 の印だが、variant が違う
  '0f8fad5b-d9cb-469f-c165-70867728950e',
  '0f8fad5b-d9cb-469f-7165-70867728950e',
  // 書き方が違う（大文字は、同じ ID の別の書き方になるので、断る）
  '0F8FAD5B-D9CB-469F-A165-70867728950E',
  '0f8fad5b-d9cb-469f-A165-70867728950e',
  '0f8fad5bd9cb469fa16570867728950e',
  '{0f8fad5b-d9cb-469f-a165-70867728950e}',
  'urn:uuid:0f8fad5b-d9cb-469f-a165-70867728950e',
  ' 0f8fad5b-d9cb-469f-a165-70867728950e',
  '0f8fad5b-d9cb-469f-a165-70867728950e\n',
  '0f8fad5b-d9cb-469f-a165-70867728950',
  '0f8fad5b-d9cb-469f-a165-70867728950e0',
  '0f8fad5b-d9cb-469f-a165-70867728950g',
  '',
  // 文字列でない
  0,
  null,
  undefined,
  {},
];

describe('ID は、UUID の v4 だけを通す', () => {
  it.each(schemas)('%s の ID', (_, schema) => {
    for (const text of v4) expect(schema.safeParse(text).success, text).toBe(true);
    for (const value of notV4) expect(schema.safeParse(value).success, JSON.stringify(value)).toBe(false);
  });

  it('種類の区別は型の上だけで、動いているときは、同じ形の値をどの種類も通す', () => {
    for (const [, schema] of schemas) expect(schema.parse(v4[0])).toBe(v4[0]);
  });

  it('別の種類の ID と、確かめていない文字列は、型の確かめで止まる', () => {
    const run: RunId = newId<RunId>();
    // @ts-expect-error 実走の ID を、ルートの ID として使えない。
    const route: RouteId = run;
    // @ts-expect-error 版の ID を、下書きの ID として使えない。
    const draft: RouteDraftId = newId<RouteVersionId>();
    // @ts-expect-error 素の文字列は、スキーマを通さないと ID にならない。
    const raw: RunId = v4[0];
    expect([route, draft, raw].every((id) => typeof id === 'string')).toBe(true);
  });
});

describe('newId', () => {
  it('どの種類のスキーマも通る、重ならない値を返す', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 500; i++) {
      const id = i % 2 === 0 ? newId<RunId>() : newId<RouteId>();
      for (const [name, schema] of schemas) expect(schema.safeParse(id).success, `${name}：${id}`).toBe(true);
      expect(id).toBe(id.toLowerCase());
      seen.add(id);
    }
    expect(seen.size).toBe(500);
  });
});

describe('公開する番号（記録・走者。DK-0124）', () => {
  it('数字と、i・l・o・u を除いた小文字の、12 文字だけを通す', () => {
    for (const schema of [recordIdSchema, runnerIdSchema]) {
      for (const good of ['0123456789ab', 'cdefghjkmnpq', 'rstvwxyz0000']) expect(schema.safeParse(good).success, good).toBe(true);
      for (const bad of ['', '0123456789a', '0123456789abc', '0123456789aB', '0123456789a-', ' 123456789ab', '0123456789ab\n', '０123456789ab', 123456789012, null, ...['i', 'l', 'o', 'u'].map((letter) => `0123456789a${letter}`), newId<RouteId>()]) {
        expect(schema.safeParse(bad).success, String(bad)).toBe(false);
      }
    }
  });

  it('作った番号は、形を通り、重ならず、32 文字のどれもが、どの位置にも出る', () => {
    const made = Array.from({ length: 4000 }, () => newShortId<RecordId>());
    for (const id of made) expect(recordIdSchema.safeParse(id).success, id).toBe(true);
    expect(new Set(made).size).toBe(made.length);
    for (let at = 0; at < 12; at++) expect(new Set(made.map((id) => id[at])).size, String(at)).toBe(32);
  });

  it('同じバイトの並びからは、同じ番号。使うのは、はじめの 12 個の、下の 5 ビットだけ。足りなければ、投げる', () => {
    const bytes = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    expect(shortIdFrom<RecordId>(bytes)).toBe('07enw3ahrz6d');
    expect(shortIdFrom<RecordId>(bytes.map((byte, i) => (i < 12 ? byte ^ 0xe0 : 0)))).toBe('07enw3ahrz6d');
    expect(shortIdFrom<RecordId>(bytes.map((byte, i) => (i === 11 ? byte ^ 1 : byte)))).not.toBe('07enw3ahrz6d');
    expect(() => shortIdFrom<RecordId>(bytes.subarray(0, 11))).toThrow();
  });

  it('記録の番号と、走者の番号は、型で分かれる', () => {
    expectTypeOf(newShortId<RecordId>()).toEqualTypeOf<RecordId>();
    expectTypeOf<RecordId>().not.toExtend<RunnerId>();
  });
});
