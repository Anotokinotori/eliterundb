// speedrun.com の順位表を、読みに行く（DK-0163。DATA-DEC-0020）。呼ぶのは、管理者の操作（src-place.ts）だけ。ここは、読むだけ（共有のデータには、触らない）。
//
// - 行き先は、決まった1つの場所だけ。転送は、追わない。ここで要求に入れる字は、どれも、ここに書いたもの（利用者の値も、
//   連絡先も、入れない）。時間と大きさに、上限を付ける。
// - 読めなければ、訳を返す：`unreachable`（届かない・200 でない・大きすぎる）・`busy`（要求が多いと断られた）・`broken`（JSON でない・
//   形や順が違う・場所が決まらない）。
// - 一覧は、確かめられた古い順に、場所（何件め）で聞く。前に見た所より前の走りが消えると、場所が前へずれるので、1つ前から読んで、前に見た
//   時刻より後のものだけを取る。ページの頭が、もう新しいものなら、ずれている：はさんで狭めて、境目を探す。使うのは、境目（見た走りと、
//   新しい走りの、つながり）が、1つのページの中にあるときだけ（別々に聞いた2つのページは、同じ時点のものとは限らない）。
// - 同じ時刻に確かめられた走りは、分けない：続きがあるかもしれないページでは、いちばん後ろの時刻の分を、次の回に残す。確かめられて
//   `SRC_SETTLE_MS` たたない走りも、次の回に残す（あとから、それより前の時刻の走りが、一覧に出てくることがあるため）。
import { z } from 'zod';
import { parseJson, readBytes } from '../body.ts';
import type { Get } from '../catalog/watch.ts';
import { SRC_GAME, type SrcRun, srcRunOf } from './src-rules.ts';

export const SRC_RUNS_URL = 'https://www.speedrun.com/api/v1/runs';
const USER_AGENT = 'record-list-reader/1.0';
/** 1回に読む走りの数。 */
export const SRC_PAGE = 20;
/** 1回の答えの、大きさの上限（バイト。20 件で、4万ほど）。 */
export const SRC_MAX_BYTES = 500_000;
/** 1つの操作で、答えを待つ時間の上限（ミリ秒。何回読みに行っても、合わせて）。 */
export const SRC_WAIT_MS = 20_000;
/** 1つの操作で、読みに行く回数の上限。 */
export const SRC_READS_MAX = 14;
/** 確かめられてから、候補に出すまで待つ長さ（もとの場所の答えが覚えられる、5分より長くする）。 */
export const SRC_SETTLE_MS = 10 * 60 * 1000;

export type SrcFailure = 'unreachable' | 'busy' | 'broken';
/** どこまで見たか。`seenUntil`：この時刻までの走りは、見終えている。`position`：次に見る場所。 */
export type SrcPlace = { readonly seenUntil: number; readonly position: number };
/** 続きの走り。`next`：これを見終えたときの場所。`more`：この後ろにも、もう読める走りがある。 */
export type SrcReading = { readonly runs: readonly SrcRun[]; readonly next: SrcPlace; readonly more: boolean };

/** 1つの答え（JSON の値）を取る。`gone`：その番号の走りが無い。 */
async function ask(get: Get, path: string, signal: AbortSignal): Promise<{ readonly value: unknown } | SrcFailure | 'gone'> {
  try {
    const response = await get(`${SRC_RUNS_URL}${path}`, { headers: { Accept: 'application/json', 'User-Agent': USER_AGENT }, redirect: 'manual', signal });
    if (response.status !== 200) {
      // 中身は、読まずに捨てる（捨てられなくても、答えは同じ）。
      response.body?.cancel().catch(() => undefined);
      return response.status === 404 ? 'gone' : response.status === 420 || response.status === 429 ? 'busy' : 'unreachable';
    }
    const bytes = await readBytes(response.body, SRC_MAX_BYTES);
    return bytes === null ? 'unreachable' : (parseJson(bytes) ?? 'broken');
  } catch {
    return 'unreachable';
  }
}

const LIST = z.object({ data: z.array(z.unknown()).max(SRC_PAGE), pagination: z.object({ offset: z.int(), max: z.literal(SRC_PAGE), size: z.int() }) });

/** 一覧の、`offset` 件めからの1ページ。確かめられた時刻の、古い順でなければ、`broken`。 */
async function pageAt(get: Get, offset: number, signal: AbortSignal): Promise<readonly SrcRun[] | SrcFailure> {
  const answer = await ask(get, `?game=${SRC_GAME}&status=verified&orderby=verify-date&direction=asc&max=${SRC_PAGE}&offset=${offset}&embed=players`, signal);
  if (typeof answer === 'string') return answer === 'gone' ? 'unreachable' : answer;
  const list = LIST.safeParse(answer.value);
  if (!list.success || list.data.pagination.offset !== offset || list.data.pagination.size !== list.data.data.length) return 'broken';
  const runs = await Promise.all(list.data.data.map(srcRunOf));
  const sound = runs.filter((run) => run !== null);
  return sound.length === runs.length && sound.every((run, i) => i === 0 || run.at >= (sound[i - 1]?.at ?? 0)) ? sound : 'broken';
}

/** `from` の続きの走りを、1ページまで読む。 */
export async function readNext(get: Get, from: SrcPlace, now: number): Promise<SrcReading | SrcFailure> {
  const signal = AbortSignal.timeout(SRC_WAIT_MS);
  // `low` は、見た走りだと分かった場所（まだ分からなければ、いちばん前）。`high` は、新しい走りか、終わりの後ろだと分かった場所。
  let [low, high] = [0, Infinity];
  let offset = Math.max(0, from.position - 1);
  // ずれは、たいてい少しなので、はじめは、近くへ戻る。戻るたびに、倍にする。
  let back = SRC_PAGE - 1;
  for (let turn = 0; turn < SRC_READS_MAX; turn++) {
    const page = await pageAt(get, offset, signal);
    if (typeof page === 'string') return page;
    const first = page.findIndex((run) => run.at > from.seenUntil);
    if (offset > 0 && (first === 0 || page.length === 0)) {
      if (offset <= low) low = 0;
      high = offset;
      offset = Math.max(low + Math.floor((high - low) / 2), high - back);
      back *= 2;
      continue;
    }
    const isFull = page.length === SRC_PAGE;
    if (first === -1 && isFull) {
      low = offset + SRC_PAGE - 1;
      offset = high === Infinity ? low : low + Math.floor(Math.max(0, high - low) / 2);
      continue;
    }
    const start = first === -1 ? page.length : first;
    const last = page.at(-1)?.at ?? 0;
    // この後ろにも、もう読める走りがあるかもしれない。
    const goesOn = isFull && last <= now - SRC_SETTLE_MS;
    const settled = page.filter((run) => run.at <= now - SRC_SETTLE_MS && !(isFull && run.at === last)).length;
    if (goesOn && settled <= start) {
      // 新しい走りが、いちばん後ろの時刻の分だけ。その1つ前から、読み直す。それだけで1ページになるなら、分けずには読めない。
      if (start <= 1) return 'broken';
      low = offset + start - 1;
      offset = low;
      continue;
    }
    const runs = page.slice(start, Math.max(start, settled));
    return { runs, next: { seenUntil: runs.at(-1)?.at ?? from.seenUntil, position: offset + start + runs.length }, more: goesOn };
  }
  return 'broken';
}

/** 番号を指して、1つの走りを読む。無い・確かめられていない・ほかのゲームの走りなら、`gone`。 */
export async function readRunBy(get: Get, id: string): Promise<SrcRun | SrcFailure | 'gone'> {
  const answer = await ask(get, `/${id}?embed=players`, AbortSignal.timeout(SRC_WAIT_MS));
  if (typeof answer === 'string') return answer;
  const one = z.object({ data: z.object({ id: z.string() }) }).safeParse(answer.value);
  if (!one.success || one.data.data.id !== id) return 'broken';
  return (await srcRunOf((answer.value as { readonly data: unknown }).data)) ?? 'gone';
}
