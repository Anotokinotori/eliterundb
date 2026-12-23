// 管理者のパスキーを作って、サーバーの設定（Worker の秘密 `ADMIN_PASSKEYS`）に置く1行を出す（DK-0072）。
//
// 使い方（管理者になる本人が、パスキーを使う端末で）：
//   1. AI に操作させていないブラウザを使う（SEC-DEC-0015・SEC-DEC-0023 の4）。
//      下の 2〜5 は、そのブラウザでする。AI が操作できるブラウザで出た1行は、秘密に入れない。
//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、
//      `https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/passkey-console.js` を開いて、中身を写す
//      （main の今の版と、手元の写しのファイルは、使わない）。
//   3. 管理に使うサイト（本体のアドレス）を開く。パスキーは、開いているアドレスのものになる
//      （検証用の環境と、本番は、別のパスキー）。
//   4. 開発者ツールのコンソールに、写した中身を、全部貼って、実行する。はじめて貼るときに、ブラウザが、貼り付けを止めて、
//      決まった文を打つように言うことがある（Chrome）。そのときは、言われたとおりに打ってから、貼る。
//   5. ページのどこかを、1回、押す。端末が、顔・指紋・PIN を求めるので、応える。
//   6. コンソールに出た1行を、AI が触れない場所から、その環境の秘密 `ADMIN_PASSKEYS` に入れる
//      （前からの行があれば、空白か改行で区切って、足す。8 個まで）。
//
// - ここで作るだけでは、何も効かない（サーバーは、設定に置いた公開鍵しか、認めない。サーバーに、登録する道は、無い）。
// - サーバーへは、何も送らない。出る1行（鍵の種類・資格情報の番号・公開鍵）は、秘密の値ではない。
// - サーバーが読める鍵の種類は、ES256 と RS256（apps/server/src/login/passkey.ts）。
// - 作れるのは、安全な文脈のページ（https か、手元の localhost）。
// - 作り直すたびに、新しいパスキーが出来て、前のものは、同じ名前で、端末に残る（1行を、秘密から外しても、端末からは、消えない）。
//   要らないものは、端末の、パスキーの管理の画面から消す。
// - 秘密に入れた1行が効くかは、その環境で、管理の確かめを、1回通すまで、分からない
//   （`/api/health` の `ready` は、書き方が合う、というだけ）。入れたあとに、同じフォルダの `passkey-check-console.js` で、確かめる。
// - 管理者を決める、もう1つの秘密 `ADMIN_DISCORD_ID`（管理者の、Discord の番号）も、AI が触れない場所から入れる。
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
    console.error('このページでは、パスキーを作れません（https のページか、手元の localhost で、パスキーに対応したブラウザを使います）。');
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
