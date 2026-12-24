// 画像の置き場所に載せるもの（dist）を作る（DK-0105）。載せるのは、別の段（ここでは、Cloudflare に触らない）。
//
// 1. サイトに、承認した分の絵の名前を聞く（`GET /api/pictures/icons`）。止めている・休んでいるなら、何もしない。
// 2. はじめの表と合わせて、要る画像の一覧を作り、今の置き場所の一覧（`/list.json`）と比べる。同じなら、何もしない（`republish` か、名指しで取り直すときのほか）。
// 3. 無いものだけを、取得元から、1つずつ、間をあけて取り、形を直す。取れなかったものは、そのまま（次の回で、また取る）。
// 4. 前からあるものは、今の置き場所から運ぶ（取得元からは、取り直さない）。1枚でも、中身が一覧と違えば、投げる。
// 5. 要らなくなったもの（承認を外した・絵の名前が変わった）を落とし、一覧を書いて、全部を確かめる。終わりに、もう1度、サイトに聞く
//    （取っているあいだに、止められた・承認を外されたなら、載せない）。
//
// - 途中で落ちたら、もう1度走らせる：dist にあるものは、取り直さない。
// - 「載せ直すか」（`changed`）は、出来たものが、今の置き場所と違うかで決まる（`republish` か、名指しで取り直したときは、同じでも、載せ直す）。
//   取得元が全部落ちている回は、`same`。
import { createHash } from 'node:crypto';
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { type PictureFile, type PictureForm, PICTURE_FORMS, pictureFilesOf, picturePath } from '@eliterundb/domain';
import { bytesWithin, type Get, getSource, type Sleep } from './source.ts';

/** 置き場所に載っているものの一覧（`/list.json`）。`files`：道 → 中身の印。`config`：ヘッダーと、Worker の設定の印。 */
export interface PictureList {
  readonly config: string;
  readonly files: Readonly<Record<string, string>>;
}

export interface MakeOptions {
  /** 止めているかと、承認した分を聞く、サイトの出どころ。 */
  readonly site: string;
  /** 置き場所の出どころ（neighbor.ts の `neighborOriginOf`）。 */
  readonly store: string;
  /** 置き場所に、まだ何も無い、はじめの回か。名乗らずに、一覧が無ければ、投げる（配信を切ってある所へ、載せ直さない）。 */
  readonly first: boolean;
  /** はじめの表の、絵の名前。 */
  readonly base: readonly string[];
  /** 取得元から取り直す絵の、名前。今の置き場所にあるものは、使わない（取り直せなければ、落ちる）。 */
  readonly again: readonly string[];
  /** 中身が、置き場所と同じでも、載せ直す（載せたものが、置き場所でそろったかを、もう1度見るとき）。ほかは、何も変えない。 */
  readonly republish: boolean;
  /** 作る所（dist）。 */
  readonly out: string;
  /** 応答のヘッダー（_headers）と、Worker の設定（wrangler.jsonc）の、中身。 */
  readonly headers: string;
  readonly config: string;
  readonly shrink: (png: Uint8Array, forms: readonly PictureForm[]) => Promise<ReadonlyMap<PictureForm, Uint8Array>>;
  readonly get: Get;
  readonly sleep: Sleep;
  readonly say: (line: string) => void;
}

export interface Made {
  /** `stopped`：配信を止めているので、何もしなかった。`same`：載せ直すものが、無い。`changed`：載せ直す。 */
  readonly state: 'stopped' | 'same' | 'changed';
  /** 新しく作った画像と、落とした画像の数。 */
  readonly made: number;
  readonly dropped: number;
  /** 取得元に無かった絵・取れなかった（か、おかしかった）絵の、名前。 */
  readonly absent: readonly string[];
  readonly failed: readonly string[];
}

/** 取得元への要求の、間（ミリ秒）。 */
const GAP_MS = 500;
/** 続けて、これだけ取れなければ、取得元が落ちていると見て、その回は、やめる。 */
const GIVE_UP = 5;
/** 前からあるものを運ぶときの、同時の数。 */
const CARRY_AT_ONCE = 8;
/** 無料の Workers の、1つの版に入るファイルの数（2万）より、少し手前。 */
export const FILES_MAX = 19_000;
/** 画像1枚の、大きさの上限（バイト）。今の、いちばん大きいものの、3倍ほど。 */
export const PICTURE_MAX_BYTES = 300_000;
/** サイトと置き場所への、1回の時間の上限と、試し直すまでの間と、答えの大きさの上限（バイト。一覧に `FILES_MAX` 枚が載っても、収まる）。 */
const [ANSWER_WAIT_MS, AGAIN_MS, ANSWER_MAX_BYTES] = [30_000, 3_000, 4_000_000];

const LIST = '/list.json';
const ICON = /^UI_[A-Za-z0-9_]{1,80}$/;
const PATH = new RegExp(`^/(?:${Object.keys(PICTURE_FORMS).join('|')})/UI_[A-Za-z0-9_]{1,80}\\.webp$`);
/** 作る所に、あってよいもの（書きかけも）。ほかのものがあれば、始めない（まちがった場所を指されて、そこのものを消さない）。 */
const OURS = new RegExp(`^(?:/_headers|${LIST.replace('.', '\\.')}|${PATH.source.slice(1, -1)})(?:\\.part)?$`);
const HASH = /^[0-9a-f]{64}$/;

const hashOf = (data: Uint8Array | string): string => createHash('sha256').update(data).digest('hex');
/** WebP で、終わりまであるか（頭に書いてある長さと、合うか）。 */
const isWebp = (data: Uint8Array): boolean => {
  const file = Buffer.from(data.buffer, data.byteOffset, data.byteLength);
  return /^RIFF....WEBP$/s.test(file.toString('latin1', 0, 12)) && file.readUInt32LE(4) + 8 === file.length;
};
/**
 * 置き場所の一覧（どれも、`{` で始まる）らしい答えか。作ったばかりの Worker は、どの道にも、ひな形の文を 200 で返すので、はじめて載せる回
 * （`--first`）だけ、これで「まだ何も無い」と見分ける。壊れた一覧は、`{` で始まるので、はじめて、と名乗っても、止まる。
 */
const isOurs = (data: Uint8Array): boolean => data[0] === 0x7b;
/** 読めなければ、null。 */
const jsonOf = (data: Uint8Array): unknown => {
  try {
    return JSON.parse(new TextDecoder().decode(data));
  } catch {
    return null;
  }
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 一覧の形か。 */
export function readList(value: unknown): PictureList | null {
  if (!isRecord(value) || typeof value.config !== 'string' || !isRecord(value.files)) return null;
  for (const [path, hash] of Object.entries(value.files)) if (!PATH.test(path) || typeof hash !== 'string' || !HASH.test(hash)) return null;
  return { config: value.config, files: value.files as Record<string, string> };
}

/** 一覧の文字。同じ中身なら、同じ文字。 */
const listText = ({ config, files }: PictureList): string => `${JSON.stringify({ config, files: Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1))) }, null, 1)}\n`;

export async function make(options: MakeOptions): Promise<Made> {
  const { site, store, first, base, out, headers, get, sleep, say } = options;

  /**
   * サイトか、置き場所に頼んで、終わりまで読む。届かない・途中で切れた・大きすぎる・向こうの不調（5xx）は、間をあけて、もう1度だけ頼む
   * （地図の道具と同じ。DK-0114）。止めている、の断り（503）も、頼み直してから、読む。
   */
  const ask = async (url: string): Promise<{ readonly status: number; readonly data: Uint8Array }> => {
    const once = async () => {
      const response = await get(url, { headers: { Accept: 'application/json, image/webp' }, redirect: 'error', signal: AbortSignal.timeout(ANSWER_WAIT_MS) });
      const data = await bytesWithin(response, ANSWER_MAX_BYTES);
      if (data === null) throw new Error('大きすぎる');
      return { status: response.status, data };
    };
    const answer = await once().catch(() => null);
    if (answer !== null && answer.status < 500) return answer;
    await sleep(AGAIN_MS);
    return once().catch(() => Promise.reject(new Error('サイトか、置き場所に、届きませんでした。')));
  };

  /** 承認した分の、絵の名前。止めている・休んでいるなら、null。 */
  const approvedIcons = async (): Promise<readonly string[] | null> => {
    const { status, data } = await ask(new URL('/api/pictures/icons', site).href);
    const body = jsonOf(data);
    if (status === 503 && isRecord(body) && (body.error === 'feature-stopped' || body.error === 'maintenance')) return null;
    if (status !== 200 || !isRecord(body) || !Array.isArray(body.icons)) throw new Error(`サイトが、絵の名前を答えませんでした（状態 ${status}）。`);
    return body.icons.filter((icon): icon is string => typeof icon === 'string' && ICON.test(icon));
  };

  const odd = (await pathsIn(out)).find((path) => !OURS.test(path));
  if (odd !== undefined) throw new Error(`作る所に、この道具のものでないものがあります（${odd}）。空の場所を、指してください。`);

  const icons = await approvedIcons();
  const nothing = { made: 0, dropped: 0, absent: [], failed: [] };
  if (icons === null) return { state: 'stopped', ...nothing };

  const answer = await ask(`${store}${LIST}`);
  const live = answer.status === 200 ? readList(jsonOf(answer.data)) : null;
  const isEmpty = answer.status === 404 || (answer.status === 200 && !isOurs(answer.data));
  if (live === null && !(first && isEmpty)) throw new Error(`置き場所の一覧を、読めませんでした（状態 ${answer.status}）。はじめて載せるときだけ、--first を付けます。`);

  const need = new Map<string, PictureFile>([...base, ...icons].flatMap(pictureFilesOf).map((file) => [picturePath(file), file]));
  if (need.size > FILES_MAX) throw new Error(`画像が、多すぎます（${need.size}）。`);
  const again = new Set(options.again);
  const known = new Set([...need.values()].map(({ name }) => name));
  for (const name of again) if (!known.has(name)) throw new Error(`取り直す絵が、表にありません（${name}）。`);
  const config = hashOf(JSON.stringify([headers, options.config]));
  const liveFiles = Object.entries(live?.files ?? {});
  /** 今の置き場所から、そのまま運ぶもの。 */
  const kept = new Map(liveFiles.filter(([path]) => need.has(path) && !again.has((need.get(path) as PictureFile).name)));
  const dropped = liveFiles.length - kept.size;
  const missing = Map.groupBy([...need].filter(([path]) => !kept.has(path)), ([, { name }]) => name);
  say(`要る画像 ${need.size}。置き場所に ${liveFiles.length}。取る絵 ${missing.size}。`);

  const fileOf = (path: string): string => join(out, ...path.split('/'));
  /** 途中で落ちても、書きかけのものが、その名前で残らないように、別の名前で書いてから、付け替える。 */
  const put = async (path: string, data: Uint8Array | string): Promise<void> => {
    const file = fileOf(path);
    await mkdir(dirname(file), { recursive: true });
    await writeFile(`${file}.part`, data);
    await rename(`${file}.part`, file);
  };
  const held = async (path: string): Promise<Uint8Array | null> => readFile(fileOf(path)).catch(() => null);

  /** 新しく作ったもの（道 → 中身の印）。 */
  const fresh: Record<string, string> = {};
  const [absent, failed]: [string[], string[]] = [[], []];
  let made = 0;
  let misses = 0;
  let asked = 0;
  for (const [name, wanted] of missing) {
    const ready = await Promise.all(wanted.map(async ([path]) => [path, await held(path)] as const));
    if (!again.has(name) && ready.every(([, data]) => data !== null && isWebp(data))) {
      for (const [path, data] of ready) fresh[path] = hashOf(data as Uint8Array);
      made += ready.length;
      continue;
    }
    if (misses >= GIVE_UP) {
      failed.push(name);
      continue;
    }
    if (asked++ > 0) await sleep(GAP_MS);
    if (asked % 100 === 0) say(`${asked} 枚め。`);
    const png = await getSource(get, sleep, name);
    if (png === 'absent') {
      absent.push(name);
      misses = 0;
      continue;
    }
    if (png === 'failed') {
      failed.push(name);
      misses += 1;
      continue;
    }
    misses = 0;
    let shrunk: ReadonlyMap<PictureForm, Uint8Array>;
    try {
      shrunk = await options.shrink(png, wanted.map(([, { form }]) => form));
    } catch (error) {
      say(`${name}：${error instanceof Error ? error.message : '直せない'}。`);
      failed.push(name);
      continue;
    }
    for (const [path, { form }] of wanted) {
      const data = shrunk.get(form);
      if (data === undefined) throw new Error(`${form} の形が、出来ていません。`);
      await put(path, data);
      fresh[path] = hashOf(data);
      made += 1;
    }
  }
  if (misses >= GIVE_UP) say('続けて取れないので、取得元が落ちていると見て、残りは、次の回にします。');

  const outcome = { made, dropped, absent, failed };
  const list: PictureList = { config, files: { ...Object.fromEntries(kept), ...fresh } };
  // 名指しで取り直したら、同じ絵でも、載せ直す（一覧にあるのに、置き場所に無いとき、一覧は同じになる）。
  if (live !== null && again.size === 0 && !options.republish && listText(list) === listText(live)) return { state: 'same', ...outcome };
  if (made === 0 && live === null) throw new Error('1枚も、取れませんでした。');

  // 前からあるものを、運ぶ。
  const carry = async (path: string, hash: string): Promise<void> => {
    const here = await held(path);
    if (here === null || hashOf(here) !== hash) {
      const { status, data } = await ask(`${store}${path}`);
      if (status !== 200 || hashOf(data) !== hash) throw new Error(`置き場所の画像が、一覧と違います（${path}）。`);
      await put(path, data);
    }
  };
  const queue = kept.entries();
  await Promise.all(Array.from({ length: CARRY_AT_ONCE }, async () => { for (const [path, hash] of queue) await carry(path, hash); }));

  await put(LIST, listText(list));
  await put('/_headers', headers);
  await tidy(out, list.files);
  // 取っているあいだに（はじめの回は、十数分かかる）、止められた・承認を外されたかもしれない。
  const now = await approvedIcons();
  if (now === null) return { state: 'stopped', ...nothing };
  if (icons.some((icon) => !now.includes(icon))) throw new Error('取っているあいだに、承認を外された絵があります。もう1度、走らせてください（取れた分は、取り直しません）。');
  return { state: 'changed', ...outcome };
}

/** 作る所にあるものの全部の、道（まだ無ければ、空）。 */
async function pathsIn(out: string): Promise<string[]> {
  const entries = await readdir(out, { recursive: true, withFileTypes: true }).catch((error: unknown) => {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  });
  return entries.filter((entry) => !entry.isDirectory()).map((entry) => join(entry.parentPath, entry.name).slice(join(out).length).replaceAll('\\', '/'));
}

/** 一覧に無いものを消し、残ったものが、一覧のとおりの、画像と、一覧と、ヘッダーの設定だけかを、確かめる。 */
async function tidy(out: string, files: Readonly<Record<string, string>>): Promise<void> {
  const known = new Set([LIST, '/_headers', ...Object.keys(files)]);
  for (const path of await pathsIn(out)) if (!known.has(path)) await rm(join(out, path));
  const left = await pathsIn(out);
  if (left.length !== known.size) throw new Error(`出来たものの数が、一覧と違います（${left.length} と ${known.size}）。`);
  for (const [path, hash] of Object.entries(files)) {
    const data = await readFile(join(out, path));
    if (hashOf(data) !== hash || !isWebp(data) || data.length > PICTURE_MAX_BYTES) throw new Error(`出来た画像が、おかしい（${path}）。`);
  }
}
