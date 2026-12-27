// アカウントの画面（DK-0178・DK-0179）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物（見本の旗 look.own）。サーバーの答えだけが、作り物。
import { firstGoto } from './look-goto.ts';

export function accountChecks({ FRAME, open, hold, serve, same, until, still, link, menu, sheet, quiet: noTrouble, overflow, shownOf, json, NOBODY, engine }) {
  /** 見本の応答のヘッダーは、どの環境でも同じ行だけなので、環境ごとに決める、ゲームの画像の置き場所を、読めない。編成が、頭文字で出る。 */
  const quiet = (page, what) => noTrouble({ troubles: page.troubles.filter((text) => !text.includes('localhost:8281')) }, what);
  const NAME = { ja: 'かなで', romaji: 'Kanade' };
  const WHO = (more = {}) => json(200, { id: 'a1', admitted: true, suspended: false, withdrawing: null, name: NAME, admin: false, ...more });
  const STOPPED = json(503, { error: 'feature-stopped' });

  // ---- 作り物の、一覧と、自分の記録 ----
  const TEAM = ['10000106', '10000104', '10000107', '10000103'];
  const COSTS = { characters: { limited5: TEAM, standard5: [], other: [] }, weapons: { limited5: [], standard5: [], other: [] } };
  const SHOWS = { splits: false, route: false, tsurumi: false, artifacts: false, loadExcluded: false, description: false };
  const OFF = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
  const rules = (on = {}, mode = 'solo') => ({ kind: 'current', category: { mode, pickup: 'npui', conditions: { ...OFF, ...(mode === 'coop' && { leyline: true, anything: true }), ...on } }, tools: null, blessing: null });
  const run = (id, totalMs, { who = [id], source = null, loadExcludedMs = null, team = TEAM, of = rules() } = {}) => ({
    id, publishedAt: 1, loadExcludedMs, source, runners: who.map((one) => ({ id: one, name: one === 'me' ? NAME : { ja: one, romaji: one } })),
    summary: { rules: of, gameVersion: null, date: '2026-12-01', totalMs, video: { kind: 'link' }, team: team && team.map((character) => ({ character, constellation: 0, weapon: null })), shows: SHOWS },
  });
  const whole = (...records) => json(200, { records, costs: COSTS, after: null, next: null });
  const mine = ({ id, source, summary }, state = {}) => ({ id, revision: 1, publishedAt: 1, changedAt: 1, hidden: false, dropped: null, source, summary, ...state });
  const own = (...records) => json(200, { runner: { id: 'me', name: NAME }, records, requests: [], notices: [] });
  const DROPPED = { dropped: { at: 1, dueAt: 2, erasing: false } };
  const MINE = run('mine', 1_966_210, { who: ['me'], loadExcludedMs: 1_843_400 });
  const OTHERS = [run('a', 1_512_000), run('b', 1_602_330), run('c', 1_602_330)];

  const HOLD = 'ホームに載っている記録';
  /** 開く。関所のある形で、入っている人（ふだんの使い方）。 */
  const account = (browser, { session = WHO(), href = '/account', look, api, ...options } = {}) =>
    open(browser, href, { ...options, look: { own: true, mode: 'approval', ...look }, api: { session, 'records/own': own(mine(MINE)), 'records/shown': whole(...OTHERS, MINE), pictures: json(200, { pictures: true, map: true }), ...api } });
  const button = (page, name) => page.getByRole('button', { name, exact: true });
  const field = (page, name) => page.getByRole('textbox', { name, exact: true });
  const heading = (page) => page.getByRole('main').getByRole('heading', { level: 2 }).first();
  /** 主役の、見出しから下を、読み上げと同じに読む（見せるだけの字は、除く）。 */
  const read = (page) => page.evaluate(() => {
    const box = document.querySelector('main h2')?.parentElement?.parentElement;
    if (!box) return null;
    const copy = box.cloneNode(true);
    for (const el of copy.querySelectorAll('[aria-hidden="true"]')) el.remove();
    for (const el of copy.querySelectorAll('[role="img"]')) el.replaceWith(`[${el.getAttribute('aria-label')}]`);
    return copy.textContent.replace(/\s+/g, ' ');
  }).catch(() => null);
  const ALL_FOUR = '[Mavuika・Chasca・Citlali・Xilonen]';
  const line = (rank, name = 'Kanade', where = '400EE NPuI · Solo') => `${HOLD}${where}${rank}${ALL_FOUR}32分46秒21ロードを除くと(30分43秒40)${name}`;
  const SAMPLE = (name) => `見本[ホームでの見え方：1位 ${name}]`;
  /** いまから、読み上げに伝えた文のうち、読めないと言ったものを、集める。 */
  const hearing = async (page) => {
    await page.evaluate(() => {
      window.heard = [];
      new MutationObserver((all) => window.heard.push(...all.flatMap(({ addedNodes }) => [...addedNodes].map((one) => one.textContent)))).observe(document.querySelector('section[aria-live]'), { childList: true });
    });
    return () => page.evaluate(() => window.heard.filter((text) => text.includes('読めません')));
  };
  const askedFor = (page, name) => page.api.asked.filter((one) => one === name).length;
  /** 要求の本文と、だれのつもりかを、集める。 */
  const bodies = (page, name) => { const all = []; page.on('request', (r) => { if (new URL(r.url()).pathname === `/api/${name}`) all.push({ body: r.postDataJSON(), account: r.headers()['x-account'] ?? null }); }); return all; };
  /** ほかのタブで、ログインか名前が替わったことにする。 */
  const ring = async (page, session) => { await serve(page, { session }); await page.evaluate(() => { const bell = new BroadcastChannel('erd:session'); bell.postMessage('changed'); bell.close(); }); };
  /** この種類の物が、端末の保存に入るまで待つ。画面には、書き終わる前に出るので、待たずに読み込み直すと、無かったことになる。 */
  const kept = (page, kind) => until(() => page.evaluate(async (want) => {
    const asked = (one) => new Promise((yes, no) => { one.onsuccess = () => yes(one.result); one.onerror = () => no(one.error); });
    const [{ name }] = await indexedDB.databases();
    const saves = await asked(indexedDB.open(name));
    try { return (await asked(saves.transaction('items').objectStore('items').getAllKeys())).some(([one]) => one === want); } finally { saves.close(); }
  }, kind).catch(() => false), true);
  const focused = (page) => page.evaluate(() => { const at = document.activeElement; return at.getAttribute('aria-label') ?? at.labels?.[0]?.textContent ?? at.textContent; });
  const named = (ja, romaji) => json(200, { runner: { id: 'me', name: { ja, romaji } } });
  const edit = async (page, ja, romaji) => { await button(page, '名前を変える').click(); if (ja !== undefined) await field(page, '日本語名').fill(ja); if (romaji !== undefined) await field(page, 'ローマ字').fill(romaji); };
  const texts = async (page) => [await field(page, '日本語名').inputValue(), await field(page, 'ローマ字').inputValue()];
  const cover = (page) => page.locator('[data-cover]');
  const ITEMS = ['区間タイム', 'ルート', '鶴観の配置', '聖遺物'];
  const box = (page, name) => page.getByRole('checkbox', { name, exact: true });
  const checked = (page) => Promise.all(ITEMS.map((name) => box(page, name).isChecked()));

  return {
    async 'アカウント：公開の記録に載っている1行'(browser) {
      const page = await account(browser);
      same('順位・編成・タイム・走者を、読み上げでも、そのまま読める', await until(() => read(page), line('4位')), line('4位'));
      same('自分の記録と、一覧を、1度ずつ読む。同期の道は、呼ばない', [askedFor(page, 'records/own'), askedFor(page, 'records/shown'), page.api.asked.filter((name) => name.startsWith('sync'))], [1, 1, []]);
      quiet(page, 'ふつうの1行');
      await page.context().close();

      const coop = run('duo', 1_900_000, { who: ['me', 'Partner'], of: rules({ enkanomiya: true }, 'coop'), source: { site: 'src', id: 'abcd1234', low: false, mavuika: false } });
      const low = run('low', 1_900_000, { who: ['me'], team: null, source: { site: 'src', id: 'abcd1235', low: true, mavuika: false } });
      const old = run('old', 900_000, { who: ['me'], of: { kind: 'legacy', label: '古い決まり' }, team: null });
      const second = run('second', 1_700_000, { who: ['me'] });
      const DUO = `${HOLD}400EE NPuI · Co-op · 淵下宮1位${ALL_FOUR}31分40秒00Kanade / Partnerspeedrun.com`;
      /** @type {[string, object, string][]} */
      const cases = [
        ['同じ一覧に、いくつもあれば、上のほう', { 'records/own': own(mine(MINE), mine(second)), 'records/shown': whole(...OTHERS, MINE, second) }, `${HOLD}400EE NPuI · Solo4位${ALL_FOUR}28分20秒00Kanade`],
        ['ほかの場所から載せた、2人の記録', { 'records/own': own(mine(coop)), 'records/shown': whole(coop) }, DUO],
        ['編成の分からない、低凸の記録', { 'records/own': own(mine(low)), 'records/shown': whole(low) }, `${HOLD}400EE NPuI · Solo1位編成の記録なし31分40秒00Kanade低凸 · speedrun.com`],
        ['古い決まりの記録だけ：順位は、付かない', { 'records/own': own(mine(old)), 'records/shown': whole(...OTHERS, old) }, `${HOLD}旧規則 · 古い決まり順位なし編成の記録なし15分0秒00Kanade`],
        ['記録が無い', { 'records/own': own() }, `まだ載っている記録はありません${SAMPLE('Kanade')}`],
        ['取り下げた記録だけ', { 'records/own': own(mine(MINE, DROPPED)) }, `取り下げたので、載っている記録はありません${SAMPLE('Kanade')}`],
        ['管理者が隠した記録だけ', { 'records/own': own(mine(MINE, { hidden: true })) }, `管理者が隠しているので、載っている記録はありません${SAMPLE('Kanade')}`],
        ['記録の一覧を止めている', { 'records/shown': STOPPED }, `${HOLD}400EE NPuI · Solo順位なし${ALL_FOUR}32分46秒21Kanade順位は、メンテナンス中です`],
        ['自分の記録を見る機能を止めている', { 'records/own': STOPPED }, `ホームに載ると、こう出ます${SAMPLE('Kanade')}自分の記録は、メンテナンス中です`],
      ];
      for (const [what, api, want] of cases) {
        const one = await account(browser, { api });
        same(what, await until(() => read(one), want), want);
        same(`${what}：一覧を読むのは、出ている記録があるときだけ`, askedFor(one, 'records/shown') > 0, want.startsWith(HOLD));
        quiet(one, what);
        await one.context().close();
      }

      // 読めなかったら、その場で、もう一度。
      const far = await account(browser, { api: { 'records/own': null } });
      const LOST = `ホームに載ると、こう出ます${SAMPLE('Kanade')}自分の記録を、いま読めませんもう一度`;
      same('自分の記録が、届かない', await until(() => read(far), LOST), LOST);
      const heard = await hearing(far);
      // 答えを止めておいて、続けて押す。
      const held = [];
      let isHeld = true;
      await far.route('**/api/records/own', async (route) => { if (isHeld) await new Promise((r) => held.push(r)); await route.fallback(); });
      await button(far, 'もう一度').dblclick();
      isHeld = false;
      for (const go of held) go();
      const AGAIN = ['自分の記録を、いま読めません'];
      same('また届かなかったことを、読み上げに伝える', await until(heard, AGAIN), AGAIN);
      same('また届かなければ、知らせは、そのまま。続けて押しても、読むのは1度', [askedFor(far, 'records/own'), await read(far)], [2, LOST]);
      far.api['records/own'] = own(mine(MINE));
      far.api['records/shown'] = null;
      await button(far, 'もう一度').press('Enter');
      const HALF = `${HOLD}400EE NPuI · Solo順位なし${ALL_FOUR}32分46秒21Kanade順位を、いま読めませんもう一度`;
      same('一覧だけが届かない：順位なしで、1行を見せる', await until(() => read(far), HALF), HALF);
      same('読めないものが替わったら、替わったほうを伝える', await until(heard, [...AGAIN, '順位を、いま読めません']), [...AGAIN, '順位を、いま読めません']);
      same('消えたボタンの焦点は、近くの物へ', await until(() => far.evaluate(() => document.activeElement !== document.body), true));
      far.api['records/shown'] = whole(...OTHERS, MINE);
      await button(far, 'もう一度').press('Enter');
      same('読めたら、順位が出る', await until(() => read(far), line('4位')), line('4位'));
      same('読めたときは、読めないと言わない', await heard(), [...AGAIN, '順位を、いま読めません']);
      quiet(far, '読めなかった');

      // 載ったばかりで、一覧に、まだ無い。
      const late = await account(browser, { api: { 'records/shown': whole(...OTHERS) } });
      same('一覧に、まだ無ければ、1度だけ読み直して、順位なしで見せる', [await until(() => read(late), HALF), askedFor(late, 'records/own'), askedFor(late, 'records/shown')], [HALF, 2, 2]);

      // ログインの答えが、届かない（前に入れた人）。
      const gone = await account(browser);
      await until(() => read(gone), line('4位'));
      await serve(gone, { session: null });
      await gone.reload();
      same('だれか分からない：つながらないことと、もう一度だけ', [await until(() => gone.getByRole('main').getByText('つながりません').count(), 1), await button(gone, 'ログアウト').count(), await box(gone, 'ルート').count()], [1, 0, 0]);
      await serve(gone, { session: WHO() });
      await gone.getByRole('main').getByRole('button', { name: 'もう一度' }).click();
      same('つながれば、いつもの画面', await until(() => read(gone), line('4位')), line('4位'));
    },

    async 'アカウント：名前を直す'(browser) {
      const page = await account(browser);
      const sent = bodies(page, 'records/name');
      await until(() => read(page), line('4位'));
      await button(page, '名前を変える').focus();
      await page.keyboard.press('Enter');
      same('鉛筆で、その場に欄が開き、焦点が移る', [await until(() => focused(page), '日本語名'), await texts(page)], ['日本語名', ['かなで', 'Kanade']]);
      const save = button(page, '保存する');
      same('前と同じ名前は、保存できない。公開の記録の名前も変わることを、言う', [await save.isDisabled(), await page.getByText('公開の記録に出る名前も変わります').count()], [true, 1]);
      await field(page, 'ローマ字').fill('Tsuki');
      same('打っているあいだ、下の1行の名前が変わる', await until(() => read(page), line('4位', 'Tsuki')), line('4位', 'Tsuki'));
      for (const [ja, romaji, text] of [['か'.repeat(13), 'Tsuki', '12文字までにしてください'], ['かなで', 'つき', '半角の英字で入れてください'], ['かなで', 'K'.repeat(17), '16文字までにしてください'], ['かなで', '', null]]) {
        await field(page, '日本語名').fill(ja);
        await field(page, 'ローマ字').fill(romaji);
        const shown = line('4位', romaji === 'Tsuki' ? 'Tsuki' : 'ROMAJI');
        same(`${text ?? '空'}：保存できない。まだ出せる形でない名前は、1行に出さない`, [text === null ? 0 : await until(() => page.getByText(text).count(), 1), await save.isDisabled(), await until(() => read(page), shown)], [text === null ? 0 : 1, true, shown]);
      }
      await button(page, 'やめる').click();
      same('やめれば、もとの名前。焦点は、鉛筆へ', [await until(() => read(page), line('4位')), await until(() => focused(page), '名前を変える'), sent], [line('4位'), '名前を変える', []]);

      // 断られたとき。書いた字は、どれも残る。
      await edit(page, 'つき', 'Tsuki');
      /** @type {[string, object | null, string][]} */
      const refusals = [
        ['届かない', null, 'つながりませんでした。もう一度、押してください。'],
        ['きょうの分が、もう無い', json(200, { refused: 'today' }), '名前を変えられるのは、1日5回までです。'],
        ['記録の機能を止めている', STOPPED, '名前の変更は、メンテナンス中です'],
        ['使えない名前', json(400, { error: 'bad-request' }), 'この名前は、使えません。'],
        ['続けて送りすぎた', json(429, { error: 'busy' }, { 'retry-after': '5' }), 'いまは、変えられませんでした。少し待って、もう一度、押してください。'],
      ];
      /** いま出ている訳と、読み上げに割り込む文の、全部。 */
      const told = async () => [(await Promise.all(refusals.map(async ([what, , text]) => ((await page.getByRole('main').getByText(text).count()) > 0 ? [what] : [])))).flat(), (await page.getByRole('main').getByRole('alert').allTextContents()).filter(Boolean)];
      for (const [what, answer, text] of refusals) {
        const want = [[what], answer === STOPPED ? [] : [text]];
        page.api['records/name'] = answer;
        await save.click();
        same(`${what}：その訳だけを言い、字を残す`, [await until(told, want), await texts(page)], [want, ['つき', 'Tsuki']]);
      }
      for (const [what, answer] of refusals.slice(2, 4)) {
        page.api['records/name'] = answer;
        await save.click();
        await until(async () => (await told())[0], [what]);
        await button(page, 'やめる').click();
        await edit(page, 'つき', 'Tsuki');
        same(`${what}：やめて、また開けば、前の訳は無い`, await told(), [[], []]);
      }
      // 続けて2度押しても、要求は1つ。
      const let_go = await hold(page, '**/api/records/name');
      page.api['records/name'] = named('つき', 'Tsuki');
      sent.length = 0;
      await field(page, 'ローマ字').press('Enter');
      await field(page, 'ローマ字').press('Enter');
      await save.evaluate((el) => el.click());
      let_go();
      same('変わったら、大きな名前も、1行の名前も、すぐ替わる。焦点は、鉛筆へ', [await until(() => read(page), line('4位', 'Tsuki')), await until(() => page.locator('main p.voice-figure').first().textContent(), 'Tsuki'), await until(() => focused(page), '名前を変える')], [line('4位', 'Tsuki'), 'Tsuki', '名前を変える']);
      same('だれのつもりかを書いて、1度だけ送る', sent, [{ body: { name: { ja: 'つき', romaji: 'Tsuki' } }, account: 'a1' }]);
      same('済んだことを、知らせる', await until(async () => (await page.getByText('名前を変えました').count()) > 0, true));
      await menu(page).click();
      same('総合メニューの名前も、替わる', await until(() => sheet(page).getByText('つき').count(), 1), 1);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'detached' });
      quiet(page, '名前を直す');

      // 書きかけは、消える前に尋ねる。変えていなければ、尋ねない。
      await edit(page);
      await link(page, 'ホーム').first().click();
      await page.locator('[data-rows]').waitFor();
      await page.goBack();
      await until(() => read(page), line('4位', 'Tsuki'));
      await edit(page, 'つき', 'Tsukiko');
      await link(page, 'ホーム').first().click();
      await button(page, '入力を続ける').click();
      same('書きかけがあれば、移る前に尋ねる', await texts(page), ['つき', 'Tsukiko']);
      await page.context().close();

      // 答えを待つあいだに、また打つ・ほかへ移る。
      const busy = await account(browser);
      await until(() => read(busy), line('4位'));
      const isAt = (locator) => locator.evaluate((el) => el === document.activeElement);
      /** 保存を頼み、答えを待たせる。返すもの：答えを通す関数。 */
      const asked = async () => {
        const answer = await hold(busy, '**/api/records/name');
        await Promise.all([busy.waitForRequest('**/api/records/name'), button(busy, '保存する').click()]);
        return answer;
      };
      busy.api['records/name'] = named('つき', 'Tsuki');
      await edit(busy, ' かなで ', 'Kanade ');
      same('前や後ろに空きを足しただけでは、保存できない', await button(busy, '保存する').isDisabled(), true);
      await field(busy, '日本語名').fill('つき');
      await field(busy, 'ローマ字').fill('Tsuki');
      const first = await asked();
      await field(busy, 'ローマ字').fill('Tsukiyo');
      first();
      await busy.getByText('名前を変えました').first().waitFor();
      same('待つあいだに打った字は、欄ごと残り、また保存できる', [await texts(busy), await button(busy, '保存する').isEnabled(), await isAt(field(busy, 'ローマ字'))], [['つき', 'Tsukiyo'], true, true]);
      busy.api['records/name'] = named('つき', 'Tsukiyo');
      const second = await asked();
      await box(busy, 'ルート').focus();
      second();
      same('待つあいだに、ほかへ移っていたら、焦点は動かさない', [await until(() => button(busy, '名前を変える').count(), 1), await isAt(box(busy, 'ルート'))], [1, true]);
      quiet(busy, '待つあいだ');
      await busy.context().close();

      // 答えが来ないときは、10秒で、やめる。
      const hung = await account(browser);
      await until(() => read(hung), line('4位'));
      for (const name of ['name', 'own']) await hung.route(`**/api/records/${name}`, () => {});
      await hung.reload();
      await edit(hung, 'つき', 'Tsuki');
      await button(hung, '保存する').click();
      for (const text of ['つながりませんでした。もう一度、押してください。', '自分の記録を、いま読めません']) same(`答えが来なければ、届かなかったとする：${text}`, await until(() => hung.getByText(text).count(), 1), 1);
      await hung.context().close();

      // 名前だけが、読めない。
      const blank = await account(browser, { session: WHO({ name: undefined }) });
      same('名前を読めなければ、そう言う', [await until(() => blank.getByRole('main').getByText('名前を、いま読めません').count(), 1), await button(blank, '名前を変える').count()], [1, 0]);
      await serve(blank, { session: WHO() });
      await button(blank, 'もう一度').click();
      same('読み直して、読めれば、いつもの形', await until(() => read(blank), line('4位')), line('4位'));
      quiet(blank, '名前を読めない');
    },

    async 'アカウント：直しているあいだに、ほかのタブで替わる'(browser) {
      const page = await account(browser);
      await until(() => read(page), line('4位'));
      await edit(page);
      await ring(page, WHO({ name: { ja: 'つき', romaji: 'Tsuki' } }));
      same('まだ触っていなければ、欄も、新しい名前になる', await until(() => texts(page), ['つき', 'Tsuki']), ['つき', 'Tsuki']);
      await field(page, 'ローマ字').fill('Hoshi');
      await ring(page, WHO({ name: { ja: 'そら', romaji: 'Sora' } }));
      await menu(page).click();
      const others = await until(() => sheet(page).getByText('そら').count(), 1);
      await page.keyboard.press('Escape');
      await sheet(page).waitFor({ state: 'detached' });
      same('総合メニューの名前が替わっても、触っていれば、書いた字を残す', [others, await texts(page)], [1, ['つき', 'Hoshi']]);
      await ring(page, NOBODY);
      await cover(page).waitFor();
      await ring(page, WHO({ name: { ja: 'そら', romaji: 'Sora' } }));
      await cover(page).waitFor({ state: 'detached' });
      same('ログインが切れて、同じ人で入り直せば、続きから', await texts(page), ['つき', 'Hoshi']);
      // 送ったら、別の人に替わっていた。
      page.api['records/name'] = json(403, { error: 'other-account' });
      await serve(page, { session: WHO({ id: 'a2', name: { ja: 'べつ', romaji: 'Betsu' } }) });
      page.api['records/own'] = own();
      await button(page, '保存する').click();
      const OTHER = `まだ載っている記録はありません${SAMPLE('Betsu')}`;
      same('別の人に替わっていたら、変えずに、その人の画面へ。書きかけは、残さない', [await until(() => read(page), OTHER), await field(page, 'ローマ字').count(), await page.getByText('ほかのタブでログインが替わったので、名前は変えていません。').count() > 0], [OTHER, 0, true]);
      same('別の人に替わっても、焦点は、画面の中に残る', await until(() => page.evaluate(() => document.activeElement !== document.body), true));
      quiet(page, 'ほかのタブで替わる');
      await page.context().close();

      // 名前の答えを待つあいだに替わる。答えは、あとから届く。
      const [BETSU, SORA] = [{ ja: 'べつ', romaji: 'Betsu' }, { ja: 'そら', romaji: 'Sora' }];
      const big = (at) => at.locator('main p.voice-figure').first().textContent();
      for (const [what, session, name] of [['別の人に', WHO({ id: 'a2', name: BETSU }), BETSU], ['同じ人が、また変えた名前に', WHO({ name: SORA }), SORA]]) {
        const slow = await account(browser);
        await until(() => read(slow), line('4位'));
        const answer = await hold(slow, '**/api/records/name');
        slow.api['records/name'] = named('つき', 'Tsuki');
        await edit(slow, 'つき', 'Tsuki');
        await Promise.all([slow.waitForRequest('**/api/records/name'), button(slow, '保存する').click()]);
        await ring(slow, session);
        await menu(slow).click();
        await sheet(slow).getByText(name.ja).waitFor();
        await slow.keyboard.press('Escape');
        await sheet(slow).waitFor({ state: 'detached' });
        const replied = slow.waitForResponse('**/api/records/name');
        answer();
        await replied;
        await still(slow);
        same(`待つあいだに、${what}替わっていたら、遅れた答えの名前は出さない`, [await until(() => big(slow), name.romaji), await slow.getByText('名前を変えました').count()], [name.romaji, 0]);
        quiet(slow, `待つあいだに、${what}`);
        await slow.context().close();
      }

      // 名前を決めずに入った人。
      const late = await account(browser, { session: WHO({ name: null }), api: { 'records/name': STOPPED, 'records/own': json(200, { runner: null, records: [], requests: [], notices: [] }) } });
      await button(late, 'はじめる').click();
      await field(late, '日本語名').fill('つき');
      await field(late, 'ローマ字').fill('Tsuki');
      await button(late, 'はじめる').click();
      await button(late, '名前は、あとで決める').click();
      await late.locator('[data-rows]').waitFor();
      await menu(late).click();
      await sheet(late).getByRole('link', { name: 'アカウント・設定' }).click();
      same('名前がまだの人には、はじめから欄を出す。やめるは、無い', [await until(() => button(late, '決める').count(), 1), await button(late, 'やめる').count(), await until(async () => (await heading(late).textContent()), 'まだ載っている記録はありません')], [1, 0, 'まだ載っている記録はありません']);
      late.api['records/name'] = named('つき', 'Tsuki');
      await field(late, '日本語名').fill('つき');
      await field(late, 'ローマ字').fill('Tsuki');
      await button(late, '決める').click();
      same('決めたら、いつもの形', await until(() => button(late, '名前を変える').count(), 1), 1);
      quiet(late, '名前がまだ');
    },

    async 'アカウント：申請で最初から公開するもの'(browser) {
      const page = await account(browser);
      const group = page.getByRole('region', { name: '申請で最初から公開するもの' });
      await group.waitFor();
      same('はじめは、4つとも、公開する', [await until(() => checked(page), [true, true, true, true]), await group.getByRole('checkbox').count()], [[true, true, true, true], 4]);
      const tab = await page.context().newPage();
      await firstGoto(tab, `${FRAME}/account`);
      await until(() => checked(tab), [true, true, true, true]);
      await box(page, 'ルート').click();
      await box(page, '聖遺物').focus();
      await page.keyboard.press('Space');
      same('押した物だけが替わる', await until(() => checked(page), [true, false, true, false]), [true, false, true, false]);
      // ほかのタブに出たら、保存に入っている（入る前に読み込み直すと、消える）。
      same('ほかのタブにも、すぐ出る', await until(() => checked(tab), [true, false, true, false]), [true, false, true, false]);
      await page.reload();
      await group.waitFor();
      same('端末に残る', await until(() => checked(page), [true, false, true, false]), [true, false, true, false]);
      // 続けて、速く押す。
      await box(page, '区間タイム').evaluate((el) => { el.click(); el.click(); el.click(); });
      same('続けて押しても、押した数のとおり', await until(() => checked(page), [false, false, true, false]), [false, false, true, false]);
      // ほかのタブで、別の項目を。
      await until(() => checked(tab), [false, false, true, false]);
      await box(tab, '鶴観の配置').click();
      same('ほかのタブで替えた分が、すぐ出る', await until(() => checked(page), [false, false, false, false]), [false, false, false, false]);
      await Promise.all([box(page, 'ルート').click(), box(tab, '聖遺物').click()]);
      const BOTH = [false, true, false, true];
      same('2つのタブで、別々の項目を替えても、どちらも残る', [await until(() => checked(page), BOTH), await until(() => checked(tab), BOTH)], [BOTH, BOTH]);
      await box(tab, 'ルート').click();
      same('ここで押した項目を、ほかのタブが替えても、すぐ出る', await until(() => checked(page), [false, false, false, true]), [false, false, false, true]);
      same('サーバーには、送らない', page.api.asked.filter((name) => /^sync|records\/(send|name)/.test(name)), []);
      quiet(page, '公開の選び');
      await page.context().close();

      // 端末に残せない。
      const full = await account(browser, { before: (p) => p.addInitScript(() => {
        for (const name of ['put', 'add']) {
          const write = IDBObjectStore.prototype[name];
          IDBObjectStore.prototype[name] = function (...all) { if (globalThis.isFull) throw new DOMException('いっぱい', 'QuotaExceededError'); return write.apply(this, all); };
        }
      }) });
      const ALL = [true, true, true, true];
      await until(() => checked(full), ALL);
      await full.evaluate(() => { globalThis.isFull = true; });
      await box(full, 'ルート').click();
      same('残せなければ、そう言って、もとに戻す', [await until(async () => (await full.getByText('変えられませんでした。もう一度、押してください。').count()) > 0, true), await until(() => checked(full), ALL)], [true, ALL]);
      await full.evaluate(() => { globalThis.isFull = false; });
      await box(full, 'ルート').click();
      const ONE = [true, false, true, true];
      await until(() => checked(full), ONE);
      await kept(full, 'publishChoices');
      await full.reload();
      same('残せるようになったら、残る', await until(() => checked(full).catch(() => null), ONE), ONE);
      await full.context().close();

      const none = await account(browser, { before: (p) => p.addInitScript(() => { IDBFactory.prototype.open = () => { throw new DOMException('開けない', 'SecurityError'); }; }) });
      same('保存が使えなければ、選びを見せずに、そう言う', [await until(() => none.getByText('この端末の保存を、いま使えません').count(), 1), await none.getByRole('main').getByRole('checkbox').count()], [1, 0]);
      quiet(none, '保存が使えない');
    },

    async 'アカウント：ログアウト・初めて開いたとき'(browser) {
      const page = await account(browser);
      await until(() => read(page), line('4位'));
      same('Discord は、ログインに使っていることだけ。外すボタンは無い', [await page.getByRole('region', { name: '連携' }).textContent(), await page.getByRole('region', { name: '連携' }).getByRole('button').count()], ['連携Discord ログインに使っています', 0]);
      await edit(page, 'つき', 'Tsuki');
      await button(page, 'ログアウト').click();
      await button(page, '入力を続ける').click();
      same('書きかけがあれば、尋ねる。やめれば、ログインも、そのまま', [await texts(page), page.api.asked.includes('session/sign-out')], [['つき', 'Tsuki'], false]);
      await button(page, 'ログアウト').click();
      await button(page, '消して移る').click();
      same('ログアウトしたら、入口へ', [await until(() => page.locator('[data-stage]').count(), 1), await cover(page).count(), await button(page, 'ログアウト').count()], [1, 0, 0]);
      quiet(page, 'ログアウト');
      await page.context().close();

      const free = await account(browser, { look: { mode: 'open' } });
      await until(() => read(free), line('4位'));
      await button(free, 'ログアウト').click();
      same('だれでも見られる形では、ログインの入口だけになる。焦点は、画面の中に残る', [await until(() => button(free, 'Discordでログイン').count(), 1), await box(free, 'ルート').count(), await until(() => free.evaluate(() => document.activeElement !== document.body), true)], [1, 0, true]);
      quiet(free, 'だれでも見られる形');

      const first = await account(browser, { look: { firsts: true } });
      const TOLD = '名前と、申請で公開するものを、ここで変えられます';
      same('初めて開いたら、できることを1文で言う', await until(async () => (await first.getByText(TOLD).count()) > 0, true));
      await until(() => read(first), line('4位'));
      await kept(first, 'firstTimes');
      await first.reload();
      await until(() => read(first), line('4位'));
      // 出る物は、画面と同じコマで出る（あとから出ることは無い）。
      await still(first);
      same('2度めは、言わない', await first.getByText(TOLD).count(), 0);
      quiet(first, '初めて開いた');
      await first.context().close();

      const passer = await account(browser, { session: NOBODY, look: { mode: 'open', firsts: true } });
      await button(passer, 'Discordでログイン').waitFor();
      await still(passer);
      const early = await passer.getByText(TOLD).count();
      await ring(passer, WHO());
      same('ログインの前は、言わない。入ったら、言う', [early, await until(async () => (await passer.getByText(TOLD).count()) > 0, true)], [0, true]);
      quiet(passer, 'ログインの前');
    },

    async 'アカウント：幅・字の大きさ・低い画面・動きを減らす・色をまとめて替える'(browser) {
      const LONG = { ja: 'か'.repeat(12), romaji: 'W'.repeat(16) };
      const wide = run('mine', 35_999_990, { who: ['me', 'other'], loadExcludedMs: 35_999_980, of: rules({ enkanomiya: true }, 'coop'), source: { site: 'src', id: 'abcd1234', low: true, mavuika: false } });
      wide.runners[1].name.romaji = 'M'.repeat(16);
      const MANY = Array.from({ length: 1233 }, (_, i) => run(`x${i}`, 60_000 + i, { of: wide.summary.rules }));
      /** @type {[string, object, boolean?][]} */
      const sizes = [['PC', { width: 1280 }], ['広いPC', { width: 1920 }], ['区切りの幅', { width: 768 }], ['スマホ', { width: 390, height: 780 }], ['320px', { width: 320, height: 640 }], ['字が2倍', { width: 390, height: 780 }, true], ['PCで、字が2倍', { width: 1280 }, true], ['横向き', { width: 740, height: 340 }], ['動きを減らす', { width: 390, height: 780, reducedMotion: 'reduce' }], ['色をまとめて替える', { width: 390, height: 780, forcedColors: 'active' }]];
      for (const [what, options, large] of sizes) {
        for (const { which, one, name } of [{ which: 'ふつう', one: MINE, name: NAME }, { which: '長い', one: wide, name: LONG }]) {
          const page = await account(browser, { ...options, session: WHO({ name }), api: { 'records/own': own(mine(one)), 'records/shown': whole(...(one === wide ? MANY : OTHERS), one) } });
          if (large) await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
          same(`${what} ${which}：読める`, await until(async () => (await read(page))?.startsWith(HOLD), true));
          for (const editing of [false, true]) {
            const at = `${what} ${which}${editing ? '（直している）' : ''}`;
            if (editing) await edit(page);
            await still(page);
            await page.waitForFunction(() => document.fonts.status === 'loaded'); // 代わりの書体では、幅が違う
            same(`${at}：横に、はみ出さない`, await until(() => overflow(page), 0), 0);
            const odd = await page.evaluate(() => {
              const shown = [...document.querySelectorAll('main button, main input, main p, main h2, main label')].filter((el) => el.checkVisibility() && !el.closest('.sr-only'));
              return { small: shown.filter((el) => el.matches('button, label') && el.closest('label, button') === el && !el.htmlFor && el.getBoundingClientRect().height < 34).map((el) => el.textContent), cut: shown.filter((el) => el.matches('p, h2, button, label') && el.scrollWidth > el.clientWidth + 1).map((el) => el.textContent) };
            });
            same(`${at}：押せる物は低くならず、字は切れない`, odd, { small: [], cut: [] });
          }
          same(`${what} ${which}：順位は1行で、1行の中の物は、どれも枠に収まる`, await page.evaluate(() => {
            const rank = document.querySelector('main p.voice-rank');
            const figure = document.createRange();
            figure.selectNodeContents([...rank.childNodes].find((one) => one.nodeType === Node.TEXT_NODE));
            const edge = rank.parentElement.getBoundingClientRect().right - 2;
            return [figure.toString(), new Set([...figure.getClientRects()].map(({ top }) => Math.round(top))).size, [...rank.parentElement.querySelectorAll('*')].filter((el) => !el.closest('.sr-only') && el.getBoundingClientRect().right > edge).map((el) => el.textContent)];
          }), [which === '長い' ? '1234' : '4', 1, []]);
          const rows = (selector) => page.evaluate((s) => { const tops = [...document.querySelectorAll(s)].map((el) => Math.round(el.getBoundingClientRect().top / 8)); return [...new Set(tops)].map((top) => tops.filter((one) => one === top).length); }, selector);
          const four = await rows('main [role=checkbox], main input[type=checkbox]');
          same(`${what} ${which}：4つの選びは、1つだけ次の行に残らない（${four}）`, four.length === 4 || new Set(four).size === 1);
          same(`${what} ${which}：やめると保存するは、同じ行に並ぶ`, await page.evaluate(() => { const [quit, save] = ['やめる', '保存する'].map((name) => [...document.querySelectorAll('main button')].find((el) => el.textContent === name).getBoundingClientRect()); return save.left > quit.left && Math.abs(save.top + save.height / 2 - quit.top - quit.height / 2) < 4; }));
          const faces = await page.evaluate(() => [...(document.querySelector('main [role=img]')?.children ?? [])].map((el) => Math.round(el.getBoundingClientRect().width)));
          same(`${what} ${which}：4人の顔が、つぶれない`, [faces.length, faces.every((width) => width >= 32)], [4, true]);
          if (options.forcedColors && (await page.evaluate(() => matchMedia('(forced-colors: active)').matches))) {
            same('色をまとめて替える設定でも、主役の1行に、枠が残る', await page.evaluate(() => getComputedStyle(document.querySelector('main [role=img]').parentElement).borderTopWidth), '2px');
          }
          quiet(page, `${what} ${which}`);
          await page.context().close();
        }
      }
      // キーだけで、終わりまで。焦点のある物は、隠れない。
      const keys = await account(browser, { width: 390, height: 600 });
      await until(() => read(keys), line('4位'));
      await until(() => keys.getByRole('checkbox').count(), ITEMS.length); // 1行とは、別に届く
      await button(keys, '名前を変える').focus();
      const walked = [];
      for (let i = 0; i < 6; i++) {
        walked.push([await focused(keys), (await shownOf(keys)) > 0.9]);
        await keys.keyboard.press(engine() === 'webkit' ? 'Alt+Tab' : 'Tab');
      }
      same('キーで、上から順に回れる', walked, [['名前を変える', true], ...ITEMS.map((name) => [name, true]), ['ログアウト', true]]);
    },
  };
}
