import { afterEach, expect, test, vi } from 'vitest';
import { contentY, leadHeight, scrollOf, setLead } from './lead.ts';

afterEach(() => {
  setLead(() => 0);
  vi.unstubAllGlobals();
});

test('帯の高さを除いて数える：いちばん上は、いつも 0。帯が替わっても、同じ所を指す', () => {
  const at = (scrollY: number) => {
    vi.stubGlobal('window', { scrollY });
    return contentY();
  };
  expect([at(0), at(300)]).toEqual([0, 300]);
  setLead(() => 80);
  expect([leadHeight(), at(0), at(50), at(80), at(380)]).toEqual([80, 0, 0, 0, 300]);
  expect([scrollOf(0), scrollOf(300)]).toEqual([0, 380]);
  setLead(() => 0);
  expect(scrollOf(300)).toBe(300);
});
