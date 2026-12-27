import { generate } from 'lean-qr';
import { expect, test } from 'vitest';
import { qrPath } from './phone-guide.tsx';

test('QR の線の形は、黒い四角の並びと、同じ所を塗る（まわりに、4つ分の余白）', () => {
  const text = 'https://example.com/account';
  const { size, path } = qrPath(text);
  const code = generate(text);
  expect(size).toBe(code.size + 8);
  const drawn = new Set<string>();
  for (const [, x, y, wide] of path.matchAll(/M(\d+) (\d+)h(\d+)v1H\1z/g)) for (let i = 0; i < Number(wide); i++) drawn.add(`${Number(x) + i} ${y}`);
  const wanted = new Set<string>();
  for (let y = 0; y < code.size; y++) for (let x = 0; x < code.size; x++) if (code.get(x, y)) wanted.add(`${x + 4} ${y + 4}`);
  expect(drawn).toEqual(wanted);
});
