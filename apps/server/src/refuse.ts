// 断りの答えを作る（DK-0064）。名前と、状態の番号は、約束事（@eliterundb/api-contract）のとおり。
// 落ちたときの答えも、ここで作る（`failure`）。落ちたときの断りは、`failed`。共有のデータの、その日の枠が尽きたときだけ、`busy`
// （`busy` は、続けて送られる要求の上限を越えたときにも、返す。そちらは、limit.ts）。
import { REFUSALS, refusalBody, type RefusalCode } from '@eliterundb/api-contract';

/** 断りの答え。本文は、名前だけ（訳も、サーバーの中の様子も、入れない）。 */
export function refusal(code: RefusalCode): Response {
  return Response.json(refusalBody(code), { status: REFUSALS[code] });
}

// 共有のデータ（D1）の、その日の枠（読む行・書く行）が尽きたときの、誤りの文（DK-0068）。文書にある文は、
// 「… exceeded D1's free tier daily row read limit.」の形。語の並びが変わっても拾うように、3つの語が、全部あるかを見る。
const DAILY_LIMIT = [/exceeded/i, /daily/i, /limit/i] as const;

/** 1日の枠が変わる時刻（UTC の 0 時）を、少し過ぎるまで、待たせる（秒）。 */
const DAILY_MARGIN_SECONDS = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 落ちたときの、断りの名前。共有のデータの、その日の枠が尽きたときは `busy`（呼んだ側は、あとで試す）。ほかは `failed`。
 * 見るのは、投げられた値と、そのもと（`cause`）の、メッセージ。
 */
export function failureOf(error: unknown): 'busy' | 'failed' {
  let at: unknown = error;
  for (let depth = 0; depth < 4 && at instanceof Error; depth++) {
    const { message } = at;
    if (DAILY_LIMIT.every((word) => word.test(message))) return 'busy';
    at = at.cause;
  }
  return 'failed';
}

/**
 * 落ちたときの答え（中身は、出さない）。`busy` には、枠が戻る時刻までの待ち時間（`Retry-After`。秒）を付ける。
 * `now` は、今の時刻（ミリ秒）。
 */
export function failure(error: unknown, now: number = Date.now()): Response {
  const code = failureOf(error);
  const response = refusal(code);
  if (code === 'busy') response.headers.set('Retry-After', String(Math.ceil((DAY_MS - (now % DAY_MS)) / 1000) + DAILY_MARGIN_SECONDS));
  return response;
}

/** 決まった文（`sealed`）。`busy` の文は、`DAILY_LIMIT` の語を、全部持つ（`failureOf` が、`busy` と読む）。 */
const SEALED = { busy: 'exceeded daily limit', failed: 'failed' } as const;

/**
 * 落ちた訳（`failureOf` の読み）だけを運ぶ、決まった文の例外を、新しく作る。もとの、メッセージ・種類の名前・もと（`cause`）は、
 * 運ばない（もとのメッセージは、利用者の値を、持ちうる）。`failureOf(sealed(e))` は、`failureOf(e)` と同じ。
 * 利用者ごとの入れ物が、落ちたことを、外（呼んだ側）へ投げるときに使う（user/user-store.ts）。
 */
export function sealed(error: unknown): Error {
  return new Error(SEALED[failureOf(error)]);
}

/**
 * 記録の頭に付ける語。`api failed`：API の道で落ちた。`user store failed`：利用者ごとの入れ物の中で落ちた（user/user-store.ts）。
 * `user store cleanup failed`：入れ物が、答えたあとの掃除で落ちた（要求には、答えている）。`scheduled failed`：時刻で動く処理で落ちた（scheduled.ts）。
 * `cut log failed`：切ったもの・消したものの記録（recovery/）に、書けなかった・読めなかった（書けないまま、操作を進めたときも）。
 * `backup failed`：週ごとの写しの入れ物の中で落ちた（取れなかった・消せなかった・一覧を読めなかった。recovery/backup-store.ts）。
 * `catalog failed`：ゲームの表の取得元を見に行く入れ物の中で落ちた（共有のデータの側。取得元の側で落ちたことは、共有のデータに残す。catalog/）。
 * `limit failed`：続けて送られる要求の上限を、確かめられなかった（要求は、通している。limit.ts）。
 * `stops failed`：ボタンで止めている物か、知らせを、読めなかった（答えた・ほかの仕事を続けた所だけ。入口で断ったときは、`api failed`。stops.ts）。
 */
export type FailureLabel = 'api failed' | 'user store failed' | 'user store cleanup failed' | 'scheduled failed' | 'cut log failed' | 'backup failed' | 'catalog failed' | 'limit failed' | 'stops failed';

/**
 * 落ちた所を、動かしている人の手元の記録（console）に出す。出すのは、例外の種類の名前と、コードの位置（8 つまで）だけ
 * （OPS-DEC-0011）。メッセージは、出さない（利用者の値が、入りうる）。種類の名前も、名前らしい文字のときだけ出す。
 */
export function reportFailure(error: unknown, label: FailureLabel = 'api failed'): void {
  if (!(error instanceof Error)) {
    console.error(label, typeof error);
    return;
  }
  // 共有のデータの、その日の枠が尽きたときは、決まった語で、そう書く（メッセージは、出さないので、ほかに、見分ける手がかりが無い）。
  const busy = failureOf(error) === 'busy' ? ['daily-limit'] : [];
  console.error(label, NAME.test(error.name) ? error.name : 'Error', ...busy, ...positionsOf(error).slice(0, 8));
}

const NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const FRAME = /^\s+at (?:async )?(?:.* \()?([^\s()]+:\d+:\d+)\)?$/;

/**
 * コードの位置（ファイル:行:桁）。`stack` の、位置の行（「    at 関数の名前 (ファイル:行:桁)」か、「    at ファイル:行:桁」。
 * 待っていた、名前の無い関数は、「    at async ファイル:行:桁」）から、
 * 位置だけを取り出す。関数の名前は、出さない（実行中に決まる文字が、入りうる）。
 * `stack` の頭は、「種類の名前: メッセージ」（メッセージが無ければ、種類の名前だけか、「種類の名前: 」）。メッセージが、何行あっても、
 * そこまでを切り落としてから拾う（メッセージの中の、位置の行に似た行を、拾わない）。頭が、その形でなければ、位置は、出さない。
 */
function positionsOf(error: Error): string[] {
  const stack = typeof error.stack === 'string' ? error.stack : '';
  const positions: string[] = [];
  for (const line of stack.slice(headLength(stack, error.message)).split('\n')) {
    const position = FRAME.exec(line)?.[1];
    if (position !== undefined) positions.push(position);
  }
  return positions;
}

/** `stack` の頭の長さ。頭が、決まった形でなければ、全部を、頭として扱う（位置を、拾わない）。 */
function headLength(stack: string, message: string): number {
  const line = stack.includes('\n') ? stack.indexOf('\n') : stack.length;
  const first = stack.slice(0, line);
  if (message === '') return NAME.test(first.endsWith(': ') ? first.slice(0, -2) : first) ? line : stack.length;
  const at = stack.indexOf(`: ${message}`);
  const end = at + 2 + message.length;
  return at > 0 && at < line && stack[end] === '\n' ? end : stack.length;
}
