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
      `https://www.youtube.com/embed/${ID}`,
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
    ]) {
      expect(youtubeIdOf(text), text).toBeNull();
    }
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
