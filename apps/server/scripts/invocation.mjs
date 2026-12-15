// wrangler を走らせるときの、引数と環境変数を決める（scripts/wrangler.mjs が使う。DK-0031）。
// 決める所を分けてあるのは、約束（設定を名指しする・Cloudflare へ余分なものを送らない・手元の調べる口を開かない）を、
// 試験で守るため（同じフォルダの wrangler.test.mjs）。
import { join } from 'node:path';

/**
 * wrangler の置き場。リポジトリの根の node_modules の中、と決める（ロックファイルのとおりに入れた所。DK-0018）。
 * 道具の場所から上へ探さない（探すと、途中のフォルダの node_modules にある、同じ名前の物が先に見つかる）。
 */
export const wranglerHome = (root) => join(root, 'node_modules', 'wrangler');

/**
 * いつも、この値にする環境変数（今の環境変数が逆を言っていても）。
 * - WRANGLER_SEND_METRICS：使い方の情報を送らない。
 * - WRANGLER_SEND_ERROR_REPORTS：wrangler が落ちたときの、出力とエラーの中身を送らない（尋ねさせもしない）。
 * - CLOUDFLARE_CF_FETCH_ENABLED：手元で動かすときに、要求の場所の情報を Cloudflare から取ってこない。
 * - X_LOCAL_EXPLORER・X_LOCAL_OBSERVABILITY：手元で動かすときに、調べる口（手元の Worker の一覧・記録した要求とログを読む口）を開かない。
 */
export const FIXED_ENV = {
  WRANGLER_SEND_METRICS: 'false',
  WRANGLER_SEND_ERROR_REPORTS: 'false',
  CLOUDFLARE_CF_FETCH_ENABLED: 'false',
  X_LOCAL_EXPLORER: 'false',
  X_LOCAL_OBSERVABILITY: 'false',
};

/**
 * 受けない引数（名前は、頭の - と、途中の - _ を除き、小文字にして比べる。wrangler は --env-file を --envFile とも読むため）。
 * - config（-c）：別の設定を名指しする。
 * - cwd：別のフォルダで動かす（そのフォルダの .env を読む）。
 * - env-file：環境変数を、ファイルから足す（Cloudflare の API の場所なども、足せる）。
 */
const REFUSED_LONG = new Set(['config', 'cwd', 'envfile']);
const REFUSED_SHORT = ['c'];

function refused(arg) {
  if (arg.startsWith('--')) {
    const name = arg.slice(2).split('=')[0];
    // 1字の名前は、短い名前として読まれる（--c は、-c と同じ）。
    if (name.length === 1) return REFUSED_SHORT.includes(name);
    const plain = name.toLowerCase().replace(/[-_]/g, '');
    // 頭に no を付けた形（--no-config・--no-c）は、その引数を打ち消す書き方。これも止める（1字の名前を打ち消す形も）。
    const negated = plain.startsWith('no') ? plain.slice(2) : null;
    return REFUSED_LONG.has(plain) || (negated !== null && (REFUSED_LONG.has(negated) || REFUSED_SHORT.includes(negated)));
  }
  // 短い引数は、まとめて書ける（-ec は、-e と -c）。まとめた中に入っていても、止める。
  if (arg.startsWith('-')) return REFUSED_SHORT.some((c) => arg.slice(1).split('=')[0].includes(c));
  return false;
}

/**
 * args：wrangler に渡す命令と引数。env：今の環境変数。config：この Worker の設定のファイル。
 * 返すもの：{ args, env }。別の設定・別の場所・環境変数のファイルを名指しする引数が入っていたら、止まる（名指しするのは、この Worker の設定だけ）。
 */
export function invocation(args, env, config) {
  for (const a of args) {
    if (refused(a)) {
      throw new Error('設定のファイル・動かす場所・環境変数のファイルは、引数で渡しません（scripts/wrangler.mjs が、この Worker の wrangler.jsonc を名指しします）。');
    }
  }
  return {
    args: [...args, '--config', config],
    env: { ...env, ...FIXED_ENV },
  };
}
