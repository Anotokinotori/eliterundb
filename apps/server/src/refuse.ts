// 断りの答えを作る（DK-0064）。名前と、状態の番号は、約束事（@eliterundb/api-contract）のとおり。
import { REFUSALS, refusalBody, type RefusalCode } from '@eliterundb/api-contract';

/** 断りの答え。本文は、名前だけ（訳も、サーバーの中の様子も、入れない）。 */
export function refusal(code: RefusalCode): Response {
  return Response.json(refusalBody(code), { status: REFUSALS[code] });
}

/**
 * 落ちた所を、動かしている人の手元の記録（console）に出す。出すのは、例外の種類の名前と、コードの位置（8 つまで）だけ
 * （OPS-DEC-0011）。メッセージは、出さない（利用者の値が、入りうる）。種類の名前も、名前らしい文字のときだけ出す。
 */
export function reportFailure(error: unknown): void {
  if (!(error instanceof Error)) {
    console.error('api failed', typeof error);
    return;
  }
  console.error('api failed', NAME.test(error.name) ? error.name : 'Error', ...positionsOf(error).slice(0, 8));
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
