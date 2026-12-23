// サーバーの側の計算（DK-0053）。保存・通信・時計に触れない。
//
// 入れ物（利用者ごとの保存）は、要求が触れる1件と、台帳を読んで、ここへ渡す。返ったものを、1回の書き込みで入れる
// （全部入るか、何も入らないか）。
//
// 勝ち負けの決まり（DATA-DEC-0036・DATA-DEC-0037）：
// - 同じ項目は、先にサーバーへ届いた方を残す。端末が見ていない変更の上には、書かない。
// - 別々の項目は、両方を入れる。合わせた1件が、形の確かめを通らなければ、あとから届いた方を、丸ごと負けにする。
// - 消されたことを知らない変更では、戻さない。見ていない変更があるものは、消さない。
// - 取り込み直せるものは、あとで見た状態が、前の状態を置き換える。祈願は、合わせる。
// - 見た時刻が、サーバーの時計より、決めた幅を越えて先のものは、入れない。
import { DATA_FORMAT_VERSION, isAheadOf } from '@eliterundb/domain';
import { fingerprint, jsonSize, sameJson, seqOf, type Json, type JsonObject } from './json.ts';
import { kindOf, type SyncKind, type SyncKinds } from './kinds.ts';
import {
  DELETED,
  OBSERVED_AT,
  SYNC_LIMITS,
  WHOLE,
  fieldOf,
  itemKey,
  sawField,
  type Change,
  type InvalidWhy,
  type ServerItem,
  type SyncRequest,
  type SyncResponse,
  type SyncResult,
} from './wire.ts';

/**
 * サーバーが、利用者ごとに1つ持つ台帳。
 * - `epoch`：写しの世代。サーバーを前の時点に戻すたびに、変える。
 * - `lineage`：この写しが通ってきた、前の世代と、「その世代の端末が見てきたものと、いまが、そこまでは同じ」と言える番号。
 * - `seq`：最後に振った通し番号。
 * - `purged`：掃除した消した印の、いちばん大きい番号。
 * - `bytes`：保存量に数える大きさの合計（`costOf`。生きている1件の中身と、1件ごとの目安。消した印は、目安の分だけ）。
 * - `batches`：端末の保存の名前（要求の `device`）ごとの、最後に受けた送り。名前は、決めた数（`SYNC_LIMITS.receipts`）まで。
 */
export interface ServerMeta {
  readonly epoch: string;
  readonly lineage: Readonly<Record<string, number>>;
  readonly seq: number;
  readonly purged: number;
  readonly bytes: number;
  readonly batches: Readonly<Record<string, Receipt>>;
}

/**
 * 最後に受けた送りの覚え。`batch` は、その番号。`at` は、受けた時刻（名前が増えすぎたとき、前のものから忘れるのに使う）。
 * `mark` は、その送りの、変更（何をするか・種類・ID）の並びの印。同じ番号でも、並びが違えば、別の送り
 * （同じ保存の写しが、2か所で使われている・保存が、前の時点に戻った）なので、`held` を答えない。
 * `held` は、変更ごとの、受けたあとに、その1件が、サーバーにあったか（消した印も、あるうちに入る）。
 * 返事が届かなかった端末が、送り直したときに、「作る」が入っていたのかを、これで答える
 * （いまの姿だけでは、入らなかったのか、入ったあとで消されて、消した印も掃除されたのかを、見分けられない）。
 */
export interface Receipt {
  readonly batch: number;
  readonly held: readonly boolean[];
  readonly at: number;
  readonly mark: number;
}

/** 送りの、中身の印。返事が届かずに送り直した送りは、同じ並びなので、同じ印になる。 */
function markOf(changes: readonly Pick<Change, 'op' | 'kind' | 'id'>[]): number {
  return fingerprint(JSON.stringify(changes.map((change) => [change.op, change.kind, change.id])));
}

function receiptOf(meta: ServerMeta, device: string): Receipt | undefined {
  return Object.hasOwn(meta.batches, device) ? meta.batches[device] : undefined;
}

/**
 * 送りの覚えを、1つ足す。名前の数が、決めた数を越えるなら、いちばん前に受けたものから、忘れる（同じ時刻なら、名前の順で、後ろから）。
 * 名前は、端末が決めて送ってくるので、数を限らないと、台帳が、いくらでも大きくなる。
 */
function remember(batches: ServerMeta['batches'], device: string, receipt: Receipt): ServerMeta['batches'] {
  const others = Object.entries(batches).filter(([name]) => name !== device);
  if (others.length < SYNC_LIMITS.receipts) return { ...batches, [device]: receipt };
  const kept = others.sort(([a, x], [b, y]) => y.at - x.at || (a < b ? -1 : 1)).slice(0, SYNC_LIMITS.receipts - 1);
  return Object.fromEntries([...kept, [device, receipt]]);
}

/** 要求が、前に受けた送りの送り直しなら、その覚え（番号も、変更の並びも、合うとき）。そうでなければ、空。 */
function heldBefore(meta: ServerMeta, request: Pick<SyncRequest, 'device' | 'batch' | 'changes'>): readonly boolean[] {
  const receipt = receiptOf(meta, request.device);
  const same = receipt !== undefined && request.batch === receipt.batch && markOf(request.changes) === receipt.mark;
  return same ? receipt.held : [];
}

/** 保存量の上限（DATA-DEC-0033）。`totalBytes` は1人の合計、`itemBytes` は1件。 */
export interface SyncQuota {
  readonly totalBytes: number;
  readonly itemBytes: number;
}

/** 新しい写しの台帳。 */
export function newServerMeta(epoch: string): ServerMeta {
  return { epoch, lineage: {}, seq: 0, purged: 0, bytes: 0, batches: {} };
}

/**
 * サーバーを前の時点に戻したあとの台帳（戻した直後に、1回だけ呼ぶ）。世代を変える。
 * 前の世代の端末は、いまの番号より後に見たものを、サーバーが知らないものとして、見比べ直す。
 */
export function markRestored(meta: ServerMeta, epoch: string): ServerMeta {
  // 前の世代の番号は、どれも、いまの番号以下（番号は、増えるだけ）。そのまま引き継ぐ。
  return { ...meta, epoch, lineage: { ...meta.lineage, [meta.epoch]: meta.seq } };
}

/**
 * 変更を入れる前の確かめ。やりとりを断るなら、その答え。続けるなら null。
 * - データの形の版が違う相手とは、やりとりしない（DK-0035）。
 * - 世代が違う端末と、サーバーより先の番号を持つ端末（戻したのに、世代を変えていない）は、全部を見比べ直す。
 * - 消した印を掃除した番号より前までしか受け取っていない端末は、消したことを知らないままになりうるので、全部を受け取り直す。
 * 見比べ直すように言うときは、何も入れない。要求が、前に受けた送りの送り直しなら、その覚え（`held`）を付ける。
 */
export function gate(meta: ServerMeta, request: SyncRequest): SyncResponse | null {
  if (request.format !== DATA_FORMAT_VERSION) return { status: 'reload' };
  const again = { status: 'resync', epoch: meta.epoch, held: heldBefore(meta, request) } as const;
  if (request.epoch !== null && request.epoch !== meta.epoch) {
    return { ...again, why: 'epoch', restoredAt: seqOf(meta.lineage, request.epoch) };
  }
  if (request.cursor > meta.seq) return { ...again, why: 'epoch', restoredAt: meta.seq };
  if (!request.full && request.cursor > 0 && request.cursor < meta.purged) return { ...again, why: 'purged', restoredAt: 0 };
  return null;
}

type Outcome = SyncResult extends infer Result ? (Result extends unknown ? Omit<Result, 'kind' | 'id'> : never) : never;

/**
 * 変更1つの扱い。`write` なら、`value`（null は消す）を入れ、`fields` の項目に、新しい番号を付ける。
 * `after` は、合わせる種類を、消した印の上に作り直すときの、その印の番号（1件に、残す）。
 */
type Plan =
  | { readonly write: false; readonly outcome: Outcome }
  | {
      readonly write: true;
      readonly value: JsonObject | null;
      readonly fields: readonly string[];
      readonly known: Readonly<Record<string, number>>;
      readonly lost: readonly string[];
      readonly after?: number;
    };

function refuse(why: InvalidWhy): Plan {
  return { write: false, outcome: { outcome: 'invalid', why } };
}

function done(fieldSeq: Readonly<Record<string, number>>): Plan {
  return { write: false, outcome: { outcome: 'applied', fieldSeq } };
}

function sameField(a: Json | undefined, b: Json | undefined): boolean {
  return a === undefined || b === undefined ? a === b : sameJson(a, b);
}

/** 端末が見ていない変更が、その1件にあるか。 */
function hasUnseen(current: ServerItem, change: Change): boolean {
  return Object.entries(current.fieldSeq).some(([field, seq]) => !sawField(change, field, seq));
}

function planDelete(current: ServerItem | undefined, change: Change): Plan {
  // サーバーに無いものを消しても、何も作らない（消した印を作ると、ほかの端末が同じ名前で作るものを、消されたものにしてしまう）。
  if (current === undefined) return done({});
  if (current.value === null) return done({ [DELETED]: current.seq });
  if (hasUnseen(current, change)) return { write: false, outcome: { outcome: 'kept', item: current } };
  return { write: true, value: null, fields: [], known: {}, lost: [] };
}

function planCreate(kind: SyncKind, current: ServerItem | undefined, change: Change & { op: 'put' }): Plan {
  // 消した印がある。消したのを見たうえの変更（ごみ箱から戻した）だけが、作り直せる。
  if (current !== undefined && !sawField(change, DELETED, current.seq)) {
    return { write: false, outcome: { outcome: 'gone', item: current } };
  }
  if (!change.whole) {
    return current === undefined ? { write: false, outcome: { outcome: 'gone', item: null } } : refuse('partial');
  }
  if (kind.idOf(change.fields) !== change.id) return refuse('shape');
  const fields = kind.rule === 'fields' ? Object.keys(change.fields) : [WHOLE];
  const step = { write: true, value: change.fields, fields, known: {}, lost: [] } as const;
  return kind.rule === 'merged' && current !== undefined ? { ...step, after: current.seq } : step;
}

/** 丸ごとを1つの項目として、先に届いた方を残す。 */
function planWhole(current: ServerItem, change: Change, value: JsonObject): Plan {
  if (!sawField(change, WHOLE, seqOf(current.fieldSeq, WHOLE))) {
    return { write: false, outcome: { outcome: 'conflict', fieldSeq: {}, lost: [WHOLE], item: current } };
  }
  return { write: true, value, fields: [WHOLE], known: {}, lost: [] };
}

function planFields(
  kind: SyncKind,
  current: ServerItem & { value: JsonObject },
  change: Change & { op: 'put' },
): Plan {
  // 丸ごとの送りは、送った中身に無い項目を、無くす変更として扱う。
  const names = change.whole
    ? [...new Set([...Object.keys(current.value), ...Object.keys(change.fields)])]
    : Object.keys(change.fields);
  const known: Record<string, number> = {};
  const lost: string[] = [];
  const fields: string[] = [];
  for (const field of names) {
    if (sameField(fieldOf(current.value, field), fieldOf(change.fields, field))) {
      known[field] = seqOf(current.fieldSeq, field);
    } else if (sawField(change, field, seqOf(current.fieldSeq, field))) fields.push(field);
    else lost.push(field);
  }
  if (fields.length === 0) {
    return lost.length === 0
      ? done(known)
      : { write: false, outcome: { outcome: 'conflict', fieldSeq: known, lost, item: current } };
  }
  const value: Record<string, Json> = {};
  for (const [field, kept] of Object.entries(current.value)) {
    if (!fields.includes(field)) value[field] = kept;
  }
  for (const field of fields) {
    const next = fieldOf(change.fields, field);
    if (next !== undefined) value[field] = next;
  }
  if (kind.idOf(value) !== change.id) {
    // 合わせた1件が、形の確かめを通らない。端末が見ていない変更と合わさったのなら、あとから届いた方の負け。
    // 見たうえの変更なら、送った中身が、形に合っていない。
    return hasUnseen(current, change)
      ? { write: false, outcome: { outcome: 'conflict', fieldSeq: {}, lost: [...fields, ...lost], item: current } }
      : refuse('shape');
  }
  return { write: true, value, fields, known, lost };
}

function planPut(kind: SyncKind, current: ServerItem | undefined, change: Change & { op: 'put' }, now: number): Plan {
  if (kind.rule !== 'fields' && !change.whole) return refuse('partial');
  // 見た時刻（手持ちのキャラ・装備・スキャン・手で入れた聖遺物が持つ）が、先に進みすぎているもの。入れると、その時刻が来るまで、
  // あとの取り込みが、どれも負ける。
  const observedAt = fieldOf(change.fields, OBSERVED_AT);
  if (typeof observedAt === 'number' && isAheadOf(observedAt, now)) return refuse('clock');
  if (current === undefined || current.value === null) return planCreate(kind, current, change);
  const live = current as ServerItem & { value: JsonObject };
  if (kind.rule === 'fields') return planFields(kind, live, change);

  const incoming = change.fields;
  if (sameJson(live.value, incoming)) return done({ [WHOLE]: seqOf(live.fieldSeq, WHOLE) });
  const lose: Plan = { write: false, outcome: { outcome: 'conflict', fieldSeq: {}, lost: [WHOLE], item: live } };
  // 変えないものを、見たうえで変えたのなら、断る。見ていない1件とぶつかった（同じ ID で、2台が作った）なら、先に届いた方を残す。
  if (kind.rule === 'frozen') return hasUnseen(live, change) ? lose : refuse('frozen');
  if (kind.idOf(incoming) !== change.id) return refuse('shape');
  const stale: Plan = { write: false, outcome: { outcome: 'stale', item: live } };
  if (kind.rule === 'observed') {
    if (!kind.isImport(incoming)) return planWhole(live, change, incoming);
    return kind.replaces(incoming, live.value) ? { write: true, value: incoming, fields: [WHOLE], known: {}, lost: [] } : stale;
  }
  const merged = kind.merge(live.value, incoming);
  // 合わせられない（食い違う）ときは、先に届いた方を残す。
  if (!merged.has || kind.idOf(merged.value) !== change.id) return lose;
  if (sameJson(merged.value, live.value)) return stale;
  // 消して、作り直されている。それをまだ受け取っていない端末の中身を合わせると、消した分が、戻る。
  if (!sawField(change, DELETED, seqOf(live.fieldSeq, DELETED))) return lose;
  return { write: true, value: merged.value, fields: [WHOLE], known: {}, lost: [] };
}

function plan(kinds: SyncKinds, current: ServerItem | undefined, change: Change, now: number): Plan {
  const kind = kindOf(kinds, change.kind);
  if (kind === undefined) return refuse('kind');
  return change.op === 'delete' ? planDelete(current, change) : planPut(kind, current, change, now);
}

function sizeOf(value: JsonObject | null): number {
  return value === null ? 0 : jsonSize(value);
}

/**
 * 1件が、保存量に数える大きさ。中身の大きさに、1件ごとの目安を足す。消した印は、目安の分だけ。無ければ 0。
 * 消した印も数えるので、作って消すのを繰り返しても、保存は、上限の中に収まる。消せば、いつも減る。
 */
export function costOf(item: Pick<ServerItem, 'value'> | undefined): number {
  return item === undefined ? 0 : SYNC_LIMITS.rowBytes + sizeOf(item.value);
}

/** 変更を入れた結果。`written` は、変わった1件の新しい姿（保存に、そのまま入れる）。 */
export interface Applied {
  readonly meta: ServerMeta;
  readonly written: readonly ServerItem[];
  readonly results: readonly SyncResult[];
}

/**
 * 1回の送りを入れる。`items` は、変更が触れる1件（名前は `itemKey`。サーバーに無いものは、入れない）。
 * - 前に受けた番号の送りは、何も入れず、いまの姿と、前に受けたときの覚え（`held`）を返す（返事が届かずに送り直しても、2回は入らない）。
 * - 保存量の上限を越えて大きくなる変更は、入れない。消す・小さくする変更は、通す（DATA-DEC-0033）。
 */
export function applyBatch(
  kinds: SyncKinds,
  meta: ServerMeta,
  items: ReadonlyMap<string, ServerItem>,
  request: Pick<SyncRequest, 'device' | 'batch' | 'changes'>,
  now: number,
  quota: SyncQuota,
): Applied {
  const state = new Map(items);
  if (request.batch <= (receiptOf(meta, request.device)?.batch ?? 0)) {
    const held = heldBefore(meta, request);
    const results = request.changes.map(
      (change, index): SyncResult => ({
        kind: change.kind,
        id: change.id,
        outcome: 'duplicate',
        held: held[index] ?? false,
        item: state.get(itemKey(change.kind, change.id)) ?? null,
      }),
    );
    return { meta, written: [], results };
  }

  let { seq, bytes } = meta;
  const written = new Map<string, ServerItem>();
  const results = request.changes.map((change): SyncResult => {
    const head = { kind: change.kind, id: change.id };
    const key = itemKey(change.kind, change.id);
    const current = state.get(key);
    const step = plan(kinds, current, change, now);
    if (!step.write) return { ...head, ...step.outcome };

    const size = sizeOf(step.value);
    const grown = costOf({ value: step.value }) - costOf(current);
    if (size > quota.itemBytes) return { ...head, outcome: 'invalid', why: 'size' };
    if (grown > 0 && bytes + grown > quota.totalBytes) return { ...head, outcome: 'quota' };

    seq += 1;
    bytes += grown;
    const fieldSeq: Record<string, number> = step.value === null ? {} : { ...current?.fieldSeq };
    if (step.after !== undefined) fieldSeq[DELETED] = step.after;
    for (const field of step.fields) fieldSeq[field] = seq;
    const item: ServerItem = {
      ...head,
      seq,
      value: step.value,
      deletedAt: step.value === null ? now : null,
      fieldSeq,
    };
    state.set(key, item);
    written.set(key, item);

    const mine: Record<string, number> = step.value === null ? { [DELETED]: seq } : { ...step.known };
    for (const field of step.fields) mine[field] = seq;
    return step.lost.length === 0
      ? { ...head, outcome: 'applied', fieldSeq: mine }
      : { ...head, outcome: 'conflict', fieldSeq: mine, lost: step.lost, item };
  });

  const held = request.changes.map((change) => state.has(itemKey(change.kind, change.id)));
  return {
    meta: { ...meta, seq, bytes, batches: remember(meta.batches, request.device, { batch: request.batch, held, at: now, mark: markOf(request.changes) }) },
    written: [...written.values()],
    results,
  };
}

/** 端末へ返す、続きの1回分。 */
export interface Page {
  readonly rows: readonly ServerItem[];
  readonly cursor: number;
  readonly more: boolean;
}

/**
 * 端末が受け取った番号より後に変わった1件から、1回に返す分を選ぶ。
 * `candidates` は、`cursor` より後の1件を、番号の小さい順に。`complete` は、それで全部か（入れ物が、数を区切って読んだなら、偽）。
 * 大きさの目安を越える手前で区切る（1件は、越えていても返す）。全部を返したら、受け取った番号を、いちばん新しい番号（`head`）まで進める。
 * `limit` は、試験が、小さく区切るときにだけ渡す。
 */
export function pageRows(
  candidates: readonly ServerItem[],
  complete: boolean,
  cursor: number,
  head: number,
  limit: number = SYNC_LIMITS.pullBytes,
): Page {
  const rows: ServerItem[] = [];
  let size = 0;
  for (const row of candidates) {
    size += jsonSize(row as unknown as JsonObject);
    if (rows.length > 0 && size > limit) break;
    rows.push(row);
  }
  const more = rows.length < candidates.length || !complete;
  return { rows, cursor: more ? (rows.at(-1)?.seq ?? cursor) : head, more };
}

/** 変更を入れた結果と、返す1回分から、端末への答えを作る。 */
export function respond(applied: Applied, page: Page): SyncResponse {
  return {
    status: applied.results.some((result) => result.outcome === 'quota') ? 'quota' : 'ok',
    epoch: applied.meta.epoch,
    purged: applied.meta.purged,
    cursor: page.cursor,
    more: page.more,
    results: applied.results,
    rows: page.rows,
  };
}

/** 消した印を、掃除してよいか（消してから、決めた日数が過ぎた）。 */
export function isPurgeable(item: Pick<ServerItem, 'deletedAt'>, now: number): boolean {
  return item.deletedAt !== null && item.deletedAt <= now - SYNC_LIMITS.tombstoneDays * 86_400_000;
}

/** 消した印を掃除したあとの台帳。掃除した分は、保存量から引く。 */
export function afterPurge(meta: ServerMeta, removed: readonly ServerItem[]): ServerMeta {
  const freed = removed.reduce((sum, item) => sum + costOf(item), 0);
  return { ...meta, purged: Math.max(meta.purged, ...removed.map((item) => item.seq)), bytes: meta.bytes - freed };
}
