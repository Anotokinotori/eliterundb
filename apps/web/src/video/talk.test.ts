import type { YoutubeId } from '@eliterundb/domain';
import { expect, test } from 'vitest';
import { asking, frameUrl, hear, PLACE, whyNot } from './talk.ts';

const FRAME = {};
const from = (data: unknown, more: { origin?: string; source?: unknown } = {}) => hear({ origin: PLACE, source: FRAME as MessageEventSource, data: typeof data === 'string' ? data : JSON.stringify(data), ...(more as object) }, FRAME);

test('枠の住所：音を消して、決めた位置から、自動で始まる', () => {
  const { origin, pathname, searchParams } = new URL(frameUrl('AAAAAAAAAA1' as YoutubeId, 60, 'https://example.com'));
  expect([origin, pathname]).toEqual([PLACE, '/embed/AAAAAAAAAA1']);
  expect(Object.fromEntries(searchParams)).toMatchObject({ autoplay: '1', mute: '1', start: '60', enablejsapi: '1', origin: 'https://example.com' });
});

test('頁の言う今を読む。分けて届いても、届いた分だけ', () => {
  expect(from({ event: 'initialDelivery', info: { currentTime: 60, duration: 0, playerState: -1, playbackRate: 1, muted: true } })).toEqual({ seconds: 60, playing: false, rate: 1, muted: true });
  expect(from({ event: 'infoDelivery', info: { currentTime: 61.5, duration: 900 } })).toEqual({ seconds: 61.5, length: 900 });
  expect([1, 2, 3, 0, 5].map((info) => from({ event: 'onStateChange', info }))).toEqual([{ playing: true }, { playing: false }, { playing: true }, { playing: false }, { playing: false }]);
  expect(from({ event: 'onError', info: 150 })).toEqual({ error: 150 });
  expect(from({ event: 'onReady', info: null })).toEqual({});
});

test('ほかの所・ほかの窓から来た文と、読めない文には、従わない', () => {
  const good = { event: 'infoDelivery', info: { currentTime: 1 } };
  expect(from(good, { origin: 'https://www.youtube.com' })).toBeNull();
  expect(from(good, { origin: 'https://www.youtube-nocookie.com.example.com' })).toBeNull();
  expect(from(good, { source: {} })).toBeNull();
  expect(hear({ origin: PLACE, source: null, data: JSON.stringify(good) }, null)).toBeNull();
  expect(['{', '1', 'null', '"x"', '{"info":{}}', '[]'].map((text) => from(text))).toEqual(Array(6).fill(null));
  expect(hear({ origin: PLACE, source: FRAME as MessageEventSource, data: good }, FRAME)).toBeNull();
  expect(from({ event: 'infoDelivery', info: { currentTime: '9', duration: null, playerState: 'x', playbackRate: {}, muted: 1 } })).toEqual({});
});

test('頼む文と、再生できない訳', () => {
  expect(JSON.parse(asking('seekTo', 12, true))).toEqual({ event: 'command', func: 'seekTo', args: [12, true], id: 1, channel: 'widget' });
  expect([100, 101, 150, 2, 153].map((error) => whyNot(error).slice(0, 8))).toEqual(['消されたか、非公', 'ほかのサイトでは', 'ほかのサイトでは', '動画の番号が、正', 'ここでは再生でき']);
});
