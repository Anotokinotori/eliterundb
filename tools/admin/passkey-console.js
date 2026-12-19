// 管理者のパスキーを作って、サーバーの設定（Worker の秘密 `ADMIN_PASSKEYS`）に置く1行を出す（DK-0072）。
//
// 使い方（管理者になる本人が、パスキーを使う端末で）：
//   1. 管理に使うサイト（本体のアドレス）を、ブラウザで開く。パスキーは、開いているアドレスのものになる
//      （検証用の環境と、本番は、別のパスキー）。
//   2. 開発者ツールのコンソールに、このファイルの中身を、全部貼って、実行する。
//   3. ページのどこかを、1回、押す。端末が、顔・指紋・PIN を求めるので、応える。
//   4. コンソールに出た1行を、その環境の秘密 `ADMIN_PASSKEYS` に入れる（前からの行があれば、空白か改行で区切って、足す。8 個まで）。
//
// - ここで作るだけでは、何も効かない（サーバーは、設定に置いた公開鍵しか、認めない。サーバーに、登録する道は、無い）。
// - サーバーへは、何も送らない。出る1行（鍵の種類・資格情報の番号・公開鍵）は、秘密の値ではない。
// - サーバーが読める鍵の種類は、ES256 と RS256（apps/server/src/login/passkey.ts）。
(() => {
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const KINDS = { '-7': 'es256', '-257': 'rs256' };

  async function make() {
    const credential = await navigator.credentials.create({
      publicKey: {
        rp: { id: location.hostname, name: location.hostname },
        user: { id: crypto.getRandomValues(new Uint8Array(16)), name: `admin@${location.hostname}`, displayName: `admin@${location.hostname}` },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [
          { type: 'public-key', alg: -7 },
          { type: 'public-key', alg: -257 },
        ],
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        attestation: 'none',
        timeout: 300000,
      },
    });
    const kind = KINDS[String(credential.response.getPublicKeyAlgorithm())];
    const key = credential.response.getPublicKey();
    if (kind === undefined || key === null) throw new Error('この端末が作った鍵は、サーバーが読めない種類でした。');
    return `${kind}.${text(credential.rawId)}.${text(key)}`;
  }

  if (typeof PublicKeyCredential === 'undefined' || !isSecureContext) {
    console.error('このページでは、パスキーを作れません（https のページで、パスキーに対応したブラウザを使います）。');
    return;
  }
  document.addEventListener(
    'click',
    () =>
      make().then(
        (line) => console.log(`パスキーを作りました（${location.hostname}）。次の1行を、秘密 ADMIN_PASSKEYS に入れます：\n${line}`),
        (error) => console.error(`パスキーを作れませんでした：${error instanceof Error ? error.message : 'エラー'}`),
      ),
    { once: true },
  );
  console.log('ページのどこかを、1回、押してください。');
})();
