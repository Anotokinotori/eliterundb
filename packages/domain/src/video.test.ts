import { describe, expect, it } from 'vitest';
import { videoPositionMs, youtubeIdOf, youtubeRefSchema, youtubeUrl } from './video.ts';

const ID = 'dQw4w9WgXcQ';

describe('YouTube の動画の番号', () => {
  it('動画の URL から、番号を読む', () => {
    for (const url of [
      `https://www.youtube.com/watch?v=${ID}`,
      `https://youtube.com/watch?v=${ID}`,
      `http://m.youtube.com/watch?v=${ID}&t=60s`,
      `https://music.youtube.com/watch?v=${ID}`,
      `https://www.youtube.com/watch?feature=share&v=${ID}#t=10`,
      `https://www.youtube.com/watch?list=PL123&v=${ID}&index=2`,
      `https://youtu.be/${ID}`,
      `https://youtu.be/${ID}?si=abc_DEF-123&t=5`,
      `https://www.youtube.com/shorts/${ID}`,
      `https://www.youtube.com/live/${ID}?feature=share`,
      `https://www.youtube.com/live/${ID}/`,
      `https://youtu.be/${ID}/`,
      `HTTPS://WWW.YouTube.com/watch?v=${ID}`,
      `https://www.youtube.com/watch?vv=x&v=${ID}&V=y&v2=z`,
      `https://www.youtube.com/watch?v=${ID}&pp=ygUJ%3D%3D`,
      `  https://youtu.be/${ID}\n`,
      ID,
    ]) {
      expect(youtubeIdOf(url), url).toBe(ID);
    }
  });

  it('YouTube の動画の URL でないものは、読まない', () => {
    for (const text of [
      '',
      'youtube',
      `https://www.youtube.com/watch?vv=${ID}`,
      `https://www.youtube.com/watch?av=${ID}`,
      `https://www.youtube.com/watch?v=${ID}x`,
      `https://www.youtube.com/watch?v=${ID.slice(1)}`,
      `https://www.youtube.com/watch?v=${ID.slice(0, 9)}!Q`,
      `https://youtu.be/${ID.slice(0, 9)}!Q`,
      `https://www.youtube.com/watch#v=${ID}`,
      `https://www.youtube.com/playlist?list=${ID}`,
      `https://www.youtube.com/channel/${ID}`,
      `https://www.youtube.com.example.com/watch?v=${ID}`,
      `https://example.com/www.youtube.com/watch?v=${ID}`,
      `https://example.com/?u=https://www.youtube.com/watch?v=${ID}`,
      `https://www.youtube.com@example.com/watch?v=${ID}`,
      `https://evilyoutube.com/watch?v=${ID}`,
      `https://youtu.be.example.com/${ID}`,
      `https://xyoutu.be/${ID}`,
      `https://youtu.be/${ID}/extra`,
      `javascript:alert(1)//youtu.be/${ID}`,
      `ftp://youtu.be/${ID}`,
      `//youtu.be/${ID}`,
      `https://youtu.be/${ID} https://example.com`,
      `https://example.com/https://youtu.be/${ID}`,
      `https://example.com/?u=https://www.youtube.com/shorts/${ID}`,
      `x${ID}`,
      ID.slice(1),
      `${ID.slice(1)}.`,
      `https://www.youtube.com/watch?v=${ID}&x=a b`,
      // 前に、字がある。
      `xhttps://youtu.be/${ID}`,
      `see https://youtu.be/${ID}`,
      `view-source:https://www.youtube.com/watch?v=${ID}`,
      `https://www.youtube.com/watch`,
      `https://www.youtube.com/watch?v`,
      `https://www.youtube.com/watch/?v=${ID}`,
      `https://www.youtube.com/watchx?v=${ID}`,
      // 番号の後ろに、字が続く。
      `https://www.youtube.com/shorts/${ID}x`,
      `https://www.youtube.com/live/${ID}x`,
      `https://youtu.be/${ID}x`,
      `https://www.youtube.com/shorts/${ID}/x`,
      // 場所が、一覧と、ちょうど同じでない。
      `https://evil.example#.youtube.com/shorts/${ID}`,
      `https://evil.example?.youtube.com/watch?v=${ID}`,
      `https://sub.youtube.com/shorts/${ID}`,
      `https://music.youtube.com/shorts/${ID}`,
      `https://www.youtube.com:443/watch?v=${ID}`,
      `https://www.youtube.com\\@example.com/shorts/${ID}`,
      `https://youtu-be/${ID}`,
      `https://youtuxbe/${ID}`,
      `https://youtu.be/watch?v=${ID}`,
      `https://youtu.be:80/${ID}`,
      // 埋め込みの形は、読まない（番号の所に、動画でないものを指す言葉が入る）。
      `https://www.youtube.com/embed/${ID}`,
      'https://www.youtube.com/embed/videoseries?list=PL1234567890',
      'https://www.youtube.com/embed/live_stream?channel=UC1234567890',
    ]) {
      expect(youtubeIdOf(text), text).toBeNull();
    }
  });

  it('開く動画が、1つに決まらない URL は、読まない', () => {
    const OTHER = 'AAAAAAAAAAA';
    for (const text of [
      // `v` が2つ。
      `https://www.youtube.com/watch?v=${OTHER}&feature=share&v=${ID}`,
      `https://www.youtube.com/watch?v=${ID}&v=${ID}`,
      `https://www.youtube.com/watch?v=&v=${ID}`,
      `https://www.youtube.com/watch?v&v=${ID}`,
      // 名前を書き換えた `v`。
      `https://www.youtube.com/watch?%76=${OTHER}&v=${ID}`,
      `https://www.youtube.com/watch?v=${ID}&%76=${OTHER}`,
      `https://youtu.be/${ID}?%76=${OTHER}`,
      // 道で決まる形に、`v` が付いている。
      `https://youtu.be/${ID}?v=${OTHER}`,
      `https://www.youtube.com/shorts/${ID}?v=${OTHER}`,
      `https://www.youtube.com/live/${ID}?feature=share&v=${OTHER}`,
      // ほかの道へ行く形。
      `https://www.youtube.com/shorts/${OTHER}/../../watch?v=${ID}`,
      `https://www.youtube.com/shorts/../watch?v=${ID}`,
      `https://www.youtube.com/./watch?v=${ID}`,
      `https://www.youtube.com/%2e%2e/watch?v=${ID}`,
      `https://www.youtube.com/shorts/${OTHER}/..%2f..%2fwatch?v=${ID}`,
      `https://www.youtube.com/shorts\\${ID}`,
      `https://youtu.be/${OTHER}/../${ID}`,
      // 途中に、空白や改行がある。
      `https://www.you\ttube.com/watch?v=${ID}`,
      `https://youtu.be/${ID.slice(0, 5)}\n${ID.slice(5)}`,
    ]) {
      expect(youtubeIdOf(text), text).toBeNull();
    }
  });

  it('合わない長い入力でも、長さに比例する時間で、読まないと答える', () => {
    // 場所と道が、同じ文字を取り合う形だと、かかる時間が、長さの2乗になる（この長さで、1件に、秒の単位）。
    // 長さに比例する形なら、1件は、1ミリ秒に満たない。1件ずつ計って、遅ければ、そこで止める。
    const long = 'a'.repeat(40_000);
    const timed = (text: string): ReturnType<typeof youtubeIdOf> => {
      const started = Date.now();
      const id = youtubeIdOf(text);
      expect(Date.now() - started, text.slice(0, 40)).toBeLessThan(500);
      return id;
    };
    for (const text of [
      `https://${long} x`,
      `https://${long}?${long} x`,
      `https://${long}/${long}?${long}#${long} x`,
      `https://www.youtube.com/${long}`,
      `https://www.youtube.com/watch?${long}=1`,
      `https://www.youtube.com/watch?v=${long}`,
    ]) {
      expect(timed(text), text.slice(0, 40)).toBeNull();
    }
    expect(timed(`https://www.youtube.com/watch?v=${ID}&x=${long}`)).toBe(ID);
    expect(timed(`https://youtu.be/${ID}#${long}`)).toBe(ID);
  });

  it('読んだ番号は、ブラウザの URL の読み方（WHATWG）で読んだ動画と、同じ', () => {
    // 種を固定した、小さな乱数（mulberry32）。部品を組み合わせて、URL らしい文字を作る。
    let state = 0x5eed_0037;
    const next = () => {
      state = (state + 0x6d2b79f5) >>> 0;
      let t = state;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
    };
    const pick = <T>(list: readonly T[]): T => list[Math.floor(next() * list.length)] as T;
    const some = (list: readonly string[], most: number): string[] => Array.from({ length: Math.floor(next() * (most + 1)) }, () => pick(list));
    const A = 'AAAAAAAAAAA';
    // 利用者名の区切り。
    const AT = '@';
    const schemes = ['https://', 'https://', 'http://', 'HTTPS://', 'ftp://', '//', ''];
    const hosts = [
      'www.youtube.com', 'youtube.com', 'm.youtube.com', 'music.youtube.com', 'youtu.be', 'WWW.YouTube.com', 'Youtu.BE',
      'evil.example', 'www.youtube.com.evil.example', `user${AT}www.youtube.com`, 'www.youtube.com:443', `www.youtube.com${AT}evil.example`,
      `www.youtube.com\\${AT}evil.example`, 'evil.example#.youtube.com', 'evil.example?.youtube.com', 'sub.youtube.com', 'youtu-be',
    ];
    const segments = ['/watch', '/shorts', '/live', '/embed', '/', '/..', '/.', '/%2e%2e', '/%2E', '\\', `/${ID}`, `/${A}`, '/videoseries', '/x', '/..%2f'];
    const params = [`v=${ID}`, `v=${A}`, 'v=', 'v', `%76=${A}`, `V=${A}`, 't=5', 'feature=share', 'list=PL1', `vv=${A}`, 'pp=a%3D', `v=${ID}x`];
    const fragments = ['', '', '#t=5', `#v=${A}`, `#/watch?v=${A}`];
    let read = 0;
    for (let round = 0; round < 200_000; round += 1) {
      const query = some(params, 3);
      const text = `${pick(schemes)}${pick(hosts)}${some(segments, 5).join('')}${query.length === 0 ? '' : `?${query.join('&')}`}${pick(fragments)}`;
      const id = youtubeIdOf(text);
      if (id === null) continue;
      read += 1;
      const url = new URL(text);
      const seen = { protocol: url.protocol, user: url.username + url.password, port: url.port, v: url.searchParams.getAll('v') };
      const where = `${round} ${text}`;
      expect(['https:', 'http:'], where).toContain(seen.protocol);
      expect(seen.user + seen.port, where).toBe('');
      if (url.pathname === '/watch') {
        expect(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com'], where).toContain(url.hostname);
        expect(seen.v, where).toEqual([id]);
      } else {
        expect(seen.v, where).toEqual([]);
        const path = url.pathname.replace(/\/$/, '');
        if (url.hostname === 'youtu.be') expect(path, where).toBe(`/${id}`);
        else {
          expect(['youtube.com', 'www.youtube.com', 'm.youtube.com'], where).toContain(url.hostname);
          expect([`/shorts/${id}`, `/live/${id}`], where).toContain(path);
        }
      }
    }
    // 読めた URL が、十分にあること（空の確かめに、なっていない）。
    expect(read).toBeGreaterThan(200);
  });

  it('開く URL は、番号だけから作る。位置は、秒に切り捨てる', () => {
    expect(youtubeUrl(youtubeIdOf(ID)!)).toBe(`https://www.youtube.com/watch?v=${ID}`);
    expect(youtubeUrl(youtubeIdOf(ID)!, 61_999)).toBe(`https://www.youtube.com/watch?v=${ID}&t=61s`);
    expect(youtubeUrl(youtubeIdOf(ID)!, 0)).toBe(`https://www.youtube.com/watch?v=${ID}&t=0s`);
  });

  it('動画の位置は、タイマーが始まった位置を確かめたときだけ、出す', () => {
    const known = youtubeRefSchema.parse({ id: ID, startMs: 12_000 });
    const unknown = youtubeRefSchema.parse({ id: ID, startMs: null });
    expect(videoPositionMs(known, 30_500)).toBe(42_500);
    expect(videoPositionMs(unknown, 30_500)).toBeNull();
    expect(youtubeRefSchema.safeParse({ id: `https://youtu.be/${ID}`, startMs: null }).success).toBe(false);
    expect(youtubeRefSchema.safeParse({ id: ID, startMs: -1 }).success).toBe(false);
    // 番号は、ちょうど 11 文字で、英数字と `_`・`-` だけ。
    for (const id of [ID.slice(1), `${ID}x`, `${ID.slice(1)}.`, `${ID.slice(1)} `, '']) {
      expect(youtubeRefSchema.safeParse({ id, startMs: null }).success, id).toBe(false);
    }
    expect(youtubeRefSchema.safeParse({ id: 'a_b-C_d-E_9', startMs: 0 }).success).toBe(true);
  });
});
