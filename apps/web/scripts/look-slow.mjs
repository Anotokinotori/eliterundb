// 遅い機械のまね（DK-0089）：確かめが、機械の速さに頼っていないかを見る。まねの中では、どの確かめも、同じ結果になるはず。
//
//   npm run look -w @eliterundb/web -- firefox --slow frame --only 入口
//
// 本物の遅い機械で、起きない順番は、まねない（こまは進むのに、送りの知らせだけが遅い、など。そこで合わなくても、確かめの落ち度ではない）。
const sleep = (ms) => new Promise((done) => { setTimeout(done, ms); });
/** くじ引きで、すぐか、0.5 秒あと。順の入れ替わりが、よく起きる。 */
const some = () => sleep(Math.random() < 0.5 ? 0 : 500);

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

/** ページの中で、読み込む前に走る。端末の保存（IndexedDB）が、済んだと知らせるのが遅い。 */
function lateStore() {
  const later = globalThis.setTimeout.bind(globalThis);
  const done = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'oncomplete');
  Object.defineProperty(IDBTransaction.prototype, 'oncomplete', { ...done, set(tell) { done.set.call(this, tell && ((event) => void later(() => tell.call(this, event), 400))); } });
}

const answers = new WeakSet();
/** 答えを送るのを、遅らせる（ほかへ回された頼みを、2度は遅らせない）。 */
function lateAnswer(one) {
  if (answers.has(one)) return;
  answers.add(one);
  for (const name of ['fulfill', 'continue']) {
    const send = one[name].bind(one);
    one[name] = async (...all) => { await some(); await send(...all); };
  }
}
/** 確かめが、窓やページに足す答え（route）も、遅らせる。頼みは、少しあとに、頼まれた順で受け取る。答えの届く順は、ばらばら。 */
function lateRoutes(on) {
  const [route, unroute] = [on.route.bind(on), on.unroute.bind(on)];
  const swapped = new WeakMap();
  let before = Promise.resolve();
  on.route = (what, act, ...rest) => {
    swapped.set(act, async (one) => {
      before = Promise.all([before, some()]);
      await before;
      lateAnswer(one);
      try {
        await act(one);
      } catch (error) {
        if (!error.message.includes('already handled')) throw error; // 待つあいだに、この答え方が外されて（unroute）、次へ回った
      }
    });
    return route(what, swapped.get(act), ...rest);
  };
  on.unroute = (what, act) => unroute(what, swapped.get(act) ?? act);
}

/** 窓ごとに、1度だけ走らせる：Playwright の WebKit は、よそのサイトへ出かけるのを取りやめるたびに、同じ窓で、もう1度走らせる（まねが、二重にかかる）。 */
const early = (run) => (context) => context.addInitScript(`if (!globalThis.slowed) { globalThis.slowed = true; (${run})(); }`);

export const SLOW = {
  /** 画面の描き直しが、いつも遅れる。 */
  draw: early(lateDraw),
  /** 次のこまが、いつも遅れる。 */
  frame: early(lateFrame),
  /** 端末の保存へ書き終わるのが、いつも遅れる。 */
  store: early(lateStore),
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
