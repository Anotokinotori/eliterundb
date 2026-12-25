// 道の入口（DK-0064）。API の道は、どれも、最初に `entry` を通す（通していない道があると、試験が止まる。api.test.ts）。
//
// - 道は、機能の名前を名乗る（数える・止めるときの単位。@eliterundb/api-contract の features.ts）。
// - 道は、通す相手（`who`）を名乗る（login/admit.ts。DK-0070）。書かないと、型の確かめで止まる。
// - 止める切り替え（halt.ts。DK-0065・DK-0159）が入っていれば、断る。見るのは、2度：載せた先の秘密 `HALT` は、送り元の確かめより先
//   （共有のデータは、読まない）。管理の画面のボタンの分は、送り元の確かめのあとに、共有のデータから読む（stops.ts）。ボタンの分が
//   分からないときは、落ちたときの断りを返す（通さない）。`open` を名乗った道は、ボタンでは止まらないので、読まない。
//   読んだ値は、道にも渡す（`c.var.stops`。`HALT` と、合わせた値）。
// - 要求1つにつき、1点を数える（usage.ts。DK-0066）。入口が断ったときも、道が落ちたときも、数える。
// - 送り元を確かめる（SEC-DEC-0018 の2）。自分の画面から送られた要求だけを、通す。
//   ほかのサイトから、ブラウザが移ってくる道（Discord からの戻り。DK-0071）だけは、そう名乗って（`from: 'navigation'`）、
//   ページの移動として来た要求を通す（`navigated`）。名乗れるのは、`who` が `anyone` の道だけ（型が止める）。
// - ログインと、入室を確かめる（login/session.ts。DK-0069）。`who` が `anyone` の道では、ログインを読まない。
//   ほかの道では、確かめたアカウントを、道に渡す（`c.var.account`）。`reader`・`member` の道には、関所の中に入った
//   アカウントの型（`Insider`）で渡る。確かめられないとき（共有のデータが読めない）は、
//   落ちたときの断りを返す（通さない。SEC-DEC-0014 の8）。
//   管理の道（`admin-login`・`admin`。DK-0072）では、同じ1回の読みで、管理者かどうかと、パスキーの確かめも読み、
//   管理者として通した印（`c.var.admin`）も、道に渡す。
// - どのアカウントのつもりで送ったかが、要求に書いてあれば（@eliterundb/api-contract の account.ts）、今のログインと比べ、違えば、断る
//   （`other-account`。道の中身は、走らない）。書いてなければ、比べない。だれの要求かは、いつも、ログインが決める（書いた値では、変わらない）。
//   ログインを読まない道では、見ない。
// - 続けて送られる要求の上限（limit.ts。DK-0096）を越えた人の要求を、断る。数えるのは、ログインと入室の確かめを通った人の要求だけ
//   （ログインを読まない道・ログインしていない人の要求は、数えない）。`open` を名乗った道と、`unlimited` を名乗った道は、数えず、断らない。
//   見る順は、`HALT` → 送り元 → ボタンの分 → ログインと入室 → どのアカウントのつもりか → 続けて送られる要求の上限。
//   ボタンの分と、ログインは、並べて読み始めるが、断りの名前は、この順で決まる。
// - 読むだけの方法（GET・HEAD）の道は、何も変えない（変える道を、読むだけの方法で作らない）。
//   読むだけの方法は、送り元を言わない要求（前のブラウザ・ブラウザでない道具・本人がアドレスを開いた）も、通すため。
//   別なのは、4つ。
//   - 共有のデータの表の直し（shared/db.ts。DK-0068）。どの道が最初に使っても、当たる。
//     当たるのは、コードが持つ直しで、だれが起こしても、結果は同じ（要求の中身は、使わない）。
//   - 利用者ごとの入れ物の、表の形の版（user/schema.ts。DK-0077）。入れ物を、初めて起こしたときと、当てていない版が
//     あるときは、起こした要求が、読むだけの方法の道（つないだ端末の一覧）でも、表を作って、版を書く。
//     当たるのは、コードが持つ文で、要求の中身は、使わない。読むだけの方法の道で、起こせるのは、関所の中に入った人の
//     要求だけで、書くのは、その人の入れ物の中。
//   - 利用者ごとの入れ物の、写しを消す予約（user/user-store.ts。DK-0079）。予約があるあいだは、読むだけの方法の道
//     （つないだ端末の一覧）でも、入れ物が、目覚ましを掛け直す。期限が来ていれば、写しと、つないだ端末の一覧と、予約を消す
//     （目覚ましが、そのとき鳴ったのと、同じ結果）。入れ物が、止める切り替えを見ていれば、消さずに、消す時刻を、後ろへずらす。
//     予約を置くこと・取り消すことは、この道では、できない（POST の道だけ）。要求の中身は、使わない。読むだけの方法の道で、
//     起こせるのは、関所の中に入った人の要求だけで、書くのは、その人の入れ物の中。
//   - ほかのサイトから移ってくる道（`from: 'navigation'`）。ページの移動は、GET で来るので、GET で、変える
//     （ログインを作る）。入口の送り元の確かめは、この道を、ほかのサイトから守らない。守るのは、道の中身
//     （始めたブラウザだけが持つ値と、突き合わせる。login/sign-in.ts）。
//   管理者が、相手の入れ物を起こす道（DK-0080）は、見るだけの道（つないだ端末の一覧）も、POST にしてある（入れ物の2つの例外と
//   同じことを、相手の入れ物が書くので、読むだけの方法の道に、しない）。復元の「見る」（DK-0092）も、入れ物を起こすので、POST。
import { ACCOUNT_HEADER, type ApiFeature, ENTRANCE, type EntranceMode, REFUSALS } from '@eliterundb/api-contract';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { haltedAs, haltedBySecret, type Open, type Stops } from './halt.ts';
import { type LimitBindings, overLimit, overLimitRefusal } from './limit.ts';
import { type Admin, type AdminBindings, type AdminLogin, adminOf, type AdminStanding } from './login/admin.ts';
import { forAdmin, type Insider, refusedAs, type Who } from './login/admit.ts';
import { type Account, adminSignedIn, type SessionBindings, signedIn } from './login/session.ts';
import { failure, failureOf, refusal, reportFailure } from './refuse.ts';
import { readStops, type StopBindings } from './stops.ts';
import { count, resultOf, type UsageBindings, type UsageResult } from './usage.ts';

/** 入口が覚える、道の名乗り（`entryOf` で読む形）。`open` と `later` は、一緒に名乗れない（型が止める）。 */
export type Declared = {
  /** この道の機能の名前。 */
  readonly feature: ApiFeature;
  /** この道が、通す相手（login/admit.ts の表）。 */
  readonly who: Who;
  /**
   * この道に来る要求の、送り元の形。書かなければ、自分の画面から送られた要求だけ（`fromOwnPage`）。
   * `navigation`：ほかのサイトからも、ブラウザが移ってくる（`navigated`）。
   */
  readonly from?: 'navigation';
  /**
   * 続けて送られても、断らない道（limit.ts。DK-0096）。本人が、自分のデータと、つないだ端末を守るために使う道が、名乗る
   * （ほかの要求が多すぎて断られているあいだも、いつでも通る）。
   */
  readonly unlimited?: true;
} & (
  | {
      /** 止める切り替えが入っていても、答える範囲。書かなければ、`all` でも、`site` でも、止まる。書いた道は、ボタンでは、止まらない。 */
      readonly open?: Open;
      readonly later?: never;
    }
  | {
      readonly open?: never;
      /** あとでよい道。切り替えに `later` があれば、休む（DK-0067）。 */
      readonly later: true;
    }
);

/**
 * 道が、入口で名乗るもの（`entry` に渡す形）。
 * `from` を名乗れるのは、`who` が `anyone` の道だけ（型が止める。通す相手が、型で `anyone` と決まらない書き方も、止める）。
 * ほかのサイトから移ってきた要求には、ログインのクッキーが付かないので、ログインの要る道には、できない（login/session.ts）。
 */
export type Entry<W extends Who = Who> = Declared & {
  readonly who: W;
  readonly from?: [W] extends ['anyone'] ? 'navigation' : never;
};

/**
 * 入口が、道に渡すもの。`who` が `anyone` の道には、何も渡さない。
 * `reader` の道には、関所が無いとき、ログインしていない人も来る（null）。`signed-in` と `member` の道では、いつも、アカウント。
 * `reader`・`member` の道のアカウントは、関所の中に入った型（`Insider`）。`signed-in` の道のアカウントは、その型でない
 * （入室の前の人も来る）。管理の道のアカウントも、その型でない（管理者は、入室の前でも、通る）。管理の道には、
 * 管理者として通した印も渡す（`admin` の道には、パスキーの確かめが効いている型。login/admin.ts）。
 */
export type EntryVariables<W extends Who> = W extends 'anyone'
  ? object
  : W extends 'admin'
    ? { account: Account; admin: Admin }
    : W extends 'admin-login'
      ? { account: Account; admin: AdminLogin }
      : { account: W extends 'reader' ? Insider | null : W extends 'member' ? Insider : Account };

/** 入口が読んだ、止める物（`HALT` と、ボタンの分を、合わせた値）。`open` を名乗らない道にだけ、渡る（名乗った道では、入口は読まない）。 */
export type StopVariables<O extends Open | undefined> = [O] extends [undefined] ? { stops: Stops } : object;

/** Worker に渡される値のうち、入口が使う分。 */
export type EntryBindings = StopBindings & UsageBindings & SessionBindings & AdminBindings & LimitBindings;

const DECLARED = new WeakMap<object, Declared>();

/** 入口を通った要求（数えるのは、入口。無い道の受け止めと、Worker の入口が、重ねて数えないために、見る）。 */
const ENTERED = new WeakSet<Request>();

/** ログインの今と、管理者としての今を読む。`cookie` は、要求のクッキー。 */
async function signInOf(env: EntryBindings | undefined, who: Who, cookie: string | undefined, now: number): Promise<{ readonly account: Account | null; readonly standing: AdminStanding; readonly admin: AdminLogin | null }> {
  if (!forAdmin(who)) return { account: await signedIn(env, cookie, now), standing: 'none', admin: null };
  const seen = await adminSignedIn(env, cookie, now);
  return seen === null ? { account: null, standing: 'none', admin: null } : { account: seen.account, ...adminOf(env, seen, now) };
}

/** 落ちたことも、値にして受ける（待たなくても、落ちた約束が、宙に残らない）。 */
const caught = <T>(work: Promise<T>): Promise<{ readonly value: T } | { readonly error: unknown }> =>
  work.then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );

/** 道の入口を、関所の形を決めて、作る（試験は、形ごとに作る）。 */
export function entryFor(mode: EntranceMode) {
  return function entry<const W extends Who, const O extends Open | undefined = undefined>(declared: Entry<W> & { readonly open?: O }) {
    const gate = createMiddleware<{ Bindings: EntryBindings; Variables: EntryVariables<W> & StopVariables<O> }>(async (c, next) => {
      const started = Date.now();
      ENTERED.add(c.req.raw);
      // 数えるのは、ここを出る所の、1か所だけ（どこから出ても、1点。断る所を足しても、数え忘れない）。
      // 途中で落ちたときは、初めの値（failed・500）のまま、数える。待った時間は、道へ渡したあとだけ、測る。
      let result: UsageResult = 'failed';
      let status: number = REFUSALS.failed;
      let handed = false;
      try {
        const halt = (halted: NonNullable<ReturnType<typeof haltedAs>>) => {
          result = 'halted';
          status = REFUSALS[halted];
          return refusal(halted);
        };
        // 確かめられない。通さない（ログインが切れた、とも、止まっている、とも答えない）。結果は、初めの値（failed）のまま。
        const unsure = (error: unknown) => {
          reportFailure(error);
          status = REFUSALS[failureOf(error)];
          return failure(error, started);
        };
        const bySecret = haltedBySecret(c.env, declared);
        if (bySecret !== null) return halt(bySecret);
        const sent = { origin: c.req.header('origin') ?? null, site: c.req.header('sec-fetch-site') ?? null, mode: c.req.header('sec-fetch-mode') ?? null, dest: c.req.header('sec-fetch-dest') ?? null };
        if (!(declared.from === 'navigation' ? navigated(c.req.method, c.req.url, sent) : fromOwnPage(c.req.method, c.req.url, sent))) {
          result = 'refused';
          status = REFUSALS['cross-origin'];
          return refusal('cross-origin');
        }
        const passed = c as unknown as Context<{ Variables: { stops: Stops; account: Account | null; admin: AdminLogin | null } }>;
        // 2つを、並べて読み始める。止まっていて、ログインの答えを待たずに断るときも、落ちた答えが、宙に残らないように、包んでおく。
        const reading = declared.open === undefined ? caught(readStops(c.env)) : null;
        const signing = declared.who === 'anyone' ? null : caught(signInOf(c.env, declared.who, c.req.header('cookie'), started));
        if (reading !== null) {
          const read = await reading;
          if ('error' in read) return unsure(read.error);
          const halted = haltedAs(read.value, declared);
          if (halted !== null) return halt(halted);
          passed.set('stops', read.value);
        }
        if (signing !== null) {
          const signed = await signing;
          if ('error' in signed) return unsure(signed.error);
          const { account, standing, admin } = signed.value;
          const refused = refusedAs(mode, declared.who, account, standing);
          if (refused !== null) {
            result = 'refused';
            status = REFUSALS[refused];
            return refusal(refused);
          }
          const meant = c.req.header(ACCOUNT_HEADER);
          if (meant !== undefined && meant !== account?.id) {
            result = 'refused';
            status = REFUSALS['other-account'];
            return refusal('other-account');
          }
          if (account !== null && declared.open === undefined && declared.unlimited !== true && (await overLimit(c.env, account.id, readsOnly(c.req.method)))) {
            result = 'refused';
            status = REFUSALS.busy;
            return overLimitRefusal();
          }
          // `reader`・`member` の道には、ここで、関所の中に入った型になる（型は、`EntryVariables`。上で、通すと決めたあと）。
          // 管理の道には、管理者として通した印も渡す（`admin` の道には、ここで、パスキーの確かめが効いている型になる）。
          passed.set('account', account);
          if (forAdmin(declared.who)) passed.set('admin', admin);
        }
        handed = true;
        await next();
        // 道が Error を投げたときは、落ちたときの受け止めの答えが置かれて、ここへ、ふつうに戻る（`c.error` が付く）。
        // そのときの結果は、受け止めの答えの番号によらず、`failed`（番号は、受け止めの答えのもの）。
        // Error でない値を投げたときは、投げたまま、ここを飛ばす（答えは、Worker の入口が作る。状態 500）。
        // 道が、答えを置かなかったときも、番号は 500（そのあと、振り分けが、落ちたときの受け止めへ回す）。
        if (c.finalized) status = c.res.status;
        if (c.error === undefined) result = resultOf(status);
      } finally {
        count(c.env, declared.feature, result, status, handed ? Math.max(0, Date.now() - started) : 0);
      }
    });
    DECLARED.set(gate, declared);
    return gate;
  };
}

/** 道の入口。道の、最初に置く。関所の形は、今のもの（@eliterundb/api-contract の `ENTRANCE`）。 */
export const entry = entryFor(ENTRANCE);

/** その要求が、道の入口を通ったか（通った要求は、入口が、1点を数える）。 */
export function passedEntry(request: Request): boolean {
  return ENTERED.has(request);
}

/** その関数が、道の入口なら、名乗ったもの（試験が、全部の道を見るのに使う）。 */
export function entryOf(handler: unknown): Declared | undefined {
  return typeof handler === 'function' ? DECLARED.get(handler) : undefined;
}

/** 読むだけの方法か。 */
function readsOnly(method: string): boolean {
  return method === 'GET' || method === 'HEAD';
}

/**
 * 自分の画面から送られた要求か。`url` は、要求の届いたアドレス。`sent` は、ブラウザが付けた送り元（無ければ null）。
 * - `site`（`Sec-Fetch-Site`）があれば、`same-origin` だけを通す。読むだけの方法は、`none`（本人が、アドレスを開いた）も通す。
 * - `origin`（`Origin`）があれば、要求の届いたアドレスの出どころと、同じときだけ通す。
 * - `origin` が無ければ、読むだけの方法だけを通す（確かめられないものは、通さない）。
 */
export function fromOwnPage(method: string, url: string, sent: { readonly origin: string | null; readonly site: string | null }): boolean {
  const reads = readsOnly(method);
  if (sent.site !== null && sent.site !== 'same-origin' && !(reads && sent.site === 'none')) return false;
  if (sent.origin === null) return reads;
  return sent.origin === new URL(url).origin;
}

/**
 * ブラウザが、ページの移動として送った要求か（ほかのサイトからの移動も）。`from: 'navigation'` と名乗った道で、見る。
 * - 方法は、GET だけ（HEAD も、通さない）。
 * - `mode`（`Sec-Fetch-Mode`）があれば、`navigate` だけを通す。`dest`（`Sec-Fetch-Dest`）があれば、`document` だけを通す
 *   （ほかのページが、裏で送る要求・枠の中に読み込む要求を、通さない）。`Sec-Fetch-Site` は、見ない（どこから移ってきても、通す）。
 * - `origin`（`Origin`）があれば、要求の届いたアドレスの出どころと、同じときだけ通す（ページの移動の GET には、付かない）。
 * - どれも無い要求（前のブラウザ・ブラウザでない道具）は、通す。
 */
export function navigated(method: string, url: string, sent: { readonly origin: string | null; readonly mode: string | null; readonly dest: string | null }): boolean {
  if (method !== 'GET') return false;
  if (sent.mode !== null && sent.mode !== 'navigate') return false;
  if (sent.dest !== null && sent.dest !== 'document') return false;
  return sent.origin === null || sent.origin === new URL(url).origin;
}
