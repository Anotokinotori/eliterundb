import { expect, test } from 'vitest';
import { addresses, count, day, item, many, oneOf, ownId, publicId, routeId, type SheetTo, thing, thingKey, thingOf } from './address.ts';
import { CATALOG_BASE } from './catalogBase.ts';
import { newId, newShortId, type RecordId, type RouteId, routeIdSchema, type RunId } from './id.ts';
import { addressOf, readAddress } from './pages.ts';

// 住所の読み書きの仕組み（DK-0137）。画面の表そのものは、pages.test.ts。

// この包みの型は、ブラウザと Node.js のどちらの口も持たない（tsconfig.json）。
const { URL } = globalThis as unknown as { URL: new (href: string, base: string) => { origin: string } };

const site = addresses(
  {
    home: { path: '/' },
    record: { path: '/records/$public' },
    routes: { path: '/routes/$public?', query: { segment: count, sort: oneOf('time', 'new') } },
    edit: { path: '/hunt/routes/$own/edit' },
    day: { path: '/calendar', query: { day } },
    guide: { path: '/guide/$item?' },
  },
  {
    aliases: { '/old': '/routes' },
    untouched: ['/oauth/', '/app/'],
    sheets: { setup: { steps: ['more'] }, character: { of: 'thing', steps: ['artifacts', 'talents'] }, run: { of: 'own' } },
    // 入口には、どれも出せない。カレンダーには、setup だけが出せない。
    over: (page, sheet) => page !== 'guide' && !(page === 'day' && sheet === 'setup'),
  },
);
const right = (href: string) => site.readAddress(href).href;

test('番号の字は、番号を作る側と同じ。自分の番号は、頭の12文字だけを書く', () => {
  for (let i = 0; i < 50; i++) {
    const short = newShortId<RecordId>();
    expect(publicId(short)).toBe(short);
    const run = newId<RunId>();
    expect(ownId(run)).toBe(run.replaceAll('-', '').slice(0, 12));
    expect(ownId(ownId(run) ?? '')).toBe(ownId(run));
  }
  for (const bad of ['', '0123456789a', '0123456789abc', '0123456789aI', '0123456789ai', '0123456789al']) expect(publicId(bad), bad).toBeNull();
  // v4 でない UUID・線の場所が違うもの・大文字は、読まない。
  for (const bad of ['', '7b1c2d3e4f5', '7b1c2d3e-4f50-1abc-8abc-0123456789ab', '7B1C2D3E4F50', '7b1c2d3e4f504abc8abc0123456789ab']) expect(ownId(bad), bad).toBeNull();
});

test('公開するルートの番号は、全部を書く。頭だけの形は、読まない（端末が作る番号なので、頭の同じ物を作れる）', () => {
  for (let i = 0; i < 50; i++) {
    const id = newId<RouteId>();
    expect(routeId(id)).toBe(id);
    expect(readAddress(addressOf('routes', { id }))).toMatchObject({ page: 'routes', id, strange: false });
  }
  const id = '7b1c2d3e-4f50-4abc-8abc-0123456789ab';
  for (const raw of [id, id.toUpperCase(), id.replaceAll('-', ''), id.slice(0, 13), '7b1c2d3e4f50', '0123456789ab', id.replace('-4abc', '-1abc'), `${id}0`]) expect(routeId(raw) !== null, raw).toBe(routeIdSchema.safeParse(raw).success);
  expect(readAddress(`/routes/${id.toUpperCase()}`).href, '大文字は、直す').toBe(`/routes/${id}`);
  for (const short of ['7b1c2d3e4f50', '7b1c2d3e', id.replaceAll('-', '')]) {
    expect(readAddress(`/routes/${short}`), short).toMatchObject({ page: null, strange: true });
    expect(() => addressOf('routes', { id: short }), short).toThrow();
  }
});

test('ゲームの物：番号で決まり、読む字は飾り。表の、全部の鍵と名前から、読み直せる', () => {
  for (const entry of CATALOG_BASE) {
    expect(entry.key, '住所に書ける鍵の形').toMatch(/^\d+(?:-\d+)?$/);
    const value = thingOf(entry.key, entry.name.en);
    expect(value).toMatch(/^(?:[a-z]+-)*\d+(?:-\d+)?$/);
    expect(thing(value)).toBe(value);
    expect(thingKey(value)).toBe(entry.key);
  }
  expect(thingOf('10000106', 'Mavuika')).toBe('mavuika-10000106');
  expect(thingOf('11511', "Ultimate Overlord's Mega Magic Sword")).toBe('ultimate-overlords-mega-magic-sword-11511');
  expect(thingOf('10000106')).toBe('10000106');
  expect(thing('10000106')).toBe('10000106');
  expect(thing('Mavuika-10000106'), '形の違う読む字は、落とす').toBe('10000106');
  expect(thing('マーヴィカ-10000106')).toBe('10000106');
  for (const bad of ['', 'mavuika', 'mavuika-', 'mavuika-1a', '1-2-3', '1-']) expect(thing(bad), bad).toBeNull();
});

test('ほかの値：決まった形だけを読む', () => {
  expect([count('1'), count('12'), count('0'), count('01'), count('-1'), count('1.5'), count('99999')]).toEqual(['1', '12', null, null, null, null, null]);
  expect([day('2026-12-24'), day('2028-02-29'), day('2026-02-29'), day('2026-13-01'), day('2026-1-1'), day('today')]).toEqual(['2026-12-24', '2028-02-29', null, null, null, null]);
  expect([item('first-run'), item('a'), item('-a'), item('a-'), item('A'), item('はじめ')]).toEqual(['first-run', 'a', null, null, null, null]);
  expect([many(count, 2)('1,2'), many(count, 2)('1,2,3'), many(count, 2)('1,x'), many(count, 2)('')]).toEqual(['1,2', null, null, null]);
});

test('道：小文字にし、重なった / と、終わりの / を取る。前の道は、今の道へ', () => {
  expect(right('/Routes/')).toBe('/routes');
  expect(right('//routes///0123456789AB')).toBe('/routes/0123456789ab');
  expect(right('/hunt/routes/7b1c2d3e-4f50-4abc-8abc-0123456789ab/edit')).toBe('/hunt/routes/7b1c2d3e4f50/edit');
  expect(right('/old?segment=2')).toBe('/routes?segment=2');
  expect(right('/%72outes')).toBe('/routes');
  expect(right('/?#top')).toBe('/#top');
});

test('? は、表の順に書く。1つの名前は1度だけ。, は、そのまま', () => {
  expect(right('/routes?sheet=setup,run.7b1c2d3e4f50&sort=time&segment=3')).toBe('/routes?segment=3&sort=time&sheet=setup,run.7b1c2d3e4f50');
  expect(right('/routes?sheet=setup%2Crun.7b1c2d3e4f50&sheet=setup')).toBe('/routes?sheet=setup,run.7b1c2d3e4f50');
  expect(right('/routes?segment=3&segment=4')).toBe('/routes?segment=3');
  expect(right('/calendar?day=2026-12-24&&')).toBe('/calendar?day=2026-12-24');
  // 正しい書き方は、もう1度読んでも変わらない。
  for (const href of ['/routes?b=%20&sheet=setup&a=1&sort=time#x', '/routes?segment=x&sort=new', '/nowhere/?q=1']) expect(right(right(href))).toBe(right(href));
});

test('知らない名前と、形の違う値は、読まずに、そのまま、うしろに残す', () => {
  const at = site.readAddress('/routes?utm=a%2Cb&sort=cost&segment=2&sheet=party.1');
  expect(at.query).toEqual({ segment: '2' });
  expect(at.href).toBe('/routes?segment=2&utm=a%2Cb&sort=cost&sheet=party.1');
  expect(at.strange).toBe(true);
  expect(site.readAddress('/routes?segment=2').strange).toBe(false);
});

const RUN = { name: 'run', id: '7b1c2d3e4f50', step: null };
const SETUP = { name: 'setup', id: null, step: null };
const PERSON = { name: 'character', id: 'mavuika-10000106', step: null };

test('重ねて開く入れ物：名前・番号・中の切り替え。知らない段は、読まない', () => {
  const of = (href: string) => site.readAddress(href).sheets;
  expect(of('/routes')).toEqual([]);
  expect(of('/calendar?sheet=run.7b1c2d3e4f50')).toEqual([RUN]);
  expect(of('/routes?sheet=character.mavuika-10000106')).toEqual([PERSON]);
  expect(of('/routes?sheet=character.mavuika-10000106.artifacts')).toEqual([{ ...PERSON, step: 'artifacts' }]);
  expect(of('/routes?sheet=setup.more'), '指す物の無い入れ物は、名前のすぐ後ろが、段').toEqual([{ ...SETUP, step: 'more' }]);
  expect(right('/routes?sheet=run.7b1c2d3e4f50.later')).toBe('/routes?sheet=run.7b1c2d3e4f50');
  expect(right('/routes?sheet=character.mavuika-10000106.later.x')).toBe('/routes?sheet=character.mavuika-10000106');
  expect(right('/routes?sheet=run.7b1c2d3e-4f50-4abc-8abc-0123456789ab'), '自分の物の番号は、頭だけ').toBe('/routes?sheet=run.7b1c2d3e4f50');
  // いつも、最後に書く。
  expect(right('/routes?sheet=setup&a=1&segment=2#x')).toBe('/routes?segment=2&a=1&sheet=setup#x');
});

test('入れ物を重ねるのは、2つまで。3つ以上なら、いちばん下と、いちばん上', () => {
  expect(site.readAddress('/routes?sheet=setup,run.7b1c2d3e4f50').sheets).toEqual([SETUP, RUN]);
  const three = site.readAddress('/routes?sheet=setup,run.7b1c2d3e4f50,character.mavuika-10000106');
  expect(three).toMatchObject({ sheets: [SETUP, PERSON], href: '/routes?sheet=setup,character.mavuika-10000106', strange: false });
  expect(right('/routes?sheet=setup,a,b,run.7b1c2d3e4f50')).toBe('/routes?sheet=setup,run.7b1c2d3e4f50');
});

test('読めない入れ物は、読まずに残す（1つでも読めなければ、全部）。出せない画面では、外す', () => {
  for (const raw of ['party.1', 'run', 'run.abc', 'character.mavuika', 'setup,party.1', 'toString', 'constructor.1', '']) {
    expect(site.readAddress(`/routes?sheet=${raw}`), raw).toMatchObject({ sheets: [], href: `/routes?sheet=${raw}`, strange: true });
  }
  for (const raw of ['setup', 'party.1', 'setup,run.7b1c2d3e4f50']) expect(site.readAddress(`/guide?sheet=${raw}`), raw).toMatchObject({ sheets: [], href: '/guide', strange: false });
  expect(site.readAddress('/calendar?sheet=setup,run.7b1c2d3e4f50')).toMatchObject({ sheets: [RUN], href: '/calendar?sheet=run.7b1c2d3e4f50', strange: false });
  expect(site.readAddress('/nowhere?sheet=setup')).toMatchObject({ page: null, sheets: [] });
});

test('入れ物の住所を作る・替える：形が違えば、投げる', () => {
  expect(site.addressOf('day', { query: { day: '2026-12-24' }, sheets: [{ name: 'run', id: '7b1c2d3e-4f50-4abc-8abc-0123456789ab' }] })).toBe('/calendar?day=2026-12-24&sheet=run.7b1c2d3e4f50');
  expect(site.changeSheets('/routes?segment=2&a=1&sheet=setup#x', [SETUP, { ...PERSON, step: 'talents' }])).toBe('/routes?segment=2&a=1&sheet=setup,character.mavuika-10000106.talents#x');
  expect(site.changeSheets('/routes?segment=2&sheet=setup', [])).toBe('/routes?segment=2');
  expect(site.changeSheets('/routes?sheet=party.1&a=1', [SETUP]), '読めなかった入れ物の上から書いたら、読めなかったほうは、残さない').toBe('/routes?a=1&sheet=setup');
  expect(site.changeQuery('/routes?sheet=setup', { segment: '2' }), 'ほかの条件を替えても、入れ物は残る').toBe('/routes?segment=2&sheet=setup');
  expect(site.changeSheets('/nowhere?a=1', [SETUP])).toBe('/nowhere?a=1');
  const bad: [string, SheetTo[]][] = [
    ['知らない名前', [{ name: 'party' }]],
    ['番号が無い', [{ name: 'run' }]],
    ['番号の形', [{ name: 'run', id: 'x' }]],
    ['知らない段', [{ ...PERSON, step: 'more' }]],
    ['3つ', [SETUP, SETUP, SETUP]],
  ];
  for (const [why, sheets] of bad) expect(() => site.addressOf('routes', { sheets }), why).toThrow();
  expect(() => site.addressOf('day', { sheets: [SETUP] }), '出せない画面').toThrow();
});

test('手続きの道は、1字も変えない', () => {
  const href = '/oauth/authorize?State=A%2cB&state=2&&redirect_uri=https%3A%2F%2Fexample.com%2F#X';
  expect(site.readAddress(href)).toMatchObject({ page: null, href, strange: false });
  expect(site.readAddress('/app/Open?b=1&a=2')).toMatchObject({ href: '/app/Open?b=1&a=2', strange: false });
});

test('どんな字が来ても、投げずに、サイトの中の道にする', () => {
  const inputs = ['', '/', '?', '#', '//example.com', '//example.com/routes', 'https://example.com/routes', '/\\example.com', '\\\\example.com', '/\t/example.com', '/\n/example.com', 'javascript:alert(1)', '/%', '/%E0%A4%A', '/routes?%=1&%E0%A4%A=%', '/routes?segment', '/routes?=1', '/routes?segment=%E0%A4%A', '/routes?sheet', '/routes?sheet=.', '/routes?sheet=,,,', '/routes?sheet=%E0%A4%A', '/routes?sheet=__proto__.1', '/records/', '/records/%2e%2e', '/routes/..', '/ルート'];
  for (const input of inputs) {
    const at = site.readAddress(input);
    const url = new URL(at.href, 'https://site.test/routes');
    expect(url.origin, input).toBe('https://site.test');
    expect(right(at.href), input).toBe(at.href);
  }
  expect(site.readAddress('/%').page, '壊れた % は、表に無い道').toBeNull();
  expect(site.readAddress('/records/abc').page, '番号の形でないものは、表に無い道').toBeNull();
  expect(site.readAddress('/records/abc').strange).toBe(true);
});

test('作る：番号と値の形が違えば、投げる', () => {
  expect(site.addressOf('home')).toBe('/');
  expect(site.addressOf('routes')).toBe('/routes');
  expect(site.addressOf('routes', { id: '0123456789ab', query: { segment: '2', sort: null } })).toBe('/routes/0123456789ab?segment=2');
  expect(site.addressOf('edit', { id: '7b1c2d3e-4f50-4abc-8abc-0123456789ab' })).toBe('/hunt/routes/7b1c2d3e4f50/edit');
  expect(() => site.addressOf('record', { id: 'runner name' })).toThrow();
  expect(() => site.addressOf('routes', { query: { segment: '0' } })).toThrow();
  // @ts-expect-error 番号の要る画面
  expect(() => site.addressOf('record')).toThrow();
  // @ts-expect-error 表に無い ? の名前
  expect(() => site.addressOf('day', { query: { segment: '1' } })).toThrow();
});

test('? の一部だけを替える：ほかの条件と、知らない名前は残る', () => {
  expect(site.changeQuery('/routes/0123456789ab?utm=1&segment=2&sort=time#x', { segment: '3' })).toBe('/routes/0123456789ab?segment=3&sort=time&utm=1#x');
  expect(site.changeQuery('/routes?segment=2&sort=time', { segment: null })).toBe('/routes?sort=time');
  // 読めなかった値の上から書いたら、読めなかったほうは、残さない。
  expect(site.changeQuery('/routes?sort=cost', { sort: 'new' })).toBe('/routes?sort=new');
  expect(site.changeQuery('/routes?sort=cost', { sort: null })).toBe('/routes');
  expect(site.changeQuery('/nowhere?a=1', { sort: 'new' })).toBe('/nowhere?a=1');
  expect(() => site.changeQuery('/routes', { other: '1' })).toThrow();
  // 知らない名前が、どの物にもある名前と、同じでも。
  expect(site.changeQuery('/routes?toString=1&constructor=2&segment=2', { segment: '3' })).toBe('/routes?segment=3&toString=1&constructor=2');
});
