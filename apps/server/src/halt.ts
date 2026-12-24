// 止める切り替え（DK-0065）。動かしている人が、載せた先の設定（Worker の秘密 `HALT`）に、止めるものの名前を書く
// （MOD-DEC-0005・MOD-DEC-0013。データベースを使わない。SEC-DEC-0018 の1）。名前は、空白（か、コンマ・読点・中黒）で区切る。
// 大文字と小文字は、区別しない。値は、NFKC で整えてから読む（全角の英字・コンマ・空白など、同じ字の、別の形を、
// もとの字として読む。日本語の入力のまま、打たれることがある）。
//
// - `all`：全部の道を止める（`site` では止めない道も。`open: 'always'` と名乗った道のほか）。
// - `site`：サイトを止める（入口で `open: 'maintenance'` と名乗った道のほか）。
// - `later`：あとでよい道を休む（入口で `later: true` と名乗った道。DK-0067）。
// - 機能の名前（`API_FEATURES`）：その機能の道を止める（`open: 'always'` と名乗った道は、機能の名前でも、止まらない）。
// - `off`（これだけ）か、値が無い・空：何も止めない。
// - 読めない値（知らない名前がある・`off` と、ほかの名前が一緒・文字でない）は、`all` として扱う
//   （止めたつもりで、止まっていない、を作らない）。値そのものは、答えにも、記録にも出さない。
//
// 止めても答える道は、入口の名乗り（`open`）で決まる。止めたときの断りは、`maintenance`（`all`・`site`）と
// `feature-stopped`（機能）。`later` で休んだときは、`feature-resting`（止めたのとは、別の名前。呼んだ側が、見分ける）。
// いくつかに当たるときは、この順で、先のもの。
//
// 道でない処理（裏で回すもの）は、始める前に、自分で `haltedAs` を呼んで、止まっていれば、休む。
// 今あるのは、4つ。
// - 時刻で動く処理（scheduled.ts。読み方は、account/withdrawal.ts の `cancellingHalted`。DK-0082）。止まっていれば、予約の、消す時刻を
//   後ろへずらす。共有のデータの印を進める所（DK-0090）と、切ったもの・消したものの記録に、書けなかった分を足す所（DK-0083）は、
//   止まっていても、動く。取り下げた記録を戻す道の、どれかが止まっていれば、取り下げた記録の、消す時刻も、同じにずらす（読み方は、
//   records/erase.ts の `returningHalted`。DK-0133）。
// - 利用者ごとの入れ物が、サーバーの写しを消す所（user/user-store.ts。読み方は、user/stores.ts の `erasureHalted`。DK-0079）。
//   道が、その入れ物を呼ぶときは、道に渡された値で読んだ切り替えも、入れ物に渡す（user/stores.ts の `userStore`・`userStoreFor`）。
//   この2つは、本人が、予約を取り消すのに通る道の、どれかが止まっているあいだは、消さない（`haltsAny`）。
// - 週ごとの写し（recovery/backups.ts。DK-0084）。`all`・`site` で止まっていれば、取らず、使えなくなったものだけを消す（名乗りでなく、
//   切り替えの値を、じかに読む）。機能の名前・`later` では、休まない。管理者が、手で取るときは、止まっていても、取る（DK-0091）。
// - ゲームの表の取得元を見に行く所（catalog/watch.ts の `visitCatalog`。DK-0101）。表を配る道（機能の名前は `catalog`。`later: true`）と、
//   同じ切り替えで、休む。管理者が、今すぐ見に行くときは、休まない。
// 別のプログラムが、切り替えに従うものも、2つある：画像（機能の名前は `pictures`。DK-0106）と、地図（`map`。DK-0115）。どちらも、
// そのものは、別の置き場所が配るので、画面と、載せ直す道具が、切り替えの今を、サーバーに聞いて、自分で止まる（`servesFrom`）。
// 逆に、`site` のあいだだけ動く口もある：復元の、支度・当て直す・写しから戻す（recovery/restore.ts・reapply.ts。DK-0083・DK-0091）。
import { API_FEATURES, type ApiFeature } from '@eliterundb/api-contract';

/** 切り替えの値を、読んだもの。 */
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

/** Worker に渡された値から、切り替えを読む。投げない。 */
export function haltOf(env: { readonly HALT?: unknown } | undefined): Halt {
  return readHalt(env?.HALT);
}

/** 別の置き場所が配るもの（画像・地図）を、出してよいか。全部を止めている・切り替えが読めないときも、出さない（止めたつもりで、出ている、を作らない）。 */
export function servesFrom(env: { readonly HALT?: unknown } | undefined, feature: 'pictures' | 'map'): boolean {
  const { all, features } = haltOf(env);
  return !all && !features.includes(feature);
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

/**
 * この道（か、裏で回す処理）を、今、止めるなら、断りの名前。止めないなら、null。
 * `open` を名乗ったものは、`later` では、休まない（止めたまま、調べて戻す道・いつも答える道を、巻き込まない）。
 */
export function haltedAs(
  halt: Halt,
  declared: { readonly feature: ApiFeature; readonly open?: Open | undefined; readonly later?: boolean | undefined },
): 'maintenance' | 'feature-stopped' | 'feature-resting' | null {
  if (declared.open === 'always') return null;
  if (halt.all) return 'maintenance';
  if (halt.site && declared.open !== 'maintenance') return 'maintenance';
  if (halt.features.includes(declared.feature)) return 'feature-stopped';
  return halt.later && declared.later === true && declared.open === undefined ? 'feature-resting' : null;
}

/** 道の名乗り（`haltedAs` に渡す形）を、いくつか並べたもの。 */
export type DeclaredList = readonly Parameters<typeof haltedAs>[1][];

/** 渡された値が、並べた名乗りの、どれかを止める値か。 */
export function haltsAny(env: { readonly HALT?: unknown } | undefined, list: DeclaredList): boolean {
  const halt = haltOf(env);
  return list.some((declared) => haltedAs(halt, declared) !== null);
}
