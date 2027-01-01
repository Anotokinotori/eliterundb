// API の口（DK-0008：枠は Hono。画面は、ここの型から、型つきの窓口を作る。apps/web/src/api/client.ts）。
//
// - API の道は、全部 /api の下に置く。Worker が先に受けるのは /api/ の下だけで、ほかの道は、Worker を動かさずに
//   静的なファイル（画面）が返る（wrangler.jsonc の assets.run_worker_first。DK-0031）。
// - 画面のワークスペースは、このファイルを型としてだけ読み込み、型の確かめで、画面の設定のまま中身を確かめる。
//   ここから型を辿れる所には、Workers だけにある型（バインディングの型など）を出さない（画面の型の確かめが止まる）。
// - 道は、どれも、最初に `entry` を通す（機能の名前・通す相手・止める切り替え・送り元の確かめ・ログインと入室の確かめ・
//   続けて送られる要求の上限・数える）。
//   本文のある道は、次に `body`（本文を、そのまま、利用者ごとの入れ物へ渡す道は、`rawBody`）。断りは、決まった形で返す（DK-0064）。
import { type DeviceTraits, deviceTraitsOf, ENTRANCE, loginReturn, type Notice, NOTICE_KINDS, NOTICE_LENGTH, REFUSALS, STOP_NAMES } from '@eliterundb/api-contract';
import { catalogKindSchema, COST_CLASSES, enemyClassSchema, labelSchema, type PartsListPage, type RecordListPage } from '@eliterundb/domain';
import { deviceNameSchema, type SyncRequest, type SyncResponse } from '@eliterundb/sync';
import { Hono, type TypedResponse } from 'hono';
import { z } from 'zod';
import { cancelWithdrawal, requestWithdrawal } from './account/withdrawal.ts';
import { grant, invite, listApplications, listInvitations, listMembers, refuse, revoke, uninvite } from './admin/admission.ts';
import { approveFound, declineFound, reviewCatalog, setCost, withdrawEntry } from './admin/catalog.ts';
import { approvedKinds, decideKinds, reviewKinds } from './admin/enemyKinds.ts';
import { eraseCopyOf, holdSyncOf, keepCopyOf, listDevicesOf, lookAtCopyOf, releaseSyncOf, rewindCopyOf, unlinkDeviceOf } from './admin/copies.ts';
import { listLog } from './admin/log.ts';
import { lift, listSuspensions, signOut, suspend } from './admin/measures.ts';
import { attachNumber, detachNumber, listDetached } from './admin/numbers.ts';
import { resumeSite, setNotice, siteNow, stopSite } from './admin/site.ts';
import { cancelWithdrawalOf, listWithdrawals } from './admin/withdrawals.ts';
import { body, rawBody } from './body.ts';
import { approvedCatalog } from './catalog/entries.ts';
import { approvedIcons, foundPicture } from './catalog/pictures.ts';
import { type CatalogBindings, checkNow, type Get } from './catalog/watch.ts';
import { commitOf, type CommitBindings } from './commit.ts';
import { entry, type EntryBindings, passedEntry } from './entry.ts';
import { type Halt, haltSecretOf, servesFrom } from './halt.ts';
import { ADMIN_CHALLENGE_MS, adminState, beginCheck, endCheck, finishCheck } from './login/admin.ts';
import { type DiscordBindings, discordState } from './login/discord.ts';
import { type GateBindings, gateState, opensGate } from './login/gate.ts';
import { selfIn } from './login/self.ts';
import { CLEARED_COOKIE, endSession, readEpoch, sessionCookie, tokenOf } from './login/session.ts';
import { beginLogin, finishLogin } from './login/sign-in.ts';
import { noticesOf } from './notices.ts';
import type { BackupBindings } from './recovery/backups.ts';
import type { CutBindings } from './recovery/cuts.ts';
import { approveRequest } from './records/approve.ts';
import { ADD_BODY, DAILY_BODY, DECLINE_BODY, FIX_BODY, ID_BODY, LINK_BODY, NAME_BODY, NARROW_BODY, PART_BODY, PLACE_BODY, RECORD_BODY_BYTES, RECORD_ID_BODY_BYTES, RENAME_BODY, RESEND_BODY, REWRITE_BODY, RUNNER_BODY, RUNNER_QUERY, SEEN_BODY, SEND_BODY, SHOWN_QUERY, SRC_LOOK_BODY, SRC_PLACE_BODY, SRC_RUNNERS_QUERY, SRC_TAKE_BODY, WAITING_QUERY } from './records/bodies.ts';
import { dailyLimit, setDailyLimit } from './records/daily.ts';
import { amendRequest, declineRequest, eraseRecord, fixRecord, hideRecord, showRecord } from './records/moderate.ts';
import { nameRunner } from './records/names.ts';
import { listOwn, readOwn } from './records/own.ts';
import { eraseSeat, listSeats, placeRecord } from './records/place.ts';
import { addParts, dropRecord, narrowRecord, returnRecord } from './records/published.ts';
import { cancelRequest, resend, sendFix, sendRecord } from './records/requests.ts';
import { listWaiting, readForReview } from './records/review.ts';
import { hideRecordsOf, listHiddenRunners, listRecordsOf, renameRunner } from './records/runners.ts';
import { type RecordDetail, shownRecord } from './records/shown.ts';
import { listParts, listShown } from './records/shown-list.ts';
import { showing } from './records/showing.ts';
import { linkRunner, listSrcRunners, partRunner } from './records/src-link.ts';
import { lookAtNext, lookAtRun, placeRun, takeNext } from './records/src-place.ts';
import { reapplyCuts } from './recovery/reapply.ts';
import { lookAt, prepareRollback, restoreBackup, takeNow } from './recovery/restore.ts';
import { failure, refusal, reportFailure } from './refuse.ts';
import { shared } from './shared/db.ts';
import { stopsOf } from './stops.ts';
import { count, NO_ROUTE } from './usage.ts';
import { type UserBindings, userStore } from './user/stores.ts';

/** Worker に渡される値（載せるときに渡すもの。DK-0032）。Workers だけにある型は、ここに書かない（上のとおり）。 */
export type Bindings = EntryBindings &
  GateBindings &
  DiscordBindings &
  UserBindings &
  CutBindings &
  BackupBindings &
  CatalogBindings &
  CommitBindings;

/**
 * ログインの秘密（DK-0069・DK-0070・DK-0071・DK-0072）の、今の様子。載せた先の画面では、秘密の値が見えないので、効いたかを、ここで見る。
 * ログインの代は、決めた書き方（日付の形）のときだけ、値を出す。入口の鍵と、Discord のアプリの番号・秘密と、管理者の
 * Discord の番号・パスキーは、様子だけ（値は、出さない）。
 */
function loginOf(env: Bindings | undefined) {
  const { state, epoch } = readEpoch(env);
  return { epoch: { state, value: epoch }, gate: { state: gateState(env) }, discord: discordState(env), admin: adminState(env) } as const;
}

/** 外へ、読みに行く（行き先と、送るものは、呼ぶ側が決める）。 */
const outside: Get = (url, init) => fetch(url, init);

/** ログインを作る道の、本文の上限（バイト）。入るのは、入口の鍵が1つだけ。 */
const LOGIN_BODY_BYTES = 1024;
/**
 * だれにでも見せる、サイトの今。止めている物は、`HALT` と、ボタンの分を、合わせたもの（`all`・`site`・`features` だけ）。知らせは、出している全部。
 * どちらも、分からなければ、null（並べて読み、それぞれ、`STOPS_WAIT_MS` まで待つ）。
 */
async function siteOf(env: Bindings | undefined): Promise<{ readonly stopped: Pick<Halt, 'all' | 'site' | 'features'> | null; readonly notices: readonly Notice[] | null }> {
  const [reading, notices] = await Promise.all([stopsOf(env), noticesOf(env)]);
  return { stopped: 'secret' in reading ? null : { all: reading.all, site: reading.site, features: reading.features }, notices };
}

/** 入口の鍵として、受ける文字の長さの上限（鍵の書き方〔login/gate.ts〕より、長い値は、形の確かめで断る）。 */
const KEY_TEXT = z.string().max(256);
const KEY_BODY = z.object({ key: KEY_TEXT });
const START_BODY = z.object({ key: KEY_TEXT.optional() });

/** 管理の道の、本文の上限（バイト）。いちばん大きいのは、認証器の答え。 */
const ADMIN_BODY_BYTES = 8192;
/** 認証器の答え（login/passkey.ts の `Assertion`）。どれも、URL に使える base64 の文字。中身は、確かめの中で読む。 */
const ASSERTION_BODY = z.object({ id: z.string().max(1364), clientDataJSON: z.string().max(4096), authenticatorData: z.string().max(2048), signature: z.string().max(1024) });
/** アカウントの番号を、1つ。 */
const ACCOUNT_BODY = z.object({ accountId: z.string().min(1).max(64) });
/** Discord の番号を、1つ（数字 15〜20 桁）。 */
const DISCORD_ID_BODY = z.object({ discordId: z.string().regex(/^\d{15,20}$/) });
/** アカウントの番号と、Discord の番号を、1つずつ。 */
const NUMBER_BODY = z.object({ ...ACCOUNT_BODY.shape, ...DISCORD_ID_BODY.shape });
/** 利用を止める本文。`until` は、期限（1970 年からのミリ秒）。期限が無いときは、null と書く（欄を省いた本文は、受けない）。 */
const SUSPEND_BODY = z.object({ discordId: z.string().regex(/^\d{15,20}$/), until: z.number().int().min(1).max(9_999_999_999_999).nullable() });
/** 時刻を、1つ（1970 年からのミリ秒）。 */
const TIME = z.number().int().min(1).max(9_999_999_999_999);
/** 復元の道（DK-0091・DK-0092）の本文。`against`：比べる写しの時刻。`to`：戻す先の時刻。`takenAt`：戻す写しの時刻。`anyway`：足りないと断られたあとに、それでも進む。 */
const LOOK_BODY = z.object({ against: TIME.optional() });
const PREPARE_BODY = z.object({ to: TIME });
const APPLY_BODY = z.object({ anyway: z.boolean().optional() });
const RESTORE_BODY = z.object({ takenAt: TIME, anyway: z.boolean().optional() });
/** 止める・戻す道（DK-0159）の本文。戻すほうは、表にある名前なら、どれでも（止められる名前の外も）受ける。 */
const STOP_BODY = z.strictObject({ name: z.enum(STOP_NAMES) });
const RESUME_BODY = z.strictObject({ name: z.string().min(1).max(64) });
/** 知らせの本文（DK-0160）。`text`：1行の文。消すときは、null と書く（欄を省いた本文は、受けない）。 */
const NOTICE_BODY = z.strictObject({ kind: z.enum(NOTICE_KINDS), text: labelSchema(NOTICE_LENGTH).nullable() });
/** 操作の履歴の続き（DK-0075）。`before`：この番号の行より、古い分。 */
const LOG_QUERY = z.strictObject({ before: z.string().regex(/^\d{1,15}$/).transform(Number).optional() });
/** 相手の写しを、前の時点に戻す道（DK-0094）の本文。`to`：戻す先の時刻。`undo`：前の復元の番号（その、戻す前へ、戻る）。どちらか1つ。 */
const COPY_RESTORE_BODY = z.union([z.strictObject({ accountId: ACCOUNT_BODY.shape.accountId, to: TIME }), z.strictObject({ accountId: ACCOUNT_BODY.shape.accountId, undo: TIME })]);

/** ゲームの表のものを、1つ指す（種類と、名前）。 */
const ITEM = { kind: catalogKindSchema, key: z.string().min(1).max(64) };
const ITEM_BODY = z.object(ITEM);
/** 見つけた中身を断る本文。`foundAt`：見たときの、見つけた時刻。 */
const FOUND_BODY = z.object({ ...ITEM, foundAt: TIME });
/** 見つけた中身を承認する本文。`cost`：金数の分け（選ばないものは、null と書く。欄を省いた本文は、受けない）。 */
const APPROVE_BODY = z.object({ ...ITEM, foundAt: TIME, cost: z.enum(COST_CLASSES).nullable() });
const COST_BODY = z.object({ ...ITEM, cost: z.enum(COST_CLASSES) });

/** 敵の種類の分類を決める本文。`stamp`：見た中身の印。`classes`：種類の番号 → 区分（分けないものは、null と書く）。 */
const KINDS_BODY = z.object({ stamp: z.string().regex(/^[0-9a-f]{16}$/), classes: z.record(z.string().regex(/^\d{1,9}$/), enemyClassSchema.nullable()) });
/** その本文の上限（バイト）。1つ 30 バイトまでで、1,000 種類が入る。 */
const KINDS_BODY_BYTES = 32_768;

/**
 * 同期の受け口の、本文の上限（バイト）。入れ物が受ける1件の上限（user/sync-store.ts の `SYNC_QUOTA.itemBytes`）の、2 倍（試験が、比べる）。
 * - 端末は、ふつう、32,000 バイトまでで区切って送る。送りの最初の1件は、区切りより大きくても、変更1つの上限
 *   （@eliterundb/sync の `SYNC_LIMITS.changeBytes`）までなら、そのまま送る。それを越える1件は、送らずに、断られた1件として扱う（`buildOutbox`）。
 * - `changeBytes` は、要求の外側の分を足しても、この上限に届かない値にしてある（試験が、端末が作る、いちばん大きい要求で、比べる）。
 *   端末が作る要求は、大きさでは、ここで断られない。
 * - 1件の上限を越えた1件も、この上限までなら、入れ物に届いて、その1件として断られる（`invalid`。形に合っていれば、訳は `size`）。
 *   ここで断ると（`too-large`）、端末は、どの1件のせいかを、知らされず、同じ要求を、長い待ちをはさんで、送り直す。
 * - この上限を下げるときは、先に、`changeBytes` を下げた画面を配る（前の画面は、前の `changeBytes` までの1件を、送る）。
 */
export const SYNC_BODY_BYTES = 2_000_000;

/** 端末をつなぐ・外す道の、本文の上限（バイト）。入るのは、端末の保存の名前が1つと、つなぐときの手がかりだけ。 */
const DEVICE_BODY_BYTES = 1024;
/** 端末の保存の名前を、1つ（形は、同期の要求の `device` と同じ）。 */
const DEVICE_BODY = z.object({ device: deviceNameSchema });
/** つなぐ道は、端末の手がかりも受ける（無くてもよい。DK-0185）。どんな値が来ても、断らない：読めない欄だけが、分からない。 */
const CONNECT_BODY = DEVICE_BODY.extend({ traits: z.custom<DeviceTraits>(() => true).transform(deviceTraitsOf).optional() });
/** アカウントの番号と、その人の、端末の保存の名前を、1つずつ（管理者が、相手の端末を外す道。DK-0080）。 */
const ACCOUNT_DEVICE_BODY = z.object({ accountId: z.string().min(1).max(64), device: deviceNameSchema });

/**
 * 入れ物が作った JSON の文字を、そのまま、答えにする（値に読み直して、書き直さない）。
 * 型（`T`）は、画面の窓口に見せる形。ここでは、確かめていない（作った側の約束）。
 */
function jsonText<T>(text: string): Response & TypedResponse<T, 200, 'json'> {
  return new Response(text, { headers: { 'Content-Type': 'application/json' } }) as Response & TypedResponse<T, 200, 'json'>;
}

/** API の全部の道。 */
export const api = new Hono<{ Bindings: Bindings }>()
  .basePath('/api')
  // 動いていることが分かる口。秘密でも個人の情報でもない、決まった値と、載せた版の番号と、止めている物と、知らせと、
  // ログインの秘密の今だけを返す（載せた先が、載せた版で答えているかを、載せる道具が読む。リポジトリは公開なので、番号は秘密ではない）。
  // 止めていても・共有のデータが読めなくても、答える（止めたまま、直した版を載せて、確かめる）。
  // - `halt`：載せた先の秘密 `HALT` だけ（値は、載せた先の画面では見えないので、効いたかを、ここで見る。ボタンの分は、入らない）。
  // - `stopped`：`HALT` と、管理の画面のボタン（DK-0159）を合わせた、今の止め。画面は、こちらを読む。`notices`：全体への知らせ（DK-0160）。
  //   どちらも、共有のデータから、待つ長さを決めて読む。分からなければ、null。
  .get('/health', entry({ feature: 'health', who: 'anyone', open: 'always' }), async (c) =>
    c.json({ status: 'ok', commit: commitOf(c.env), halt: haltSecretOf(c.env), ...(await siteOf(c.env)), login: loginOf(c.env) } as const),
  )
  // 共有のデータ（D1）が、読めて、表が、このコードの求める版まで来ていることが分かる口（DK-0068）。返すのは、表の版だけ。
  // 載せたあとの確かめ（tools/deploy/smoke.mjs）が読む。サイトを止めていても、答える（止めたまま、直した版を載せて、確かめる）。
  // 読むだけの方法だが、当てていない直しがあれば、ここで当たる（載せた直後に、確かめが、直しを当てさせる。shared/db.ts）。
  .get('/health/data', entry({ feature: 'health', who: 'anyone', open: 'maintenance' }), async (c) => c.json({ status: 'ok', schema: await shared.check(c.env) } as const))
  // ログインの今（DK-0069）。ログインしていなければ、入口が `signed-out` で断る。返すのは、自分のアカウントの番号と、入室を
  // 許可されているか・利用を止められているか（DK-0074）と、退会の予約（`withdrawing`。選んだ時刻と、消す時刻。無ければ、null。
  // DK-0082）と、自分の走者の名前・管理者か（`name`・`admin`。DK-0161）だけ。サイトを止めていても、答える（管理者が、止めたまま入るときに、
  // 自分がだれかを、画面が知る。DK-0065）。
  .get('/session', entry({ feature: 'session', who: 'signed-in', open: 'maintenance' }), async (c) => {
    const { id, admitted, suspended, withdrawing } = c.var.account;
    return c.json({ id, admitted, suspended, withdrawing, ...(await selfIn(c.env, await shared.open(c.env), id)) });
  })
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
  // 退会（DK-0082）。予約を置く道と、取り消す道。相手は、ログインした人（入室の前の人・許可を取り消された人・利用を止められている人・
  // 管理者も。DK-0074）。どちらも、本文は、読まない（だれの退会かは、ログインから決まる）。POST なので、入口が、自分の画面から
  // 送られた要求だけを通す。予約の今は、ログインの今の道の答え（`withdrawing`）で読む。どちらも、その人の要求が続きすぎて、
  // ほかの道が断っているあいだも、通す（`unlimited`。DK-0096）。
  // - 予約を置く：その場では、消さない（消すのは、`dueAt` のあと。scheduled.ts）。その人のログインを、全部切って、この端末のクッキーも
  //   消す。`withdrawing` は、置いてある予約（もう置いてあれば、時刻を変えずに、それ）。落ちたら、クッキーは、消さない。
  // - 取り消す：ログインし直して、呼ぶ。`cancelled` は、置いてあって、取り消したか（予約が無ければ・もう消し始めていれば、false）。
  //   止めていても答える範囲を、名乗らない（サイトを止めているあいだは、取り消せない。そのあいだ、時刻で動く処理は、消さずに、
  //   消す時刻を、後ろへずらす。名乗りを変えたら、account/withdrawal.ts の `CANCELLING_AS` も、同じにする。写しを消す予約〔下〕も、
  //   それを使う）。
  .post('/withdrawal/request', entry({ feature: 'withdrawal', who: 'signed-in', unlimited: true }), async (c) => {
    const withdrawing = await requestWithdrawal(c.env, await shared.open(c.env), c.var.account, Date.now());
    c.header('Set-Cookie', CLEARED_COOKIE);
    return c.json({ withdrawing });
  })
  .post('/withdrawal/cancel', entry({ feature: 'withdrawal', who: 'signed-in', unlimited: true }), async (c) => c.json({ cancelled: await cancelWithdrawal(c.env, await shared.open(c.env), c.var.account, Date.now()) }))
  // ゲームの中のもの（キャラ・武器・聖遺物のセット）の表の、承認した分と、表の版（DK-0099）。画面は、自分の持つ、はじめの表に重ねる。
  // 休んでいても・止めていても、画面は、覚えている表で動く（`later`）。
  .get('/catalog', entry({ feature: 'catalog', who: 'reader', later: true }), async (c) => c.json(await approvedCatalog(await shared.open(c.env))))
  // 別の置き場所が配るもの（画像と、地図）を、画面が、出してよいかを聞く道（DK-0106・DK-0115）。`on` は画像、`map` は地図（1回の要求で、
  // 両方を答える）。止めていても、答える（止めたことを伝えるための道）。どちらかが分からなければ、落ちたときの断り（画面は、前に聞いた答えのまま）。
  .get('/pictures', entry({ feature: 'pictures', who: 'anyone', open: 'always' }), async (c) => {
    const reading = await stopsOf(c.env);
    const on = servesFrom(reading, 'pictures');
    const map = servesFrom(reading, 'map');
    if (on === null || map === null) throw 'error' in reading ? reading.error : new Error('the stops are unknown');
    return c.json({ on, map });
  })
  // 置き場所に載せるものを作る道具が、承認した分の絵の名前を聞く道（DK-0105）。鍵は、要らない：答えるのは、置き場所の一覧に、そのまま
  // 出る名前だけ。画像を止めているあいだは、断る（道具は、載せ直さない）。
  .get('/pictures/icons', entry({ feature: 'pictures', who: 'anyone' }), async (c) => c.json(await approvedIcons(await shared.open(c.env))))
  // 地図のデータを作る道具が、敵の種類の、追加の分類を聞く道（DK-0112・DK-0116）。管理者が承認した分だけ（案は、答えない）。鍵は、要らない：
  // 分類した結果は、だれでも読める地図のデータに出る。地図を止めているあいだは、断る（道具は、載せ直さない）。
  .get('/map/kinds', entry({ feature: 'map', who: 'anyone' }), async (c) => c.json(await approvedKinds(await shared.open(c.env))))
  // 入口の鍵を見る（DK-0070・DK-0071）。画面が、鍵を持って来た人を、Discord へ送る前に、鍵が合うかを聞く。
  // 答えは、合うかどうかだけ（合っても・合わなくても、200）。何度、間違えても、止めない（GTM-DEC-0007）。共有のデータを読むのは、入口だけ。
  // 合うと答えても、何も付かない（中を見せるかは、入口の、ログインと入室の確かめが決める）。
  .post('/login/key', entry({ feature: 'login', who: 'anyone' }), body(KEY_BODY, LOGIN_BODY_BYTES), async (c) => c.json({ opens: await opensGate(c.env, c.req.valid('json').key) }))
  // Discord でのログインを、始める（DK-0071）。画面は、返ってきたアドレス（Discord）へ、ブラウザを移す。
  // 入口の鍵を持っていれば、一緒に送る（初めての人のアカウントは、鍵を出した人にしか、作らない）。`keyed` は、鍵が合ったか。
  // 共有のデータは、読まない・書かない（途中の覚えは、クッキーで、ブラウザに持たせる）。
  // サイトを止めていても、受ける（止めたまま、管理者がログインして入る。MOD-DEC-0014。DK-0065）。鍵を見る道（上）は、止まるので、
  // そのあいだの管理者は、鍵を、この道に、じかに渡す（DK-0093）。
  .post('/login/discord', entry({ feature: 'login', who: 'anyone', open: 'maintenance' }), body(START_BODY, LOGIN_BODY_BYTES), async (c) => {
    const begun = await beginLogin(c.env, new URL(c.req.url).origin, c.req.valid('json').key);
    c.header('Set-Cookie', begun.cookie);
    return c.json({ url: begun.url, keyed: begun.keyed });
  })
  // Discord からの戻り（DK-0071）。ほかのサイトから、ブラウザが移ってくる道（`from: 'navigation'`。入口は、ページの移動だけを通す）。
  // ログインを作って、画面へ移す。どの結果でも、画面へ移し、結果の名前を、アドレスに付ける（JSON は、返さない）。
  // 落ちたときも、画面へ移す（結果は `failed` か `busy`）。数えるのは、`failed`（`c.error` を置く。DK-0066）。
  // 入口が断ったとき（全部を止めている・この機能を止めている・ページの移動でない）だけは、ほかの道と同じ、断りの JSON。
  .get('/login/discord/callback', entry({ feature: 'login', who: 'anyone', open: 'maintenance', from: 'navigation' }), async (c) => {
    const finished = await finishLogin(c.env, ENTRANCE, { url: c.req.url, cookie: c.req.header('cookie') }, Date.now());
    if (finished.error !== undefined) {
      reportFailure(finished.error);
      c.error = finished.error;
    }
    const moved = new Response(null, { status: 302, headers: { Location: new URL(loginReturn(finished.result), c.req.url).href } });
    for (const cookie of finished.cookies) moved.headers.append('Set-Cookie', cookie);
    return moved;
  })
  // 管理の確かめ（DK-0072）。管理者として、ログインしている人だけが、呼べる（ほかの人は、入口が `not-admin` で断る）。
  // パスキーの確かめを、始める。返すのは、認証器に渡すもの：挑戦の値・対象（要求の届いたホストの名前、そのもの）・
  // 設定にあるパスキーの番号・待つ時間。サイトを止めていても、受ける（止めたまま、管理者が入る。MOD-DEC-0014）。
  .post('/admin/passkey/challenge', entry({ feature: 'admin', who: 'admin-login', open: 'maintenance' }), async (c) => {
    const challenge = await beginCheck(await shared.open(c.env), c.var.admin, Date.now());
    return c.json({ challenge, rpId: new URL(c.req.url).hostname, credentialIds: c.var.admin.passkeys.map((passkey) => passkey.id), userVerification: 'required', timeoutMs: ADMIN_CHALLENGE_MS } as const);
  })
  // パスキーの確かめを、終わらせる。認証器の答えが合えば、管理の確かめが付く（`until` まで。延びない）。付くのは、その場で作った、
  // 新しい合言葉のログインで、クッキーを、その合言葉に替える（ログインが切れる時刻は、変えない）。
  // 合わなければ（挑戦の値が、無い・切れた・使った。答えが、合わない）、`passkey-needed`。どこで合わなかったかは、返さない。
  .post('/admin/passkey/verify', entry({ feature: 'admin', who: 'admin-login', open: 'maintenance' }), body(ASSERTION_BODY, ADMIN_BODY_BYTES), async (c) => {
    const url = new URL(c.req.url);
    const now = Date.now();
    const passed = await finishCheck(await shared.open(c.env), c.var.admin, c.req.valid('json'), { origin: url.origin, rpId: url.hostname }, now);
    // 型は、うまくいった答えだけを、画面に見せる（断りは、どの道でも、同じ形）。
    if (passed === null) return refusal('passkey-needed') as never;
    c.header('Set-Cookie', sessionCookie(passed.token, passed.expiresAt - now));
    return c.json({ until: passed.until });
  })
  // 管理の確かめを、やめる（管理の画面を出る）。このログインの、管理の確かめを消す（ログインは、そのまま）。
  .post('/admin/leave', entry({ feature: 'admin', who: 'admin-login', open: 'maintenance' }), async (c) => {
    await endCheck(await shared.open(c.env), c.var.admin);
    return c.json({});
  })
  // 入室を許可する、管理の道（DK-0073）。パスキーの確かめが効いている管理者だけが、呼べる（入口が、`who: 'admin'` で確かめる）。
  // 申請の一覧（古い順。SEC-DEC-0018 の5：Discord の番号と、申請したときのユーザー名と、声をかけた人かどうか）。
  .get('/admin/applications', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listApplications(await shared.open(c.env), c.var.admin)))
  // 申請を、通す（入室の欄を付けて、申請を消す）。申請が無ければ、`granted` が false。
  .post('/admin/applications/grant', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ granted: await grant(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  // 申請を、断る（申請を消す。アカウントは、残る。知らせは、出さない。GTM-DEC-0008）。申請が無ければ、`refused` が false。
  .post('/admin/applications/refuse', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ refused: await refuse(await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  // 入室を許可された人の一覧（許可の古い順）と、その数。
  .get('/admin/members', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listMembers(await shared.open(c.env), c.var.admin)))
  // 入室の許可を、取り消す（入れなくなるだけ。GTM-DEC-0010）。許可されていなければ、`revoked` が false。
  .post('/admin/members/revoke', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ revoked: await revoke(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  // 声をかけた人の控え（SEC-DEC-0018 の5）：一覧・入れる・消す。
  .get('/admin/invitations', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listInvitations(await shared.open(c.env), c.var.admin)))
  .post('/admin/invitations/add', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(DISCORD_ID_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ added: await invite(await shared.open(c.env), c.var.admin, c.req.valid('json').discordId, Date.now()) }),
  )
  .post('/admin/invitations/remove', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(DISCORD_ID_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ removed: await uninvite(await shared.open(c.env), c.var.admin, c.req.valid('json').discordId, Date.now()) }),
  )
  // 利用を止めた人（一時停止・BAN。DK-0074）。効いている止めの一覧・止める・外す。止める相手は、Discord の番号
  // （アカウントの無い番号も、止められる）。`until` は、期限（ミリ秒）。null なら、期限が無い。
  .get('/admin/suspensions', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listSuspensions(await shared.open(c.env), c.var.admin, Date.now())))
  .post('/admin/suspensions/add', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(SUSPEND_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { discordId, until } = c.req.valid('json');
    return c.json({ suspended: await suspend(c.env, await shared.open(c.env), c.var.admin, discordId, until, Date.now()) });
  })
  .post('/admin/suspensions/remove', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(DISCORD_ID_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ lifted: await lift(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').discordId, Date.now()) }),
  )
  // そのアカウントの、ログインを、全部切る（DK-0074）。アカウントは、残る（本人は、ログインし直せる）。
  .post('/admin/accounts/sign-out', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ signedOut: await signOut(await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  // 退会の予約がある人の一覧（消す時刻の、早い順）と、予約の取り消し（DK-0082）。管理者は、予約を置けない。
  .get('/admin/withdrawals', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listWithdrawals(await shared.open(c.env), c.var.admin)))
  .post('/admin/withdrawals/cancel', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ cancelled: await cancelWithdrawalOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  // ゲームの中のもの（キャラ・武器・聖遺物のセット）の表を、管理者が確かめる道（DK-0101。admin/catalog.ts）。
  // - 一覧：確認待ち・断ったもの・承認したもの・取得元の様子。
  // - 承認・断る：`foundAt` は、一覧で見た時刻。見たあとに、中身が変わっていれば、何も変えずに false。
  // - 外す：承認した中身を外す。分けを直す：表にあるものの、金数の分けを替える。
  // - 今すぐ見に行く：`failure` は、並べなかった訳（並べられたら、null）。
  .get('/admin/catalog', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await reviewCatalog(await shared.open(c.env), c.var.admin, Date.now())))
  .post('/admin/catalog/approve', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(APPROVE_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { foundAt, cost, ...item } = c.req.valid('json');
    const approved = await approveFound(await shared.open(c.env), c.var.admin, item, foundAt, cost, Date.now());
    return approved === 'cost' ? (refusal('bad-request') as never) : c.json({ approved });
  })
  .post('/admin/catalog/decline', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(FOUND_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { foundAt, ...item } = c.req.valid('json');
    return c.json({ declined: await declineFound(await shared.open(c.env), c.var.admin, item, foundAt, Date.now()) });
  })
  .post('/admin/catalog/withdraw', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ITEM_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ withdrawn: await withdrawEntry(await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now()) }),
  )
  .post('/admin/catalog/cost', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(COST_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { cost, ...item } = c.req.valid('json');
    const changed = await setCost(await shared.open(c.env), c.var.admin, item, cost, Date.now());
    return changed === 'cost' ? (refusal('bad-request') as never) : c.json({ changed });
  })
  // 確認待ちのものの絵（DK-0104）。答えは、うまくいけば、PNG（管理の画面が、`<img>` で出す。覚えさせない）。
  .get('/admin/catalog/picture', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => {
    const item = ITEM_BODY.safeParse(c.req.query());
    if (!item.success) return refusal('bad-request') as never;
    const png = await foundPicture(await shared.open(c.env), c.var.admin, item.data, outside);
    return png === null ? (refusal('not-found') as never) : (new Response(png, { headers: { 'Content-Type': 'image/png' } }) as never);
  })
  .post('/admin/catalog/check', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json({ failure: await checkNow(c.env, c.var.admin, Date.now()) }))
  // 地図の敵の種類の、追加の分類を、管理者が決める道（DK-0116。admin/enemyKinds.ts）。
  // - 一覧：決めるものの全部（今の案と、今、決めてあるもの）と、見た中身の印（`stamp`）。
  // - 決める：並んでいるものの全部を、1度に。見たあとに、案が変わったか、もう決めてあれば、何も変えずに false。取り消すのも、ここ（前の中身で決める）。
  .get('/admin/map/kinds', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await reviewKinds(await shared.open(c.env), c.var.admin)))
  .post('/admin/map/kinds', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(KINDS_BODY, KINDS_BODY_BYTES), async (c) => {
    const { stamp, classes } = c.req.valid('json');
    const decided = await decideKinds(await shared.open(c.env), c.var.admin, stamp, classes, Date.now());
    return decided === 'kinds' ? (refusal('bad-request') as never) : c.json({ decided });
  })
  // 公開する記録と申請の、管理の道（DK-0135。records/review.ts・records/approve.ts・records/moderate.ts）。受けなかった訳は、答えの `refused`。
  // - 確認待ちの一覧（送られた古い順。`after` は、前の答えの `next`）・1件の全部（記録と、申請）。
  // - 申請：承認する・断る（見たあとに変わっていれば、何も変えずに false）・中身を直す（承認は、そのあとに、別にする）。
  // - 載っている記録：中身を直す・隠す・見せる（直す申請が待っていれば、`waiting`）・消す（戻せない）。
  .get('/admin/records/waiting', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => {
    const query = WAITING_QUERY.safeParse(c.req.query());
    if (!query.success) return refusal('bad-request') as never;
    return c.json(await listWaiting(await shared.open(c.env), c.var.admin, query.data.after ?? null, Date.now()));
  })
  .get('/admin/records/one', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => {
    const query = ID_BODY.safeParse(c.req.query());
    if (!query.success) return refusal('bad-request') as never;
    const one = await readForReview(c.env, await shared.open(c.env), c.var.admin, query.data.id);
    return one === null ? c.json({ refused: 'gone' } as const) : c.json(one);
  })
  .post('/admin/records/approve', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(SEEN_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json({ approved: await approveRequest(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now()) }),
  )
  .post('/admin/records/decline', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(DECLINE_BODY, RECORD_ID_BODY_BYTES), async (c) => {
    const { why, ...request } = c.req.valid('json');
    return c.json({ declined: await declineRequest(await shared.open(c.env), c.var.admin, request, why, Date.now()) });
  })
  .post('/admin/records/amend', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(REWRITE_BODY, RECORD_BODY_BYTES), async (c) => {
    const { content, ...request } = c.req.valid('json');
    const done = await amendRequest(await shared.open(c.env), c.var.admin, request, content, Date.now());
    return done === 'unfit' ? (refusal('bad-request') as never) : c.json(done);
  })
  .post('/admin/records/fix', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(REWRITE_BODY, RECORD_BODY_BYTES), async (c) => {
    const { content, ...record } = c.req.valid('json');
    const done = await fixRecord(c.env, await shared.open(c.env), c.var.admin, record, content, Date.now());
    return done === 'unfit' ? (refusal('bad-request') as never) : c.json(done);
  })
  .post('/admin/records/hide', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ID_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await hideRecord(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').id, Date.now())),
  )
  .post('/admin/records/show', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(SEEN_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await showRecord(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  .post('/admin/records/erase', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ID_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await eraseRecord(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').id, Date.now())),
  )
  // 記録を、代わりに置く（DK-0154。records/place.ts）。置いた記録は、すぐに見える。同じ記録が、もうあれば、置かずに `twice`（送り直しても、増えない）。
  .post('/admin/records/place', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(PLACE_BODY, RECORD_BODY_BYTES), async (c) =>
    c.json(await placeRecord(await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  // speedrun.com の走りを見て、選んだものを載せる（DK-0163。records/src-place.ts）。もとの場所を読めなければ、`failure`（何も変わっていない）。
  // - 続きを見る：まだ見ていない走りを、確かめられた古い順に、1回分。`stamp` は、見た中身の印。書くものは、無い。
  // - 載せる：`place` は、選んだ走りの、もとの場所の番号。見たときと違えば、`changed`。選ばなかった走りは、見送ったことになる。
  // - 番号を指して見る・載せる：見送った走りを、1つずつ。載せるのは、本人に確かめたとき（`confirmed`）だけ。
  .post('/admin/src/next', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await lookAtNext(c.env, await shared.open(c.env), c.var.admin, outside, Date.now())))
  .post('/admin/src/take', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(SRC_TAKE_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await takeNext(c.env, await shared.open(c.env), c.var.admin, outside, c.req.valid('json'), Date.now())),
  )
  .post('/admin/src/look', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(SRC_LOOK_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await lookAtRun(c.env, await shared.open(c.env), c.var.admin, outside, c.req.valid('json').id)),
  )
  .post('/admin/src/place', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(SRC_PLACE_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await placeRun(c.env, await shared.open(c.env), c.var.admin, outside, c.req.valid('json'), Date.now())),
  )
  // speedrun.com の走者を、本人のアカウントに結び付ける・外す（DK-0166。records/src-link.ts）。受けなかった訳は、答えの `refused`。
  // - 一覧：speedrun.com の走者と、結び付いた先（`account` を渡せば、そのアカウントに結び付いた分だけ）。続きは、答えの `next` を、`after` に。
  // - 結び付ける：相手は、アカウントの番号か、Discord の番号（アカウントが無ければ、席を作る）。本人に確かめたとき（`confirmed`）だけ。
  // - 外す：`accountId` は、画面で見た、結び付いている先（違えば、何も変えない）。
  .get('/admin/src/runners', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => {
    const query = SRC_RUNNERS_QUERY.safeParse(c.req.query());
    if (!query.success) return refusal('bad-request') as never;
    return c.json(await listSrcRunners(c.env, await shared.open(c.env), c.var.admin, { accountId: query.data.account ?? null, after: query.data.after ?? null }));
  })
  .post('/admin/src/runners/link', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(LINK_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await linkRunner(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  .post('/admin/src/runners/part', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(PART_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await partRunner(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  // 席（記録を置くために作った、本人が、まだログインしていないアカウント。DK-0153）：一覧・消す（記録も申請も無いものだけ）。
  .get('/admin/seats', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listSeats(await shared.open(c.env), c.var.admin)))
  .post('/admin/seats/erase', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json(await eraseSeat(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now())),
  )
  // アカウントの Discord の番号を、付け替える（DK-0155。admin/numbers.ts）。本文は、アカウントの番号と、Discord の番号。受けなかった訳は、答えの `refused`。
  // - 外す：`discordId` は、画面で見た、今の番号（違えば、何も変えない）。その人のログインを全部切り、その番号の利用を止める。答えに、退会の予約があれば、出す。
  // - 付ける：外れているアカウントに、新しい番号を。その番号の人は、次のログインから、このアカウントに入る。
  // - 一覧：番号が外れたままのアカウント（外した順）。
  .get('/admin/numbers/detached', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listDetached(await shared.open(c.env), c.var.admin)))
  .post('/admin/numbers/detach', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(NUMBER_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json(await detachNumber(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  .post('/admin/numbers/attach', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(NUMBER_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json(await attachNumber(await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  // 1日1投稿の切り替え（DK-0148。records/daily.ts）：今の姿を見る・効かせるか外す。答えの `since` は、効かせた時刻（外してあれば、null）。
  .get('/admin/records/daily', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await dailyLimit(await shared.open(c.env), c.var.admin)))
  .post('/admin/records/daily', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(DAILY_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await setDailyLimit(await shared.open(c.env), c.var.admin, c.req.valid('json').on, Date.now())),
  )
  // 走者1人への、管理の道（DK-0146・DK-0147。records/runners.ts）。相手は、走者の番号。
  // - 隠してある記録のある人の一覧（最後に隠したのが、新しい順）。
  // - 1人の、記録の一覧（`state` は、見せている・隠してある・取り下げてある、のどれか。`after` は、前の答えの `next`）。
  // - 今ある記録を、まとめて隠す（答えは、隠した数。見せるのは、1件ずつ）・名前を直す（見た名前と違っていれば、`changed`）。
  .get('/admin/runners/hidden', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await listHiddenRunners(c.env, await shared.open(c.env), c.var.admin)))
  .get('/admin/runners/records', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => {
    const query = RUNNER_QUERY.safeParse(c.req.query());
    if (!query.success) return refusal('bad-request') as never;
    return c.json(await listRecordsOf(c.env, await shared.open(c.env), c.var.admin, { ...query.data, after: query.data.after ?? null }));
  })
  .post('/admin/runners/hide', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(RUNNER_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await hideRecordsOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').id, Date.now())),
  )
  .post('/admin/runners/name', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(RENAME_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await renameRunner(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json'), Date.now())),
  )
  // サイトと機能を、ボタンで止める・戻す（DK-0159）と、サイト全体への知らせ（DK-0160）。admin/site.ts。どれも、もうそのとおりなら、何も変えない。
  // - 今：`halt` は、`HALT` で止めている物（ボタンでは、外せない）。`stops` は、ボタンで止めている名前と時刻。`notices` は、出している知らせ。
  // - 止める：`name` は、`site` か、止められる機能（`STOP_NAMES`）。次に始まる要求から、効く。戻す：`resumed` は、止めてあって、戻したか。
  // - 知らせ：種類ごとに、1つ。`text` が null なら、消す。答えは、そのあとの知らせの全部。
  .get('/admin/site', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json(await siteNow(c.env, await shared.open(c.env), c.var.admin)))
  .post('/admin/site/stop', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(STOP_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json(await stopSite(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').name, Date.now())),
  )
  .post('/admin/site/resume', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(RESUME_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json(await resumeSite(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').name, Date.now())),
  )
  .post('/admin/site/notice', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(NOTICE_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { kind, text } = c.req.valid('json');
    return c.json(await setNotice(await shared.open(c.env), c.var.admin, kind, text, Date.now()));
  })
  // 管理者の操作の履歴（DK-0075）。新しい順。読むだけ。続きは、手元のいちばん古い行の番号を、`before` に。
  .get('/admin/log', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => {
    const query = LOG_QUERY.safeParse(c.req.query());
    if (!query.success) return refusal('bad-request') as never;
    return c.json(await listLog(await shared.open(c.env), c.var.admin, query.data.before));
  })
  // 共有のデータを、前の時点に戻す（DK-0083・DK-0084・DK-0090〜DK-0092。順は、決め事の手順。口の中身は、recovery/restore.ts と recovery/reapply.ts）。
  // どれも、管理者だけ。支度・当て直す・写しから戻すのは、サイトを止めているあいだ（`HALT` に `site`）だけで、止めていなければ、何も
  // 変えずに、答えが null。断ったときは、答えの `refused` が、その訳。落ちたら、共有のデータは、変わらない（もう1度呼ぶ）。
  // - 見る：止めているか・前の時点に戻っているか・これまでの復元・写しの一覧（取った時刻・表の版・行の数・使えるか）・今の行の数・戻す前との
  //   違い（相手の番号）。共有のデータの中身は変えないが、POST：入れ物が、初めて起きたときに、表を作る（読むだけの方法の道に、入れ物を
  //   書かせない。entry.ts）。
  // - 支度：巻き戻す（事業者の命令で、行う）前に、呼ぶ。当て直す：巻き戻したあとに、呼ぶ。
  // - 写しから戻す：支度・戻す・当て直しを、1回で行う。
  // - 今すぐ写しを取る：止めていなくても、取れる。
  // 当て直す・写しから戻すと、全員のログインの行を消すので、呼んだ管理者も、ログインし直す（この端末のクッキーも、消す）。
  .post('/admin/recovery/look', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(LOOK_BODY, ADMIN_BODY_BYTES), async (c) => c.json(await lookAt(c.env, c.var.admin, c.req.valid('json').against, Date.now())))
  .post('/admin/recovery/prepare', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(PREPARE_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ prepared: await prepareRollback(c.env, c.var.admin, c.req.valid('json').to, Date.now()) }),
  )
  .post('/admin/recovery/apply', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(APPLY_BODY, ADMIN_BODY_BYTES), async (c) => {
    const applied = await reapplyCuts(c.env, c.var.admin, c.req.valid('json').anyway === true, Date.now());
    if (applied !== null && !('refused' in applied)) c.header('Set-Cookie', CLEARED_COOKIE);
    return c.json({ applied });
  })
  .post('/admin/recovery/restore', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(RESTORE_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { takenAt, anyway } = c.req.valid('json');
    const restored = await restoreBackup(c.env, c.var.admin, { takenAt, anyway: anyway === true }, Date.now());
    if (restored !== null && !('refused' in restored)) c.header('Set-Cookie', CLEARED_COOKIE);
    return c.json({ restored });
  })
  .post('/admin/recovery/take', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), async (c) => c.json({ taken: await takeNow(c.env, c.var.admin, Date.now()) }))
  // 管理者が、相手の、つないだ端末と、サーバーの写しを消す予約を扱う道（DK-0080）と、相手の同期を、止める・戻す道（DK-0081）。
  // 相手は、本文のアカウントの番号。
  // その番号のアカウントが無ければ、入れ物を呼ばない。どれも、POST（入口が、自分の画面から送られた要求だけを通す）。
  // ほかの管理の道と同じに、サイトを止めていても、答える。そのあいだに呼んでも、入れ物は、写しを消さない（入れ物への道が、
  // 止める物を1度読んで、入れ物に渡す。user/stores.ts）。
  // - 一覧：`listing` は、その人の、つないだ端末・つないでおける数・写しを消す予約・同期を止めた時刻（アカウントが無ければ、null）。
  //   見るだけの道だが、POST にした：相手の入れ物を起こすので、入れ物が書くことがある（表を作る・目覚ましを掛け直す・
  //   期限の来た予約を片付ける）。読むだけの方法の道の例外（entry.ts）を、増やさない。操作の履歴には、入れない。
  // - 外す：`unlinked` は、一覧にあって、外したか（無ければ・アカウントが無ければ、false）。
  // - 予約を置く：`erasing` は、置いてある予約（もう置いてあれば、何も変えずに、それ。アカウントが無ければ、null）。
  // - 取り消す：`kept` は、置いてあって、取り消したか（予約が無ければ・もう消したあとなら・アカウントが無ければ、false）。
  // - 同期を止める：`heldSince` は、止めた時刻（もう止めてあれば、何も変えずに、前の時刻。アカウントが無ければ、null）。
  // - 戻す：`released` は、止めてあって、戻したか（止めていなければ・アカウントが無ければ、false）。前の時点に戻った先の写しが使えないので、
  //   外さなかったときは、`broken` も付く（DK-0094）。
  // - 写しの様子を見る（DK-0094）：`copy` は、種類ごとの数・壊れていないか・これまでの復元・戻せる範囲（中身は、出さない。アカウントが
  //   無ければ、null）。
  // - 前の時点に戻す（DK-0094）：`restored` は、結果と、戻したあとの様子。断ったら、訳（アカウントが無ければ、null）。
  // 変える6つは、入れ物を呼ぶ前に、操作の履歴に、1行入れる（アカウントがあれば、入れ物が変わらなくても、入る。admin/copies.ts）。
  .post('/admin/sync/devices', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ listing: await listDevicesOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId) }),
  )
  .post('/admin/sync/devices/unlink', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_DEVICE_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { accountId, device } = c.req.valid('json');
    return c.json({ unlinked: await unlinkDeviceOf(c.env, await shared.open(c.env), c.var.admin, accountId, device, Date.now()) });
  })
  .post('/admin/sync/copy/erase', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ erasing: await eraseCopyOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  .post('/admin/sync/copy/keep', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ kept: await keepCopyOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  .post('/admin/sync/hold', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ heldSince: await holdSyncOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  .post('/admin/sync/release', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) => {
    const released = await releaseSyncOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now());
    return released === 'broken' ? c.json({ released: false, broken: true }) : c.json({ released });
  })
  .post('/admin/sync/copy/look', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(ACCOUNT_BODY, ADMIN_BODY_BYTES), async (c) =>
    c.json({ copy: await lookAtCopyOf(c.env, await shared.open(c.env), c.var.admin, c.req.valid('json').accountId, Date.now()) }),
  )
  .post('/admin/sync/copy/restore', entry({ feature: 'admin', who: 'admin', open: 'maintenance' }), body(COPY_RESTORE_BODY, ADMIN_BODY_BYTES), async (c) => {
    const { accountId, ...target } = c.req.valid('json');
    return c.json({ restored: await rewindCopyOf(c.env, await shared.open(c.env), c.var.admin, accountId, target, Date.now()) });
  })
  // 同期の受け口（DK-0076）。端末（apps/web の sync/transport.ts）が、同期の要求（`SyncRequest`）を、1つ送る。
  // その人として動く道（`member`）。だれの入れ物かは、入口が通したアカウントからだけ決まる（本文の中の値は、使わない。user/stores.ts）。
  // 本文は、バイトのまま、その人の入れ物へ渡す（値にするのも、深さと形の確かめも、入れ物。ここでは、JSON と名乗ることと、大きさだけを見る）。
  // 入れ物が、受けなかったら、入れ物の言った名前で断る：読めない・形に合わなければ `bad-request`。要求の端末が、その人の、
  // つないだ端末の一覧に無ければ `unlinked`（DK-0077）。管理者が、その人の同期を止めていれば `sync-held`（DK-0081）。受けたら、入れ物の答え（JSON の文字）を、そのまま返す。
  // 入れ物が投げたら、ほかの道と同じに、落ちたときの断り（中身は、出さない）。サイトを止めているあいだは、受けない。
  .post('/sync', entry({ feature: 'sync', who: 'member' }), rawBody<SyncRequest>(SYNC_BODY_BYTES), async (c) => {
    const answer = await userStore(c.env, c.var.account, c.var.stops).sync(c.var.body);
    // 型は、うまくいった答えだけを、画面に見せる（断りは、どの道でも、同じ形）。
    if (!answer.ok) return refusal(answer.code) as never;
    return jsonText<SyncResponse>(answer.text);
  })
  // つないだ端末（DK-0077）。同期の受け口と同じ相手（`member`）・同じ機能（`sync`）。だれの一覧かは、入口が通したアカウントからだけ決まる。
  // 一覧：その人の、つないだ端末（端末の保存の名前と、つないだ時刻と、分かっていれば手がかり〔`traits`〕。つないだ順）と、つないでおける数と、写しを消す予約
  // （`erasing`。無ければ、null。DK-0079）と、管理者が、その人の同期を止めた時刻（`heldSince`。止めていなければ、null。DK-0081）。
  // 読むだけの方法の道だが、その人の入れ物を、初めて起こしたときと、当てていない表の形の版があるときは、入れ物が、
  // 表を作って書く（entry.ts の例外。user/schema.ts）。写しを消す予約があるあいだも、入れ物が書く（目覚ましを掛け直す。
  // 期限が来ていれば、消す。入れ物が、止める切り替えを見ていれば、消さずに、消す時刻を、後ろへずらす。entry.ts の例外。
  // user/user-store.ts）。
  .get('/sync/devices', entry({ feature: 'sync', who: 'member' }), async (c) => c.json(await userStore(c.env, c.var.account, c.var.stops).listDevices()))
  // つなぐ：本文の名前の端末を、一覧に足す。足すのは、この道だけ（ログインしただけ・同期の要求を送っただけでは、足されない）。
  // POST なので、入口が、自分の画面から送られた要求だけを通す。`linked` は、一覧にあるか（もう、あったときも、true）。
  // 一覧が、いっぱいで、足せなければ、false。写しを消す予約があって、足さなかったときは、`linked` が false で、`erasing` が true（DK-0079）。
  .post('/sync/devices/link', entry({ feature: 'sync', who: 'member' }), body(CONNECT_BODY, DEVICE_BODY_BYTES), async (c) => {
    const { device, traits } = c.req.valid('json');
    const outcome = await userStore(c.env, c.var.account, c.var.stops).linkDevice(device, traits ?? null);
    return c.json({ linked: outcome === 'linked', erasing: outcome === 'erasing' });
  })
  // 外す：本文の名前の端末を、一覧から外す（どの端末からでも、同じ人の、どの端末でも、外せる）。サーバーの写しには、触らない。
  // `unlinked` は、一覧にあって、外したか（無ければ、false）。どれかの端末の要求が続きすぎて、つなぐ道と、同期の受け口が断っている
  // あいだも、通す（`unlimited`。DK-0096。一覧の道は、読むだけの要求として、別に数える。limit.ts）。
  .post('/sync/devices/unlink', entry({ feature: 'sync', who: 'member', unlimited: true }), body(DEVICE_BODY, DEVICE_BODY_BYTES), async (c) =>
    c.json({ unlinked: await userStore(c.env, c.var.account, c.var.stops).unlinkDevice(c.req.valid('json').device) }),
  )
  // サーバーの写しを消す（DK-0079）。消す予約を置く道と、取り消す道。どちらも、本文は、読まない（だれの写しかは、ログインから決まる）。
  // POST なので、入口が、自分の画面から送られた要求だけを通す。予約の今は、一覧の道の答え（`erasing`）で読む。
  // どちらも、要求が続きすぎて断っているあいだも、通す（`unlimited`。DK-0096）。
  // - 予約を置く：`erasing` は、置いてある予約（選んだ時刻と、消す時刻）。もう置いてあれば、何も変えずに、それを返す。
  // - 取り消す：`kept` は、置いてあって、取り消したか（予約が無ければ・もう消したあとなら、false）。
  //   入れ物は、本人が取り消すのに通る道（この道と、ログインし直す道・退会の予約を取り消す道）の、どれかが、止める切り替えで
  //   止まっているあいだは、消さない。この道の名乗りを変えたら、user/stores.ts の `ERASING_AS` も、同じにする。
  .post('/sync/copy/erase', entry({ feature: 'sync', who: 'member', unlimited: true }), async (c) => c.json({ erasing: await userStore(c.env, c.var.account, c.var.stops).eraseCopy() }))
  .post('/sync/copy/keep', entry({ feature: 'sync', who: 'member', unlimited: true }), async (c) => c.json({ kept: await userStore(c.env, c.var.account, c.var.stops).keepCopy() }))
  // 公開する記録の、本人の道（DK-0126。records/ の下）。だれの記録・申請かは、ログインからだけ決まる（ほかの人の番号は、無いのと同じ答え）。
  // 受けなかった訳は、断りでなく、答えの `refused` で返す（訳の一覧は、records/rules.ts の `Refused`）。
  // - 出す側（機能は `records`。関所の中に入った人）：走者の名前を決める・申請する・出し直す・直す申請・承認なしで4項目を足す。
  .post('/records/name', entry({ feature: 'records', who: 'member' }), body(NAME_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await nameRunner(await shared.open(c.env), c.var.account, c.req.valid('json').name, Date.now())),
  )
  .post('/records/send', entry({ feature: 'records', who: 'member' }), body(SEND_BODY, RECORD_BODY_BYTES), async (c) => {
    const { key, ...sent } = c.req.valid('json');
    return c.json(await sendRecord(await shared.open(c.env), c.var.account, key, sent, Date.now()));
  })
  .post('/records/resend', entry({ feature: 'records', who: 'member' }), body(RESEND_BODY, RECORD_BODY_BYTES), async (c) => {
    const { id, revision, ...sent } = c.req.valid('json');
    const done = await resend(await shared.open(c.env), c.var.account, { id, revision }, sent, Date.now());
    return done === 'not-a-fix' ? (refusal('bad-request') as never) : c.json(done);
  })
  .post('/records/fix', entry({ feature: 'records', who: 'member' }), body(FIX_BODY, RECORD_BODY_BYTES), async (c) => {
    const { key, id, revision, ...sent } = c.req.valid('json');
    const done = await sendFix(await shared.open(c.env), c.var.account, key, { id, revision }, sent, Date.now());
    return done === 'not-a-fix' ? (refusal('bad-request') as never) : c.json(done);
  })
  .post('/records/add', entry({ feature: 'records', who: 'member' }), body(ADD_BODY, RECORD_BODY_BYTES), async (c) => {
    const { id, revision, ...sent } = c.req.valid('json');
    const done = await addParts(await shared.open(c.env), c.var.account, { id, revision }, sent, Date.now());
    return done === 'not-added' ? (refusal('bad-request') as never) : c.json(done);
  })
  // - 自分の分を見る・引っ込める側（機能は `own-records`。ログインした人。入室の前でも・止められていても・退会の予約があっても）。
  //   取り消す・狭める・取り下げるは、要求が続きすぎて断っているあいだも、通す（`unlimited`。DK-0096）。
  .get('/records/own', entry({ feature: 'own-records', who: 'signed-in' }), async (c) => c.json(await listOwn(await shared.open(c.env), c.var.account, Date.now())))
  .get('/records/own/one', entry({ feature: 'own-records', who: 'signed-in' }), async (c) => {
    const asked = ID_BODY.safeParse(c.req.query());
    if (!asked.success) return refusal('bad-request') as never;
    const one = await readOwn(await shared.open(c.env), c.var.account, asked.data.id);
    return one === null ? c.json({ refused: 'gone' } as const) : c.json(one);
  })
  .post('/records/cancel', entry({ feature: 'own-records', who: 'signed-in', unlimited: true }), body(ID_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json({ cancelled: await cancelRequest(await shared.open(c.env), c.var.account, c.req.valid('json').id) }),
  )
  .post('/records/narrow', entry({ feature: 'own-records', who: 'signed-in', unlimited: true }), body(NARROW_BODY, RECORD_ID_BODY_BYTES), async (c) => {
    const { id, parts } = c.req.valid('json');
    return c.json(await narrowRecord(c.env, await shared.open(c.env), c.var.account, id, parts, Date.now()));
  })
  .post('/records/drop', entry({ feature: 'own-records', who: 'signed-in', unlimited: true }), body(ID_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json(await dropRecord(c.env, await shared.open(c.env), c.var.account, c.req.valid('json').id, Date.now())),
  )
  .post('/records/return', entry({ feature: 'own-records', who: 'signed-in' }), body(ID_BODY, RECORD_ID_BODY_BYTES), async (c) =>
    c.json({ returned: await returnRecord(c.env, await shared.open(c.env), c.var.account, c.req.valid('json').id, Date.now()) }),
  )
  // - だれにでも見せる側（機能は `shown-records`。DK-0143）：見せる記録の一覧・集計に使う分（一覧に無い、聖遺物のセットの数・鶴観の配置・
  //   ルートの点。DK-0171）・1件の全部。答えは、だれが聞いても同じ。道の中身は、`showing` で作る（聞いた人は、渡らない）。はじめの2つは、
  //   変わっていなければ、`ETag` で、そう答える（DK-0144）。
  .get('/records/shown', entry({ feature: 'shown-records', who: 'reader' }), showing<RecordListPage, 'changed'>(async (db, { query, commit, held }) => {
    const asked = SHOWN_QUERY.safeParse(query);
    return asked.success ? listShown(db, { after: asked.data.after ?? null, commit, held }) : null;
  }))
  .get('/records/shown/parts', entry({ feature: 'shown-records', who: 'reader' }), showing<PartsListPage, 'changed'>(async (db, { query, commit, held }) => {
    const asked = SHOWN_QUERY.safeParse(query);
    return asked.success ? listParts(db, { after: asked.data.after ?? null, commit, held }) : null;
  }))
  .get('/records/shown/one', entry({ feature: 'shown-records', who: 'reader' }), showing<RecordDetail, 'gone'>(async (db, { query }) => {
    const asked = ID_BODY.safeParse(query);
    if (!asked.success) return null;
    const one = await shownRecord(db, asked.data.id);
    return one === null ? { refused: 'gone' } : { show: one, tag: null };
  }))
  // 無い道（その方法を受けない道も）。入口を通らないので、ここで数える（DK-0066）。入口を通った要求が、だれにも答えられずに、
  // ここへ落ちたときは、入口が数える（重ねて数えない）。
  .notFound((c) => {
    if (!passedEntry(c.req.raw)) count(c.env, NO_ROUTE, 'refused', REFUSALS['not-found'], 0);
    return refusal('not-found');
  })
  // 道の中で、落ちた。中身は、答えに出さない（Error でない値が投げられたときは、ここを通らず、入口〔index.ts〕が受ける）。
  // 落ちたときの断りは、共有のデータの、その日の枠が尽きたときだけ、`busy`（DK-0068）。ほかは、`failed`。
  .onError((error) => {
    reportFailure(error);
    return failure(error);
  });

/** 画面が、型つきの窓口を作るのに使う型。 */
export type Api = typeof api;
