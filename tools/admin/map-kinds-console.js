// 地図に出す敵の種類の、追加の分類（DK-0116）を、管理者が、新旧で見比べて承認する道具。管理者の画面が出来るまでのあいだ、コンソールから使う。
//
// 使うのは、管理者の本人だけ。使い方：
//   1. AI に操作させていないブラウザを使う（SEC-DEC-0015・SEC-DEC-0023 の4）。下の 2〜6 は、そのブラウザでする。
//   2. そのブラウザで、これから使うサイトの `/api/health` を開き、`commit` の値（載っている版）を見る。次に、
//      `https://github.com/Anotokinotori/eliterundb/blob/<その値>/tools/admin/map-kinds-console.js` を開いて、中身を写す
//      （main の今の版と、手元の写しのファイルは、使わない）。
//   3. サイト（本体のアドレス）を開く。
//   4. 開発者ツールのコンソールに、写した中身を、全部貼って、実行する。はじめて貼るときに、ブラウザが、貼り付けを止めて、
//      決まった文を打つように言うことがある（Chrome）。そのときは、言われたとおりに打ってから、貼る。
//      - ログインしていなければ、入口の鍵を聞いてから、Discord へ移る。戻ってきたら、もう1度、貼る
//        （戻ってきたアドレスの `?login=` が `signed-in` でなければ、その名前が、ログインできなかった訳。
//        名前は、packages/api-contract/src/login.ts）。
//   5. 「押してください」と出たら、ページのどこかを、1回、押す。端末が、顔・指紋・PIN を求めるので、応える。
//   6. ページの上に、表が開く。左が、今の地図。右が、承認したあと（種類ごとに、選び直せる）。見比べて、「承認する」を押す。
//
// - 送る先は、開いているサイトの `/api/…` だけ。読むのは、ほかに、地図のデータの置き場所（絵と、印の数。だれでも読めるもの）。
//   ほかへ行くのは、ログインしていないときに、ブラウザを移す先の Discord だけ。
// - 承認すると、並んでいるものの全部が、右のとおりに決まる。地図に出るのは、次に、地図のデータを作る道具が走ったとき（毎週。急ぐときは、
//   手で走らせる）。どれも、あとから、同じ所で決め直せる。
// - 公式の区分が付いている種類は、公式のとおり（ここで決めても、効かない）。
// - 地図を止めている・置き場所に、まだ何も無いときは、絵と印の数が出ない。名前で見比べて、承認できる。
// - 入れた鍵・挑戦の値・認証器の答えは、出さない。
(() => {
  const text = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer))).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
  const bytes = (value) => Uint8Array.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), (letter) => letter.charCodeAt(0));
  const when = (time) => new Date(time).toLocaleString('ja-JP');
  const DISCORD = 'https://discord.com';
  const AGAIN = 'もう1度、この文を貼って、入り直してください。';

  // 同じページに、もう1度貼ったら、前に貼った分は、もう待たない（残すと、1回押すたびに、両方が動く）。
  document.mapKindsConsole?.abort();
  const here = new AbortController();
  document.mapKindsConsole = here;
  /** ページが、1回、押されたら、`work` を行う。 */
  const onPress = (work) => document.addEventListener('click', () => work().catch(failed), { once: true, signal: here.signal });

  const CLASSES = { elite: '精鋭', normal: '普通', boss: 'ボス' };
  /** 右で選べるもの。`shown`：地図に出るか。 */
  const CHOICES = [
    { class: 'elite', label: '精鋭（出す）', shown: true },
    { class: 'normal', label: '普通（外す）', shown: false },
    { class: 'boss', label: 'ボス（外す）', shown: false },
    { class: null, label: '分けない（出す）', shown: true },
  ];
  const choiceOf = (said) => CHOICES.find((one) => one.class === said);
  const LOOK = '/api/admin/map/kinds';
  /** 置き場所の答えを、待つ長さ。過ぎたら、読めなかったものとして、名前だけで見比べる。 */
  const WAIT_MS = 20_000;

  /** 開いているサイトの API を呼ぶ。返すのは、状態の番号と、本文（JSON でなければ、null）。 */
  async function call(method, path, body) {
    const sent = body === undefined ? { method, credentials: 'same-origin' } : { method, credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
    const res = await fetch(path, sent);
    return { status: res.status, body: await res.json().catch(() => null) };
  }
  /** 断りの名前（決めた形の字だけ）。無ければ、状態の番号。 */
  const nameOf = (res) => (typeof res.body?.error === 'string' && /^[a-z-]{1,32}$/.test(res.body.error) ? res.body.error : `状態 ${res.status}`);

  /** 部品を1つ作る。書けるのは、文字だけ（名前は、ほかの所から来る）。 */
  function make(tag, style = {}, ...inside) {
    const made = document.createElement(tag);
    Object.assign(made.style, style);
    made.append(...inside);
    return made;
  }

  /** 置き場所のアカウントの名前（packages/domain/src/neighbor.ts の `HOSTING_ACCOUNT` と同じ。試験が見る）。まだ無ければ、null。 */
  const HOSTING = 'eliterundb-assets';
  /** 地図のデータの置き場所の住所（同じファイルの `neighborOriginOf` と、同じ決め方）。無ければ、null。 */
  function storeOf(hostname) {
    if (hostname === 'localhost') return 'http://localhost:8282';
    return HOSTING !== null && /^www\.[a-z0-9-]+\.workers\.dev$/.test(hostname) ? `https://mapdata.${HOSTING}.workers.dev` : null;
  }
  /**
   * 地図のデータを作る道具の記録のうち、使う分。形の違う所は、無いものとして扱う。`classes`：さいごに見た、公式の区分。`lapsed`：そのうち、
   * 今は付いていないもの。`used`：今の地図に使った、決めた分け（時刻と、番号 → 区分）。記録そのものが読めなければ、null。
   */
  function recordOf(record) {
    const classesIn = (some, of) => Object.fromEntries(Object.entries(some ?? {}).map(([id, one]) => [id, of(one)]).filter(([, said]) => typeof said === 'string' && Object.hasOwn(CLASSES, said)));
    const isRead = typeof record === 'object' && record !== null;
    return {
      classes: classesIn(record?.classes, (one) => one),
      lapsed: Array.isArray(record?.lapsed) ? record.lapsed : [],
      used: isRead ? { at: record.extra?.at ?? null, classes: classesIn(record.extra?.kinds, (one) => one?.class) } : null,
    };
  }
  /** 今の地図に出ている種類（番号 → 名前・精鋭か・絵・印の数）と、道具の記録。読めなければ、その訳（文）。 */
  async function readStore() {
    const store = storeOf(location.hostname);
    const on = await call('GET', '/api/pictures');
    if (on.status !== 200 || on.body?.map !== true) return '地図の配信を、止めています';
    if (store === null) return '地図のデータの置き場所が、まだありません';
    const get = async (path) => {
      if (!/^\/[a-z0-9/._-]+$/.test(path)) throw new Error('道の形が違う');
      const res = await fetch(`${store}${path}`, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(WAIT_MS) });
      if (res.status !== 200) throw new Error(`状態 ${res.status}`);
      return res;
    };
    const json = async (path) => (await get(path)).json();
    const isKind = (one) => typeof one?.id === 'string' && /^\d{1,20}$/.test(one.id) && typeof one.name === 'string' && typeof one.elite === 'boolean' && (one.picture === null || typeof one.picture === 'string') && Array.isArray(one.marks);
    try {
      const { maps } = await json('/maps.json');
      const [record, ...lists] = await Promise.all([json('/make.json').catch(() => null), ...maps.flatMap((map) => (map.enemies ? [json(map.enemies)] : []))]);
      if (!lists.every((list) => Array.isArray(list?.kinds) && list.kinds.every(isKind))) throw new Error('中身の形が、違う');
      const kinds = new Map();
      for (const { id, name, elite, picture, marks } of lists.flatMap((list) => list.kinds)) {
        const before = kinds.get(id);
        kinds.set(id, { id, name, elite, picture: before?.picture ?? picture, marks: (before?.marks ?? 0) + marks.length });
      }
      const draw = async (path) => {
        const image = await createImageBitmap(await (await get(path)).blob());
        const canvas = make('canvas', { width: '48px', height: '48px' });
        Object.assign(canvas, { width: image.width, height: image.height });
        canvas.getContext('2d').drawImage(image, 0, 0);
        return canvas;
      };
      return { kinds, ...recordOf(record), draw };
    } catch (error) {
      return `地図のデータの置き場所を、読めませんでした（${error instanceof Error ? error.message : 'エラー'}）`;
    }
  }

  /**
   * 見比べる行：決めるもの（案と、前に決めたもの）と、ほかに今の地図に出ているもの（選べない）。`left`：今の地図の様子。
   * 並びは、今回の確認待ち（案の、普通・ボス・精鋭・決められなかったものの順）・前に決めたもの・調べていないもの・公式が精鋭としているもの。
   */
  function rowsOf(seen, store) {
    const live = typeof store === 'string' ? null : store;
    // 地図から外れるもの（印の多い普通から）を、先に。
    const rankOf = ({ proposed }) => ['normal', 'boss', 'elite', null].indexOf(proposed ?? null);
    const leftOf = (on) => (on.elite ? '出ている（精鋭）' : '出ている（区分なし）');
    const items = seen.items.map((item) => {
      const { id, name, now, proposed, waiting } = item;
      const on = live?.kinds.get(id);
      // さいごに見た、公式の区分と、それが、今も付いているか。
      const past = live?.classes[id] ?? null;
      const official = past === null || live.lapsed.includes(id) ? null : past;
      const renamed = on !== undefined && on.name !== name;
      // 今の地図で、外してある訳：公式の区分か、今の地図に使った分け（記録が読めなければ、さいごに決めたもの）。公式の区分が付いていれば、それだけで決まる。
      const used = live?.used ? live.used.classes[id] : now?.class;
      const hidden = (official !== null ? [official] : [used, past]).find((said) => said === 'normal' || said === 'boss');
      // 出ても、外してもいない：公式の地図から無くなったか、まだ取り込んでいない。何を選んでも、今の地図は、変わらない。
      const absent = live !== null && on === undefined && hidden === undefined;
      /** その分けに決めたら、地図に出るか（apps/mapdata/src/read.ts の `readEnemies` と、同じ順に見る）。 */
      const shownAs = (said) => !absent && choiceOf(official ?? (renamed ? null : said) ?? past).shown;
      const left = on !== undefined ? leftOf(on) : live !== null ? (absent ? '出ていない' : `外してある（${CLASSES[hidden]}）`) : now === null ? 'まだ決めていない（出ている）' : choiceOf(now.class).label;
      const notes = [
        ...(absent ? [live.used === null ? '今の地図に、出ていません。外してあるのかは、分かりません。' : '今の地図のデータに、無い種類（公式の地図から無くなったか、まだ取り込んでいません）。選んでも、今の地図は変わりません。'] : []),
        ...(renamed ? [`公式の名前が、「${on.name}」に変わっています。ここで決めても、効きません（AI に伝えます）。`] : []),
        ...(official !== null ? [`公式の区分は、${CLASSES[official]}。付いているあいだは、公式のとおりになります。`] : past !== null ? [`公式の区分が、外れています（前は、${CLASSES[past]}）。「分けない」にすると、前の区分のままになります。`] : []),
        ...(waiting && now !== null ? [`前に決めたのは、${choiceOf(now.class).label}。`] : []),
        ...(proposed === null ? ['AI が調べて、決められなかったもの。'] : !waiting && now?.class !== proposed ? [`AI の案は、${CLASSES[proposed]}。`] : []),
      ];
      return { ...item, on, left, notes, shown: live === null ? now === null || choiceOf(now.class).shown : on !== undefined, shownAs, order: waiting ? 0 : 1 };
    });
    const known = new Set(items.map(({ id }) => id));
    const others = [...(live?.kinds.values() ?? [])].filter(({ id }) => !known.has(id)).map((on) => ({ id: on.id, name: on.name, on, fixed: true, left: leftOf(on), notes: on.elite ? [] : ['まだ調べていない種類。出したままです。'], order: on.elite ? 3 : 2 }));
    return [...items, ...others].sort((a, b) => a.order - b.order || rankOf(a) - rankOf(b) || Number(a.id) - Number(b.id));
  }

  const GROUPS = ['今回、決めるもの', '前に決めたもの', 'まだ調べていないもの', '公式が、精鋭としているもの'];
  const CELL = { padding: '6px 10px', borderBottom: '1px solid #ccc', textAlign: 'left', verticalAlign: 'middle' };
  const BUTTON = { font: 'inherit', padding: '8px 16px', margin: '0 8px 0 0', color: '#111', background: '#eee', border: '1px solid #666', borderRadius: '4px', cursor: 'pointer' };

  /** 見比べる表を開く。`told`：前の回の結び（上に出す）。 */
  async function open(told = '') {
    const answer = await call('GET', LOOK);
    if (answer.status !== 200 || answer.body === null) return console.error(`一覧を、読めませんでした（${nameOf(answer)}）。${AGAIN}`);
    const seen = answer.body;
    console.log('地図のデータを、読んでいます。');
    const store = await readStore();
    if (here.signal.aborted) return;
    const rows = rowsOf(seen, store);
    const mine = rows.filter((row) => !row.fixed);

    const dialog = make('dialog', { width: '960px', maxWidth: '94vw', maxHeight: '90vh', padding: '0', color: '#111', background: '#fff', border: '1px solid #333', font: '14px/1.5 sans-serif' });
    const state = make('p', { margin: '8px 0', fontWeight: 'bold' }, told);
    const total = make('p', { margin: '8px 0' });
    const button = (label, work) => {
      const made = make('button', BUTTON, label);
      made.type = 'button';
      made.addEventListener('click', () => void Promise.resolve(work()).catch(failed));
      return made;
    };

    const selects = new Map();
    const afters = new Map();
    const chosen = (id) => choiceOf(selects.get(id).value === '' ? null : selects.get(id).value);
    /** 選んだとおりに、右の様子と、合わせた数を、書き直す。 */
    const refresh = () => {
      let [gone, goneMarks, back] = [0, 0, 0];
      for (const row of mine) {
        const shown = row.shownAs(chosen(row.id).class);
        const [leaves, returns] = [row.shown && !shown, !row.shown && shown];
        if (leaves) [gone, goneMarks] = [gone + 1, goneMarks + (row.on?.marks ?? 0)];
        if (returns) back++;
        const { line, mark } = afters.get(row.id);
        mark.textContent = leaves ? '外れる' : returns ? 'また出る' : '';
        Object.assign(line.style, { background: leaves ? '#fde2e2' : returns ? '#e2f3e4' : '' });
      }
      const all = typeof store === 'string' ? null : [...store.kinds.values()];
      const marks = all?.reduce((sum, kind) => sum + kind.marks, 0);
      total.textContent = `${all === null ? `外れる種類 ${gone}` : `出ている種類 ${all.length} → ${all.length - gone}、印 ${marks} → ${marks - goneMarks}（外れる種類 ${gone}）`}${back > 0 ? `。ほかに、また出る種類 ${back}` : ''}`;
    };
    /** 右の選びを、全部入れ直す。 */
    const fill = (classOf) => {
      for (const row of mine) selects.get(row.id).value = classOf(row) ?? '';
      refresh();
    };

    const body = make('tbody');
    for (const [order, title] of GROUPS.entries()) {
      const group = rows.filter((row) => row.order === order);
      if (group.length === 0) continue;
      const heading = make('th', { ...CELL, background: '#eee' }, `${title}（${group.length}）`);
      heading.colSpan = 5;
      body.append(make('tr', {}, heading));
      for (const row of group) {
        const picture = make('td', { ...CELL, width: '48px' }, row.on?.picture ? '' : '絵なし');
        if (row.on?.picture) store.draw(row.on.picture).then((canvas) => picture.append(canvas), () => picture.append('絵が、取れません'));
        const name = make('td', CELL, make('div', { fontWeight: 'bold' }, row.name === '' ? '（公式の名前なし）' : row.name), make('div', { color: '#444' }, `番号 ${row.id}${row.on === undefined ? '' : `・印 ${row.on.marks}`}`), ...row.notes.map((note) => make('div', { color: '#8a3b00' }, note)));
        const after = make('td', CELL);
        const mark = make('td', { ...CELL, fontWeight: 'bold', whiteSpace: 'nowrap' });
        const line = make('tr', {}, picture, name, make('td', CELL, row.left), after, mark);
        if (row.fixed) after.append('そのまま');
        else {
          const select = make('select', { font: 'inherit', padding: '4px' }, ...CHOICES.map((choice) => Object.assign(make('option', {}, choice.label), { value: choice.class ?? '' })));
          select.setAttribute('aria-label', `${row.name === '' ? `番号 ${row.id}` : row.name} を、どう分けるか`);
          select.addEventListener('change', refresh);
          selects.set(row.id, select);
          afters.set(row.id, { line, mark });
          after.append(select);
        }
        body.append(line);
      }
    }
    const top = make('tr', {}, ...['絵', '公式の名前', '左：今の地図', '右：承認したあと', '変わるもの'].map((title) => make('th', CELL, title)));

    const approve = button('承認する', async () => {
      for (const one of buttons) one.disabled = true;
      state.textContent = '送っています。';
      const classes = Object.fromEntries(mine.map(({ id }) => [id, chosen(id).class]));
      const sent = await call('POST', LOOK, { stamp: seen.stamp, classes }).catch((error) => (error instanceof Error ? error : new Error('エラー')));
      if (here.signal.aborted) return;
      let result;
      if (sent instanceof Error) result = '答えが、返りませんでした。済んでいることが、あります。下が、今の様子です。';
      else if (sent.status === 200 && sent.body?.decided === true) result = '承認しました。地図に出るのは、次に、地図のデータを作る道具が走ったときです（急ぐときは、AI に、手で走らせるように頼みます）。';
      else if (sent.status === 200) result = '変わりませんでした（見たあとに、案が変わったか、もう決めてあります）。下が、今の様子です。もう1度、見比べてください。';
      else {
        const name = nameOf(sent);
        state.textContent = name === 'signed-out' || name === 'passkey-needed' ? `承認できませんでした。ログインか、管理の確かめが、切れています（${name}）。閉じて、${AGAIN}` : `承認できませんでした（${name}）。${sent.status === 400 ? 'この文が、今のサイトと、合っていないようです。AI に伝えます。' : 'もう1度、押して、よいです。'}`;
        console.error(state.textContent);
        for (const one of buttons) one.disabled = false;
        return;
      }
      console.log(result);
      dialog.close();
      await open(result);
    });
    // 開いてすぐの Enter で、承認にならないように、はじめは、閉じるボタンを選んでおく。
    const close = button('閉じる', () => dialog.close());
    close.autofocus = true;
    const buttons = [approve, button('AI の案のとおりに、選び直す', () => fill((row) => row.proposed)), ...(seen.before === null ? [] : [button('前の決め方に、選び直す', () => fill((row) => seen.before[row.id]))]), close];
    const facts = [
      seen.at === null ? 'まだ、1度も、決めていません。' : `さいごに決めたのは、${when(seen.at)}。`,
      `今回、決めるもの：${seen.waitingTotal}。`,
      ...(typeof store === 'string' ? [`${store}。絵と、印の数は、出ません。名前で、見比べます。`] : store.used === null ? ['地図のデータを作る道具の記録が、読めませんでした。公式の区分と、さいごに決めたものが、もう地図に出ているかは、分かりません。'] : seen.at !== null && store.used.at !== seen.at ? ['さいごに決めたものは、まだ、地図に出ていません（左は、その前の様子）。'] : []),
    ];
    const head = make('div', { position: 'sticky', top: '0', zIndex: '1', padding: '12px 16px', background: '#fff', borderBottom: '2px solid #333' }, make('h2', { margin: '0', fontSize: '18px' }, '地図に出す敵の種類の、分け'), make('p', { margin: '8px 0' }, facts.join('')), total, state, ...buttons);
    dialog.append(head, make('table', { width: '100%', borderCollapse: 'collapse' }, make('thead', {}, top), body));
    dialog.addEventListener('close', () => dialog.remove());
    here.signal.addEventListener('abort', () => dialog.remove());
    fill((row) => (row.waiting ? row.proposed : row.now?.class));
    document.body.append(dialog);
    dialog.showModal();
    console.log('ページの上に、表を開きました。閉じたあと、また開くときは、もう1度、貼ります。');
  }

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

  /** ページを押したあと：端末に、答えを作らせて、確かめを終わらせ、表を開く。 */
  async function finish(options) {
    const credential = await navigator.credentials.get({ ...options, signal: here.signal }).catch((error) => (error instanceof Error ? error : new Error('エラー')));
    // 待っているあいだに、貼り直されたら、黙ってやめる。
    if (here.signal.aborted) return;
    if (credential === null || credential instanceof Error) return console.error(`端末が、答えを作りませんでした${credential === null ? '' : `：${credential.message}`}。${AGAIN}`);
    const { clientDataJSON, authenticatorData, signature } = credential.response;
    const verified = await call('POST', '/api/admin/passkey/verify', { id: text(credential.rawId), clientDataJSON: text(clientDataJSON), authenticatorData: text(authenticatorData), signature: text(signature) });
    if (verified.status !== 200) return console.error(`管理の確かめが、通りませんでした（${nameOf(verified)}）。${AGAIN}`);
    await open();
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
