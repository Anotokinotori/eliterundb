import { expect, test } from 'vitest';
import { HOSTING_ACCOUNT, NEIGHBOR_PORTS, neighborOriginOf } from './neighbor.ts';

// 置き場所の住所（DK-0121）。名前が決まる前も、決まったあとも、同じ試験が通る。

test('アカウントの名前：まだ無い（null）か、workers.dev の名前に使える字だけ', () => {
  if (HOSTING_ACCOUNT !== null) expect(HOSTING_ACCOUNT).toMatch(/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/);
});

test('サイトのアカウントが違っても、同じ置き場所を指す。手元では、決めたポート', () => {
  for (const site of ['www.some-name.workers.dev', 'www.account.workers.dev']) {
    expect(neighborOriginOf(site, 'pictures', 'example')).toBe('https://pictures.example.workers.dev');
    expect(neighborOriginOf(site, 'mapdata', 'example')).toBe('https://mapdata.example.workers.dev');
  }
  for (const account of ['example', null]) {
    expect(neighborOriginOf('localhost', 'pictures', account)).toBe('http://localhost:8281');
    expect(neighborOriginOf('localhost', 'mapdata', account)).toBe('http://localhost:8282');
  }
  expect(NEIGHBOR_PORTS).toStrictEqual({ pictures: 8281, mapdata: 8282 });
});

test('サイトの住所の形が違う・アカウントが、まだ無いなら、null（何も取りに行かない）', () => {
  const others = ['', 'example.com', 'www.example.com', 'workers.dev', 'www.workers.dev', 'pictures.some-name.workers.dev', 'v1-www.some-name.workers.dev', 'www.a.b.workers.dev', 'www.some-name.workers.dev.example.com', '127.0.0.1', 'localhost.example.com'];
  for (const hostname of others) for (const neighbor of ['pictures', 'mapdata'] as const) expect(neighborOriginOf(hostname, neighbor, 'example'), hostname).toBeNull();
  expect(neighborOriginOf('www.some-name.workers.dev', 'pictures', null)).toBeNull();
  // 名前を渡さなければ、決めた名前（`HOSTING_ACCOUNT`）で作る。
  expect(neighborOriginOf('www.some-name.workers.dev', 'mapdata')).toBe(HOSTING_ACCOUNT === null ? null : `https://mapdata.${HOSTING_ACCOUNT}.workers.dev`);
});
