// 命令を、本物の通信なしで走らせるための、差し替え（command.test.ts が、`node --import` で先に読ませる。試験だけが使う）。
//
// - サイト（localhost:8280）：FAKE_SITE が stopped なら、止めている、と答える。承認した分は、無い。
// - 置き場所（localhost:8281）：FAKE_LIVE のフォルダの中身を返す。
// - ほか：取得元。FAKE_ICONS に並べた名前だけ、模様のある絵があり、ほかは、無い（404）。待つ間（setTimeout）は、待たずに済ませる。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import sharp from 'sharp';

const live = process.env.FAKE_LIVE ?? '';
const icons = new Set((process.env.FAKE_ICONS ?? '').split(','));

const draw = async (width: number, height: number): Promise<Uint8Array<ArrayBuffer>> => {
  const pixels = new Uint8Array(width * height * 4).map((_, i) => (i % 4 === 3 ? 255 : (i * 7) % 256));
  return new Uint8Array(await sharp(pixels, { raw: { width, height, channels: 4 } }).png().toBuffer());
};
Object.assign(globalThis, {
  setTimeout: (work: () => void) => setImmediate(work),
  fetch: async (url: string): Promise<Response> => {
    const at = new URL(url);
    if (at.origin === 'http://localhost:8280') return process.env.FAKE_SITE === 'stopped' ? Response.json({ error: 'feature-stopped' }, { status: 503 }) : Response.json({ icons: [] });
    if (at.origin === 'http://localhost:8281') return existsSync(join(live, at.pathname)) ? new Response(readFileSync(join(live, at.pathname))) : new Response(null, { status: 404 });
    if (!['enka.network', 'gi.yatta.moe'].includes(at.hostname)) throw new Error(`知らない相手：${at.hostname}`);
    const name = /([^/]+)\.png$/.exec(at.pathname)?.[1] ?? '';
    if (!icons.has(name)) return new Response(null, { status: 404 });
    return new Response(name.startsWith('UI_Gacha_') ? await draw(320, 1024) : await draw(256, 256), { headers: { 'content-type': 'image/png' } });
  },
});
