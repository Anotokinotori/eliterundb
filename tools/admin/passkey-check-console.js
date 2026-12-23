// 管理者のパスキーが、その環境で効くかを、管理者の画面より前に、本物の認証器で確かめる（DK-0072）。
//
// 使い方（管理者の本人が、パスキーを作った端末で。その環境の秘密 `ADMIN_DISCORD_ID` と `ADMIN_PASSKEYS` を入れたあとに）：
//   1. AI に操作させていないブラウザを使う（SEC-DEC-0015・SEC-DEC-0023 の4）。下の 2〜5 は、そのブラウザでする。
//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、
//      `https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/passkey-check-console.js` を開いて、中身を写す
//      （main の今の版と、手元の写しのファイルは、使わない）。
//   3. 確かめる環境のサイト（本体のアドレス）を開く。
//   4. 開発者ツールのコンソールに、写した中身を、全部貼って、実行する。はじめて貼るときに、ブラウザが、貼り付けを止めて、
//      決まった文を打つように言うことがある（Chrome）。そのときは、言われたとおりに打ってから、貼る。
//      - ログインしていなければ、入口の鍵を聞いてから、Discord へ移る。戻ってきたら、もう1度、貼る
//        （戻ってきたアドレスの `?login=` が `signed-in` でなければ、その名前が、ログインできなかった訳。
//        名前は、packages/api-contract/src/login.ts）。
//   5. 「押してください」と出たら、ページのどこかを、1回、押す。端末が、顔・指紋・PIN を求めるので、応える。
//   6. 「効きました」と出れば、その環境で、ログインした Discord のアカウントが、管理者で、この端末のパスキーが、
//      管理の確かめを通る。
//
// - 送る先は、開いているサイトの `/api/…` だけ。ほかへ行くのは、ログインしていないときに、ブラウザを移す先の Discord だけ。
// - 呼ぶ道は、ログインの今・Discord でのログインを始める道（ログインしていないときだけ）・パスキーの確かめを、始める・
//   終わらせる・やめる道。管理の操作の道は、呼ばない。
// - 確かめが通ると、このログインに、管理の確かめが付く。道具は、続けて、やめる道を呼んで、それを消す。
// - 出すのは、結果だけ（入れた鍵・挑戦の値・認証器の答えは、出さない）。
(() => {
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const bytes = (value) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0));
  const DISCORD = 'https://discord.com';

  /** 開いているサイトの API を呼ぶ。返すのは、状態の番号と、本文（JSON でなければ、null）。 */
  async function call(method, path, body) {
    const sent = body === undefined ? { method, credentials: 'same-origin' } : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, sent);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  /** 断りの名前（決めた形の字だけ）。無ければ、状態の番号。 */
  const nameOf = (res) => (typeof res.body?.error === 'string' && /^[a-z-]{1,32}$/.test(res.body.error) ? res.body.error : `状態 ${res.status}`);

  /** ログインしていないとき：入口の鍵を聞いて、Discord でのログインを始める。 */
  async function signIn() {
    const key = prompt('ログインしていません。Discord でログインします。入口の鍵を入れてください（この環境に、前からアカウントがあれば、空のままで、よい）。');
    if (key === null) return console.error('やめました（ログインしていません）。');
    const begun = await call('POST', '/api/login/discord', key.trim() === '' ? {} : { key: key.trim() });
    const url = begun.status === 200 && typeof begun.body?.url === 'string' && begun.body.url.startsWith(`${DISCORD}/`) ? begun.body.url : null;
    if (url === null) return console.error(`ログインを、始められませんでした（${nameOf(begun)}）。`);
    if (key.trim() !== '' && begun.body.keyed !== true) console.log('入口の鍵が、合いませんでした（この環境に、前からアカウントがあれば、このままでも、ログインできます）。');
    console.log('Discord へ移ります。戻ってきたら、もう1度、貼ってください。');
    location.assign(url);
  }

  /** ページを押したあと：端末に、答えを作らせて、確かめを終わらせ、付いた確かめを消す。 */
  async function finish(options) {
    const credential = await navigator.credentials.get(options).catch((error) => (error instanceof Error ? error : new Error('エラー')));
    if (credential === null || credential instanceof Error) {
      return console.error(`端末が、答えを作りませんでした${credential === null ? '' : `：${credential.message}`}（秘密に入れたパスキーが、この端末に無いときも、ここで止まります）。`);
    }
    const { clientDataJSON, authenticatorData, signature } = credential.response;
    const verified = await call('POST', '/api/admin/passkey/verify', { id: text(credential.rawId), clientDataJSON: text(clientDataJSON), authenticatorData: text(authenticatorData), signature: text(signature) });
    if (verified.status !== 200) {
      return console.error(`効きませんでした（${nameOf(verified)}）。passkey-needed なら、押すまでに、時間が切れたか、秘密 ADMIN_PASSKEYS の行が、この端末のパスキーのものでは、ありません。`);
    }
    const left = await call('POST', '/api/admin/leave');
    console.log(`効きました（${location.hostname}）。このログインは、管理者で、この端末のパスキーは、管理の確かめを通ります。`);
    if (left.status !== 200) console.error(`付いた確かめを、消せませんでした（${nameOf(left)}）。このログインの、管理の確かめは、期限まで残ります。すぐ消すなら、ログアウトします。`);
  }

  /** 貼ったとき：ログインの今を見て、確かめを始める。 */
  async function begin() {
    const session = await call('GET', '/api/session');
    if (session.status === 401) return signIn();
    if (session.status !== 200) return console.error(`ログインの今を、読めませんでした（${nameOf(session)}）。`);
    const begun = await call('POST', '/api/admin/passkey/challenge');
    if (begun.status !== 200) {
      return console.error(
        `確かめを、始められませんでした（${nameOf(begun)}）。not-admin なら、このログインは、管理者ではありません：秘密 ADMIN_DISCORD_ID が、ログインした Discord のアカウントの番号か・/api/health の login.admin が、どちらも ready かを、見ます。`,
      );
    }
    const { challenge, rpId, credentialIds, userVerification, timeoutMs } = begun.body;
    const options = { publicKey: { challenge: bytes(challenge), rpId, allowCredentials: credentialIds.map((id) => ({ type: 'public-key', id: bytes(id) })), userVerification, timeout: timeoutMs } };
    document.addEventListener('click', () => finish(options).catch(failed), { once: true });
    console.log('ページのどこかを、1回、押してください。');
  }
  const failed = (error) => console.error(`確かめを、最後まで、進められませんでした：${error instanceof Error ? error.message : 'エラー'}`);

  if (typeof PublicKeyCredential === 'undefined' || !isSecureContext) {
    console.error('このページでは、パスキーを使えません（https のページか、手元の localhost で、パスキーに対応したブラウザを使います）。');
    return;
  }
  begin().catch(failed);
})();
