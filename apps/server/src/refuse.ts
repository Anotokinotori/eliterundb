// 断りの答えを作る（DK-0064）。名前と、状態の番号は、約束事（@eliterundb/api-contract）のとおり。
import { REFUSALS, refusalBody, type RefusalCode } from '@eliterundb/api-contract';

/** 断りの答え。本文は、名前だけ（訳も、サーバーの中の様子も、入れない）。 */
export function refusal(code: RefusalCode): Response {
  return Response.json(refusalBody(code), { status: REFUSALS[code] });
}

/**
 * 落ちた所を、動かしている人の手元の記録（console）に出す。出すのは、例外の種類の名前と、コードの位置（8 行まで）だけ。
 * メッセージは、出さない（利用者の値が、入りうる）。種類の名前も、名前らしい文字のときだけ出す。
 */
export function reportFailure(error: unknown): void {
  if (!(error instanceof Error)) {
    console.error('api failed', typeof error);
    return;
  }
  console.error('api failed', NAME.test(error.name) ? error.name : 'Error', ...framesOf(error).slice(0, 8));
}

const NAME = /^[A-Za-z_$][A-Za-z0-9_$]{0,63}$/;
const FRAME = /^\s+at .*:\d+:\d+\)?$/;

/**
 * 位置の行（「at … :行:桁」の形）。`stack` の頭は、「種類の名前: メッセージ」（メッセージが無ければ、種類の名前だけか、「種類の名前: 」）。
 * メッセージが、何行あっても、そこまでを切り落としてから拾う（メッセージの中の、位置の行に似た行を、拾わない）。
 * 頭が、その形でなければ、位置は、出さない。
 */
function framesOf(error: Error): string[] {
  const stack = typeof error.stack === 'string' ? error.stack : '';
  const head = headLength(stack, error.message);
  return head < 0 ? [] : stack.slice(head).split('\n').filter((line) => FRAME.test(line));
}

/** `stack` の頭の長さ。頭が、決まった形でなければ、-1。 */
function headLength(stack: string, message: string): number {
  const line = stack.includes('\n') ? stack.indexOf('\n') : stack.length;
  const first = stack.slice(0, line);
  if (message === '') return NAME.test(first.endsWith(': ') ? first.slice(0, -2) : first) ? line : -1;
  const at = stack.indexOf(`: ${message}`);
  const end = at + 2 + message.length;
  return at > 0 && at < line && (end === stack.length || stack[end] === '\n') ? end : -1;
}
