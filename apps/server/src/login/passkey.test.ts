import { beforeAll, describe, expect, test } from 'vitest';
import { derSignatureOf, type FakeAuthenticator, fakeAuthenticator } from './fake-authenticator.ts';
import { type Assertion, bytesOf, rawSignatureOf, verifyAssertion } from './passkey.ts';
import { base64url } from './session.ts';

// パスキーの確かめ（DK-0072）。認証器は、作り物（login/fake-authenticator.ts。実行環境の WebCrypto で、本物の署名を作る）。

const TO = { challenge: base64url(new Uint8Array(32).fill(7)), origin: 'https://app.example', rpId: 'app.example' };

describe('URL に使える base64 を、読む（bytesOf）', () => {
  test('書いたものを、読み戻せる（長さが、0〜40 バイト）', () => {
    for (let length = 0; length <= 40; length++) {
      const bytes = new Uint8Array(length).map((_, i) => (i * 37 + length) & 0xff);
      expect(bytesOf(base64url(bytes)), String(length)).toStrictEqual(bytes);
    }
    expect(bytesOf('-_-_')).toStrictEqual(new Uint8Array([0xfb, 0xff, 0xbf]));
  });

  test('決めた字のほか・`=` の付いたもの・ありえない長さは、読まない', () => {
    for (const text of ['+/+/', 'AAA=', 'AA==', 'A', 'AAAAA', 'AA A', 'AA\nA', 'あ', 'AA.A']) expect(bytesOf(text), JSON.stringify(text)).toBeNull();
  });

  test('最後の字の、使わない余りのビットは、見ない（そこだけ違う字は、同じバイトに読む）', () => {
    expect(bytesOf('AA')).toStrictEqual(new Uint8Array([0]));
    for (const text of ['AB', 'AP']) expect(bytesOf(text), text).toStrictEqual(new Uint8Array([0]));
    expect(bytesOf('AAA')).toStrictEqual(new Uint8Array([0, 0]));
    for (const text of ['AAB', 'AAD']) expect(bytesOf(text), text).toStrictEqual(new Uint8Array([0, 0]));
    // 使うビットが違えば、違うバイト。
    expect(bytesOf('AQ')).toStrictEqual(new Uint8Array([1]));
  });
});

describe('ECDSA の署名を、DER から、並べた形にする（rawSignatureOf）', () => {
  const raw = (r: number[], s: number[]) => {
    const out = new Uint8Array(64);
    out.set(r, 32 - r.length);
    out.set(s, 64 - s.length);
    return out;
  };

  test('作り物が書いた DER を、読み戻せる（頭のビットが立った数・頭が 0 の数・短い数）', () => {
    const cases = [raw(Array(32).fill(0x7f), Array(32).fill(0x01)), raw(Array(32).fill(0xff), Array(32).fill(0x80)), raw([0x00, 0x00, 0x05], [0x01]), raw([0x80], [0x00, 0xff, 0x00])];
    for (const [at, one] of cases.entries()) expect(rawSignatureOf(derSignatureOf(one)), String(at)).toStrictEqual(one);
    // 頭のビットが立った数は、DER では、0 を1つ足して、33 バイト。
    expect(derSignatureOf(raw(Array(32).fill(0xff), Array(32).fill(0x80)))).toHaveLength(72);
  });

  test('形の違うものは、読まない', () => {
    const good = [...derSignatureOf(raw(Array(32).fill(0x11), Array(32).fill(0x22)))];
    expect(rawSignatureOf(new Uint8Array(good))).not.toBeNull();
    const bad: readonly [string, number[]][] = [
      ['空', []],
      ['並べた形（DER でない）', Array(64).fill(0x11)],
      ['入れ物の印が違う', [0x31, ...good.slice(1)]],
      ['入れ物の長さが、短い', [0x30, (good[1] ?? 0) - 1, ...good.slice(2)]],
      ['入れ物の長さが、長い', [0x30, (good[1] ?? 0) + 1, ...good.slice(2)]],
      ['後ろに、余りがある', [...good, 0x00]],
      ['後ろに、余りがある（長さも、合わせた）', [0x30, (good[1] ?? 0) + 1, ...good.slice(2), 0x00]],
      ['数の印が違う', [0x30, good[1] ?? 0, 0x03, ...good.slice(3)]],
      ['数が、1つだけ', [0x30, 0x22, 0x02, 0x20, ...Array(32).fill(0x11)]],
      ['数の長さが、0', [0x30, 0x06, 0x02, 0x00, 0x02, 0x02, 0x11, 0x11]],
      ['負の数', [0x30, 0x06, 0x02, 0x01, 0x80, 0x02, 0x01, 0x01]],
      ['数の長さが、入れ物を越える', [0x30, 0x06, 0x02, 0x01, 0x01, 0x02, 0x09, 0x01]],
      ['32 バイトに収まらない数', [0x30, 0x26, 0x02, 0x21, 0x01, ...Array(32).fill(0x11), 0x02, 0x01, 0x01]],
    ];
    for (const [name, bytes] of bad) expect(rawSignatureOf(new Uint8Array(bytes)), name).toBeNull();
  });

  test('数の頭の、余分な 0 は、受ける（いちばん短い書き方かは、見ない）。全体が 72 バイトを越えるものは、読まない', () => {
    // r = 5、s = 1 を、余分な 0 を付けて書いたもの。
    expect(rawSignatureOf(new Uint8Array([0x30, 0x08, 0x02, 0x03, 0x00, 0x00, 0x05, 0x02, 0x01, 0x01]))).toStrictEqual(raw([0x05], [0x01]));
    const high = Array(32).fill(0xff);
    const low = Array(32).fill(0x7f);
    // 72 バイト：どちらの数も、頭に 0 が1つ（片方は、要る 0。片方は、余分な 0）。
    const fits = [0x30, 70, 0x02, 33, 0x00, ...high, 0x02, 33, 0x00, ...low];
    expect(fits).toHaveLength(72);
    expect(rawSignatureOf(new Uint8Array(fits))).toStrictEqual(raw(high, low));
    // 73 バイト：余分な 0 を、もう1つ。ほかの形は、合っている。
    const over = [0x30, 71, 0x02, 34, 0x00, 0x00, ...high, 0x02, 33, 0x00, ...low];
    expect(over).toHaveLength(73);
    expect(rawSignatureOf(new Uint8Array(over))).toBeNull();
    // もっと長いもの（長さを、1 バイトで書ける端まで）。
    const long = [0x30, 127, 0x02, 90, ...Array(58).fill(0x00), ...low, 0x02, 33, 0x00, ...low];
    expect(long).toHaveLength(129);
    expect(rawSignatureOf(new Uint8Array(long))).toBeNull();
  });
});

describe('認証器の答えを、確かめる（verifyAssertion）', () => {
  const made: { es: FakeAuthenticator; rs: FakeAuthenticator; other: FakeAuthenticator } = {} as never;

  beforeAll(async () => {
    made.es = await fakeAuthenticator('es256');
    made.rs = await fakeAuthenticator('rs256');
    made.other = await fakeAuthenticator('es256');
  });

  const both = () => [made.es, made.rs] as const;

  test('設定にあるパスキーで作った、この挑戦の値への答えは、合う（ES256・RS256。設定に、いくつあっても）', async () => {
    for (const one of both()) {
      const answer = await one.answer(TO);
      expect(await verifyAssertion([one.passkey], answer, TO), one.passkey.alg).toBe(true);
      expect(await verifyAssertion([made.other.passkey, made.es.passkey, made.rs.passkey], answer, TO), one.passkey.alg).toBe(true);
    }
  });

  test('ES256 の署名は、作るたびに違う。どれも、合う（数の長さが、いろいろになる）', async () => {
    const lengths = new Set<number>();
    for (let i = 0; i < 24; i++) {
      const answer = await made.es.answer(TO);
      lengths.add(bytesOf(answer.signature)?.length ?? 0);
      expect(await verifyAssertion([made.es.passkey], answer, TO), String(i)).toBe(true);
    }
    expect(Math.max(...lengths)).toBeLessThanOrEqual(72);
  });

  test('答えの覚えに、知らない欄があっても・認証器のデータが長くても（拡張）・署名の回数が何でも・控えられる鍵でも（控えてあっても・なくても）、合う', async () => {
    for (const one of both()) {
      const name = one.passkey.alg;
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { told: { other: 'x', tokenBinding: { status: 'supported' } } }), TO), name).toBe(true);
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { extra: new Uint8Array([0xa0, 1, 2, 3]), flags: 0x85 }), TO), name).toBe(true);
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { counter: 0xffff_ffff }), TO), name).toBe(true);
      for (const flags of [0x0d, 0x1d]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { flags }), TO), `${name} ${flags}`).toBe(true);
      // `crossOrigin` を書かない認証器も、ある。
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { rawTold: JSON.stringify({ type: 'webauthn.get', challenge: TO.challenge, origin: TO.origin }) }), TO), name).toBe(true);
    }
  });

  test('求めたものと違う答えは、合わない：挑戦の値・出どころ・対象・答えの種類・ほかの出どころの枠の中', async () => {
    for (const one of both()) {
      const answer = await one.answer(TO);
      const name = one.passkey.alg;
      // サーバーが求めるものの側を、変える（答えは、正しく署名されている）。
      expect(await verifyAssertion([one.passkey], answer, { ...TO, challenge: base64url(new Uint8Array(32).fill(8)) }), name).toBe(false);
      expect(await verifyAssertion([one.passkey], answer, { ...TO, challenge: '' }), name).toBe(false);
      expect(await verifyAssertion([one.passkey], answer, { ...TO, origin: 'https://evil.example' }), name).toBe(false);
      expect(await verifyAssertion([one.passkey], answer, { ...TO, origin: 'http://app.example' }), name).toBe(false);
      expect(await verifyAssertion([one.passkey], answer, { ...TO, origin: 'https://app.example:8443' }), name).toBe(false);
      expect(await verifyAssertion([one.passkey], answer, { ...TO, rpId: 'example' }), name).toBe(false);
      expect(await verifyAssertion([one.passkey], answer, { ...TO, rpId: 'other.example' }), name).toBe(false);
      // 答えの側を、変える（どれも、認証器が、正しく署名している）。
      const twists = [
        { told: { type: 'webauthn.create' } },
        { told: { type: undefined } },
        { told: { challenge: `${TO.challenge}A` } },
        { told: { challenge: [TO.challenge] } },
        { told: { origin: 'https://app.example.evil.example' } },
        { told: { origin: 'https://APP.example' } },
        { told: { crossOrigin: true } },
        { told: { crossOrigin: 'false' } },
        { told: { crossOrigin: null } },
        { rpId: 'neighbor.example' },
      ];
      for (const twist of twists) expect(await verifyAssertion([one.passkey], await one.answer(TO, twist), TO), `${name} ${JSON.stringify(twist)}`).toBe(false);
    }
  });

  test('上の枠の出どころ（topOrigin）を言う答えは、合わない（値が、何でも。ほかの欄が合っていて、正しく署名されていても）', async () => {
    for (const one of both()) {
      for (const topOrigin of ['https://top.example', TO.origin, '', null, false]) {
        expect(await verifyAssertion([one.passkey], await one.answer(TO, { told: { topOrigin } }), TO), `${one.passkey.alg} ${JSON.stringify(topOrigin)}`).toBe(false);
        expect(await verifyAssertion([one.passkey], await one.answer(TO, { told: { crossOrigin: true, topOrigin } }), TO), `${one.passkey.alg} ${JSON.stringify(topOrigin)}`).toBe(false);
      }
    }
  });

  test('本人がそこにいた印（UP）と、本人を確かめた印（UV）の、どちらかが無い答えは、合わない', async () => {
    for (const one of both()) {
      for (const flags of [0x00, 0x01, 0x04, 0x18, 0xfa, 0xfb, 0xfe]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { flags }), TO), `${one.passkey.alg} ${flags}`).toBe(false);
      for (const flags of [0x05, 0x07, 0xff]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { flags }), TO), `${one.passkey.alg} ${flags}`).toBe(true);
    }
  });

  test('控えられない鍵（BE が無い）なのに、控えてある（BS がある）、と言う答えは、合わない', async () => {
    for (const one of both()) {
      for (const flags of [0x15, 0x17, 0x95, 0xf7]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { flags }), TO), `${one.passkey.alg} ${flags}`).toBe(false);
      // 確かめの前提：ほかの組み合わせ（どちらも無い・控えられるだけ・控えてある）は、合う。
      for (const flags of [0x05, 0x0d, 0x1d]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { flags }), TO), `${one.passkey.alg} ${flags}`).toBe(true);
    }
  });

  test('答えの覚えが、JSON の入れ物でなければ、合わない（正しく署名されていても）', async () => {
    for (const rawTold of ['', 'null', '[]', '"webauthn.get"', '{', `[{"type":"webauthn.get","challenge":"${TO.challenge}","origin":"${TO.origin}"}]`, '\u00ff'.repeat(3)]) {
      expect(await verifyAssertion([made.es.passkey], await made.es.answer(TO, { rawTold }), TO), JSON.stringify(rawTold)).toBe(false);
    }
    // UTF-8 として読めないバイト。
    const answer = await made.es.answer(TO);
    expect(await verifyAssertion([made.es.passkey], { ...answer, clientDataJSON: base64url(new Uint8Array([0x7b, 0xff, 0x7d])) }, TO)).toBe(false);
  });

  test('答えの覚えに、UTF-8 として読めないバイトがあれば、合わない（ほかの欄が合っていて、正しく署名されていても）', async () => {
    const encoder = new TextEncoder();
    const head = encoder.encode(`{"type":"webauthn.get","challenge":"${TO.challenge}","origin":"${TO.origin}","crossOrigin":false,"other":"`);
    const tail = encoder.encode('"}');
    for (const one of both()) {
      // 確かめの前提：読める字なら、合う。
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { rawTold: new Uint8Array([...head, 0x41, ...tail]) }), TO), one.passkey.alg).toBe(true);
      for (const bad of [[0xff], [0xc3], [0xed, 0xa0, 0x80]]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { rawTold: new Uint8Array([...head, ...bad, ...tail]) }), TO), `${one.passkey.alg} ${bad.join()}`).toBe(false);
    }
  });

  test('答えの覚えの頭に、BOM があっても、合う（落として読む）', async () => {
    const told = new TextEncoder().encode(JSON.stringify({ type: 'webauthn.get', challenge: TO.challenge, origin: TO.origin, crossOrigin: false }));
    for (const one of both()) {
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { rawTold: new Uint8Array([0xef, 0xbb, 0xbf, ...told]) }), TO), one.passkey.alg).toBe(true);
      // BOM のあとが、合わなければ、合わない。
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { rawTold: new Uint8Array([0xef, 0xbb, 0xbf, ...told.subarray(1)]) }), TO), one.passkey.alg).toBe(false);
    }
  });

  test('署名のあとで、1ビットでも変えた答えは、合わない（答えの覚え・認証器のデータ・署名の、どのバイトでも）', async () => {
    for (const one of both()) {
      const answer = await one.answer(TO, { extra: new Uint8Array([1, 2, 3]) });
      expect(await verifyAssertion([one.passkey], answer, TO)).toBe(true);
      let tried = 0;
      for (const field of ['clientDataJSON', 'authenticatorData', 'signature'] as const) {
        const bytes = bytesOf(answer[field]);
        if (bytes === null) throw new Error(field);
        // 全部のバイトは、時間がかかるので、等間隔に、16 か所まで。認証器のデータは、全部のバイト。
        const step = field === 'authenticatorData' ? 1 : Math.max(1, Math.floor(bytes.length / 16));
        for (let at = 0; at < bytes.length; at += step) {
          const changed = bytes.slice();
          changed[at] = (changed[at] ?? 0) ^ 0x01;
          // 答えの覚えの中の、意味の変わらない所（空白など）は、無い（作り物は、詰めて書く）。印のバイトは、控えの印を変えても、署名が合わなくなる。
          expect(await verifyAssertion([one.passkey], { ...answer, [field]: base64url(changed) }, TO), `${one.passkey.alg} ${field} ${at}`).toBe(false);
          tried++;
        }
      }
      expect(tried).toBeGreaterThan(60);
    }
  });

  test('長さを変えた答えは、合わない（認証器のデータが、短い・後ろに足した。署名が、空・後ろに足した）', async () => {
    for (const one of both()) {
      const answer = await one.answer(TO);
      const authData = bytesOf(answer.authenticatorData) ?? new Uint8Array(0);
      const signature = bytesOf(answer.signature) ?? new Uint8Array(0);
      const changes: readonly Partial<Assertion>[] = [
        { authenticatorData: '' },
        { authenticatorData: base64url(authData.subarray(0, 36)) },
        { authenticatorData: base64url(authData.subarray(0, 33)) },
        { authenticatorData: base64url(new Uint8Array([...authData, 0])) },
        { signature: '' },
        { signature: base64url(new Uint8Array([...signature, 0])) },
        { signature: base64url(signature.subarray(0, signature.length - 1)) },
        { clientDataJSON: '' },
      ];
      for (const change of changes) expect(await verifyAssertion([one.passkey], { ...answer, ...change }, TO), `${one.passkey.alg} ${Object.keys(change).join()}`).toBe(false);
    }
  });

  test('認証器のデータが、決めた長さ（対象・印・署名の回数の 37 バイト）より短ければ、合わない（切ったものに、正しく署名されていても）', async () => {
    for (const one of both()) {
      expect(await verifyAssertion([one.passkey], await one.answer(TO, { cut: 37 }), TO), one.passkey.alg).toBe(true);
      for (const cut of [36, 34, 33]) expect(await verifyAssertion([one.passkey], await one.answer(TO, { cut }), TO), `${one.passkey.alg} ${cut}`).toBe(false);
    }
  });

  test('ES256 の署名が、DER でなければ（並べた形のまま）、合わない', async () => {
    expect(await verifyAssertion([made.es.passkey], await made.es.answer(TO, { rawSignature: true }), TO)).toBe(false);
  });

  test('ES256 の署名は、書き方を、1つに決めていない：s を、位数から引いた値でも・数の頭に、余分な 0 があっても・base64 の余りのビットが違っても、合う', async () => {
    // P-256 の位数。
    const ORDER = 0xffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551n;
    const numberOf = (bytes: Uint8Array) => BigInt(`0x${[...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`);
    const bytes32 = (value: bigint) => Uint8Array.from((value.toString(16).padStart(64, '0').match(/../g) ?? []).map((pair) => Number.parseInt(pair, 16)));
    for (let i = 0; i < 4; i++) {
      // 並べた形（r と s）で受けて、ここで、DER にする。
      const answer = await made.es.answer(TO, { rawSignature: true });
      const raw = bytesOf(answer.signature);
      if (raw === null) throw new Error('signature');
      const der = derSignatureOf(raw);
      expect(await verifyAssertion([made.es.passkey], { ...answer, signature: base64url(der) }, TO), `${i} そのまま`).toBe(true);
      // s を、位数から引いた値（同じ署名の、もう1つの値。認証器は、どちらも作る）。
      const flipped = new Uint8Array([...raw.subarray(0, 32), ...bytes32(ORDER - numberOf(raw.subarray(32)))]);
      expect(flipped).not.toStrictEqual(raw);
      expect(await verifyAssertion([made.es.passkey], { ...answer, signature: base64url(derSignatureOf(flipped)) }, TO), `${i} 位数から引いた s`).toBe(true);
      // r の頭に、余分な 0 を1つ（全体が 72 バイトに収まるときだけ、読む）。
      const rLength = der[3] ?? 0;
      const padded = new Uint8Array([0x30, der.length - 1, 0x02, rLength + 1, 0x00, ...der.subarray(4)]);
      expect(await verifyAssertion([made.es.passkey], { ...answer, signature: base64url(padded) }, TO), `${i} 余分な 0（${padded.length} バイト）`).toBe(padded.length <= 72);
    }
    // base64 の、最後の字の、使わない余りのビット（認証器のデータは 37 バイトなので、最後の字に、余りが 4 ビットある）。
    const answer = await made.es.answer(TO);
    const last = answer.authenticatorData.at(-1) ?? '';
    const other = { A: 'B', Q: 'R', g: 'h', w: 'x' }[last];
    if (other === undefined) throw new Error(`unexpected last character: ${last}`);
    expect(await verifyAssertion([made.es.passkey], { ...answer, authenticatorData: `${answer.authenticatorData.slice(0, -1)}${other}` }, TO)).toBe(true);
    // 資格情報の番号は、文字のまま比べる：同じバイトに読める、別の字（番号は 32 バイトなので、最後の字に、余りが 2 ビットある）では、合わない。
    const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
    const otherId = `${answer.id.slice(0, -1)}${LETTERS[LETTERS.indexOf(answer.id.at(-1) ?? '') + 1] ?? ''}`;
    expect(otherId).not.toBe(answer.id);
    expect(bytesOf(otherId)).toStrictEqual(bytesOf(answer.id));
    expect(await verifyAssertion([made.es.passkey], { ...answer, id: otherId }, TO)).toBe(false);
  });

  test('設定に無いパスキー・番号だけ同じで、鍵の違うパスキーの答えは、合わない', async () => {
    const answer = await made.other.answer(TO);
    expect(await verifyAssertion([made.other.passkey], answer, TO)).toBe(true);
    expect(await verifyAssertion([], answer, TO)).toBe(false);
    expect(await verifyAssertion([made.es.passkey, made.rs.passkey], answer, TO)).toBe(false);
    // 番号を、設定にあるものに、書き換える（署名は、別の鍵）。
    expect(await verifyAssertion([made.es.passkey], { ...answer, id: made.es.passkey.id }, TO)).toBe(false);
    // 設定の側の、番号だけが同じ（鍵は、別のもの）。
    expect(await verifyAssertion([{ ...made.es.passkey, id: made.other.passkey.id }], answer, TO)).toBe(false);
    expect(await verifyAssertion([{ ...made.rs.passkey, id: made.other.passkey.id }], answer, TO)).toBe(false);
    // 番号の、前後・大文字と小文字が違えば、設定に無い。
    for (const id of [`${made.other.passkey.id}A`, made.other.passkey.id.slice(1), made.other.passkey.id.toLowerCase() === made.other.passkey.id ? made.other.passkey.id.toUpperCase() : made.other.passkey.id.toLowerCase(), '']) {
      expect(await verifyAssertion([made.other.passkey], { ...answer, id }, TO), id).toBe(false);
    }
  });

  test('設定の公開鍵が、取り込めなければ、合わない（形が違う・鍵の種類が、書いた種類と違う・短い RSA の鍵）。投げない', async () => {
    const es = await made.es.answer(TO);
    const rs = await made.rs.answer(TO);
    expect(await verifyAssertion([{ ...made.es.passkey, publicKey: 'AAAA' }], es, TO)).toBe(false);
    expect(await verifyAssertion([{ ...made.es.passkey, publicKey: '***' }], es, TO)).toBe(false);
    expect(await verifyAssertion([{ ...made.es.passkey, alg: 'rs256' }], es, TO)).toBe(false);
    expect(await verifyAssertion([{ ...made.rs.passkey, alg: 'es256' }], rs, TO)).toBe(false);
    const short = await fakeAuthenticator('rs256', { bits: 1024 });
    expect(await verifyAssertion([short.passkey], await short.answer(TO), TO)).toBe(false);
  });

  test('読めない字の入った答えは、合わない。投げない', async () => {
    const answer = await made.es.answer(TO);
    for (const field of ['clientDataJSON', 'authenticatorData', 'signature'] as const) {
      for (const text of ['***', `${answer[field]}=`, `${answer[field]}+`, 'A']) expect(await verifyAssertion([made.es.passkey], { ...answer, [field]: text }, TO), `${field} ${text.slice(-4)}`).toBe(false);
    }
  });
});
