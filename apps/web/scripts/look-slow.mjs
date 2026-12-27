// 遅い機械のまね。確かめが、速さに頼っていないかを見る（DK-0089）。`npm run look -- <ブラウザ> --slow <まね>`。
// - draw：画面の描き直しと、大きさ・送り・幅が替わった知らせが、いつも遅れる。
// - frame：次のこまが、いつも遅れる。
// - reply：API の答えと、分けた束が、ばらばらに遅れて届く。
// - cpu：CPU を、ほかの仕事でふさぐ。
import { Worker } from 'node:worker_threads';

export const SLOW = ['draw', 'frame', 'reply', 'cpu'];
const LATE = Number(process.env.LOOK_LATE) || 150;
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** ページの中で、読み込む前に走る。 */
function draw(late) {
  const wait = globalThis.setTimeout.bind(globalThis);
  const Channel = globalThis.MessageChannel; // React は、描き直しの順番を、これで待つ
  globalThis.MessageChannel = class extends Channel {
    constructor() {
      super();
      for (const port of [this.port1, this.port2]) {
        const send = port.postMessage.bind(port);
        port.postMessage = (...all) => void wait(() => send(...all), late);
      }
    }
  };
  for (const name of ['ResizeObserver', 'IntersectionObserver']) {
    const Watch = globalThis[name];
    globalThis[name] = class extends Watch {
      constructor(tell, ...rest) {
        super((...all) => void wait(() => tell(...all), late), ...rest);
      }
    };
  }
  const isLate = (at, type) => ['resize', 'scroll', 'scrollend'].includes(type) || (type === 'change' && at instanceof MediaQueryList);
  const own = EventTarget.prototype;
  const [add, remove] = ['addEventListener', 'removeEventListener'].map((name) => own[name]);
  const swapped = new WeakMap();
  own.addEventListener = function (type, tell, ...rest) {
    if (!tell || !isLate(this, type)) return add.call(this, type, tell, ...rest);
    if (!swapped.has(tell)) swapped.set(tell, (event) => void wait(() => (tell.handleEvent ? tell.handleEvent(event) : tell.call(this, event)), late));
    return add.call(this, type, swapped.get(tell), ...rest);
  };
  own.removeEventListener = function (type, tell, ...rest) {
    return remove.call(this, type, (tell && isLate(this, type) && swapped.get(tell)) || tell, ...rest);
  };
}

/** ページの中で、読み込む前に走る。 */
function frame(late) {
  const [wait, clear, next, stop] = ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'].map((name) => globalThis[name].bind(globalThis));
  const asked = new Map();
  let last = 0;
  globalThis.requestAnimationFrame = (tell) => {
    const id = ++last;
    asked.set(id, { timer: wait(() => asked.set(id, { frame: next((time) => { asked.delete(id); tell(time); }) }), late) });
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    const it = asked.get(id);
    asked.delete(id);
    if (it?.timer !== undefined) clear(it.timer);
    if (it?.frame !== undefined) stop(it.frame);
  };
}

const lateRoutes = (on) => {
  const route = on.route.bind(on);
  on.route = (what, act, ...rest) => route(what, async (one) => { await sleep(Math.random() * 3 * LATE); await act(one); }, ...rest);
};

/** これから開く窓の全部を、遅い機械のように動かす。 */
export function slowDown(browser, kind) {
  if (kind === 'cpu') return;
  const make = browser.newContext.bind(browser);
  browser.newContext = async (...all) => {
    const context = await make(...all);
    if (kind === 'draw') await context.addInitScript(draw, LATE);
    if (kind === 'frame') await context.addInitScript(frame, LATE);
    if (kind === 'reply') {
      await context.route('**/assets/**', async (one) => { await sleep(Math.random() * 3 * LATE); await one.continue().catch(() => {}); });
      lateRoutes(context);
      const open = context.newPage.bind(context);
      context.newPage = async () => { const page = await open(); lateRoutes(page); return page; };
    }
    return context;
  };
}

/** CPU を、数だけの仕事でふさぐ。返すもの：やめる関数。 */
export function crowd(count) {
  const busy = Array.from({ length: count }, () => new Worker('for (;;);', { eval: true }));
  return () => Promise.all(busy.map((worker) => worker.terminate()));
}
