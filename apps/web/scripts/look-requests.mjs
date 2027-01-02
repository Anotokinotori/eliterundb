// 確認待ちの、記録の申請と、動画の枠（DK-0221〜）の、本物のブラウザでの確かめ（DK-0089）。look-frame.mjs が、枠の確かめに足す。
// 画面は本物。サーバーと、YouTube の埋め込みの頁は、作り物（本物の YouTube では、見ていない）。申請の中身は、本物の形の確かめを通す。
import { DECLINE_REASONS, DECLINE_WORDS } from '@eliterundb/api-contract';
import { categoryOf, recordContentSchema, recordSummary, splitContent } from '@eliterundb/domain';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const NOW = Date.now();
export const TUBE = 'https://www.youtube-nocookie.com';
/** 記録・申請・走者の番号（12字。リンクの住所に入る形）。 */
export const uuid = (kind, n) => `${kind}${String(n).padStart(11, '0')}`;
/** 動画の番号（11字）。 */
export const film = (n) => `film${String(n).padStart(7, '0')}`;
const NONE = { enkanomiya: false, leyline: false, wl8: false, food: false, anything: false };
const member = (character, constellation, weapon, refinement) => ({ character, level: null, constellation, talents: { normal: null, skill: null, burst: null }, weapon: { weapon, level: null, refinement }, stats: null, artifacts: null });
const TEAM = [member('10000089', 2, '11513', 1), member('10000047', 0, '11501', 5), member('10000052', 6, '13501', 1), member('10000054', 1, '14514', 2)];
export const contentOf = (n, { category = ['solo', 'pui', {}], ...more } = {}) => {
  const [mode, pickup, conditions] = category;
  return recordContentSchema.parse({
    rules: { kind: 'current', category: categoryOf(mode, pickup, { ...NONE, ...conditions }).value, tools: null, blessing: false },
    gameVersion: '6.2', date: '2026-12-15', timing: { kind: 'total', totalMs: 1_200_000 + n * 1000 + 340 }, measuredBy: null, loadExcludedMs: null,
    video: { kind: 'youtube', id: film(n), startMs: 3000 }, team: TEAM, route: null, tsurumi: null, description: null, ...more,
  });
};
/** 出した人。name：走者の名前（まだ無ければ、null）。 */
export const ownerOf = (n, name = { ja: `走る人${n}`, romaji: `Runner ${n}` }) => ({ accountId: `w${n}`, runner: name && { id: uuid('b', n), name } });
/** 申請1件。at：何分めに来たか。content：中身の、替える所。record：直す申請の、載っている記録の中身。 */
export const asked = (n, { at = n, content = {}, record = null, owner = ownerOf(n), ...more } = {}) => ({
  id: uuid('a', n), revision: 1, askedAt: NOW - DAY + at * MINUTE, declined: null, route: null, approvable: true, nameOutdated: false, owner, content: contentOf(n, content), record: record && contentOf(n, record), ...more,
});
const filmOf = ({ content: { video } }) => video.id ?? video.url;
/** 載っている記録1件（同じ動画の、ほかの人の分）。 */
const published = (n, { content = {}, hidden = false } = {}) => ({ id: uuid('c', n), owner: ownerOf(n), content: contentOf(n, content), hidden });

/** 作り物の、記録の申請の入れ物。答えの形は、サーバーの records/review.ts。size：一覧の1枚の数。slow：番号 → 1件の全部を、答える前に待つ物。 */
export class Book {
  constructor(all = [], { records = [], size = 50 } = {}) {
    Object.assign(this, { all, records, size, slow: {}, asked: [], sent: 0 });
  }
  get open() {
    return this.all.filter(({ declined }) => declined === null).sort((a, b) => a.askedAt - b.askedAt);
  }
  find(id) {
    return this.all.find((one) => one.id === id);
  }
  drop(id) {
    this.all = this.all.filter((one) => one.id !== id);
  }
  /** 承認した（ここでも、ほかの端末でも）：同じ番号の、載っている記録になる。 */
  publish(id) {
    const { owner, content } = this.find(id);
    this.records = [...this.records.filter((one) => one.id !== id), { id, owner, content, hidden: false }];
    this.drop(id);
  }
  /** 本人が直して、出し直した（断ったあとでも）：並びの、いちばん後ろへ移る。 */
  amend(id, n, content) {
    const one = this.find(id);
    Object.assign(one, { revision: one.revision + 1, askedAt: NOW + (this.sent += 1), declined: null, content: contentOf(n, content) });
  }
  twins({ id, content, owner }) {
    const other = (one) => one.id !== id && one.owner.accountId !== owner.accountId && filmOf(one) === filmOf({ content });
    return [...this.records.filter(other).map((one) => ({ kind: 'record', id: one.id })), ...this.all.filter(other).map((one) => ({ kind: 'request', id: one.id }))];
  }
  does(json) {
    const outline = (content) => { const parts = splitContent(content); return { summary: recordSummary(parts), description: parts.description, link: parts.link }; };
    const row = (one) => ({ ...outline(one.content), id: one.id, fixes: one.record !== null, revision: one.revision, askedAt: one.askedAt, owner: one.owner, sameVideo: this.twins(one).length > 0, approvable: one.approvable, before: one.record && outline(one.record) });
    const fits = ({ id, revision }) => { const one = this.find(id); return one?.revision === revision && one.declined === null ? one : null; };
    const pick = ({ id, revision, declined, askedAt }) => ({ id, revision, declined, askedAt });
    return {
      'records/waiting': (_, query) => {
        const from = Number(query.get('after')?.split(':')[0] ?? 0);
        const left = this.open.filter(({ askedAt }) => askedAt > from);
        const waiting = left.slice(0, this.size);
        return json(200, { waiting: waiting.map(row), total: this.open.length, next: left.length > waiting.length ? `${waiting.at(-1).askedAt}:${waiting.at(-1).id}` : null });
      },
      'records/one': async (_, query) => {
        const id = query.get('id');
        this.asked.push(id);
        await this.slow[id];
        const [one, record] = [this.find(id), this.records.find((it) => it.id === id)];
        if (one === undefined && record === undefined) return json(200, { refused: 'gone' });
        const shown = record ?? (one.record && { content: one.record, hidden: false });
        return json(200, {
          source: null, owner: (one ?? record).owner, sameVideo: this.twins(one ?? record), outdated: false, nameOutdated: one === undefined ? false : one.nameOutdated,
          record: shown && { id, revision: 1, publishedAt: NOW - 9 * DAY, changedAt: NOW - 9 * DAY, hidden: shown.hidden, dropped: null, content: shown.content },
          request: one ? { ...pick(one), fixes: one.record !== null, content: one.content, route: one.route } : null,
        });
      },
      'records/approve': (body) => {
        const one = fits(body);
        const approved = one !== null && one.approvable;
        if (approved) this.publish(one.id);
        return json(200, { approved });
      },
      'records/decline': (body) => {
        const one = fits(body);
        if (one !== null) one.declined = { at: NOW, for: body.why };
        return json(200, { declined: one !== null });
      },
    };
  }
}

/** 作り物の、埋め込みの頁。合図の形は、本物と同じつもりの物（見ていない）。番号の頭で、様子を替える：mute＝合図をしない、gone＝消された、short＝30秒しかない。 */
export const PAGE = `<!doctype html><title>作り物の動画</title><style>body{margin:0;height:100vh;display:grid;place-content:center;background:#223;color:#9ab;font:700 20px sans-serif}</style><p></p><script>
const id = location.pathname.split('/').at(-1), query = new URLSearchParams(location.search), home = query.get('origin');
let at = Number(query.get('start')), state = id.startsWith('gone') ? -1 : 1, rate = 1, muted = query.get('mute') === '1', met = false;
const length = id.startsWith('short') ? 30 : 1300;
if (at >= length) state = 0;
const tell = (event, info) => parent.postMessage(JSON.stringify({ event, info, id: 1, channel: 'widget' }), home);
const now = () => ({ currentTime: at, duration: length, playerState: state, playbackRate: rate, muted });
const does = { playVideo: () => { state = 1; }, pauseVideo: () => { state = 2; }, seekTo: (to) => { at = to; }, setPlaybackRate: (to) => { rate = to; }, mute: () => { muted = true; }, unMute: () => { muted = false; }, addEventListener: (name) => { if (name === 'onError' && id.startsWith('gone')) tell('onError', 100); } };
addEventListener('message', ({ origin, source, data }) => {
  if (origin !== home || source !== parent || id.startsWith('mute')) return;
  const { event, func, args } = JSON.parse(data);
  if (event === 'listening') { met = true; tell('initialDelivery', now()); }
  if (event === 'command') { does[func]?.(...args); if (func !== 'addEventListener') tell('infoDelivery', now()); }
});
setInterval(() => { if (state === 1) at += 0.1 * rate; document.querySelector('p').textContent = id + ' ' + at.toFixed(1) + ' x' + rate + (muted ? ' 音なし' : ' 音あり') + ' ' + state; if (met) tell('infoDelivery', now()); }, 100);
</script>`;

export function requestChecks({ FRAME, admin, askAgain, same, until, still, quiet, overflow, json }) {
  const { Desk, someone, enter, pass, button, card, carded, did, rest, focused, told, fails, ever, keep, calm, seen, lost, SIZES } = admin;
  /** 申請の入れ物を付けて、確認待ちを開く。films：埋め込みの頁を頼まれた住所と、どこから頼んだと言ったか。 */
  async function look(browser, all, { desk: more, records, size, before, tube = PAGE, ...options } = {}) {
    const book = new Book(all, { records, size });
    const desk = new Desk({ until: NOW + 60 * MINUTE, does: book.does(json), ...more });
    const films = [];
    const page = await enter(browser, '/admin/queue', {
      desk,
      ...options,
      before: async (p, context) => {
        await context.route(`${TUBE}/**`, async (route) => {
          films.push([route.request().url(), (await route.request().allHeaders().catch(() => ({}))).referer ?? null]);
          await route.fulfill({ contentType: 'text/html; charset=utf-8', body: tube }).catch(() => {});
        });
        await before?.(p, context);
      },
    });
    return Object.assign(page, { book, films });
  }
  /** 開いている1件の、名前・いちばん大きいタイム・動画の番号。 */
  const open = async (page) => [await card(page), (await page.locator('[data-open]').innerText()).match(/\d+:\d\d\s*\.\d\d/)?.[0].replace(/\s/g, '') ?? null, await page.locator('iframe').evaluateAll((all) => all.map(({ src }) => src.match(/embed\/([^?]+)/)[1]).join(' '))];
  const shown = (page, n, more = {}) => until(() => open(page), [`走る人${n}`, timeOf(contentOf(n, more)), film(n)]);
  const timeOf = ({ timing: { totalMs } }) => `${Math.floor(totalMs / MINUTE)}:${String(Math.floor(totalMs / 1000) % 60).padStart(2, '0')}.${String(Math.floor(totalMs / 10) % 100).padStart(2, '0')}`;
  const nameOf = (n, more) => `走る人${n}（${timeOf(contentOf(n, more))}）`;
  const said = (page, name) => page.desk.said.filter(([what]) => what === `records/${name}`).map(([, body]) => body);
  const words = (page, selector) => page.locator(`[data-open] ${selector}`).allInnerTexts();
  /** 全部を読んで、押せるようになるまで。 */
  const ready = async (page, name = '承認する') => { await until(() => button(page, name).getAttribute('aria-disabled'), 'false'); await calm(page); };
  /** 操作と枠の、置き場所。再生のボタンの字は、動画の今で替わる。 */
  const places = (page) => page.evaluate(() => [...document.querySelectorAll('[data-open] button, [data-open] iframe')].filter((el) => el.checkVisibility()).map((el) => { const r = el.getBoundingClientRect(); return [el.textContent.replace('再生', '止める') || 'iframe', ...[r.left, r.top + scrollY, r.width].map(Math.round)]; }));
  const region = (page, name) => page.locator('[data-open]').getByRole('region', { name, exact: true });
  /** 印を1つずつ答える、動画の枠の中の頁。 */
  const tube = (page) => page.frameLocator('iframe').locator('p');

  return {
    async '申請：動画と見くらべて、済ませる'(browser) {
      const same1 = { video: { kind: 'youtube', id: film(2), startMs: null } };
      const page = await look(browser, [asked(1, { content: { description: '1行目\n<b>2行目</b>', loadExcludedMs: 1_100_000 } }), asked(2), asked(3, { approvable: false }), asked(4, { content: { video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } } }), asked(5), asked(7, { at: 90, content: same1 })], { records: [published(8, { content: same1 }), published(9, { content: same1, hidden: true })] });
      same('古い順に、1件を開いておく', [await shown(page, 1), await rest(page), await page.getByRole('heading', { level: 1 }).textContent()], [['走る人1', '20:01.34', film(1)], [2, 3, 4, 5, 7].map((n) => `走る人${n}`), '確認待ち6件']);
      await until(() => page.films.length, 1);
      const [url, from] = page.films[0];
      same('動画は、音を消して、1分から。クッキーを置かない所から出し、どこから頼んだかは、住所の頭だけ', [Object.fromEntries(new URL(url).searchParams), new URL(url).origin, from, page.films.length], [{ autoplay: '1', mute: '1', start: '60', playsinline: '1', rel: '0', hl: 'ja', enablejsapi: '1', origin: FRAME }, TUBE, `${FRAME}/`, 1]);
      await ready(page);
      same('見くらべるもの', await words(page, 'dd'), ['400EE PuI · Solo・加護なし', '2026年12月15日', '走る人1（Runner 1）', '1行目\n<b>2行目</b>', '0:03.00', '6.2', 'ロード除外 18:20.00']);
      same('編成', (await page.getByRole('list', { name: '編成' }).getByRole('listitem').allInnerTexts()).map((text) => text.replaceAll(/\s*\n\s*/g, ' ')), ['Furina Furina 2凸 SoT Splendor of Tranquil Waters R1', 'Kazuha Kaedehara Kazuha 0凸 AF Aquila Favonia R5', 'Raiden Raiden Shogun 6凸 SoH Staff of Homa R1', 'Kokomi Sangonomiya Kokomi 1凸 ToT Tome of the Eternal Flow R2'].map((text) => text.replace('ToT', 'Tot')));
      const before = await places(page);
      await button(page, '承認する').dblclick();
      same('続けて2度押しても、承認するのは1件。送るのは、見ていた中身の番号', [await shown(page, 2), said(page, 'approve')], [['走る人2', '20:02.34', film(2)], [{ id: uuid('a', 1), revision: 1 }]]);
      same('済ませた1件が、そばに残る。焦点も、操作の場所も、そのまま', [await did(page), await focused(page), await places(page)], [`済ませた1件：${nameOf(1)}を、承認しました`, '承認するA', before]);
      const twins = () => region(page, '同じ動画の、ほかの人の分').getByRole('listitem').allTextContents();
      await until(async () => (await twins()).length === 3 && !(await twins()).includes('読んでいます'), true);
      same('同じ動画の、ほかの人の分は、名前とタイムと、どこにあるか', await twins(), [`走る人8　${timeOf(contentOf(8))}　載っている記録`, `走る人9　${timeOf(contentOf(9))}　隠してある記録`, `走る人7　${timeOf(contentOf(7))}　確認待ちの申請`]);
      await ready(page);
      await button(page, '断る').click();
      const reasons = page.getByRole('group', { name: '断る訳' });
      same('断る訳は、本人が読む言葉のまま', (await reasons.getByRole('button').allTextContents()).map((text) => text.slice(0, -1)), DECLINE_REASONS.map((why) => DECLINE_WORDS[why]));
      await calm(page);
      await button(page, DECLINE_WORDS.time).dblclick();
      same('訳を押すと、断る。次の1件では、訳は閉じている', [await until(() => card(page), '走る人3'), said(page, 'decline'), await did(page), await reasons.count()], ['走る人3', [{ id: uuid('a', 2), revision: 1, why: 'time' }], `済ませた1件：${nameOf(2)}を、断りました（${DECLINE_WORDS.time}）`, 0]);
      await until(() => button(page, '承認する').count(), 0);
      same('承認できない申請は、訳を言って、断るだけ。断るの場所は、同じ', [await page.getByText('添えたルートの番号が、もう使われている', { exact: false }).count(), (await places(page)).find(([name]) => name === '断るR')], [1, before.find(([name]) => name === '断るR')]);
      await calm(page);
      await button(page, '断る').click();
      await until(() => button(page, DECLINE_WORDS.other).getAttribute('aria-disabled'), 'false');
      await calm(page);
      await button(page, DECLINE_WORDS.other).click();
      await carded(page, '走る人4');
      await ready(page);
      same('YouTube でない動画は、枠を作らず、住所を見せる', [await page.locator('iframe').count(), await page.getByRole('link', { name: 'https://www.twitch.tv/videos/1' }).evaluate(({ href, target, rel }) => [href, target, rel])], [0, ['https://www.twitch.tv/videos/1', '_blank', 'noopener noreferrer']]);
      await button(page, '承認する').click();
      await shown(page, 5);
      await ready(page);
      await button(page, '承認する').click();
      await carded(page, '走る人7');
      await ready(page);
      await button(page, '承認する').click();
      await page.getByText('確認待ちは、ありません').waitFor();
      same('並びが尽きたら、枠も消える', [await page.locator('iframe').count(), page.book.open.length, await page.getByRole('heading', { level: 1 }).textContent()], [0, 0, '確認待ち0件']);
      quiet(page, '済ませる');
    },

    async '申請：直す申請'(browser) {
      const page = await look(browser, [asked(1, { record: {}, content: { timing: { kind: 'total', totalMs: 1_190_000 }, description: '直した' } }), asked(2, { record: { video: { kind: 'youtube', id: film(99), startMs: 3000 } } }), asked(3, { record: {} }), asked(4, { record: { timing: { kind: 'total', totalMs: 1_204_345 } } })]);
      await carded(page, '走る人1');
      await ready(page);
      const changes = region(page, '直す所');
      same('違う所だけを、前と後で。動画が替わっていなければ、そう言って、枠は出さない', [await changes.locator('dl > div').allTextContents(), await page.getByText('動画は、替わっていません').count(), await page.locator('iframe').count()], [['タイム前：20:01.34 → 後：19:50.00', '説明前：なし → 後：直した'], 1, 0]);
      await button(page, '動画を見る').click();
      same('見たければ、見られる', await until(async () => (await open(page))[2], film(1)), film(1));
      await button(page, '承認する').click();
      same('動画が替わった申請は、はじめから出す', [await shown(page, 2), await changes.locator('dl > div').allTextContents()], [['走る人2', timeOf(contentOf(2)), film(2)], [`動画前：https://youtu.be/${film(99)} → 後：https://youtu.be/${film(2)}`]]);
      await ready(page);
      await button(page, '承認する').click();
      await carded(page, '走る人3');
      same('違う所が無ければ、そう言う', await changes.getByText('載っている記録と、同じ中身です').waitFor().then(() => true), true);
      await ready(page);
      await button(page, '承認する').click();
      await carded(page, '走る人4');
      await ready(page);
      same('ふつうの桁では同じに見える違いは、細かい桁まで出す', await changes.locator('dl > div').allTextContents(), ['タイム前：20:04.345 → 後：20:04.340']);
      quiet(page, '直す申請');
    },

    async '申請：続けて済ませても、取り違えない'(browser) {
      const COUNT = 20;
      const all = Array.from({ length: COUNT }, (_, i) => asked(i + 1, { at: (i + 1) * 2 }));
      const people = [3, 11, 31].map((at, i) => someone(i + 1, { appliedAt: NOW - DAY + at * MINUTE }));
      const order = [...all.map((one) => [one.askedAt, one.owner.runner.name.ja]), ...people.map((one) => [one.appliedAt, one.discordName])].sort(([a], [b]) => a - b).map(([, name]) => name);
      const page = await look(browser, all, { desk: { applications: [...people] } });
      const done = [];
      for (let i = 0; i < COUNT + people.length; i++) {
        const name = await until(async () => { const now = await card(page); return now !== null && now !== '確認待ち' && now !== done.at(-1)?.[0]; }, true).then(() => card(page));
        if (name.startsWith('走者')) {
          await calm(page);
          await page.keyboard.press('a'); // 入室の申請には、効かない
          await button(page, '許可する').click();
          done.push([name, 'grant']);
          continue;
        }
        const n = Number(name.slice(3));
        await ready(page);
        const [, time, id] = await open(page);
        if (i % 7 === 0) page.book.amend(uuid('a', n), n, {}); // 見ているあいだに、出し直した
        const why = i % 3 === 0 ? DECLINE_REASONS[i % 6] : null;
        const send = async () => {
          if (why === null) return i % 2 ? page.keyboard.press('a') : button(page, '承認する').click();
          if ((await page.getByRole('group', { name: '断る訳' }).count()) === 0) await page.keyboard.press('r');
          await calm(page);
          await (i % 2 ? page.keyboard.press(String(DECLINE_REASONS.indexOf(why) + 1)) : button(page, DECLINE_WORDS[why]).click());
        };
        await send();
        if (i % 7 === 0) {
          await told(page, `${name}の申請は、中身が変わりました。`);
          await ready(page);
          await send();
        }
        done.push([name, why ?? 'approve', time, id, i % 7 === 0 ? 2 : 1]);
      }
      await page.getByText('確認待ちは、ありません').waitFor();
      const records = done.filter(([, how]) => how !== 'grant');
      const last = (name) => new Map(said(page, name).map((body) => [body.id, body]));
      const [approved, declined] = [last('approve'), last('decline')];
      same('見えていた1件の番号と、中身の番号が、送られている', records.map(([name]) => { const id = uuid('a', Number(name.slice(3))); return [name, approved.has(id) ? 'approve' : declined.get(id)?.why, (approved.get(id) ?? declined.get(id))?.revision]; }), records.map(([name, how, , , revision]) => [name, how, revision]));
      same('見えていたタイムと動画も、その1件のもの', records.map(([, , time, id]) => [time, id]), records.map(([name]) => { const n = Number(name.slice(3)); return [timeOf(contentOf(n)), film(n)]; }));
      same('古い順（入室の申請も、混ざる）', done.map(([name]) => name), order);
      same('許可したのは、ボタンを押した人だけ', page.desk.said.filter(([name]) => name === 'applications/grant').length, people.length);
      quiet(page, '続けて');
    },

    async '申請：見ているあいだに、替わる'(browser) {
      const page = await look(browser, [1, 2, 3, 4, 5, 6, 7, 8].map((n) => asked(n)));
      const { book, desk } = page;
      const never = await ever(page);
      const none = (n) => `済ませた1件：${nameOf(n)}の申請は、もうありませんでした`;
      await shown(page, 1);
      await ready(page);
      book.drop(uuid('a', 1)); // ほかの端末で、済んだ
      await button(page, '承認する').click();
      same('もう無かったら、承認したことにせず、次の1件を開く', [await shown(page, 2), await until(() => did(page), none(1)), await never()], [['走る人2', '20:02.34', film(2)], none(1), []]);
      await ready(page);
      const after = { timing: { kind: 'total', totalMs: 1_100_000 }, video: { kind: 'youtube', id: film(22), startMs: null } };
      book.amend(uuid('a', 2), 2, after);
      await button(page, '承認する').click();
      await told(page, '走る人2の申請は、中身が変わりました。もう1度見てから、押してください。');
      same('見ているあいだに直されていたら、承認せず、直した中身を出す', [await until(() => open(page), ['走る人2', '18:20.00', film(22)]), book.find(uuid('a', 2)) !== undefined, await fails(page).then((all) => all.length)], [['走る人2', '18:20.00', film(22)], true, 1]);
      await ready(page);
      await button(page, '承認する').click();
      same('直した中身を見てから押せば、承認できる。「中身が変わりました」は、下がる', [await shown(page, 3), said(page, 'approve').slice(-2), await until(() => fails(page), [])], [['走る人3', '20:03.34', film(3)], [{ id: uuid('a', 2), revision: 1 }, { id: uuid('a', 2), revision: 2 }], []]);

      // 答えが来ない。
      const through = (n, what) => `済ませた1件：${nameOf(n)}の申請は、もうありません。${what}が届いたか、ほかの端末で済んでいます`;
      await ready(page);
      desk.early['records/approve'] = null;
      book.drop(uuid('a', 3)); // サーバーでは、できていた
      await button(page, '承認する').click();
      same('答えだけが来なければ、読み直して決める', [await carded(page, '走る人4'), await until(() => did(page), through(3, '承認'))], ['走る人4', through(3, '承認')]);
      await ready(page);
      Object.assign(desk.early, { 'records/approve': null, 'records/waiting': null, 'records/one': null });
      await button(page, '承認する').click();
      await told(page, '走る人4の申請を承認できたか、分かりません。答えが来ませんでした。');
      same('何も読めなければ、その1件のまま。見ていた中身も、残る', [await open(page), await page.locator('[data-open]').getByText('この申請の全部を、読めませんでした。', { exact: false }).count()], [['走る人4', '20:04.34', film(4)], 1]);
      book.drop(uuid('a', 4));
      await calm(page);
      await page.locator('[data-notice=fail]').getByRole('button', { name: 'もう一度' }).or(button(page.locator('[data-open]'), 'もう一度')).first().click();
      same('あとから読めて、もう無ければ、次へ。「もう一度」の知らせも、下げる', [await carded(page, '走る人5'), await until(() => did(page), through(4, '承認')), await until(() => fails(page), [])], ['走る人5', through(4, '承認'), []]);
      await ready(page);
      desk.early['records/decline'] = json(429, {}, { 'retry-after': '20' });
      await button(page, '断る').click();
      await calm(page);
      await button(page, DECLINE_WORDS.video).click();
      await told(page, '走る人5の申請を断ることができませんでした。混んでいます。');
      same('断れなければ、訳を選ぶ所も、そのまま残る', [await card(page), await page.getByRole('group', { name: '断る訳' }).count()], ['走る人5', 1]);

      // 30分で切れる。
      desk.until = 0;
      await until(() => button(page, DECLINE_WORDS.video).getAttribute('aria-disabled'), 'false');
      await button(page, DECLINE_WORDS.video).click();
      await pass(page);
      same('切れていたら、確かめてから、もう1度押す。見ていた1件は、そのまま', [await card(page), book.find(uuid('a', 5)).declined, await page.getByRole('group', { name: '断る訳' }).count()], ['走る人5', null, 1]);
      await until(() => button(page, DECLINE_WORDS.video).getAttribute('aria-disabled'), 'false');
      await calm(page);
      await button(page, DECLINE_WORDS.video).click();
      await shown(page, 6);

      // 先に読んでおいた次の1件が、開いてみたら、もう無い。1覧だけが、進んでいる。
      await until(() => book.asked.includes(uuid('a', 7)), true);
      book.drop(uuid('a', 8));
      await ready(page);
      await button(page, '承認する').click();
      await shown(page, 7);
      await ready(page);
      await button(page, '承認する').click();
      same('開いてみて、もう無かった1件は、そう言って、外す', [await until(() => card(page), '確認待ち'), await did(page)], ['確認待ち', none(8)]);

      // 一覧を読み直したら、中身が進んでいた（押す前に）。
      const other = await look(browser, [asked(1), asked(2)]);
      await ready(other);
      other.book.amend(uuid('a', 1), 1, { description: '直した' });
      await button(other, '承認する').hover();
      await other.mouse.down();
      await askAgain(other);
      await told(other, '走る人1の申請は、中身が変わりました。');
      same('押さなくても、気づく', await until(async () => (await words(other, 'dd')).includes('直した'), true), true);
      await calm(other);
      await other.mouse.up();
      await still(other);
      same('置いているあいだに中身が替わったら、離しても、承認しない', said(other, 'approve'), []);
      await button(other, '走る人2を開く').click();
      same('ほかの1件を開いたら、知らせを下げる', [await carded(other, '走る人2'), await until(() => fails(other), [])], ['走る人2', []]);

      // 一覧だけが新しくなり、1件の全部は、まだ届いていない。
      const ahead = await look(browser, [asked(1), asked(2)]);
      await ready(ahead);
      let arrive = () => {};
      ahead.book.slow[uuid('a', 1)] = new Promise((done) => { arrive = done; });
      ahead.book.amend(uuid('a', 1), 1, { description: '直した' });
      ahead.book.all.push(asked(3));
      await askAgain(ahead);
      await until(() => rest(ahead), ['走る人2', '走る人3']);
      same('まだ、前の中身が見えている', (await words(ahead, 'dd')).includes('直した'), false);
      await button(ahead, '承認する').click();
      same('送るのは、一覧の番号でなく、見えている中身の番号', await until(() => said(ahead, 'approve'), [{ id: uuid('a', 1), revision: 1 }]), [{ id: uuid('a', 1), revision: 1 }]);
      arrive();
      await told(ahead, '走る人1の申請は、中身が変わりました。');
      same('見ていない中身は、承認されない', [await card(ahead), ahead.book.find(uuid('a', 1)) !== undefined, (await words(ahead, 'dd')).includes('直した')], ['走る人1', true, true]);
      quiet(ahead, '一覧が先');

      // 承認したあとの直す申請は、前の申請と、同じ番号で来る。
      await ready(other);
      await button(other, '承認する').click();
      await carded(other, '走る人1');
      other.book.drop(uuid('a', 1)); // 取り下げて、
      await ready(other);
      await button(other, '承認する').click();
      same('取り下げたあとは、もう無い', [await carded(other, '確認待ち'), await until(() => did(other), none(1))], ['確認待ち', none(1)]);
      for (const n of [1, 2]) other.book.all.push({ ...asked(n, { record: {}, content: { description: 'もう1度' } }), revision: NOW }); // 出し直した
      await askAgain(other);
      for (const [n, next] of [[1, '走る人2'], [2, '確認待ち']]) {
        await carded(other, `走る人${n}`);
        await ready(other);
        same(`同じ番号で、また来た申請も、ふつうに済ませられる（${n}）`, await region(other, '直す所').locator('dl > div').allTextContents(), ['説明前：なし → 後：もう1度']);
        await button(other, '承認する').click();
        await carded(other, next);
      }
      same('送った中身の番号は、出し直したあとのもの', said(other, 'approve').slice(-2).map(({ revision }) => revision), [NOW, NOW]);
      quiet(page, '替わる');
      quiet(other, '進む');
    },

    async '申請：同じ動画の、ほかの人の分は、いまの様子'(browser) {
      const twin = { content: { video: { kind: 'youtube', id: film(1), startMs: null } } };
      const lines = (page) => region(page, '同じ動画の、ほかの人の分').getByRole('listitem').allTextContents();
      const line = (n, where) => `走る人${n}　${timeOf(contentOf(n))}　${where}`;
      const settled = async (page, want) => until(async () => lines(page), want);
      const reader = async (all) => {
        const page = await look(browser, all);
        await shown(page, 1);
        await ready(page);
        await until(() => page.book.asked.includes(uuid('a', 2)), true); // 次の1件は、もう読んである
        return page;
      };
      for (const [what, where] of [['承認', '載っている記録'], ['断る', '断った申請']]) {
        const page = await reader([asked(1, twin), asked(2, twin), asked(3, twin)]);
        same(`${what}：はじめは、2人とも確認待ち`, await settled(page, [line(2, '確認待ちの申請'), line(3, '確認待ちの申請')]), [line(2, '確認待ちの申請'), line(3, '確認待ちの申請')]);
        if (what === '断る') {
          await button(page, '断る').click();
          await calm(page);
        }
        await button(page, what === '断る' ? DECLINE_WORDS.other : '承認する').click();
        await carded(page, '走る人2');
        same(`${what}：いま済ませた1件は、次の面では「${where}」`, await settled(page, [line(1, where), line(3, '確認待ちの申請')]), [line(1, where), line(3, '確認待ちの申請')]);
        quiet(page, `同じ動画・${what}`);
        await page.context().close();
      }
      const other = await reader([asked(1, twin), asked(2, twin)]);
      other.book.publish(uuid('a', 1)); // ほかの端末で、承認した
      await button(other, '承認する').click();
      await carded(other, '走る人2');
      same('ほかの端末が承認した相手は、載っている記録', await settled(other, [line(1, '載っている記録')]), [line(1, '載っている記録')]);
      quiet(other, '同じ動画・ほかの端末');

      const slow = await reader([asked(1, twin), asked(2, twin)]);
      const arrive = [1, 2].map((n) => { let go; slow.book.slow[uuid('a', n)] = new Promise((done) => { go = done; }); return go; }); // ここからは、読み直しの答えが遅い
      await button(slow, '承認する').click();
      await carded(slow, '走る人2');
      same('済ませた1件を読み直すまでは、前の様子を言わない', await settled(slow, ['読んでいます']), ['読んでいます']);
      arrive[0]();
      same('次の1件の読み直しを待っていても、承認した分は、載っている記録', await settled(slow, [line(1, '載っている記録')]), [line(1, '載っている記録')]);
      arrive[1]();
      quiet(slow, '同じ動画・遅い');

      const late = await reader([asked(1), asked(2)]);
      late.book.all.push(asked(5, { content: { video: { kind: 'youtube', id: film(2), startMs: null } } })); // 先に読んだあとで、同じ動画の申請が来た
      await askAgain(late);
      await until(() => rest(late), ['走る人2', '走る人5']);
      const row = await late.locator('ul[aria-label="このあと"] li').first().innerText();
      await button(late, '承認する').click();
      await carded(late, '走る人2');
      same('並びが「同じ動画あり」と言う1件は、開くと、相手が出る', [row.includes('同じ動画あり'), await settled(late, [line(5, '確認待ちの申請')])], [true, [line(5, '確認待ちの申請')]]);
      quiet(late, '同じ動画・あとから');
    },

    async '申請：出し直されて、まだ読んでいない続きへ移る'(browser) {
      const long = async () => {
        const page = await look(browser, Array.from({ length: 14 }, (_, i) => asked(i + 1)), { size: 6 });
        await shown(page, 1);
        await ready(page);
        await until(async () => (await rest(page)).length, 11);
        return page;
      };
      const now = async (page) => [await card(page), await did(page), await page.getByRole('heading', { level: 1 }).textContent()];
      const CHANGED = '走る人1の申請は、中身が変わりました。もう1度見てから、押してください。';
      for (const how of ['押して', '読み直して']) {
        const page = await long();
        page.book.amend(uuid('a', 1), 1, { description: '直した' });
        await (how === '押して' ? button(page, '承認する').click() : askAgain(page));
        await told(page, CHANGED);
        await until(async () => (await words(page, 'dd')).includes('直した'), true);
        await still(page);
        same(`${how}気づいた：まだ待っているので、その1件のまま。直した中身を出す`, await now(page), ['走る人1', '', '確認待ち14件']);
        await ready(page);
        await button(page, '承認する').click();
        await carded(page, '走る人2');
        same(`${how}気づいた：見てから押せば、承認できる`, [await until(() => did(page), `済ませた1件：${nameOf(1)}を、承認しました`), said(page, 'approve').at(-1), await until(async () => (await now(page))[2], '確認待ち13件')], [`済ませた1件：${nameOf(1)}を、承認しました`, { id: uuid('a', 1), revision: 2 }, '確認待ち13件']);
        quiet(page, `続きへ移る・${how}`);
        await page.context().close();
      }
      // ほかの1件を開いたら、もとの並び：移った先は、まだ読んでいない続き。
      const away = await long();
      away.book.amend(uuid('a', 1), 1, { description: '直した' });
      await askAgain(away);
      await told(away, CHANGED);
      await button(away, '走る人2を開く').click();
      await carded(away, '走る人2');
      same('ほかの1件を開くと、移った1件は、続きを読むまで出ない', [(await rest(away)).includes('走る人1'), (await now(away))[2]], [false, '確認待ち14件']);
      for (const n of [2, 3, 4, 5]) {
        await ready(away);
        await button(away, '承認する').click();
        await carded(away, `走る人${n + 1}`);
      }
      same('続きを読むと、いちばん後ろに出る', [await until(async () => (await rest(away)).at(-1), '走る人1'), (await rest(away)).filter((name) => name === '走る人1').length, (await now(away))[2]], ['走る人1', 1, '確認待ち10件']);
      quiet(away, '続きへ移る・ほかへ');

      // 1件の全部が読めなければ、移ったのか、済んだのか、まだ分からない。
      const lost = await long();
      lost.book.amend(uuid('a', 1), 1, { description: '直した' });
      const answers = lost.desk.does['records/one'];
      lost.desk.does['records/one'] = () => json(500, { error: 'failed' });
      await button(lost, '承認する').click();
      await lost.locator('[data-open]').getByText('この申請の全部を、読めませんでした。', { exact: false }).waitFor();
      await still(lost);
      same('分からないうちは、もう無いと言わない', (await now(lost)).slice(0, 2), ['走る人1', '']);
      // 一覧が届くと、ひとりでに、もう1度読む。それが飛んでいるあいだに答えを戻すと、押す前に直って、「もう一度」が消える。
      for (let was = -1; was !== lost.desk.count('records/one');) {
        was = lost.desk.count('records/one');
        await lost.waitForTimeout(1200);
      }
      lost.desk.does['records/one'] = answers;
      await button(lost.locator('[data-open]'), 'もう一度').click();
      await told(lost, CHANGED);
      quiet(lost, '続きへ移る・読めない');

      // 読み直しだけで、もう無いと分かった。
      const gone = await long();
      gone.book.drop(uuid('a', 1));
      await askAgain(gone);
      await carded(gone, '走る人2');
      same('読み直したら、もう無い：黙って替えずに、そう言う', [await until(() => did(gone), `済ませた1件：${nameOf(1)}の申請は、もうありませんでした`), await until(async () => (await now(gone))[2], '確認待ち13件')], [`済ませた1件：${nameOf(1)}の申請は、もうありませんでした`, '確認待ち13件']);
      quiet(gone, '続きへ移る・もう無い');

      // 移ったのを見たあとに、取り下げられた（か、承認が届いて、答えだけが来なかった）。押して気づいても、読み直して気づいても、そう言って、数も合う。
      for (const how of ['押して', '押して（1件の答えが、一覧より遅い）', '押して（承認の答えだけが来ない）', '読み直して']) {
        const GONE = `済ませた1件：${nameOf(1)}の申請は、もうありません${how.includes('来ない') ? '。承認が届いたか、ほかの端末で済んでいます' : 'でした'}`;
        const both = await long();
        both.book.amend(uuid('a', 1), 1, { description: '直した' });
        await askAgain(both);
        await told(both, CHANGED);
        await ready(both);
        both.book.drop(uuid('a', 1));
        if (how.includes('来ない')) both.desk.early['records/approve'] = null;
        if (how.includes('遅い')) both.book.slow[uuid('a', 1)] = new Promise((done) => setTimeout(done, 1500));
        await (how.startsWith('押して') ? button(both, '承認する').click() : askAgain(both));
        await carded(both, '走る人2');
        same(`移ったあとに、もう無い。${how}気づく`, [await until(() => did(both), GONE), await until(async () => (await now(both))[2], '確認待ち13件')], [GONE, '確認待ち13件']);
        await still(both);
        same(`${how}気づいたあとも、数はそのまま`, (await now(both))[2], '確認待ち13件');
        quiet(both, `移ったあとに、もう無い・${how}`);
        await both.context().close();
      }

      // 続きの中の1件を開いているあいだに、ほかで済んだ（か、承認が届いて、答えだけが来なかった）。読み直した数には、もう入っていない。
      for (const how of ['ほかで済んだ', '答えだけが来ない']) {
        const deep = await long();
        await button(deep, '走る人12を開く').click();
        await carded(deep, '走る人12');
        await ready(deep);
        deep.book.drop(uuid('a', 12));
        if (how === '答えだけが来ない') deep.desk.early['records/approve'] = null;
        await button(deep, '承認する').click();
        await carded(deep, '走る人1');
        await until(async () => (await now(deep))[2], '確認待ち13件');
        await still(deep);
        same(`続きの中の1件が、もう無い（${how}）：数から、2度は引かない`, (await now(deep))[2], '確認待ち13件');
        quiet(deep, `続きの中で、もう無い・${how}`);
        await deep.context().close();
      }

      // 1枚めだけを読み直したあとの、手元に残してある続き。開いてみたら、もう無い：数に入っているかが分からないので、読み直して合わせる。
      const kept = await long();
      const before = kept.desk.count('records/waiting');
      await askAgain(kept);
      await until(() => kept.desk.count('records/waiting') > before, true);
      await still(kept);
      kept.book.drop(uuid('a', 12));
      await button(kept, '走る人12を開く').click();
      await until(() => did(kept), `済ませた1件：${nameOf(12)}の申請は、もうありませんでした`);
      same('残してある続きが、開いてみたら、もう無い：読み直して、数を合わせる', await until(async () => (await now(kept))[2], '確認待ち13件'), '確認待ち13件');
      quiet(kept, '残してある続きが、もう無い');

      // ほかで済んだと分かったのに、一覧は、読み直せない（か、まだ答えが来ない）。分かっている分は、数から引く。「続きが出ます」とも言わない。
      const more = async (page) => [(await now(page))[2], await page.getByText('済ませると、続きが出ます', { exact: false }).count()];
      const stuck = await look(browser, [asked(1), asked(2), asked(3)]);
      await ready(stuck);
      stuck.book.drop(uuid('a', 1));
      const list = stuck.desk.does['records/waiting'];
      stuck.desk.does['records/waiting'] = () => json(500, { error: 'failed' });
      await button(stuck, '承認する').click();
      await carded(stuck, '走る人2');
      await still(stuck);
      same('一覧が読めなくても、済んでいた分は、数から引く', await more(stuck), ['確認待ち2件', 0]);
      stuck.desk.does['records/waiting'] = list;
      await ready(stuck);
      await until(() => stuck.book.asked.includes(uuid('a', 3)), true);
      stuck.book.drop(uuid('a', 3));
      let go = () => {};
      stuck.desk.held['records/waiting'] = new Promise((done) => (go = done));
      await button(stuck, '承認する').click();
      await until(() => did(stuck), `済ませた1件：${nameOf(3)}の申請は、もうありませんでした`);
      same('開いてみたら、もう無かった分も、一覧の答えを待たずに引く', await more(stuck), ['確認待ち0件', 0]);
      go();
      await still(stuck);
      same('一覧が届いても、同じ', await more(stuck), ['確認待ち0件', 0]);
      quiet(stuck, '一覧だけ、読み直せない');

      // 続きを読んでいるあいだに、1件済ませた。あとから来た続きの、前の数には、戻さない。
      const late = await long();
      const real = late.desk.does['records/waiting'];
      let send = () => {};
      const sent = new Promise((done) => (send = done));
      late.desk.does['records/waiting'] = async (...all) => {
        const answer = await real(...all); // 済ませる前の答え
        await sent;
        return answer;
      };
      const reads = late.desk.count('records/waiting');
      for (const n of [1, 2]) {
        await button(late, '承認する').click();
        await shown(late, n + 1);
        await ready(late);
      }
      await until(() => late.desk.count('records/waiting') > reads, true);
      await button(late, '承認する').click();
      await shown(late, 4);
      late.desk.does['records/waiting'] = real;
      const seen = await late.evaluateHandle(() => {
        const [title, all] = [document.querySelector('h1'), []];
        new MutationObserver(() => all.push(title.textContent)).observe(title, { subtree: true, childList: true, characterData: true });
        return all;
      });
      send();
      await until(async () => (await rest(late)).length, 10);
      await still(late);
      same('済ませたあとに、前の続きが来ても、数は戻らない', [(await now(late))[2], await seen.evaluate((all) => all.filter((text) => text !== '確認待ち11件'))], ['確認待ち11件', []]);
      quiet(late, '済ませているあいだの、続き');

      // 1枚めの行が、続きを読む前に、ほかで済んでいた。続きと一緒に来た数には、もう入っていない：その行を開いて気づいても、もう1度は引かない。
      const first = await look(browser, Array.from({ length: 14 }, (_, i) => asked(i + 1)), { size: 11 });
      await shown(first, 1);
      await ready(first);
      first.book.drop(uuid('a', 3));
      await button(first, '承認する').click();
      await shown(first, 2);
      await until(async () => (await rest(first)).at(-1), '走る人14');
      await until(async () => (await now(first))[2], '確認待ち12件');
      await still(first);
      await calm(first); // 並びが替わってすぐの押しは、受けない
      first.desk.does['records/waiting'] = () => json(500, { error: 'failed' });
      await button(first, '走る人3を開く').click();
      await until(() => did(first), `済ませた1件：${nameOf(3)}の申請は、もうありませんでした`);
      await still(first);
      same('続きを読む前に済んでいた1枚めの行に、あとから気づいても、2度は引かない', (await now(first))[2], '確認待ち12件');
      quiet(first, '続きの前に、済んでいた');

      // 残してある続きを承認している途中に、一覧を読み直し、承認の答えより先に、その答えが来た。数には、もう入っていない。
      const mid = await long();
      await button(mid, '走る人9を開く').click();
      await carded(mid, '走る人9');
      await ready(mid);
      const approve = mid.desk.does['records/approve'];
      let answerNow = () => {};
      const passed = new Promise((done) => (answerNow = done));
      mid.desk.does['records/approve'] = async (...all) => {
        const answer = await approve(...all);
        await passed;
        return answer;
      };
      await button(mid, '承認する').click();
      await until(() => mid.book.open.some(({ id }) => id === uuid('a', 9)), false);
      await askAgain(mid);
      await until(async () => (await now(mid))[2], '確認待ち13件');
      await still(mid);
      answerNow();
      await until(() => did(mid), `済ませた1件：${nameOf(9)}を、承認しました`);
      await still(mid);
      same('承認の答えより先に、読み直した数が来ても、2度は引かない', await until(async () => (await now(mid))[2], '確認待ち13件'), '確認待ち13件');
      quiet(mid, '承認の途中の、読み直し');
    },

    async '申請：承認できない申請に、替わっていた'(browser) {
      const page = await look(browser, [asked(1), asked(2)]);
      const never = await ever(page);
      await shown(page, 1);
      await ready(page);
      page.book.find(uuid('a', 1)).approvable = false; // 添えたルートの番号が、ほかで使われた
      await button(page, '承認する').press('Enter'); // WebKit は、マウスで押したボタンに、焦点を置かない
      await page.locator('[data-open]').getByText('添えたルートの番号が、もう使われている', { exact: false }).waitFor();
      await still(page);
      same('承認のボタンはもう無いので、「もう一度、押してください」と言わない', [await card(page), await button(page, '承認する').count(), await never(), await until(() => page.evaluate(() => document.activeElement === document.body), false)], ['走る人1', 0, [], false]); // 焦点が移るのは、消えた2こまあと
      page.desk.early['records/decline'] = json(429, {}, { 'retry-after': '20' });
      await button(page, '断る').click();
      await calm(page);
      await button(page, DECLINE_WORDS.other).click();
      await told(page, '走る人1の申請を断ることができませんでした。混んでいます。');
      quiet(page, '承認できない');
    },

    async '申請：確かめを通したあとも、どの種類も答えが来てから'(browser) {
      const page = await look(browser, [asked(1), asked(2)], { desk: { until: 0, applications: [someone(1, { appliedAt: NOW - DAY + 50 * MINUTE })] } });
      await page.locator('[role=dialog]:not([data-closed])').waitFor();
      const go = keep(page.desk, 'records/waiting');
      await pass(page);
      await until(() => page.desk.count('applications') > 1, true);
      await still(page);
      same('先に答えた種類の、新しいほうの1件を開かない。「確かめが、まだ」とも言わない', [await card(page), await page.getByText('パスキーの確かめが、まだです。').count()], ['確認待ち', 0]);
      go();
      same('そろってから、いちばん古い1件を開く', [await carded(page, '走る人1'), await rest(page)], ['走る人1', ['走る人2', '走者1']]);
      // 確かめずに、窓を閉じたとき。
      const shut = await look(browser, [asked(1)], { desk: { until: 0 } });
      const box = shut.locator('[role=dialog]:not([data-closed])');
      await box.waitFor();
      await shut.keyboard.press('Escape');
      await box.waitFor({ state: 'detached' });
      const unchecked = () => shut.locator('[data-open]').getByText('パスキーの確かめが、まだです。').count();
      await until(unchecked, 1); // 窓は、頭が先に聞いた答えで出ることがある
      await still(shut);
      same('窓を閉じたら、確かめる口を、1つだけ出す', await unchecked(), 1);
    },

    async '申請：断った申請が、同じ番号で戻る'(browser) {
      const page = await look(browser, [asked(1), asked(2)]);
      const reasons = page.getByRole('group', { name: '断る訳' });
      await shown(page, 1);
      await ready(page);
      await button(page, '断る').click();
      await calm(page);
      await button(page, DECLINE_WORDS.other).click();
      await carded(page, '走る人2');
      page.book.amend(uuid('a', 1), 1, { description: '出し直し' });
      await askAgain(page);
      await until(() => rest(page), ['走る人1']);
      await ready(page);
      await button(page, '承認する').click();
      await carded(page, '走る人1');
      await ready(page);
      same('断る訳は、閉じたところから', [await reasons.count(), (await words(page, 'dd')).includes('出し直し'), await fails(page)], [0, true, []]);
      await page.keyboard.press('1');
      await still(page);
      same('1 を押しても、断らない', said(page, 'decline').length, 1);
      quiet(page, '戻った申請');
    },

    async '申請：焦点を、なくさない'(browser) {
      const link = { video: { kind: 'link', url: 'https://www.twitch.tv/videos/1' } };
      const fixed = { record: {}, content: { description: '直した' } };
      /** 焦点のある所。card：開いている1件そのもの（続けて押しても、何も起きない）。 */
      const where = (page) => page.evaluate(() => { const at = document.activeElement; return at === document.body ? 'どこにも無い' : at.hasAttribute('data-open') ? 'card' : (at.getAttribute('aria-label') ?? at.textContent); });
      const open = async (all, options) => { const page = await look(browser, all, options); await carded(page, '走る人1'); await ready(page); return page; };
      /** at に居て、then で、その物が消えたあと、焦点がどこにあるか。 */
      const lose = async (what, page, at, then) => {
        await at.focus();
        await at.evaluate((el) => { globalThis.at = el; });
        await calm(page);
        await then();
        await until(() => page.evaluate(() => globalThis.at.isConnected), false);
        same(`${what}：焦点は、開いている1件へ`, await until(() => where(page), 'card'), 'card');
      };
      const page = await open([asked(1), asked(2), asked(3, fixed), asked(4, { content: link }), asked(5), asked(6), asked(7), asked(8)]);
      await lose('動画の操作を押して、A で次へ', page, button(page, '2倍'), () => page.keyboard.press('a'));
      await carded(page, '走る人2');
      await ready(page);
      await lose('並びの「開く」に居て、J で、その1件を開く', page, button(page, '走る人3を開く'), () => page.keyboard.press('j'));
      await carded(page, '走る人3');
      await ready(page);
      await lose('「動画を見る」を押す', page, button(page, '動画を見る'), () => page.keyboard.press('Enter'));
      await ready(page);
      await page.keyboard.press('a'); // いちばん古い、2へ
      await carded(page, '走る人2');
      await ready(page);
      await page.keyboard.press('a');
      await carded(page, '走る人4');
      await ready(page);
      await lose('YouTube でない動画の、住所に居て、A で次へ', page, page.getByRole('link', { name: link.video.url }), () => page.keyboard.press('a'));
      await carded(page, '走る人5');
      await ready(page);
      await lose('動画の操作に居て、動画が替わる', page, button(page, '5秒進める'), async () => { page.book.amend(uuid('a', 5), 5, { video: { kind: 'youtube', id: film(55), startMs: null } }); await askAgain(page); });
      await ready(page);
      await lose('並びの「開く」に居て、その行が消える', page, button(page, '走る人7を開く'), async () => { page.book.drop(uuid('a', 7)); await askAgain(page); });
      await lose('動画の枠の中に居て、その1件が、もう無い', page, page.locator('iframe'), async () => { page.book.drop(uuid('a', 5)); await askAgain(page); });
      await carded(page, '走る人6');
      await ready(page);
      await page.keyboard.press('a');
      await carded(page, '走る人8');
      await ready(page);
      await lose('「後回し」に居て、さいごの1件を済ませる', page, button(page, '後回し'), () => page.keyboard.press('a'));
      await page.getByText('確認待ちは、ありません').waitFor();
      quiet(page, '焦点');

      const mixed = await open([asked(1)], { desk: { applications: [someone(1, { appliedAt: NOW })] } });
      await mixed.keyboard.press('r');
      await lose('「断る」に居て、1 で断り、入室の申請に替わる', mixed, button(mixed, '断る'), () => mixed.keyboard.press('1'));
      await carded(mixed, '走者1');
      quiet(mixed, '焦点・入室');
      await mixed.context().close();

      // 承認・許可のボタンが、次の1件では無い：となりの「断る」「見送る」に、焦点が移らない。
      const gone = await open([asked(1), asked(2, { approvable: false })]);
      await lose('「承認する」に居て、次は、承認できない申請', gone, button(gone, '承認する'), () => gone.keyboard.press('Enter'));
      await carded(gone, '走る人2');
      await gone.context().close();
      const barred = await look(browser, [], { desk: { applications: [someone(1), someone(2, { detached: true, discordId: null })] } });
      await carded(barred, '走者1');
      await lose('「許可する」に居て、次は、許可できない申請', barred, button(barred, '許可する'), () => barred.keyboard.press('Enter'));
      await carded(barred, '走者2');
      await calm(barred);
      await barred.keyboard.press('Enter');
      await calm(barred);
      same('Enter を続けても、見送らない', [await card(barred), barred.desk.said.filter(([what]) => what === 'applications/refuse').length], ['走者2', 0]);
      await barred.context().close();
    },

    async '申請：替わってすぐの押しと、置いたままのキー'(browser) {
      const many = () => Array.from({ length: 12 }, (_, i) => asked(i + 1));
      const page = await look(browser, many());
      await shown(page, 1);
      await ready(page);
      await until(() => page.book.asked.includes(uuid('a', 2)), true); // 次の1件は、もう読んである：替わった、すぐあとから、押せる
      /** 次の1件に替わってから、wait ミリ秒あとに、承認を押す（時計は、画面の中の物で測る）。 */
      const soon = (wait) => page.evaluate((ms) => new Promise((done) => {
        const card = document.querySelector('[data-open]');
        const was = card.getAttribute('aria-label');
        const press = () => card.querySelector('[aria-keyshortcuts=A]').click();
        const look = new MutationObserver(() => {
          if (card.getAttribute('aria-label') === was) return;
          look.disconnect();
          const at = performance.now();
          const wait = () => (performance.now() - at < ms ? requestAnimationFrame(wait) : (press(), done(performance.now() - at)));
          wait();
        });
        look.observe(card, { attributes: true });
        press();
      }), wait);
      const late = await soon(150);
      await still(page);
      same('替わって 0.5 秒は、押せる形でも、承認しない', late >= 480 ? '機械が重くて、見られない' : said(page, 'approve').map(({ id }) => id), [uuid('a', 1)]);
      await ready(page);
      for (let i = 0; i < 10; i++) { await page.keyboard.press('a'); await page.waitForTimeout(40); }
      await still(page);
      same('A を続けて 10 回押しても、いちどに、1件', said(page, 'approve').length <= 3 && new Set(said(page, 'approve').map(({ id }) => id)).size === said(page, 'approve').length, true);
      await ready(page);
      await page.keyboard.press('r');
      await until(() => button(page, DECLINE_WORDS.other).count(), 1);
      await calm(page);
      const now = await card(page);
      await page.keyboard.press('1');
      await until(async () => (await card(page)) !== now, true);
      await page.keyboard.press('1');
      await still(page);
      same('断るのも、1件', said(page, 'decline').length, 1);
      quiet(page, '替わってすぐ');

      // 置いたキーの下で、1件が替わる。
      const held = await look(browser, many(), { before: (p) => p.addInitScript(() => window.addEventListener('keyup', (event) => window.lost && event.stopImmediatePropagation(), true)) });
      await shown(held, 1);
      await ready(held);
      await button(held, '承認する').focus();
      await held.keyboard.down(' ');
      held.book.drop(uuid('a', 1));
      await askAgain(held);
      await carded(held, '走る人2');
      await ready(held);
      await held.keyboard.up(' ');
      await still(held);
      same('Space を置いているあいだに、次の1件に替わったら、離しても、承認しない', [await focused(held), said(held, 'approve')], ['承認するA', []]);
      /** Enter で承認して、離した知らせが来ない（Mac の ⌘ と一緒の押しなど。⌘ を離した知らせは、来る）。 */
      const slipped = async (to) => {
        await held.evaluate(() => { window.lost = true; });
        await held.keyboard.press('Enter');
        await held.evaluate(() => { window.lost = false; });
        await held.keyboard.press('Meta');
        await carded(held, `走る人${to}`);
        await ready(held);
      };
      await slipped(3);
      await held.keyboard.press(' ');
      await carded(held, '走る人4');
      await ready(held);
      await held.keyboard.press('Enter');
      await carded(held, '走る人5');
      await ready(held);
      await slipped(6);
      await held.keyboard.press('a');
      await carded(held, '走る人7');
      await ready(held);
      await slipped(8);
      await button(held, '承認する').evaluate((el) => el.click()); // 読み上げの道具の押し
      await carded(held, '走る人9');
      same('そのあとの、ふつうの Space・Enter・近道のキー・読み上げの押しは、1度で効く。前の押しの、離した知らせが来ていなくても', said(held, 'approve').map(({ id }) => id), [2, 3, 4, 5, 6, 7, 8].map((n) => uuid('a', n)));
      quiet(held, '置いたままのキー');
    },

    async '申請：同じ動画の、次の1件でも、枠は作り直す'(browser) {
      const twin = { content: { video: { kind: 'youtube', id: film(1), startMs: null } } };
      const page = await look(browser, [asked(1, twin), asked(2, twin)]);
      await shown(page, 1);
      await ready(page);
      await until(async () => (await tube(page).textContent()).includes('x2'), true);
      await page.keyboard.press('m');
      await until(async () => (await tube(page).textContent()).includes('音あり'), true);
      await page.locator('iframe').evaluate((el) => { el.dataset.old = ''; });
      await page.keyboard.press('j');
      await carded(page, '走る人2');
      await until(async () => (await tube(page).textContent()).includes('x2'), true);
      same('前の枠は残らず、音を消して、はじめから', [await page.locator('iframe').count(), await page.locator('iframe[data-old]').count(), (await tube(page).textContent()).includes('音なし'), await button(page, '音を出す').count()], [1, 0, true, 1]);
      quiet(page, '同じ動画の枠');
    },

    async '申請：名前'(browser) {
      const [RIGHT, LEFT] = [{ ja: 'שלום', romaji: 'Shalom' }, { ja: 'مرحبا', romaji: 'Marhaba' }];
      const twin = { content: { video: { kind: 'youtube', id: film(1), startMs: null } } };
      const page = await look(browser, [asked(1, { owner: ownerOf(1, RIGHT), ...twin }), asked(2, { owner: ownerOf(2, LEFT), ...twin, nameOutdated: true }), asked(3, { owner: ownerOf(3, RIGHT), record: { description: RIGHT.ja }, content: { description: '12' }, nameOutdated: null }), asked(4)]);
      /** その所の字の、左の端の順。 */
      const along = (place, all) => place.evaluate((el, words) => {
        const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        const nodes = [];
        while (walk.nextNode()) nodes.push(walk.currentNode);
        const left = (word) => {
          const node = nodes.find((one) => one.data.includes(word));
          const range = document.createRange();
          range.setStart(node, node.data.indexOf(word));
          range.setEnd(node, node.data.indexOf(word) + word.length);
          return range.getBoundingClientRect().left;
        };
        return words.toSorted((a, b) => left(a) - left(b));
      }, all);
      const named = page.locator('[data-open] dt', { hasText: '名前' }).locator('+ dd');
      await carded(page, RIGHT.ja);
      await ready(page);
      const [one, two] = [timeOf(contentOf(1)), timeOf(contentOf(2))];
      const line = region(page, '同じ動画の、ほかの人の分').getByRole('listitem').first();
      await until(async () => (await line.textContent()).includes(two), true);
      same('右から左へ書く名前でも、同じ動画の行は、名前・タイム・どこに、の順', await along(line, [LEFT.ja, two, '確認待ち']), [LEFT.ja, two, '確認待ち']);
      same('並びの行も、名前・タイムの順', await along(page.locator('ul[aria-label="このあと"] li p').first(), [LEFT.ja, two]), [LEFT.ja, two]);
      same('直す前の名前でなければ、何も言わない', await named.textContent(), `${RIGHT.ja}（${RIGHT.romaji}）`);
      await button(page, '承認する').click();
      await carded(page, LEFT.ja);
      same('済ませた1件の行も', await along(page.locator('[data-open] + [role=status]'), ['済ませた', RIGHT.ja, one, '承認']), ['済ませた', RIGHT.ja, one, '承認']);
      await ready(page);
      same('名前が、管理者の直す前のものに戻っていたら、名前のそばで言う', await named.innerText().then((text) => text.replaceAll(/\s*\n\s*/g, '｜')), `${LEFT.ja}（${LEFT.romaji}）｜管理者が直す前の名前に、戻っています`);
      await button(page, '承認する').click();
      await carded(page, RIGHT.ja);
      await ready(page);
      same('分からないときは、そう言う', (await named.innerText()).split('\n').at(-1), '管理者が直す前の名前に戻っているかは、分かりません');
      same('前と後も、その順', await along(region(page, '直す所').locator('dd').first(), [RIGHT.ja, '→', '12']), [RIGHT.ja, '→', '12']);
      quiet(page, '名前');
    },

    async '申請：全部を読むまで、押せない'(browser) {
      const all = [asked(1, { content: { description: '説明' } }), asked(2), asked(3)];
      let go = () => {};
      const page = await look(browser, all);
      await carded(page, '走る人1');
      await ready(page);
      page.book.slow[uuid('a', 3)] = new Promise((done) => { go = done; });
      await until(() => page.book.asked.includes(uuid('a', 2)), true);
      same('先に読むのは、次の1件だけ。動画は、開いている1件だけ', [page.book.asked, page.films.length], [[uuid('a', 1), uuid('a', 2)], 1]);
      await button(page, '承認する').click();
      await shown(page, 2);
      await ready(page);
      await button(page, '承認する').click();
      await shown(page, 3);
      await calm(page);
      await button(page, '承認する').click({ force: true });
      await page.keyboard.press('a');
      await button(page, '断る').click();
      await calm(page);
      await page.keyboard.press('1');
      same('全部が届くまでは、動画とタイムは出るが、承認も、断るのも、送らない', [await open(page), await button(page, '承認する').getAttribute('aria-disabled'), said(page, 'approve').length, said(page, 'decline').length, (await words(page, 'dd')).at(-1)], [['走る人3', '20:03.34', film(3)], 'true', 2, 0, '読んでいます']);
      go();
      await ready(page);
      await button(page, '承認する').click();
      await until(() => card(page), '確認待ち');

      const far = await look(browser, all.map((one) => ({ ...one })), { desk: { early: { 'records/one': json(500, { error: 'failed' }) } } });
      await far.locator('[data-open]').getByText('この申請の全部を、読めませんでした。', { exact: false }).waitFor();
      same('読めなければ、そう言う。押せないまま', await button(far, '承認する').getAttribute('aria-disabled'), 'true');
      await calm(far); // 出たばかりの操作は、0.5 秒 受けない
      await button(far.locator('[data-open]'), 'もう一度').click();
      await ready(far);
      same('もう一度で、読める', await far.getByText('この申請の全部を、読めませんでした。', { exact: false }).count(), 0);
      quiet(page, '全部を読むまで');
      quiet(far, '読めない');
    },

    async '申請：一覧の続き'(browser) {
      const many = () => Array.from({ length: 14 }, (_, i) => asked(i + 1));
      const people = () => [2.5, 9.5].map((at, i) => someone(i + 1, { appliedAt: NOW - DAY + at * MINUTE }));
      const names = (...all) => all.map((one) => (typeof one === 'number' ? `走る人${one}` : one));
      const page = await look(browser, many(), { size: 6, desk: { applications: people() } });
      await until(async () => (await rest(page)).length, 13);
      same('手元の分が少なくなる前に、続きを読む。ほかの種類とも、古い順', [await card(page), await rest(page), await page.getByText('古い順に、14件まで出しています。', { exact: false }).count()], ['走る人1', names(2, '走者1', 3, 4, 5, 6, 7, 8, 9, '走者2', 10, 11, 12), 1]);
      for (const n of [1, 2]) {
        await shown(page, n);
        await ready(page);
        await button(page, '承認する').click();
      }
      await until(async () => (await rest(page)).length, 13);
      same('残りが減ったら、また続きを読む', [await card(page), (await rest(page)).slice(-3)], ['走者1', names(12, 13, 14)]);

      let go = () => {};
      const book = new Book(many(), { size: 6 });
      const does = book.does(json);
      const held = new Promise((done) => { go = done; });
      let calls = 0;
      const desk = new Desk({ until: NOW + 60 * MINUTE, applications: people(), does: { ...does, 'records/waiting': async (body, query) => { if (query.get('after')) { calls++; await held; if (calls === 1) return json(500, { error: 'failed' }); } return does['records/waiting'](body, query); } } });
      const late = await enter(browser, '/admin/queue', { desk, before: (_, context) => context.route(`${TUBE}/**`, (route) => route.fulfill({ contentType: 'text/html; charset=utf-8', body: PAGE })) });
      await carded(late, '走る人1');
      await calm(late);
      const ahead = names(2, '走者1', 3, 4, 5, 6);
      same('続きが来るまで、その先の時刻のものは、ほかの種類でも、まだ出さない', [await rest(late), await late.getByText('古い順に、7件まで出しています。', { exact: false }).count()], [ahead, 1]);
      go();
      await late.getByText('記録の申請を、読めませんでした。', { exact: false }).waitFor();
      same('続きが読めなければ、そう言う。くり返し頼まない', [await card(late), await rest(late), calls], ['走る人1', ahead, 1]);
      await button(late.locator('main'), 'もう一度').click();
      await until(async () => (await rest(late)).length, 13);
      same('もう一度で、続く', [await card(late), (await rest(late)).slice(5, 10), calls], ['走る人1', names(6, 7, 8, 9, '走者2'), 2]);
      // 手元の続きにある1件を開いているあいだに、1枚めを読み直しても、消えない。
      await button(late, '走る人12を開く').click();
      await carded(late, '走る人12');
      await ready(late);
      await askAgain(late);
      await calm(late);
      same('続きにある1件を開いていても、読み直しで、替わらない', [await card(late), (await rest(late)).length], ['走る人12', 13]);
      await button(late, '承認する').click();
      await carded(late, '走る人1');
      same('済ませると、いちばん古い1件へ', said(late, 'approve'), [{ id: uuid('a', 12), revision: 1 }]);
      // 読んである分の、終わりの1件を、先に済ませる。
      const end = await look(browser, Array.from({ length: 24 }, (_, i) => asked(i + 1)), { size: 12, desk: { applications: [11.5, 11.7].map((at, i) => someone(i + 1, { appliedAt: NOW - DAY + at * MINUTE })) } });
      await shown(end, 1);
      await ready(end);
      const rows = names(2, 3, 4, 5, 6, 7, 8, 9, 10, 11, '走者1', '走者2');
      same('読んである分の終わりまで', await rest(end), [...rows, '走る人12']);
      await button(end, '走る人12を開く').click();
      await carded(end, '走る人12');
      await ready(end);
      await button(end, '承認する').click();
      await carded(end, '走る人1');
      await still(end);
      same('済ませても、出ていた行は、消えない', await rest(end), rows);
      quiet(end, '終わりの1件');
      quiet(page, '続き');
      quiet(late, '遅い続き');
    },

    async '申請：キーと、後回し'(browser) {
      const page = await look(browser, [asked(1), asked(2), asked(3)], { desk: { applications: [someone(1, { appliedAt: NOW - DAY + 2.5 * MINUTE })], invitations: [] } });
      await shown(page, 1);
      await ready(page);
      const press = async (key, want) => { await page.keyboard.press(key); return carded(page, want); };
      same('J と K で、次と、前', [await press('j', '走る人2'), await press('J', '走者1'), await press('k', '走る人2'), await press('k', '走る人1'), await press('k', '走る人1')], ['走る人2', '走者1', '走る人2', '走る人1', '走る人1']);
      await calm(page);
      same('H で、後回し。並びの後ろへ', [await press('h', '走る人2'), await rest(page), await page.getByText('後回し・', { exact: false }).count()], ['走る人2', ['走者1', '走る人3', '走る人1'], 1]);
      await calm(page);
      same('もう1件', [await press('h', '走者1'), await rest(page)], ['走者1', ['走る人3', '走る人1', '走る人2']]);
      await calm(page);
      await page.keyboard.press('a');
      await page.keyboard.press('r');
      await page.keyboard.press('1');
      same('入室の申請は、キーで通さない', [await card(page), page.desk.asked.filter((name) => name.startsWith('applications/')).length], ['走者1', 0]);
      same('U で、最後に後回しにした1件から、戻して開く', [await press('u', '走る人2'), await rest(page)], ['走る人2', ['走者1', '走る人3', '走る人1']]);
      await calm(page);
      same('また U', [await press('u', '走る人1'), await rest(page), await button(page, '後回しを戻す').getAttribute('aria-disabled')], ['走る人1', ['走る人2', '走者1', '走る人3'], 'true']);
      // 効かない所。
      await ready(page);
      for (const key of ['Control+a', 'Alt+a', 'Meta+a', 'Shift+a', 'Shift+A', 'Shift+Tab']) await page.keyboard.press(key);
      await page.getByText('先に声をかけた人の控え').click();
      await page.getByRole('main').getByRole('textbox').first().click();
      await page.keyboard.type('arh1');
      await button(page, '緊急停止').click();
      await page.getByRole('dialog', { name: '緊急停止' }).waitFor();
      await page.keyboard.press('a');
      await page.keyboard.press('h');
      same('ほかのキーと一緒・打つ欄・開いた窓の中では、効かない', [await card(page), said(page, 'approve'), said(page, 'decline')], ['走る人1', [], []]);
      await page.keyboard.press('Escape');
      await page.getByRole('dialog', { name: '緊急停止' }).waitFor({ state: 'detached' });
      await calm(page);
      await page.keyboard.down('a');
      await page.keyboard.down('a'); // 押しっぱなし
      await page.keyboard.up('a');
      await carded(page, '走る人2');
      same('押しっぱなしでも、1件だけ', said(page, 'approve').length, 1);
      await ready(page);
      const let_go = keep(page.desk, 'records/approve');
      await page.keyboard.press('a');
      await until(() => button(page, '承認する').getAttribute('aria-disabled'), 'true');
      for (const key of ['h', 'j', 'u', 'a']) await page.keyboard.press(key);
      same('答えを待つあいだは、ほかの1件へ移らない', [await card(page), await until(() => said(page, 'approve').length, 2)], ['走る人2', 2]);
      let_go();
      await carded(page, '走者1');
      quiet(page, 'キー');
      // 残りが、後回しだけ。
      const few = await look(browser, [asked(1), asked(2)]);
      await ready(few);
      await few.keyboard.press('h');
      await carded(few, '走る人2');
      await calm(few);
      await few.keyboard.press('h');
      same('全部を後回しにしたら、はじめの1件に戻る', [await carded(few, '走る人1'), await rest(few)], ['走る人1', ['走る人2']]);
      quiet(few, '後回しだけ');
    },

    async '申請：動画の枠'(browser) {
      const films = ['film0000001', 'gone0000001', 'short000001', 'mute0000001', 'film0000005'];
      const page = await look(browser, films.map((id, i) => asked(i + 1, { content: { video: { kind: 'youtube', id, startMs: null } } })));
      await shown(page, 1);
      const state = async () => { const [, at, rate, sound, now] = (await tube(page).textContent()).split(' '); return [Number(at), rate, sound, now]; };
      same('2倍の速さで、音を消して、1分から、始まる', [await until(async () => (await state()).slice(1), ['x2', '音なし', '1']), (await state())[0] >= 60], [['x2', '音なし', '1'], true]);
      const said = () => page.locator('[data-open]').getByRole('status').textContent();
      same('返事が来ているあいだは、何も言わない', await said(), '');
      await page.keyboard.press('p');
      await until(async () => (await state())[3], '2');
      await button(page, '再生').waitFor();
      const [at] = await state();
      await page.keyboard.press('ArrowRight');
      same('5秒進める', Math.round(((await until(async () => Math.round(((await state())[0] - at) * 10) / 10, 5)))), 5);
      await page.keyboard.press('ArrowLeft');
      await page.keyboard.press('ArrowLeft');
      same('続けて押した分だけ、戻る', await until(async () => Math.round((at - (await state())[0]) * 10) / 10, 5), 5);
      await page.keyboard.press('s');
      await page.keyboard.press('m');
      same('速さと、音', [await until(async () => (await state()).slice(1, 3), ['x1', '音あり']), await button(page, '2倍').getAttribute('aria-pressed')], [['x1', '音あり'], 'false']);
      await button(page, '再生').click();
      await until(async () => (await state())[3], '1');
      const link = page.getByRole('link', { name: 'YouTube で開く' });
      same('YouTube で開く', await link.evaluate(({ href, target, rel }) => [href, target, rel]), [`https://www.youtube.com/watch?v=${films[0]}&t=60s`, '_blank', 'noopener noreferrer']);
      // よその窓・よその所からの文には、従わない。
      await page.evaluate(() => window.postMessage(JSON.stringify({ event: 'infoDelivery', info: { currentTime: 9999, duration: 99999 } }), '*'));
      await page.evaluate(async ([place, src]) => {
        const other = Object.assign(document.createElement('iframe'), { id: 'other', src });
        await new Promise((done) => { other.onload = done; document.body.append(other); });
        const heard = new Promise((done) => { addEventListener('message', ({ source }) => source === other.contentWindow && done()); });
        other.contentWindow.postMessage(JSON.stringify({ event: 'listening' }), place);
        await heard;
      }, [TUBE, `${TUBE}/embed/short000009?start=0&origin=${encodeURIComponent(FRAME)}`]);
      await page.evaluate(() => document.getElementById('other').remove());
      await calm(page);
      same('ほかの窓からの文には、従わない（同じ所の、別の枠からでも）', [(await page.locator('[data-open]').textContent()).includes('1666:39'), await said(), (await state())[0] > 50], [false, '', true]);

      const next = async (n, want) => { await ready(page); await button(page, '承認する').click(); await carded(page, `走る人${n}`); return until(said, want); };
      same('消された動画は、そう言う', await next(2, '消されたか、非公開の動画です。'), '消されたか、非公開の動画です。');
      same('次の1件に、前の知らせも、前の枠も、残らない', [await next(3, '1:00 より短い動画なので、はじめから再生しています。'), await page.locator('iframe').count(), await until(async () => (await state())[0] < 25, true)], ['1:00 より短い動画なので、はじめから再生しています。', 1, true]);
      const before = await places(page);
      const silent = '10秒たっても、YouTube から返事がありません。見られる動画かは、分かりません。';
      await ready(page);
      await button(page, '承認する').click();
      await carded(page, '走る人4');
      const hide = (hidden) => page.evaluate((to) => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => to }); document.dispatchEvent(new Event('visibilitychange')); }, hidden);
      await hide(true);
      await page.waitForTimeout(11_000);
      same('窓を裏に回しているあいだは、返事が無いと言わない', await said(), '');
      await hide(false);
      same('返事が無ければ、そう言う。押せないことには、しない', [await until(said, silent), await button(page, '承認する').getAttribute('aria-disabled')], [silent, 'false']);
      same('言っても、操作の場所は動かない', await places(page), before);
      same('鳴っているのは、いつも1つ', page.frames().length, 2);
      same('次の動画でも、2倍', [await next(5, ''), await until(async () => (await state()).slice(1, 3), ['x2', '音なし'])], ['', ['x2', '音なし']]);
      quiet(page, '動画の枠');
    },

    async '申請：枠に出せるのは、決めた所だけ'(browser) {
      const page = await look(browser, [asked(1)]);
      await shown(page, 1);
      const stopped = [];
      page.on('console', (message) => stopped.push(message.text()));
      const reached = [];
      await page.context().route('https://example.com/**', (route) => { reached.push(route.request().url()); return route.fulfill({ contentType: 'text/html', body: 'x' }); });
      const blocked = await page.evaluate(() => new Promise((done) => {
        const said = [];
        document.addEventListener('securitypolicyviolation', ({ effectiveDirective, blockedURI }) => { said.push(`${effectiveDirective} ${new URL(blockedURI).host}`); if (said.length === 2) done(said.toSorted((a, b) => a.localeCompare(b))); });
        for (const src of ['https://example.com/a', 'https://www.youtube.com/embed/film0000001']) document.body.append(Object.assign(document.createElement('iframe'), { src }));
      }));
      same('ほかの所の枠は、止まる', [blocked, reached], [['frame-src example.com', 'frame-src www.youtube.com'], []]);
      const script = await page.evaluate((src) => new Promise((done) => {
        document.addEventListener('securitypolicyviolation', ({ effectiveDirective }) => done(effectiveDirective), { once: true });
        document.head.append(Object.assign(document.createElement('script'), { src }));
      }), `${TUBE}/iframe_api`);
      same('枠を出す所のスクリプトは、ページには入らない', script.startsWith('script-src'), true);
    },

    async '申請：あとから届いても、操作の場所は動かない'(browser) {
      const LONG = 'https://example.com/' + 'とても長い切れ目の無い文'.repeat(8);
      for (const [width, height] of [[320, 640], [390, 664], [768, 1024], [1280, 800]]) {
        const twin = { video: { kind: 'youtube', id: film(1), startMs: null } };
        let go = () => {};
        const held = new Promise((done) => { go = done; });
        const page = await look(browser, [asked(1, { content: { description: LONG } }), asked(2, { at: 40, content: twin })], {
          width, height, records: [published(8, { content: twin })], desk: { since: NOW - DAY }, waitUntil: 'commit',
          before: (_, context) => context.route(`${TUBE}/**`, async (route) => { await held; await route.fallback(); }),
        });
        page.book.slow[uuid('a', 1)] = held;
        await carded(page, '走る人1');
        await button(page, '緊急停止').waitFor();
        await page.locator('header').first().getByRole('link', { name: /^1日1投稿/ }).waitFor();
        await still(page);
        const was = await places(page);
        go();
        await ready(page);
        await until(async () => (await region(page, '同じ動画の、ほかの人の分').getByRole('listitem').allTextContents()).join().includes('読んでいます'), false);
        await button(page, '止める').waitFor();
        await still(page);
        same(`${width}：全部・同じ動画の分・動画が、あとから届く`, await places(page), was);
        await page.evaluate(() => ['--font-data', '--font-figure'].forEach((name) => {
          const { style } = document.documentElement;
          style.setProperty(name, getComputedStyle(document.documentElement).getPropertyValue(name).split(',').slice(1).join(','));
        }));
        same(`${width}：数字の書体が、まだ届いていない（1px までの丸めは、数えない）`, (await places(page)).filter(([name, ...at], i) => name !== was[i][0] || at.some((it, j) => Math.abs(it - was[i][j + 1]) > 1)), []);
        quiet(page, `${width}`);
        await page.context().close();
      }
    },

    async '申請：押すまぎわに、場所が動いたら、受けない'(browser) {
      const page = await look(browser, [asked(1), asked(2, { at: 40 })], { width: 390, height: 664, hasTouch: true });
      await carded(page, '走る人1');
      await page.locator('header').first().waitFor();
      await ready(page);
      await still(page);
      // 送ってあると、ブラウザが送りを合わせて、画面の上では動かないことがある（動いていなければ、受ける）：合わせない形にして、動かす。
      const above = (px) => page.evaluate((px) => { document.documentElement.style.overflowAnchor = 'none'; document.querySelector('header').style.paddingBottom = `${px}px`; }, px);
      const tap = async (name) => { const { x, y, width, height } = await button(page, name).boundingBox(); await page.touchscreen.tap(x + width / 2, y + height / 2); };
      const sent = () => [said(page, 'approve').length, said(page, 'decline').length];
      const why = DECLINE_WORDS[DECLINE_REASONS[1]];
      await button(page, '断る').scrollIntoViewIfNeeded();
      await calm(page);
      for (const px of [30, 0]) {
        await above(px);
        for (const name of ['承認する', '断る']) await tap(name);
        same(`上が ${px}px に：承認も、断るのも、受けない`, [sent(), await button(page, why).count()], [[0, 0], 0]);
        await calm(page);
      }
      await tap('断る');
      await button(page, why).scrollIntoViewIfNeeded();
      await calm(page);
      await above(30);
      await tap(why);
      same('訳も、受けない', sent(), [0, 0]);
      await calm(page);
      await tap(why);
      await carded(page, '走る人2');
      same('落ち着けば、受ける', [sent(), said(page, 'decline')[0]?.why], [[0, 1], DECLINE_REASONS[1]]);
      quiet(page, '押すまぎわ');
      await page.context().close();
    },

    async '申請：幅・字の大きさ・低い画面'(browser) {
      const LONG = 'https://example.com/' + 'とても長い切れ目の無い文'.repeat(80);
      const NAME = { ja: 'とても長い名前のひとがいるとき', romaji: 'abcdefghijklmnopqrst' };
      for (const [width, height, size] of SIZES) {
        const what = `${width}×${height}・字${size}%`;
        const twin = { video: { kind: 'youtube', id: film(1), startMs: 3000 } };
        const page = await look(browser, [
          asked(1, { owner: ownerOf(1, NAME), content: { ...twin, description: LONG.slice(0, 1000), category: ['coop', 'npui', { enkanomiya: true }], loadExcludedMs: 1_100_000, tsurumi: { cycle: 'C', layout: null } } }),
          asked(2, { owner: ownerOf(2, NAME), record: {}, content: { description: LONG.slice(0, 1000), team: null } }),
          asked(3, { owner: ownerOf(3, null), approvable: false, content: { video: { kind: 'link', url: `https://example.com/${'a'.repeat(250)}` } } }),
        ], { width, height, records: Array.from({ length: 8 }, (_, i) => ({ ...published(20 + i, { content: twin }), owner: ownerOf(20 + i, NAME) })) });
        await page.evaluate((to) => { document.documentElement.style.fontSize = `${to}%`; }, size);
        const fit = async (where) => { await still(page); same(`${what}：${where}`, [await until(() => overflow(page), 0), await lost(page.getByRole('main'))], [0, []]); };
        await carded(page, NAME.ja);
        await page.locator('header').first().waitFor();
        await still(page);
        await ready(page);
        await button(page, '断る').click();
        await region(page, '同じ動画の、ほかの人の分').getByText('ほかに、3件').waitFor();
        await fit('訳を選ぶところ');
        await calm(page);
        await button(page, DECLINE_WORDS.text).click();
        await until(() => button(page, DECLINE_WORDS.text).count(), 0);
        await region(page, '直す所').getByText('編成').waitFor();
        await ready(page);
        await fit('直す申請');
        same(`${what}：済ませた1件`, (await did(page)).startsWith(`済ませた1件：${NAME.ja}`), true);
        await button(page, '承認する').click();
        await carded(page, '名前なし');
        await fit('承認できない申請');
        quiet(page, what);
        await page.context().close();
      }
    },

    async '申請：低い画面でも、押した結果が見える'(browser) {
      for (const [width, height] of [[320, 568], [360, 640], [390, 664], [844, 390], [768, 1024], [1280, 800]]) {
        const what = `${width}×${height}`;
        const page = await look(browser, [asked(1), asked(2), asked(3)], { width, height });
        await carded(page, '走る人1');
        await button(page, '緊急停止').waitFor();
        await ready(page);
        page.desk.early['records/approve'] = json(429, {}, { 'retry-after': '20' });
        await button(page, '承認する').click();
        await told(page, '走る人1の申請を承認できませんでした。混んでいます。');
        await still(page);
        same(`${what}：できなかった訳`, await seen(page.locator('[data-notice=fail]').first()), true);
        const visible = () => page.locator('[data-open] + [role=status]').evaluate((el) => { const r = el.getBoundingClientRect(); return el.textContent !== '' && r.top >= document.querySelector('header').getBoundingClientRect().bottom && r.bottom <= innerHeight + 0.5 && el.scrollHeight <= el.clientHeight + 1 && el.contains(document.elementFromPoint(r.right - 6, (r.top + r.bottom) / 2)); });
        await ready(page);
        await button(page, '断る').click();
        await calm(page);
        await button(page, DECLINE_WORDS.other).click();
        await carded(page, '走る人2');
        await still(page);
        same(`${what}：いちばん下の訳で断っても、済ませた1件が、そのまま見える`, await visible(), true);
        same(`${what}：次の1件は、動画から見える`, await page.locator('iframe').evaluate((el) => { const r = el.getBoundingClientRect(); return [r.top >= document.querySelector('header').getBoundingClientRect().bottom - 1, Math.min(r.bottom, innerHeight) - r.top > 100]; }), [true, true]);
        await ready(page);
        await button(page, '承認する').click();
        await carded(page, '走る人3');
        await still(page);
        same(`${what}：済ませた1件が、そのまま見える`, await visible(), true);
        same(`${what}：次の1件の、承認か動画が、そのまま見える`, await page.evaluate(() => [...document.querySelectorAll('[data-open] [aria-keyshortcuts=A], [data-open] iframe')].some((el) => { const r = el.getBoundingClientRect(); return r.top >= document.querySelector('header').getBoundingClientRect().bottom - 1 && r.top + 40 <= innerHeight; })), true);
        if (width >= 768 && height > 400) {
          await page.getByText('ほかに出すもの').evaluate((el) => el.scrollIntoView({ block: 'end' }));
          same(`${what}：見くらべるものを下まで送っても、動画は、頭の下に見えている`, await page.locator('iframe').evaluate((el) => { const r = el.getBoundingClientRect(); return r.top >= document.querySelector('header').getBoundingClientRect().bottom && r.bottom <= innerHeight; }), true);
        }
        quiet(page, what);
        await page.context().close();
      }
    },
  };
}
