// 管理者の、記録・利用者の画面（DK-0226〜）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物。サーバーは作り物：替える列は、本物の文（records/moderate.ts・records/runners.ts）と同じだけ替える。
import { recordSummary, splitContent } from '@eliterundb/domain';
import { asked, Book, contentOf, film, PAGE, TUBE, uuid } from './look-requests.mjs';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();
const outline = (content) => { const parts = splitContent(content); return { summary: recordSummary(parts), description: parts.description, link: parts.link }; };
const plain = ({ id, name }) => ({ id, name });

/** 走者1人。old：名前が、直す前のものに戻っているか。 */
const runner = (n, more = {}) => ({ id: uuid('b', n), name: { ja: `走る人${n}`, romaji: `Runner ${n}` }, accountId: `w${n}`, seat: false, old: false, ...more });
/** 記録1件。who：だれの（番号）。old：中身が、直す前のものに戻っているか。at：何日前に載ったか。 */
const record = (n, who = n, { at = n, content = {}, hidden = false, dropped = null, ...more } = {}) => ({
  id: uuid('c', n), who, n, revision: 1, published: NOW - at * DAY, changed: NOW - at * DAY, shownAt: null, hiddenAt: hidden ? NOW - at * DAY + MINUTE : null, dropped: dropped && { at: NOW - DAY, dueAt: NOW + 6 * DAY, erasing: false, ...dropped }, old: false, source: null, content: contentOf(n, content), ...more,
});

/** 作り物の、記録と走者の入れ物。requests：待っている申請（直す申請は、記録と同じ番号）。page：1人の一覧の、1枚の数。 */
class Shelf extends Book {
  constructor(shelf, { runners = [], requests = [], page = 50, piece = 500 } = {}) {
    super(requests);
    const known = new Map(runners.map((one) => [Number(one.id.slice(1)), one]));
    for (const { who } of shelf) if (!known.has(who)) known.set(who, runner(who));
    Object.assign(this, { shelf: [...shelf], people: known, page, piece, clock: NOW, version: 1, moving: 0 });
  }
  tick() {
    return (this.clock += 1000);
  }
  at(id) {
    return this.shelf.find((one) => one.id === id);
  }
  person(id) {
    return [...this.people.values()].find((one) => one.id === id);
  }
  of(who) {
    return this.shelf.filter((one) => one.who === who).sort((a, b) => b.published - a.published || (a.id < b.id ? 1 : -1));
  }
  /** 直す申請を、受けた。 */
  ask(n) {
    this.all.push({ ...asked(n, { record: {} }), id: uuid('c', n) });
  }
  isFixing(id) {
    return this.all.some((one) => one.id === id && one.declined === null);
  }
  /** ほかの端末で、中身を直した。 */
  fix(id, content) {
    const one = this.at(id);
    Object.assign(one, { revision: one.revision + 1, changed: Math.max(this.tick(), one.changed + 1), old: false, content: contentOf(one.n, content) });
  }
  hide(one) {
    if (one.hiddenAt === null) one.hiddenAt = Math.max(this.tick(), (one.shownAt ?? 0) + 1);
  }
  erase(id) {
    this.shelf = this.shelf.filter((one) => one.id !== id);
    this.all = this.all.filter((one) => one.id !== id);
  }
  /** 載っている記録の一覧の、1枚（サーバーの records/shown-list.ts）。 */
  list(after, json) {
    const [at, version] = after === null ? [0, this.version] : after.split('.').map(Number);
    if (this.moving > 0 && after !== null) { this.moving -= 1; this.version += 1; }
    if (version !== this.version) return json(200, { refused: 'changed' });
    const all = this.shelf.filter((one) => one.hiddenAt === null && one.dropped === null).sort((a, b) => b.published - a.published || (a.id < b.id ? 1 : -1));
    const some = all.slice(at, at + this.piece);
    const records = some.map((one) => ({ id: one.id, runners: [plain(this.people.get(one.who))], publishedAt: one.published, loadExcludedMs: null, source: one.source, summary: outline(one.content).summary }));
    return json(200, { records, costs: { characters: {}, weapons: {} }, after, next: at + some.length < all.length ? `${at + some.length}.${this.version}` : null });
  }
  does(json, write = () => {}) {
    const IN = { shown: (one) => one.dropped === null && one.hiddenAt === null, hidden: (one) => one.dropped === null && one.hiddenAt !== null, dropped: (one) => one.dropped !== null };
    const state = (one) => ({ id: one.id, revision: one.revision, publishedAt: one.published, changedAt: one.changed, hidden: one.hiddenAt !== null, dropped: one.dropped });
    const log = (action, one) => write(action, { accountId: this.people.get(one.who ?? Number(one.id.slice(1)))?.accountId ?? null, subject: `${one.who === undefined ? 'runner' : 'record'}:${one.id}` });
    const twins = (id, who, content) => {
      const same = (one) => (one.content.video.id ?? one.content.video.url) === (content.video.id ?? content.video.url);
      return [...this.shelf.filter((one) => one.id !== id && one.who !== who && same(one)).map((one) => ({ kind: 'record', id: one.id })), ...this.all.filter((one) => one.id !== id && this.at(one.id) === undefined && same(one)).map((one) => ({ kind: 'request', id: one.id }))].slice(0, 20);
    };
    return {
      ...super.does(json),
      'records/one': async (_, query) => {
        const id = query.get('id');
        await this.slow[id];
        const [one, request] = [this.at(id), this.find(id)];
        if (one === undefined && request === undefined) return json(200, { refused: 'gone' });
        const who = one === undefined ? null : this.people.get(one.who);
        const isHidden = one !== undefined && one.hiddenAt !== null;
        return json(200, {
          source: one?.source ?? null, owner: who === null ? request.owner : { accountId: who.accountId, runner: plain(who) }, sameVideo: twins(id, one?.who, (one ?? request).content),
          outdated: isHidden ? one.old : false, nameOutdated: who !== null && (isHidden || request !== undefined) ? who.old : false,
          record: one === undefined ? null : { ...state(one), content: one.content },
          request: request === undefined ? null : { id, revision: request.revision, askedAt: request.askedAt, declined: request.declined, fixes: request.record !== null, content: request.content, route: null },
        });
      },
      'records/hide': ({ id }) => {
        const one = this.at(id);
        if (one === undefined) return json(200, { refused: 'gone' });
        if (one.hiddenAt === null) log('record-hide', one);
        this.hide(one);
        return json(200, { hidden: true });
      },
      'records/show': ({ id, revision }) => {
        const one = this.at(id);
        if (one === undefined) return json(200, { refused: 'gone' });
        if (one.hiddenAt === null) return json(200, { shown: true });
        if (one.revision !== revision) return json(200, { refused: 'changed' });
        if (this.isFixing(id)) return json(200, { refused: 'waiting' });
        const at = Math.max(this.tick(), one.hiddenAt + 1, one.changed + 1);
        Object.assign(one, { shownAt: at, changed: at, hiddenAt: null, old: false });
        log('record-show', one);
        return json(200, { shown: true });
      },
      'records/erase': ({ id }) => {
        const one = this.at(id);
        if (one === undefined) return json(200, { refused: 'gone' });
        log('record-erase', one);
        this.erase(id);
        return json(200, { erased: true });
      },
      'runners/hidden': () => {
        const all = [...this.people.entries()].flatMap(([who, one]) => { const hidden = this.of(who).filter(IN.hidden); return hidden.length === 0 ? [] : [{ runner: plain(one), accountId: one.accountId, hidden: hidden.length, latest: Math.max(...hidden.map(({ hiddenAt }) => hiddenAt)), nameOutdated: one.old }]; }).sort((a, b) => b.latest - a.latest);
        return json(200, { runners: all.slice(0, 200), total: all.length });
      },
      'runners/records': (_, query) => {
        const one = this.person(query.get('id'));
        if (one === undefined) return json(200, { refused: 'gone' });
        const all = this.of(Number(one.id.slice(1)));
        const [at, last] = query.get('after')?.split(':') ?? [Infinity, ''];
        const left = all.filter(IN[query.get('state')]).filter(({ published, id }) => published < Number(at) || (published === Number(at) && id < last));
        const some = left.slice(0, this.page);
        const totals = Object.fromEntries(Object.entries(IN).map(([name, is]) => [name, all.filter(is).length]));
        return json(200, {
          runner: plain(one), accountId: one.accountId, seat: one.seat, nameOutdated: totals.hidden === 0 ? false : one.old, totals,
          records: some.map((it) => ({ ...state(it), ...outline(it.content), hiddenAt: it.hiddenAt, fixing: this.isFixing(it.id) })),
          next: left.length > some.length ? `${some.at(-1).published}:${some.at(-1).id}` : null,
        });
      },
      'runners/hide': ({ id }) => {
        const one = this.person(id);
        if (one === undefined) return json(200, { refused: 'gone' });
        const some = this.of(Number(id.slice(1))).filter(({ hiddenAt }) => hiddenAt === null);
        if (some.length > 0) log('runner-hide', one);
        const at = Math.max(this.tick(), ...some.map(({ shownAt }) => (shownAt ?? 0) + 1));
        for (const it of some) it.hiddenAt = at;
        return json(200, { hidden: some.length });
      },
      'runners/name': ({ id, seen, name }) => {
        const one = this.person(id);
        if (one === undefined) return json(200, { refused: 'gone' });
        if (one.name.ja !== seen.ja || one.name.romaji !== seen.romaji) return json(200, { refused: 'changed' });
        if (one.name.ja !== name.ja || one.name.romaji !== name.romaji) { log('runner-rename', one); Object.assign(one, { name, old: false }); }
        return json(200, { renamed: plain(one) });
      },
    };
  }
}

export function recordChecks({ admin, same, until, still, quiet, overflow, y, json }) {
  const { Desk, enter, pass, button, focused, told, fails, calm, twice, lost, SIZES, WHO } = admin;
  /** 入れ物を付けて、開く。at：画面の `?`。載っている記録の一覧の答えは、`page.book.listing` で替える（'cut' は、届かない）。 */
  async function look(browser, shelf, { at = '', path = `/admin/records${at}`, desk: more, before, runners, requests, page: size, piece, ...options } = {}) {
    const book = new Shelf(shelf, { runners, requests, page: size, piece });
    const desk = new Desk({ until: NOW + 60 * MINUTE, ...more });
    Object.assign(desk.does, book.does(json, (action, one) => desk.write(action, one)));
    const listed = [];
    const page = await enter(browser, path, {
      desk,
      ...options,
      before: async (p, context) => {
        await context.route(`${TUBE}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE }).catch(() => {}));
        await context.route('**/api/records/shown**', async (route) => {
          const after = new URL(route.request().url()).searchParams.get('after');
          listed.push(after);
          const answer = (await book.listing?.(after)) ?? book.list(after, json);
          await (answer === 'cut' ? route.abort() : route.fulfill(answer)).catch(() => {});
        });
        await before?.(p, context);
      },
    });
    return Object.assign(page, { book, listed });
  }
  const timeOf = ({ timing: { totalMs } }) => `${Math.floor(totalMs / MINUTE)}:${String(Math.floor(totalMs / 1000) % 60).padStart(2, '0')}.${String(Math.floor(totalMs / 10) % 100).padStart(2, '0')}`;
  const time = (n) => timeOf(contentOf(n));
  /** いま前に出ている面。 */
  const face = (page) => page.locator('main section[aria-label]:not([hidden]):not([hidden] *)').first();
  const head = (page) => face(page).getByRole('heading', { level: 1 });

  const code = (n) => uuid('c', n);
  const who = (n) => uuid('b', n);
  /** 前に出ている面の、見出し・様子・いちばん大きいボタン。 */
  const now = async (page) => [await head(page).textContent(), await face(page).locator('[data-record] [role=status]').last().textContent(), await turn(page).textContent()];
  /** 「隠す」と「また見せる」は、同じボタン。 */
  const turn = (page) => face(page).locator('[data-record]').getByRole('button', { name: /^(隠す|また見せる)$/ });
  const opened = async (page, n, hidden = false, name = `走る人${n}`) => {
    const want = [`${name}　${time(n)}`, hidden ? '隠してあります' : '載っています', hidden ? 'また見せる' : '隠す'];
    same(`${name}の記録が、開いている`, await until(() => now(page).catch(() => null), want), want);
    await calm(page);
  };
  const rows = (page, name) => face(page).getByRole('list', { name, exact: true }).getByRole('listitem');
  const row = (page, n) => face(page).getByRole('listitem').filter({ has: page.getByRole('link', { name: new RegExp(`(^|\\s)${time(n).replace('.', '\\.')}$`) }) });
  const act = (page, n, what) => row(page, n).getByRole('button', { name: `${time(n)} の記録を${what}`, exact: true });
  const tab = (page, name) => face(page).getByRole('radio', { name: new RegExp(`^${name}`) });
  /** 分けを替える（選ぶ丸は、札の下に隠れている）。 */
  const choose = async (page, name) => { await face(page).locator('label').filter({ hasText: name }).click(); await until(() => tab(page, name).isChecked(), true); };
  const tabs = (page) => face(page).locator('fieldset label').evaluateAll((all) => all.map((one) => one.textContent));
  const field = (page) => page.getByRole('textbox', { name: '走者の名前・タイム・動画・記録の番号' });
  const sure = (page, name) => page.getByRole('dialog', { name, exact: true });
  /** 窓の中の行。役割で探した窓の中を、allTextContents や evaluateAll でまとめて読むと、Firefox では、ページごと落ちる。 */
  const linesIn = (ask) => ask.evaluate((el) => [...el.querySelectorAll('li')].map((one) => one.textContent));
  const said = (page, name) => page.desk.said.filter(([what]) => what === name).map(([, body]) => body);
  const count = async (page, name, want) => until(() => rows(page, name).count(), want);
  const SHOWN = '載っている記録';
  const HIDDEN = '隠してある人';
  const ERASE = 'この記録を消しますか';
  const ERASED = 'この記録を、消しました';
  /** 1件の、操作の面。 */
  const DEED = 'いまの様子と操作';
  /** 隠れているか・取り下げてあるか・名前を、サーバーの今と、くらべる。 */
  const stateOf = (page, n) => { const one = page.book.at(code(n)); return one === undefined ? 'gone' : one.hiddenAt !== null; };

  /** 100 手。1件・1人へは、番号を打って、開く（読み込み直さない：前の面の分と、取り違えないか）。 */
  async function shuffle(browser, first) {
    let seed = first;
    const dice = (n) => { seed = (seed * 1103515245 + 12345) % 2147483648; return Math.floor((seed / 2147483648) * n); };
    const shelf = Array.from({ length: 60 }, (_, i) => record(i + 1, (i % 4) + 1, { hidden: i % 5 === 0 }));
    const page = await look(browser, shelf, { page: 6 });
    const { book, desk } = page;
    const wrong = [];
    const counts = {};
    /** 押したときに見えていた物と、送った本文・サーバーの今が、合うか。 */
    const check = (what, sent, want) => { counts[what] = (counts[what] ?? 0) + 1; if (JSON.stringify(sent) !== JSON.stringify(want)) wrong.push([what, sent, want]); };
    const last = () => desk.said.at(-1);
    const sent = async (before) => until(() => desk.said.length > before, true);
    const visit = async (id, kind) => {
      await page.getByRole('navigation', { name: '管理者の画面' }).getByRole('link', { name: '記録・利用者' }).click();
      await field(page).fill(id);
      await calm(page);
      await face(page).getByRole('link', { name: `番号 ${id} の${kind}を開く` }).click();
    };
    for (let i = 0; i < 100; i++) {
      const alive = book.shelf;
      const one = alive[dice(alive.length)];
      const before = desk.said.length;
      const how = dice(10);
      if (how < 6) {
        // 1件の画面で。
        await visit(one.id, '記録');
        const title = () => head(page).textContent();
        await until(title, `${book.people.get(one.who).name.ja}　${time(one.n)}`);
        if (dice(4) === 0) book.fix(one.id, { description: `直した${i}` }); // 見ているあいだに
        const seenAs = await turn(page).textContent();
        if (how === 5 && alive.length > 20) {
          await calm(page);
          await button(page, 'この記録を消す').click();
          await calm(page);
          await button(sure(page, ERASE), '消す').click();
          await sent(before);
          check('消す', [last(), book.at(one.id)], [['records/erase', { id: one.id }], undefined]);
          continue;
        }
        const { revision } = book.at(one.id);
        await calm(page);
        await turn(page).click();
        await sent(before);
        const [name, body] = last();
        check(seenAs, [name, body.id], [seenAs === '隠す' ? 'records/hide' : 'records/show', one.id]);
        const wasSeen = body.revision === undefined || body.revision === revision; // 見えていた番号が古ければ、見せない
        const isHidden = book.at(one.id).hiddenAt !== null;
        const word = isHidden ? '隠してあります' : '載っています';
        check('様子', [await until(async () => (await now(page))[1], word), isHidden], [word, seenAs === '隠す' || !wasSeen]);
        continue;
      }
      // 1人の画面で。
      await visit(uuid('b', one.who), '走者');
      const person = book.people.get(one.who);
      await until(() => head(page).textContent(), `${person.name.ja}（${person.name.romaji}）`);
      const mine = book.of(one.who).filter((it) => it.hiddenAt === null);
      if (how < 8 && mine.length > 0) {
        const it = mine[dice(Math.min(6, mine.length))];
        await calm(page);
        await act(page, it.n, '隠す').click();
        await sent(before);
        await act(page, it.n, '見せる').waitFor();
        check('行', [last(), book.at(it.id).hiddenAt !== null, (await tabs(page))[0]], [['records/hide', { id: it.id }], true, `載っている ${mine.length - 1}`]);
      } else if (how === 8) {
        await calm(page);
        await button(page, '名前を直す').click();
        const name = { ja: `名前${i}`, romaji: person.name.romaji };
        const seenName = { ...person.name };
        await page.getByRole('textbox', { name: '日本語名', exact: true }).fill(name.ja);
        await calm(page);
        await button(page, 'この名前に直す').click();
        await sent(before);
        await until(() => head(page).textContent(), `${name.ja}（${name.romaji}）`);
        check('名前', [last(), book.people.get(one.who).name], [['runners/name', { id: person.id, seen: seenName, name }], name]);
      } else if (how === 9 && mine.length > 0) {
        await calm(page);
        await button(page, 'まとめて隠す').click();
        const ask = sure(page, `この人の記録を、${mine.length}件 まとめて隠しますか`);
        await calm(page);
        await button(ask, 'まとめて隠す').click();
        await ask.waitFor({ state: 'detached' });
        check('まとめて', [last(), book.of(one.who).every(({ hiddenAt }) => hiddenAt !== null)], [['runners/hide', { id: person.id }], true]);
      }
    }
    same('送った番号も、中身の番号も、見えていた物。様子は、サーバーと合う', wrong, []);
    same('どの操作も、何度も押した', Object.entries(counts).filter(([, n]) => n < 5), []);
    quiet(page, 'でたらめ');
  }

  return {
    async '記録：探して、開いて、隠す'(browser) {
      const shelf = [...Array.from({ length: 1040 }, (_, i) => record(i + 1, (i % 90) + 1)), record(2000, 200, { at: 3000, content: { video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } } })];
      const page = await look(browser, shelf, { runners: [runner(200, { name: { ja: 'かなで', romaji: 'Kanade' } })] });
      await count(page, SHOWN, 50);
      same('開いたら、新しく載った順に。読むのは、はじめの1枚だけ', [(await rows(page, SHOWN).first().textContent()).startsWith(`走る人1　${time(1)} 400EE PuI · Solo・加護なし・2026年12月15日に走った・動画 ${film(1)}・`), page.listed, await page.title()], [true, [null], '管理者の記録・利用者 - EliteRunDB']);
      await face(page).getByRole('button', { name: /^続きを出す/ }).click();
      same('続きは、押すと出る', await count(page, SHOWN, 100), 100);
      await field(page).fill('カナデ');
      same('ひらがなの名前を、カタカナで。打ったら、古い分まで読む', [await count(page, SHOWN, 1), await rows(page, SHOWN).first().getByRole('link').first().textContent(), page.listed.length], [1, `かなで　${time(2000)}`, 4]);
      for (const [what, typed, want] of [['ローマ字', 'kanade', 1], ['タイムのはじめ', '20:07', 1], ['タイムと名前', `走る人7 ${time(7)}`, 1], ['動画の住所', `https://youtu.be/${film(33)}?t=5`, 1], ['記録の番号', code(44), 1], ['走者の番号', who(200), 1], ['名前の一部', '走る人88', 11], ['無い', 'いない人', 0]]) {
        await field(page).fill(typed);
        same(`${what}：「${typed}」`, await count(page, SHOWN, want), want);
      }
      same('無ければ、どこを見るかを言う', await face(page).getByText('載っている記録には、ありません。', { exact: false }).count(), 1);
      await field(page).fill('https://www.twitch.tv/videos/1');
      same('YouTube でない動画は、住所では探せないと言う', await face(page).getByText('YouTube でない動画は、住所では探せません。', { exact: false }).count(), 1);
      same('打った言葉は、住所に残さない', await page.evaluate(() => location.search), '');

      await field(page).fill('走る人5');
      await count(page, SHOWN, 50);
      await face(page).getByRole('button', { name: /^続きを出す/ }).click();
      await count(page, SHOWN, 100);
      await row(page, 545).getByRole('link').first().scrollIntoViewIfNeeded();
      const before = await y(page);
      await calm(page);
      await row(page, 545).getByRole('link').first().click();
      await opened(page, 545, false, '走る人5');
      same('1件は、頭から。焦点は、その面に', [await y(page), await focused(page), await page.evaluate(() => location.search)], [0, '1件の記録', `?record=${code(545)}`]);
      await calm(page);
      await turn(page).click();
      await until(() => turn(page).textContent(), 'また見せる');
      same('隠すのは、押してすぐ。同じ所が「また見せる」に替わり、焦点は、その面に', [await now(page), said(page, 'records/hide'), await until(() => focused(page), DEED), stateOf(page, 545)], [[`走る人5　${time(545)}`, '隠してあります', 'また見せる'], [{ id: code(545) }], DEED, true]);
      await calm(page);
      await face(page).getByRole('link', { name: '記録・利用者' }).click();
      same('戻ると、探した言葉も、出した数も、そのまま。隠した1件だけが、無い', [await field(page).inputValue(), await until(() => row(page, 545).count(), 0), await count(page, SHOWN, 100)], ['走る人5', 0, 100]);
      same('見ていた所に、戻る', Math.abs((await until(async () => Math.abs((await y(page)) - before) < 120, true).then(() => y(page))) - before) < 120, true);
      await page.goForward();
      await opened(page, 545, true, '走る人5');
      await turn(page).click();
      await until(() => turn(page).textContent(), '隠す');
      same('見せるのは、見えていた中身の番号で', [said(page, 'records/show'), stateOf(page, 545)], [[{ id: code(545), revision: 1 }], false]);
      await page.goBack();
      same('また見せた1件は、読み直すと、戻っている', await until(() => row(page, 545).count(), 1), 1);
      quiet(page, '探す');
    },

    async '記録：1人'(browser) {
      const mine = [...Array.from({ length: 120 }, (_, i) => record(i + 1, 1)), record(201, 1, { hidden: true }), record(202, 1, { hidden: true, old: true }), record(301, 1, { dropped: {} })];
      const page = await look(browser, [...mine, record(400, 2), record(401, 3)], { at: `?runner=${who(1)}`, runners: [runner(1, { old: true }), runner(2, { accountId: null }), runner(3, { seat: true })] });
      await count(page, SHOWN, 50);
      same('だれかと、3つの分けの数', [await head(page).textContent(), await tabs(page), await face(page).getByText('名前が、管理者が直す前のものに、戻っています。', { exact: false }).count()], ['走る人1（Runner 1）', ['載っている 120', '隠してある 2', '取り下げてある 1'], 1]);
      for (const want of [100, 120]) {
        await calm(page);
        await button(page, 'もっと古い分を読む').click();
        same(`続きを読む（${want}件）`, await count(page, SHOWN, want), want);
      }
      same('終わりまで読めば、続きの操作は無い', await button(page, 'もっと古い分を読む').count(), 0);
      const place = async () => (await row(page, 3).boundingBox()).y;
      await calm(page);
      await act(page, 3, '隠す').scrollIntoViewIfNeeded();
      await calm(page);
      const was = await place();
      await act(page, 3, '隠す').dblclick();
      await act(page, 3, '見せる').waitFor();
      await still(page);
      same('行から、じかに隠せる。続けて2度押しても、見せ直さない。行は、動かない', [stateOf(page, 3), said(page, 'records/show'), await place(), await tabs(page)], [true, [], was, ['載っている 119', '隠してある 3', '取り下げてある 1']]);
      await calm(page);
      await act(page, 5, '隠す').click();
      await act(page, 5, '見せる').waitFor();
      await calm(page);
      await act(page, 3, '見せる').click();
      await act(page, 3, '隠す').waitFor();
      same('同じ所で、また見せられる', [stateOf(page, 3), stateOf(page, 5), said(page, 'records/show')], [false, true, [{ id: code(3), revision: 1 }]]);
      await calm(page);
      await row(page, 5).getByRole('link').click();
      await opened(page, 5, true, '走る人1');
      await face(page).getByRole('link', { name: 'この人の記録' }).click();
      same('1件から戻ると、読み足した分は、そのまま。隠した行は、もう無い', [await count(page, SHOWN, 119), await row(page, 5).count(), await until(() => focused(page), '走者の記録')], [119, 0, '走者の記録']);
      await choose(page, '隠してある');
      same('隠してある分は、1件を開いてから見せる：行に、操作は無い', [await count(page, '隠してある記録', 3), await rows(page, '隠してある記録').getByRole('button').count(), (await row(page, 5).textContent()).includes('に隠した')], [3, 0, true]);
      await choose(page, '取り下げてある');
      same('取り下げてある分', [await count(page, '取り下げてある記録', 1), (await row(page, 301).textContent()).includes('に取り下げた')], [1, true]);
      for (const [n, want] of [[2, 'アカウントなし'], [3, '本人は、まだ入っていません']]) {
        await page.goto(page.url().replace(/runner=\w+/, `runner=${who(n)}`));
        same(`${want}を、言う`, await face(page).getByText(want).waitFor().then(() => true), true);
      }
      await page.goto(page.url().replace(/runner=\w+/, `runner=${who(9)}`));
      same('いない番号', await face(page).getByText(`番号 ${who(9)} の走者は、いません`).waitFor().then(() => true), true);
      quiet(page, '1人');
    },

    async '記録：まとめて隠す・名前を直す'(browser) {
      const page = await look(browser, [...[1, 2, 3].map((n) => record(n, 1)), record(4, 1, { hidden: true }), record(5, 1, { dropped: {} }), record(6, 2)], { at: `?runner=${who(1)}`, runners: [runner(1, { old: true })] });
      await count(page, SHOWN, 3);
      await calm(page);
      await button(page, 'まとめて隠す').click();
      const ask = sure(page, 'この人の記録を、3件 まとめて隠しますか');
      same('押す前に、数と、取り下げてある分・これから載る分のことを言う', await linesIn(ask), ['走る人1 の、載っている 3件を隠します。すぐに、だれにも見えなくなります。', '本人が取り下げてある 1件も、隠します。', 'これから載る記録と、確認待ちの申請には、効きません。', '本人に、隠したことを知らせます。まとめて見せることは、できません。見せるときは、1件ずつです。']);
      await calm(page);
      await button(ask, 'まとめて隠す').click();
      await told(page, '4件を、隠しました');
      same('その人の分だけ、全部', [await until(() => tabs(page), ['載っている 0', '隠してある 4', '取り下げてある 1']), [1, 2, 3, 4, 5, 6].map((n) => stateOf(page, n)), said(page, 'runners/hide')], [['載っている 0', '隠してある 4', '取り下げてある 1'], [true, true, true, true, true, false], [{ id: who(1) }]]);

      await calm(page);
      await button(page, '名前を直す').click();
      const [ja, romaji] = ['日本語名', 'ローマ字'].map((name) => page.getByRole('textbox', { name, exact: true }));
      same('開くと、いまの名前が入っている。焦点は、はじめの欄', [await ja.inputValue(), await romaji.inputValue(), await until(() => ja.evaluate((el) => el === document.activeElement), true)], ['走る人1', 'Runner 1', true]);
      await ja.fill('あ'.repeat(13));
      await ja.press('Enter');
      same('形が合わなければ、送らない', [await face(page).getByText('12文字までにしてください').count(), said(page, 'runners/name')], [1, []]);
      await ja.fill('正しい名前');
      await row(page, 1).count();
      await choose(page, '隠してある');
      await calm(page);
      await row(page, 1).getByRole('link').click();
      await opened(page, 1, true, '走る人1');
      await page.goBack();
      same('1件を見て、戻っても、書きかけは残る', await ja.inputValue(), '正しい名前');
      await calm(page);
      await face(page).getByRole('link', { name: '記録・利用者' }).click();
      await field(page).waitFor();
      await page.goBack();
      same('はじめの面まで戻っても、残る', await ja.inputValue(), '正しい名前');
      await page.getByRole('link', { name: '運用', exact: true }).click();
      same('ほかの画面へ移るなら、尋ねる', await sure(page, '入力の途中です').waitFor().then(() => true), true);
      await calm(page);
      await button(page, '入力を続ける').click();
      await sure(page, '入力の途中です').waitFor({ state: 'detached' });
      page.book.person(who(1)).name = { ja: '本人が替えた', romaji: 'Mine' };
      await calm(page);
      await button(page, 'この名前に直す').click();
      await told(page, '名前が、ほかで変わっていました。');
      same('見えていた名前と違っていたら、直さない', [await until(() => head(page).textContent(), '本人が替えた（Mine）'), await ja.inputValue(), page.book.person(who(1)).name.ja, await face(page).getByText('いまの名前が、変わりました。', { exact: false }).count()], ['本人が替えた（Mine）', '正しい名前', '本人が替えた', 1]);
      await calm(page);
      await button(page, 'この名前に直す').click();
      await told(page, '名前を直しました');
      same('見てから押せば、直る。送るのは、見えていた名前と、新しい名前', [await until(() => head(page).textContent(), '正しい名前（Runner 1）'), said(page, 'runners/name'), await until(() => focused(page), '名前を直す'), await until(() => face(page).getByText('直す前のものに、戻っています', { exact: false }).count(), 0)], ['正しい名前（Runner 1）', [{ id: who(1), seen: { ja: '走る人1', romaji: 'Runner 1' }, name: { ja: '正しい名前', romaji: 'Runner 1' } }, { id: who(1), seen: { ja: '本人が替えた', romaji: 'Mine' }, name: { ja: '正しい名前', romaji: 'Runner 1' } }], '名前を直す', 0]);
      quiet(page, 'まとめて');
    },

    async '記録：1件の、いまの様子'(browser) {
      const src = { site: 'src', id: 'abcd1234', low: false, mavuika: false };
      const shelf = [record(1, 1, { hidden: true, old: true }), record(2, 2, { hidden: true, old: null }), record(3, 3, { hidden: true }), record(4, 4, { hidden: true }), record(5, 5, { dropped: {} }), record(6, 6, { source: src }), record(7, 7), record(8, 8, { content: { video: { kind: 'youtube', id: film(7), startMs: null } } })];
      const requests = [asked(50), asked(51, { declined: { at: NOW - DAY, for: 'time' } })];
      const page = await look(browser, shelf, { at: `?record=${code(1)}`, runners: [runner(3, { old: true })], requests });
      page.book.ask(4);
      const go = async (id) => { await page.goto(page.url().replace(/record=\w+/, `record=${id}`)); await head(page).waitFor(); };
      const WARN = 'このまま、見せますか';
      const risks = { 1: '中身が、管理者が直す前のものに、戻っています。', 2: '中身が、管理者が直す前のものに戻っているかは、分かりません。', 3: '名前が、管理者が直す前のものに、戻っています。' };
      for (const [n, risk] of Object.entries(risks)) {
        await go(code(n));
        await opened(page, Number(n), true);
        same(`${n}：見せる前に、言う`, await face(page).getByText(risk, { exact: false }).count(), 1);
        await calm(page);
        await turn(page).click();
        const ask = sure(page, WARN);
        same(`${n}：押しても、もう1度、確かめる`, [(await ask.getByRole('listitem').first().textContent()).startsWith(risk), said(page, 'records/show').length], [true, 0]);
        await calm(page);
        await button(ask, 'やめる').click();
        await ask.waitFor({ state: 'detached' });
      }
      same('名前を直す所へ、行ける', await face(page).getByRole('link', { name: 'この人の名前を直す' }).getAttribute('href'), `/admin/records?runner=${who(3)}`);
      await calm(page);
      await turn(page).click();
      await calm(page);
      await button(sure(page, WARN), '見せる').click();
      await until(() => turn(page).textContent(), '隠す');
      same('確かめてからなら、見せられる', [said(page, 'records/show'), stateOf(page, 3)], [[{ id: code(3), revision: 1 }], false]);
      await go(code(4));
      await face(page).getByText('直す申請が待っているので、まだ見せられません。', { exact: false }).waitFor();
      same('直す申請が待っていれば、見せる操作は無い', await turn(page).count(), 0);
      await calm(page);
      await face(page).getByRole('link', { name: '確認待ちで開く' }).click();
      same('その申請を、確認待ちで開く。住所からは、外す', [await until(() => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('aria-label')), '走る人4'), await until(() => page.evaluate(() => location.pathname + location.search), '/admin/queue')], ['走る人4', '/admin/queue']);
      await page.goBack();
      await face(page).getByText('まだ見せられません', { exact: false }).waitFor();
      await go(code(5));
      await until(async () => (await now(page))[1], '本人が、取り下げてあります');
      same('取り下げてある記録も、隠せる', [await turn(page).textContent(), await face(page).getByText('に、本人が取り下げました。', { exact: false }).count()], ['隠す', 1]);
      await go(code(6));
      await opened(page, 6);
      same('もとの記録へ、行ける', await face(page).getByRole('link', { name: 'speedrun.com' }).evaluate(({ href, target, rel }) => [href, target, rel]), ['https://www.speedrun.com/gi_EE/runs/abcd1234', '_blank', 'noopener noreferrer']);
      await go(code(7));
      await opened(page, 7);
      const twin = face(page).getByRole('region', { name: '同じ動画の、ほかの人の分' }).getByRole('link');
      await twin.waitFor(); // 名前とタイムは、あとから届く
      await still(page);
      await calm(page);
      await twin.click();
      await opened(page, 8);
      same('同じ動画の、ほかの人の1件へ、行ける', await page.evaluate(() => location.search), `?record=${code(8)}`);
      await go(uuid('a', 50));
      same('まだ載っていない申請は、確認待ちへ', await face(page).getByText('まだ載っていない、確認待ちの申請です。', { exact: false }).waitFor().then(() => turn(page).count()), 0);
      await go(uuid('a', 51));
      same('断った申請', await face(page).getByText('に、断りました。', { exact: false }).waitFor().then(() => turn(page).count()), 0);
      await go(code(99));
      same('無い番号', await face(page).getByText(`番号 ${code(99)} の記録も、申請も、ありません`).waitFor().then(() => true), true);

      await go(code(7));
      await opened(page, 7);
      await button(page, 'この記録を消す').click();
      const ask = sure(page, ERASE);
      same('消す前に、戻せないと言い、隠していなければ、先に隠すことを勧める', await linesIn(ask), ['消すと、戻せません。', '見えなくするだけなら、先に「隠す」を使ってください。隠した記録は、また見せられます。', '本人に、消したことを知らせます。']);
      same('まだ、消していない', said(page, 'records/erase'), []);
      await calm(page);
      await button(ask, '消す').click();
      await face(page).getByText('この記録を、消しました').waitFor();
      await ask.waitFor({ state: 'detached' });
      same('消した。焦点は、消したと言う1行に', [stateOf(page, 7), said(page, 'records/erase'), await until(() => focused(page), ERASED)], ['gone', [{ id: code(7) }], ERASED]);
      quiet(page, '1件');
    },

    async '記録：隠してある人'(browser) {
      for (const [size, total] of [[0, '隠してある記録は、ありません'], [1, '1人'], [200, '200人'], [201, '201人のうち、新しいほうから 200人を出しています']]) {
        const page = await look(browser, Array.from({ length: size }, (_, i) => record(i + 1, i + 1, { hidden: true })), { at: '?list=hidden', runners: [runner(1, { old: true }), runner(2, { old: null }), runner(3, { accountId: null })] });
        await face(page).getByText(total, { exact: true }).waitFor();
        const shown = Math.min(size, 200);
        same(`${size}人`, [await rows(page, HIDDEN).count(), page.listed], [shown, []]); // 載っている一覧は、読まない
        if (size === 200) {
          const lines = await rows(page, HIDDEN).evaluateAll((all) => all.slice(0, 4).map((one) => one.textContent));
          same('最後に隠したのが新しい順。名前が戻っている人に、印', lines.map((line) => [line.slice(0, 4), line.includes('直す前のものに戻っています'), line.includes('戻っているかは、分かりません'), line.includes('アカウントなし')]), [['走る人1', true, false, false], ['走る人2', false, true, false], ['走る人3', false, false, true], ['走る人4', false, false, false]]);
          await calm(page);
          await face(page).getByRole('link', { name: '走る人2', exact: true }).click();
          same('1人を開くと、隠してある分から', [await count(page, '隠してある記録', 1), await tab(page, '隠してある').isChecked()], [1, true]);
          await calm(page);
          await row(page, 2).getByRole('link').click();
          await opened(page, 2, true);
          await turn(page).click(); // 名前が戻っているか分からないので、確かめる
          await calm(page);
          await button(sure(page, 'このまま、見せますか'), '見せる').click();
          await sure(page, 'このまま、見せますか').waitFor({ state: 'detached' });
          await until(() => turn(page).textContent(), '隠す');
          await page.goBack();
          same('見せた1件は、1人の分からも', [await until(() => tabs(page), ['載っている 1', '隠してある 0', '取り下げてある 0']), await until(() => face(page).getByText('隠してある記録は、ありません').count(), 1)], [['載っている 1', '隠してある 0', '取り下げてある 0'], 1]);
          await page.goBack();
          same('一覧からも、消えている', [await count(page, HIDDEN, 199), await rows(page, HIDDEN).filter({ has: page.getByRole('link', { name: '走る人2', exact: true }) }).count()], [199, 0]);
        }
        quiet(page, `${size}人`);
        await page.context().close();
      }
    },

    async '記録の守り：答えだけが、来ない'(browser) {
      const page = await look(browser, [1, 2, 3, 4, 5].map((n) => record(n, 1)), { at: `?runner=${who(1)}&record=${code(1)}` });
      const { book, desk } = page;
      const does = { ...desk.does };
      /** サーバーには届いて、答えだけが来ない。 */
      const mute = (name) => { desk.does[name] = (body) => { does[name](body); desk.does[name] = does[name]; return null; }; };
      await opened(page, 1, false, '走る人1');
      mute('records/hide');
      await calm(page);
      await turn(page).click();
      same('できていたら、読み直して、済んだことにする', [await until(() => turn(page).textContent(), 'また見せる'), await fails(page)], ['また見せる', []]);
      await calm(page);
      mute('records/show');
      await calm(page);
      await turn(page).click();
      same('見せるのも', [await until(() => turn(page).textContent(), '隠す'), await fails(page)], ['隠す', []]);
      await calm(page);
      desk.early['records/hide'] = null; // 届いていない
      await calm(page);
      await turn(page).click();
      await told(page, 'この記録を、隠すことができたか、分かりません。答えが来ませんでした。');
      same('できていなければ、できたと言わない', [await turn(page).textContent(), stateOf(page, 1)], ['隠す', false]);
      await calm(page);
      Object.assign(desk.early, { 'records/hide': null, 'records/one': [null, null] });
      await calm(page);
      await turn(page).click();
      same('読み直しもできなければ、いまの様子を言い切らない', await until(async () => (await now(page))[1], '隠れているか、分かりません'), '隠れているか、分かりません');
      await calm(page);
      await turn(page).click();
      same('もう1度押せば、隠れる。知らせは、下がる', [await until(() => now(page), [`走る人1　${time(1)}`, '隠してあります', 'また見せる']), await until(() => fails(page), [])], [[`走る人1　${time(1)}`, '隠してあります', 'また見せる'], []]);
      await calm(page);
      await button(page, 'この記録を消す').click();
      const ask = sure(page, ERASE);
      await calm(page);
      desk.early['records/erase'] = null;
      await calm(page);
      await button(ask, '消す').click();
      same('消せたか分からなければ、窓の中で言う', await until(() => ask.getByRole('alert').textContent(), '消せたか、分かりません。答えが来ませんでした。もう一度、押してください。'), '消せたか、分かりません。答えが来ませんでした。もう一度、押してください。');
      mute('records/erase');
      await calm(page);
      await button(ask, '消す').click();
      await face(page).getByText('この記録を、消しました').waitFor();
      await calm(page);
      await face(page).getByRole('link', { name: 'この人の記録' }).click();
      await count(page, SHOWN, 4);

      // 1人の行・まとめて・名前。
      await calm(page);
      mute('records/hide');
      await calm(page);
      await act(page, 2, '隠す').click();
      await act(page, 2, '見せる').waitFor();
      same('行でも', [await fails(page), stateOf(page, 2)], [[], true]);
      desk.early['records/hide'] = json(429, {}, { 'retry-after': '20' });
      await calm(page);
      await act(page, 3, '隠す').click();
      await told(page, `${time(3)} の記録を、隠すことができませんでした。混んでいます。`);
      same('できなかった行は、そのまま', stateOf(page, 3), false);
      await calm(page);
      await button(page, '名前を直す').click();
      await page.getByRole('textbox', { name: '日本語名', exact: true }).fill('新しい');
      await calm(page);
      mute('runners/name');
      await calm(page);
      await button(page, 'この名前に直す').click();
      await told(page, '名前を直しました');
      same('名前も', [await head(page).textContent(), book.person(who(1)).name.ja], ['新しい（Runner 1）', '新しい']);
      await calm(page);
      await button(page, 'まとめて隠す').click();
      const all = page.getByRole('dialog', { name: /まとめて隠しますか$/ });
      await calm(page);
      desk.early['runners/hide'] = null;
      await calm(page);
      await button(all, 'まとめて隠す').click();
      same('まとめて隠すのも、できたか分からなければ、窓の中で言う', await until(() => all.getByRole('alert').textContent(), '隠せたか、分かりません。答えが来ませんでした。もう一度、押してください。'), '隠せたか、分かりません。答えが来ませんでした。もう一度、押してください。');
      await calm(page);
      mute('runners/hide');
      await calm(page);
      await button(all, 'まとめて隠す').click();
      await told(page, 'まとめて隠しました');
      same('できていたら、済んだことにする', await until(() => tabs(page), ['載っている 0', '隠してある 4', '取り下げてある 0']), ['載っている 0', '隠してある 4', '取り下げてある 0']);

      // 確かめが切れた。
      await choose(page, '隠してある');
      await calm(page);
      await row(page, 4).getByRole('link').click();
      await opened(page, 4, true, '新しい');
      desk.until = 0;
      await calm(page);
      await turn(page).click();
      await pass(page);
      same('切れていたら、確かめてから、もう1度押す', [stateOf(page, 4), await turn(page).textContent()], [true, 'また見せる']);
      await calm(page);
      await turn(page).click();
      same('確かめたあとは、ふつうに', await until(() => stateOf(page, 4), false), false);
      quiet(page, '来ない');
    },

    async '記録の守り：ほかの端末と、本人が、同時に'(browser) {
      const page = await look(browser, [1, 2, 3, 4, 5, 6].map((n) => record(n, 1, { hidden: n > 1 })), { at: `?runner=${who(1)}&record=${code(1)}` });
      const { book } = page;
      const go = async (n) => { await page.goto(page.url().replace(/record=\w+/, `record=${code(n)}`)); await opened(page, n, book.at(code(n)).hiddenAt !== null, '走る人1'); };
      await opened(page, 1, false, '走る人1');
      book.hide(book.at(code(1)));
      await calm(page);
      await turn(page).click();
      same('ほかで隠してあっても、隠したことになる', await until(() => turn(page).textContent(), 'また見せる'), 'また見せる');
      await go(2);
      book.fix(code(2), { description: '直した' });
      await calm(page);
      await turn(page).click();
      await told(page, 'この記録は、中身が変わりました。もう1度見てから、押してください。');
      same('ほかで直されていたら、見せない。直した中身を出す', [stateOf(page, 2), await until(() => face(page).getByText('直した', { exact: true }).count(), 1)], [true, 1]);
      await still(page);
      same('知らせは、出たまま', await fails(page).then((all) => all.length), 1);
      await calm(page);
      await turn(page).click();
      same('見てからなら、見せられる', [await until(() => stateOf(page, 2), false), said(page, 'records/show').map(({ revision }) => revision)], [false, [1, 2]]);
      await go(3);
      book.ask(3);
      await calm(page);
      await turn(page).click();
      await told(page, 'この記録は、直す申請が待っているので、見せられません。');
      same('直す申請が来ていたら、そう言って、見せない', [stateOf(page, 3), await until(() => turn(page).count(), 0)], [true, 0]);
      await still(page);
      same('こちらの知らせも、出たまま', await fails(page).then((all) => all.length), 1);
      await go(4);
      book.at(code(4)).dropped = { at: NOW, dueAt: NOW + 7 * DAY, erasing: false };
      await calm(page);
      await turn(page).click();
      same('取り下げてあれば、見せても、取り下げてあると言う', await until(async () => (await now(page))[1], '本人が、取り下げてあります'), '本人が、取り下げてあります');
      for (const [n, name] of [[5, 'また見せる'], [6, '消す']]) {
        await go(n);
        if (name === '消す') { await button(page, 'この記録を消す').click(); await calm(page); }
        book.erase(code(n));
        await calm(page);
        await (name === '消す' ? button(sure(page, ERASE), '消す') : turn(page)).click();
        same(`${name}：もう無ければ、そう言う`, await face(page).getByText(`番号 ${code(n)} の記録も、申請も、ありません`).waitFor().then(() => page.getByRole('dialog').count()), 0);
      }
      await page.goto(page.url().replace(/&record=.*/, ''));
      await count(page, SHOWN, 1);
      await calm(page);
      book.people.delete(1); // 退会した
      book.shelf = [];
      await calm(page);
      await act(page, 2, '隠す').click();
      same('その人ごと、いなくなった', await face(page).getByText(`番号 ${who(1)} の走者は、いません`).waitFor().then(() => true).catch(() => false), true);
      quiet(page, '同時に');

      const four = await look(browser, [1, 2, 3, 4].map((n) => record(n, 1)), { at: `?runner=${who(1)}` });
      await count(four, SHOWN, 4);
      four.book.hide(four.book.at(code(2)));
      four.book.erase(code(3));
      await calm(four);
      await act(four, 1, '隠す').click();
      const want = ['載っている 1', '隠してある 2', '取り下げてある 0'];
      same('数は、ほかで済んでいた分も入れて、数え直す。行は、動かさない', [await until(() => tabs(four), want), await rows(four, SHOWN).count()], [want, 4]);
      quiet(four, '数え直す');
    },

    '記録の守り：でたらめな順に押しても、取り違えない（1）': (browser) => shuffle(browser, 20270102),
    '記録の守り：でたらめな順に押しても、取り違えない（2）': (browser) => shuffle(browser, 7),

    async '記録の守り：押しまちがえない'(browser) {
      const page = await look(browser, [...Array.from({ length: 12 }, (_, i) => record(i + 1, 1)), record(20, 2)], { at: `?runner=${who(1)}&record=${code(1)}` });
      await opened(page, 1, false, '走る人1');
      await turn(page).dblclick();
      await until(() => turn(page).textContent(), 'また見せる');
      await still(page);
      same('続けて2度押しても、見せ直さない', [stateOf(page, 1), said(page, 'records/show')], [true, []]);
      await calm(page);
      await twice(turn(page), '[data-record]', '隠す');
      await still(page);
      same('替わった、その瞬間に押しても、受けない', [stateOf(page, 1), said(page, 'records/hide').length], [false, 1]);
      // 「隠す」のあとの、同じ所に、「消す」は来ない。
      const spot = async (name) => { const r = await button(page, name).boundingBox(); return [Math.round(r.x + r.width / 2), Math.round(r.y + r.height / 2)]; };
      await calm(page);
      const before = await spot('隠す');
      await calm(page);
      await turn(page).click();
      await until(() => turn(page).textContent(), 'また見せる');
      const [erase, after] = [await spot('この記録を消す'), await spot('また見せる')];
      same('同じ所には、「また見せる」だけ。「消す」は、離れている', [after, Math.hypot(erase[0] - after[0], erase[1] - after[1]) > 200], [before, true]);
      // 上の物が増えて、動いた直後の押し。機械が重いと、外からの押しは 0.5 秒を過ぎるので、ページの中で、動いたその場で押す。
      await calm(page);
      await page.evaluate(() => { globalThis.clickAt = (x, y) => document.elementFromPoint(x, y).dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y })); });
      await page.evaluate(() => { document.documentElement.style.overflowAnchor = 'none'; });
      await button(page, 'この記録を消す').scrollIntoViewIfNeeded();
      await calm(page);
      const box = await button(page, 'この記録を消す').boundingBox();
      const press = (down) => page.mouse.click(box.x + box.width / 2, box.y + box.height / 2 + down);
      await page.evaluate(([x, y]) => {
        const one = document.createElement('p');
        one.id = 'pushed';
        one.style.cssText = 'height:30px;margin:0';
        document.querySelector('[data-record]').before(one);
        globalThis.clickAt(x, y + 30);
      }, [box.x + box.width / 2, box.y + box.height / 2]);
      await still(page);
      same('上の物が増えて動いた、すぐあとの押しは、受けない', await page.getByRole('dialog').count(), 0);
      await calm(page);
      await press(30);
      await sure(page, ERASE).waitFor();
      same('落ち着いたら、受ける', await page.getByRole('dialog').count(), 1);
      await calm(page);
      await button(sure(page, ERASE), 'やめる').click();
      await until(() => page.getByRole('dialog').count(), 0);
      await page.evaluate(() => document.querySelector('#pushed').remove());
      // キーを置いたまま、1件が替わる。
      await calm(page);
      await turn(page).focus();
      await page.keyboard.down('Space');
      page.book.fix(code(1), { description: '直した' });
      await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 120_000; document.dispatchEvent(new Event('visibilitychange')); });
      await told(page, 'この記録は、中身が変わりました。');
      await calm(page); // 替わって 0.5 秒の守りでは、止まらない
      await page.keyboard.up('Space');
      await still(page);
      same('キーを置いているあいだに、中身が替わったら、受けない', stateOf(page, 1), true);

      // 1人の並び：上の行が消えて、次の行が上がってくる。
      await page.goto(page.url().replace(/&record=.*/, ''));
      await count(page, SHOWN, 11);
      await calm(page);
      const target = await act(page, 4, '隠す').boundingBox();
      await page.evaluate(([x, y]) => {
        globalThis.hit = null;
        globalThis.clickAt = (x, y) => { const one = document.elementFromPoint(x, y); globalThis.hit = one.getAttribute('aria-label'); one.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: x, clientY: y })); };
        const all = () => document.querySelectorAll('[data-person] li').length;
        const was = all();
        const watch = new MutationObserver(() => { if (all() === was) return; watch.disconnect(); globalThis.clickAt(x, y); });
        watch.observe(document.querySelector('[data-person]'), { subtree: true, childList: true });
      }, [target.x + target.width / 2, target.y + target.height / 2]);
      page.book.hide(page.book.at(code(2)));
      await page.evaluate(() => { const real = Date.now; Date.now = () => real() + 120_000; document.dispatchEvent(new Event('visibilitychange')); });
      await count(page, SHOWN, 10);
      await until(() => page.evaluate(() => globalThis.hit !== null), true);
      await still(page);
      same('上がってきたばかりの行のボタンに、当たっている', (await page.evaluate(() => globalThis.hit)).endsWith('の記録を隠す'), true);
      same('上がってきた行は、隠れない', [3, 4, 5].map((n) => stateOf(page, n)), [false, false, false]);
      await calm(page);
      await button(page, 'まとめて隠す').dblclick();
      await still(page);
      same('まとめて隠すを、続けて2度押しても、窓が開くだけ', said(page, 'runners/hide'), []);
      quiet(page, '押しまちがえない');
    },

    async '記録の守り：キーを続けて押しても、ほかの操作は送られない'(browser) {
      const sends = (page) => page.desk.said.filter(([what]) => /^(records\/(hide|show|erase)|runners\/(hide|name))$/.test(what)).map(([what]) => what);
      for (const key of ['Enter', 'Space']) {
        const page = await look(browser, Array.from({ length: 51 }, (_, i) => record(i + 1, 1)), { at: `?runner=${who(1)}&record=${code(51)}` });
        /** at に焦点を置いて、3回。替わって 0.5 秒は受けないので、そのあとも押す。返すもの：送った操作と、いまの住所。 */
        const thrice = async (at) => {
          await calm(page);
          const before = sends(page).length;
          await at.focus();
          for (let i = 0; i < 3; i++) { await page.keyboard.press(key); await calm(page); }
          return [sends(page).slice(before), await page.evaluate(() => location.search)];
        };
        const at51 = `?runner=${who(1)}&record=${code(51)}`;
        await opened(page, 51, false, '走る人1');
        same(`${key}：隠すだけ。また見せない。焦点は、操作の面に`, [await thrice(turn(page)), await focused(page), await page.getByRole('dialog').count()], [[['records/hide'], at51], DEED, 0]);
        same(`${key}：見せるだけ。また隠さない`, [await thrice(turn(page)), await focused(page)], [[['records/show'], at51], DEED]);
        same(`${key}：消すのは、確かめの窓を開くだけ`, (await thrice(button(page, 'この記録を消す')))[0], []);
        if (await page.getByRole('dialog').count() === 0) await button(page, 'この記録を消す').click();
        same(`${key}：消したあと、ほかの操作は、動かない`, [await thrice(button(sure(page, ERASE), '消す')), stateOf(page, 51), await focused(page)], [[['records/erase'], at51], 'gone', ERASED]);
        await calm(page);
        await face(page).getByRole('link', { name: 'この人の記録' }).click();
        const at1 = `?runner=${who(1)}`;
        await count(page, SHOWN, 50);
        page.book.shelf.push(record(52, 1));
        await page.reload();
        await count(page, SHOWN, 50);
        same(`${key}：続きを読む操作が消えても、行の「隠す」は、動かない`, [await thrice(button(page, 'もっと古い分を読む')), await rows(page, SHOWN).count(), await focused(page)], [[[], at1], 51, '走者の記録']);
        same(`${key}：行の「隠す」は、隠すだけ。焦点は、その行に`, [await thrice(act(page, 7, '隠す')), await row(page, 7).evaluate((el) => el === document.activeElement)], [[['records/hide'], at1], true]);
        same(`${key}：まとめて隠すのは、確かめの窓を開くだけ`, (await thrice(button(page, 'まとめて隠す')))[0], []);
        if (await page.getByRole('dialog').count() > 0) await page.keyboard.press('Escape');
        await until(() => page.getByRole('dialog').count(), 0);
        await calm(page);
        await button(page, '名前を直す').click();
        await page.getByRole('textbox', { name: '日本語名', exact: true }).fill('新しい');
        same(`${key}：名前を直すのは、1度だけ`, [(await thrice(button(page, 'この名前に直す')))[0], page.book.person(who(1)).name.ja], [['runners/name'], '新しい']);
        // 押したまま（同じキーが、くり返し来る）。
        await page.goto(page.url().replace(/\/admin.*/, `/admin/records${`?record=${code(3)}`}`));
        await opened(page, 3, false, '新しい');
        const before = sends(page).length;
        await turn(page).focus();
        for (let i = 0; i < 12; i++) { await page.keyboard.down(key); await page.waitForTimeout(80); }
        await page.keyboard.up(key);
        await until(() => sends(page).length > before, true); // Space は、離したときに送る
        await calm(page);
        same(`${key}：押したままでも、1度だけ`, sends(page).slice(before), ['records/hide']);
        quiet(page, key);
        await page.context().close();
      }
    },

    async '記録：行き来と、ほかの画面から'(browser) {
      const shelf = [...Array.from({ length: 30 }, (_, i) => record(i + 1, 1)), record(40, 4, { content: { video: { kind: 'youtube', id: film(50), startMs: null } } })];
      const page = await look(browser, shelf, { path: '/admin/ops', requests: [asked(50), asked(51)] });
      page.desk.write('record-hide', { subject: `record:${code(3)}`, accountId: 'w1' });
      page.desk.write('runner-rename', { subject: `runner:${who(1)}`, accountId: 'w1' });
      page.desk.write('record-decline', { subject: 'record:old-form-id', accountId: 'w1' });
      await page.reload();
      const log = page.locator('[data-history]');
      await log.getByRole('link').first().waitFor();
      same('履歴の、記録と走者の番号から。形の違う番号は、リンクにしない', await log.getByRole('link').evaluateAll((all) => all.map((one) => one.getAttribute('href'))), [`/admin/records?runner=${who(1)}`, `/admin/records?record=${code(3)}`]);
      await calm(page);
      await log.getByRole('link').last().click();
      await opened(page, 3, false, '走る人1');
      await page.goBack();
      await log.getByRole('link').last().waitFor();
      same('戻ると、履歴', await page.evaluate(() => location.pathname), '/admin/ops');
      await page.goForward();
      await opened(page, 3, false, '走る人1');
      await face(page).getByRole('link', { name: '走る人1（Runner 1）' }).click();
      await count(page, SHOWN, 30);
      same('1件から、その人へ。頭から見せて、焦点は、その面に', [await y(page), await focused(page)], [0, '走者の記録']);
      await row(page, 25).getByRole('link').scrollIntoViewIfNeeded();
      await calm(page);
      const at = await y(page);
      await calm(page);
      await row(page, 25).getByRole('link').click();
      await opened(page, 25, false, '走る人1');
      await page.goBack();
      await count(page, SHOWN, 30);
      same('戻ると、見ていた所。焦点は、開いた行に', [await until(async () => Math.abs((await y(page)) - at) < 3, true), await focused(page)], [true, time(25)]);

      // 確認待ちから。
      await page.getByRole('navigation', { name: '管理者の画面' }).getByRole('link', { name: /^確認待ち/ }).click();
      await until(() => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('aria-label')), '走る人50');
      const twin = page.locator('[data-open]').getByRole('region', { name: '同じ動画の、ほかの人の分' }).getByRole('link');
      await twin.waitFor(); // 名前とタイムは、あとから届く
      await still(page);
      await calm(page);
      await twin.click();
      await opened(page, 40, false, '走る人4');
      const back = face(page).getByRole('region', { name: '同じ動画の、ほかの人の分' }).getByRole('link');
      await back.waitFor();
      await still(page);
      await calm(page);
      await back.click();
      same('同じ動画の、相手どうしを、行き来できる', await until(() => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('aria-label')), '走る人50'), '走る人50');
      await page.goto(page.url().replace(/\/admin.*/, `/admin/queue?request=${uuid('a', 51)}`));
      same('番号で開いた申請は、古い順より先に', [await until(() => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('aria-label')), '走る人51'), await until(() => page.evaluate(() => location.search), '')], ['走る人51', '']);
      await page.goto(page.url().replace(/\/admin.*/, `/admin/queue?request=${uuid('a', 99)}`));
      await told(page, 'その申請は、いまの並びに、ありません。');
      same('もう無い申請なら、そう言って、いつもの1件', await until(() => page.evaluate(() => document.querySelector('[data-open]')?.getAttribute('aria-label')), '走る人50'), '走る人50');
      quiet(page, '行き来');
    },

    async '記録：名前で探せないとき'(browser) {
      const error = (status, name) => json(status, { error: name });
      const WAYS = '記録と走者の番号・「隠してある人」・運用の「操作の履歴」からは、開けます。';
      for (const [what, answer, word, session] of [
        ['止めている', error(503, 'maintenance'), 'サイトを止めているあいだは、読めません。'],
        ['公開記録を止めている', error(503, 'feature-stopped'), '公開記録を止めているあいだは、読めません。'],
        ['入室の前の管理者', error(403, 'not-admitted'), '入室の許可が無いアカウントでは、読めません。', WHO({ admin: true, admitted: false })],
        ['混んでいる', json(429, {}, { 'retry-after': '20' }), '混んでいます。'],
        ['届かない', 'cut', '答えが来ませんでした。'],
      ]) {
        const page = await look(browser, [record(1, 1, { hidden: true }), record(2)], { before: (p) => { p.answer = answer; }, ...(session && { session }) });
        page.book.listing = () => page.answer;
        await page.reload();
        same(`${what}：訳と、ほかの行き方を言う`, await face(page).getByText(`載っている記録を、読めませんでした。${word}${WAYS}`).waitFor().then(() => rows(page, SHOWN).count()), 0);
        await field(page).fill(code(1));
        await calm(page);
        await face(page).getByRole('link', { name: `番号 ${code(1)} の記録を開く` }).click();
        await opened(page, 1, true);
        await page.goBack();
        await button(page, 'もう一度').waitFor();
        page.book.listing = undefined;
        await calm(page);
        await button(page, 'もう一度').click();
        await button(page, 'もう一度').waitFor({ state: 'detached' });
        await field(page).fill('');
        same(`${what}：もう一度で、読める`, await count(page, SHOWN, 1), 1);
        quiet(page, what);
        await page.context().close();
      }
      // 読んでいる途中で、一覧が替わる。
      const moved = await look(browser, Array.from({ length: 30 }, (_, i) => record(i + 1, 1)), { piece: 10 });
      await count(moved, SHOWN, 10);
      moved.book.moving = 2;
      await field(moved).fill('走る人1');
      same('替わったら、はじめから読み直す', [await count(moved, SHOWN, 30), moved.listed.filter((after) => after === null).length > 1], [30, true]);
      quiet(moved, '替わる');
    },

    async '記録：たくさんあっても'(browser) {
      const shelf = [...Array.from({ length: 6000 }, (_, i) => record(i + 1, (i % 500) + 2, { at: i / 10 })), ...Array.from({ length: 1000 }, (_, i) => record(7001 + i, 1, { at: 700 + i }))];
      const page = await look(browser, shelf);
      await count(page, SHOWN, 50);
      await field(page).fill('走る人1');
      await face(page).getByText(/^\d+件$/).waitFor();
      same('7,000件を、終わりまで読む', page.listed.length, 15);
      const times = [];
      for (const typed of ['走る人12', '走る人12 20:', '無い名前', '走', `https://youtu.be/${film(5)}`]) {
        times.push(await page.evaluate(async (value) => {
          const input = document.querySelector('main input');
          const from = performance.now();
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
          input.dispatchEvent(new Event('input', { bubbles: true }));
          await new Promise((done) => requestAnimationFrame(() => setTimeout(done)));
          return Math.round(performance.now() - from);
        }, typed));
      }
      console.log(`7,000件を絞る（ms）：${times.join('・')}`);
      same('打ってから描くまで、どれも 0.3 秒に届かない', times.filter((ms) => ms >= 300), []);
      await field(page).fill('');
      await count(page, SHOWN, 50);
      await page.goto(page.url().replace(/\/admin.*/, `/admin/records?runner=${who(1)}`));
      await count(page, SHOWN, 50);
      same('1,000件ある人', await tabs(page), ['載っている 1000', '隠してある 0', '取り下げてある 0']);
      await calm(page);
      await button(page, 'まとめて隠す').click();
      const ask = sure(page, 'この人の記録を、1000件 まとめて隠しますか');
      await calm(page);
      await button(ask, 'まとめて隠す').click();
      await told(page, '1000件を、隠しました');
      for (const [n, size] of [[50, 50], [51, 51]]) {
        const some = await look(browser, Array.from({ length: size }, (_, i) => record(i + 1, 1)), { at: `?runner=${who(1)}` });
        same(`${n}件の人：続きの操作は、51件から`, [await count(some, SHOWN, 50), await button(some, 'もっと古い分を読む').count()], [50, size > 50 ? 1 : 0]);
        quiet(some, `${n}件`);
        await some.context().close();
      }
      quiet(page, 'たくさん');
    },

    async '記録：どの大きさでも'(browser) {
      const long = `https://example.com/${'a'.repeat(230)}`;
      const names = [{ ja: '長い名前の走る人だよね', romaji: 'Wwwwwwwwwwwwwwww' }, { ja: 'مرحبا بالعالم', romaji: 'Rtl' }];
      const shelf = [record(1, 1, { content: { video: { kind: 'link', url: long }, description: `${'説明'.repeat(498)}\n終` }, hidden: true, old: true, dropped: {} }), record(2, 2), record(3, 1, { hidden: true }), ...Array.from({ length: 4 }, (_, i) => record(i + 10, 1))];
      for (const [width, height, zoom] of SIZES) {
        const page = await look(browser, shelf, { width, height, runners: [runner(1, { name: names[0], old: true }), runner(2, { name: names[1], accountId: null })], desk: { since: NOW } });
        if (zoom !== 100) await page.evaluate((to) => { document.documentElement.style.fontSize = `${to}%`; }, zoom);
        for (const { what, at, ready } of [
          { what: '探す', at: '', ready: () => count(page, SHOWN, 5) },
          { what: '隠してある人', at: '?list=hidden', ready: () => count(page, HIDDEN, 1) },
          { what: '1人', at: `?runner=${who(1)}`, ready: () => count(page, SHOWN, 4) },
          { what: '1件', at: `?record=${code(1)}`, ready: () => turn(page).waitFor() },
          { what: '右から左の名前', at: `?record=${code(2)}`, ready: () => turn(page).waitFor() },
        ]) {
          if (at !== '') await page.goto(page.url().replace(/\/admin.*/, `/admin/records${at}`));
          if (at !== '' && zoom !== 100) await page.evaluate((to) => { document.documentElement.style.fontSize = `${to}%`; }, zoom);
          await ready();
          await page.evaluate(() => document.fonts.ready.then(() => {}));
          await page.locator('header').first().getByRole('link', { name: /^1日1投稿/ }).waitFor();
          if (what === '1人') {
            await still(page);
            await calm(page);
            await button(page, '名前を直す').click();
            await button(page, 'この名前に直す').waitFor();
          }
          await still(page);
          same(`${width}×${height}・字${zoom}%・${what}：はみ出さず、どの操作も押せる`, [await until(() => overflow(page), 0), await lost(page.getByRole('main'))], [0, []]);
          if (what === '1件') {
            await calm(page);
            await button(page, 'この記録を消す').click();
            const ask = sure(page, ERASE);
            await calm(page);
            same(`${width}×${height}・字${zoom}%・窓：はみ出さず、どの操作も押せる`, [await overflow(page), await lost(ask)], [0, []]);
          }
        }
        quiet(page, `${width}×${height}`);
        await page.context().close();
      }
    },
  };
}
