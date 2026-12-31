// ログインの、出かけと、戻り（DK-0071・DK-0140）。いちど、外（Discord）へ出て、`/?login=結果` に戻る。
// 開いていた住所は、そのタブの覚えに置いておき、戻ったら、そこへ置き換える。
import { isLoginResult, LOGIN_RESULT_PARAM, type LoginResult } from '@eliterundb/api-contract';
import { PROCEDURES, readAddress } from '@eliterundb/domain';
import { ask, REPLY_WAIT } from '../api/ask.ts';
import type { ApiClient } from '../api/client.ts';
import type { TabMemory } from '../navigation/fresh.ts';

const KEY = 'erd:return';

/** 戻ってよい所か：住所の表にある画面と、手続きの道だけ。ほかは、ホーム。`#` は、持って行かない（鍵が入ることがある）。 */
export function returnTo(href: string | null): string {
  if (href === null) return '/';
  const at = readAddress(href.replace(/#.*$/s, ''));
  return at.page !== null || PROCEDURES.some((head) => at.href.startsWith(head)) ? at.href : '/';
}

/** 住所から、ログインの結果を取り出す。href は、結果を消した、開く住所。at：出かける前に見ていた、履歴の1件の鍵（位置を戻すため）。 */
export function arriveFromLogin(href: string, memory: TabMemory): { href: string; result: LoginResult | null; at?: string } {
  const [, before = '', search = '', hash = ''] = /^([^?#]*)(\?[^#]*)?(#.*)?$/s.exec(href) ?? [];
  const pairs = search.slice(1).split('&').filter(Boolean);
  const mine = pairs.filter((pair) => pair.split('=')[0] === LOGIN_RESULT_PARAM);
  // 手続きの道の `?` は、相手の物（1字も変えない）。
  if (mine.length === 0 || PROCEDURES.some((head) => before.startsWith(head))) return { href, result: null };
  const rest = pairs.filter((pair) => !mine.includes(pair));
  const result = mine[0]?.split('=')[1];
  const plain = `${before}${rest.length ? `?${rest.join('&')}` : ''}${hash}`;
  if (before !== '/' || !isLoginResult(result)) return { href: plain, result: null };
  let kept: string | null = null;
  try {
    kept = memory?.getItem(KEY) ?? null;
    memory?.removeItem(KEY);
  } catch {
    // 覚えが使えなければ、ホームに戻る。
  }
  const [away = null, at] = kept?.split(' ') ?? [];
  const to = returnTo(away);
  return { href: to, result, ...(at && to === away && { at }) };
}

/** asking：出かける前に、書きかけを消してよいかを、尋ねている。dropped：答えを待つあいだに、やめた。wrong-key：渡した鍵が、合わない（出かけていない）。 */
export type SignIn = 'leaving' | 'asking' | 'dropped' | 'stopped' | 'busy' | 'failed' | 'wrong-key';

type SignInParts = {
  client: ApiClient;
  memory: TabMemory;
  /** いまの住所と、履歴の1件の鍵。 */
  here: string;
  at?: string;
  /** その住所へ出かける。すぐには出かけず、尋ねているなら false。 */
  leave: (url: string) => boolean;
  /** 答えを待つあいだに、やめていないか。 */
  wanted: () => boolean;
  /** 入口の鍵（申請するとき）。 */
  key?: string;
  /** やめる合図。 */
  stop?: AbortSignal;
};
/** ログインを始める。うまくいけば、Discord へ移る。 */
export async function signIn({ client, memory, here, at = '', leave, wanted, key, stop }: SignInParts): Promise<SignIn> {
  const reply = await ask((init) => client.api.login.discord.$post({ json: key === undefined ? {} : { key } }, { init }), REPLY_WAIT, stop);
  if (stop?.aborted || !wanted()) return 'dropped';
  if (reply.type === 'busy') return 'busy';
  if (reply.type === 'refused') return ['feature-stopped', 'maintenance'].includes(reply.code) ? 'stopped' : 'failed';
  if (reply.type !== 'ok' || !reply.body.url.startsWith('https://')) return 'failed';
  if (key !== undefined && !reply.body.keyed) return 'wrong-key';
  try {
    memory?.setItem(KEY, `${returnTo(here)} ${at}`.trim()); // 住所に、空白は入らない
  } catch {
    // 覚えられなければ、ホームに戻る。
  }
  return leave(reply.body.url) ? 'leaving' : 'asking';
}

/** 出かけ始めてから、これだけたってもまだ居るなら、出かけなかったとみる（ミリ秒）。ブラウザの「中止」や、スマホで Discord のアプリに替わったことは、知らされない。 */
export const STILL_HERE = 6_000;

/** 押したことが断られた訳が、ログインにあるときの、文の頭（code は、API の断りの名前）。画面は、いまの人の物に替わるので、続けて、変えていないことを言う。 */
export const lostLogin = (code: string): string | null =>
  code === 'signed-out' ? 'ログインが切れていたので、' : code === 'other-account' ? 'ほかのタブでログインが替わったので、' : null;

/** 戻ってきたときの、うまくいかなかった訳。 */
export const LOGIN_TROUBLE: Record<Exclude<LoginResult, 'signed-in'>, string> = {
  'key-needed': 'はじめての方は、先にトークンを入れてください。',
  cancelled: 'ログインをやめました。',
  expired: 'ログインが途中で切れました。もう一度、始めてください。',
  maintenance: 'メンテナンス中のため、はじめての方は、いまは入れません。',
  suspended: 'このアカウントでは、利用できません。',
  busy: 'アクセスが集中しています。時間をおいて、もう一度、始めてください。',
  failed: 'ログインできませんでした。もう一度、始めてください。',
};
