// WebKit（ほかも）で、新しい窓を開いて小さな頁を読むことを、くり返す。止まったら、サーバーから見て、どこまで来たかを書く。
// 使い方：node loop.mjs <ブラウザ> <サーバー：v4|both|v6> <住所：localhost|127.0.0.1> <秒> <列の数>
import { createServer } from 'node:http';
import { createGzip } from 'node:zlib';
import { createRequire } from 'node:module';
const require = createRequire(process.env.FROM ?? import.meta.url);
const pw = require('playwright');
const [engine = 'webkit', listen = 'v4', host = 'localhost', seconds = '60', lanes = '4'] = process.argv.slice(2);
const PORT = Number(process.env.PORT ?? 4870);
const sockets = new Map(); // つながった所（番号 → 様子）
let nth = 0;
const seen = new Map(); // 頼みの住所 → 時刻
const answer = (req, res) => {
  seen.set(req.url, [Date.now(), req.socket.nth]);
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.setHeader('cache-control', 'no-cache');
  if (!process.env.GZIP) return res.end('<!doctype html><title>小さな頁</title><p>届いた');
  // 本物と同じ形：縮めて、長さを言わずに、流す。
  res.setHeader('content-encoding', 'gzip');
  const zip = createGzip();
  zip.pipe(res);
  zip.end(`<!doctype html><title>小さな頁</title><p>届いた${'<!-- 長さをそろえる -->'.repeat(60)}`);
};
const servers = [];
const on = (address) => new Promise((ok, no) => {
  const s = createServer(answer);
  s.on('connection', (c) => { c.nth = ++nth; sockets.set(c.nth, { at: Date.now(), from: `${c.remoteAddress}:${c.remotePort}`, read: () => c.bytesRead, wrote: () => c.bytesWritten, gone: false }); c.on('close', () => { const k = sockets.get(c.nth); if (k) k.gone = Date.now(); }); });
  s.on('clientError', (e, c) => { console.log(`サーバー：clientError ${e.code}`); c.destroy(); });
  s.once('error', no);
  s.listen(PORT, address, () => { servers.push(s); ok(); });
});
if (listen !== 'v6') await on('127.0.0.1');
if (listen !== 'v4') await on('::1');
const browser = await pw[engine].launch();
const end = Date.now() + Number(seconds) * 1000;
let tries = 0;
let stuck = 0;
const took = [];
await Promise.all(Array.from({ length: Number(lanes) }, async (_, lane) => {
  for (let k = 0; Date.now() < end; k++) {
    tries++;
    const path = `/?${lane}-${k}`;
    const context = await browser.newContext();
    const page = await context.newPage();
    const heard = [];
    page.on('request', (r) => heard.push(`${Date.now()} → ${r.url().slice(-20)}`));
    page.on('requestfinished', () => heard.push(`${Date.now()} 済`));
    page.on('requestfailed', (r) => heard.push(`${Date.now()} × ${r.failure()?.errorText}`));
    const from = Date.now();
    const before = nth;
    const ok = await page.goto(`http://${host}:${PORT}${path}`, { timeout: 10_000 }).then(() => true, (e) => e.message.split('\n')[0]);
    if (ok === true) took.push(Date.now() - from);
    else {
      stuck++;
      const open = [...sockets].filter(([n, s]) => n > before && s.at >= from).map(([n, s]) => ({ n, ms: s.at - from, from: s.from, read: s.read(), wrote: s.wrote(), gone: s.gone ? s.gone - from : false }));
      console.log(`止まった（${lane}-${k}）：${ok}。サーバーに届いた頼み：${seen.has(path) ? `${seen.get(path)[0] - from}ms（つながり ${seen.get(path)[1]}）` : 'なし'}。頼みの無いつながり：${JSON.stringify(open.filter((o) => o.read === 0))}。音：${heard.map((h) => { const [t, ...r] = h.split(' '); return `${Number(t) - from} ${r.join(' ')}`; }).join(' / ')}`);
    }
    await context.close();
  }
}));
took.sort((a, b) => a - b);
console.log(`${engine}・サーバー ${listen}・${host}：${tries} 回のうち、止まった ${stuck}。まんなか ${took[took.length >> 1]}ms・長いほう ${took.slice(-3)}。つながり ${nth}`);
await browser.close();
for (const s of servers) { s.closeAllConnections(); s.close(); }
