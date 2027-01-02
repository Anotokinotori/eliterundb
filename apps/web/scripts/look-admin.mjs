// 管理者の画面（DK-0203〜DK-0206・DK-0214〜DK-0216）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物。サーバーは作り物だが、パスキーの答えが合うかは、本物のサーバーの関数で決める（合ったことに、しない）。
// 端末は、Chromium の1節だけ、開発者用の口の認証器。ほかは、同じ鍵で本当に署名する作り物（Firefox と WebKit には、その口が無い）。
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { REFUSALS } from '@eliterundb/api-contract';
import { mergeStops } from '../../server/src/halt.ts';
import { verifyAssertion } from '../../server/src/login/passkey.ts';

const b64 = (bytes) => Buffer.from(bytes).toString('base64url');
const KEYS = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const PASSKEY = { alg: 'es256', id: b64(randomBytes(16)), publicKey: b64(KEYS.publicKey.export({ type: 'spki', format: 'der' })) };
/** 認証器が作る答え（本人がいた・本人を確かめた、の印つき）。 */
function assertionOf({ challenge, rpId }, origin) {
  const clientData = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge, origin, crossOrigin: false }));
  const authData = Buffer.concat([createHash('sha256').update(rpId).digest(), Buffer.from([0x05, 0, 0, 0, 0])]);
  const signature = sign('sha256', Buffer.concat([authData, createHash('sha256').update(clientData).digest()]), KEYS.privateKey);
  return { id: PASSKEY.id, clientDataJSON: b64(clientData), authenticatorData: b64(authData), signature: b64(signature) };
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();
const someone = (n, more = {}) => ({ accountId: `p${n}`, discordId: `10000000000000000${n}`.slice(-18), detached: false, discordName: `走者${n}`, appliedAt: NOW - DAY + n * MINUTE, invited: false, ...more });

export function adminChecks({ FRAME, open, hold, serve, askAgain, slip, answered, same, until, still, at, link, quiet, overflow, healthy, json, NOBODY, engine, renew }) {
  const WHO = (more = {}) => json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null, name: { ja: '走者', romaji: 'Runner' }, admin: false, ...more });
  const CHIEF = WHO({ admin: true });
  const refusal = (code) => json(REFUSALS[code], { error: code });
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const dialog = (page, name) => page.getByRole('dialog', { name, exact: true });
  const field = (page, name) => page.getByRole('textbox', { name, exact: true });

  /** 作り物の、管理のサーバー。ログイン1つ（タブがいくつあっても、同じ）。early：次の答えを、替える（道 → 答え。null は、届かない。続けて替えるなら、並べる）。held：答える前に待つ物（道 → Promise）。does：ほかの道の、ふだんの答え（道 → 関数）。 */
  class Desk {
    constructor(more = {}) {
      Object.assign(this, { who: 'a1', until: 0, given: null, skew: 0, applications: [], invitations: [], stops: [], halt: { all: false, site: false, later: false, features: [], readable: true }, early: {}, held: {}, asked: [], said: [], limit: 200, notices: [], since: null, log: [], ...more });
      this.does = { 'records/waiting': () => json(200, { waiting: [], total: 0, next: null }), catalog: () => json(200, { waiting: [], waitingTotal: 0, declined: [], source: { missing: [] } }), 'map/kinds': () => json(200, { stamp: '0'.repeat(16), at: null, items: [], waitingTotal: 0, before: null }), ...more.does };
    }
    now() {
      return Date.now() + this.skew;
    }
    /** 続けて送られた数。 */
    count(name) {
      return this.asked.filter((one) => one === name).length;
    }
    async answer(name, body, account, query) {
      this.asked.push(name);
      if (body !== null) this.said.push([name, body]);
      await this.held[name];
      if (name in this.early) {
        const early = [this.early[name]].flat();
        const first = early.shift();
        if (early.length === 0) delete this.early[name];
        else this.early[name] = early;
        return first;
      }
      if (account !== this.who && name !== 'catalog/picture') return refusal('other-account'); // 絵は、<img> が頼む：見出しを付けられない
      if (name === 'passkey/challenge') {
        this.given = { value: b64(randomBytes(32)), at: this.now() };
        return json(200, { challenge: this.given.value, rpId: 'localhost', credentialIds: [PASSKEY.id], userVerification: 'required', timeoutMs: 5 * MINUTE });
      }
      if (name === 'passkey/verify') {
        const { given } = this;
        this.given = null; // 合わなくても、1回きり
        const fits = given !== null && this.now() - given.at < 5 * MINUTE && (await verifyAssertion([PASSKEY], body, { challenge: given.value, origin: FRAME, rpId: 'localhost' }));
        if (!fits) return refusal('passkey-needed');
        this.until = this.now() + 30 * MINUTE;
        return json(200, { until: this.until });
      }
      if (name === 'leave') {
        this.until = 0;
        return json(200, {});
      }
      if (this.now() >= this.until) return refusal('passkey-needed');
      return this.#act(name, body, query);
    }
    /** 履歴に、1行足す。 */
    write(action, more = {}) {
      this.log.unshift({ id: (this.log[0]?.id ?? 0) + 1, at: this.now(), actor: this.who, action, accountId: null, discordId: null, endsAt: null, subject: null, ...more });
    }
    #act(name, body, query) {
      const without = (list, key, value) => { const i = this[list].findIndex((one) => one[key] === value); return i < 0 ? null : this[list].splice(i, 1)[0]; };
      if (name === 'applications') return json(200, { applications: this.applications.slice(0, this.limit), total: this.applications.length });
      if (name === 'applications/grant') {
        const one = this.applications.find(({ accountId }) => accountId === body.accountId);
        const granted = one !== undefined && !one.detached;
        if (granted) { without('applications', 'accountId', body.accountId); without('invitations', 'discordId', one.discordId); this.granted?.(body.accountId); }
        return json(200, { granted });
      }
      if (name === 'applications/refuse') return json(200, { refused: without('applications', 'accountId', body.accountId) !== null });
      if (name === 'invitations') return json(200, { invitations: this.invitations, total: this.invitations.length });
      if (name === 'invitations/add') {
        const added = !this.invitations.some(({ discordId }) => discordId === body.discordId);
        if (added) this.invitations.push({ discordId: body.discordId, invitedAt: this.now() });
        return json(200, { added });
      }
      if (name === 'invitations/remove') return json(200, { removed: without('invitations', 'discordId', body.discordId) !== null });
      if (name === 'site') return json(200, { halt: this.halt, stops: this.stops, notices: this.notices });
      if (name === 'site/stop') {
        const stoppedAt = this.stops.find((stop) => stop.name === body.name)?.stoppedAt ?? this.now();
        without('stops', 'name', body.name);
        this.stops.push({ name: body.name, stoppedAt });
        this.changed?.();
        return json(200, { stoppedAt });
      }
      if (name === 'site/resume') {
        const resumed = without('stops', 'name', body.name) !== null;
        this.changed?.();
        return json(200, { resumed });
      }
      if (name === 'site/notice') {
        const was = this.notices.find(({ kind }) => kind === body.kind);
        if (was?.text !== (body.text ?? undefined)) {
          without('notices', 'kind', body.kind);
          if (body.text !== null) this.notices.push({ kind: body.kind, text: body.text, at: this.now() });
          this.write(body.text === null ? 'notice-clear' : 'notice-set', { subject: body.kind });
          this.changed?.();
        }
        return json(200, { notices: this.notices });
      }
      if (name === 'records/daily') {
        if (body !== null && body.on !== (this.since !== null)) { this.since = body.on ? this.now() : null; this.write(body.on ? 'post-limit-on' : 'post-limit-off'); }
        return json(200, { since: this.since });
      }
      if (name === 'log') {
        const older = this.log.filter(({ id }) => id < Number(query.get('before') ?? Infinity));
        return json(200, { entries: older.slice(0, 200), more: older.length > 200 });
      }
      const answer = this.does[name]?.(body, query);
      return answer === undefined ? refusal('not-found') : answer;
    }
  }

  /** 管理のサーバーを付けて、開く。got：読みに行った、管理の束。device：端末の答え方（ページの中の globalThis.device でも、替えられる）。 */
  async function enter(browser, href, { desk = new Desk(), session = CHIEF, mode = 'approval', device = 'ok', before, look, api, ...options } = {}) {
    const got = [];
    /** いま止めている物から作る、サイトの今（合わせ方は、本物のサーバーの関数）。 */
    const health = () => healthy(mergeStops(desk.halt, desk.stops.map(({ name }) => name)), desk.notices);
    const page = await open(browser, href, {
      ...options,
      look: { mode, ...look },
      api: { session, health: health(), ...api },
      before: async (p, context) => {
        p.on('request', (r) => { if (/\/assets\/(queue|ops|head|stop|parts|kinds-card|requests|record-desk|record-words)-[\w-]{8}\.js/.test(r.url())) got.push(r.url()); });
        await context.route('**/api/admin/**', async (route) => {
          const request = route.request();
          const { pathname, searchParams } = new URL(request.url());
          const answer = await desk.answer(pathname.slice('/api/admin/'.length), request.postDataJSON(), request.headers()['x-account'] ?? null, searchParams);
          await (answer === null ? route.abort() : route.fulfill(answer)).catch(() => {});
        });
        if (device !== null) {
          await context.exposeFunction('signed', (asked) => assertionOf(asked, FRAME));
          await context.addInitScript((how) => {
            Object.assign(globalThis, { device: how, prompts: 0 });
            globalThis.PublicKeyCredential ??= class {};
            const bytes = (value) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0)).buffer;
            const text = (value) => btoa(String.fromCharCode(...new Uint8Array(value))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
            const get = async ({ publicKey, signal }) => {
              globalThis.prompts++;
              if (globalThis.device === 'wait') await new Promise((_, no) => signal.addEventListener('abort', () => no(new DOMException('', 'AbortError'))));
              if (globalThis.device !== 'ok' && globalThis.device !== 'other') throw new DOMException('', globalThis.device);
              const made = await globalThis.signed({ challenge: globalThis.device === 'other' ? text(new ArrayBuffer(32)) : text(publicKey.challenge.buffer ?? publicKey.challenge), rpId: publicKey.rpId });
              return { rawId: bytes(made.id), response: Object.fromEntries(['clientDataJSON', 'authenticatorData', 'signature'].map((name) => [name, bytes(made[name])])) };
            };
            Object.defineProperty(navigator, 'credentials', { configurable: true, value: { get } });
          }, device);
        }
        await before?.(p, context);
      },
    });
    desk.changed = () => { page.api.health = health(); };
    return Object.assign(page, { got, desk });
  }
  const CHECK = '管理者の確かめ';
  const PRESS = 'パスキーで確かめる';
  /** 確かめの窓が出るのを待って、確かめる。人が替わったときなどの、消えていく途中の窓は、押しても効かない：次の窓を待つ。 */
  const pass = async (page) => {
    await button(page.locator('[role=dialog]:not([data-closed])'), PRESS).click();
    await dialog(page, CHECK).waitFor({ state: 'detached' });
  };
  /** いま開いている1件の、名前。 */
  const card = (page) => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('aria-label') ?? null).catch(() => null);
  /** その1件が、開くまで。出たばかりの操作は、0.5 秒 受けないので、押せるようになるまで待つ。 */
  const carded = async (page, want) => {
    const got = await until(() => card(page), want);
    await calm(page);
    return got;
  };
  const did = (page) => page.locator('[data-open] + [role=status]').textContent();
  /** この中の、選んだ物の字の全部（重ねた選び方で、並びをまとめて読むと、Playwright の Firefox が落ちることがある。look.mjs と同じ）。 */
  const words = (box, selector) => box.evaluate((el, of) => [...el.querySelectorAll(of)].map((one) => one.textContent), selector);
  const rest = (page) => words(page.locator('body'), 'ul[aria-label="このあと"] li p > span:first-child');
  const why = (page) => page.getByRole('dialog').last().getByRole('alert').textContent();
  const focused = (page) => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? document.activeElement?.textContent ?? null);
  const told = (page, text) => page.locator('[data-notice]').filter({ hasText: text }).first().waitFor();
  /** 出ている、できなかった知らせ（消えていく途中の物は、数えない）。 */
  const fails = (page) => page.evaluate(() => [...document.querySelectorAll('[data-notice=fail]:not([data-leaving])')].map((el) => el.textContent));
  /** ここから先に、1度でも出た、できなかった知らせを、控え始める（すぐ下げても、読み上げには出る）。返すもの：控えを読む関数。 */
  const ever = async (page) => {
    await page.evaluate(() => {
      globalThis.ever = [];
      new MutationObserver(() => { for (const { textContent } of document.querySelectorAll('[data-notice=fail]')) if (!globalThis.ever.includes(textContent)) globalThis.ever.push(textContent); }).observe(document.body, { subtree: true, childList: true, characterData: true });
    });
    return () => page.evaluate(() => globalThis.ever);
  };
  const text = (page) => page.getByRole('main').textContent();
  /** 運用の画面：いま効いているもの・知らせ1種類・確かめの窓・窓の中の、見出しと字・履歴の行（時刻・何を・相手…）。 */
  const works = (page) => words(page.getByRole('region', { name: 'いま効いているもの' }), 'dd');
  /** 運用の、読む物が、全部そろうまで（止めている物と知らせ・1日1投稿・履歴は、別々に届く）。あとから届いた物は、上の中身と、頭の印を足して、下を押し下げる：そのあいだに押すと、放すときに、外れる。 */
  const allRead = async (page) => {
    await page.locator('[data-history] li, [data-history] p').first().waitFor();
    await until(async () => (await works(page)).some((said) => said.startsWith('読んでいます')), false);
  };
  const about = (page, name) => page.getByRole('region', { name, exact: true });
  const sureOf = (page, name) => page.locator('[role=dialog]:not([data-closed])').and(dialog(page, name));
  /** その字の全部が、見える所にあるか（重なった物・巻き取りの外に、隠れていない）。 */
  const seen = (one) => one.evaluate((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && el.scrollHeight <= el.clientHeight + 1 && [r.top + 3, (r.top + r.bottom) / 2, r.bottom - 3].every((y) => el.contains(document.elementFromPoint(r.left + 6, y))); });
  const facts = (box) => box.evaluate((el) => [...el.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling.textContent]));
  const rows = (page) => page.evaluate(() => [...document.querySelectorAll('[data-history] li')].map((li) => [...li.querySelectorAll(':scope > time, :scope > span:not(:has(> span)), :scope > span > span')].map((el) => el.textContent.trim())));
  const OPS = ['/admin/ops', '管理者の運用 - EliteRunDB', '運用'];
  const QUEUE = ['/admin/queue', '管理者の確認待ち - EliteRunDB', '確認待ち0件'];
  const MISSING = ['ページが見つかりません - EliteRunDB', 'ページが見つかりません'];
  const HALTED = ['メンテナンス中です - EliteRunDB', 'メンテナンス中です'];
  /** ほかのタブで、ログインが替わったことにする。 */
  const ring = async (page, session) => { await serve(page, { session }); await page.evaluate(() => { const bell = new BroadcastChannel('erd:session'); bell.postMessage('changed'); bell.close(); }); };
  /** 答えを止めておく。返すもの：放す関数。 */
  const keep = (desk, name) => { let let_go = () => {}; desk.held[name] = new Promise((done) => { let_go = () => { delete desk.held[name]; done(); }; }); return let_go; };
  const device = (page, how) => page.evaluate((next) => { globalThis.device = next; }, how);
  // 書体が届く前の姿：配っている書体の名前だけを、並びから抜く（残るのは、代わりの書体）。空なら、元に戻す。
  const WEB = { 数字: ['Space Grotesk Variable', 'Bebas Neue'], 日本語: ['Zen Kaku Gothic New', 'Noto Sans JP'] };
  const swap = (page, off) => page.evaluate((off) => {
    const { style } = document.documentElement;
    const names = ['--font-body', '--font-figure', '--font-rank', '--font-data'];
    for (const name of names) style.removeProperty(name);
    return names.flatMap((name) => {
      const all = getComputedStyle(document.documentElement).getPropertyValue(name).split(',').map((one) => one.trim());
      const left = all.filter((one) => !off.includes(one.replaceAll(/['"]/g, '')));
      style.setProperty(name, left.join(','));
      return left.length < all.length ? [name] : [];
    });
  }, off);
  const brand = (page) => page.getByRole('banner').getByRole('link', { name: 'EliteRunDB ホーム' });
  /** 替わったばかりの操作を受けないあいだ（ui/fresh.ts の FRESH）が、過ぎるまで。 */
  const calm = (page) => page.waitForTimeout(600);
  /** 押して、scope の中に next の操作が出たら、すぐ押す（続けて押した2度めが、替わったあとの操作に当たる）。 */
  const twice = (first, scope, next) =>
    first.evaluate(
      (el, [box, name]) =>
        new Promise((done) => {
          const watch = new MutationObserver(() => {
            const then = [...document.querySelectorAll(`${box} button`)].find((it) => (it.getAttribute('aria-label') ?? it.textContent) === name && it.getAttribute('aria-disabled') !== 'true');
            if (!then) return;
            watch.disconnect();
            then.click();
            done();
          });
          watch.observe(document.body, { subtree: true, childList: true, attributes: true });
          el.click();
        }),
      [scope, next],
    );
  /** 中の操作のうち、画面の右左に出ている物・真ん中を押しても当たらない物。 */
  const lost = (box) => box.evaluate((el) => [...el.querySelectorAll('a, button, summary, input, textarea')].filter((one) => { one.scrollIntoView({ block: 'center' }); const r = one.getBoundingClientRect(); return r.width > 0 && !one.closest('[inert]') && (r.left < -0.5 || r.right > innerWidth + 0.5 || !(one.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)) || one.parentElement.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)))); }).map((one) => one.textContent || one.getAttribute('aria-label')));
  const SIZES = [[320, 640, 100], [390, 780, 100], [768, 1024, 100], [1280, 800, 100], [844, 390, 100], [320, 640, 200], [390, 780, 200], [768, 1024, 200], [1280, 800, 200]];
  const trio = () => [someone(1, { invited: true }), someone(2), someone(3)];

  return { WHO, CHIEF, Desk, someone, enter, pass, button, card, carded, did, rest, focused, told, fails, ever, keep, calm, twice, seen, lost, SIZES, checks: {
    async '管理：入口を通す'(browser) {
      const waiting = { admin: true, admitted: false, name: null };
      for (const mode of ['approval', 'token', 'open']) {
        for (const [what, session] of [['入室している', CHIEF], ['確認中・名前も未決', WHO(waiting)], ['許可のあとで、名前が未決', WHO({ admin: true, name: null })]]) {
          const page = await enter(browser, '/admin/queue', { mode, session });
          await pass(page);
          same(`${mode}・${what}：管理者の画面が出る`, await until(async () => [...(await at(page)), await card(page)], [...QUEUE, '確認待ち']), [...QUEUE, '確認待ち']);
          same(`${mode}・${what}：頭は1つ。入口の札も、覆いも無い`, [await page.getByRole('banner').count(), await page.locator('[data-stage], [data-cover]').count()], [1, 0]);
          quiet(page, `${mode}・${what}`);
          await page.context().close();
        }
      }
      // 管理者でない人には、無い道と、同じ。
      for (const [mode, what, session] of [['open', 'ログインしていない', NOBODY], ['open', '管理者でない', WHO()], ['approval', '管理者でない', WHO()]]) {
        const page = await enter(browser, '/nothing', { mode, session });
        /** 部品の通し番号のほかは、同じはず。 */
        const seen = async () => { await until(async () => (await at(page))?.slice(1), MISSING); await answered(page); return page.evaluate(() => document.querySelector('[data-frame]').outerHTML.replace(/ id="base-ui-[^"]*"/g, '')); };
        const nothing = await seen();
        await page.goto(`${FRAME}/admin/queue`);
        same(`${mode}・${what}：無い道と、同じに見える`, await seen(), nothing);
        same(`${mode}・${what}：管理の束も、管理の道も、頼まない`, [page.got, page.desk.asked], [[], []]);
        quiet(page, `${mode}・${what}`);
        await page.context().close();
      }
      // 断られた住所から、よそへ移ったあとで、サイトの今が替わる：移った先を、入り直さない（読んでいた所が、上へ戻る）。
      const moved = await enter(browser, '/admin/queue', { mode: 'open', session: WHO() });
      await until(async () => (await at(moved))?.slice(1), MISSING);
      await link(moved, 'EliteRunDB ホーム').first().click();
      await until(async () => (await at(moved))?.[2], 'ホーム');
      await moved.evaluate(() => {
        globalThis.rereads = 0;
        new MutationObserver(() => { if (document.querySelector('main').textContent.includes('読み込み中')) globalThis.rereads++; }).observe(document.body, { subtree: true, childList: true });
      });
      await askAgain(moved, { health: healthy({ all: false, site: false, later: false, features: ['map'], readable: true }) });
      await answered(moved);
      same('断られた住所からよそへ移ったあとは、そこを入り直さない', await moved.evaluate(() => globalThis.rereads), 0);
      await ring(moved, CHIEF);
      await answered(moved);
      await moved.goBack();
      await pass(moved);
      same('管理者になってから戻ると、出る', await until(() => at(moved), QUEUE), QUEUE);
      quiet(moved, '移ったあと');

      const unmade = await enter(browser, '/admin/reports');
      same('まだ作っていない管理の画面は、管理者にも、無い道', await until(async () => (await at(unmade))?.slice(1), MISSING), MISSING);

      // ログインの答えを待つあいだ・届かないとき。
      const late = await enter(browser, '/nothing', { mode: 'open' });
      const let_go = await hold(late, '**/api/session');
      await late.goto(`${FRAME}/admin/queue`);
      await until(() => text(late), '読み込み中');
      await late.waitForTimeout(300);
      same('答えを待つあいだは、待つ印だけ', [await text(late), await late.title(), await late.getByRole('banner').count(), late.got], ['読み込み中', '読み込み中 - EliteRunDB', 0, []]);
      let_go();
      await pass(late);
      same('答えが来たら、出る', await until(() => at(late), QUEUE), QUEUE);
      const far = await enter(browser, '/admin/queue', { mode: 'open', session: null });
      const UNREAD = ['読み込めませんでした - EliteRunDB', '読み込めませんでした'];
      same('ログインの答えが届かなければ、そう言う', await until(async () => (await at(far))?.slice(1), UNREAD), UNREAD);
      await serve(far, { session: CHIEF });
      await button(far, 'もう一度').click();
      await pass(far);
      same('もう一度で、出る', await until(() => at(far), QUEUE), QUEUE);

      // サイトを止めているとき、管理者には、答えを待つあいだに「メンテナンス中」を、先に出さない。
      const calmly = await enter(browser, '/nothing', { mode: 'open', api: { health: healthy({ site: true }) } });
      const answer = await hold(calmly, '**/api/session');
      await calmly.goto(`${FRAME}/admin/queue`);
      await calmly.waitForTimeout(300);
      same('止めていても、答えを待つあいだは、待つ印だけ', await text(calmly), '読み込み中');
      answer();
      await pass(calmly);
      same('止めていても、答えが来たら、出る', await until(() => at(calmly), QUEUE), QUEUE);

      // 端末の側の束が、届かない。いちばん急ぐときの道なので、それでも使える。
      const alone = await enter(browser, '/admin/queue', { before: (p) => p.route('**/assets/device-side-*.js', (route) => route.abort()) });
      await pass(alone);
      same('端末の側が届かなくても、出る', [await until(() => at(alone), QUEUE), await card(alone) !== null, await button(alone, '緊急停止').count()], [QUEUE, true, 1]);

      // 頭の束が、遅い・届かない。
      for (const width of [1280, 390]) {
        let go = () => {};
        const slow = await enter(browser, '/admin/queue', { width, waitUntil: 'commit', before: async (p) => { go = await hold(p, '**/assets/head-*.js'); } });
        await slow.getByText('パスキーの確かめが、まだです。').waitFor();
        const top = () => slow.locator('main').evaluate((el) => Math.round(el.getBoundingClientRect().top));
        const before = await top();
        go();
        await button(slow, PRESS).waitFor();
        same(`${width}：頭の束を待つあいだも、下の中身が動かない。先に読んだ分は、そのまま使う`, [await top(), slow.desk.count('applications')], [before, 1]);
        await slow.context().close();
      }
      const torn = await enter(browser, '/admin/queue', { before: async (p) => { await renew(p); await p.route('**/assets/head-*.js', (route) => route.abort()); } });
      await torn.getByRole('heading', { name: '読み込めませんでした' }).waitFor();
      await torn.unroute('**/assets/head-*.js');
      await button(torn, 'もう一度').click();
      await pass(torn);
      same('頭の束が届かなければ、そう言って、もう一度で出る', [await until(() => at(torn), QUEUE), await button(torn, '緊急停止').count()], [QUEUE, 1]);

      // サイトを止めている。
      for (const { what, halt, session, want } of [
        { what: 'site・管理者', halt: { site: true }, session: WHO(waiting), want: QUEUE.slice(1) },
        { what: 'site・ほかの人', halt: { site: true }, session: WHO(), want: HALTED },
        { what: 'all・管理者', halt: { all: true }, session: CHIEF, want: HALTED },
      ]) {
        const page = await enter(browser, '/admin/queue', { session, api: { health: healthy(halt) } });
        if (want !== HALTED) await pass(page);
        same(`止めている（${what}）`, await until(async () => (await at(page))?.slice(1), want), want);
        same(`止めている（${what}）：頭に出る`, await page.getByRole('banner').getByText('サイト停止中').count(), want === HALTED ? 0 : 1);
        await page.context().close();
      }

      // 「確認中」の札の、道。
      const stage = async (session) => { const page = await enter(browser, '/', { session }); await page.locator('[data-stage] h1').filter({ visible: true, hasText: '確認中' }).waitFor(); return page; };
      const plain = await stage(WHO({ admitted: false }));
      const chief = await stage(WHO({ admin: true, admitted: false }));
      const to = link(chief, '管理者の画面へ');
      const all = (page) => page.locator('[data-stage]').textContent();
      same('札のリンクは、管理者にだけ。ほかの字は、同じ', [await to.count(), await link(plain, '管理者の画面へ').count(), (await all(chief)).replace('管理者の画面へ', '')], [1, 0, await all(plain)]);
      await to.click();
      await pass(chief);
      same('そこから、管理者の画面へ', await until(() => at(chief), QUEUE), QUEUE);
      quiet(chief, '札');
    },

    async '管理：自分の申請を許可して、入る'(browser) {
      for (const name of [{ ja: '走者', romaji: 'Runner' }, null]) {
        const what = name === null ? '名前が未決' : '名前がある';
        const desk = new Desk({ applications: [someone(1, { accountId: 'a1' }), someone(2)] });
        const page = await enter(browser, '/', { desk, session: WHO({ admin: true, admitted: false, name }) });
        desk.granted = (id) => { if (id === 'a1') page.api.session = WHO({ admin: true, name }); };
        await link(page, '管理者の画面へ').click();
        await pass(page);
        await carded(page, '走者1');
        const asked = page.api.asked.filter((one) => one === 'session').length;
        await button(page, '許可する').click();
        same(`${what}：通したら、次の人が開く`, await carded(page, '走者2'), '走者2');
        same(`${what}：すぐ、ログインの今を聞く`, await until(() => page.api.asked.filter((one) => one === 'session').length > asked, true));
        await answered(page);
        await brand(page).click();
        const inside = async () => (name === null ? (await page.locator('[data-stage] h1').filter({ visible: true }).textContent()) === '入れるようになりました' : (await page.locator('[data-rows]').count()) === 1);
        same(`${what}：ホームへ行くと、待たずに、次へ進める`, await until(inside, true));
        quiet(page, what);
        await page.context().close();
      }
      // 管理の画面にいるあいだに知らせが来たあと、ホームで許可を待つ。
      const page = await enter(browser, '/admin/queue', { session: WHO({ admin: true, admitted: false }) });
      await pass(page);
      await askAgain(page);
      await answered(page);
      await brand(page).click();
      await page.locator('[data-stage] h1').filter({ visible: true, hasText: '確認中' }).waitFor();
      await ring(page, CHIEF);
      same('待っているあいだに許可が出たら、ホームの中身が出る', await until(() => page.locator('[data-rows]').count(), 1), 1);
      quiet(page, '待つ');
    },

    async '管理：本物の口のパスキー（Chromium）'(browser) {
      if (engine() !== 'chromium') return;
      let auth;
      const page = await enter(browser, '/admin/queue', {
        device: null,
        desk: new Desk({ applications: trio() }),
        before: async (p, context) => {
          const cdp = await context.newCDPSession(p);
          await cdp.send('WebAuthn.enable', { enableUI: false });
          const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
          await cdp.send('WebAuthn.addCredential', { authenticatorId, credential: { credentialId: Buffer.from(PASSKEY.id, 'base64url').toString('base64'), isResidentCredential: false, rpId: 'localhost', privateKey: KEYS.privateKey.export({ type: 'pkcs8', format: 'der' }).toString('base64'), signCount: 0 } });
          auth = (isUserVerified) => cdp.send('WebAuthn.setUserVerified', { authenticatorId, isUserVerified });
        },
      });
      await auth(false);
      await button(page, PRESS).click();
      const undone = 'パスキーの確かめが、終わりませんでした。もう一度、押してください。';
      same('本人を確かめられなければ、通らない', [await until(() => why(page), undone), page.desk.count('passkey/verify')], [undone, 0]);
      await auth(true);
      await pass(page);
      same('ブラウザの作った答えが、サーバーの関数で合う', [await carded(page, '走者1'), page.desk.until > 0, page.desk.count('passkey/challenge')], ['走者1', true, 1]);
      const [, sent] = page.desk.said.find(([name]) => name === 'passkey/verify');
      same('送るのは、4つの字だけ', [Object.keys(sent).sort(), Object.values(sent).every((value) => /^[\w-]+$/.test(value))], [['authenticatorData', 'clientDataJSON', 'id', 'signature'], true]);
      quiet(page, '本物の口');
    },

    async '管理：確かめが済まない訳と、やり直し'(browser) {
      const UNDONE = 'パスキーの確かめが、終わりませんでした。もう一度、押してください。';
      const WRONG = '確かめが、通りませんでした。もう一度、押してください。';
      const page = await enter(browser, '/admin/queue', { device: 'NotAllowedError' });
      const { desk } = page;
      const press = button(page, PRESS);
      const says = async (what, want, challenges) => { await press.click(); same(what, [await until(() => why(page), want), desk.count('passkey/challenge')], [want, challenges]); };
      await press.waitFor();
      same('はじめは、訳を出さない。押すまで、端末にも頼まない', [await why(page), await page.evaluate(() => globalThis.prompts), desk.count('passkey/challenge')], ['', 0, 0]);
      await says('やめた・時間切れ', UNDONE, 1);
      await says('もう一度は、使わなかった挑戦のまま', UNDONE, 1);
      await device(page, 'SecurityError');
      await says('この住所のパスキーでない', 'この住所では、このパスキーを使えません。いま急いで止めるときは、この窓を閉じて、「緊急停止」を開いてください。ほかの止め方が書いてあります。', 1);
      await device(page, 'other');
      await says('ほかの挑戦への答えは、合わない', WRONG, 1);
      await device(page, 'NotAllowedError');
      await says('合わなかった挑戦は、もう使わない', UNDONE, 2);
      desk.skew += 6 * MINUTE; // サーバーの時計だけ：端末の時計は、当てにならない
      await device(page, 'ok');
      await says('期限の切れた挑戦', WRONG, 2);
      await device(page, 'NotAllowedError');
      await says('取り直す', UNDONE, 3);
      desk.given = { value: 'another-tab', at: desk.now() };
      await device(page, 'ok');
      await says('ほかのタブが、あとから始めた', WRONG, 3);
      desk.early['passkey/challenge'] = json(429, {}, { 'retry-after': '20' });
      await says('混んでいる', '混んでいます。少し待って、もう一度、押してください。', 4);
      desk.early['passkey/challenge'] = null;
      await says('答えが来ない', '答えが来ませんでした。もう一度、押してください。', 5);
      desk.early['passkey/verify'] = json(500, { error: 'failed' });
      await says('送った答えに、返事が無い', '答えが来ませんでした。もう一度、押してください。', 6);
      await page.evaluate(() => { globalThis.kept = globalThis.PublicKeyCredential; globalThis.PublicKeyCredential = undefined; });
      await says('使えないブラウザ', 'このブラウザでは、パスキーを使えません。いま急いで止めるときは、この窓を閉じて、「緊急停止」を開いてください。ほかの止め方が書いてあります。', 6);
      await page.evaluate(() => { globalThis.PublicKeyCredential = globalThis.kept; });

      // 端末が答えを待っているあいだに、窓を閉じる。
      await device(page, 'wait');
      await press.click();
      await until(() => page.evaluate(() => globalThis.prompts), 10);
      await page.keyboard.press('Escape');
      await dialog(page, CHECK).waitFor({ state: 'detached' });
      const sent = desk.count('passkey/verify');
      await device(page, 'ok');
      await button(page, '確かめる').click();
      await dialog(page, CHECK).waitFor();
      same('閉じて、また開くと、はじめから', [await why(page), await press.getAttribute('aria-disabled')], ['', null]);
      await pass(page);
      same('通ると、一覧が出る。送ったのは、1度だけ', [await until(() => at(page), QUEUE), desk.count('passkey/verify') - sent], [QUEUE, 1]);
      quiet(page, 'やり直し');
    },

    async '管理：確かめが切れる・出る・入り直す'(browser) {
      const NUMBER = '123456789012345678';
      const desk = new Desk({ applications: trio() });
      const page = await enter(browser, '/admin/queue', { desk });
      await pass(page);
      await carded(page, '走者1');
      await page.getByText('先に声をかけた人の控え').click();
      await field(page, 'Discord の番号').fill(NUMBER);
      desk.until = 0;
      await button(page, '足す').click();
      await dialog(page, CHECK).getByText('いま押した操作は、まだしていません', { exact: false }).waitFor();
      same('切れたら、いま見ていた所の上に、窓が出る', [await card(page), await field(page, 'Discord の番号').inputValue().catch(() => null) ?? NUMBER, desk.invitations.length], ['走者1', NUMBER, 0]);
      await pass(page);
      same('通っても、押した操作を、かってにしない。打った字は残る', [desk.invitations.length, await field(page, 'Discord の番号').inputValue()], [0, NUMBER]);
      await button(page, '足す').click();
      same('もう1度押すと、する', await until(() => desk.invitations.length, 1), 1);

      // 読み直しで切れていた：窓を閉じても、見ていた物は残り、押した操作が、また窓を開く。
      desk.until = 0;
      await askAgain(page);
      await dialog(page, CHECK).getByText('管理の画面を使うには', { exact: false }).waitFor();
      await page.keyboard.press('Escape');
      await dialog(page, CHECK).waitFor({ state: 'detached' });
      same('窓を閉じても、見ていた物は残る', await card(page), '走者1');
      await button(page, '許可する').click();
      await pass(page);
      same('切れているあいだに押した許可は、していない', [desk.applications.length, await card(page)], [3, '走者1']);

      // 出る・すぐ戻る。
      const let_go = keep(desk, 'leave');
      const began = []; // 出たあとに、画面が頼んだもの（前に頼んだ分は、遅い機械では、いま届くことがある）
      await brand(page).click();
      await until(() => desk.count('leave'), 1);
      page.on('request', (one) => one.url().includes('/api/admin/') && began.push(new URL(one.url()).pathname));
      await page.goBack();
      await until(async () => (await at(page))?.[0], '/admin/queue');
      await page.waitForTimeout(400);
      same('出たことが伝わり終わるまで、次を頼まない', [desk.count('leave'), began], [1, []]);
      let_go();
      await pass(page);
      same('入り直すと、確かめから', [await carded(page, '走者1'), desk.count('leave')], ['走者1', 1]);
      desk.until = 0;
      await askAgain(page);
      await dialog(page, CHECK).waitFor();
      await page.keyboard.press('Escape');
      await dialog(page, CHECK).waitFor({ state: 'detached' });
      await brand(page).click();
      await page.locator('[data-rows]').waitFor();
      same('確かめが付いていなければ、出たことは、伝えない', desk.count('leave'), 1);
      const left = await page.evaluate(() => JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), history.state, document.title]));
      same('人の名前と番号が、端末の覚えに残らない', ['走者1', desk.applications[0].discordId, NUMBER].filter((word) => left.includes(word)), []);
      quiet(page, '切れる');
    },

    async '管理：人が替わる・ページが生き返る'(browser) {
      const NUMBER = '123456789012345678';
      const desk = new Desk({ applications: trio() });
      const page = await enter(browser, '/admin/queue', { desk });
      await pass(page);
      await carded(page, '走者1');
      // 本物の生き返りは、確かめの道具では起きない。知らせだけを作る。
      const turn = (kind) => page.evaluate((name) => window.dispatchEvent(new PageTransitionEvent(name, { persisted: true })), kind);
      desk.early['applications/grant'] = json(200, { granted: false });
      await button(page, '許可する').click();
      await told(page, '走者1を、許可できませんでした。');
      await turn('pagehide');
      same('ページから出ると、前の答えも、できなかった知らせも、すぐ外す', [await page.locator('[data-notice=fail]').count(), await carded(page, null), await until(() => text(page), '読み込み中')], [0, null, '読み込み中']);
      const let_go = await hold(page, '**/api/session');
      const asking = page.waitForRequest('**/api/session');
      await turn('pageshow');
      await asking;
      await page.waitForTimeout(300);
      same('生き返っても、ログインの今を聞くまで、見せない', [await card(page), await text(page)], [null, '読み込み中']);
      let_go();
      same('聞いたら、読み直す', await carded(page, '走者1'), '走者1');

      // 届かないだけでは、外さない。
      await ring(page, null);
      await answered(page);
      same('ログインの答えが届かないだけなら、そのまま', await card(page), '走者1');

      // ほかのタブで、別の管理者が入り直した。
      desk.until = 0;
      await device(page, 'NotAllowedError');
      await askAgain(page, { session: CHIEF });
      await button(page, PRESS).click();
      await until(() => desk.count('passkey/challenge'), 2);
      const frees = ['applications', 'records/waiting', 'catalog', 'map/kinds', 'records/daily'].map((name) => keep(desk, name)); // 答えが来ると、確かめの窓が重なる
      desk.who = 'b1';
      await ring(page, WHO({ id: 'b1', admin: true }));
      same('別の人に替わったら、前の人の一覧も、数も、すぐ外す', [await until(() => card(page), '確認待ち'), (await text(page)).includes('走者1'), await page.getByRole('navigation', { name: '管理者の画面' }).textContent()], ['確認待ち', false, '確認待ち記録・利用者運用']);
      for (const free of frees) free();
      await device(page, 'ok');
      await pass(page);
      same('前の人の挑戦は、使わない', [await carded(page, '走者1'), desk.count('passkey/challenge')], ['走者1', 3]);

      // 管理者でなくなった・ログインが切れた。
      await serve(page, { session: WHO({ id: 'b1' }) });
      desk.early['applications/grant'] = refusal('not-admin');
      await button(page, '許可する').click();
      same('管理の道が「管理者でない」と答えたら、外す', await until(async () => (await at(page))?.slice(1), MISSING), MISSING);
      const cut = await enter(browser, '/admin/queue', { desk: new Desk({ applications: trio() }) });
      await pass(cut);
      await carded(cut, '走者1');
      const known = await hold(cut, '**/api/session');
      Object.assign(cut.desk.early, { 'applications/grant': null, applications: refusal('not-admin') });
      await button(cut, '許可する').click();
      same('読みに行って「管理者でない」と断られたら、ログインの今が分かる前に、外す', [await carded(cut, '確認待ち'), (await text(cut)).includes('走者')], ['確認待ち', false]);
      known();
      quiet(cut, '断られる');
      const out = await enter(browser, '/admin/queue', { desk: new Desk({ applications: trio() }) });
      await pass(out);
      await carded(out, '走者1');
      await button(out, '緊急停止').click();
      await dialog(out, '緊急停止').waitFor();
      await ring(out, NOBODY);
      await out.locator('[data-stage] h1').filter({ visible: true }).waitFor();
      same('ログインが切れたら、覆わずに、外す', [await out.locator('body').evaluate((el) => el.textContent.includes('走者1')), await out.getByRole('dialog').count(), await out.locator('[data-cover]').count()], [false, 0, 0]);
      same('切れたあとに、出たことを伝えない', out.desk.count('leave'), 0);
      quiet(page, '替わる');
      quiet(out, '切れる');

      // できなかった知らせ（人の名前や、番号のこと）を、次の人に見せない。
      const copy = async (late) => {
        await button(late, `番号 ${someone(1).discordId} を写す`).click();
        await told(late, '写せませんでした。');
      };
      const add = async (late) => {
        await late.getByText('先に声をかけた人の控え').click();
        await field(late, 'Discord の番号').fill(NUMBER);
        late.desk.early['invitations/add'] = json(429, {}, { 'retry-after': '20' });
        await button(late, '足す').click();
        await told(late, '控えに足すことができませんでした。');
      };
      /** 替わったあとで、押した操作の答えが、来なかったと分かる。返すもの：そこまで進める関数。 */
      const wait = async (late) => {
        const drop = keep(late.desk, 'applications/refuse');
        Object.assign(late.desk.early, { 'applications/refuse': null, applications: null });
        await button(late, '見送る').click();
        await until(() => late.desk.count('applications/refuse'), 1);
        const asked = late.desk.count('applications');
        return async () => { drop(); await until(() => late.desk.count('applications') > asked, true); await calm(late); };
      };
      for (const [what, session, how] of [['ログアウト・写せない', NOBODY, copy], ['ログアウト・控え', NOBODY, add], ['ログアウト・待っていた答え', NOBODY, wait], ['管理者でない人に替わる', WHO({ id: 'c1' }), copy], ['管理者でなくなる', WHO(), add]]) {
        const late = await enter(browser, '/admin/queue', { desk: new Desk({ applications: trio() }), before: (_, context) => context.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('写せない'); } } }); }) });
        await pass(late);
        await carded(late, '走者1');
        const then = await how(late);
        await ring(late, session);
        await carded(late, null);
        await then?.();
        same(`${what}：できなかった知らせを、残さない`, await until(() => fails(late), []), []);
        await late.context().close();
      }
    },

    async '管理：入室の申請'(browser) {
      const desk = new Desk({ applications: trio() });
      const page = await enter(browser, '/admin/queue', { desk, before: (_, context) => context.addInitScript(() => { Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { globalThis.copied = text; } } }); }) });
      await pass(page);
      await carded(page, '走者1');
      const reads = desk.count('applications');
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
      await calm(page);
      same('読んだばかりなら、画面に戻っても、読み直さない', desk.count('applications'), reads);
      const nav = page.getByRole('navigation', { name: '管理者の画面' });
      same('古い順に、1件を開いておく。数は、頭にも', [await rest(page), await page.getByRole('heading', { level: 1 }).textContent(), await nav.textContent(), await page.locator('[data-open] dd').evaluateAll((all) => [all[0].textContent, all.at(-1).textContent])], [['走者2', '走者3'], '確認待ち3件', '確認待ち3記録・利用者運用', ['@走者1', '招待済み']]);
      await button(page, `番号 ${desk.applications[0].discordId} を写す`).click();
      same('番号は、区切らずに写る', await until(() => page.evaluate(() => globalThis.copied), desk.applications[0].discordId), desk.applications[0].discordId);
      const place = () => button(page, '許可する').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.x, r.y].map(Math.round); });
      const before = await place();
      await button(page, '許可する').dblclick();
      same('続けて2度押しても、通すのは1人', [await carded(page, '走者2'), desk.said.filter(([name]) => name === 'applications/grant').map(([, body]) => body)], ['走者2', [{ accountId: 'p1' }]]);
      await calm(page);
      same('2度めは、次の人に当たらない。済ませた1件が、そばに残る', [desk.applications.length, await did(page), await focused(page), await place()], [2, `済ませた1件：走者1（${trio()[0].discordId}）を、許可しました`, '許可する', before]);
      await button(page, '走者3を開く').click();
      same('あとの人を、先に開ける', [await carded(page, '走者3'), await rest(page), await until(() => focused(page), '走者3')], ['走者3', ['走者2'], '走者3']);
      await calm(page);
      await button(page, '見送る').click();
      same('見送る', [await carded(page, '走者2'), desk.said.at(-1), await did(page)], ['走者2', ['applications/refuse', { accountId: 'p3' }], `済ませた1件：走者3（${trio()[2].discordId}）を、見送りました`]);
      await calm(page);
      desk.applications = [someone(4)]; // ほかの所で、走者2 が済んで、走者4 が来た
      const failed = await ever(page);
      await button(page, '許可する').click();
      const none = (n) => `済ませた1件：走者${n}（${someone(n).discordId}）の申請は、もうありませんでした`;
      same('もう無かったら、許可したことにせず、次の人を開く', [await carded(page, '走者4'), await until(() => did(page), none(2)), await failed()], ['走者4', none(2), []]);
      await calm(page);
      desk.applications = [];
      await button(page, '見送る').click();
      same('見送ろうとして、もう無かった', [await until(async () => (await did(page)) === none(4), true), await page.locator('[data-open]').textContent(), await page.getByRole('heading', { level: 1 }).textContent()], [true, '確認待ちは、ありません', '確認待ち0件']);
      same('並びが尽きても、焦点は、どこかにある', await until(() => page.evaluate(() => document.activeElement !== document.body), true));

      // 答えが来なかった・番号が外れた・手元の分が尽きた。
      const more = await enter(browser, '/admin/queue', { desk: new Desk({ limit: 2, applications: [someone(1), someone(2), someone(3, { detached: true, discordId: null, discordName: '' })] }) });
      await pass(more);
      await carded(more, '走者1');
      same('手元にない分があれば、言う', [await more.getByText('古い順に、2件まで出しています。', { exact: false }).count(), await more.getByRole('heading', { level: 1 }).textContent()], [1, '確認待ち3件']);
      more.desk.early['applications/grant'] = null;
      more.desk.applications.shift(); // サーバーでは、できていた
      const never = await ever(more);
      await button(more, '許可する').click();
      const through = (n) => `済ませた1件：走者${n}（${someone(n).discordId}）の申請は、もうありません。許可が届いたか、ほかの端末で済んでいます`;
      same('答えだけが来なければ、一覧で決める。「もう一度」とは、1度も言わない', [await carded(more, '走者2'), await until(() => did(more), through(1)), await never()], ['走者2', through(1), []]);
      await calm(more);
      more.desk.early['applications/refuse'] = json(429, {}, { 'retry-after': '20' });
      await button(more, '見送る').click();
      await told(more, '走者2を見送ることができませんでした。混んでいます。');
      same('できなければ、そのまま残る', await card(more), '走者2');
      more.desk.limit = 1;
      await askAgain(more);
      await until(() => rest(more), []);
      await calm(more);
      await button(more, '見送る').click();
      same('手元の分が尽きたら、続きを読む。番号の外れた人は、許可できない', [await carded(more, '名前なし'), await button(more, '許可する').count(), await more.getByText('許可できません。', { exact: false }).count(), await button(more, '見送る').count()], ['名前なし', 0, 1, 1]);

      // 電波が切れて、答えも、一覧も来ない。
      const cut = await enter(browser, '/admin/queue', { desk: new Desk({ applications: [1, 2, 3, 4].map((n) => someone(n)) }) });
      await pass(cut);
      const lose = async (n) => {
        await carded(cut, `走者${n}`);
        await calm(cut);
        Object.assign(cut.desk.early, { 'applications/grant': null, applications: null });
        await button(cut, '許可する').click();
        await told(cut, `走者${n}を許可できたか、分かりません。答えが来ませんでした。もう一度、押してください。`);
        same(`一覧も読めなければ、その人のまま（${n}）`, [await card(cut), await cut.getByText('入室の申請を、読めませんでした。', { exact: false }).count()], [`走者${n}`, 1]);
        cut.desk.applications.shift(); // 許可は、届いていた
      };
      await lose(1);
      await button(cut, 'もう一度').click();
      same('あとから読めて、もう並んでいなければ、「もう一度」の知らせを下げる', [await carded(cut, '走者2'), await until(() => did(cut), through(1)), await until(() => fails(cut), [])], ['走者2', through(1), []]);
      await lose(2);
      await button(cut, '許可する').click();
      same('言われたとおり、もう1度押しても、次の人には当たらない', [await carded(cut, '走者3'), await until(() => did(cut), through(2)), await until(() => fails(cut), []), cut.desk.applications.length], ['走者3', through(2), [], 2]);
      await calm(cut);
      cut.desk.early['applications/grant'] = null;
      await button(cut, '許可する').click();
      await told(cut, '走者3を許可できたか、分かりません。');
      same('一覧にまだ並んでいれば、届いていない', [await card(cut), cut.desk.applications.length], ['走者3', 2]);
      await button(cut, '走者4を開く').click();
      same('ほかの人を開いたら、「もう一度」の知らせを下げる', [await carded(cut, '走者4'), await until(() => fails(cut), [])], ['走者4', []]);
      cut.desk.applications.shift(); // 走者3 は、ほかの所で済んだ
      await askAgain(cut);
      await until(() => rest(cut), []);
      same('届いていなかった分は、あとで消えても、届いたと言わない', await did(cut), through(2));
      quiet(page, '申請');
      quiet(more, '続き');
      quiet(cut, '電波');
    },

    async '管理：答えを待つあいだに、替わる'(browser) {
      const through = `済ませた1件：走者1（${someone(1).discordId}）の申請は、もうありません。許可が届いたか、ほかの端末で済んでいます`;
      const sent = (page) => page.desk.said.filter(([name]) => name === 'applications/grant').map(([, body]) => body.accountId);
      /** 許可の答えを止めて、押す。answer：放したときの答え（既定は、失敗）。返すもの：放す関数。 */
      const press = async (page, answer = json(500, { error: 'failed' })) => {
        const before = sent(page).length;
        const letGo = keep(page.desk, 'applications/grant');
        page.desk.early['applications/grant'] = answer;
        await button(page, '許可する').click();
        await until(() => sent(page).length, before + 1);
        return letGo;
      };
      /** 「許可する」は：[押しても受けない, 待っていると見せている]。 */
      const look = (page) => button(page, '許可する').evaluate((el) => [el.getAttribute('aria-disabled') === 'true', getComputedStyle(el).cursor === 'progress']);
      const FREE = [false, false];
      const start = async () => {
        const page = await enter(browser, '/admin/queue', { desk: new Desk({ applications: trio() }) });
        await pass(page);
        await carded(page, '走者1');
        return page;
      };

      // 下の一覧から、ほかの人を開こうとする。
      const page = await start();
      const other = button(page, '走者2を開く');
      const go = await press(page);
      await other.click({ force: true });
      await calm(page);
      same('答えを待つあいだは、ほかの人を開かない', [await card(page), await other.getAttribute('aria-disabled'), await look(page)], ['走者1', 'true', [true, true]]);
      go();
      await told(page, '走者1を許可できたか、分かりません。答えが来ませんでした。もう一度、押してください。');
      await until(() => look(page), FREE);
      await button(page, '許可する').click();
      same('「もう一度」は、開いている人のこと', [await carded(page, '走者2'), sent(page)], ['走者2', ['p1', 'p1']]);
      await calm(page);
      await button(page, '走者3を開く').click();
      same('答えが来たら、また開ける', await carded(page, '走者3'), '走者3');

      // ほかの端末で済んで、読み直して、先に次の人が開く。
      const moved = await start();
      const never = await ever(moved);
      const later = await press(moved);
      moved.desk.applications.shift();
      await askAgain(moved);
      same('待つあいだに、次の人に替わっても、その人のボタンは、待っていると見せない。押しても受けない', [await carded(moved, '走者2'), await until(() => look(moved), [true, false])], ['走者2', [true, false]]);
      later();
      same('もう並んでいなければ、済ませた所に言う', [await until(() => did(moved), through), await never(), await until(() => look(moved), FREE), sent(moved)], [through, [], FREE, ['p1']]);

      // そのうえ、読み直しも届かない。
      const lost = await start();
      const nothing = await ever(lost);
      const last = await press(lost, null);
      lost.desk.applications.shift();
      await askAgain(lost);
      await carded(lost, '走者2');
      lost.desk.early.applications = null;
      last();
      await lost.getByText('入室の申請を、読めませんでした。', { exact: false }).waitFor();
      await until(() => look(lost), FREE);
      same('読み直せなくても、前の人の「もう一度」を、次の人の上に出さない', [await card(lost), await nothing()], ['走者2', []]);
      await button(lost, 'もう一度').click();
      same('読めたら、済ませた所に言う', await until(() => did(lost), through), through);

      // 読み直して、並びの順が替わった。
      const turned = await start();
      turned.desk.applications = [someone(2), someone(3), someone(1, { appliedAt: NOW - MINUTE }), someone(4, { appliedAt: NOW })];
      await askAgain(turned);
      same('開いている1件は、並びの順が替わっても、替わらない', [await until(() => rest(turned), ['走者2', '走者3', '走者4']), await card(turned)], [['走者2', '走者3', '走者4'], '走者1']);

      // 画面を出る。出ている知らせは、そのときに下げる。出たあとに分かった分は、出た先で言い、戻ったときに下げる。
      const away = await start();
      const leave = async (page) => {
        await brand(page).click();
        await page.getByRole('heading', { level: 1 }).filter({ hasNotText: '確認待ち' }).first().waitFor();
      };
      (await press(away))();
      await told(away, '走者1を許可できたか、分かりません。');
      await leave(away);
      same('画面を出たら、「もう一度」の知らせを下げる', await until(() => fails(away), []), []);
      await away.goBack();
      await pass(away); // 出たので、確かめは、消えている
      await carded(away, '走者1');
      await calm(away);
      const back = await press(away);
      await leave(away);
      back();
      await told(away, '走者1を許可できたか、分かりません。');
      away.desk.applications = []; // そのあいだに、ほかの端末で、みんな済んだ
      await away.goBack();
      await pass(away);
      await away.getByText('確認待ちは、ありません', { exact: true }).waitFor();
      same('戻ったら、だれも並んでいなくても、「もう一度」の知らせを下げる', await until(() => fails(away), []), []);
      const returned = await start();
      const slow = await press(returned);
      await leave(returned);
      await returned.goBack();
      await pass(returned);
      await carded(returned, '走者1');
      await calm(returned);
      await button(returned, '走者2を開く').click();
      await carded(returned, '走者2');
      const unsaid = await ever(returned);
      const asked = returned.desk.count('applications');
      slow();
      await until(() => returned.desk.count('applications') > asked, true);
      await calm(returned);
      same('戻って、ほかの人を開いたあとに、前の人の答えが来なくても、「もう一度」と言わない', [await card(returned), await unsaid()], ['走者2', []]);
      for (const one of [page, moved, lost, turned, away, returned]) quiet(one, '待つあいだ');
    },

    async '管理：先に声をかけた人の控え'(browser) {
      const ids = ['111111111111111111', '222222222222222222', '333333333333333333'];
      const desk = new Desk({ invitations: ids.map((discordId, i) => ({ discordId, invitedAt: NOW - i * DAY })) });
      const page = await enter(browser, '/admin/queue', { desk });
      await pass(page);
      same('開くまで、読まない', desk.count('invitations'), 0);
      await page.getByText('先に声をかけた人の控え').click();
      const rows = () => words(page.locator('body'), 'ul[aria-label="控え"] li > span:first-child > span');
      same('控えの全部', await until(rows, ids), ids);
      const input = field(page, 'Discord の番号');
      await input.fill('名前');
      await input.press('Enter');
      same('番号でなければ、送らない', [await page.getByText('Discord の番号は、15〜20桁の数字です。').count(), desk.count('invitations/add')], [1, 0]);
      await input.fill(' ４４４４４４４４４４４４４４４４４４ ');
      await input.press('Enter');
      same('全角の数字も、番号として足す', [await until(async () => (await rows()).at(-1), '4'.repeat(18)), desk.said.at(-1), await until(() => input.inputValue(), '')], ['4'.repeat(18), ['invitations/add', { discordId: '4'.repeat(18) }], '']);
      await input.fill(ids[0]);
      await button(page, '足す').click();
      await told(page, 'もう、控えにあります');
      same('もうある番号は、増やさない', (await rows()).length, 4);
      await calm(page); // 誤りの文が消えて、並びが上がったばかり
      await button(page, `番号 ${ids[0]} を控えから消す`).dblclick();
      await until(async () => (await rows()).length, 3);
      await calm(page);
      same('続けて2度押しても、消えるのは1つ。焦点は、近くの操作へ', [await rows(), await page.evaluate(() => document.activeElement?.closest('[data-invited]') !== null)], [[ids[1], ids[2], '4'.repeat(18)], true]);
      desk.early['invitations/remove'] = null;
      const reread = keep(desk, 'invitations');
      await button(page, `番号 ${ids[1]} を控えから消す`).click();
      await told(page, '控えから消すことができたか、分かりません');
      same('できなければ、残る。「もう一度」と言ったら、読み直しの答えを待たずに、押せる', [await until(() => button(page, `番号 ${ids[1]} を控えから消す`).getAttribute('aria-disabled'), null), (await rows()).length], [null, 3]);
      reread();

      // できなかったあとの読み直しで、上の行が消えている（サーバーでは、消せていた）。
      await calm(page);
      const count = desk.count('invitations/remove');
      const last = `番号 ${'4'.repeat(18)} を控えから消す`;
      await page.setViewportSize({ width: 1280, height: 1600 });
      const hit = await slip(button(page, `番号 ${ids[2]} を控えから消す`));
      desk.early['invitations/remove'] = json(429, {}, { 'retry-after': '20' });
      desk.invitations.shift();
      await button(page, `番号 ${ids[1]} を控えから消す`).press('Enter');
      same('消そうとした所に、次の番号の「消す」が来た', await hit(), last);
      await calm(page);
      same('ずれた直後は、消さない', [desk.count('invitations/remove') - count, await rows()], [1, [ids[2], '4'.repeat(18)]]);
      await button(page, last).click();
      same('間を置けば、消せる', await until(rows, [ids[2]]), [ids[2]]);
      quiet(page, '控え');
    },

    async '管理：替わったすぐあとの、2度め'(browser) {
      const ids = [1, 2, 3].map((n) => String(n).repeat(18));
      const desk = new Desk({ applications: trio(), invitations: ids.map((discordId) => ({ discordId, invitedAt: NOW - DAY })) });
      const page = await enter(browser, '/admin/queue', { desk });
      await pass(page);
      await carded(page, '走者1');
      await twice(button(page, '許可する'), '[data-open][aria-label="走者2"]', '許可する');
      await calm(page);
      same('次の人には、当たらない', [desk.count('applications/grant'), await card(page)], [1, '走者2']);
      await button(page, '許可する').click();
      same('間を置けば、効く', await carded(page, '走者3'), '走者3');

      await page.getByText('先に声をかけた人の控え').click();
      const off = (id) => `番号 ${id} を控えから消す`;
      await twice(button(page, off(ids[0])), `[data-invited] ul:not(:has([aria-label="${off(ids[0])}"]))`, off(ids[1]));
      await calm(page);
      same('上がってきた次の行には、当たらない', [desk.count('invitations/remove'), await button(page, off(ids[1])).count()], [1, 1]);

      await button(page, '緊急停止').click();
      await twice(button(dialog(page, '緊急停止'), 'サイト全体を止める'), '[role=dialog]', '止める');
      await calm(page);
      same('開いた確かめの「止める」には、当たらない', [desk.count('site/stop'), await dialog(page, 'サイト全体を止めますか').count()], [0, 1]);
      quiet(page, '2度め');
    },

    async '管理：緊急停止'(browser) {
      const desk = new Desk({ halt: { all: false, site: false, later: false, features: ['sync'], readable: true }, stops: [{ name: 'sync', stoppedAt: NOW - DAY }] });
      const page = await enter(browser, '/admin/queue', { desk });
      await pass(page);
      const full = dialog(page, '緊急停止');
      const row = (name) => full.locator('li').filter({ has: page.locator('p > span:first-child', { hasText: new RegExp(`^${name}$`) }) });
      const mark = async (name) => (await row(name).locator('p > span:nth-child(2)').textContent()).replace(/^(\d+月\d+日 )?\d+:\d\d/, '時刻');
      const ALL = ['site', 'shown-records', 'records', 'own-records', 'sync', 'withdrawal', 'pictures', 'map', 'catalog'];
      const head = () => page.locator('header').first().textContent();
      const now = (box = full) => box.getByRole('status').first().textContent();
      const [READING, NONE] = ['いま止めている物を、読んでいます。', 'いま止めている物は、ありません。'];
      const read = keep(desk, 'site');
      await button(page, '緊急停止').click();
      await full.waitFor();
      same('読み終わるまでは、読んでいると言う。止めるのは、待たずに押せる', [await now(), await button(full, 'サイト全体を止める').getAttribute('aria-disabled')], [READING, null]);
      read();
      same('読み終わると、いま止めている物を、いちばん上に言う', await until(now, 'いま止めている物：端末の同期'), 'いま止めている物：端末の同期');
      same('いまの様子：ボタンの分・設定の分', [await until(() => mark('端末の同期'), '時刻 から停止中'), await full.getByRole('heading', { name: '設定（HALT）で止めている物' }).count(), (await head()).includes('1つ停止中')], ['時刻 から停止中', 1, true]);
      await full.getByText('ボタンで止められないとき').click();
      same('設定での止め方：いま入っている物を、消さずに並べた値を出す', await words(full, 'dd code'), ALL.map((name) => (name === 'sync' ? 'sync' : `sync ${name}`)));
      same('効いたかの見方：site の字は、止まっていなくても出るので、true かで見る', await full.locator('ol li').nth(2).textContent(), 'このサイトの /api/health を開いて、halt の中を見る。サイト全体は site が true なら、ほかは features にその名前があれば、止まっている。readable が false なら、値の書きまちがいで、全部が止まっている。');
      const sure = dialog(page, 'サイト全体を止めますか');
      await button(full, 'サイト全体を止める').dblclick();
      await sure.waitFor();
      await calm(page);
      same('続けて2度押しても、確かめるだけ', [await sure.count(), desk.count('site/stop')], [1, 0]);
      const let_go = keep(desk, 'site/stop');
      await button(sure, '止める').click();
      await until(() => desk.count('site/stop'), 1);
      await page.waitForTimeout(300);
      same('答えが来るまで、止まったと言わない', [await sure.count(), await row('サイト全体').getByText('停止中').count(), await page.locator('[data-notice]').filter({ hasText: '止めました' }).count()], [1, 0, 0]);
      let_go();
      await told(page, '「サイト全体」を止めました。次の操作から、効きます');
      await sure.waitFor({ state: 'detached' });
      same('答えのあとで、止まったと出る。頭にも', [await mark('サイト全体'), await until(async () => (await head()).includes('サイト停止中'), true), desk.said.at(-1)], ['時刻 から停止中', true, ['site/stop', { name: 'site' }]]);
      same('管理者の画面は、覆われない', await page.locator('[data-cover]').count(), 0);

      // 戻す。
      await calm(page);
      await button(full, 'サイト全体を戻す').click();
      const back = dialog(page, 'サイト全体を戻しますか');
      await back.waitFor();
      same('戻す前に、いつ止めたかと、見る所を出す', [await back.getByText('止めた時刻').count(), await back.locator('li').count()], [1, 3]);
      await calm(page);
      desk.stops = desk.stops.filter(({ name }) => name !== 'site'); // ほかの端末で、もう戻した
      desk.changed();
      await button(back, '戻す').click();
      await told(page, '「サイト全体」は、もう戻してありました');
      await back.waitFor({ state: 'detached' });
      await calm(page);
      await button(full, '端末の同期を戻す').click();
      const sync = dialog(page, '端末の同期を戻しますか');
      await sync.getByText('設定の HALT でも止めています。ボタンで戻しても、止まったままです。').waitFor();
      await calm(page);
      await button(sync, '戻す').click();
      await told(page, '「端末の同期」を戻しました。設定の HALT でも止めているので、まだ止まったままです');
      same('設定で止めている物は、戻しても、止まったまま', await until(() => mark('端末の同期'), '設定（HALT）で停止中'), '設定（HALT）で停止中');

      // 前の版で止めた物の名前が、いまの版に無い：サーバーは、サイト全体を止める。ほかの端末で止めた分も、画面に戻ったときに、読み直す。
      desk.stops = [{ name: 'gone', stoppedAt: NOW - DAY }, { name: 'map', stoppedAt: NOW - DAY }];
      desk.changed();
      await askAgain(page);
      await until(async () => (await head()).includes('サイト停止中'), true);
      const GONE = 'いまの版に無いもの（gone）';
      same('いまの版に無い名前のために、サイト全体が止まっていると分かる', [await until(() => mark('サイト全体'), 'すぐ下の名前で停止中'), await words(full, 'li p > span:first-child').then((names) => names.slice(0, 2)), await mark(GONE), await row(GONE).getByText('この名前が残っているあいだは、サイト全体が止まったままです。').count()], ['すぐ下の名前で停止中', ['サイト全体', GONE], '時刻 から停止中', 1]);
      const resume = async (name, then) => {
        const box = dialog(page, `${name}を戻しますか`);
        await calm(page);
        await button(full, `${name}を戻す`).click();
        await box.waitFor();
        await calm(page);
        await button(box, '戻す').click();
        await told(page, `「${name}」を戻しました。${then}`);
        await box.waitFor({ state: 'detached' });
      };
      await resume('地図', 'サイト全体は、まだ止まったままです');
      await resume(GONE, '開いたままの画面は、5分以内に戻ります');
      same('戻すと、サイト全体も動き出す', [await until(() => desk.stops, []), await until(() => row('サイト全体').getByText('停止中').count(), 0), await until(async () => (await head()).includes('1つ停止中'), true)], [[], 0, true]);

      // できなかった。
      const map = dialog(page, '地図を止めますか');
      const fail = async (what, reply, want, site) => {
        await calm(page);
        desk.early['site/stop'] = reply;
        if (site !== undefined) desk.early.site = site;
        await button(map, '止める').click();
        same(what, [await until(async () => (await map.getByRole('alert').textContent()).startsWith(want), true), await words(map, 'li:nth-child(2) code'), await map.locator('ol li').nth(2).getByText('features に map があれば、止まっている。', { exact: false }).count()], [true, ['HALT', 'sync map'], 1]);
        await until(() => button(map, '止める').getAttribute('aria-disabled'), null);
      };
      await button(full, '地図を止める').click();
      await map.waitFor();
      await fail('混んでいる：ほかの止め方を、その場に出す', json(429, {}, { 'retry-after': '20' }), '止まったと、確かめられませんでした。混んでいます。');
      await fail('サーバーの失敗', json(500, { error: 'failed' }), '止まったと、確かめられませんでした。答えが来ませんでした。');
      await fail('1日の枠が尽きている', json(429, {}, { 'retry-after': '20000' }), '止まったと、確かめられませんでした。1日の枠が尽きています。', null);
      await calm(page);
      desk.early['site/stop'] = null;
      desk.stops.push({ name: 'map', stoppedAt: desk.now() }); // サーバーでは、止まっていた
      await button(map, '止める').click();
      await told(page, '「地図」を止めました');
      await map.waitFor({ state: 'detached' });
      same('答えだけが来なければ、今を読んで決める', await mark('地図'), '時刻 から停止中');
      await resume('地図', '開いたままの画面は、10分以内に戻ります');
      // 戻す窓を出したまま、ほかの端末で戻して、画面に戻った。
      desk.stops.push({ name: 'map', stoppedAt: desk.now() });
      desk.changed();
      await askAgain(page);
      await button(full, '地図を戻す').waitFor();
      await calm(page);
      await button(full, '地図を戻す').click();
      const gone = dialog(page, '地図を戻しますか');
      await gone.waitFor();
      desk.stops = desk.stops.filter(({ name }) => name !== 'map');
      desk.changed();
      await askAgain(page);
      const since = async () => (await words(gone, 'dd'))[1];
      same('戻す窓を出したまま戻ると、もう止まっていないと分かる', await until(since, 'いまは、止まっていません'), 'いまは、止まっていません');
      await button(gone, 'やめる').click();
      await gone.waitFor({ state: 'detached' });

      // 答えも、読み直しも、なかなか来ない：待つあいだに、ほかの止め方を出す。
      await calm(page);
      await button(full, '地図を止める').click();
      await map.waitFor();
      await calm(page);
      desk.early['site/stop'] = null;
      const come = keep(desk, 'site');
      await button(map, '止める').click();
      const says = () => map.getByRole('alert').textContent();
      const HURRY = '急ぐときは、Cloudflare の画面でも止められます。';
      const SEEING = `止まったか、まだ分かりません。いまの様子を、見に行っています。${HURRY}`;
      same('読み直すあいだも、分からないと言い、ほかの止め方を出す', [await until(says, SEEING), await words(map, 'li:nth-child(2) code'), await button(map, '止める').getAttribute('aria-disabled')], [SEEING, ['HALT', 'sync map'], 'true']);
      come();
      const NOT_YET = `止まったと、確かめられませんでした。答えが来ませんでした。もう一度、押してください。${HURRY}`;
      same('止まっていなければ、もう1度押せる', [await until(says, NOT_YET), await until(() => button(map, '止める').getAttribute('aria-disabled'), null)], [NOT_YET, null]);
      await button(map, 'やめる').click();
      await map.waitFor({ state: 'detached' });

      // 戻したかもしれないのに、答えも、読み直しも来ない：止まったままだと、言い切らない。
      desk.stops = [{ name: 'map', stoppedAt: desk.now() }];
      await askAgain(page);
      await button(full, '地図を戻す').waitFor();
      await calm(page);
      await button(full, '地図を戻す').click();
      await gone.waitFor();
      await calm(page);
      Object.assign(desk.early, { 'site/resume': null, site: [null, null] });
      await button(gone, '戻す').click();
      await until(() => button(gone, '戻す').getAttribute('aria-disabled'), null);
      await button(gone, 'やめる').click();
      await gone.waitFor({ state: 'detached' });
      same('分からないあいだは、そう言う', [await now(full), await mark('地図')], ['いま止めている物は、分かりません。', '前に読んだときは、停止中']);
      desk.stops = [];
      await button(full, 'もう一度').click();
      same('読めたら、今に戻る', [await until(() => now(full), 'いま止めている物：端末の同期'), await row('地図').getByText('停止中').count()], ['いま止めている物：端末の同期', 0]);
      quiet(page, '緊急停止');
      const none = await enter(browser, '/admin/queue');
      await pass(none);
      await button(none, '緊急停止').click();
      same('何も止めていなければ、そう言う', await until(() => now(dialog(none, '緊急停止')), NONE), NONE);
      quiet(none, '何も止めていない');

      // 確かめの通らない端末。
      const lost = await enter(browser, '/admin/queue', { device: 'NotAllowedError' });
      await button(lost, PRESS).click();
      await until(() => why(lost), 'パスキーの確かめが、終わりませんでした。もう一度、押してください。');
      await lost.keyboard.press('Escape');
      await dialog(lost, CHECK).waitFor({ state: 'detached' });
      await button(lost, '緊急停止').click();
      const board = dialog(lost, '緊急停止');
      await board.getByText('Workers & Pages', { exact: false }).waitFor();
      same('確かめが通らなくても、設定での止め方が、はじめから開いている', [await words(board, 'dd code'), await board.getByRole('button', { name: /を止める$/ }).count(), await until(() => now(board), 'いま止めている物は、分かりません。')], [ALL, 9, 'いま止めている物は、分かりません。']);
      await calm(lost);
      await button(board, 'ゲームの画像を止める').click();
      const pictures = dialog(lost, 'ゲームの画像を止めますか');
      await pictures.waitFor();
      await calm(lost);
      await button(pictures, '止める').click();
      await dialog(lost, CHECK).getByText('いま押した操作は、まだしていません', { exact: false }).waitFor();
      await device(lost, 'ok');
      await pass(lost);
      same('確かめのあと、もう1度押すまで、止めない', [lost.desk.stops.length, await pictures.count()], [0, 1]);
      await button(pictures, '止める').click();
      same('押すと、止まる', await until(() => lost.desk.stops.map(({ name }) => name), ['pictures']), ['pictures']);
      quiet(lost, '通らない端末');
    },

    async '管理：確かめの窓は、いちばん上'(browser) {
      const desk = new Desk({ applications: trio() });
      const page = await enter(browser, '/', { desk, session: WHO({ admin: true, admitted: false }) });
      await link(page, '管理者の画面へ').click(); // 戻る先が、サイトの中にある
      await pass(page);
      await carded(page, '走者1'); // 切れる前に送った分の答えが、切れたあとに届くと、確かめの窓が、もう1度出る
      const [check, full, sure] = [CHECK, '緊急停止', '地図を止めますか'].map((name) => dialog(page, name));
      /** 焦点のある入れ物の題。 */
      const holder = () => page.evaluate(() => { const by = document.activeElement?.closest('[role=dialog]')?.getAttribute('aria-labelledby'); return by ? document.getElementById(by).textContent : null; });
      const closed = (box) => box.waitFor({ state: 'detached' });
      const boxes = () => page.locator('[role=dialog]').count(); // 下の入れ物は、名前では見つからない（読み上げから隠す）
      // 緊急停止を開いたときの読み取りで、切れている。
      desk.until = 0;
      await button(page, '緊急停止').click();
      await check.waitFor();
      same('緊急停止の上に出る。キーの操作も、確かめの窓へ', await until(holder, CHECK), CHECK);
      await page.keyboard.press('Escape');
      await closed(check);
      same('Esc で閉じるのは、確かめの窓だけ', [await boxes(), await until(holder, '緊急停止')], [1, '緊急停止']);

      // 止めるかを尋ねる窓の上。
      const stop = button(sure, '止める');
      await calm(page);
      await button(full, '地図を止める').click();
      for (const how of ['Esc', '戻る操作']) {
        await sure.waitFor();
        await calm(page);
        await stop.press('Enter');
        await check.waitFor();
        same(`${how}：止めるかを尋ねる窓の上でも、キーの操作は、確かめの窓へ`, await until(holder, CHECK), CHECK);
        await (how === 'Esc' ? page.keyboard.press('Escape') : page.goBack());
        await closed(check);
        same(`${how}：閉じるのは、確かめの窓だけ`, [await boxes(), await until(() => focused(page), '止める'), await until(() => new URL(page.url()).pathname, '/admin/queue')], [2, '止める', '/admin/queue']);
      }
      await calm(page);
      await stop.press('Enter');
      await check.waitFor();
      await until(holder, CHECK);
      /** 1つ送る。窓の端では、見えない番人の上を通って、次のこまで、反対の端へ折り返す。こまより速く続けて送ると、折り返す前に、外へ抜ける（人の指では、起きない速さ）。 */
      const tab = async () => {
        await page.keyboard.press(engine() === 'webkit' ? 'Alt+Tab' : 'Tab');
        await page.waitForFunction(() => !document.activeElement?.hasAttribute('data-base-ui-focus-guard'));
      };
      const went = [];
      for (let i = 0; i < 4; i++) { await tab(); went.push(await holder()); }
      same('Tab でも、後ろの窓へ出ない', went, Array(4).fill(CHECK));
      for (let i = 0; i < 4 && (await focused(page)) !== PRESS; i++) await tab();
      const asked = desk.count('site/stop');
      await page.keyboard.press('Enter');
      await closed(check);
      same('確かめると、押していた「止める」へ戻る。かってには、止めない', [await until(() => focused(page), '止める'), desk.count('site/stop') - asked, desk.stops], ['止める', 0, []]);
      await calm(page);
      await page.keyboard.press('Enter');
      await told(page, '「地図」を止めました');
      same('もう1度押すと、止まる', desk.stops.map(({ name }) => name), ['map']);
      quiet(page, '窓の重なり');
    },

    async '管理：全体への知らせ'(browser) {
      const desk = new Desk();
      const page = await enter(browser, '/admin/ops', { desk });
      await pass(page);
      same('運用の画面が出る。頭の印は、ここ', [await until(() => at(page), OPS), await page.getByRole('navigation', { name: '管理者の画面' }).locator('[aria-current]').textContent()], [OPS, '運用']);
      same('上から、効いているもの・知らせ・1日1投稿・履歴', await words(page.locator('main'), 'h2'), ['いま効いているもの', '全体への知らせ', '1日1投稿', '操作の履歴']);
      same('何も効いていなければ、そう言う', await until(() => works(page), ['ありません緊急停止を開く', '出していません', '外してあります']), ['ありません緊急停止を開く', '出していません', '外してあります']);

      // 書く。
      const accident = about(page, '事故の知らせ');
      const box = field(accident, '出す文');
      const sample = () => words(page.locator('body'), '[data-about=accident] [data-sample] p').then((all) => all.slice(0, 1));
      const press = button(accident, '出す');
      const wrong = () => accident.getByRole('alert').textContent();
      same('書くまでは、見本を出さない', await sample(), []);
      for (const [what, typed, want] of [
        ['空', '', '文を書いてください。'],
        ['空白と改行だけ', ' \n　\n ', '文を書いてください。'],
        ['201字', 'あ'.repeat(201), '200字までです。あと 1字、減らしてください。'],
        ['見えない字', '直して\u200bいます', '出せない字が入っています（目に見えない字など）。その字を消してください。'],
      ]) {
        await box.fill(typed);
        await press.click();
        same(`出せない文（${what}）：訳を言って、打った字は、そのまま`, [await wrong(), await box.inputValue(), await page.getByRole('dialog').count()], [want, typed, 0]);
        await box.fill('');
      }
      same('打ち直すと、訳は消える', await wrong(), '');
      const counts = () => accident.getByText('改行は、空白になります。', { exact: false }).textContent().then((hint) => hint.split('。')[0]);
      await box.fill('😀'.repeat(199));
      same('絵文字も、1字と数える', await counts(), 'あと 1字');
      await box.fill('あ'.repeat(203));
      same('多すぎれば、何字か', await counts(), '3字 多すぎます');
      const TIDY = 'ログインできないことがあります。 直しています。';
      await box.fill('  ログインできないことがあります。 \n\n\t直しています。　\n');
      same('改行は空白に、前後の空白は外して、見本に出す。見本の中は、押せない', [await sample(), await page.locator('[data-sample][inert]').count()], [[TIDY], 1]);

      // 出す前に、確かめる。
      await press.dblclick();
      const sure = sureOf(page, '事故の知らせを、出しますか');
      await sure.waitFor();
      await calm(page);
      same('確かめ：だれに・いつ。まだ、送っていない', [await facts(sure), desk.count('site/notice')], [[['出す文', TIDY], ['だれに', 'サイトを開く、全員。ログインしていない人にも'], ['いつ', 'これから開く人には、すぐ。いま開いている人には、画面に戻ったときか、長くて 10分で。']], 0]);
      await button(sure, 'やめる').click();
      await sure.waitFor({ state: 'detached' });
      same('やめると、書いた文は残る', [await box.inputValue(), desk.count('site/notice')], ['  ログインできないことがあります。 \n\n\t直しています。　\n', 0]);
      const shape = (p, of) => p.locator(of).evaluate((el) => el.innerHTML.replace(/\d+月\d+日 \d+:\d\d/g, '時刻'));
      const looks = await shape(page, '[data-sample]');
      await calm(page);
      await press.click();
      await calm(page);
      const drop = keep(desk, 'site/notice');
      await button(sure, '出す').click();
      await until(() => desk.count('site/notice'), 1);
      await page.waitForTimeout(300);
      same('答えが来るまで、出したと言わない', [await sure.count(), await accident.getByText('から出ています', { exact: false }).count(), await page.locator('[data-band]').count()], [1, 0, 0]);
      drop();
      await told(page, '事故の知らせを、出しました');
      await sure.waitFor({ state: 'detached' });
      same('送ったのは、整えた文', desk.said.at(-1), ['site/notice', { kind: 'accident', text: TIDY }]);
      same('この窓の帯も、すぐ替わる。見本と、同じ形', await until(() => shape(page, '[data-band=accident]'), looks), looks);
      same('出したばかりなら、何日たったかは、言わない', await accident.getByText('日たちました', { exact: false }).count(), 0);
      same('効いているもの・履歴にも出る', [(await until(async () => (await works(page))[1].startsWith('事故（'), true)), await until(() => rows(page).then((all) => all[0]?.slice(1)), ['全体への知らせを出した', '事故'])], [true, ['全体への知らせを出した', '事故']]);
      same('焦点は、替わったあとの、同じ知らせの操作に', await until(() => focused(page), '文を替える'), '文を替える');
      const user = await enter(browser, '/', { desk, session: NOBODY, mode: 'open' });
      same('使う人の画面に、見本のとおりに出る', await until(() => shape(user, '[data-band=accident]'), looks), looks);
      await user.context().close();
      desk.changed = () => { page.api.health = healthy({}, desk.notices); };

      // 替える。
      const rewrite = field(accident, '替える文');
      const change = button(accident, 'この文に替える');
      const swap = sureOf(page, '事故の知らせを、替えますか');
      const begin = async (next) => { await calm(page); await button(accident, '文を替える').click(); await rewrite.waitFor(); await rewrite.fill(next); await calm(page); await change.click(); await swap.waitFor(); await calm(page); };
      await calm(page);
      await button(accident, '文を替える').click();
      same('替えるときは、いまの文から。欄に、焦点が移る', [await rewrite.inputValue(), await until(() => rewrite.evaluate((el) => el === document.activeElement), true), await sample()], [TIDY, true, []]);
      await calm(page);
      await change.click();
      same('同じ文は、送らない', [await wrong(), desk.count('site/notice')], ['いま出ている文と、同じです。', 1]);
      await twice(button(accident, 'やめる'), '[data-about=accident]', '消す');
      same('やめると、欄が消える。続けた2度めは、「消す」に当たらない', [await rewrite.count(), await page.getByRole('dialog').count()], [0, 0]);

      // 書いているあいだに、ほかの端末で替わった。
      await begin('2つめの文');
      same('替える前に、いまの文も見せる', (await facts(sureOf(page, '事故の知らせを、替えますか'))).slice(0, 2), [['いまの文', TIDY], ['出す文', '2つめの文']]);
      desk.notices = [{ kind: 'accident', text: 'ほかの端末の文', at: NOW }];
      await button(swap, '替える').click();
      await swap.getByText('書いているあいだに、ほかの端末で替わりました。', { exact: false }).waitFor();
      same('送らずに、いまの文を見せて、もう1度聞く', [(await facts(swap)).slice(0, 2), desk.count('site/notice')], [[['いまの文', 'ほかの端末の文'], ['出す文', '2つめの文']], 1]);
      // 同じ文でも、出した時刻が違えば、見せた物とは、別の知らせ。
      desk.notices = [{ kind: 'accident', text: 'ほかの端末の文', at: NOW + 1 }];
      const asks = desk.count('site');
      await calm(page);
      await button(swap, '替える').click();
      await until(() => desk.count('site'), asks + 1);
      same('ほかの端末で、同じ文のまま出し直していても、送らずに、もう1度聞く', [await until(() => button(swap, '替える').getAttribute('aria-disabled'), null), desk.count('site/notice')], [null, 1]);
      await calm(page);
      await button(swap, '替える').click();
      await told(page, '事故の知らせを、出しました');
      same('もう1度押すと、替わる', [desk.notices.map(({ text: now }) => now), desk.count('site/notice')], [['2つめの文'], 2]);
      await begin('どちらの端末でも書いた文');
      desk.notices = [{ kind: 'accident', text: 'どちらの端末でも書いた文', at: NOW }];
      await button(swap, '替える').click();
      await told(page, '事故の知らせは、もうその文で出ていました');
      await swap.waitFor({ state: 'detached' });
      same('もう、その文で出ていれば、送らない', [await rewrite.count(), desk.count('site/notice')], [0, 2]);

      // できなかった・答えが来ない。
      const fail = async (what, name, reply, want) => {
        desk.early[name] = reply;
        await button(swap, '替える').click();
        same(what, await until(() => swap.getByRole('alert').last().textContent(), want), want);
        await until(() => button(swap, '替える').getAttribute('aria-disabled'), null);
      };
      await begin('3つめの文');
      await fail('読み直せなければ、送らない', 'site', json(429, {}, { 'retry-after': '20' }), 'いまの知らせを読めなかったので、まだ出していません。混んでいます。少し待って、もう一度、押してください。');
      same('送っていない', desk.count('site/notice'), 2);
      await fail('混んでいる', 'site/notice', json(429, {}, { 'retry-after': '20' }), '出せませんでした。混んでいます。少し待って、もう一度、押してください。');
      await fail('答えが来ず、読み直しても、出ていない', 'site/notice', null, '出たと、確かめられませんでした。答えが来ませんでした。もう一度、押してください。');
      const came = keep(desk, 'site/notice');
      desk.early['site/notice'] = null;
      await button(swap, '替える').click();
      await until(() => desk.count('site/notice'), 5);
      desk.notices = [{ kind: 'accident', text: '3つめの文', at: desk.now() }]; // サーバーでは、出ていた
      desk.changed();
      came();
      await told(page, '事故の知らせを、出しました');
      await swap.waitFor({ state: 'detached' });
      same('答えだけが来なければ、読み直して決める', await accident.getByText('3つめの文').count(), 1);

      // 答えが来ず、読み直した時も、まだ出ていない。窓を閉じるころには、出ていた。
      await begin('遅れて出る文');
      await fail('答えが来ない', 'site/notice', null, '出たと、確かめられませんでした。答えが来ませんでした。もう一度、押してください。');
      desk.notices = [{ kind: 'accident', text: '遅れて出る文', at: desk.now() }];
      await button(swap, 'やめる').click();
      same('窓を閉じたときに、もう1度、読み直す', await until(() => accident.getByText('遅れて出る文', { exact: true }).first().count(), 1), 1);
      await swap.waitFor({ state: 'detached' });
      // 読み直しも来ない：出ている・いないを、言い切らない。
      const lose = keep(desk, 'site/notice');
      desk.early['site/notice'] = null;
      await calm(page);
      await button(accident, 'やめる').click();
      await calm(page);
      await button(accident, '消す').click();
      const clear = sureOf(page, '事故の知らせを、消しますか');
      await clear.waitFor();
      await calm(page);
      const sent = desk.count('site/notice');
      await button(clear, '消す').click();
      await until(() => desk.count('site/notice'), sent + 1);
      desk.early.site = [null, null];
      lose();
      await until(() => button(clear, '消す').getAttribute('aria-disabled'), null);
      await button(clear, 'やめる').click();
      same('どちらか分からなければ、そう言う', [await until(() => accident.getByText('から出ていました。いまも出ているかは、分かりません', { exact: false }).count(), 1), (await works(page)).slice(0, 2)], [1, ['分かりません緊急停止を開く', '分かりません']]);
      await clear.waitFor({ state: 'detached' });
      await button(page, 'もう一度').click();
      same('読めたら、今に戻る', await until(() => accident.getByText('から出ています', { exact: false }).count(), 1), 1);
      const before = desk.count('site/notice');
      desk.notices = [{ kind: 'accident', text: '3つめの文', at: desk.now() }];
      await askAgain(page);
      await until(() => accident.getByText('3つめの文').count(), 1);

      // 確かめが切れても、書いた文は残る。
      await begin('4つめの文');
      desk.until = 0;
      await button(swap, '替える').click();
      await dialog(page, CHECK).waitFor();
      await pass(page);
      same('確かめ直しても、書いた文と、確かめの窓は残る。かってには、送らない', [await page.locator('[data-about=accident] textarea').inputValue(), await swap.count(), desk.count('site/notice') - before], ['4つめの文', 1, 0]);
      await calm(page);
      await button(swap, '替える').click();
      await until(() => desk.notices[0].text, '4つめの文');
      await swap.waitFor({ state: 'detached' });

      // 終わる予定。事故のほうは、書きかけのままにしておく。
      await calm(page);
      await button(accident, '文を替える').click();
      await rewrite.waitFor();
      const closing = about(page, '終わる予定の知らせ');
      await field(closing, '出す文').fill('2027年3月に、サイトを終えます。'.repeat(3));
      const end = sureOf(page, '終わる予定の知らせを、出しますか');
      await button(closing, '出す').click();
      await end.waitFor();
      await calm(page);
      const shown = await shape(page, '[data-sample]');
      same('ほかに出る物も言う', (await facts(end)).at(-1), ['ほかに', 'アカウントの画面と入口に、自分のデータを1つのファイルで受け取る所も、出ます。']);
      await button(end, '出す').click();
      await end.waitFor({ state: 'detached' });
      await told(page, '終わる予定の知らせを、出しました');
      same('片方を出しても、もう片方の書きかけは、残る', [await rewrite.count(), await field(closing, '出す文').count()], [1, 0]);
      await calm(page);
      await button(accident, 'やめる').click();
      // 2つめの帯は、狭い画面では、まとめた行の中。広い画面では、並ぶ。
      same('終わる予定の帯も、見本のとおり', await until(() => shape(page, '[data-band=closing]'), shown), shown);
      await calm(page);
      await button(closing, '消す').click();
      const erase = sureOf(page, '終わる予定の知らせを、消しますか');
      await erase.waitFor();
      await calm(page);
      same('消すときも、確かめる', [(await facts(erase)).map(([name]) => name), (await facts(erase)).at(-1)[1]], [['いまの文', 'だれに', 'いつ', 'ほかに'], 'アカウントの画面と入口から、自分のデータを1つのファイルで受け取る所も、消えます。']);
      await button(erase, '消す').click();
      await told(page, '終わる予定の知らせを、消しました');
      same('帯も消える', await until(() => page.locator('[data-band=closing]').count(), 0), 0);
      same('焦点は、替わったあとの、同じ知らせの操作に（消したあと）', await until(() => focused(page), '出す'), '出す');

      // 書きかけのまま、移る。
      await field(closing, '出す文').fill('書きかけ');
      await link(page, '確認待ち').click();
      await dialog(page, '入力の途中です').waitFor();
      await button(page, '入力を続ける').click();
      same('書きかけがあれば、離れる前に尋ねる', [await page.evaluate(() => location.pathname), await field(closing, '出す文').inputValue()], ['/admin/ops', '書きかけ']);
      same('端末には、残さない', await page.evaluate(() => [JSON.stringify([Object.entries(localStorage), Object.entries(sessionStorage), history.state]), document.title].some((kept) => kept.includes('書きかけ'))), false);
      quiet(page, '知らせ');

      // 読めないときは、出せない。出したままの、事故の知らせ。
      const old = await enter(browser, '/admin/ops', { desk: new Desk({ until: Date.now() + 30 * MINUTE, notices: [{ kind: 'closing', text: '終わります。', at: NOW - 40 * DAY }, { kind: 'accident', text: '事故です。', at: NOW - 3 * DAY - MINUTE }], early: { site: json(500, { error: 'failed' }) } }) });
      await old.getByText('いまの知らせを読めるまで、出せません。').waitFor();
      same('読めないときに、「無い」と言わない', (await works(old)).slice(0, 2), ['分かりません緊急停止を開く', '分かりません']);
      await button(old, 'もう一度').click();
      await until(() => button(old, 'もう一度').count(), 0);
      same('読めて、口が消えても、焦点は、どこかにある', await until(() => old.evaluate(() => document.activeElement !== document.body), true));
      same('1日を過ぎた事故の知らせは、何日たったかを言う。終わる予定には、言わない', [await until(async () => (await words(old.locator('main'), '[data-about] p')).filter((line) => line.includes('日たちました')), ['出してから、3日たちました。もう済んでいたら、消してください。'])], [['出してから、3日たちました。もう済んでいたら、消してください。']]);
      // 書き始めて、まだ打たないうちに、ほかの端末で替わった：見本が出る。
      await calm(old);
      await button(about(old, '事故の知らせ'), '文を替える').click();
      await field(old, '替える文').waitFor();
      old.desk.notices[1].text = 'ほかの端末の文';
      await askAgain(old);
      const drawn = () => words(old.locator('main'), '[data-about=accident] [data-sample]').then((all) => all.join());
      const never = await old.evaluate(() => { // 時刻を入れ忘れたときの字
        const time = new Date(0);
        return `${time.getMonth() + 1}月${time.getDate()}日 ${time.getHours()}:`;
      });
      same('見本に、時刻が入る', [await until(async () => (await drawn()).includes('事故です。'), true), (await drawn()).includes(never)], [true, false]);
      await old.context().close();
    },

    async '管理：1日1投稿'(browser) {
      const desk = new Desk({ since: NOW - 2 * DAY });
      const page = await enter(browser, '/admin/queue', { desk });
      await pass(page);
      const sign = page.locator('header').first().getByRole('link', { name: /^1日1投稿：/ });
      const ON = /^1日1投稿：\d+月\d+日 \d+:\d\d から$/;
      same('効いていれば、どの管理の画面でも、頭に出る', await until(async () => (await sign.count()) === 1 && ON.test(await sign.innerText()), true));
      await sign.click();
      same('押すと、運用の画面へ', await until(() => at(page), OPS), OPS);
      const part = page.getByRole('region', { name: '1日1投稿', exact: true });
      same('頭で読んだ答えを使う', [(await works(page))[2].startsWith('効いています（'), desk.count('records/daily')], [true, 2]); // 確かめの前に1度、通ってから1度
      const off = keep(desk, 'records/daily');
      const pressed = twice(button(part, '外す'), '[aria-labelledby=ops-daily]', '効かせる');
      await until(() => desk.count('records/daily'), 3);
      await page.waitForTimeout(300);
      same('答えが来るまで、外したと言わない', [await sign.count(), await button(part, '外す').count()], [1, 1]);
      off();
      await pressed;
      await told(page, '1日1投稿を、外しました');
      same('外すときは、確かめない。続けた2度めは、「効かせる」に当たらない', [desk.since, await page.getByRole('dialog').count(), await until(() => sign.count(), 0), (await works(page))[2]], [null, 0, 0, '外してあります']);
      same('履歴にも出る', await until(() => rows(page).then((all) => all[0]?.[1]), '1日1投稿を外した'), '1日1投稿を外した');

      const sure = sureOf(page, '1日1投稿を効かせますか');
      const begin = async () => { await calm(page); await button(part, '効かせる').click(); await sure.waitFor(); await calm(page); };
      await begin();
      same('効かせるときは、どうなるかを言う', [(await facts(sure)).map(([name]) => name), desk.since], [['だれに', 'どうなる', 'いつから', 'いつまで'], null]);
      desk.early['records/daily'] = json(429, {}, { 'retry-after': '20' });
      await button(sure, '効かせる').click();
      const BUSY = '効かせられませんでした。混んでいます。少し待って、もう一度、押してください。';
      same('できなかったら、窓の中で言う', await until(() => sure.getByRole('alert').textContent(), BUSY), BUSY);
      await until(() => button(sure, '効かせる').getAttribute('aria-disabled'), null);
      desk.since = desk.now(); // 待ちきれなかった操作が、あとから効いた
      await button(sure, 'やめる').click();
      await sure.waitFor({ state: 'detached' });
      same('できなかったあと、窓を閉じたら、読み直す', await until(async () => (await works(page))[2].startsWith('効いています（'), true));
      desk.since = null;
      await askAgain(page);
      await until(async () => (await works(page))[2], '外してあります');
      await begin();
      same('開き直すと、前の訳は、残っていない', await sure.getByRole('alert').textContent(), '');
      desk.early['records/daily'] = [null, null];
      await button(sure, '効かせる').click();
      await sure.getByRole('alert').getByText('効いたと、確かめられませんでした。', { exact: false }).waitFor();
      same('答えも読み直しも来なければ、窓の後ろの頭でも、分からないと言う', await until(async () => (await page.locator('header').first().innerText()).includes('1日1投稿：分かりません'), true));
      await until(() => button(sure, '効かせる').getAttribute('aria-disabled'), null);
      await button(sure, '効かせる').click();
      await told(page, '1日1投稿を、効かせました。次の申請から、数えます');
      same('次の操作が通ったら、「分からない」を下げる', await until(async () => ON.test(await sign.innerText()), true));
      await calm(page);
      await button(part, '外す').click();
      await told(page, '1日1投稿を、外しました');
      await begin();
      desk.early['records/daily'] = null;
      desk.since = desk.now(); // サーバーでは、効いていた
      await button(sure, '効かせる').click();
      await told(page, '1日1投稿を、効かせました。次の申請から、数えます');
      same('答えだけが来なければ、読み直して決める。頭にも出る', ON.test(await sign.innerText()));
      await calm(page);
      desk.early['records/daily'] = null;
      await button(part, '外す').click();
      await told(page, '外すことができたか、分かりません。答えが来ませんでした。もう一度、押してください。');
      same('外せていなければ、効いたままと出す', [desk.since !== null, (await works(page))[2].startsWith('効いています（')], [true, true]);

      // 外れたのに、答えも、読み直しも来ない：効いていると、言い切らない。
      await calm(page);
      desk.early['records/daily'] = [null, null];
      const was = desk.since;
      await button(part, '外す').click();
      const DARK = '1日1投稿：分かりません';
      same('どちらか分からなければ、頭でも、画面でも、そう言う', [await until(() => sign.innerText(), DARK), (await works(page))[2], await words(part, 'button')], [DARK, '分かりません', ['もう一度']]);
      await twice(button(part, 'もう一度'), '[aria-labelledby=ops-daily]', '外す');
      await calm(page);
      same('読めたら、今に戻る。続けた2度めは、「外す」に当たらない', [desk.since, ON.test(await sign.innerText())], [was, true]);
      // 画面に戻ったときに、読み直せない：前に読めた分を出したまま、読めなかったと言う。
      desk.early['records/daily'] = null;
      await askAgain(page);
      await part.getByText('1日1投稿の今を、読めませんでした。', { exact: false }).waitFor();
      same('前に読めた分も、残る', await button(part, '外す').count(), 1);

      // ほかの端末で外した。
      desk.since = null;
      await askAgain(page);
      same('画面に戻ると、頭の印も消える', await until(() => sign.count(), 0), 0);
      // 緊急停止は、ここからも開く。閉じると、読み直す。
      await button(page, '緊急停止を開く').click();
      const full = dialog(page, '緊急停止');
      await full.waitFor();
      desk.stops = [{ name: 'map', stoppedAt: desk.now() }];
      await page.keyboard.press('Escape');
      await full.waitFor({ state: 'detached' });
      same('緊急停止の面を閉じたら、止めている物を読み直す', await until(async () => (await works(page))[0], '地図緊急停止を開く'), '地図緊急停止を開く');
      quiet(page, '1日1投稿');
      const blind = await enter(browser, '/admin/ops', { desk: new Desk({ until: Date.now() + 30 * MINUTE, early: { 'records/daily': json(500, { error: 'failed' }) } }) });
      same('読めなければ、頭でも、分からないと言う', await until(() => blind.locator('header').first().getByRole('link', { name: /^1日1投稿：/ }).innerText(), '1日1投稿：分かりません'), '1日1投稿：分かりません');
      await blind.context().close();
    },

    async '管理：操作の履歴'(browser) {
      const filled = (count, more = {}) => { const desk = new Desk({ until: Date.now() + 30 * MINUTE, ...more }); for (let i = 0; i < count; i++) desk.write('catalog-decline', { subject: `weapon:${i + 1}`, at: NOW - (count - i) * 10 * MINUTE }); return desk; };
      const open = async (desk) => { const page = await enter(browser, '/admin/ops', { desk }); await allRead(page); return page; };
      const told_ = (page) => page.locator('[data-history] [role=status]').textContent();
      const ids = (page) => rows(page).then((all) => all.map((row) => Number(row.at(-1).split(' ').at(-1))));
      const older = (page) => button(page, 'もっと古い分を読む');
      const down = (from, count) => Array.from({ length: count }, (_, i) => from - i);

      const none = await open(filled(0));
      same('0件', await none.locator('[data-history]').textContent(), 'まだ、何もありません');
      await none.context().close();
      const exact = await open(filled(200));
      same('200件ちょうど：続きの口は、出さない', [(await rows(exact)).length, await told_(exact), await older(exact).count()], [200, 'これで全部です（200件）', 0]);
      await exact.context().close();

      const desk = filled(201);
      const page = await open(desk);
      same('201件：200件まで出して、続きの口を出す', [await ids(page), await told_(page), await older(page).count()], [down(201, 200), '新しいほうから 200件を出しています', 1]);
      desk.early.log = json(429, {}, { 'retry-after': '20' });
      await older(page).click();
      await page.getByText('続きを、読めませんでした。混んでいます。少し待って、もう一度、押してください。').waitFor();
      for (let i = 0; i < 3; i++) desk.write('catalog-decline', { subject: `weapon:${202 + i}` });
      await older(page).click();
      same('続きを読むあいだに増えても、抜けも、重なりも無い', [await until(async () => (await ids(page)).length, 201), await ids(page), await told_(page), await older(page).count()], [201, down(201, 201), 'これで全部です（201件）', 0]);
      same('読めたら、前の訳は、残っていない', await page.locator('[data-history] [role=alert]').textContent(), '');
      same('口が消えても、焦点は、どこかにある', await until(() => page.evaluate(() => document.activeElement !== document.body), true));
      await askAgain(page);
      same('読み直すと、新しい分が足され、読み足した分も残る', [await until(async () => (await ids(page))[0], 204), await ids(page)], [204, down(204, 204)]);
      same('読んだのは、押した分だけ', desk.count('log'), 4);
      quiet(page, '続き');
      await page.context().close();
      // 続きを待つあいだに、1枚より多く増えて、はじめから並べ直した。
      const fast = filled(250);
      const far = await open(fast);
      const come = keep(fast, 'log');
      await older(far).click();
      await until(() => fast.count('log'), 2);
      await older(far).evaluate((el) => el.click());
      await far.waitForTimeout(200);
      same('待っているあいだの2度めは、送らない', [await until(() => older(far).getAttribute('aria-disabled'), 'true'), fast.count('log')], ['true', 2]);
      delete fast.held.log;
      for (let i = 0; i < 300; i++) fast.write('catalog-decline', { subject: `weapon:${251 + i}` });
      await askAgain(far);
      await until(async () => (await ids(far))[0], 550);
      come();
      await far.waitForTimeout(300);
      same('あいだの抜けた並びを、つながない', await ids(far), down(550, 200));
      await far.context().close();

      // 言葉。
      const words_ = new Desk({ until: Date.now() + 30 * MINUTE });
      const line = (action, more) => words_.write(action, { at: NOW, ...more });
      line('grant', { accountId: 'p1', at: new Date(new Date(NOW).getFullYear() - 1, 11, 25, 14, 5).getTime() });
      line('from-the-future', { subject: 'x<b>1</b>' });
      line('copy-erase', { accountId: 'p1' });
      line('suspend', { discordId: '100000000000000001' });
      line('invite', {});
      line('site-stop', { subject: 'map', actor: 'a2' });
      const spoken = await open(words_);
      const all = await rows(spoken);
      same('何を・相手', all.map((row) => row.slice(1)), [
        ['止めた', '地図', '操作した管理者 a2'],
        ['声をかけた人の控えに足した', 'Discord の番号は、もう消してあります'],
        ['利用を止めた', 'Discord 100000000000000001', '期限なし'],
        ['サーバーの写しを消す予約を頼んだ', 'アカウント p1'],
        ['from-the-future', 'x<b>1</b>'],
        ['入室を許可した', 'アカウント p1'],
      ]);
      same('日ごとの見出し。去年には、年も', await words(spoken.locator('main'), '[data-history] h3').then((days) => [days.length, /^\d{4}年12月25日（.）$/.test(days.at(-1))]), [2, true]);
      const picked = spoken.getByText('100000000000000001', { exact: true });
      await picked.click();
      same('番号は、押すと、まるごと選べる', await spoken.evaluate(() => getSelection().toString().trim()), '100000000000000001');
      quiet(spoken, '言葉');

      // 人が替わる・出る。
      await ring(spoken, WHO({ id: 'a9', admin: true }));
      words_.who = 'a9';
      words_.until = 0;
      same('人が替わったら、前の人の履歴を、すぐ外す', await until(async () => (await spoken.locator('main').textContent()).includes('アカウント p1'), false), false);
      await spoken.context().close();
    },

    async '管理：幅・字の大きさ・低い画面'(browser) {
      const LONG = 'とても長い名前のひとがいるときのみえかたabcdefghijklmnop';
      const band = { kind: 'accident', text: 'ログインできないことがあります。直しています。'.repeat(3), at: NOW };
      for (const [width, height, size] of SIZES) {
        const what = `${width}×${height}・字${size}%`;
        const desk = new Desk({ applications: [someone(1, { discordName: LONG }), someone(2, { discordName: LONG }), someone(3)], invitations: [{ discordId: '1'.repeat(20), invitedAt: NOW }], halt: { all: false, site: false, later: false, features: ['sync'], readable: true } });
        const page = await enter(browser, '/admin/queue', { width, height, desk, api: { health: healthy({ features: ['sync'] }, [band]) } });
        await page.evaluate((to) => { document.documentElement.style.fontSize = `${to}%`; }, size);
        await button(page, PRESS).waitFor();
        await still(page);
        same(`${what}：確かめの窓`, [await overflow(page), await lost(dialog(page, CHECK))], [0, []]);
        await pass(page);
        await carded(page, LONG);
        await page.getByText('先に声をかけた人の控え').click();
        await page.getByRole('list', { name: '控え' }).waitFor();
        await still(page);
        same(`${what}：確認待ち`, [await until(() => overflow(page), 0), await lost(page.getByRole('main')), await lost(page.locator('header').first())], [0, [], []]);
        same(`${what}：番号は、4桁の切れ目でだけ折り返す`, await page.locator('[data-open] dd > span > span > span').evaluateAll((all) => [all.length, all.filter((el) => el.offsetHeight > 2 * parseFloat(getComputedStyle(el).fontSize)).length]), [5, 0]);
        const over = () => page.evaluate(() => { window.scrollTo(0, 0); const [last, head] = [document.querySelector('[data-band=accident]'), document.querySelector('header')].map((el) => el?.getBoundingClientRect()); return last !== undefined && last.height > 0 && last.top >= 0 && last.bottom <= head.top + 0.5; });
        same(`${what}：全体への知らせの帯は、頭の上に出る`, await until(over, true));
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        const urgent = button(page, '緊急停止');
        same(`${what}：下まで送っても、緊急停止は、押せる所にある`, await urgent.evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && el.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)); }));
        await urgent.click();
        const full = dialog(page, '緊急停止');
        await full.getByText('設定（HALT）で停止中').first().waitFor();
        await still(page);
        same(`${what}：緊急停止`, [await overflow(page), await full.evaluate((el) => [...el.querySelectorAll('*')].filter((one) => one.scrollWidth > one.clientWidth + 1 && getComputedStyle(one).overflowX !== 'visible' && !one.closest('.sr-only')).length), await lost(full)], [0, 0, []]);
        await button(full, 'サイト全体を止める').click();
        const sure = dialog(page, 'サイト全体を止めますか');
        await sure.waitFor();
        await calm(page);
        desk.early['site/stop'] = json(500, { error: 'failed' });
        await button(sure, '止める').click();
        await sure.getByText('急ぐときは', { exact: false }).waitFor();
        await still(page);
        same(`${what}：止める確かめ`, [await overflow(page), await lost(sure)], [0, []]);
        quiet(page, what);
        await page.context().close();
      }
    },

    async '管理：低い画面でも、押した結果が見える'(browser) {
      const SHORT = [[320, 568], [360, 640], [390, 664], [844, 390]];
      for (const [width, height] of SHORT) {
        const what = `${width}×${height}`;
        const desk = new Desk({ until: Date.now() + 30 * MINUTE, notices: [{ kind: 'closing', text: 'いまの文。'.repeat(30), at: NOW }] });
        const page = await enter(browser, '/admin/ops', { width, height, desk });
        await allRead(page);
        const end = (box) => box.evaluate((el) => el.scrollTo(0, el.scrollHeight));
        const closing = about(page, '終わる予定の知らせ');
        await button(closing, '文を替える').click();
        await field(closing, '替える文').fill('出す文。'.repeat(37));
        await calm(page);
        await button(closing, 'この文に替える').click();
        const swap = sureOf(page, '終わる予定の知らせを、替えますか');
        await swap.waitFor();
        await calm(page);
        const press = async (box, name, want) => {
          await button(box, name).click();
          await box.getByRole('alert').getByText(want, { exact: false }).waitFor();
          await until(() => button(box, name).getAttribute('aria-disabled'), null);
          await still(page);
          return seen(box.getByRole('alert'));
        };
        desk.early['site/notice'] = json(429, {}, { 'retry-after': '20' });
        same(`${what}：開いたまま押して、できなかった訳`, await press(swap, '替える', '出せませんでした。'));
        await end(swap);
        desk.notices = [{ kind: 'closing', text: 'ほかの端末の文', at: NOW + 1 }];
        same(`${what}：下まで読んで押して、ほかの端末で替わっていた。替わった文も、見える`, [await press(swap, '替える', 'ほかの端末で替わりました。'), await seen(swap.getByText('ほかの端末の文', { exact: true }))], [true, true]);
        await button(swap, 'やめる').click();
        await swap.waitFor({ state: 'detached' });

        await button(page, '効かせる').click();
        const limit = sureOf(page, '1日1投稿を効かせますか');
        await limit.waitFor();
        await calm(page);
        const spare = (el) => Math.round(el.getBoundingClientRect().top - el.parentElement.getBoundingClientRect().top - parseFloat(getComputedStyle(el.parentElement).paddingTop) - parseFloat(getComputedStyle(el.parentElement).borderTopWidth));
        same(`${what}：言うことが無いあいだは、足に余りが無い`, await button(limit, '効かせる').evaluate(spare), 0);
        desk.early['records/daily'] = json(429, {}, { 'retry-after': '20' });
        same(`${what}：1日1投稿を、効かせられなかった訳`, await press(limit, '効かせる', '効かせられませんでした。'));
        await button(limit, 'やめる').click();
        await limit.waitFor({ state: 'detached' });

        await button(page, '緊急停止').click();
        await button(page, 'サイト全体を止める').click();
        const stop = sureOf(page, 'サイト全体を止めますか');
        await stop.waitFor();
        await calm(page);
        desk.early['site/stop'] = json(500, { error: 'failed' });
        same(`${what}：止まったか分からない訳と、ほかの止め方の、はじめ`, [await press(stop, '止める', '止まったと、確かめられませんでした。'), await seen(stop.getByText('Cloudflare の画面での止め方'))], [true, true]);
        quiet(page, what);
        await page.context().close();
      }
    },

    async '管理：頭の印が、あとから届いても、操作の場所は動かない'(browser) {
      for (const width of [320, 360, 390, 720, 768, 1280]) {
        for (const [what, reply] of [['効いている', undefined], ['読めない', json(500, { error: 'failed' })]]) {
          const desk = new Desk({ until: Date.now() + 30 * MINUTE, since: NOW - DAY, applications: trio(), ...(reply && { early: { 'records/daily': reply } }) });
          const come = keep(desk, 'records/daily');
          const page = await enter(browser, '/admin/queue', { width, height: 664, desk });
          await carded(page, '走者1');
          await button(page, '緊急停止').waitFor();
          await still(page);
          const places = () => page.evaluate(() => [...document.querySelectorAll('header button, [data-open] button')].map((el) => { const { left, top } = el.getBoundingClientRect(); return [el.textContent, Math.round(left), Math.round(top)]; }));
          const was = await places();
          come();
          await page.locator('header').first().getByRole('link', { name: /^1日1投稿/ }).waitFor();
          await still(page);
          same(`${width}・${what}`, await places(), was);
          desk.stops = [{ name: 'site', stoppedAt: NOW }];
          desk.changed();
          await askAgain(page);
          await page.locator('header').first().getByText('サイト停止中').waitFor();
          await still(page);
          same(`${width}・${what}・ほかの端末で、サイトを止めた`, await places(), was);
          quiet(page, `${width}・${what}`);
          await page.context().close();
        }
      }
    },

    async '管理：押すまぎわに、場所が動いたら、受けない'(browser) {
      const spot = (page, name) => page.evaluate((name) => { const all = [...document.querySelectorAll('[data-open] button')]; const { left, top, width, height } = all.find((el) => el.textContent === name).getBoundingClientRect(); return [left + width / 2, top + height / 2]; }, name);
      const sent = ({ desk }) => desk.count('applications/grant') + desk.count('applications/refuse');
      for (const [what, width, height, hasTouch] of [['スマホ', 390, 664, true], ['PC', 1280, 720, false], ['横向き', 667, 375, true]]) {
        const page = await enter(browser, '/admin/queue', { width, height, hasTouch, desk: new Desk({ until: Date.now() + 30 * MINUTE, applications: [...Array(7)].map((_, i) => someone(i + 1)) }) });
        const press = (x, y) => (hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y));
        /** 上に足す・減らす。ページを送ってあると、ブラウザが送りを合わせて、画面の上では動かないことがある（動いていなければ、受ける）ので、合わせさせない。 */
        const above = (px) => page.evaluate((px) => { document.documentElement.style.overflowAnchor = 'none'; document.querySelector('header').style.paddingBottom = `${px}px`; }, px);
        await carded(page, '走者1');
        // 頭は、別の束で、あとから届く。
        await page.locator('header').first().waitFor();
        await still(page);
        await button(page, '許可する').scrollIntoViewIfNeeded();
        await calm(page);
        for (const [how, px] of [['上が増えた', 30], ['上が減った', 0]]) {
          await above(px);
          for (const name of ['許可する', '見送る']) await press(...await spot(page, name));
          same(`${what}：${how}すぐあとは、受けない`, [sent(page), await card(page)], [0, '走者1']);
          await calm(page);
        }
        await press(...await spot(page, '許可する'));
        await carded(page, '走者2');
        // 押したときに縮む動きは、場所が動いたと見ない：次の人の分は、いつもの 0.5 秒だけ。
        await calm(page);
        await press(...await spot(page, '許可する'));
        await carded(page, '走者3');
        same(`${what}：落ち着けば、受ける`, [page.desk.count('applications/grant'), page.desk.count('applications/refuse')], [2, 0]);
        // 指を置いたまま、場所が動いて、長くたってから離した：はじめに触れたボタンと違えば、受けない。
        const slide = (from, to) => page.evaluate(async ([from, to]) => {
          const find = (name) => [...document.querySelectorAll('[data-open] button')].find((el) => el.textContent === name);
          find(from).dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
          await new Promise((yes) => setTimeout(yes, 700));
          find(to).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
        }, [from, to]);
        await calm(page);
        await slide('見送る', '許可する');
        await calm(page);
        same(`${what}：置いた指の下に、別の操作が来ても、受けない`, [page.desk.count('applications/grant'), await card(page)], [2, '走者3']);
        // 指を置いたまま、次の人に替わった（ボタンは、同じ物のまま）。
        const only = (type, Kind, more) => button(page, '許可する').evaluate((el, [type, Kind, more]) => { el.dispatchEvent(new globalThis[Kind](type, { bubbles: true, cancelable: true, ...more })); }, [type, Kind, more]);
        await only('pointerdown', 'PointerEvent');
        await button(page, '見送る').focus();
        await page.keyboard.press('Enter');
        await carded(page, '走者4');
        await calm(page);
        await only('click', 'MouseEvent', { detail: 1 });
        await calm(page);
        same(`${what}：置いているあいだに、次の人に替わったら、受けない`, [page.desk.count('applications/grant'), await card(page)], [2, '走者4']);
        // ボタンの少し外に触れた指を、ブラウザが、近くのボタンに寄せる：触れた所からいちばん近いボタンの分だけ、受ける。
        const beside = (name) => button(page, name).evaluate((el) => {
          const { left, top } = el.getBoundingClientRect();
          el.closest('[data-open]').dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: left + 20, clientY: top - 3 }));
        });
        await beside('見送る');
        await only('click', 'MouseEvent', { detail: 1 });
        await calm(page);
        same(`${what}：見送るの少し上に触れて、許可するに寄せられた分は、受けない`, [page.desk.count('applications/grant'), await card(page)], [2, '走者4']);
        await beside('許可する');
        await only('click', 'MouseEvent', { detail: 1 });
        await carded(page, '走者5');
        same(`${what}：許可するの少し上に触れて、寄せられた分は、受ける`, page.desk.count('applications/grant'), 3);
        await calm(page);
        // ボタンでない所に置いた指の下へ、ボタンのほうから来た。
        await beside('許可する');
        await above(30);
        await page.waitForTimeout(700);
        await only('click', 'MouseEvent', { detail: 1 });
        await calm(page);
        same(`${what}：置いた指の下へ、ボタンが動いてきた分は、受けない`, [page.desk.count('applications/grant'), await card(page)], [3, '走者5']);
        await above(0);
        await calm(page);
        // 送っただけでは、動いたと見ない。
        await button(page, '見送る').evaluate((el) => { el.scrollIntoView({ block: 'center' }); });
        await calm(page);
        await page.evaluate(() => scrollBy(0, scrollY > 10 ? -10 : 10));
        await press(...await spot(page, '見送る'));
        await carded(page, '走者6');
        // キーで押した分は、場所によらない。
        await calm(page);
        await button(page, '許可する').focus();
        await above(30);
        await page.keyboard.press('Enter');
        await carded(page, '走者7');
        same(`${what}：送っただけのときと、キーで押した分は、受ける`, [page.desk.count('applications/grant'), page.desk.count('applications/refuse')], [4, 2]);
        await page.context().close();
      }
      // 長い名前は、書体が届くと、段の数が替わる。
      const page = await enter(browser, '/admin/queue', { width: 390, height: 664, hasTouch: true, desk: new Desk({ until: Date.now() + 30 * MINUTE, applications: [...Array(20)].map((_, i) => someone(i + 1, { discordName: 'runner_of_the_abyss_floor_twelve'.slice(0, 10 + i) })) }) });
      await button(page, '許可する').waitFor();
      await page.locator('header').first().waitFor();
      await still(page);
      let moved = 0;
      for (let i = 0; i < 20; i++) {
        await swap(page, WEB.日本語);
        const before = await spot(page, '許可する');
        await calm(page);
        await swap(page, []);
        const after = await spot(page, '許可する');
        if (Math.abs(after[1] - before[1]) > 1) {
          moved++;
          await page.touchscreen.tap(...after);
          if (sent(page) !== i) break;
          await calm(page);
        }
        const name = await card(page);
        await page.touchscreen.tap(...await spot(page, '見送る'));
        await until(async () => (await card(page)) !== name, true);
      }
      same('長い名前：書体が届いて動いた直後は、受けない（動いた人が、1人はいる）', [page.desk.count('applications/grant'), page.desk.count('applications/refuse'), moved > 0], [0, 20, true]);
      await page.context().close();
    },

    async '管理：書体が、あとから届いても、操作の場所は動かない'(browser) {
      const places = (page) => page.evaluate(() => [...document.querySelectorAll('header button, [data-open] button')].map((el) => { const { left, top } = el.getBoundingClientRect(); return [el.textContent, Math.round(left), Math.round(top + scrollY)]; }));
      for (const [what, stopped] of [['確認待ち', false], ['停止中', true]]) {
        const desk = new Desk({ until: Date.now() + 30 * MINUTE, since: NOW - DAY, applications: trio() });
        const page = await enter(browser, '/admin/queue', { width: 320, height: 664, desk });
        await carded(page, '走者1');
        const head = page.locator('header').first();
        await head.getByRole('link', { name: /^1日1投稿/ }).waitFor();
        if (stopped) {
          desk.stops = [{ name: 'site', stoppedAt: NOW }];
          desk.changed();
          await askAgain(page);
          await head.getByText('サイト停止中').waitFor();
        }
        await still(page);
        const cut = {};
        const moved = [];
        for (const width of [...Array.from({ length: 36 }, (_, i) => 320 + i * 4), 375, 390, 393, 600, 720, 768, 844, 1024, 1280]) {
          await page.setViewportSize({ width, height: 664 });
          await swap(page, []);
          const was = await places(page);
          for (const [kind, off] of Object.entries(WEB)) {
            cut[kind] = await swap(page, off);
            const now = await places(page);
            const far = was.flatMap(([name, x, y], i) => (Math.abs(now[i][1] - x) <= 1 && Math.abs(now[i][2] - y) <= 1 ? [] : [`${width} ${kind} ${name} ${now[i][1] - x},${now[i][2] - y}`]));
            moved.push(...far);
          }
        }
        same(`${what}：代わりの書体に、替えられた`, cut, { 数字: ['--font-figure', '--font-data'], 日本語: ['--font-body', '--font-rank', '--font-data'] });
        same(`${what}：どの幅でも、場所は同じ`, moved, []);
        await page.context().close();
      }
    },

    async '管理：運用の、幅・字の大きさ・低い画面'(browser) {
      const LONG = 'https://example.com/' + 'とても長い切れ目の無い文'.repeat(15);
      const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
      for (const [width, height, size] of SIZES) {
        const what = `${width}×${height}・字${size}%`;
        const desk = new Desk({ until: Date.now() + 30 * MINUTE, since: NOW - DAY, stops: [{ name: 'map', stoppedAt: NOW }, { name: 'sync', stoppedAt: NOW }], notices: [{ kind: 'accident', text: LONG, at: NOW - 3 * DAY }] });
        for (let i = 0; i < 6; i++) desk.write(['suspend', 'record-hide', 'number-detach', 'catalog-approve', 'site-stop', 'copy-keep'][i], { actor: i % 2 ? ID : 'a1', accountId: i % 3 ? ID : null, discordId: i % 2 ? null : '123456789012345678', subject: [null, 'record:0123456789ab', null, 'character:10000105:limited5', 'shown-records', null][i], at: NOW - 6 * DAY + i * DAY });
        const page = await enter(browser, '/admin/ops', { width, height, desk });
        await page.evaluate((to) => { document.documentElement.style.fontSize = `${to}%`; }, size);
        const fit = async (where, box) => { await still(page); same(`${what}：${where}`, [await until(() => overflow(page), 0), await lost(box)], [0, []]); };
        await allRead(page);
        await still(page);
        await button(page, '文を替える').click();
        await field(page, '替える文').fill(`${LONG.slice(0, -1)}替`);
        await field(page, '出す文').fill(LONG);
        await fit('画面', page.getByRole('main'));
        await fit('頭', page.locator('header').first());
        await calm(page);
        await button(page, 'この文に替える').click();
        const sure = sureOf(page, '事故の知らせを、替えますか');
        await sure.waitFor();
        desk.notices = [];
        await calm(page);
        await button(sure, '替える').click();
        const fresh = sureOf(page, '事故の知らせを、出しますか'); // ほかの端末で消えていたので、替えるのでなく、出す
        await fresh.getByText('いまは、出ていません。', { exact: false }).waitFor();
        await fit('知らせの確かめ', fresh);
        quiet(page, what);
        await page.context().close();
      }
    },
  } };
}
