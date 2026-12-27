// 遅い機械のまね（DK-0089）：確かめが、機械の速さに頼っていないかを見る。まねの中では、どの確かめも、同じ結果になるはず。
//
//   npm run look -w @eliterundb/web -- firefox --slow frame --only 入口
//
// 本物の遅い機械で、起きない順番は、まねない（こまは進むのに、送りの知らせだけが遅い、など。そこで合わなくても、確かめの落ち度ではない）。
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
/** ばらばらに、0〜0.5 秒。 */
const some = () => sleep(Math.random() * 500);

/** ページの中で、読み込む前に走る。React は、描き直しの順番を、MessageChannel で待つ。 */
function lateDraw() {
  const later = globalThis.setTimeout.bind(globalThis);
  globalThis.MessageChannel = class extends globalThis.MessageChannel {
    constructor() {
      super();
      for (const port of [this.port1, this.port2]) {
        const send = port.postMessage.bind(port);
        port.postMessage = (...all) => void later(() => send(...all), 400);
      }
    }
  };
}

/** ページの中で、読み込む前に走る。 */
function lateFrame() {
  const [later, forget, next, stop] = ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'].map((name) => globalThis[name].bind(globalThis));
  const asked = new Map();
  let last = 0;
  globalThis.requestAnimationFrame = (tell) => {
    const id = ++last;
    const timer = later(() => {
      const frame = next((time) => { asked.delete(id); tell(time); });
      asked.set(id, () => stop(frame));
    }, 150);
    asked.set(id, () => forget(timer));
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    asked.get(id)?.();
    asked.delete(id);
  };
}

/** 確かめが、窓やページに足す答え（route）も、遅らせる。 */
function lateRoutes(on) {
  const [route, unroute] = [on.route.bind(on), on.unroute.bind(on)];
  const swapped = new WeakMap();
  on.route = (what, act, ...rest) => {
    swapped.set(act, async (one) => { await some(); await act(one); });
    return route(what, swapped.get(act), ...rest);
  };
  on.unroute = (what, act) => unroute(what, swapped.get(act) ?? act);
}

export const SLOW = {
  /** 画面の描き直しが、いつも遅れる。 */
  draw: (context) => context.addInitScript(lateDraw),
  /** 次のこまが、いつも遅れる。 */
  frame: (context) => context.addInitScript(lateFrame),
  /** API の答えと、分けた束が、ばらばらに遅れて届く。 */
  reply: async (context) => {
    await context.route('**/assets/**', async (one) => { await some(); await one.continue().catch(() => {}); });
    lateRoutes(context);
    const open = context.newPage.bind(context);
    context.newPage = async () => {
      const page = await open();
      lateRoutes(page);
      return page;
    };
  },
};

/** これから開く窓の全部を、遅くする。 */
export function slowDown(browser, kind) {
  const make = browser.newContext.bind(browser);
  browser.newContext = async (...all) => {
    const context = await make(...all);
    await SLOW[kind](context);
    return context;
  };
}
