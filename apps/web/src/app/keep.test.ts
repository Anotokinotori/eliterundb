import type { SyncKindName } from '@eliterundb/sync';
import { describe, expect, it } from 'vitest';
import { inIosTab, Keeping } from './keep.ts';

const IPHONE = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1', maxTouchPoints: 5 };
const MAC = { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15', maxTouchPoints: 0 };
const ANDROID = { userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36', maxTouchPoints: 5 };

it.each<[string, Parameters<typeof inIosTab>[0], boolean]>([
  ['iPhone', IPHONE, true],
  ['iPhone の Chrome', { ...IPHONE, userAgent: IPHONE.userAgent.replace('Version/26.0', 'CriOS/143.0.0.0') }, true],
  ['iPad（Mac と名乗る）', { ...MAC, maxTouchPoints: 5 }, true],
  ['ホーム画面から開いた', { ...IPHONE, standalone: true }, false],
  ['Mac', MAC, false],
  ['Android', ANDROID, false],
])('勧める端末か：%s', (_what, browser, yes) => expect(inIosTab(browser)).toBe(yes));

describe('書いた、すぐあと', () => {
  const setUp = (browser = IPHONE, kept: Record<string, string> = {}) => {
    const did: string[] = [];
    const load = { fails: false, wait: Promise.resolve() };
    const keeping = new Keeping({
      memory: { get: (name) => kept[name] ?? null, set: (name, value) => void (kept[name] = value ?? '') },
      browser: { ...browser, storage: { persist: async () => (did.push('頼む'), Promise.reject(new Error('答えない'))) } },
      load: async () => {
        did.push('勧めを読む');
        await load.wait;
        if (load.fails) throw new Error('届かない');
        return () => null;
      },
    });
    const settle = () => new Promise((done) => setTimeout(done));
    const wrote = async (kind: SyncKindName, only = true) => (keeping.wrote(kind, only), await settle(), keeping.shown() !== null);
    return { did, kept, load, keeping, wrote };
  };

  it('保存を残してもらう依頼は、はじめに書いたときの、1回だけ', async () => {
    const { did, kept, wrote } = setUp(ANDROID);
    expect(did).toEqual([]);
    for (const kind of ['publishChoices', 'route', 'run'] as const) expect(await wrote(kind)).toBe(false);
    expect(did).toEqual(['頼む']);
    const next = setUp(ANDROID, kept);
    await next.wrote('route');
    expect(next.did, '開き直しても').toEqual([]);
  });

  it('勧めは、作った物が、この端末だけにあるときに、1回だけ', async () => {
    const { did, kept, keeping, wrote } = setUp();
    expect([await wrote('publishChoices'), await wrote('routeDraft'), await wrote('route', false)], '選び・書きかけ・もう同期している').toEqual([false, false, false]);
    expect(did).toEqual(['頼む']);
    expect(await wrote('route')).toBe(true);
    expect(keeping.due(), '出すまでは').toBe(true);
    setUp(IPHONE, kept).keeping.told();
    expect(keeping.due(), 'ほかのタブで出したあとは').toBe(false);
    await wrote('run');
    expect(did).toEqual(['頼む', '勧めを読む']);
    expect(await setUp(IPHONE, kept).wrote('route'), '開き直しても、出さない').toBe(false);
  });

  it('束を読んでいるあいだに、ほかのタブで出したら、出さない', async () => {
    const { kept, load, keeping, wrote } = setUp();
    let arrive = () => {};
    load.wait = new Promise((done) => (arrive = done));
    expect(await wrote('route'), '読んでいる途中').toBe(false);
    setUp(IPHONE, kept).keeping.told();
    arrive();
    await load.wait;
    expect(await wrote('run', false)).toBe(false);
    expect(keeping.shown()).toBeNull();
  });

  it('届かなければ、次に書いたときに、また読む', async () => {
    const { load, wrote } = setUp();
    load.fails = true;
    expect(await wrote('route')).toBe(false);
    load.fails = false;
    expect(await wrote('route')).toBe(true);
  });
});
