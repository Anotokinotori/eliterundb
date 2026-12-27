// 同期する種類と、種類ごとの、ぶつかったときの決まり（DK-0052）。
//
// 種類は、4つの決まりのどれかを持つ。
// - `fields`：本人が書くもの。いちばん上の項目ごとに見比べ、先にサーバーへ届いた変更を残す（DATA-DEC-0036）。
// - `frozen`：作ったら変えないもの（ルートの版。DK-0036）。
// - `observed`：ゲームから取り込み直せるもの。あとで見た状態が、前の状態を置き換える（DATA-DEC-0037・DK-0041）。
//   本人が手で入れた変更は、取り込みではないので、丸ごとを1つの項目として、先に届いた方を残す。
// - `merged`：端末どうしで、合わせるもの（祈願履歴。DK-0043。初めて済ませたことの印。DK-0063）。
import {
  artifactScanSchema,
  characterEquipmentSchema,
  chosenToPublishSchema,
  enteredArtifactSchema,
  firstTimesSchema,
  mergeFirstTimes,
  mergeWishPools,
  ownedCharacterSchema,
  referenceSegmentSchema,
  replacesObservation,
  routeDraftSchema,
  routeSchema,
  routeVersionSchema,
  runSchema,
  wishPoolSchema,
  type Computed,
  type EpochMs,
} from '@eliterundb/domain';
import type { z } from 'zod';
import type { JsonObject } from './json.ts';

interface KindBase {
  /** 形の確かめを通れば、その項目の ID を返す。通らなければ null。 */
  readonly idOf: (value: JsonObject) => string | null;
}

/**
 * 同期する種類。`replaces`・`merge` に渡すのは、`idOf` を通った値だけ。
 * - `isImport`：取り込んだままの値か（本人が手で入れた値でないか）。
 * - `replaces`：取り込んだ値が、いまの値を置き換えるか。
 * - `merge`：2つの値を、1つに合わせる。合わせられないときは、理由を返す。
 */
export type SyncKind =
  | (KindBase & { readonly rule: 'fields' })
  | (KindBase & { readonly rule: 'frozen' })
  | (KindBase & {
      readonly rule: 'observed';
      readonly isImport: (value: JsonObject) => boolean;
      readonly replaces: (incoming: JsonObject, existing: JsonObject) => boolean;
    })
  | (KindBase & {
      readonly rule: 'merged';
      readonly merge: (existing: JsonObject, incoming: JsonObject) => Computed<JsonObject, string>;
    });

/**
 * 種類が持つ値の型（型の上だけの印。実行時には、無い）。`SyncValues` が、ここから、種類の名前 → 値の型、を導く。
 */
export interface Typed<Value> {
  readonly __value?: Value;
}

/** 種類の表。名前は、通信と保存に、そのまま出る。 */
export type SyncKinds = Readonly<Record<string, SyncKind>>;

function reader<Value>(schema: z.ZodType<Value>, id: (value: Value) => string): KindBase['idOf'] {
  return (value) => {
    const parsed = schema.safeParse(value);
    return parsed.success ? id(parsed.data) : null;
  };
}

// 確かめを通った値を、その型として読む（`idOf` が、同じ形を確かめている。ここでは、確かめ直さない）。
function as<Value>(value: JsonObject): Value {
  return value as unknown as Value;
}

/** 本人が書く種類（`fields`）か、作ったら変えない種類（`frozen`）を作る。`id` は、確かめを通った値から、その1件の ID を読む。 */
export function written<Value>(
  schema: z.ZodType<Value>,
  id: (value: Value) => string,
  rule: 'fields' | 'frozen',
): SyncKind & Typed<Value> {
  return { rule, idOf: reader(schema, id) };
}

/** 取り込み直せる種類を作る。`isImport` は、取り込んだままの値か。 */
export function observed<Value extends { readonly observedAt: EpochMs }>(
  schema: z.ZodType<Value>,
  id: (value: Value) => string,
  isImport: (value: Value) => boolean,
): SyncKind & Typed<Value> {
  return {
    rule: 'observed',
    idOf: reader(schema, id),
    isImport: (value) => isImport(as<Value>(value)),
    replaces: (incoming, existing) => replacesObservation(as<Value>(incoming), as<Value>(existing)),
  };
}

/** 端末どうしで合わせる種類を作る。 */
export function merged<Value>(
  schema: z.ZodType<Value>,
  id: (value: Value) => string,
  merge: (a: Value, b: Value) => Computed<Value, string>,
): SyncKind & Typed<Value> {
  return {
    rule: 'merged',
    idOf: reader(schema, id),
    merge: (existing, incoming) => {
      const result = merge(as<Value>(existing), as<Value>(incoming));
      return result.has ? { has: true, value: result.value as unknown as JsonObject } : result;
    },
  };
}

/** スキャンの結果は、1人に1つ。その ID。 */
export const ARTIFACT_SCAN_ID = 'scan';

/** 初めて済ませたことの印は、1人に1つ。その ID。 */
export const FIRST_TIMES_ID = 'own';

/** 申請で最初から出すものの選びは、1人に1つ。その ID。 */
export const PUBLISH_CHOICES_ID = 'own';

/**
 * 本人の作業データの種類（DK-0036・0037・0041・0043・0048 の「同期の1件」と、DK-0063 の印と、DK-0178 の選び）。
 * ID は、中身から決まる（自分の ID を持つものは、それ。キャラごと・祈願の種類ごとに1つのものは、その名前。1人に1つのものは、決まった文字）。
 *
 * 並べた順は、端末が送る順（`buildOutbox`）。指される種類を、指す種類より先に置く
 * （ルートの版 ← ルート・下書き・実走・参考区間。手で入れた聖遺物 ← キャラの装備）。
 * 初めて済ませたことの印は、いちばん先（送る側で、実走を残した印が、その実走より、あとの送りにならないように。
 * 1回に送る数には、限りがある）。受け取る側の順は、サーバーが変えた順で、ここでは決まらない（DK-0063）。
 * 申請で最初から出すものの選びは、その次（作業データが多くて送り切れない端末でも、選んだことが、先に届くように）。
 */
export const SYNC_KINDS = {
  firstTimes: merged(firstTimesSchema, () => FIRST_TIMES_ID, mergeFirstTimes),
  publishChoices: written(chosenToPublishSchema, () => PUBLISH_CHOICES_ID, 'fields'),
  routeVersion: written(routeVersionSchema, (version) => version.id, 'frozen'),
  route: written(routeSchema, (route) => route.id, 'fields'),
  routeDraft: written(routeDraftSchema, (draft) => draft.id, 'fields'),
  run: written(runSchema, (run) => run.id, 'fields'),
  referenceSegment: written(referenceSegmentSchema, (segment) => segment.id, 'fields'),
  enteredArtifact: written(enteredArtifactSchema, (artifact) => artifact.id, 'fields'),
  ownedCharacter: observed(
    ownedCharacterSchema,
    (owned) => owned.character,
    (owned) => owned.origin === 'imported',
  ),
  characterEquipment: observed(
    characterEquipmentSchema,
    (equipment) => equipment.character,
    (equipment) => equipment.origin === 'imported',
  ),
  artifactScan: observed(
    artifactScanSchema,
    () => ARTIFACT_SCAN_ID,
    () => true,
  ),
  wishPool: merged(wishPoolSchema, (pool) => pool.pool, mergeWishPools),
} as const satisfies SyncKinds;

/** 本人の作業データの、種類の名前。 */
export type SyncKindName = keyof typeof SYNC_KINDS;

type Values = {
  readonly [Name in SyncKindName]: (typeof SYNC_KINDS)[Name] extends Typed<infer Value> ? Value : never;
};
// 値の型が決まらなかった種類の名前（作り手〔`written`・`observed`・`merged`〕を通さずに足した種類は、値の型が、never になる）。
type Untyped = { [Name in SyncKindName]: [Values[Name]] extends [never] ? Name : never }[SyncKindName];
// `Names` が、空でなければ、型の誤り。
type Checked<Value, Names extends never> = Value | Names;

/**
 * 種類の名前 → その1件の値の型（`SYNC_KINDS` から導く。手では、並べない）。
 * 値の型が決まらない種類があれば、ここが、型の誤りになる（黙って never にしない）。
 */
export type SyncValues = Checked<Values, Untyped>;

/** 種類を、名前で引く。知らない名前（親から受け継いだ名前を含む）は、undefined。 */
export function kindOf(kinds: SyncKinds, name: string): SyncKind | undefined {
  return Object.hasOwn(kinds, name) ? kinds[name] : undefined;
}
