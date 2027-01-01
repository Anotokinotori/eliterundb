// 管理の確かめ（パスキー）の、画面の側（DK-0072・DK-0204）。画面の外に、1つだけ持つ：頭（head.tsx）と画面が、同じ今を見る。
//
// - 通すかは、サーバーが、要求のたびに決める。ここは、答えから分かった今を持つだけ。
// - 確かめは、押したときに、1回ずつ：挑戦をもらう → 端末に答えを作らせる → 送る。送った挑戦は、合っても合わなくても、もう使わない。
import { ACCOUNT_HEADER, type ApiReply } from '@eliterundb/api-contract';
import { ask, REPLY_WAIT } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';

export type PassNow = {
  /** unknown：まだ聞いていない。open：効いている。needed：確かめが要る。 */
  readonly at: 'unknown' | 'open' | 'needed';
  /** 押した操作が、断られた（読みに行っただけでは、ない）。 */
  readonly acted: boolean;
  /** 確かめの窓を、閉じた。 */
  readonly put: boolean;
  /** 通った回数。替わったら、一覧を読み直す。 */
  readonly turn: number;
  /** ページから出ている。「戻る」で生き返っても、ログインの今を聞き直すまで、前の答えを見せない。 */
  readonly away: boolean;
};
/** うまくいかなかった答え。 */
export type Miss = Exclude<ApiReply<unknown>, { type: 'ok' }>;
/** 確かめが済まなかった訳。undone：端末が、答えを作らなかった（やめた・時間切れ・合う物が無い、は見分けられない）。place：この住所のパスキーでない。browser：使えないブラウザ。wrong：通らなかった。 */
export type CheckWhy = 'undone' | 'place' | 'browser' | 'wrong' | Miss;
/** 呼ぶ人の、つもり（x-account の入った頼みの形）と、窓口。 */
export type Caller = { readonly client: ApiClient; readonly headers: Record<string, string> };

type Challenge = { challenge: string; rpId: string; credentialIds: string[]; userVerification: UserVerificationRequirement; timeoutMs: number };
/** 端末の側。試験で替える。 */
type Device = { able: () => boolean; get: (options: CredentialRequestOptions) => Promise<Credential | null>; now: () => number };
const BROWSER: Device = {
  able: () => typeof PublicKeyCredential !== 'undefined' && navigator.credentials !== undefined,
  get: (options) => navigator.credentials.get(options),
  now: () => Date.now(),
};

/** 使わなかった挑戦を、残しておく限り。サーバーの期限（5分）より、手前。 */
export const KEEP = 4 * 60_000;
/** 終わらせる答えを、待つ限り。通ると合言葉が替わる：早くやめると、新しい合言葉を受け取れずに、ログインが切れる。 */
const VERIFY_WAIT = 30_000;

/** URL に使える base64 と、バイトの行き来。 */
export const bytes = (value: string) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0));
export const text = (buffer: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');

const START: PassNow = { at: 'unknown', acted: false, put: false, turn: 0, away: false };

export class Pass {
  readonly #device: Device;
  readonly #heard = new Set<() => void>();
  #now = START;
  /** もらって、まだ送っていない挑戦。 */
  #held: { readonly body: Challenge; readonly at: number } | null = null;
  /** いまの確かめと、それをやめる合図。 */
  #checking: Promise<unknown> = Promise.resolve();
  #stop = new AbortController();
  /** 出たことを伝える頼み。あとから届くと、始めたばかりの確かめを消すので、次の頼みは、これを待つ。 */
  #leaving: Promise<unknown> = Promise.resolve();
  #going: ReturnType<typeof setTimeout> | undefined;
  /** いま入っている人。 */
  #who = '';
  /** 確かめが、効いているはずか（画面の今を捨てても、残る）。 */
  #live = false;

  constructor(device = BROWSER) {
    this.#device = device;
  }
  readonly shown = () => this.#now;
  readonly subscribe = (heard: () => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };
  #set(next: Partial<PassNow>) {
    this.#now = { ...this.#now, ...next };
    for (const heard of this.#heard) heard();
  }

  /** 前に出たときの頼みが、済むのを待つ。 */
  readonly quiet = () => this.#leaving;
  /** 管理の道の答えを、聞く。sent：送ったときの今。acts：押した操作か。 */
  readonly heard = <T extends ApiReply<unknown>>(reply: T, sent: Pick<PassNow, 'at' | 'turn'>, acts = false): T => {
    const { at, acted, put, turn } = this.#now;
    if (sent.turn !== turn) return reply; // 確かめる前の合言葉で、飛んでいた分
    if (reply.type === 'ok') {
      // 断られる前に送った分の、よい答えが、あとから届いても、いま効いている証しにはならない。
      if (at !== 'needed' || sent.at === 'needed') this.#passed();
    } else if (reply.type === 'refused' && reply.code === 'passkey-needed') {
      const already = at === 'needed';
      this.#live = false;
      this.#set({ at: 'needed', acted: acts || (already && acted), put: already && put && !acts });
    }
    return reply;
  };
  #passed() {
    const { at, turn } = this.#now;
    this.#live = true;
    if (at !== 'open') this.#set({ at: 'open', acted: false, put: false, turn: at === 'needed' ? turn + 1 : turn });
  }
  /** 確かめの窓を、閉じる・また開く。閉じたら、端末に頼んでいる分も、やめる。 */
  readonly put = (put: boolean) => {
    if (put) this.#stop.abort();
    this.#set({ put });
  };

  /** 確かめる。返すもの：済まなかった訳。null は、済んだか、途中でやめた。 */
  readonly check = (caller: Caller): Promise<CheckWhy | null> => {
    this.#stop.abort();
    const stop = (this.#stop = new AbortController()).signal;
    const run = this.#check(caller, stop).then((why) => (stop.aborted ? null : why));
    this.#checking = run;
    return run;
  };
  async #check({ client, headers }: Caller, stop: AbortSignal): Promise<CheckWhy | null> {
    if (!this.#device.able()) return 'browser';
    await this.#leaving;
    if (stop.aborted) return null;
    if (this.#held === null || this.#device.now() - this.#held.at > KEEP) {
      const begun = await ask((init) => client.api.admin.passkey.challenge.$post({}, { init, headers }), REPLY_WAIT);
      if (stop.aborted) return null;
      if (begun.type !== 'ok') return begun;
      this.#held = { body: begun.body, at: this.#device.now() };
    }
    const { challenge, rpId, credentialIds, userVerification, timeoutMs } = this.#held.body;
    const stopped = new Promise<null>((done) => stop.addEventListener('abort', () => done(null), { once: true })); // やめる合図を聞かない端末でも、待ち続けない
    let made: Credential | null;
    try {
      made = await Promise.race([stopped, this.#device.get({ signal: stop, publicKey: { challenge: bytes(challenge), rpId, allowCredentials: credentialIds.map((id) => ({ type: 'public-key', id: bytes(id) })), userVerification, timeout: timeoutMs } })]);
    } catch (error) {
      return error instanceof Error && error.name === 'SecurityError' ? 'place' : 'undone';
    }
    if (stop.aborted) return null;
    if (made === null) return 'undone';
    this.#held = null;
    const { rawId, response } = made as PublicKeyCredential;
    const { clientDataJSON, authenticatorData, signature } = response as AuthenticatorAssertionResponse;
    const json = { id: text(rawId), clientDataJSON: text(clientDataJSON), authenticatorData: text(authenticatorData), signature: text(signature) };
    const { turn } = this.#now;
    const done = await ask((init) => client.api.admin.passkey.verify.$post({ json }, { init, headers }), VERIFY_WAIT);
    if (done.type === 'ok') {
      if (turn === this.#now.turn) this.#passed();
      else this.#live = true; // 待つあいだに、出たか、人が替わった：今には映さないが、確かめは付いている（left が消す）
      return null;
    }
    return done.type === 'refused' && done.code === 'passkey-needed' ? 'wrong' : done;
  }

  /** 管理の画面に入った。いま出たばかりの人なら、出なかったことにする。別の人なら、前の人の今と挑戦を、すぐ捨てる。だれもいなかったなら、いまの今は、頭より先に出た画面が、この人として読んだ分：そのまま使う。 */
  readonly entered = (caller: Caller) => {
    const who = caller.headers[ACCOUNT_HEADER] ?? '';
    clearTimeout(this.#going);
    if (this.#who !== '' && this.#who !== who) {
      this.#live = false;
      this.#forget();
    }
    this.#who = who;
  };
  /** 管理の画面を出た。効いている確かめがあれば（いま送っている分も）、消してもらう。caller：もう入っていなければ、null。すぐ入り直したら、出ていない。 */
  readonly left = (caller: Caller | null) => {
    this.#going = setTimeout(() => {
      this.#who = '';
      this.#forget();
      if (caller === null) this.#live = false;
      else this.#leaving = this.#leave(caller);
    });
  };
  async #leave({ client, headers }: Caller) {
    await this.#checking;
    if (!this.#live) return;
    this.#live = false;
    this.#set({ at: 'unknown' });
    await ask((init) => client.api.admin.leave.$post({}, { init, headers }), REPLY_WAIT);
  }
  #forget(away = false) {
    this.#stop.abort();
    this.#held = null;
    this.#set({ ...START, away, turn: this.#now.turn + 1 });
  }
  /** ページから出る（pagehide）。前の答えを、残さない。 */
  readonly hide = () => this.#forget(true);
  /** 生き返って、ログインの今を聞き終わった。 */
  readonly back = () => this.#set({ away: false });
}
export const pass = new Pass();
