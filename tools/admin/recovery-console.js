// 共有のデータを、前の時点に戻すときの、管理者の口（DK-0091・DK-0092）と、利用者1人分の、サーバーの写しを、前の時点に戻すときの口
// （DK-0094。することの 7〜10）を、管理者の画面が出来るまでのあいだ、コンソールから使う。
//
// 使うのは、管理者の本人だけ。いつ・どの順に使うかは、決め事の手順の文書（非公開の側）にある。ここにあるのは、使い方だけ：
//   1. AI に操作させていないブラウザを使う（SEC-DEC-0015・SEC-DEC-0023 の4）。下の 2〜5 は、そのブラウザでする。
//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、
//      `https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/recovery-console.js` を開いて、中身を写す
//      （main の今の版と、手元の写しのファイルは、使わない）。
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
// - 「見る」は、違いのあった人と、Discord の番号が外れた人の、アカウントの番号・Discord の番号・公開する名前を出す。出したものを、写して、ほかへ貼らない。
// - 7〜10 は、サイトを止めずに使う。相手の1人だけに効く。写しの中身（名前・メモなど）は、出ない（相手の番号と、数だけ）。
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
    'no-copy': '戻す前の様子を写したものが、ありません（読めません）。戻した先より後に入った人を、足し直せません。記録の申請は、全部、無くなり、戻した先より後に承認した記録も、戻りません。',
    gone: 'その写しは、もう、ありません。「見る」で、選び直します。',
    unusable: 'その写しは、使えません。「見る」で、ほかの写しを選びます。',
    unready: '戻す前の支度が、そろいませんでした（切った人の記録に足すのと、今の様子を写すのの、どちらかが、できません）。',
    full: '手で取った写しが、いっぱいです。古いものは、取ってから 35 日で消えます。',
  };
  const refusedOf = (code) => (Object.hasOwn(REFUSED, code) ? REFUSED[code] : `断られました（${String(code)}）。`);
  const NOT_HALTED = 'サイトが、止まっていません。何も、変えていません。先に、サイトを止めます（手順の、止める段）。';
  const TABLES = {
    accounts: 'アカウント', applications: '申請', invitations: '通す人の控え', suspensions: '利用を止めた人', withdrawals: '退会の予約', admin_log: '操作の履歴', catalog_entries: 'ゲームの表の承認', enemy_kind_sets: '敵の種類を決めた回数',
    runners: '走者（公開する名前）', records: '掲載した記録', record_runners: '記録と走者のつながり', record_requests: '記録の申請', public_route_ids: '公開に使ったルートの番号', public_routes: '公開ルート', public_route_versions: '公開ルートの版', daily_limit: '投稿の制限（1なら、入っています）', site_stops: 'ボタンで止めている物', src_state: 'speedrun.com の、見終えた所',
  };
  const rowsOf = (tables) => tables.flatMap(({ name, rows }) => (Object.hasOwn(TABLES, name) ? [`${TABLES[name]} ${rows}`] : [])).join('・');

  /** 開いているサイトの API を呼ぶ。返すのは、状態の番号と、本文（JSON でなければ、null）。 */
  async function call(method, path, body) {
    const sent = body === undefined ? { method, credentials: 'same-origin' } : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, sent);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  /** 断りの名前（決めた形の字だけ）。無ければ、状態の番号。 */
  const nameOf = (res) => (typeof res.body?.error === 'string' && /^[a-z-]{1,32}$/.test(res.body.error) ? res.body.error : `状態 ${res.status}`);
  /** 管理の道が、通らなかった訳を出す。`what`・`next` は、確かめの切れでも、止めているのでもないときに、言うこと。 */
  function explain(res, what, next) {
    const name = nameOf(res);
    if (name === 'signed-out' || name === 'passkey-needed') console.error(`ログインか、管理の確かめが、切れています（${name}）。${AGAIN}`);
    else if (res.status === 503) console.error(`管理の道が、止まっています（${name}）。止める値が site だけかを、見ます。`);
    else console.error(`${what}（${name}）。${next}`);
  }
  /** 管理の道を呼ぶ。通らなければ、訳を出して、null。 */
  async function admin(path, body) {
    const res = await call('POST', `/api/admin/${path}`, body);
    if (res.status === 200 && res.body !== null) return res.body;
    explain(res, 'できませんでした', '「見る」（1人の写しなら「7」）で、今の様子を見てから、同じことを、もう1度して、よいです。');
    return null;
  }

  /** Discord の番号が、外れたままのアカウント（一覧に出る分）。読めなければ、訳を出して、空。 */
  async function detachedNow() {
    const res = await call('GET', '/api/admin/numbers/detached');
    if (res.status !== 200 || res.body === null) return explain(res, 'Discord の番号が外れたアカウントを、読めませんでした', '「見る」で、もう1度、見ます。') ?? [];
    const { detached, total } = res.body;
    console.log(`Discord の番号が、外れたままのアカウント：${total}${detached.length === 0 ? '' : `［${detached.map((one) => `${offOf(one)}、${when(one.detachedAt)}`).join('／')}${total > detached.length ? '／ほか' : ''}］`}`);
    return detached;
  }
  const offOf = ({ accountId, runner }) => `${accountId}（${runner === null ? '走者の名前は、まだ、ありません' : `${runner.name.ja} / ${runner.name.romaji}`}）`;

  /** 1：見る。最後に見たものを、覚えておく（写しの番号・直す人を、選ぶため）。 */
  let last = null;
  async function look(against) {
    const seen = await admin('recovery/look', against === undefined ? {} : { against });
    if (seen === null) return null;
    last = seen;
    console.log(`サイト：${seen.halted ? 'HALT で、止めています' : 'HALT では、止めていません'}`);
    if (seen.standing === 'back') console.error(`共有のデータ：前の時点（${when(seen.pulseAt)} から1時間のあいだの、どこか）に、戻ったままです。まだ、当て直していません。`);
    else if (seen.standing === 'lost') console.error('共有のデータ：中身が、ありません（空か、古すぎる時点に戻っています）。写しから戻します。');
    else console.log('共有のデータ：戻ったままでは、ありません。');
    if (seen.standing === 'level' && seen.pulseAt !== null) console.log(`共有のデータの印：${when(seen.pulseAt)}（時刻で動く処理が、1時間ごとに進めます。2時間より古ければ、動いていません）`);
    console.log(`今の行の数：${rowsOf(seen.tables)}`);
    console.log(seen.restores.length === 0 ? 'これまでの復元：ありません' : `これまでの復元：${seen.restores.map((one) => `${when(one.to)} の様子へ、${when(one.at)} に戻した（${one.opened ? '開けたあと' : 'まだ、開けていない'}）`).join('／')}`);
    if (seen.late) console.error('写し：1週間より前のものしか、ありません（取れていません）。');
    seen.backups.forEach((one, i) => console.log(`写し ${i + 1}：${when(one.takenAt)}（${one.byHand ? '手で取った' : '週ごと'}）${one.discarded ? '選べない（前の復元で、捨てた期間）' : one.usable ? '選べる' : '選べない（古いか、壊れている）'}。${rowsOf(one.tables)}`));
    if (seen.backups.length === 0) console.error('写し：1つも、ありません。');
    // 戻したあとは、番号の外れたアカウントも見る（写しが無くても、分かる）。当て直すまでは、まだ、外れていない。
    seen.detached = seen.standing === 'level' && seen.restores.length > 0 ? await detachedNow() : [];
    if (seen.differences === null) {
      if (seen.standing === 'back' || (seen.standing === 'level' && seen.restores[0]?.opened === false)) console.error('違い：戻す前の写しが、ありません（支度をせずに巻き戻したとき・写せないまま進めたとき・データベースを作り直したとき）。元に戻った分は、ここには、出ません。');
      return seen;
    }
    const { takenAt, logGone, numbers, ...changes } = seen.differences;
    console.log(`違い：${when(takenAt)} の写しと、今を、比べたもの`);
    const LABELS = { accounts: 'アカウント', members: '入室の許可', applications: '申請', invitations: '通す人の控え', suspensions: '利用の停止', withdrawals: '退会の予約', records: '公開の記録', hidden: '隠してある、公開の記録', links: 'speedrun.com の走者の結び付き' };
    const who = (people, total) => `${total}${people.length === 0 ? '' : `［${people.map((one) => `${one.runnerId === undefined ? '' : `走者 ${one.runnerId}：`}${one.recordId === undefined ? '' : `記録 ${one.recordId}${one.run === undefined ? '' : `（speedrun.com の ${one.run}）`}：`}${one.accountId ?? '—'} / Discord ${one.discordId ?? '—'}`).join('、')}${total > people.length ? '、ほか' : ''}］`}`;
    for (const [name, label] of Object.entries(LABELS)) {
      // 前の版のサーバーの答えには、無いことがある。
      if (changes[name] === undefined) continue;
      const [gone, back] = name === 'hidden' ? ['前は隠れていて、今は見える', '前は見えていて、今は隠れている'] : ['無くなった', '戻ってきた'];
      console.log(`- ${label}：${gone} ${who(changes[name].gone, changes[name].goneTotal)}・${back} ${who(changes[name].back, changes[name].backTotal)}`);
    }
    console.log(`- Discord の番号：変わったアカウント ${numbers.total}${numbers.changed.length === 0 ? '' : `［${numbers.changed.map((one) => `${one.accountId}：前 ${one.before ?? '—（外れていた）'}・今 ${one.now ?? '—（外れている）'}`).join('、')}${numbers.total > numbers.changed.length ? '、ほか' : ''}］`}`);
    console.log(`- 操作の履歴：無くなった行 ${logGone}`);
    return seen;
  }

  /** 打たれた時刻（この端末の時計。例：2026-12-22 09:30）。読めなければ、訳を出して、null。 */
  function timeOf(typed) {
    const parts = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})[\sT]+(\d{1,2}):(\d{2})$/.exec(typed.normalize('NFKC').trim());
    const [year, month, day, hour, minute] = (parts ?? []).slice(1).map(Number);
    const to = parts === null ? null : new Date(year, month - 1, day, hour, minute);
    if (to !== null && to.getMonth() === month - 1 && to.getDate() === day && to.getHours() === hour && to.getMinutes() === minute) return to;
    console.error('時刻を、読めませんでした。例のとおりの形で、入れてください。何も、していません。');
    return null;
  }

  /** 2：巻き戻す前の支度。 */
  async function prepare() {
    const typed = prompt('戻したい時刻を、この端末の時計で、入れてください（例：2026-12-22 09:30）。事故より、前の時刻です。');
    if (typed === null) return console.log('やめました。');
    const to = timeOf(typed);
    if (to === null) return;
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
  function applied({ records, changed, returned, requests }) {
    console.log(`記録 ${records} 件を、当て直しました。変わった数：入室の取り消し ${changed.revoke}・利用の停止 ${changed.suspend}・退会の予約 ${changed.withdraw}・退会の取り消し ${changed.stay}・消し始めた人 ${changed.erase}・Discord の番号を外したアカウント ${changed['number-detach']}`);
    console.log(`公開の記録の、変わった数：取り下げ ${changed['record-drop']}・取り下げの取り消し ${changed['record-return']}・消した記録 ${changed['record-erase']}・隠した記録 ${changed['record-hide']}・範囲を狭めた記録 ${changed['record-narrow']}・直す前の中身に戻ったので隠した記録 ${changed['record-fix']}・退会で消した名前 ${changed['runner-erase']}・直す前の名前に戻ったので隠した記録 ${changed['runner-name']}・speedrun.com の走者の結び付き（そのために隠した記録も、数える） ${(changed['runner-link'] ?? 0) + (changed['runner-part'] ?? 0)}`);
    if (returned !== null) console.log(`戻した先より後に入った人を、足し直しました：${returned} 人（入室は、もう1度、通します）。`);
    if (requests !== null) console.log(`記録の申請を、入れ直しました：${requests} 件（戻した先より後に承認した記録も、申請に入っています。もう1度、承認します）。`);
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

  /** 番号を、付けられなかった訳。 */
  const ATTACH_REFUSED = {
    gone: 'そのアカウントは、もう、ありません。',
    erasing: 'そのアカウントは、退会の期限が来て、消えるところです。',
    'not-detached': '番号は、もう、付いています。',
    taken: 'その番号の人は、いま、別のアカウントを持っています（どちらを使うかを、本人に聞きます）。',
    seat: 'その番号には、記録を代わりに置いた席があります。',
    suspended: 'その番号は、利用を止めています（外したときの、前の番号のことがあります）。',
  };
  /** 番号の外れたアカウントに、番号を付ける。付いたら true、断られたら false、呼べなければ null。 */
  async function attach(accountId, discordId) {
    const answer = await admin('numbers/attach', { accountId, discordId });
    if (answer === null) return null;
    if (answer.attached === undefined) console.error(`番号を、付けていません：${Object.hasOwn(ATTACH_REFUSED, answer.refused) ? ATTACH_REFUSED[answer.refused] : `断られました（${String(answer.refused)}）。`}アカウント ${accountId}`);
    else if (answer.attached.withdrawing !== null) console.error(`アカウント ${accountId} には、退会の予約があります（${when(answer.attached.withdrawing.dueAt)} に消えます）。本人に、聞きます。`);
    return answer.attached !== undefined;
  }
  /**
   * 番号の外れたアカウントに、1つずつ、付け直す：戻す前の写しで、付いていた番号が分かれば（`known`）、それでよいかを聞く。分からなければ、
   * 番号を聞く。返すのは、終わりまで行ったか（道が通らなければ、途中でやめて、false）。
   */
  async function reattach(detached, known) {
    let done = 0;
    for (const one of detached) {
      const before = known.get(one.accountId);
      const typed = before === undefined
        ? prompt(`Discord の番号が、外れています。本人と確かめてある番号が、分かれば、入れてください（15〜20 桁の数字）。\nアカウント ${offOf(one)}\n外した時刻 ${when(one.detachedAt)}\n\n（空か、キャンセルなら、外れたままにして、次へ）`)
        : confirm(`Discord の番号が、外れています。戻す前に付いていた番号を、付け直しますか。\nアカウント ${offOf(one)}\nDiscord ${before}\n\n（「キャンセル」なら、外れたままにして、次へ）`) ? before : null;
      const discordId = typed?.normalize('NFKC').trim() ?? '';
      if (discordId === '') continue;
      if (!/^\d{15,20}$/.test(discordId)) {
        console.error(`番号の形では、ありません。付けていません：アカウント ${one.accountId}`);
        continue;
      }
      const attached = await attach(one.accountId, discordId);
      if (attached === null) return false;
      if (attached) done++;
    }
    if (detached.length > 0) console.log(`番号の外れたアカウント ${detached.length} のうち、${done} に、付けました。`);
    return true;
  }

  /** 5：違いを見て、直す（番号の外れたアカウントに、番号を付け直す・入室を、もう1度通す・外したはずの停止を外す・取り消したはずの退会の予約を取り消す・通す人の控えに入れ直す）。 */
  async function mend() {
    const seen = await look();
    if (seen === null) return;
    if (seen.standing !== 'level') return console.error('先に、戻すのを、終わらせます。');
    if (seen.differences === null && seen.restores.length === 0) return console.log('戻したことが、ありません。比べるものは、ありません。');
    // 番号が、先：外れているあいだは、入室を通せない。
    const known = new Map((seen.differences?.numbers.changed ?? []).flatMap(({ accountId, before, now }) => (before !== null && now === null ? [[accountId, before]] : [])));
    if (!(await reattach(seen.detached, known))) return;
    if (seen.differences === null) return console.error('比べる写しが無いので、番号のほかは、1人ずつは、聞けません。元に戻った分は、覚えている分を、管理者の操作で直します（手順の、開ける前に見る段）。');
    const { takenAt, accounts, members, suspensions, withdrawals, invitations } = seen.differences;
    // アカウントごと、いなくなった人は、通せない。
    const left = new Set(accounts.gone.map(({ accountId }) => accountId));
    const TASKS = [
      ...members.gone.flatMap(({ accountId, discordId }) => (accountId === null || left.has(accountId) ? [] : [[`入室の許可が、無くなっています。もう1度、通しますか。\nアカウント ${accountId}\nDiscord ${discordId ?? '—'}`, 'applications/grant', { accountId }, 'granted']])),
      ...suspensions.back.flatMap(({ discordId }) => (discordId === null ? [] : [[`外したはずの、利用の停止が、戻っています。もう1度、外しますか。\nDiscord ${discordId}`, 'suspensions/remove', { discordId }, 'lifted']])),
      ...withdrawals.back.flatMap(({ accountId, discordId }) => (accountId === null ? [] : [[`取り消したはずの、退会の予約が、戻っています。もう1度、取り消しますか（このままだと、7日たつと、消えます）。\nアカウント ${accountId}\nDiscord ${discordId ?? '—'}`, 'withdrawals/cancel', { accountId }, 'cancelled']])),
      ...invitations.gone.flatMap(({ discordId }) => (discordId === null ? [] : [[`通す人の控えが、無くなっています。もう1度、入れますか。\nDiscord ${discordId}`, 'invitations/add', { discordId }, 'added']])),
    ];
    if (TASKS.length === 0) return console.log(`上の「違い」の中には、ここで直せるものが、ありません。${when(takenAt)} の写しより後に変えた分は、元に戻っていても、「違い」に出ません。覚えている分があれば、管理者の操作で直します（手順の、開ける前に見る段）。`);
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

  // 7〜10：利用者1人の、サーバーの写し（DK-0094）。

  /** 断りの訳（1人の写しを、戻すとき）。 */
  const COPY_REFUSED = {
    time: '戻す先の時刻が、今より先か、30日より前です。',
    back: '共有のデータが、前の時点に戻ったままです。先に「当て直す」をします（共有のデータを戻す手順）。',
    lost: '共有のデータの中身が、ありません。先に、共有のデータを戻します（共有のデータを戻す手順）。',
    withdrawing: 'この人は、退会を選んでいます。本人が、退会を取り消してから、戻します。',
    erasing: 'この人の写しには、消す予約があります。本人か、「10」で、予約を取り消してから、戻します。',
    erased: 'その時刻は、写しを消した時（か、消すと決めた時）より前です。消した写しは、戻しません。「見る」に出る、戻せる範囲から選びます。',
    discarded: 'その時刻は、前の復元のあと、同期の止めを外した時より前です。そこへ戻すと、消したものが、端末から戻ることがあります。「見る」に出る、戻せる範囲から選びます。',
    gone: 'その復元の、戻す前へ戻る印は、残っていません。時刻で選びます。',
  };
  const KINDS = { firstTimes: 'はじめての印', publishChoices: '公開する項目の選び', routeVersion: 'ルートの版', route: 'ルート', routeDraft: 'ルートの下書き', run: '実走の記録', referenceSegment: '参考の区間', enteredArtifact: '手で入れた聖遺物', ownedCharacter: '持っているキャラ', characterEquipment: 'キャラの装備', artifactScan: '聖遺物の読み取り', wishPool: '祈願の履歴' };
  const OUTCOMES = { landed: '戻った', broken: '戻った先が、壊れていた' };

  /** 相手を聞く（Discord の番号なら、入室を許可された人の一覧から、アカウントの番号を引く）。前に入れた人が、はじめから入る。 */
  let person = '';
  /** Discord の番号で入れた人の、その番号（アカウントの番号ごと）。 */
  const discordOf = new Map();
  /** 相手の呼び方。Discord の番号で入れた人なら、それも出す（聞くときに、入れた番号と、見比べられるように）。 */
  const named = (accountId) => `アカウント ${accountId}${discordOf.has(accountId) ? `（Discord の番号 ${discordOf.get(accountId)}）` : ''}`;
  async function askPerson() {
    const typed = prompt('だれの写しですか。Discord の番号（15〜20 桁の数字）か、アカウントの番号を、入れてください。', person);
    if (typed === null || typed.trim() === '') return void console.log('やめました。');
    const name = typed.normalize('NFKC').trim();
    if (!/^\d{15,20}$/.test(name)) return (person = name);
    const res = await call('GET', '/api/admin/members');
    if (res.status !== 200) return void explain(res, '入室を許可された人の一覧を、読めませんでした', 'もう1度するか、アカウントの番号を入れます。');
    const found = res.body.members.find((one) => one.discordId === name);
    if (found === undefined) return void console.error(`その Discord の番号の人は、入室を許可された人の一覧に、いません${res.body.total > res.body.members.length ? '（一覧に、全員は出ていません。アカウントの番号を入れます）' : ''}。`);
    discordOf.set(found.accountId, name);
    return (person = found.accountId);
  }
  /** 写しの様子を、出す（数だけ）。 */
  function copyLines({ shape, devices, erasing, heldSince, broken }) {
    const names = [...new Set([...Object.keys(KINDS), ...Object.keys(shape.kinds)])].filter((name) => Object.hasOwn(shape.kinds, name));
    console.log(names.length === 0 ? '中身：空です。' : '中身：');
    for (const name of names) {
      const { live, gone, odd } = shape.kinds[name];
      console.log(`- ${Object.hasOwn(KINDS, name) ? KINDS[name] : name}：${live}（ほかに、消した印 ${gone}）${odd === 0 ? '' : `。うち ${odd} は、このサイトの版では、読めない形です`}`);
    }
    console.log(`最後に、端末から受けた時刻：${shape.changedAt === null ? '分かりません' : when(shape.changedAt)}。大きさ：${Math.ceil(shape.bytes / 1000)} KB。つないだ端末：${devices} 台`);
    if (broken || !shape.whole) console.error(`この写しは、壊れています（数は、読めた分だけ）。${broken ? 'このままでは、同期の止めを外せません。' : ''}「8」で、別の時刻か、戻す前へ、戻します。`);
    if (shape.stray > 0) console.log(`どこからも読まれない行が、${shape.stray} つあります（${broken || !shape.whole ? '' : '害は、ありません。'}AI に伝えます）。`);
    if (erasing !== null) console.error(`写しを消す予約があります（${when(erasing.dueAt)} に消えます）。`);
    console.log(heldSince === null ? '同期：止めていません。' : `同期：${when(heldSince)} から、止めています。`);
  }
  /** 7：見る。返すのは、答え（無ければ、null）。 */
  async function lookCopy(accountId) {
    const answer = await admin('sync/copy/look', { accountId });
    if (answer === null) return null;
    const { copy } = answer;
    if (copy === null) {
      console.error('そのアカウントは、ありません。番号を、見直します。');
      return null;
    }
    console.log(`${named(accountId)} の、サーバーの写し（今）`);
    copyLines(copy);
    copy.restores.forEach((one, i) => console.log(`復元 ${i + 1}：${when(one.to)} の様子へ、${when(one.at)} に戻した（${Object.hasOwn(OUTCOMES, one.outcome) ? OUTCOMES[one.outcome] : '結果は、まだ'}・${one.openedAt === null ? '止めは、外していない' : `${when(one.openedAt)} に、止めを外した`}）。${one.undoable ? '戻す前へ、戻れる' : '戻す前へは、戻れない'}`));
    if (copy.restores.length === 0) console.log('この人の復元：ありません');
    console.log(`戻せる範囲：${when(copy.since)} より後`);
    return copy;
  }
  async function lookOne() {
    const accountId = await askPerson();
    if (accountId !== undefined) await lookCopy(accountId);
  }

  /** 8：前の時点に戻す（時刻か、前の復元の、戻す前）。 */
  async function rewindOne() {
    const accountId = await askPerson();
    if (accountId === undefined) return;
    const copy = await lookCopy(accountId);
    if (copy === null) return;
    const undoable = copy.restores.map((one, i) => (one.undoable ? `${i + 1}：${when(one.at)} に戻す前\n` : '')).join('');
    const oldest = copy.restores.filter((one) => one.undoable).length > 1 ? '（何度か戻したなら、いちばん大きい番号が、いちばん前の姿です）' : '';
    const typed = prompt(`どの時点に、戻しますか。この端末の時計で、入れてください（例：2026-12-22 09:30）。\n戻せる範囲：${when(copy.since)} より後${undoable === '' ? '' : `\n\nまちがえて戻したときは、番号だけを入れると、その、戻す前に、戻ります${oldest}。\n${undoable}`}`);
    if (typed === null || typed.trim() === '') return console.log('やめました。何も、変えていません。');
    const number = /^\d{1,3}$/.exec(typed.normalize('NFKC').trim())?.[0];
    const chosen = number === undefined ? undefined : copy.restores[Number(number) - 1];
    if (number !== undefined && chosen?.undoable !== true) return console.error('その番号の復元の、戻す前へは、戻れません。何も、変えていません。');
    const to = number === undefined ? timeOf(typed) : null;
    if (number === undefined && to === null) return;
    const [target, label] = to === null ? [{ undo: chosen.at }, `${when(chosen.at)} に戻す前`] : [{ to: to.getTime() }, when(to.getTime())];
    if (!confirm(`${named(accountId)} の写しを、${label}の様子に、戻します。\nこの人の同期は、止まります。つないだ端末は、全部、外れます（本人が、つなぎ直します）。端末の中の記録と、ほかの人には、触りません。\n進みますか。`)) return console.log('やめました。何も、変えていません。');
    const answer = await admin('sync/copy/restore', { accountId, ...target });
    if (answer === null) return;
    const { restored } = answer;
    if (restored === null) return console.error('そのアカウントは、ありません。何も、変えていません。');
    if (restored.refused !== undefined) return console.error(`${Object.hasOwn(COPY_REFUSED, restored.refused) ? COPY_REFUSED[restored.refused] : `断られました（${String(restored.refused)}）。`}何も、変えていません。`);
    if (restored.outcome === 'stayed') return console.error('戻りませんでした。写しは、前のままです。1分待って、もう1度します。');
    console.log(`${label}の様子に、${restored.outcome === 'landed' ? '戻しました' : '戻しましたが、使えない写しです'}。この人の同期は、止まっています。`);
    copyLines(restored.state);
    console.log(restored.outcome === 'landed' ? '数が、思ったとおりかを、見ます。違えば、もう1度「8」で、時刻を変えるか、戻す前へ戻ります。よければ、本人に端末をつないでもらってから、「9」で、止めを外します。' : 'もう1度「8」で、別の時刻か、戻す前へ、戻します。');
  }

  /** 9：止めた同期を、再開させる。 */
  async function releaseOne() {
    const accountId = await askPerson();
    if (accountId === undefined) return;
    const copy = await lookCopy(accountId);
    if (copy === null) return;
    if (copy.heldSince === null) return console.log('この人の同期は、止まっていません。何も、していません。');
    const waiting = copy.restores.some((one) => one.openedAt === null);
    if (!confirm(`${copy.devices === 0 ? 'つないだ端末が、まだ、ありません。本人が、先に入れたい端末をつないでから、外すほうが、安全です。\n\n' : ''}${named(accountId)} の、同期の止めを、外します。\n${waiting ? '外したあとは、今より前の時点へも、戻す前へも、もう、戻せません。上の数が、思ったとおりかを、見ましたか。\n壊れた中身を持ったままの端末が、つながっていると、その中身が、戻した写しに、上書きされます。本人に、聞きましたか。\n' : ''}進みますか。`)) return console.log('やめました。止めたままです。');
    const answer = await admin('sync/release', { accountId });
    if (answer === null) return;
    if (answer.broken === true) return console.error('この写しは、使えないので、止めを外していません。「8」で、別の時刻か、戻す前へ、戻します。');
    console.log(answer.released ? '止めを、外しました。つないだ端末の同期が、続きから動きます。' : 'もう、外れています。');
  }

  /** 10：写しを消す予約を、置く・取り消す。 */
  async function eraseOne() {
    const accountId = await askPerson();
    if (accountId === undefined) return;
    const copy = await lookCopy(accountId);
    if (copy === null) return;
    if (copy.erasing !== null) {
      if (!confirm(`${named(accountId)} の、写しを消す予約が、あります（${when(copy.erasing.dueAt)} に消えます）。取り消しますか。\n本人が置いた予約なら、本人に聞いてからにします。`)) return console.log('そのままにしました。');
      const kept = await admin('sync/copy/keep', { accountId });
      if (kept !== null) console.log(kept.kept ? '予約を、取り消しました。' : '予約は、もう、ありませんでした。');
      return;
    }
    if (!confirm(`${named(accountId)} の、サーバーの写しを、消す予約を置きます。7日たつと消えて、戻せません。それまで、この人の同期は、止まります（「10」か、本人の操作で、取り消せます）。端末の中の記録には、触りません。\n本人に聞いて、端末に、記録が残っていることを、確かめましたか。`)) return console.log('やめました。何も、変えていません。');
    const answer = await admin('sync/copy/erase', { accountId });
    if (answer !== null && answer.erasing !== null) console.log(`予約を置きました。${when(answer.erasing.dueAt)} に、消えます。`);
  }

  const MENU = [
    ['見る（何も、変えません）', () => look()],
    ['巻き戻す前の、支度', prepare],
    ['当て直す（巻き戻したあと）', () => apply()],
    ['写しから戻す', restore],
    ['違いを見て、直す（開ける前か、あと）', mend],
    ['今すぐ、写しを取る', take],
    ['1人の、サーバーの写しを見る（何も、変えません）', lookOne],
    ['1人の写しを、前の時点に戻す', rewindOne],
    ['1人の、同期の止めを外す', releaseOne],
    ['1人の写しを、消す予約を置く・取り消す', eraseOne],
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
  const lost = (error) => console.error(`答えが、返りませんでした（${error instanceof Error ? error.message : 'エラー'}）。済んでいることが、あります。1分待って、「見る」（1人の写しなら「7」）で、今の様子（これまでの復元）を見ます。同じことを、もう1度して、よいです。`);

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
