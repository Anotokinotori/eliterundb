// API の口（DK-0008：枠は Hono。画面は、ここの型から、型つきの窓口を作る。apps/web/src/api/client.ts）。
//
// - API の道は、全部 /api の下に置く。Worker が先に受けるのは /api/ の下だけで、ほかの道は、Worker を動かさずに
//   静的なファイル（画面）が返る（wrangler.jsonc の assets.run_worker_first。DK-0031）。
// - 画面のワークスペースは、このファイルを型としてだけ読み込み、型の確かめで、画面の設定のまま中身を確かめる。
//   ここから型を辿れる所には、Workers だけにある型（バインディングの型など）を出さない（画面の型の確かめが止まる）。
// - 道は、どれも、最初に `entry` を通す（機能の名前・通す相手・止める切り替え・送り元の確かめ・ログインと入室の確かめ・数える）。
//   本文のある道は、次に `body`。断りは、決まった形で返す（DK-0064）。
import { REFUSALS } from '@eliterundb/api-contract';
import { Hono } from 'hono';
import { entry, type EntryBindings, passedEntry } from './entry.ts';
import { haltOf } from './halt.ts';
import { type GateBindings, gateState } from './login/gate.ts';
import { CLEARED_COOKIE, endSession, readEpoch, tokenOf } from './login/session.ts';
import { failure, refusal, reportFailure } from './refuse.ts';
import { shared } from './shared/db.ts';
import { count, NO_ROUTE } from './usage.ts';

/** Worker に渡される値（載せるときに渡すもの。DK-0032）。Workers だけにある型は、ここに書かない（上のとおり）。 */
export type Bindings = EntryBindings &
  GateBindings & {
  /** 載せた版の番号（Git のコミット。40桁）。載せる道具が渡す。手元と試験では、無い。 */
  COMMIT?: string;
};

/** 載せた版の番号。40桁の番号のときだけ返す（ほかの値は、出さない）。 */
function commitOf(env: Bindings | undefined): string | null {
  const value = env?.COMMIT;
  return value !== undefined && /^[0-9a-f]{40}$/.test(value) ? value : null;
}

/**
 * ログインの秘密（DK-0069・DK-0070）の、今の様子。載せた先の画面では、秘密の値が見えないので、効いたかを、ここで見る。
 * ログインの代は、決めた書き方（日付の形）のときだけ、値を出す。入口の鍵は、様子だけ（値は、出さない）。
 */
function loginOf(env: Bindings | undefined) {
  const { state, epoch } = readEpoch(env);
  return { epoch: { state, value: epoch }, gate: { state: gateState(env) } } as const;
}

/** API の全部の道。 */
export const api = new Hono<{ Bindings: Bindings }>()
  .basePath('/api')
  // 動いていることが分かる口。秘密でも個人の情報でもない、決まった値と、載せた版の番号と、止める切り替えの今と、
  // ログインの秘密の今だけを返す（載せた先が、載せた版で答えているかを、載せる道具が読む。リポジトリは公開なので、番号は秘密ではない）。
  // 止めていても、答える（止めたまま、直した版を載せて、確かめる。切り替えの値は、載せた先の画面では見えないので、ここで見る）。
  .get('/health', entry({ feature: 'health', who: 'anyone', open: 'always' }), (c) =>
    c.json({ status: 'ok', commit: commitOf(c.env), halt: haltOf(c.env), login: loginOf(c.env) } as const),
  )
  // 共有のデータ（D1）が、読めて、表が、このコードの求める版まで来ていることが分かる口（DK-0068）。返すのは、表の版だけ。
  // 載せたあとの確かめ（tools/deploy/smoke.mjs）が読む。サイトを止めていても、答える（止めたまま、直した版を載せて、確かめる）。
  // 読むだけの方法だが、当てていない直しがあれば、ここで当たる（載せた直後に、確かめが、直しを当てさせる。shared/db.ts）。
  .get('/health/data', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), async (c) => c.json({ status: 'ok', schema: await shared.check(c.env) } as const))
  // ログインの今（DK-0069）。ログインしていなければ、入口が `signed-out` で断る。返すのは、自分のアカウントの番号と、入室を
  // 許可されているか、だけ。サイトを止めていても、答える（管理者が、止めたまま入るときに、自分がだれかを、画面が知る。DK-0065）。
  .get('/session', entry({ feature: 'session', who: 'signed-in', open: 'maintenance' }), (c) => c.json({ id: c.var.account.id, admitted: c.var.account.admitted }))
  // ログアウト（DK-0069）。ログインが切れていても、受ける。この端末のクッキーは、いつも消す（共有のデータから消せなかったときも。
  // そのときは、クッキーを消したうえで、落ちたときの断りを返す）。サイトを止めていても、受ける。
  .post('/session/sign-out', entry({ feature: 'session', who: 'anyone', open: 'maintenance' }), async (c) => {
    const token = tokenOf(c.req.header('cookie'));
    c.header('Set-Cookie', CLEARED_COOKIE);
    if (token !== null) {
      try {
        await endSession(await shared.open(c.env), token);
      } catch (error) {
        reportFailure(error);
        // 落ちたものとして、数える（入口は、`c.error` を見て、結果を `failed` にする。DK-0066）。
        c.error = error instanceof Error ? error : new Error('sign-out failed');
        const failed = failure(error);
        failed.headers.append('Set-Cookie', CLEARED_COOKIE);
        // 型は、うまくいった答えだけを、画面に見せる（落ちたときの断りは、どの道でも、同じ形）。
        return failed as never;
      }
    }
    return c.json({});
  })
  // 無い道（その方法を受けない道も）。入口を通らないので、ここで数える（DK-0066）。入口を通った要求が、だれにも答えられずに、
  // ここへ落ちたときは、入口が数える（重ねて数えない）。
  .notFound((c) => {
    if (!passedEntry(c.req.raw)) count(c.env, NO_ROUTE, 'refused', REFUSALS['not-found'], 0);
    return refusal('not-found');
  })
  // 道の中で、落ちた。中身は、答えに出さない（Error でない値が投げられたときは、ここを通らず、入口〔index.ts〕が受ける）。
  // 共有のデータの、その日の枠が尽きたときだけ、`busy`（DK-0068）。ほかは、`failed`。
  .onError((error) => {
    reportFailure(error);
    return failure(error);
  });

/** 画面が、型つきの窓口を作るのに使う型。 */
export type Api = typeof api;
