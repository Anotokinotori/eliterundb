// 止める切り替え（DK-0065）。止める物の名前は、2か所にあり、どちらかが止めていれば、止まる。
//
// 1. 載せた先の秘密 `HALT`（MOD-DEC-0005・MOD-DEC-0013）。動かしている人が、載せた先の設定に書く。データベースを使わない（SEC-DEC-0018 の1）。
//    名前は、空白（か、コンマ・読点・中黒）で区切る。大文字と小文字は、区別しない。値は、NFKC で整えてから読む（全角の英字・コンマ・空白など、
//    同じ字の、別の形を、もとの字として読む。日本語の入力のまま、打たれることがある）。
//    - `all`：全部の道を止める（`site` では止めない道も。`open: 'always'` と名乗った道のほか）。
//    - `site`：サイトを止める（入口で `open: 'maintenance'` と名乗った道のほか）。
//    - `later`：あとでよい道を休む（入口で `later: true` と名乗った道。DK-0067）。
//    - 機能の名前（`API_FEATURES`）：その機能の道を止める（`open: 'always'` と名乗った道は、機能の名前でも、止まらない）。
//    - `off`（これだけ）か、値が無い・空：何も止めない。
//    - 読めない値（知らない名前がある・`off` と、ほかの名前が一緒・文字でない）は、`all` として扱う
//      （止めたつもりで、止まっていない、を作らない）。値そのものは、答えにも、記録にも出さない。
// 2. 管理の画面のボタン（MOD-DEC-0004。DK-0156）。共有のデータの表 `site_stops`（読む所は、stops.ts。押す所は、admin/site.ts）。名前は、`site` か、
//    ボタンで止められる機能（`isStoppable`）。それ以外の名前の行は、`site` として読む。`HALT` で止めている物は、外せない。
//
// 2つは、読んだあとに合わせる（`mergeStops`）。止めるかを決める関数は、合わせた値（`Stops`）か、ボタンの分が分からなかったこと（`Unsure`）を
// 受け取る。ボタンの分が分からなくても、`HALT` だけで止まると分かる物は、止まっている。残りは「分からない」：道は、通さない。新しい人の
// アカウントは、作らない。消さず、消す時刻も動かさない。
//
// `HALT` だけを読む口（`haltSecretOf`）を使ってよいのは、次の所だけ：
// - 入口の、はじめの確かめ（`haltedBySecret`）。これで止まる道は、ボタンの分を読まずに、その断りで答える。`open` を名乗る道は、これだけで
//   決まる（ボタンでは、止まらない）。
// - `/api/health` の `halt` と、管理の「見る」（admin/site.ts）の `halt`（秘密が効いたかを、見る所）。
// - 復元の、支度・当て直す・写しから戻す口と、「見る」の `halted`（recovery/restore.ts・reapply.ts。DK-0083・DK-0091）：`HALT` の `site` の
//   あいだだけ動く。ボタンの分は、共有のデータと一緒に、途中で変わる。
// - 利用者ごとの入れ物が、自分に渡された値を見る所（user/user-store.ts。呼ぶ側から渡された分と、合わせて見る）。
//
// 止めても答える道は、入口の名乗り（`open`）で決まる。止めたときの断りは、`maintenance`（`all`・`site`）と
// `feature-stopped`（機能）。`later` で休んだときは、`feature-resting`（止めたのとは、別の名前。呼んだ側が、見分ける）。
// いくつかに当たるときは、この順で、先のもの。
//
// 道でない処理（裏で回すもの）は、始める前に、自分で読んで（stops.ts の `stopsOf`）、止まっていれば、休む。今あるのは、4つ。
// - 時刻で動く処理（scheduled.ts。見る所は、account/withdrawal.ts の `cancellingHalted`。DK-0082）。止まっていれば、予約の、消す時刻を
//   後ろへずらす。共有のデータの印を進める所（DK-0090）と、切ったもの・消したものの記録に、書けなかった分を足す所（DK-0083）は、
//   止まっていても・分からなくても、動く。取り下げた記録を戻す道の、どれかが止まっていれば、取り下げた記録の、消す時刻も、同じにずらす
//   （見る所は、records/erase.ts の `returningHalted`。DK-0133）。
// - 利用者ごとの入れ物が、サーバーの写しを消す所（user/user-store.ts。見る所は、user/stores.ts の `erasureHalted`。DK-0079）。
//   目覚ましが鳴ったときは、自分で読む。道が、その入れ物を呼ぶときは、道の側で読んだ分を、入れ物に渡す。
//   この2つは、本人が、予約を取り消すのに通る道の、どれかが止まっているあいだは、消さない（`haltsAny`）。
// - 週ごとの写し（recovery/backups.ts。DK-0084）。サイトが止まっていれば、取らず、使えなくなったものだけを消す（`siteHalting`）。
//   機能の名前・`later` では、休まない。管理者が、手で取るときは、止まっていても、取る（DK-0091）。
// - ゲームの表の取得元を見に行く所（catalog/watch.ts の `visitCatalog`。DK-0101）。表を配る道（機能の名前は `catalog`。`later: true`）と、
//   同じ決まりで、休む。管理者が、今すぐ見に行くときは、休まない。
// 別のプログラムが従うものも、2つある：画像（機能の名前は `pictures`。DK-0106）と、地図（`map`。DK-0115）。どちらも、
// そのものは、別の置き場所が配るので、画面と、載せ直す道具が、今の様子を、サーバーに聞いて、自分で止まる（`servesFrom`）。
import { API_FEATURES, type ApiFeature, isStoppable } from '@eliterundb/api-contract';

/** 止める物（`HALT` を読んだもの）。 */
export type Halt = {
  /** 全部を止める（読めない値のときも）。 */
  readonly all: boolean;
  /** 管理の道のほかを止める。 */
  readonly site: boolean;
  /** あとでよいものを休む。 */
  readonly later: boolean;
  /** 止める機能（一覧の順）。 */
  readonly features: readonly ApiFeature[];
  /** 値が、決めた書き方だったか。 */
  readonly readable: boolean;
};

/** 止めても答える範囲。`maintenance`：`site` では止めない（止めたまま、調べて戻すのに使う道）。`always`：どの切り替えでも止めない。 */
export type Open = 'maintenance' | 'always';

/** 切り替えの名前（機能の名前には、使えない）。順は、`all`・`site`・`later`・`off`（下で、この順に取り出す）。 */
export const HALT_WORDS = ['all', 'site', 'later', 'off'] as const;

/** Worker に渡される値のうち、切り替えの分。 */
export type HaltBindings = {
  /** 止めるものの名前（上の書き方）。載せた先の秘密。ふだんは、無い。 */
  HALT?: string;
};

const [ALL, SITE, LATER, OFF] = HALT_WORDS;
const NO_FEATURES: readonly ApiFeature[] = Object.freeze([]);
const NONE: Halt = Object.freeze({ all: false, site: false, later: false, features: NO_FEATURES, readable: true });
const UNREADABLE: Halt = Object.freeze({ all: true, site: false, later: false, features: NO_FEATURES, readable: false });

/** Worker に渡された値から、`HALT` だけを読む（使ってよい所は、上の並び）。投げない。 */
export function haltSecretOf(env: { readonly HALT?: unknown } | undefined): Halt {
  return readHalt(env?.HALT);
}

/** 切り替えの値を読む。投げない。 */
export function readHalt(value: unknown): Halt {
  if (value === undefined) return NONE;
  if (typeof value !== 'string') return UNREADABLE;
  const words = new Set(value.normalize('NFKC').toLowerCase().split(/[\s,、・]+/).filter((word) => word !== ''));
  if (words.size === 0) return NONE;
  if (words.has(OFF)) return words.size === 1 ? NONE : UNREADABLE;
  const features = API_FEATURES.filter((feature) => words.delete(feature));
  const all = words.delete(ALL);
  const site = words.delete(SITE);
  const later = words.delete(LATER);
  return words.size === 0 ? { all, site, later, features, readable: true } : UNREADABLE;
}

declare const MERGED: unique symbol;
/** `HALT` と、ボタンの分を、合わせた値。作るのは、`mergeStops` だけ（型の印。`HALT` だけを読んだ値は、この型でない）。 */
export type Stops = Halt & { readonly [MERGED]: true };
/** ボタンの分が、分からない（読めない・待つ長さを過ぎた）。`secret` は、`HALT` の分。`error` は、落ちた訳。 */
export type Unsure = { readonly secret: Halt; readonly error: unknown };
/** 止める物を読んだ結果（stops.ts の `stopsOf`）。 */
export type Reading = Stops | Unsure;
/** 止まっているか。`unknown`：分からない（どちらかに決めずに、消さない・作らない・通さない）。 */
export type Halting = 'halted' | 'running' | 'unknown';

/** `HALT` の分に、ボタンの分（表の名前）を合わせる。ボタンで止められる機能でない名前は、どれも `site` として読む。 */
export function mergeStops(secret: Halt, names: readonly string[]): Stops {
  const features = API_FEATURES.filter((feature) => secret.features.includes(feature) || (isStoppable(feature) && names.includes(feature)));
  const merged: Halt = { ...secret, site: secret.site || names.some((name) => !isStoppable(name)), features };
  return merged as Stops;
}

/** 道（か、裏で回す処理）の名乗りのうち、止めるかを決める分。 */
type DeclaredOpen = { readonly feature: ApiFeature; readonly open?: Open | undefined; readonly later?: boolean | undefined };
type Halted = 'maintenance' | 'feature-stopped' | 'feature-resting';

function refusalOf(halt: Halt, declared: DeclaredOpen): Halted | null {
  if (declared.open === 'always') return null;
  if (halt.all) return 'maintenance';
  if (halt.site && declared.open !== 'maintenance') return 'maintenance';
  if (halt.features.includes(declared.feature)) return 'feature-stopped';
  return halt.later && declared.later === true && declared.open === undefined ? 'feature-resting' : null;
}

/**
 * この道（か、裏で回す処理）を、今、止めるなら、断りの名前。止めないなら、null。
 * `open` を名乗ったものは、`later` では、休まない（止めたまま、調べて戻す道・いつも答える道を、巻き込まない）。
 */
export const haltedAs = (stops: Stops, declared: DeclaredOpen): Halted | null => refusalOf(stops, declared);
/** `HALT` だけで、この道を止めるなら、断りの名前（ボタンの分は、見ていない）。 */
export const haltedBySecret = (env: { readonly HALT?: unknown } | undefined, declared: DeclaredOpen): Halted | null => refusalOf(haltSecretOf(env), declared);

function haltingOf(reading: Reading, halts: (halt: Halt) => boolean): Halting {
  if ('secret' in reading) return halts(reading.secret) ? 'halted' : 'unknown';
  return halts(reading) ? 'halted' : 'running';
}

/** 道の名乗り（`haltedAs` に渡す形）を、いくつか並べたもの。 */
export type DeclaredList = readonly DeclaredOpen[];

/** 並べた名乗りの、どれかが、止まっているか。 */
export const haltsAny = (reading: Reading, list: DeclaredList): Halting => haltingOf(reading, (halt) => list.some((declared) => refusalOf(halt, declared) !== null));

/** サイトが、止まっているか（`all`・`site`・読めない `HALT`）。機能の名前・`later` は、見ない。 */
export const siteHalting = (reading: Reading): Halting => haltingOf(reading, ({ all, site }) => all || site);

/** 別の置き場所が配るもの（画像・地図）を、出してよいか。全部を止めている・`HALT` が読めないときも、出さない。分からなければ、null。 */
export function servesFrom(reading: Reading, feature: 'pictures' | 'map'): boolean | null {
  const halting = haltsAny(reading, [{ feature, open: 'maintenance' }]);
  return halting === 'unknown' ? null : halting === 'running';
}
