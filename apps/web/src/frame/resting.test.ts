import { expect, test } from 'vitest';
import { restOf } from './resting.tsx';

test.each([
  [{ type: 'busy', retryAfterMs: null }, 'busy'],
  [{ type: 'busy', retryAfterMs: 300_000 }, 'busy'],
  [{ type: 'busy', retryAfterMs: 299_999 }, null],
  [{ type: 'refused', status: 503, code: 'feature-stopped' }, 'stopped'],
  [{ type: 'refused', status: 503, code: 'maintenance' }, 'stopped'],
  [{ type: 'refused', status: 503, code: 'feature-resting' }, 'resting'],
  [{ type: 'refused', status: 404, code: 'not-found' }, null],
  [{ type: 'offline' }, null],
  [{ type: 'ok', body: {} }, null],
])('休んでいる訳：%o', (reply, why) => {
  expect(restOf(reply as Parameters<typeof restOf>[0])).toBe(why);
});
