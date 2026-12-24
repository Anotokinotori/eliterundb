// 命令を、本物の通信なしで走らせるための、差し替え（command.test.ts が、`node --import` で先に読ませる。試験だけが使う）。
//
// - サイト（localhost:8280）：FAKE_SITE が stopped なら、止めている、と答える。
// - 置き場所（localhost:8282）：FAKE_LIVE のフォルダの中身を返す。
// - ほか：公式の、作り物の答え。待つ間（setTimeout）は、待たずに済ませる。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fakeMap, officialAnswer } from './fake-official.ts';

const live = process.env.FAKE_LIVE ?? '';
const maps = new Map([['2', fakeMap()]]);
Object.assign(globalThis, {
  setTimeout: (work: () => void) => setImmediate(work),
  fetch: async (url: string): Promise<Response> => {
    const at = new URL(url);
    if (at.origin === 'http://localhost:8280') return process.env.FAKE_SITE === 'stopped' ? Response.json({ error: 'feature-stopped' }, { status: 503 }) : Response.json({ at: null, kinds: {} });
    if (at.origin === 'http://localhost:8282') return existsSync(join(live, at.pathname)) ? new Response(readFileSync(join(live, at.pathname))) : new Response(null, { status: 404 });
    if (!['sg-public-api-static.hoyolab.com', 'act-webstatic.hoyoverse.com', 'act-upload.hoyoverse.com'].includes(at.hostname)) throw new Error(`知らない相手：${at.hostname}`);
    return officialAnswer(maps, at);
  },
});
