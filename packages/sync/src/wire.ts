// 端末とサーバーが、やりとりする形（DK-0052・DK-0053）。
//
// どちらの側も、受け取ったものを、ここの確かめに通してから使う（DK-0035）。
// - 時計は、使わない。順番は、サーバーが振る通し番号で決める（DK-0006）。
// - 端末は、変えた所だけを、「その項目を、どの番号まで見たうえで変えたか」と一緒に送る。
// - 送りには、端末ごとの番号を付ける。返事が届かずに送り直しても、2回は入らない。
import { z } from 'zod';
import { seqOf, type Json, type JsonObject } from './json.ts';

/** 丸ごとを1つの項目として扱う種類の、自分が入れた版の名前。 */
export const WHOLE = '*';
/** 自分が入れた「消す」の版の名前。 */
export const DELETED = '-';
/** 見た時刻を持つ種類の、その項目の名前。 */
export const OBSERVED_AT = 'observedAt';

/**
 * 大きさの決まり。
 * - `requestChanges`：サーバーが、1回に受ける変更の数。
 * - `pushChanges`・`pushBytes`：端末が、1回に送る変更の数と大きさの目安（1件は、越えていても送る）。
 * - `changeBytes`：端末が送る、変更1つの大きさの上限。越える変更は、送らずに、断られた1件として扱う（`buildOutbox`。DK-0054）。
 *   通信の受け口が、要求ごと断る大きさ（apps/server の `SYNC_BODY_BYTES`）に、要求の外側の分を足しても、届かない値にする
 *   （サーバーの試験が、比べる）。受け口の上限を下げるときは、先に、ここを下げた画面を配る。
 * - `pullBytes`：サーバーが、1回に返す大きさの目安（1件は、越えていても返す）。
 * - `tombstoneDays`：消した印を残す日数（DATA-DEC-0036）。
 * - `rowBytes`：保存量に、1件ごとに足す目安（名前・番号の分）。消した印も、この分は数える。
 *   変えるときは、サーバーの台帳の合計（`bytes`）を、1件ずつ数え直す（足し引きだけでは、前の目安の分が、ずれて残る）。
 * - `depth`：やりとりする値の、入れ子の深さ。
 * - `receipts`：サーバーが、送りの覚えを持つ、端末の保存の名前の数。越えたら、いちばん前に受けたものから、忘れる。
 */
export const SYNC_LIMITS = {
  requestChanges: 400,
  pushChanges: 25,
  pushBytes: 32_000,
  changeBytes: 1_990_000,
  pullBytes: 48_000,
  tombstoneDays: 90,
  rowBytes: 100,
  depth: 32,
  receipts: 32,
} as const;

const seqSchema = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
const kindNameSchema = z.string().min(1).max(40);
const itemIdSchema = z.string().min(1).max(100);
const seqTableSchema = z.record(z.string().max(64), seqSchema);
const valueSchema = z.record(z.string().max(64), z.json());

/**
 * サーバーが持つ1件。消した印は、`value` が null で、消した時刻を持つ。`fieldSeq` は、項目ごとの、最後に変わった番号。
 * 合わせる種類の、消した印の上に作り直した1件は、`fieldSeq` の `-` に、その印の番号を持ち続ける（消したのをまだ受け取っていない端末の中身を、合わせないため）。
 */
export interface ServerItem {
  readonly kind: string;
  readonly id: string;
  readonly seq: number;
  readonly value: JsonObject | null;
  readonly deletedAt: number | null;
  readonly fieldSeq: Readonly<Record<string, number>>;
}

export const serverItemSchema: z.ZodType<ServerItem> = z
  .strictObject({
    kind: kindNameSchema,
    id: itemIdSchema,
    seq: seqSchema.min(1),
    value: valueSchema.nullable(),
    deletedAt: z.int().nullable(),
    fieldSeq: seqTableSchema,
  })
  .refine((item) => (item.value === null) !== (item.deletedAt === null), { path: ['deletedAt'] });

/**
 * 端末が送る変更。
 * - `base`：その1件を、サーバーのどの番号まで見たうえでの変更か。まだ見ていなければ 0。
 * - `own`：自分が入れて、サーバーが受けた項目の番号（返事は受けたが、その姿を、まだ受け取っていないあいだ）。
 * - `fields`：入れる項目と値。`whole` が真なら、1件の中身の全部。
 */
export type Change =
  | {
      readonly op: 'put';
      readonly kind: string;
      readonly id: string;
      readonly base: number;
      readonly own: Readonly<Record<string, number>>;
      readonly whole: boolean;
      readonly fields: JsonObject;
    }
  | {
      readonly op: 'delete';
      readonly kind: string;
      readonly id: string;
      readonly base: number;
      readonly own: Readonly<Record<string, number>>;
    };

const changeHead = { kind: kindNameSchema, id: itemIdSchema, base: seqSchema, own: seqTableSchema };
export const changeSchema: z.ZodType<Change> = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('put'), ...changeHead, whole: z.boolean(), fields: valueSchema }),
  z.strictObject({ op: z.literal('delete'), ...changeHead }),
]);

/**
 * 変更1つへの、サーバーの答え。
 * - `applied`：入った（同じ値で、何も変わらなかったときも）。
 * - `duplicate`：前に受けた送りの、送り直し。何も入れず、いまの姿を返す（端末が、送った値と見比べて読む）。
 *   `held` は、前に受けたとき、その1件が、サーバーにあったか（消した印も、あるうちに入る）。
 *   いまは無いのに、前はあったのなら、そのあとで消されて、消した印も掃除されている。分からなければ、偽。
 * - `conflict`：一部か全部が、先に変えられていた。`lost` は、負けた項目。
 * - `gone`：消されていた（消されたことを知らない変更では、戻さない）。
 * - `kept`：消そうとしたが、先に変えられていたので、消さなかった。
 * - `stale`：いまの値のほうが新しい（前に見た状態の取り込み・もう入っている祈願）。置き換えない。
 * - `invalid`：形が合わない。
 * - `quota`：保存量の上限で、入れなかった。
 * `fieldSeq` は、送った項目のうち、いまサーバーが同じ値を持つものと、その番号（丸ごとの種類は `*`、消したなら `-`）。
 * 端末は、これを「自分が入れた版」として持ち、次の変更の土台にする。
 */
export type SyncResult = { readonly kind: string; readonly id: string } & (
  | { readonly outcome: 'applied'; readonly fieldSeq: Readonly<Record<string, number>> }
  | { readonly outcome: 'duplicate'; readonly held: boolean; readonly item: ServerItem | null }
  | {
      readonly outcome: 'conflict';
      readonly fieldSeq: Readonly<Record<string, number>>;
      readonly lost: readonly string[];
      readonly item: ServerItem;
    }
  | { readonly outcome: 'gone'; readonly item: ServerItem | null }
  | { readonly outcome: 'kept' | 'stale'; readonly item: ServerItem }
  | { readonly outcome: 'quota' }
  | { readonly outcome: 'invalid'; readonly why: InvalidWhy }
);

/**
 * 形が合わない理由。`kind`：知らない種類。`shape`：形の確かめを通らない。`partial`：丸ごとが要る所に、一部だけ。
 * `frozen`：変えない種類を、変えようとした。`size`：1件が、大きすぎる。
 * `clock`：見た時刻が、サーバーの時計より、決めた幅を越えて先（端末の時計が進んでいる）。
 */
export type InvalidWhy = 'kind' | 'shape' | 'partial' | 'frozen' | 'size' | 'clock';

const resultHead = { kind: kindNameSchema, id: itemIdSchema };
export const syncResultSchema: z.ZodType<SyncResult> = z.discriminatedUnion('outcome', [
  z.strictObject({ ...resultHead, outcome: z.literal('applied'), fieldSeq: seqTableSchema }),
  z.strictObject({ ...resultHead, outcome: z.literal('duplicate'), held: z.boolean(), item: serverItemSchema.nullable() }),
  z.strictObject({
    ...resultHead,
    outcome: z.literal('conflict'),
    fieldSeq: seqTableSchema,
    lost: z.array(z.string().max(64)),
    item: serverItemSchema,
  }),
  z.strictObject({ ...resultHead, outcome: z.literal('gone'), item: serverItemSchema.nullable() }),
  z.strictObject({ ...resultHead, outcome: z.enum(['kept', 'stale']), item: serverItemSchema }),
  z.strictObject({ ...resultHead, outcome: z.literal('quota') }),
  z.strictObject({
    ...resultHead,
    outcome: z.literal('invalid'),
    why: z.enum(['kind', 'shape', 'partial', 'frozen', 'size', 'clock']),
  }),
]);

/**
 * 端末からの、1回の要求（送ると、受け取るを、1回で）。
 * - `format`：データの形の版（DK-0035）。違う相手とは、やりとりしない。
 * - `device`：端末の保存の名前。端末の保存が、作られたときに決めて、持ち続ける（ログインし直しても、変わらない。
 *   保存が消えて、作り直されたら、新しい名前になる）。送りの番号は、この名前ごとに数える。
 *   だれのデータかは、ここからは決めない（ログインが決める）。
 * - `epoch`：端末が知っている、写しの世代。まだなら null。
 * - `cursor`：どの番号まで、受け取ったか。
 * - `full`：全部を受け取り直している途中か（そのあいだは、消した印が掃除済みでも、続きを返す）。
 * - `batch`：この送りの番号（端末ごとに、1つずつ増える）。送る変更が無ければ 0。
 * - `changes`：送る変更。同じ1件は、1つの送りに、1回だけ。
 */
export interface SyncRequest {
  readonly format: number;
  readonly device: string;
  readonly epoch: string | null;
  readonly cursor: number;
  readonly full: boolean;
  readonly batch: number;
  readonly changes: readonly Change[];
}

/** 写しの世代の名前の形（1 字から、64 字まで）。サーバーの入れ物は、台帳に書く名前も、これで確かめる。 */
export const epochSchema = z.string().min(1).max(64);

/** 端末の保存の名前の形（英数字で始まり、英数字と `-`・`_`。64 字まで）。 */
export const deviceNameSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/);

export const syncRequestSchema: z.ZodType<SyncRequest> = z
  .strictObject({
    format: z.int(),
    device: deviceNameSchema,
    epoch: epochSchema.nullable(),
    cursor: seqSchema,
    full: z.boolean(),
    batch: seqSchema,
    changes: z.array(changeSchema).max(SYNC_LIMITS.requestChanges),
  })
  .refine((request) => (request.batch === 0) === (request.changes.length === 0), { path: ['batch'] })
  .refine((request) => request.epoch !== null || request.cursor === 0, { path: ['cursor'] })
  .refine((request) => new Set(request.changes.map((change) => itemKey(change.kind, change.id))).size === request.changes.length, {
    path: ['changes'],
  });

/**
 * サーバーの答え。
 * - `ok`・`quota`：変更への答えと、`cursor` より後に変わったもの。`quota` は、保存量の上限で、入らなかった変更がある。
 *   `more` が真なら、続きがある。`purged` は、掃除した消した印の、いちばん大きい番号。
 * - `resync`：何も入れていない。端末は、全部を受け取り直して、見比べる。
 *   - `why` が `epoch`：写しの世代が違う（サーバーを前の時点に戻した・写しを作り直した）。
 *     `restoredAt` は、端末が見てきたものと、いまのサーバーが、そこまでは同じだと言える番号。
 *   - `why` が `purged`：長く離れていて、消した印が、もう無い（`restoredAt` は、使わない）。
 *   - `held`：要求が、前に受けた送りの送り直しなら、変更ごとの、前に受けたとき、その1件が、サーバーにあったか。
 *     そうでなければ、空（端末は、返事を受けていない「作る」が、入っていたのかを、これで知る）。
 * - `reload`：データの形の版が違う。何も入れていない。
 */
export type SyncResponse =
  | {
      readonly status: 'ok' | 'quota';
      readonly epoch: string;
      readonly purged: number;
      readonly cursor: number;
      readonly more: boolean;
      readonly results: readonly SyncResult[];
      readonly rows: readonly ServerItem[];
    }
  | {
      readonly status: 'resync';
      readonly why: 'epoch' | 'purged';
      readonly epoch: string;
      readonly restoredAt: number;
      readonly held: readonly boolean[];
    }
  | { readonly status: 'reload' };

export const syncResponseSchema: z.ZodType<SyncResponse> = z.discriminatedUnion('status', [
  z.strictObject({
    status: z.enum(['ok', 'quota']),
    epoch: epochSchema,
    purged: seqSchema,
    cursor: seqSchema,
    more: z.boolean(),
    results: z.array(syncResultSchema),
    rows: z.array(serverItemSchema),
  }),
  z.strictObject({
    status: z.literal('resync'),
    why: z.enum(['epoch', 'purged']),
    epoch: epochSchema,
    restoredAt: seqSchema,
    held: z.array(z.boolean()).max(SYNC_LIMITS.requestChanges),
  }),
  z.strictObject({ status: z.literal('reload') }),
]);

/**
 * 値の入れ子が、決めた深さまでか。
 * 深すぎる値は、形の確かめ（入れ子をたどる）そのものを止めてしまうので、確かめの前に断る。
 */
export function withinDepth(value: unknown, limit: number): boolean {
  let layer: unknown[] = [value];
  for (let depth = 0; layer.length > 0; depth++) {
    if (depth > limit) return false;
    const next: unknown[] = [];
    for (const one of layer) {
      if (typeof one !== 'object' || one === null) continue;
      for (const inner of Object.values(one)) next.push(inner);
    }
    layer = next;
  }
  return true;
}

/** 受け取った要求を、確かめて読む。合わなければ、null（サーバーの入れ物は、これを通してから、`gate` へ渡す）。 */
export function readRequest(body: unknown): SyncRequest | null {
  if (!withinDepth(body, SYNC_LIMITS.depth)) return null;
  const parsed = syncRequestSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

/** 受け取った答えを、確かめて読む。合わなければ、null（端末の入れ物は、これを通してから、`applyResponse` へ渡す）。 */
export function readResponse(body: unknown): SyncResponse | null {
  if (!withinDepth(body, SYNC_LIMITS.depth)) return null;
  const parsed = syncResponseSchema.safeParse(body);
  return parsed.success ? parsed.data : null;
}

/** 1件の名前（種類と ID）。種類の名前は `/` を含まないので、1通りに戻せる。 */
export function itemKey(kind: string, id: string): string {
  return `${kind}/${id}`;
}

/**
 * 自分が入れて、サーバーが受けた版の番号。無ければ 0。
 * `-`（消した）には、丸ごとを入れた版も数える。その版が、消した印より後なら、消したのを見たうえで入れたか、作り直されたものと
 * 同じ中身なので、手元に、消した分は無い（行を受け取る前でも、続けて書ける）。
 */
export function ownSeq(own: Readonly<Record<string, number>>, field: string): number {
  return field === DELETED ? Math.max(seqOf(own, DELETED), seqOf(own, WHOLE)) : seqOf(own, field);
}

/**
 * 変更を作った端末が、その項目の、その番号の姿を、見ていたか（受け取った範囲か、自分が入れた版か）。
 * 見ていない変更の上には、書かない（先にサーバーへ届いた方を残す）。
 */
export function sawField(change: Change, field: string, seq: number): boolean {
  return seq <= Math.max(change.base, ownSeq(change.own, field));
}

/** JSON のオブジェクトから、項目を1つ読む。無ければ undefined（親から受け継いだ名前は、読まない）。 */
export function fieldOf(value: JsonObject, field: string): Json | undefined {
  return Object.hasOwn(value, field) ? value[field] : undefined;
}
