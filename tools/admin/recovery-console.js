// 共有のデータを、前の時点に戻すときの、管理者の口（DK-0091・DK-0092）を、管理者の画面が出来るまでのあいだ、コンソールから使う。
//
// 使うのは、管理者の本人だけ。いつ・どの順に使うかは、決め事の手順の文書（非公開の側）にある。ここにあるのは、使い方だけ：
//   1. AI に操作させていないブラウザを使う（SEC-DEC-0015・SEC-DEC-0023 の4）。下の 2〜5 は、そのブラウザでする。
//   2. そのブラウザで、GitHub の main の、このファイルを開いて、中身を写す（手元の写しのファイルは、使わない）。
//   3. サイト（本体のアドレス）を開く。サイトを止めていて、画面が出なくても、そのアドレスのページなら、よい。
//   4. 開発者ツールのコンソールに、写した中身を、全部貼って、実行する。はじめて貼るときに、ブラウザが、貼り付けを止めて、
//      決まった文を打つように言うことがある（Chrome）。そのときは、言われたとおりに打ってから、貼る。
//      - ログインしていなければ、入口の鍵を聞いてから、Discord へ移る。戻ってきたら、もう1度、貼る
//        （戻ってきたアドレスの `?login=` が `signed-in` でなければ、その名前が、ログインできなかった訳。
//        名前は、packages/api-contract/src/login.ts）。
//   5. 「押してください」と出たら、ページのどこかを、1回、押す。端末が、顔・指紋・PIN を求めるので、応える。
//   6. することの番号を聞かれるので、入れる。結果が、コンソールに出る。続けるときは、また、ページを、1回、押す。
//
// - 送る先は、開いているサイトの `/api/…` だけ。ほかへ行くのは、ログインしていないときに、ブラウザを移す先の Discord だけ。
// - サイトを止める・開けること、事業者の巻き戻しは、ここからは、できない。
// - 変える前に、何をするかを出して、聞く。当て直す・写しから戻すと、全員のログインが切れる（自分も。もう1度、貼って、入り直す）。
// - 「見る」は、違いのあった人の、アカウントの番号と、Discord の番号を出す。出したものを、写して、ほかへ貼らない。
// - 入れた鍵・挑戦の値・認証器の答えは、出さない。
(() => {
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const bytes = (value) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0));
  const when = (time) => new Date(time).toLocaleString('ja-JP');
  const DISCORD = 'https://discord.com';
  const AGAIN = 'もう1度、この文を貼って、入り直してください。';

  // 同じページに、もう1度貼ったら、前に貼った分は、もう待たない（残すと、1回押すたびに、両方が動く）。
  document.recoveryConsole?.abort();
  const here = new AbortController();
  document.recoveryConsole = here;
  /** ページが、1回、押されたら、`work` を行う。 */
  const onPress = (work) => document.addEventListener('click', () => work().catch(failed), { once: true, signal: here.signal });

  /** 断りの訳。 */
  const REFUSED = {
    back: '共有のデータが、前の時点に戻ったままです。先に「当て直す」をします。',
    lost: '共有のデータの中身が、ありません。「写しから戻す」をします。',
    time: '戻す先の時刻が、今より先か、古すぎます。',
    discarded: '前の復元で、捨てた期間です（ここへ戻すと、そのあとに切った人が、戻ることがあります）。それより前か、開けたあとの、時点・写しを選びます。',
    'no-copy': '戻す前の様子を写したものが、ありません（読めません）。戻した先より後に入った人を、足し直せません。',
    gone: 'その写しは、もう、ありません。「見る」で、選び直します。',
    unusable: 'その写しは、使えません。「見る」で、ほかの写しを選びます。',
    unready: '戻す前の支度が、そろいませんでした（切った人の記録に足すのと、今の様子を写すのの、どちらかが、できません）。',
    full: '手で取った写しが、いっぱいです。古いものは、取ってから 35 日で消えます。',
  };
  const refusedOf = (code) => (Object.hasOwn(REFUSED, code) ? REFUSED[code] : `断られました（${String(code)}）。`);
  const NOT_HALTED = 'サイトが、止まっていません。何も、変えていません。先に、サイトを止めます（手順の、止める段）。';
  const TABLES = { accounts: 'アカウント', applications: '申請', invitations: '通す人の控え', suspensions: '利用を止めた人', withdrawals: '退会の予約', admin_log: '操作の履歴' };
  const rowsOf = (tables) => tables.flatMap(({ name, rows }) => (Object.hasOwn(TABLES, name) ? [`${TABLES[name]} ${rows}`] : [])).join('・');

  /** 開いているサイトの API を呼ぶ。返すのは、状態の番号と、本文（JSON でなければ、null）。 */
  async function call(method, path, body) {
    const sent = body === undefined ? { method, credentials: 'same-origin' } : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, sent);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  /** 断りの名前（決めた形の字だけ）。無ければ、状態の番号。 */
  const nameOf = (res) => (typeof res.body?.error === 'string' && /^[a-z-]{1,32}$/.test(res.body.error) ? res.body.error : `状態 ${res.status}`);
  /** 管理の道を呼ぶ。通らなければ、訳を出して、null。 */
  async function admin(path, body) {
    const res = await call('POST', `/api/admin/${path}`, body);
    if (res.status === 200 && res.body !== null) return res.body;
    const name = nameOf(res);
    if (name === 'signed-out' || name === 'passkey-needed') console.error(`ログインか、管理の確かめが、切れています（${name}）。${AGAIN}`);
    else if (res.status === 503) console.error(`管理の道が、止まっています（${name}）。止める値が site だけかを、見ます。`);
    else console.error(`できませんでした（${name}）。「見る」で、今の様子を見てから、同じことを、もう1度して、よいです。`);
    return null;
  }

  /** 1：見る。最後に見たものを、覚えておく（写しの番号・直す人を、選ぶため）。 */
  let last = null;
  async function look(against) {
    const seen = await admin('recovery/look', against === undefined ? {} : { against });
    if (seen === null) return null;
    last = seen;
    console.log(`サイト：${seen.halted ? '止めています' : '開いています'}`);
    if (seen.standing === 'back') console.error(`共有のデータ：前の時点（${when(seen.pulseAt)} から1時間のあいだの、どこか）に、戻ったままです。まだ、当て直していません。`);
    else if (seen.standing === 'lost') console.error('共有のデータ：中身が、ありません（空か、古すぎる時点に戻っています）。写しから戻します。');
    else console.log('共有のデータ：戻ったままでは、ありません。');
    if (seen.standing === 'level' && seen.pulseAt !== null) console.log(`共有のデータの印：${when(seen.pulseAt)}（時刻で動く処理が、1時間ごとに進めます。2時間より古ければ、動いていません）`);
    console.log(`今の行の数：${rowsOf(seen.tables)}`);
    console.log(seen.restores.length === 0 ? 'これまでの復元：ありません' : `これまでの復元：${seen.restores.map((one) => `${when(one.to)} の様子へ、${when(one.at)} に戻した（${one.opened ? '開けたあと' : 'まだ、開けていない'}）`).join('／')}`);
    if (seen.late) console.error('写し：1週間より前のものしか、ありません（取れていません）。');
    seen.backups.forEach((one, i) => console.log(`写し ${i + 1}：${when(one.takenAt)}（${one.byHand ? '手で取った' : '週ごと'}）${one.discarded ? '選べない（前の復元で、捨てた期間）' : one.usable ? '選べる' : '選べない（古いか、壊れている）'}。${rowsOf(one.tables)}`));
    if (seen.backups.length === 0) console.error('写し：1つも、ありません。');
    if (seen.differences === null) {
      if (seen.standing === 'back' || (seen.standing === 'level' && seen.restores[0]?.opened === false)) console.error('違い：戻す前の写しが、ありません（支度をせずに巻き戻したとき・写せないまま進めたとき・データベースを作り直したとき）。元に戻った分は、ここには、出ません。');
      return seen;
    }
    const { takenAt, logGone, ...changes } = seen.differences;
    console.log(`違い：${when(takenAt)} の写しと、今を、比べたもの`);
    const LABELS = { accounts: 'アカウント', members: '入室の許可', applications: '申請', invitations: '通す人の控え', suspensions: '利用の停止', withdrawals: '退会の予約' };
    const who = (people, total) => `${total}${people.length === 0 ? '' : `［${people.map((one) => `${one.accountId ?? '—'} / Discord ${one.discordId ?? '—'}`).join('、')}${total > people.length ? '、ほか' : ''}］`}`;
    for (const [name, label] of Object.entries(LABELS)) console.log(`- ${label}：無くなった ${who(changes[name].gone, changes[name].goneTotal)}・戻ってきた ${who(changes[name].back, changes[name].backTotal)}`);
    console.log(`- 操作の履歴：無くなった行 ${logGone}`);
    return seen;
  }

  /** 2：巻き戻す前の支度。 */
  async function prepare() {
    const typed = prompt('戻したい時刻を、この端末の時計で、入れてください（例：2026-12-22 09:30）。事故より、前の時刻です。');
    if (typed === null) return console.log('やめました。');
    const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[\sT]+(\d{1,2}):(\d{2})$/.exec(typed.normalize('NFKC').trim());
    const [year, month, day, hour, minute] = (parts ?? []).slice(1).map(Number);
    const to = parts === null ? null : new Date(year, month - 1, day, hour, minute);
    if (to === null || to.getMonth() !== month - 1 || to.getDate() !== day || to.getHours() !== hour || to.getMinutes() !== minute) return console.error('時刻を、読めませんでした。例のとおりの形で、入れてください。何も、していません。');
    const answer = await admin('recovery/prepare', { to: to.getTime() });
    if (answer === null) return;
    const { prepared } = answer;
    if (prepared === null) return console.error(NOT_HALTED);
    if (prepared.refused !== undefined) return console.error(refusedOf(prepared.refused));
    if (!prepared.noted) console.error('切った人の記録に、足せませんでした。');
    if (prepared.before === null) console.error('今の様子を、写せませんでした（手で取った写しが、いっぱいのことがあります。「見る」で、いちばん新しい写しの時刻を見ます）。');
    const ready = prepared.noted && prepared.before !== null;
    if (!ready && !confirm('支度が、そろっていません（訳は、コンソールに出しました）。「キャンセル」で、やめて、もう1度、支度をしてください。\n何度しても、そろわないときだけ、「OK」で、足りないまま、進みます。')) return console.log('やめました。もう1度、支度をしてください。');
    console.log(`${ready ? '支度ができました' : '支度は、足りないままです'}。次は、データベースを、巻き戻す段です。戻す先：${when(to.getTime())}。命令の中の時刻に、次の数字を使います。`);
    console.log(String(to.getTime() / 1000));
  }

  /** 当て直した数を、出す。 */
  function applied({ records, changed, returned }) {
    console.log(`記録 ${records} 件を、当て直しました。変わった数：入室の取り消し ${changed.revoke}・利用の停止 ${changed.suspend}・退会の予約 ${changed.withdraw}・退会の取り消し ${changed.stay}・消し始めた人 ${changed.erase}`);
    if (returned !== null) console.log(`戻した先より後に入った人を、足し直しました：${returned} 人（入室は、もう1度、通します）。`);
    console.log(`全員のログインが、切れました。${AGAIN}そのあと、「見る」で、開ける前の確かめをします。`);
  }

  /** 足りないことを言われたら、訳を出して、それでも進むかを、聞く。 */
  const goAnyway = (code) => confirm(`${refusedOf(code)}\n\nもう1度すれば、できることがあります。「キャンセル」で、やめます（何も、変わっていません）。\n「OK」で、足りないまま、進みます。`);

  /** 3：当て直す。 */
  async function apply(anyway = false) {
    if (!anyway && !confirm('巻き戻したあとの、当て直しをします。切った人・退会した人を、もう1度、切ります。全員のログインが、切れます。進みますか。')) return console.log('やめました。');
    const answer = await admin('recovery/apply', { anyway });
    if (answer === null) return;
    if (answer.applied === null) return console.error(NOT_HALTED);
    const { refused } = answer.applied;
    if (refused === undefined) return applied(answer.applied);
    if (refused !== 'no-copy' || anyway || !goAnyway(refused)) return console.error(refusedOf(refused));
    return apply(true);
  }

  /** 4：写しから戻す。 */
  async function restore() {
    const seen = last ?? (await look());
    if (seen === null) return;
    const usable = seen.backups.filter((one) => one.usable && !one.discarded);
    if (usable.length === 0) return console.error('選べる写しが、ありません。');
    const typed = prompt(`どの写しに、戻しますか。番号を入れてください。\n${seen.backups.map((one, i) => (usable.includes(one) ? `${i + 1}：${when(one.takenAt)}\n` : '')).join('')}`);
    const chosen = typed === null ? undefined : seen.backups[Number(typed.normalize('NFKC').trim()) - 1];
    if (chosen === undefined || !usable.includes(chosen)) return console.log('やめました（選べる写しの番号では、ありません）。何も、変えていません。');
    if (!confirm(`${when(chosen.takenAt)} の写しに、戻します。そのあとの変わり（通した人・控え・操作の履歴など）は、無くなります。切った人・退会した人は、もう1度、切ります。全員のログインが、切れます。進みますか。`)) return console.log('やめました。');
    return send(chosen.takenAt, false);
  }
  async function send(takenAt, anyway) {
    const answer = await admin('recovery/restore', { takenAt, anyway });
    if (answer === null) return;
    const { restored } = answer;
    if (restored === null) return console.error(NOT_HALTED);
    if (restored.refused !== undefined) {
      if (restored.refused !== 'unready' || anyway || !goAnyway(restored.refused)) return console.error(refusedOf(restored.refused));
      return send(takenAt, true);
    }
    console.log(`${when(restored.takenAt)} の写しから、戻しました。`);
    if (restored.leftOut.length > 0) console.error(`戻せなかった表があります（このサイトの版が、知らない表）：${restored.leftOut.join('・')}。AI に相談します。`);
    applied(restored.applied);
  }

  /** 5：違いを見て、直す（入室を、もう1度通す・外したはずの停止を外す・取り消したはずの退会の予約を取り消す・通す人の控えに入れ直す）。 */
  async function mend() {
    const seen = await look();
    if (seen === null) return;
    if (seen.standing !== 'level') return console.error('先に、戻すのを、終わらせます。');
    if (seen.differences === null && seen.restores.length === 0) return console.log('戻したことが、ありません。比べるものは、ありません。');
    if (seen.differences === null) return console.error('比べる写しが無いので、1人ずつは、聞けません。元に戻った分は、覚えている分を、管理者の操作で直します（手順の、開ける前に見る段）。');
    const { accounts, members, suspensions, withdrawals, invitations } = seen.differences;
    // アカウントごと、いなくなった人は、通せない。
    const left = new Set(accounts.gone.map(({ accountId }) => accountId));
    const TASKS = [
      ...members.gone.flatMap(({ accountId, discordId }) => (accountId === null || left.has(accountId) ? [] : [[`入室の許可が、無くなっています。もう1度、通しますか。\nアカウント ${accountId}\nDiscord ${discordId}`, 'applications/grant', { accountId }, 'granted']])),
      ...suspensions.back.flatMap(({ discordId }) => (discordId === null ? [] : [[`外したはずの、利用の停止が、戻っています。もう1度、外しますか。\nDiscord ${discordId}`, 'suspensions/remove', { discordId }, 'lifted']])),
      ...withdrawals.back.flatMap(({ accountId, discordId }) => (accountId === null ? [] : [[`取り消したはずの、退会の予約が、戻っています。もう1度、取り消しますか（このままだと、7日たつと、消えます）。\nアカウント ${accountId}\nDiscord ${discordId}`, 'withdrawals/cancel', { accountId }, 'cancelled']])),
      ...invitations.gone.flatMap(({ discordId }) => (discordId === null ? [] : [[`通す人の控えが、無くなっています。もう1度、入れますか。\nDiscord ${discordId}`, 'invitations/add', { discordId }, 'added']])),
    ];
    if (TASKS.length === 0) return console.log('直すことは、ありません。');
    let done = 0;
    for (const [question, path, body, key] of TASKS) {
      if (!confirm(`${question}\n\n（「キャンセル」なら、そのままにして、次へ）`)) continue;
      const answer = await admin(path, body);
      if (answer === null) return;
      if (answer[key] === true) done++;
      else console.error(`変わりませんでした（もう済んでいるか、できない相手です）：${Object.values(body).join()}`);
    }
    console.log(`${TASKS.length} 件のうち、${done} 件を、直しました。`);
  }

  /** 6：今すぐ、写しを取る。 */
  async function take() {
    const answer = await admin('recovery/take');
    if (answer === null) return;
    const { taken } = answer;
    if (taken.refused !== undefined) return console.error(refusedOf(taken.refused));
    console.log(`写しを取りました（${when(taken.takenAt)}）。`);
  }

  const MENU = [
    ['見る（何も、変えません）', () => look()],
    ['巻き戻す前の、支度', prepare],
    ['当て直す（巻き戻したあと）', () => apply()],
    ['写しから戻す', restore],
    ['違いを見て、直す（開ける前か、あと）', mend],
    ['今すぐ、写しを取る', take],
  ];
  /** することを聞いて、1つ行い、もう1度、押されるのを待つ。 */
  async function menu() {
    const typed = prompt(`何をしますか。番号を入れてください。\n${MENU.map(([label], i) => `${i + 1}：${label}`).join('\n')}\n（終わるときは、キャンセル）`);
    if (typed === null) return console.log('終わりました。続けるときは、もう1度、貼ってください。');
    const chosen = MENU[Number(typed.normalize('NFKC').trim()) - 1];
    if (chosen === undefined) console.error('その番号は、ありません。');
    else await chosen[1]().catch(lost);
    console.log('続けるときは、ページのどこかを、1回、押してください。');
    onPress(menu);
  }
  // 要求の答えが、返らなかった：サーバーの側で、済んでいることがある。
  const lost = (error) => console.error(`答えが、返りませんでした（${error instanceof Error ? error.message : 'エラー'}）。済んでいることが、あります。1分待って、「見る」で、今の様子（これまでの復元）を見ます。同じことを、もう1度して、よいです。`);

  /** ログインしていないとき：入口の鍵を聞いて、Discord でのログインを始める。 */
  async function signIn() {
    const key = prompt('ログインしていません。Discord でログインします。入口の鍵を入れてください（前からのアカウントが、残っていれば、空のままで、よい。データベースを作り直したあとは、要ります）。');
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
    if (session.status === 503) return console.error(`サイトの全部が、止まっています（${nameOf(session)}）。止める値（HALT）が、all か、書きまちがいです。site だけに直してから（手順の、止める段）、もう1度、貼ってください。`);
    if (session.status !== 200) return console.error(`ログインの今を、読めませんでした（${nameOf(session)}）。サイトのアドレスの後ろに /api/health/data を付けて開き、ok と出るかを見てから、もう1度、貼ってください。`);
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
