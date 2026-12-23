// 端末の側の計算（DK-0054）。保存・通信・時計に触れない。
//
// 端末は、手元の1件ごとに、次を覚える。
// - サーバーから受け取った番号（`seq`）と、自分が入れてサーバーが受けた項目の番号（`own`）。この2つが、次の変更の土台。
// - 手元で変えて、まだサーバーが受けていない項目（`dirty`）。返事を受けるまで、消さない。
// サーバーの値で、手元の値を書き換えるときは、前の値を、退避に残す（DATA-DEC-0012@r2）。
// - まだ届いていない手元の値が負けたとき（`lost`）は、知らせる（DATA-DEC-0036）。
// - ほかの端末の変更で、届いていた値が書き換わるとき（`replaced`）は、知らせない（壊れた変更が広がっても、受け取った側で戻せるように、残す）。
// 消されたものは、ごみ箱に残す。ごみ箱・退避・知らせは、端末だけに置く（DATA-DEC-0007）。入れ物が、返った分を保存する。
import { DATA_FORMAT_VERSION } from '@eliterundb/domain';
import { jsonSize, sameJson, seqOf, type Json, type JsonObject } from './json.ts';
import { kindOf, type SyncKind, type SyncKinds } from './kinds.ts';
import {
  DELETED,
  OBSERVED_AT,
  SYNC_LIMITS,
  WHOLE,
  fieldOf,
  itemKey,
  ownSeq,
  type Change,
  type InvalidWhy,
  type ServerItem,
  type SyncRequest,
  type SyncResponse,
  type SyncResult,
} from './wire.ts';

/**
 * 端末が持つ1件。
 * - `value`：手元の中身。消してあれば null（消したことは、サーバーが消した印を掃除するまで、覚えておく）。
 * - `seq`：サーバーから受け取った、この1件の番号（まだなら 0）。
 * - `own`：自分が入れて、サーバーが受けた項目の番号（その姿を、まだ受け取っていないあいだ）。
 * - `dirty`：手元で変えて、まだサーバーが受けていない項目。`*` は丸ごと、`-` は消した。
 *   `-` と `*` の両方は、消してから作り直した（消すのを先に送り、それが済んでから、作り直したものを送る）。
 * - `known`：サーバーに、この1件がある（あった）と分かっている。
 * - `rejected`：サーバーが断った理由。本人が直すまで、送らない（`clock` は、見た時刻がサーバーの値に替わったときにも、消える）。
 * - `over`：保存量の上限で、入らなかった。空きができるまで、ほかの変更の後ろに回す（画面は、どの1件が入っていないかを言える）。
 * - `pass`：全部を受け取り直したとき、何回目で見たか。
 */
export interface DeviceItem {
  readonly kind: string;
  readonly id: string;
  readonly value: JsonObject | null;
  readonly seq: number;
  readonly own: Readonly<Record<string, number>>;
  readonly dirty: readonly string[];
  readonly known: boolean;
  readonly rejected: InvalidWhy | null;
  readonly over: boolean;
  readonly pass: number;
}

/** 送って、まだ返事を受けていない送り。返事を受けるまで、同じ番号・同じ中身で送り直す。 */
export interface Outbox {
  readonly batch: number;
  readonly changes: readonly Change[];
}

/**
 * 端末が、1つ持つ台帳。
 * - `device`：この端末の保存の名前（入れ物が、保存を作るときに決める。送りの番号と、同じ所に持つので、
 *   番号だけが残って、名前が変わることは無い）。
 * - `epoch`・`cursor`・`purged`：サーバーから受け取った、写しの世代・どこまで受け取ったか・掃除した消した印の番号。
 * - `batch`：最後に使った、送りの番号。
 * - `full`：全部を受け取り直している途中か。`pass` は、その回数。
 */
export interface DeviceMeta {
  readonly device: string;
  readonly epoch: string | null;
  readonly cursor: number;
  readonly purged: number;
  readonly batch: number;
  readonly pending: Outbox | null;
  readonly full: boolean;
  readonly pass: number;
}

/**
 * 入れ物が保存するもの。
 * - `trash`：ごみ箱に入れる中身。`why` は、ここで消した・ほかの端末で消された・消されていたので手元の変更ごと入れた。
 * - `stash`：書き換わる前の、手元の値（退避）。`whole` が偽なら、`value` は、書き換わった項目だけ。
 *   `why` が `lost`：まだ届いていない手元の値が、負けた。`replaced`：届いていた値が、ほかの端末の変更で書き換わった。
 *   取り込んだ値と、足すものの無い祈願は、入れない（取り込み直せる・相手の値に、もう入っている）。
 * - `notice`：本人への知らせ。`conflict`：先に変えられていた。`gone`：消されていた。`kept`：消すのを取りやめた。
 *   `rejected`：サーバーが断った。
 * - `quota`：保存量の上限で、入らなかった変更がある。`reload`：画面が古い（読み込み直す）。
 * - `unreadable`：サーバーの答えの中身が、種類の形に合わない（何も入れていない。同期は、直るまで進まない）。
 */
export type DeviceEffect =
  | {
      readonly type: 'trash';
      readonly kind: string;
      readonly id: string;
      readonly value: JsonObject;
      readonly why: 'here' | 'elsewhere' | 'gone';
    }
  | {
      readonly type: 'stash';
      readonly kind: string;
      readonly id: string;
      readonly value: JsonObject;
      readonly whole: boolean;
      readonly why: 'lost' | 'replaced';
    }
  | {
      readonly type: 'notice';
      readonly kind: string;
      readonly id: string;
      readonly what: 'conflict' | 'gone' | 'kept' | 'rejected';
    }
  | { readonly type: 'quota' | 'reload' | 'unreadable' };

/** 手元の1件への、1つの操作の結果。`item` が null なら、手元の覚えを消す。 */
export interface Step {
  readonly item: DeviceItem | null;
  readonly effects: readonly DeviceEffect[];
}

/** 大きすぎて、送らない1件（`buildOutbox`）。`item` は、断られた印を付けた姿（消すことは、無い）。 */
export interface Barred extends Step {
  readonly item: DeviceItem;
}

/** まだ、どのサーバーともやりとりしていない端末の台帳。`device` は、新しく作った、この保存の名前。 */
export function newDeviceMeta(device: string): DeviceMeta {
  return { device, epoch: null, cursor: 0, purged: 0, batch: 0, pending: null, full: false, pass: 0 };
}

function only(item: DeviceItem | null): Step {
  return { item, effects: [] };
}

function sameField(a: Json | undefined, b: Json | undefined): boolean {
  return a === undefined || b === undefined ? a === b : sameJson(a, b);
}

function names(a: JsonObject, b: JsonObject): string[] {
  return [...new Set([...Object.keys(a), ...Object.keys(b)])];
}

/** その項目を、どの番号まで知っているか（受け取った範囲か、自分が入れた版）。 */
function knows(item: DeviceItem, field: string): number {
  return Math.max(item.seq, ownSeq(item.own, field));
}

/** サーバーの1件に、端末が知らない変更があるか。 */
function hasUnseen(item: DeviceItem, row: ServerItem): boolean {
  return Object.entries(row.fieldSeq).some(([field, seq]) => seq > knows(item, field));
}

function prune(own: Readonly<Record<string, number>>, seq: number): Record<string, number> {
  return Object.fromEntries(Object.entries(own).filter(([, at]) => at > seq));
}

/**
 * 手元で、1件を作る・書き換える・ごみ箱から戻す。中身が変わらなければ、何もしない。
 * `value` は、種類の形の確かめを通ったもの（確かめるのは、呼ぶ側）。
 */
export function writeLocal(
  kind: SyncKind,
  item: DeviceItem | undefined,
  name: string,
  id: string,
  value: JsonObject,
): DeviceItem {
  if (item === undefined) {
    return { kind: name, id, value, seq: 0, own: {}, dirty: [WHOLE], known: false, rejected: null, over: false, pass: 0 };
  }
  if (item.value === null) {
    // 名前が中身で決まる種類（取り込み直せるもの・合わせるもの）は、消してから作り直すと、別のもの。
    // 消したことをサーバーがまだ受けていなければ、消すのを先に送る（前の中身と、比べも合わせもしない）。
    // ほかの種類は、消したのを取り消した（ごみ箱から戻した）ものとして、丸ごとを送る。
    const anew = (kind.rule === 'observed' || kind.rule === 'merged') && item.known && item.dirty.includes(DELETED);
    return { ...item, value, dirty: anew ? [DELETED, WHOLE] : [WHOLE], rejected: null, over: false };
  }
  if (kind.rule !== 'fields' || item.dirty.includes(WHOLE)) {
    if (sameJson(item.value, value)) return item;
    return { ...item, value, dirty: item.dirty.includes(DELETED) ? [DELETED, WHOLE] : [WHOLE], rejected: null, over: false };
  }
  const before = item.value;
  const changed = names(before, value).filter((field) => !sameField(fieldOf(before, field), fieldOf(value, field)));
  if (changed.length === 0) return item;
  return { ...item, value, dirty: [...new Set([...item.dirty, ...changed])], rejected: null, over: false };
}

/** 手元で、1件を消す。中身は、ごみ箱へ。 */
export function removeLocal(item: DeviceItem): Step {
  if (item.value === null) return only(item);
  return {
    item: { ...item, value: null, dirty: [DELETED], rejected: null, over: false },
    effects: [{ type: 'trash', kind: item.kind, id: item.id, value: item.value, why: 'here' }],
  };
}

function changeOf(kind: SyncKind, item: DeviceItem): Change {
  const head = { kind: item.kind, id: item.id, base: item.seq, own: item.own };
  const value = item.value;
  if (value === null || item.dirty.includes(DELETED)) return { op: 'delete', ...head };
  const whole =
    kind.rule !== 'fields' ||
    !item.known ||
    item.dirty.includes(WHOLE) ||
    item.dirty.some((field) => fieldOf(value, field) === undefined);
  if (whole) return { op: 'put', ...head, whole: true, fields: value };
  const fields: Record<string, Json> = {};
  for (const field of item.dirty) fields[field] = value[field] as Json;
  return { op: 'put', ...head, whole: false, fields };
}

/**
 * 送る順に並べる。入れ物が、どの順で読んで渡しても、同じ送りになる。
 * 1. 消す変更が、先（保存量の上限に達していても、消す変更は入る。入らない変更の後ろで待たせると、空きを作れなくなる）。
 * 2. 上限で入らなかった1件は、後ろ（先に並べると、ほかの変更が、ずっと送られない）。その中では、小さいものが先（空きに、入りやすい）。
 * 3. 種類の表の順（指される種類が、先）。
 * 4. ID の順。
 */
function inSendOrder(kinds: SyncKinds, dirty: readonly DeviceItem[]): DeviceItem[] {
  const names = Object.keys(kinds);
  const deletes = (item: DeviceItem): boolean => item.value === null || item.dirty.includes(DELETED);
  const rank = (item: DeviceItem): number => (deletes(item) ? 0 : item.over ? 2 : 1);
  const sizes = new Map(dirty.map((item) => [item, item.over && item.value !== null ? jsonSize(item.value) : 0]));
  const size = (item: DeviceItem): number => (rank(item) === 2 ? (sizes.get(item) ?? 0) : 0);
  return [...dirty].sort(
    (a, b) =>
      rank(a) - rank(b) ||
      size(a) - size(b) ||
      names.indexOf(a.kind) - names.indexOf(b.kind) ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
}

/**
 * 次に送る送りを作る。`dirty` は、`dirty` が空でない1件（入れ物が選ぶ）。
 * - 返事を受けていない送りがあれば、作らない（同じ送りを、送り直す）。全部を受け取り直している途中も、作らない。
 * - サーバーが断った1件（`rejected` のあるもの）は、送らない。
 * - 送る順は、`inSendOrder`（渡された順に、よらない）。
 * - サーバーに無いものを消しても、送らない。`drop` は、その、覚えを消してよい1件。
 * - 変更1つが、`SYNC_LIMITS.changeBytes` を越える1件は、送らない（送ると、通信の受け口が、要求ごと断り、その送りが、
 *   いつまでも通らず、後ろの変更も、止まる）。`barred` は、その1件の、書き換えたあとの姿と、知らせ。サーバーが、大きすぎる、と
 *   断ったとき（`settle` の `invalid`・`size`）と、同じ姿にする（本人が直すまで、送らない）。入れ物が、保存する。
 *   見るのは、送りに入れようとした1件だけ（数か大きさで、区切ったあとの1件は、次に送りを作るときに見る）。
 */
export function buildOutbox(
  kinds: SyncKinds,
  meta: DeviceMeta,
  dirty: readonly DeviceItem[],
): { readonly meta: DeviceMeta; readonly drop: readonly DeviceItem[]; readonly barred: readonly Barred[] } {
  if (meta.pending !== null || meta.full) return { meta, drop: [], barred: [] };
  const changes: Change[] = [];
  const drop: DeviceItem[] = [];
  const barred: Barred[] = [];
  let size = 0;
  for (const item of inSendOrder(kinds, dirty)) {
    const kind = kindOf(kinds, item.kind);
    if (kind === undefined || item.rejected !== null || item.dirty.length === 0) continue;
    if (item.value === null && !item.known) {
      drop.push(item);
      continue;
    }
    const change = changeOf(kind, item);
    const bytes = jsonSize(change as unknown as JsonObject);
    if (bytes > SYNC_LIMITS.changeBytes) {
      barred.push({
        item: { ...item, rejected: 'size' },
        effects: [{ type: 'notice', kind: item.kind, id: item.id, what: 'rejected' }],
      });
      continue;
    }
    size += bytes;
    if (changes.length > 0 && (changes.length >= SYNC_LIMITS.pushChanges || size > SYNC_LIMITS.pushBytes)) break;
    changes.push(change);
  }
  if (changes.length === 0) return { meta, drop, barred };
  const batch = meta.batch + 1;
  return { meta: { ...meta, batch, pending: { batch, changes } }, drop, barred };
}

/** サーバーへ送る要求。 */
export function requestOf(meta: DeviceMeta): SyncRequest {
  return {
    format: DATA_FORMAT_VERSION,
    device: meta.device,
    epoch: meta.epoch,
    cursor: meta.cursor,
    full: meta.full,
    batch: meta.pending?.batch ?? 0,
    changes: meta.pending?.changes ?? [],
  };
}

function stillAsSent(item: DeviceItem, change: Change): boolean {
  const value = item.value;
  if (change.op === 'delete' || value === null) return (change.op === 'delete') === (value === null);
  if (change.whole) return sameJson(value, change.fields);
  return Object.entries(change.fields).every(([field, sent]) => sameField(fieldOf(value, field), sent));
}

/**
 * サーバーが受けた分を、手元の1件に書く。`fieldSeq` は、送った項目のうち、いまサーバーが同じ値を持つものと、その番号。
 * 送ったあとで、手元をさらに変えた項目は、まだ送っていないものとして残す。
 */
function credit(kind: SyncKind, item: DeviceItem, change: Change, fieldSeq: Readonly<Record<string, number>>): DeviceItem | null {
  if (change.op === 'delete') {
    const at = seqOf(fieldSeq, DELETED);
    if (item.value !== null) {
      // 消したあとで、手元で戻した・作り直した。消すのは済んだので、次は、手元のものを送る。
      const own = at > 0 ? { ...item.own, [DELETED]: at } : item.own;
      return { ...item, own, dirty: item.dirty.filter((field) => field !== DELETED) };
    }
    // サーバーに、もともと無かった。覚えておくものが無い。
    return at > 0 ? { ...item, own: { [DELETED]: at }, dirty: [], known: true } : null;
  }
  const own: Record<string, number> = {};
  for (const [field, at] of Object.entries({ ...item.own, ...fieldSeq })) {
    if (field !== DELETED) own[field] = at;
  }
  const next = { ...item, own, known: true };
  const value = item.value;
  if (value === null) return next;
  if (kind.rule !== 'fields') {
    return seqOf(fieldSeq, WHOLE) > 0 && sameJson(value, change.fields) ? { ...next, dirty: [] } : next;
  }
  const settled = (field: string): boolean =>
    Object.hasOwn(fieldSeq, field) && sameField(fieldOf(value, field), fieldOf(change.fields, field));
  if (!item.dirty.includes(WHOLE)) return { ...next, dirty: item.dirty.filter((field) => !settled(field)) };
  // 丸ごとを送った。サーバーに1件ができたので、残りは、項目ごとに送る。
  return change.whole ? { ...next, dirty: names(value, change.fields).filter((field) => !settled(field)) } : next;
}

function fresh(row: ServerItem, pass: number): DeviceItem {
  return { kind: row.kind, id: row.id, value: row.value, seq: row.seq, own: {}, dirty: [], known: true, rejected: null, over: false, pass };
}

function lose(item: DeviceItem, next: DeviceItem, lost: JsonObject, whole: boolean): Step {
  return {
    item: next,
    effects: [
      { type: 'stash', kind: item.kind, id: item.id, value: lost, whole, why: 'lost' },
      { type: 'notice', kind: item.kind, id: item.id, what: 'conflict' },
    ],
  };
}

/** 届いていた値が、ほかの端末の変更で書き換わる。前の値を、退避に残す（知らせない）。 */
function keep(item: DeviceItem, before: JsonObject, whole: boolean): DeviceEffect[] {
  return Object.keys(before).length === 0
    ? []
    : [{ type: 'stash', kind: item.kind, id: item.id, value: before, whole, why: 'replaced' }];
}

/** 手元にもサーバーにも、生きた1件がある。項目ごとに見比べる種類。 */
function mergeFields(kind: SyncKind, item: DeviceItem, next: DeviceItem, mine: JsonObject, theirs: JsonObject, row: ServerItem): Step {
  const whole = item.dirty.includes(WHOLE);
  const value: Record<string, Json> = {};
  const dirty: string[] = [];
  const lost: Record<string, Json> = {};
  const replaced: Record<string, Json> = {};
  let conflict = false;
  for (const field of names(mine, theirs)) {
    const here = fieldOf(mine, field);
    const there = fieldOf(theirs, field);
    const differs = !sameField(here, there);
    const unsent = (whole || item.dirty.includes(field)) && differs;
    // 見たうえで変えた項目は、手元の値を残して、送る。見ていない変更があれば、サーバーの値を残す。
    if (unsent && seqOf(row.fieldSeq, field) <= knows(item, field)) {
      dirty.push(field);
      if (here !== undefined) value[field] = here;
      continue;
    }
    if (unsent) {
      conflict = true;
      if (here !== undefined) lost[field] = here;
    } else if (differs && here !== undefined) replaced[field] = here;
    if (there !== undefined) value[field] = there;
  }
  const kept = keep(item, replaced, false);
  if (dirty.length > 0 && kind.idOf(value) !== item.id) {
    // 合わせた1件が、形の確かめを通らない。サーバーの1件を残し、手元の変更は、全部を退避する。
    for (const field of dirty) {
      const here = fieldOf(mine, field);
      if (here !== undefined) lost[field] = here;
    }
    const step = lose(item, { ...next, value: theirs, dirty: [] }, lost, false);
    return { ...step, effects: [...step.effects, ...kept] };
  }
  // 先に進みすぎていて断られた時刻が、サーバーの値に替わったのなら、残りの項目は、送れる。
  const rejected = item.rejected === 'clock' && !dirty.includes(OBSERVED_AT) ? null : next.rejected;
  const merged = { ...next, value, dirty, rejected };
  const step = conflict ? lose(item, merged, lost, false) : only(merged);
  return { ...step, effects: [...step.effects, ...kept] };
}

/** 届いていた、丸ごとの値が、ほかの端末の変更で書き換わるとき、前の値を残すか。 */
function keepsWhole(kind: SyncKind, mine: JsonObject, theirs: JsonObject): boolean {
  // 取り込んだ値は、取り込み直せる。
  if (kind.rule === 'observed') return !kind.isImport(mine);
  if (kind.rule === 'merged') {
    // 手元の分が、相手の値に、もう入っていれば、残すものは無い。
    const merged = kind.merge(theirs, mine);
    return !(merged.has && sameJson(merged.value, theirs));
  }
  return true;
}

/** 手元にもサーバーにも、生きた1件がある。丸ごとを1つとして扱う種類。 */
function mergeWhole(kind: SyncKind, item: DeviceItem, next: DeviceItem, mine: JsonObject, theirs: JsonObject, row: ServerItem): Step {
  const taken = { ...next, value: theirs, dirty: [] };
  if (sameJson(mine, theirs)) return only(taken);
  if (item.dirty.length === 0) return { item: taken, effects: keepsWhole(kind, mine, theirs) ? keep(item, mine, true) : [] };
  if (kind.rule === 'observed' && kind.isImport(mine)) {
    // 取り込んだものは、あとで見た状態を残す。手元のほうが新しければ、そのまま送る。
    // 手元の時刻が、先に進みすぎていて断られていたのなら、どちらがあとか分からないので、サーバーの値にする。
    return only(item.rejected !== 'clock' && kind.replaces(mine, theirs) ? next : taken);
  }
  if (kind.rule === 'merged') {
    const merged = kind.merge(theirs, mine);
    if (merged.has && kind.idOf(merged.value) === item.id) {
      if (sameJson(merged.value, theirs)) return only(taken);
      // 消して、作り直されたのを、知らなかったのなら、合わせない（消した分が、戻る）。
      if (seqOf(row.fieldSeq, DELETED) <= knows(item, DELETED)) return only({ ...next, value: merged.value, dirty: [WHOLE] });
    }
    // 合わせられない。サーバーは、見たうえの変更かどうかを問わず、先に届いた方を残す。
    return lose(item, taken, mine, true);
  }
  return seqOf(row.fieldSeq, WHOLE) <= knows(item, WHOLE) ? only(next) : lose(item, taken, mine, true);
}

/** 送るものが無くなった1件には、直すものも、入るのを待つものも無い。 */
function cleared(step: Step): Step {
  const after = step.item;
  return after !== null && after.dirty.length === 0 && (after.rejected !== null || after.over)
    ? { ...step, item: { ...after, rejected: null, over: false } }
    : step;
}

/**
 * サーバーの1件を、手元の1件に合わせる。
 * 受け取った番号より古いものは、もう見ているので、何もしない。
 */
export function receive(kind: SyncKind, item: DeviceItem | undefined, row: ServerItem, pass: number): Step {
  return cleared(reconcile(kind, item, row, pass, false));
}

/**
 * 送った変更が負けた相手の1件（生きている）に、手元の1件を合わせる。
 * もう受け取った番号の1件でも、見比べる（見たうえで送って、負けることがある：古い取り込み・足すものの無い祈願・合わせられない祈願）。
 * 世代が変わって、土台を戻したあと（`rebase`）は、手元の番号のほうが、相手の1件の番号より、大きいこともある。
 */
function yieldTo(kind: SyncKind, item: DeviceItem, row: ServerItem, pass: number): Step {
  return cleared(reconcile(kind, item, row, pass, true));
}

function reconcile(kind: SyncKind, item: DeviceItem | undefined, row: ServerItem, pass: number, again: boolean): Step {
  if (item === undefined) return only(row.value === null ? null : fresh(row, pass));
  if (!again && row.seq <= item.seq) return only({ ...item, known: true, pass });
  const seq = Math.max(item.seq, row.seq);
  const next: DeviceItem = { ...item, seq, own: prune(item.own, seq), known: true, pass };
  const mine = item.value;
  const theirs = row.value;

  if (theirs === null) {
    if (mine === null) return only({ ...next, own: {}, dirty: [] });
    // 消してから作り直そうとしていた。もう消えているので、作り直したものだけを送る。
    if (item.dirty.includes(DELETED)) return only({ ...next, dirty: [WHOLE] });
    // 自分が消したあとで、手元で戻した。消した印は、自分のもの。
    if (seqOf(item.own, DELETED) >= row.seq) return only(next);
    // ほかの端末で、消された。消されたことを知らない手元の変更では、戻さない。
    const unsent = item.dirty.length > 0;
    return {
      item: { ...next, value: null, own: {}, dirty: [], rejected: null },
      effects: [
        { type: 'trash', kind: item.kind, id: item.id, value: mine, why: unsent ? 'gone' : 'elsewhere' },
        ...(unsent ? [{ type: 'notice', kind: item.kind, id: item.id, what: 'gone' } as const] : []),
      ],
    };
  }

  if (mine === null) {
    const alive = { ...next, value: theirs, own: {}, dirty: [], rejected: null };
    if (item.dirty.includes(DELETED)) {
      // 消そうとしているあいだに、知らない変更があった。消すのを、取りやめる。
      if (!hasUnseen(item, row)) return only(next);
      return { item: alive, effects: [{ type: 'notice', kind: item.kind, id: item.id, what: 'kept' }] };
    }
    // 自分が消すより前の姿なら、消したまま。あとなら、消したのを見たうえで、ほかの端末が作り直した。
    return only(seqOf(item.own, DELETED) > row.seq ? next : alive);
  }

  if (item.dirty.includes(DELETED)) {
    // 消してから作り直そうとしている。知らない変更が無ければ、そのまま。
    if (!hasUnseen(item, row)) return only(next);
    // 知らない変更があった。消すのは取りやめて、ふつうの書き換えとして、見比べる。
    const kept = { dirty: [WHOLE] };
    return mergeWhole(kind, { ...item, ...kept }, { ...next, ...kept }, mine, theirs, row);
  }
  return kind.rule === 'fields'
    ? mergeFields(kind, item, next, mine, theirs, row)
    : mergeWhole(kind, item, next, mine, theirs, row);
}

/** サーバーに、その1件が無い（消した印も、もう無い）と分かったとき。 */
function absent(item: DeviceItem): Step {
  if (item.value === null) return only(null);
  const unsent = item.dirty.length > 0;
  return {
    item: null,
    effects: [
      { type: 'trash', kind: item.kind, id: item.id, value: item.value, why: unsent ? 'gone' : 'elsewhere' },
      ...(unsent ? [{ type: 'notice', kind: item.kind, id: item.id, what: 'gone' } as const] : []),
    ],
  };
}

/** 送り直しへの答え（いまの姿だけ）を、送った値と見比べて、受けた分を書く。 */
function creditSame(kind: SyncKind, item: DeviceItem, change: Change, server: ServerItem): DeviceItem | null {
  const theirs = server.value;
  if (change.op === 'delete') return theirs === null ? credit(kind, item, change, { [DELETED]: server.seq }) : item;
  if (theirs === null) return item;
  if (kind.rule !== 'fields') {
    return sameJson(theirs, change.fields) ? credit(kind, item, change, { [WHOLE]: seqOf(server.fieldSeq, WHOLE) }) : item;
  }
  const same: Record<string, number> = {};
  const sent = change.whole ? names(theirs, change.fields) : Object.keys(change.fields);
  for (const field of sent) {
    if (sameField(fieldOf(theirs, field), fieldOf(change.fields, field))) same[field] = seqOf(server.fieldSeq, field);
  }
  return credit(kind, item, change, same);
}

/** 送った変更1つへの、サーバーの答えを、手元の1件に書く。 */
export function settle(kind: SyncKind, item: DeviceItem, change: Change, result: SyncResult, pass: number): Step {
  // 上限で入らなかった印は、次に上限で断られるまで、付けない。
  const step = answer(kind, item.over ? { ...item, over: false } : item, change, result, pass);
  return cleared(step);
}

function answer(kind: SyncKind, item: DeviceItem, change: Change, result: SyncResult, pass: number): Step {
  switch (result.outcome) {
    case 'applied':
      return only(credit(kind, item, change, result.fieldSeq));
    case 'conflict': {
      const credited = credit(kind, item, change, result.fieldSeq);
      return credited === null ? only(null) : yieldTo(kind, credited, result.item, pass);
    }
    case 'stale':
      return yieldTo(kind, item, result.item, pass);
    case 'kept':
      return receive(kind, item, result.item, pass);
    case 'gone':
      return result.item === null ? absent(item) : receive(kind, item, result.item, pass);
    case 'duplicate':
      if (result.item !== null) {
        const credited = creditSame(kind, item, change, result.item);
        return credited === null ? only(null) : receive(kind, credited, result.item, pass);
      }
      // サーバーに無い。消す変更なら、済んでいる。
      if (change.op === 'delete') return only(credit(kind, item, change, {}));
      // 入れる変更。前に受けたときには、サーバーにあったのなら、そのあとで消されて、消した印も掃除されている
      // （消されたことを知らない手元の1件では、戻さない）。無かったのなら、入っていないので、送り直す。
      return result.held ? absent(item) : only(item);
    case 'quota':
      // 送ったあとで、本人が直していれば、直したものを、ふつうの順で送る。
      return only(stillAsSent(item, change) ? { ...item, over: true } : item);
    case 'invalid':
      // 送ったあとで、本人が直していれば、直したものを送る。
      if (!stillAsSent(item, change)) return only(item);
      return {
        item: { ...item, rejected: result.why },
        effects: [{ type: 'notice', kind: item.kind, id: item.id, what: 'rejected' }],
      };
  }
}

/** サーバーから来た1件が、知っている種類で、中身が、その種類の形に合い、ID も合っているか（消した印は、中身を持たない）。 */
function readable(kinds: SyncKinds, row: ServerItem): boolean {
  const kind = kindOf(kinds, row.kind);
  return kind !== undefined && (row.value === null || kind.idOf(row.value) === row.id);
}

/**
 * サーバーの答えを、手元に合わせた結果。
 * - `items`：変わった1件（名前は `itemKey`）。null は、手元の覚えを消す。
 * - `rebaseAt`：null でなければ、`items` を入れたあとで、手元の全部の1件に `rebase` を当てる（世代が変わった）。
 * - `sweep`：真なら、全部を受け取り終えた。手元の全部の1件に `sweepAbsent` を当ててから、台帳を `finishFullPull` に替える。
 * 入れ物は、これらを、1回の書き込みで入れる。
 */
export interface Reconciled {
  readonly meta: DeviceMeta;
  readonly items: ReadonlyMap<string, DeviceItem | null>;
  readonly effects: readonly DeviceEffect[];
  readonly rebaseAt: number | null;
  readonly sweep: boolean;
}

/**
 * サーバーの答えを、手元に合わせる。`request` は、その答えのもとになった要求。`items` は、送った変更と、返った1件が触れる、手元の1件。
 * 要求を作ったあとで、台帳が変わっていたら、その答えは使わない（同じやりとりを、もう一度する）。
 */
export function applyResponse(
  kinds: SyncKinds,
  meta: DeviceMeta,
  items: ReadonlyMap<string, DeviceItem>,
  request: SyncRequest,
  response: SyncResponse,
): Reconciled {
  const nothing: Reconciled = { meta, items: new Map(), effects: [], rebaseAt: null, sweep: false };
  const pending = meta.pending;
  if (
    request.device !== meta.device ||
    request.epoch !== meta.epoch ||
    request.cursor !== meta.cursor ||
    request.full !== meta.full ||
    request.batch !== (pending?.batch ?? 0)
  ) {
    return nothing;
  }
  if (response.status === 'reload') return { ...nothing, effects: [{ type: 'reload' }] };
  const changes = pending?.changes ?? [];
  if (response.status === 'resync') {
    // 今回は、何も入っていない。送りは、たたむ（手元の変更は、`dirty` に残っている）。全部を受け取り直して、見比べる。
    // 送り直しだったのなら、前に受けたときにサーバーにあった1件は、「サーバーにあった」と覚える
    // （受け取り直して、無ければ、消されている。覚えないと、消されたものを、新しいものとして作り直してしまう）。
    const known = new Map<string, DeviceItem | null>();
    if (response.held.length === changes.length) {
      changes.forEach((change, index) => {
        const key = itemKey(change.kind, change.id);
        const item = items.get(key);
        if (response.held[index] === true && item !== undefined && !item.known) known.set(key, { ...item, known: true });
      });
    }
    const pass = meta.pass + 1;
    return {
      ...nothing,
      meta: { ...meta, epoch: response.epoch, cursor: 0, pending: null, full: true, pass },
      items: known,
      rebaseAt: response.why === 'epoch' ? response.restoredAt : null,
    };
  }

  if (response.results.length !== changes.length) return nothing;
  // サーバーから来た1件は、種類の形の確かめを通ったものだけを使う（DK-0035）。1つでも通らなければ、その答えは、使わない。
  const received = [...response.rows, ...response.results.flatMap((result) => ('item' in result && result.item !== null ? [result.item] : []))];
  if (!received.every((row) => readable(kinds, row))) return { ...nothing, effects: [{ type: 'unreadable' }] };

  // 全部を受け取り直している途中で、サーバーが、まだ受け取っていない番号の、消した印を掃除した。この回で、もう受け取った1件が、
  // そのあとで消されて、印も掃除されたのかもしれない（続きには、もう出てこない）。この答えは使わず、最初から、受け取り直す。
  // （この回の最初の答えで、掃除した番号を覚える。もう受け取った番号までの印は、掃除される前に、受け取っている。）
  if (meta.full && request.cursor > 0 && response.purged > Math.max(meta.purged, request.cursor)) {
    return { ...nothing, meta: { ...meta, cursor: 0, purged: response.purged, pass: meta.pass + 1 } };
  }

  const state = new Map<string, DeviceItem | null>();
  const effects: DeviceEffect[] = response.status === 'quota' ? [{ type: 'quota' }] : [];
  const read = (key: string): DeviceItem | undefined => (state.has(key) ? (state.get(key) ?? undefined) : items.get(key));
  const write = (key: string, step: Step): void => {
    state.set(key, step.item);
    effects.push(...step.effects);
  };

  changes.forEach((change, index) => {
    const key = itemKey(change.kind, change.id);
    const kind = kindOf(kinds, change.kind);
    const item = read(key);
    const result = response.results[index] as SyncResult;
    if (kind !== undefined && item !== undefined) write(key, settle(kind, item, change, result, meta.pass));
  });
  for (const row of response.rows) {
    const key = itemKey(row.kind, row.id);
    const kind = kindOf(kinds, row.kind);
    if (kind !== undefined) write(key, receive(kind, read(key), row, meta.pass));
  }

  return {
    meta: { ...meta, epoch: response.epoch, cursor: response.cursor, purged: response.purged, pending: null },
    items: state,
    effects,
    rebaseAt: null,
    sweep: meta.full && !response.more,
  };
}

/**
 * 世代が変わったとき、手元の1件の土台を、「そこまでは同じ」と言える番号まで戻す。
 * それより後に受け取ったもの・入れたものは、サーバーが知らないものとして、送り直す
 * （先に送り直した端末の値が残り、あとから送り直した端末の値は、退避に入る）。
 */
export function rebase(item: DeviceItem, restoredAt: number): DeviceItem {
  const kept = Object.fromEntries(Object.entries(item.own).filter(([, at]) => at <= restoredAt));
  const lost = Object.keys(item.own).filter((field) => !Object.hasOwn(kept, field));
  if (item.seq <= restoredAt && lost.length === 0) return item;
  if (item.value === null) {
    const resend = item.seq > restoredAt || lost.includes(DELETED);
    return { ...item, seq: Math.min(item.seq, restoredAt), own: kept, dirty: resend ? [DELETED] : item.dirty };
  }
  // 消してから作り直そうとしていたものは、そのまま（戻したサーバーに、前の中身が残っていても、消すのを先に送る）。
  const whole = item.dirty.includes(DELETED) ? [DELETED, WHOLE] : [WHOLE];
  if (item.seq > restoredAt) {
    return { ...item, seq: restoredAt, own: {}, dirty: whole, known: false, rejected: null, over: false };
  }
  const known = item.seq > 0 || Object.keys(kept).length > 0;
  const fields = lost.filter((field) => field !== DELETED);
  const resent = [...new Set([...item.dirty, ...fields])];
  // 送り直す項目が、中身の全部に及ぶなら、丸ごとを送る。消されていたものを作り直していて、戻したサーバーには、
  // 消した印しか無いことがある（項目ごとの送りでは、1件を作れない）。
  const all = Object.keys(item.value).every((field) => resent.includes(field));
  const dirty = !known || all || fields.includes(WHOLE) || item.dirty.includes(WHOLE) ? whole : resent;
  return { ...item, own: kept, dirty, known };
}

/**
 * 全部を受け取り終えたあと、その回で見なかった1件の扱い。
 * サーバーに、あったはずなのに無い1件は、消されている（消した印は、もう掃除されている）。
 */
export function sweepAbsent(item: DeviceItem, pass: number): Step {
  if (item.pass === pass || !item.known) return only(item);
  // 消してから作り直そうとしていた。もう消えているので、作り直したものを、新しいものとして送る。
  if (item.value !== null && item.dirty.includes(DELETED)) return only({ ...item, own: {}, dirty: [WHOLE], known: false });
  return absent(item);
}

/** 全部を受け取り終えたあとの台帳。 */
export function finishFullPull(meta: DeviceMeta): DeviceMeta {
  return { ...meta, full: false };
}

/** 消したことの覚えを、もう消してよいか（サーバーも、その消した印を掃除した）。 */
export function isForgettable(item: DeviceItem, purged: number): boolean {
  return item.value === null && item.dirty.length === 0 && knows(item, DELETED) <= purged;
}
