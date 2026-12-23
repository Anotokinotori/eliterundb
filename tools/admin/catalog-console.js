// ゲームの中のもの（キャラ・武器・聖遺物のセット）の表の、確認待ちを、管理者が決めるときの口（DK-0101）を、管理者の画面が出来るまでのあいだ、
// コンソールから使う。
//
// 使うのは、管理者の本人だけ。使い方：
//   1. AI に操作させていないブラウザを使う（SEC-DEC-0015・SEC-DEC-0023 の4）。下の 2〜5 は、そのブラウザでする。
//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、
//      `https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/catalog-console.js` を開いて、中身を写す
//      （main の今の版と、手元の写しのファイルは、使わない）。
//   3. サイト（本体のアドレス）を開く。
//   4. 開発者ツールのコンソールに、写した中身を、全部貼って、実行する。はじめて貼るときに、ブラウザが、貼り付けを止めて、
//      決まった文を打つように言うことがある（Chrome）。そのときは、言われたとおりに打ってから、貼る。
//      - ログインしていなければ、入口の鍵を聞いてから、Discord へ移る。戻ってきたら、もう1度、貼る
//        （戻ってきたアドレスの `?login=` が `signed-in` でなければ、その名前が、ログインできなかった訳。
//        名前は、packages/api-contract/src/login.ts）。
//   5. 「押してください」と出たら、ページのどこかを、1回、押す。端末が、顔・指紋・PIN を求めるので、応える。
//   6. することの番号を聞かれるので、入れる。結果が、コンソールに出る。続けるときは、また、ページを、1回、押す。
//
// - 送る先は、開いているサイトの `/api/…` だけ。ほかへ行くのは、ログインしていないときに、ブラウザを移す先の Discord だけ。
// - 承認すると、みんなの画面に、名前と絵が出る（それまでは、名前の分からないものとして出ている）。どれも、あとから直せる。
// - 決めるときに、そのものの絵を、ページの右上に出す（サーバーが、取得元から、その場で取る。DK-0104）。聖遺物のセットは、代表の1枚。
// - ★5 の、キャラと武器だけ、金数の分け（限定・恒常・数えない）を選ぶ。
// - 入れた鍵・挑戦の値・認証器の答えは、出さない。
(() => {
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const bytes = (value) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0));
  const when = (time) => new Date(time).toLocaleString('ja-JP');
  const DISCORD = 'https://discord.com';
  const AGAIN = 'もう1度、この文を貼って、入り直してください。';

  // 同じページに、もう1度貼ったら、前に貼った分は、もう待たない（残すと、1回押すたびに、両方が動く）。
  document.catalogConsole?.abort();
  const here = new AbortController();
  document.catalogConsole = here;
  /** ページが、1回、押されたら、`work` を行う。 */
  const onPress = (work) => document.addEventListener('click', () => work().catch(failed), { once: true, signal: here.signal });

  const KINDS = { character: 'キャラ', weapon: '武器', artifactSet: '聖遺物のセット' };
  const ELEMENTS = { pyro: '炎', hydro: '水', anemo: '風', electro: '雷', dendro: '草', cryo: '氷', geo: '岩' };
  const WEAPON_TYPES = { sword: '片手剣', claymore: '両手剣', polearm: '長柄武器', bow: '弓', catalyst: '法器' };
  const COSTS = { limited5: '限定', standard5: '恒常', other: '数えない' };
  /** 取得元から、並べられなかった訳。 */
  const FAILURES = {
    unreachable: '取得元に、届きませんでした。',
    broken: '取得元の中身を、読めませんでした（形が、変わったようです）。',
    jump: '取得元の中身が、大きく変わっています（たくさん消えたか、たくさん増えた）。まちがいを並べないように、止めています。',
  };
  const labelOf = (names, name) => (Object.hasOwn(names, name) ? names[name] : String(name));

  /** 開いているサイトの API を呼ぶ。返すのは、状態の番号と、本文（JSON でなければ、null）。 */
  async function call(method, path, body) {
    const sent = body === undefined ? { method, credentials: 'same-origin' } : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, sent);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  /** 断りの名前（決めた形の字だけ）。無ければ、状態の番号。 */
  const nameOf = (res) => (typeof res.body?.error === 'string' && /^[a-z-]{1,32}$/.test(res.body.error) ? res.body.error : `状態 ${res.status}`);
  /** 管理の道を呼ぶ。通らなければ、訳を出して、null。 */
  async function admin(method, path, body) {
    const res = await call(method, `/api/admin/catalog${path}`, body);
    if (res.status === 200 && res.body !== null) return res.body;
    const name = nameOf(res);
    if (name === 'signed-out' || name === 'passkey-needed') console.error(`ログインか、管理の確かめが、切れています（${name}）。${AGAIN}`);
    else if (res.status === 400) console.error(`できませんでした（${name}）。この文が、今のサイトと、合っていないようです。何度しても、通りません。AI に伝えます。`);
    else console.error(`できませんでした（${name}）。「1」で、今の様子を見てから、同じことを、もう1度して、よいです。`);
    return null;
  }

  const idOf = ({ kind, key }) => ({ kind, key });
  const idText = ({ kind, key }) => `${kind}:${key}`;
  /** 1つを、1行で。 */
  const lineOf = (one) =>
    [labelOf(KINDS, one.kind), one.rarity === undefined ? '' : `★${one.rarity}`, one.element ? labelOf(ELEMENTS, one.element) : '', one.weaponType ? labelOf(WEAPON_TYPES, one.weaponType) : '', `「${one.name.ja}」（${one.name.en}・${one.key}）`, one.cost === undefined || one.rarity !== 5 ? '' : labelOf(COSTS, one.cost)]
      .filter((part) => part !== '')
      .join(' ');
  /** 表にあるものの、どこが変わるか。 */
  function changesOf({ found, current }) {
    if (current === null) return '新しいもの';
    const plain = (one) => ({ 日本語の名前: one.name.ja, 英語の名前: one.name.en, '★': one.rarity, 元素: one.element && labelOf(ELEMENTS, one.element), 武器の種類: one.weaponType && labelOf(WEAPON_TYPES, one.weaponType), 絵: one.icon });
    const [now, next] = [plain(current), plain(found)];
    return `変わるところ：${Object.keys(now).filter((name) => now[name] !== next[name]).map((name) => `${name} ${now[name] ?? 'なし'} → ${next[name] ?? 'なし'}`).join('、')}`;
  }
  /** 確認待ち（か、載せないと決めたもの）が、取得元から消えていれば、そう言う。 */
  const goneOf = ({ source }, { found }) => (source.missing.includes(idText(found)) ? '。取得元から、消えています（取り下げられたのかもしれません）' : '');
  const isCounted = (one) => one.kind !== 'artifactSet' && one.rarity === 5;
  /** 打たれた番号（全角も読む）で、選ぶ。無い番号なら、undefined。 */
  const pick = (list, typed) => list[Number(typed.normalize('NFKC').trim()) - 1];

  /** 1：見る。返すのは、一覧（通らなければ、null）。 */
  async function look() {
    const seen = await admin('GET', '');
    if (seen === null) return null;
    const { source, waiting, waitingTotal, declined, declinedTotal, approvedTotal } = seen;
    console.log(source.checkedAt === null ? '取得元：まだ、1度も、見終えていません。' : `取得元：${when(source.checkedAt)} に、見終えました（6時間ごとに、見ます）。`);
    if (source.failure !== null) console.error(`${when(source.failedAt)} から、落ちています：${labelOf(FAILURES, source.failure)}表は、前のまま、動いています。`);
    if (source.late && source.checkedAt !== null) console.error('2日より長く、見終えていません。AI に伝えます。');
    // 確認待ちのものは、下の、それぞれの行に出す。
    const listed = [...waiting, ...declined].map(({ found }) => idText(found));
    const missing = source.missing.filter((id) => !listed.includes(id));
    if (missing.length > 0) console.log(`表にあって、取得元に無いもの（表には、残してあります）：${missing.join('・')}`);
    if (source.unreadable.length > 0) console.error(`取得元で、読めなかったもの（AI に伝えます）：${source.unreadable.join('・')}`);
    console.log(`確認待ち：${waitingTotal}`);
    waiting.forEach((one, i) => console.log(`${i + 1}：${lineOf(one.found)}。${changesOf(one)}${goneOf(seen, one)}`));
    console.log(`載せないと決めたもの：${declinedTotal}`);
    declined.forEach((one, i) => console.log(`${i + 1}：${lineOf(one.found)}。${changesOf(one)}${goneOf(seen, one)}`));
    console.log(`承認したもの：${approvedTotal}（はじめの表にあって、そのままのものは、入りません）`);
    return seen;
  }

  /** 絵を、ページの右上に出して、`work` を行い、片付ける。`work` には、絵が出たかを渡す。 */
  async function withPicture(found, work) {
    console.log(`「${found.name.ja}」の絵を、取っています（取得元が遅いと、16秒ほど、かかります）。`);
    const img = document.createElement('img');
    img.src = `/api/admin/catalog/picture?${new URLSearchParams(idOf(found))}`;
    const came = await img.decode().then(() => true, () => false);
    if (came) {
      Object.assign(img.style, { position: 'fixed', top: '16px', right: '16px', width: '256px', background: '#777', zIndex: '2147483647' });
      document.body.append(img);
      // 聞く窓が出ると、ページの描き直しが止まるので、描かれるのを待つ。
      await new Promise((done) => setTimeout(done, 100));
    }
    try {
      return await work(came);
    } finally {
      img.remove();
    }
  }
  /** 1つを、どうするか聞いて、送る。返すのは、続けるか（やめる・通らなかった、なら false）。 */
  const decide = (seen, one, rest) => withPicture(one.found, (came) => choose(seen, one, rest, came));
  async function choose(seen, one, rest, came) {
    const { found, current, foundAt } = one;
    const costs = isCounted(found) ? Object.keys(COSTS) : [null];
    const choices = [...costs.map((cost) => ({ label: cost === null ? '承認する' : `承認する（${COSTS[cost]}）`, path: '/approve', body: { ...idOf(found), foundAt, cost }, key: 'approved', done: '承認しました' })), { label: '載せない', path: '/decline', body: { ...idOf(found), foundAt }, key: 'declined', done: '載せないと決めました' }];
    // 表にあるものは、今の分けを、はじめから入れておく。
    const first = current !== null && isCounted(found) && current.cost !== undefined ? String(costs.indexOf(current.cost) + 1) : '';
    const typed = prompt(`${lineOf(found)}\n${changesOf(one)}${goneOf(seen, one)}\n絵：${came ? 'ページの右上' : '取れませんでした（取得元に、まだ無いか、届きません）'}\n\n${choices.map(({ label }, i) => `${i + 1}：${label}`).join('\n')}\n空のまま：あとで決める（次へ）\n（キャンセルで、終わる。残り ${rest}）`, first);
    if (typed === null) return false;
    if (typed.trim() === '') return true;
    const chosen = pick(choices, typed);
    if (chosen === undefined) {
      console.error(`その番号は、ありません。「${found.name.ja}」は、そのままにしました。`);
      return true;
    }
    const answer = await admin('POST', chosen.path, chosen.body);
    if (answer === null) return false;
    if (answer[chosen.key] === true) console.log(`${chosen.done}：${lineOf(found)}${chosen.body.cost ? ` ${COSTS[chosen.body.cost]}` : ''}`);
    else console.error(`変わりませんでした（見たあとに、中身が変わったか、もう決めてあります）：「${found.name.ja}」。「1」で、見直します。`);
    return true;
  }
  /** 2・3：確認待ち（か、載せないと決めたもの）を、1つずつ、決める。 */
  const decideAll = (list, none) => async () => {
    const seen = await look();
    if (seen === null) return;
    if (seen[list].length === 0) return console.log(none);
    for (const [i, one] of seen[list].entries()) if (!(await decide(seen, one, seen[list].length - i - 1))) return;
    console.log('さいごまで、見ました。');
  };

  /** 名前を探すときに、幅・大文字と小文字・空白・記号を、そろえる。 */
  const plain = (name) => name.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{S}\p{Z}]/gu, '');
  /** 打たれた名前（一部でも）か番号の、もの。そのままの名前か番号（「1」が出す `weapon:11501` の形でも）があれば、それだけ。 */
  function search(list, typed) {
    const words = (one) => [one.key, one.name.ja, one.name.en].map(plain);
    const same = list.filter((one) => [...words(one), plain(idText(one))].includes(plain(typed)));
    return same.length > 0 ? same : list.filter((one) => words(one).some((word) => word.includes(plain(typed))));
  }
  const SHOWN_MAX = 20;

  /** 4：承認したものを外す・分けを直す。名前で1つに決めてから、そのものに、できることだけを聞く。 */
  async function mend() {
    const seen = await admin('GET', '');
    if (seen === null) return;
    const isApproved = (one) => seen.approved.some((other) => idText(other) === idText(one));
    const typed = prompt('どれを、直しますか。名前（日本語か英語。一部だけでも、よい）か、番号を、入れてください。\n直せるのは、★5 の、キャラと武器の、金数の分けと、承認したものの、承認です。');
    if (typed === null || plain(typed) === '') return console.log('やめました。何も、変えていません。');
    const hits = search([...seen.approved, ...seen.fiveStars.filter((one) => !isApproved(one))], typed);
    if (hits.length === 0) return console.error(`「${typed}」は、直せるものの中に、ありません（★4 以下のものと、聖遺物のセットは、承認したものだけです）。何も、変えていません。`);
    const shown = hits.slice(0, SHOWN_MAX);
    const which = hits.length === 1 ? '1' : prompt(`どれですか。番号を、入れてください。\n${shown.map((one, i) => `${i + 1}：${lineOf(one)}`).join('\n')}${hits.length > SHOWN_MAX ? `\n（ほかに、${hits.length - SHOWN_MAX}。ここに無ければ、キャンセルして、名前を、もっと長く入れます）` : ''}`);
    const one = which === null ? undefined : pick(shown, which);
    if (one === undefined) return console.log('やめました。何も、変えていません。');
    const label = lineOf(one);
    const costs = isCounted(one) ? Object.keys(COSTS).filter((cost) => cost !== one.cost) : [];
    const choices = [...costs.map((cost) => ({ label: `分けを、「${COSTS[cost]}」にする`, path: '/cost', body: { ...idOf(one), cost }, key: 'changed' })), ...(isApproved(one) ? [{ label: '承認を外す（はじめの表にあるものは、はじめの中身に戻る。ほかは、画面に名前が出なくなり、確認待ちに戻る）', path: '/withdraw', body: idOf(one), key: 'withdrawn' }] : [])];
    const how = prompt(`${label}\n\n${choices.map((choice, i) => `${i + 1}：${choice.label}`).join('\n')}`);
    const chosen = how === null ? undefined : pick(choices, how);
    if (chosen === undefined) return console.log('やめました。何も、変えていません。');
    const answer = await admin('POST', chosen.path, chosen.body);
    if (answer !== null) answer[chosen.key] === true ? console.log(`直しました：${label} → ${chosen.label.replace(/（.*$/, '')}`) : console.error(`変わりませんでした（表に無いか、いま変わったところです）：${label}`);
  }

  /** 5：今すぐ、取得元を見に行く。 */
  async function check() {
    const answer = await admin('POST', '/check');
    if (answer === null) return;
    if (answer.failure !== null) console.error(`並べられませんでした：${labelOf(FAILURES, answer.failure)}表は、前のまま、動いています。`);
    await look();
  }

  const MENU = [
    ['見る（何も、変えません）', look],
    ['確認待ちを、1つずつ、決める', decideAll('waiting', '確認待ちは、ありません。')],
    ['載せないと決めたものを、決め直す', decideAll('declined', '載せないと決めたものは、ありません。')],
    ['承認したものを外す・金数の分けを直す', mend],
    ['今すぐ、取得元を見に行く', check],
  ];
  /** することを聞いて、1つ行い、もう1度、押されるのを待つ。 */
  async function menu() {
    const typed = prompt(`何をしますか。番号を入れてください。\n${MENU.map(([label], i) => `${i + 1}：${label}`).join('\n')}\n（終わるときは、キャンセル）`);
    if (typed === null) return console.log('終わりました。続けるときは、もう1度、貼ってください。');
    const chosen = pick(MENU, typed);
    if (chosen === undefined) console.error('その番号は、ありません。');
    else await chosen[1]().catch(lost);
    console.log('続けるときは、ページのどこかを、1回、押してください。');
    onPress(menu);
  }
  // 要求の答えが、返らなかった：サーバーの側で、済んでいることがある。
  const lost = (error) => console.error(`答えが、返りませんでした（${error instanceof Error ? error.message : 'エラー'}）。済んでいることが、あります。「1」で、今の様子を見ます。同じことを、もう1度して、よいです。`);

  /** ログインしていないとき：入口の鍵を聞いて、Discord でのログインを始める。 */
  async function signIn() {
    const key = prompt('ログインしていません。Discord でログインします。入口の鍵を入れてください（前からのアカウントが、残っていれば、空のままで、よい）。');
    if (key === null) return console.error('やめました（ログインしていません）。');
    const begun = await call('POST', '/api/login/discord', key.trim() === '' ? {} : { key: key.trim() });
    const url = begun.status === 200 && typeof begun.body?.url === 'string' && begun.body.url.startsWith(`${DISCORD}/`) ? begun.body.url : null;
    if (url === null) return console.error(`ログインを、始められませんでした（${nameOf(begun)}）。`);
    if (key.trim() !== '' && begun.body.keyed !== true) return console.error('入口の鍵が、合いませんでした。もう1度、貼って、入れ直してください。');
    console.log('Discord へ移ります。戻ってきたら、もう1度、貼ってください。');
    location.assign(url);
  }

  /** ページを押したあと：端末に、答えを作らせて、確かめを終わらせ、することを聞く。 */
  async function finish(options) {
    const credential = await navigator.credentials.get({ ...options, signal: here.signal }).catch((error) => (error instanceof Error ? error : new Error('エラー')));
    // 待っているあいだに、貼り直されたら、黙ってやめる。
    if (here.signal.aborted) return;
    if (credential === null || credential instanceof Error) return console.error(`端末が、答えを作りませんでした${credential === null ? '' : `：${credential.message}`}。${AGAIN}`);
    const { clientDataJSON, authenticatorData, signature } = credential.response;
    const verified = await call('POST', '/api/admin/passkey/verify', { id: text(credential.rawId), clientDataJSON: text(clientDataJSON), authenticatorData: text(authenticatorData), signature: text(signature) });
    if (verified.status !== 200) return console.error(`管理の確かめが、通りませんでした（${nameOf(verified)}）。${AGAIN}`);
    await menu();
  }

  /** 貼ったとき：ログインの今を見て、管理の確かめを始める。 */
  async function begin() {
    const session = await call('GET', '/api/session');
    if (session.status === 401) return signIn();
    if (session.status !== 200) return console.error(`ログインの今を、読めませんでした（${nameOf(session)}）。`);
    const begun = await call('POST', '/api/admin/passkey/challenge');
    if (begun.status !== 200) return console.error(`管理の確かめを、始められませんでした（${nameOf(begun)}）。not-admin なら、管理者でない Discord のアカウントで、ログインしています。`);
    const { challenge, rpId, credentialIds, userVerification, timeoutMs } = begun.body;
    const options = { publicKey: { challenge: bytes(challenge), rpId, allowCredentials: credentialIds.map((id) => ({ type: 'public-key', id: bytes(id) })), userVerification, timeout: timeoutMs } };
    onPress(() => finish(options));
    console.log('ページのどこかを、1回、押してください。');
  }
  const failed = (error) => console.error(`最後まで、進められませんでした：${error instanceof Error ? error.message : 'エラー'}。${AGAIN}`);

  if (typeof PublicKeyCredential === 'undefined' || !isSecureContext) {
    console.error('このページでは、パスキーを使えません（https のページか、手元の localhost で、パスキーに対応したブラウザを使います）。');
    return;
  }
  begin().catch(failed);
})();
