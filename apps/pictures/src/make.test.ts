import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { PictureForm } from '@eliterundb/domain';
import { afterEach, describe, expect, test } from 'vitest';
import { FILES_MAX, make, type MakeOptions, PICTURE_MAX_BYTES, readList } from './make.ts';

// 置き場所に載せるものを作る流れ（DK-0105）。サイト・置き場所・取得元・形を直す所は、作り物。書く先は、一時の場所。

const SITE = 'https://www.some-name.workers.dev';
const STORE = 'https://pictures.example.workers.dev';
const [FACE, SWORD, BOW, CROWN] = ['UI_AvatarIcon_Xx', 'UI_EquipIcon_Sword_Xx', 'UI_EquipIcon_Bow_Xx', 'UI_RelicIcon_99999_3'];
const FACE_FILES = ['/large/UI_AvatarIcon_Xx.webp', '/small/UI_AvatarIcon_Xx.webp', '/tall/UI_Gacha_AvatarIcon_Xx.webp'];
const twoOf = (icon: string) => [`/large/${icon}.webp`, `/small/${icon}.webp`];
/** 作り物の WebP（頭に、本物と同じに、長さを書く）。 */
const webp = (body: string): Uint8Array<ArrayBuffer> => {
  const data = new TextEncoder().encode(`RIFF....WEBP${body}`);
  new DataView(data.buffer).setUint32(4, data.length - 8, true);
  return data;
};

const outs: string[] = [];
afterEach(() => {
  for (const out of outs.splice(0)) rmSync(out, { recursive: true, force: true });
});
const filesIn = (out: string): string[] =>
  existsSync(out)
    ? readdirSync(out, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(out.length).replaceAll('\\', '/'))
        .toSorted()
    : [];

/** 作り物の世界：サイトの答え・置き場所に載っているもの・取得元。 */
function world() {
  const state = {
    /** サイトが答える、承認した分の絵の名前（か、答えそのもの）。 */
    icons: [] as string[] | (() => Response),
    /** 置き場所に、今、載っているもの（道 → 中身）。まだ何も無ければ、空。 */
    live: new Map<string, Uint8Array<ArrayBuffer>>(),
    /** 取得元の答え（省けば、ある）。 */
    source: (_name: string): 'ok' | 'absent' | 'down' => 'ok',
    /** 要求のたびに、先に呼ぶ（途中で、何かを起こす）。 */
    before: (_url: string): void => {},
  };
  const asked: string[] = [];
  const slept: number[] = [];
  const said: string[] = [];
  const get: MakeOptions['get'] = async (url) => {
    asked.push(url);
    state.before(url);
    const { origin, pathname } = new URL(url);
    if (origin === SITE) {
      expect(pathname).toBe('/api/pictures/icons');
      return typeof state.icons === 'function' ? state.icons() : Response.json({ icons: state.icons });
    }
    if (origin === STORE) {
      const data = state.live.get(pathname);
      return data === undefined ? new Response(null, { status: 404 }) : new Response(data);
    }
    const name = /\/([^/]+)\.png$/.exec(pathname)?.[1] ?? '';
    const answer = state.source(name);
    if (answer === 'down') throw new TypeError('fetch failed');
    return answer === 'absent' ? new Response(null, { status: 404 }) : new Response(name, { headers: { 'content-type': 'image/png' } });
  };
  const shrink = async (png: Uint8Array, forms: readonly PictureForm[]) => new Map(forms.map((form) => [form, webp(` ${form} ${new TextDecoder().decode(png)}`)] as const));
  const folder = () => {
    const out = mkdtempSync(join(tmpdir(), 'pictures-'));
    outs.push(out);
    return out;
  };
  const run = async (over: Partial<MakeOptions> = {}) => {
    const out = over.out ?? folder();
    asked.length = 0;
    const result = await make({ site: SITE, store: STORE, first: false, base: [FACE, SWORD], again: [], republish: false, out, headers: '/*\n', config: '{}', shrink, get, sleep: async (ms) => void slept.push(ms), say: (line) => void said.push(line), ...over });
    return { ...result, out, files: filesIn(out) };
  };
  /** 作ったものを、置き場所に載せる（載せる段の代わり。設定のファイルは、配られない）。 */
  const publish = (out: string) => {
    state.live = new Map(filesIn(out).filter((path) => path !== '/_headers').map((path) => [path, new Uint8Array(readFileSync(join(out, path)))]));
  };
  const listed = () => Object.keys(readList(JSON.parse(new TextDecoder().decode(state.live.get('/list.json'))))?.files ?? {});
  /** 取得元に取りに行った、絵の名前。 */
  const fetched = () => asked.filter((url) => !url.startsWith(SITE) && !url.startsWith(STORE)).map((url) => /\/([^/]+)\.png$/.exec(url)?.[1]);
  return { state, asked, slept, said, get, run, folder, publish, listed, fetched };
}
/** はじめの2つ（顔と剣）を、載せ終えた世界。 */
async function settled() {
  const made = world();
  const { out, state } = await made.run({ first: true });
  expect(state).toBe('changed');
  made.publish(out);
  made.slept.length = 0;
  return made;
}
const stop = (error: string) => () => Response.json({ error }, { status: 503 });

describe('はじめて載せる', () => {
  test('はじめの表と、承認した分の、画像・一覧・ヘッダーの設定だけが、出来る。取得元には、間をあけて、1つずつ', async () => {
    const { state, slept, run, fetched, publish, listed } = world();
    state.icons = [CROWN];
    const { files, out, ...result } = await run({ first: true });
    expect(result).toStrictEqual({ state: 'changed', made: 7, dropped: 0, absent: [], failed: [] });
    expect(files).toStrictEqual(['/_headers', ...FACE_FILES, ...twoOf(SWORD), ...twoOf(CROWN), '/list.json'].toSorted());
    expect(fetched()).toStrictEqual([FACE, 'UI_Gacha_AvatarIcon_Xx', SWORD, CROWN]);
    expect(slept).toStrictEqual([500, 500, 500]);
    publish(out);
    expect(listed()).toStrictEqual([...FACE_FILES, ...twoOf(SWORD), ...twoOf(CROWN)].toSorted());
    // 続けて走らせると、することが無い。
    const again = await run();
    expect([again.state, again.files, fetched()]).toStrictEqual(['same', [], []]);
  });

  test('一覧が無いのに、はじめて、と名乗らなければ、何も作らない（配信を切ってある所へ、載せ直さない）。一覧が読めない・落ちているときは、名乗っても', async () => {
    const { state, run, fetched, folder } = world();
    const out = folder();
    await expect(run({ out })).rejects.toThrow('--first');
    for (const text of ['{}', '{"config":"x","fil', '{"config":"x","files":{"/other.html":"0"}}', `{"config":"x","files":{"/small/../UI_X.webp":"${'0'.repeat(64)}"}}`]) {
      state.live.set('/list.json', new TextEncoder().encode(text));
      await expect(run({ out, first: true }), text).rejects.toThrow('一覧');
    }
    expect([filesIn(out), fetched()]).toStrictEqual([[], []]);
  });

  // 作ったばかりの Worker（ひな形の文を、どの道にも、200 で返す）。
  test.each(['Hello World!', '<!doctype html>', ''])('置き場所に、まだ、ほかの文しか無いとき（%j）：はじめて、と名乗れば、載せられる。名乗らなければ、止まる', async (text) => {
    const { state, run } = world();
    state.live.set('/list.json', new TextEncoder().encode(text));
    await expect(run()).rejects.toThrow('一覧');
    expect((await run({ first: true })).state).toBe('changed');
  });

  test('途中で落ちても、もう1度走らせれば、取れた分は、取り直さずに、続きから', async () => {
    const { run, fetched, folder } = world();
    const out = folder();
    let shrunk = 0;
    const broken = async (png: Uint8Array, forms: readonly PictureForm[]) => {
      if (shrunk++ === 2) return new Map<PictureForm, Uint8Array>();
      return new Map(forms.map((form) => [form, webp(` ${form} ${png.length}`)]));
    };
    await expect(run({ out, first: true, shrink: broken })).rejects.toThrow('出来ていません');
    // 書きかけのもの（落ちた所の、一時の名前）と、もう要らない画像の残り。
    writeFileSync(join(out, 'small', `${SWORD}.webp.part`), 'half');
    writeFileSync(join(out, 'small', `${BOW}.webp`), webp(' old'));
    const result = await run({ out, first: true });
    expect(result).toMatchObject({ state: 'changed', made: 5 });
    expect(fetched()).toStrictEqual([SWORD]);
    expect(result.files).toStrictEqual(['/_headers', ...FACE_FILES, ...twoOf(SWORD), '/list.json'].toSorted());
  });

  test('作る所に残っているものが、途中で切れている・画像でないなら、使わずに、取り直す', async () => {
    const { run, fetched, folder } = world();
    const whole = webp(' small and so on');
    // 同じ入れ物（RIFF）の、画像でないもの。長さは、合っている。
    const sound = whole.slice();
    sound.set(new TextEncoder().encode('WAVE'), 8);
    for (const spoiled of [sound, whole.slice(0, 20), whole.slice(0, 12), whole.slice(0, 5), new Uint8Array(), new TextEncoder().encode('<!doctype html>')]) {
      const out = folder();
      expect((await run({ out, first: true })).made).toBe(5);
      const path = join(out, 'small', `${SWORD}.webp`);
      const good = readFileSync(path);
      writeFileSync(path, spoiled);
      expect((await run({ out, first: true })).state).toBe('changed');
      expect([fetched(), readFileSync(path).equals(good)]).toStrictEqual([[SWORD], true]);
    }
  });

  test('作る所に、この道具のものでないものがあれば、始めない（そこのものを、消さない）', async () => {
    const { run, asked, folder } = world();
    for (const name of ['notes.txt', '.env', 'list.json.bak', 'UI_X.webp']) {
      const out = folder();
      writeFileSync(join(out, name), 'mine');
      await expect(run({ out, first: true }), name).rejects.toThrow('空の場所');
      expect([filesIn(out), asked]).toStrictEqual([[`/${name}`], []]);
    }
    // まだ無い場所は、作る。
    expect((await run({ out: join(folder(), 'new', 'dist'), first: true })).state).toBe('changed');
  });

  test('1枚も取れなければ、投げる（空の版を、載せない）', async () => {
    const { state, run } = world();
    state.source = () => 'down';
    await expect(run({ first: true })).rejects.toThrow('1枚も');
  });
});

describe('続けて載せる', () => {
  test('承認が増えたら、その分だけを、取得元から取り、前からのものは、置き場所から運ぶ', async () => {
    const { state, run, fetched, publish, listed } = await settled();
    const before = new Map(state.live);
    state.icons = [BOW];
    const { out, ...result } = await run();
    expect(result).toMatchObject({ state: 'changed', made: 2, dropped: 0 });
    expect(fetched()).toStrictEqual([BOW]);
    publish(out);
    expect(listed()).toStrictEqual([...FACE_FILES, ...twoOf(SWORD), ...twoOf(BOW)].toSorted());
    for (const path of FACE_FILES) expect(state.live.get(path)).toStrictEqual(before.get(path));
  });

  test('承認を外したら、その分が、落ちる', async () => {
    const { state, run, fetched, publish, listed } = await settled();
    state.icons = [BOW];
    publish((await run()).out);
    state.icons = [];
    const { out, ...result } = await run();
    expect(result).toMatchObject({ state: 'changed', made: 0, dropped: 2 });
    expect(fetched()).toStrictEqual([]);
    publish(out);
    expect(listed()).toStrictEqual([...FACE_FILES, ...twoOf(SWORD)].toSorted());
  });

  test('ヘッダーか、Worker の設定だけが変わっても、載せ直す（画像は、取り直さない）', async () => {
    for (const over of [{ headers: '/*\n  A: 1\n' }, { config: '{"name":"other"}' }]) {
      const { run, fetched, publish } = await settled();
      const { out, ...result } = await run(over);
      expect(result).toMatchObject({ state: 'changed', made: 0, dropped: 0 });
      expect(fetched()).toStrictEqual([]);
      publish(out);
      expect((await run(over)).state).toBe('same');
    }
  });

  test('取得元が全部落ちている回は、何も変わらない。続けて取れなければ、残りは、聞かない', async () => {
    const { state, run, fetched, said } = await settled();
    state.source = () => 'down';
    state.icons = Array.from({ length: 12 }, (_, i) => `UI_EquipIcon_Bow_No${i}`);
    const result = await run();
    expect(result).toMatchObject({ state: 'same', made: 0, failed: state.icons, files: [] });
    // 5枚まで（取得元2つ、2回ずつ）。
    expect(fetched()).toHaveLength(5 * 4);
    expect(said.at(-1)).toContain('取得元が落ちている');
  });

  test('取れない絵が続いても、あいだに「無い」と答えた絵があれば、取得元は動いていると見て、最後まで聞く', async () => {
    const { state, run, fetched } = await settled();
    const names = Array.from({ length: 9 }, (_, i) => `UI_EquipIcon_Bow_No${i}`);
    state.icons = names;
    state.source = (name) => (name === names[4] ? 'absent' : 'down');
    expect(await run()).toMatchObject({ state: 'same', absent: [names[4]], failed: names.filter((_, i) => i !== 4) });
    expect(new Set(fetched())).toStrictEqual(new Set(names));
  });

  test('一部だけ取れないとき・取得元に無いとき・おかしな絵のときは、取れた分だけを載せ、次の回で、また取る', async () => {
    const { state, run, fetched, publish, listed } = await settled();
    const [none, odd] = ['UI_EquipIcon_Bow_None', 'UI_EquipIcon_Bow_Odd'];
    state.icons = [none, odd, BOW];
    state.source = (name) => (name === none ? 'absent' : 'ok');
    const { out, ...result } = await run({
      shrink: async (png, forms) => {
        if (new TextDecoder().decode(png) === odd) throw new Error('何も、描かれていない');
        return new Map(forms.map((form) => [form, webp(` ${form}`)]));
      },
    });
    expect(result).toMatchObject({ state: 'changed', made: 2, absent: [none], failed: [odd] });
    publish(out);
    expect(listed()).not.toContain(`/small/${odd}.webp`);
    await run();
    expect(new Set(fetched())).toStrictEqual(new Set([none, odd]));
  });

  test('置き場所の画像が、一覧の印と違う・無いなら、投げる（まちがったものを、運ばない）', async () => {
    const [path = ''] = FACE_FILES;
    for (const spoil of [(live: Map<string, Uint8Array<ArrayBuffer>>) => live.set(path, webp(' other')), (live: Map<string, Uint8Array<ArrayBuffer>>) => live.delete(path)]) {
      const { state, run } = await settled();
      state.icons = [BOW];
      spoil(state.live);
      await expect(run()).rejects.toThrow(`一覧と違います（${path}）`);
    }
  });

  test('作る所に、前からのものの違う中身や、もう要らない画像が残っていても、置き場所のとおりに直す', async () => {
    const { state, asked, run, folder } = await settled();
    state.icons = [BOW];
    const [path = '', other = ''] = FACE_FILES;
    const out = folder();
    for (const [file, data] of [[path, webp(' other')], [other, webp(' small UI_AvatarIcon_Xx')], ['/small/UI_EquipIcon_Old.webp', webp(' old')]] as const) {
      mkdirSync(dirname(join(out, file)), { recursive: true });
      writeFileSync(join(out, file), data);
    }
    const { state: result, files } = await run({ out });
    expect(result).toBe('changed');
    expect(files).toStrictEqual(['/_headers', ...FACE_FILES, ...twoOf(SWORD), ...twoOf(BOW), '/list.json'].toSorted());
    expect(new Uint8Array(readFileSync(join(out, path)))).toStrictEqual(state.live.get(path));
    // 同じ中身で残っていたものは、運ばない。
    expect([asked.includes(`${STORE}${path}`), asked.includes(`${STORE}${other}`)]).toStrictEqual([true, false]);
  });

  test('出来た画像が、大きすぎる・画像でないなら、投げる', async () => {
    for (const body of ['x'.repeat(PICTURE_MAX_BYTES), null]) {
      const { state, run } = await settled();
      state.icons = [BOW];
      await expect(run({ shrink: async (_, forms) => new Map(forms.map((form) => [form, body === null ? new TextEncoder().encode('text') : webp(body)])) })).rejects.toThrow('おかしい');
    }
  });
});

describe('載せてある絵を、取り直す', () => {
  const odd = (icon: string) => new Map(twoOf(icon).map((path) => [path, webp(' stand-in')]));

  test('名指しした絵だけを、取得元から取り直す。ほかは、置き場所から運ぶ', async () => {
    const { state, run, fetched, publish, folder } = await settled();
    const good = new Map(state.live);
    // 代わりの絵が、載ってしまった。作る所にも、残っている。
    const out = folder();
    state.live = new Map([...state.live, ...odd(SWORD)]);
    state.live.delete('/list.json');
    for (const [path, data] of state.live) {
      mkdirSync(dirname(join(out, path)), { recursive: true });
      writeFileSync(join(out, path), data);
    }
    await run({ out, first: true });
    publish(out);
    expect(state.live.get(twoOf(SWORD)[0] ?? '')).toStrictEqual(webp(' stand-in'));
    expect((await run()).state).toBe('same');
    const result = await run({ out, again: [SWORD] });
    expect(result).toMatchObject({ state: 'changed', made: 2, dropped: 2, failed: [] });
    expect(fetched()).toStrictEqual([SWORD]);
    publish(out);
    expect(state.live).toStrictEqual(good);
  });

  test('一覧にあるのに、置き場所に無い絵も、直せる', async () => {
    const { state, run, publish, listed } = await settled();
    const good = new Map(state.live);
    const lose = () => {
      for (const path of twoOf(SWORD)) state.live.delete(path);
    };
    // ほかに変わりが無ければ、ふつうの回は、気づかない。取り直すと、一覧は同じでも、載せ直す。
    lose();
    expect((await run()).state).toBe('same');
    const { out, ...result } = await run({ again: [SWORD] });
    expect(result).toMatchObject({ state: 'changed', made: 2 });
    publish(out);
    expect(state.live).toStrictEqual(good);
    // ほかに変わりがあるとき。
    lose();
    state.icons = [BOW];
    await expect(run()).rejects.toThrow('一覧と違います');
    publish((await run({ again: [SWORD] })).out);
    expect(listed()).toStrictEqual([...FACE_FILES, ...twoOf(SWORD), ...twoOf(BOW)].toSorted());
    for (const path of twoOf(SWORD)) expect(state.live.get(path)).toStrictEqual(good.get(path));
  });

  test('取り直せなければ、その絵は落ち、次の回で、また取る', async () => {
    const { state, run, fetched, publish, listed } = await settled();
    state.source = () => 'down';
    const { out, ...result } = await run({ again: [SWORD] });
    expect(result).toMatchObject({ state: 'changed', made: 0, dropped: 2, failed: [SWORD] });
    publish(out);
    expect(listed()).toStrictEqual(FACE_FILES.toSorted());
    state.source = () => 'ok';
    expect(await run()).toMatchObject({ state: 'changed', made: 2, dropped: 0 });
    expect(fetched()).toStrictEqual([SWORD]);
  });

  test('表に無い名前なら、何も取らずに、投げる', async () => {
    const { run, fetched } = await settled();
    await expect(run({ again: [SWORD, BOW] })).rejects.toThrow(`表にありません（${BOW}）`);
    expect(fetched()).toStrictEqual([]);
  });
});

describe('中身が同じでも、載せ直す（--republish）', () => {
  test('置き場所にあるものを、そのまま、全部そろえる。取得元には、頼まない（消えた絵も、落とさない）', async () => {
    const { state, run, publish, fetched } = await settled();
    const good = new Map(state.live);
    for (const answer of ['ok', 'absent', 'down'] as const) {
      state.source = () => answer;
      const { out, files, ...result } = await run({ republish: true });
      expect([result, files.length, fetched()]).toStrictEqual([{ state: 'changed', made: 0, dropped: 0, absent: [], failed: [] }, good.size + 1, []]);
      publish(out);
      expect(state.live).toStrictEqual(good);
    }
  });

  test('置き場所に、無い・違うものがあれば、その場所を言って、済まない（ふつうの回は、気づかない）', async () => {
    const { state, run } = await settled();
    const good = new Map(state.live);
    const [path = ''] = twoOf(SWORD);
    for (const harm of [null, webp(' other')]) {
      state.live = new Map(good);
      if (harm === null) state.live.delete(path);
      else state.live.set(path, harm);
      expect((await run()).state).toBe('same');
      await expect(run({ republish: true })).rejects.toThrow(`置き場所の画像が、一覧と違います（${path}）`);
    }
  });

  test('止めている・一覧が無いときは、頼まれても、載せ直さない', async () => {
    const { state, run } = await settled();
    state.icons = stop('feature-stopped');
    expect(await run({ republish: true })).toMatchObject({ state: 'stopped', files: [] });
    state.icons = [];
    state.live.clear();
    await expect(run({ republish: true })).rejects.toThrow('一覧を、読めませんでした（状態 404）');
  });
});

describe('止めているあいだ', () => {
  test('配信（か、サイト）を止めていれば、置き場所にも取得元にも聞かずに、終わる', async () => {
    for (const code of ['feature-stopped', 'maintenance']) {
      const { state, asked, run } = await settled();
      state.icons = stop(code);
      expect(await run({ first: true })).toMatchObject({ state: 'stopped', files: [] });
      // 断りは、間をあけて、もう1度だけ聞いてから、読む。
      expect(asked).toStrictEqual([`${SITE}/api/pictures/icons`, `${SITE}/api/pictures/icons`]);
    }
  });

  test('同じ名前の断りでも、503 でなければ、止めている、と読まない（落ちる）', async () => {
    const { state, run } = await settled();
    for (const status of [200, 400, 500]) {
      state.icons = () => Response.json({ error: 'feature-stopped' }, { status });
      await expect(run(), String(status)).rejects.toThrow('絵の名前を答えませんでした');
    }
  });

  test('取っているあいだに止められたら、載せる、と言わない', async () => {
    const { state, run } = await settled();
    state.icons = [BOW];
    state.before = (url) => {
      if (url.includes(BOW)) state.icons = stop('feature-stopped');
    };
    expect(await run()).toMatchObject({ state: 'stopped', made: 0 });
  });

  test('取っているあいだに、承認を外されたら、投げる。もう1度走らせれば、その絵を除いて、続きから。増えただけなら、投げない', async () => {
    const { state, run, fetched, folder } = await settled();
    const out = folder();
    state.icons = [BOW, CROWN];
    state.before = (url) => {
      if (url.includes(BOW)) state.icons = [CROWN];
    };
    await expect(run({ out })).rejects.toThrow('承認を外された');
    const again = await run({ out });
    expect(again).toMatchObject({ state: 'changed', made: 2, files: ['/_headers', ...FACE_FILES, ...twoOf(SWORD), ...twoOf(CROWN), '/list.json'].toSorted() });
    expect(fetched()).toStrictEqual([]);

    // 1つ外れて、別の1つが増えた（数は、同じ）。
    state.icons = [BOW];
    state.before = (url) => {
      if (url.includes(BOW)) state.icons = [CROWN];
    };
    await expect(run()).rejects.toThrow('承認を外された');

    state.icons = [CROWN];
    state.before = (url) => {
      if (url.includes(CROWN)) state.icons = [BOW, CROWN];
    };
    expect(await run()).toMatchObject({ state: 'changed', made: 2 });
  });

  test('サイトが、ほかの答えを返す・届かないときは、投げる（承認した分が無いもの、と読まない）', async () => {
    const { state, run } = await settled();
    for (const answer of [() => Response.json({ error: 'failed' }, { status: 500 }), () => Response.json({ icons: [] }, { status: 500 }), () => Response.json({ error: 'busy' }, { status: 503 }), () => new Response('<!doctype html>'), () => Response.json({}), () => Promise.reject(new TypeError('fetch failed')) as never]) {
      state.icons = answer;
      await expect(run()).rejects.toThrow('サイト');
    }
  });
});

test('サイトの答えた名前のうち、絵の名前の形でないものは、使わない', async () => {
  const { state, run, fetched } = await settled();
  state.icons = ['../../evil', 'UI_A/../B', 'UI_', 'https://evil.example/UI_X', 'UI_X?y', 1 as never];
  expect((await run()).state).toBe('same');
  expect(fetched()).toStrictEqual([]);
});

test('載せられる数を越えたら、何も取らずに、投げる', async () => {
  const { run, fetched } = await settled();
  await expect(run({ base: Array.from({ length: FILES_MAX }, (_, i) => `UI_EquipIcon_No${i}`) })).rejects.toThrow('多すぎます');
  expect(fetched()).toStrictEqual([]);
});

describe('サイトと置き場所への、頼み直し（DK-0114 と同じ）', () => {
  /** 当たる要求の、はじめの `times` 回だけを、`answer` に差し替える。 */
  const failing = (made: Awaited<ReturnType<typeof settled>>, match: (url: string) => boolean, answer: () => Response, times: number) => {
    let left = times;
    return (over: Partial<MakeOptions> = {}) => made.run({ ...over, get: async (url, init) => (match(url) && left-- > 0 ? answer() : made.get(url, init)) });
  };
  const cut = () => new Response(new ReadableStream({ start: (to) => to.error(new TypeError('terminated')) }));
  const bad: [string, () => Response][] = [['不調', () => new Response(null, { status: 502 })], ['届かない', () => { throw new TypeError('fetch failed'); }], ['途中で切れた', cut], ['大きすぎる', () => new Response(new Uint8Array(4_000_001))]];

  test('1度だけなら、3秒あけて、頼み直して、進む。2度なら、投げる（どの要求でも）', async () => {
    const targets: [string, (url: string) => boolean][] = [['サイト', (url) => url.startsWith(SITE)], ['一覧', (url) => url === `${STORE}/list.json`], ['運ぶ絵', (url) => url === `${STORE}${FACE_FILES[0]}`]];
    for (const [what, match] of targets) {
      for (const [how, answer] of bad) {
        const made = await settled();
        made.state.icons = [BOW];
        expect(await failing(made, match, answer, 1)(), `${what} ${how}`).toMatchObject({ state: 'changed', made: 2 });
        expect(made.slept.filter((ms) => ms === 3000), `${what} ${how}`).toHaveLength(1);
        await expect(failing(made, match, answer, 2)(), `${what} ${how}`).rejects.toThrow(/サイト|置き場所/);
      }
    }
  });

  test('「無い」（404）は、頼み直さない。答えの大きさは、ちょうどまで読む', async () => {
    const made = await settled();
    made.state.live.delete('/list.json');
    await expect(made.run()).rejects.toThrow('--first');
    expect([made.asked.filter((url) => url.endsWith('/list.json')).length, made.slept]).toStrictEqual([1, []]);
    const icons = JSON.stringify({ icons: [] });
    expect((await failing(await settled(), (url) => url.startsWith(SITE), () => new Response(icons.padEnd(4_000_000)), 2)()).state).toBe('same');
  });

  test('答えが返らないままなら、時間で切る（どの要求にも、時間の上限が付いている）', async () => {
    const made = await settled();
    made.state.icons = [BOW];
    const limited: boolean[] = [];
    await made.run({ get: async (url, init) => (limited.push(init.signal instanceof AbortSignal), made.get(url, init)) });
    expect([limited.length > 5, limited.every(Boolean)]).toStrictEqual([true, true]);
  });
});
