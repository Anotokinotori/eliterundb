// wrangler を走らせるときの、引数と環境変数を決める（scripts/wrangler.mjs が使う。DK-0031）。
// 決める所を分けてあるのは、約束（設定を名指しする・Cloudflare へ余分なものを送らない・手元の調べる口を開かない）を、
// 試験で守るため（同じフォルダの wrangler.test.mjs）。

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
 * args：wrangler に渡す命令と引数。env：今の環境変数。config：この Worker の設定のファイル。
 * 返すもの：{ args, env }。別の設定を名指しする引数が入っていたら、止まる（名指しするのは、この Worker の設定だけ）。
 */
export function invocation(args, env, config) {
  for (const a of args) {
    if (a === '--config' || a === '-c' || a.startsWith('--config=') || a.startsWith('-c=')) {
      throw new Error('設定のファイルは、引数で渡しません（scripts/wrangler.mjs が、この Worker の wrangler.jsonc を名指しします）。');
    }
  }
  return {
    args: [...args, '--config', config],
    env: { ...env, ...FIXED_ENV },
  };
}
