// 同じことを、くり返し聞く所（DK-0140）。ログインの今・止めている物・入口の鍵が、使う。
//
// - 聞いている途中に、また聞いたら、もう1つは送らず、それを待つ。
// - 待つ限りを過ぎたら、待つのをやめる。次に聞いたら、もう1つ送る：電波の切れた所で出した要求は、何分も、答えも誤りも返さない。
// - 遅れて来た答えも、使う（遅い所で、押すたびに、はじめから待ち直しにならない）。あとから送ったほうが先に答えていれば、使わない。
//   使ったあとは、あとから送ったほうが届かなくても、待つ限りを過ぎても、もう言わない。
import type { ApiReply } from '@eliterundb/api-contract';

/** 画面の段を決める答え（ログインの今・入口の鍵）を、待つ限り（ミリ秒）。 */
export const ANSWER_WAIT = 5_000;

type AskerParts<T> = {
  send: () => Promise<ApiReply<T>>;
  /** 待つ限り（ミリ秒）。 */
  wait: number;
  /** 待つ限りを過ぎた。 */
  late: () => void;
  /** 答えが来た。届かなかったこと（`offline`）は、ほかの答えを待っていないときだけ、伝える。 */
  heard: (reply: ApiReply<T>) => void;
};

export class Asker<T> {
  readonly #parts: AskerParts<T>;
  #asking: Promise<void> | null = null;
  /** いちばん後に送った要求の番号と、答えを使った要求の番号。 */
  #sent = 0;
  #used = 0;
  /** いちばん後に送ってから、答えを使ったか。 */
  #told = false;

  constructor(parts: AskerParts<T>) {
    this.#parts = parts;
  }

  /** 聞く。返すもの：答えを伝え終わるか、待つ限りを過ぎたら、済む。 */
  ask(): Promise<void> {
    this.#asking ??= this.#send();
    return this.#asking;
  }
  /** 聞くことが替わった。前に送った分の答えは、もう使わない。返すもの：待っていた答えを、捨てたか。 */
  drop(): boolean {
    const wasWaiting = this.#sent > 0 && !this.#told;
    this.#asking = null;
    this.#used = this.#sent + 1;
    this.#told = true;
    return wasWaiting;
  }

  #send(): Promise<void> {
    const { send, wait, late, heard } = this.#parts;
    const mine = ++this.#sent;
    this.#told = false;
    const over = () => {
      if (mine === this.#sent) this.#asking = null;
    };
    return new Promise((done) => {
      const limit = setTimeout(() => {
        over();
        if (mine >= this.#used && !this.#told) late();
        done();
      }, wait);
      void send().then((reply) => {
        clearTimeout(limit);
        over();
        if (mine >= this.#used && (reply.type !== 'offline' || (mine === this.#sent && !this.#told))) {
          this.#used = mine;
          this.#told = true;
          heard(reply);
        }
        done();
      });
    });
  }
}
