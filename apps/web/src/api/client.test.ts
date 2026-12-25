import { api } from '@eliterundb/server/api';
import { expect, expectTypeOf, test } from 'vitest';
import { createApiClient } from './client.ts';

test('窓口は、出どころを書かずに /api/ の下を呼ぶ（画面と同じ出どころ）', async () => {
  const seen: string[] = [];
  const client = createApiClient({
    fetch: (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      seen.push(`${init?.method ?? 'GET'} ${url}`);
      return Response.json({ status: 'ok', commit: null });
    },
  });
  await client.api.health.$get();
  expect(seen).toEqual(['GET /api/health']);
});

test('窓口の道と返る形は、サーバーの API の定義と合う', async () => {
  // 要求を、ネットワークを通さずに、サーバーの API の振り分けへ直に渡す。
  const client = createApiClient({ fetch: api.request });
  const res = await client.api.health.$get();
  expect(res.status).toBe(200);
  const body = await res.json();
  expectTypeOf(body).toEqualTypeOf<{
    readonly status: 'ok';
    readonly commit: string | null;
    readonly halt: { readonly all: boolean; readonly site: boolean; readonly later: boolean; readonly features: readonly ('health' | 'session' | 'login' | 'admin' | 'sync' | 'withdrawal' | 'catalog' | 'pictures' | 'map' | 'records' | 'own-records' | 'shown-records')[]; readonly readable: boolean };
    readonly stopped: { readonly all: boolean; readonly site: boolean; readonly features: readonly ('health' | 'session' | 'login' | 'admin' | 'sync' | 'withdrawal' | 'catalog' | 'pictures' | 'map' | 'records' | 'own-records' | 'shown-records')[] } | null;
    readonly notices: readonly { readonly kind: 'accident' | 'closing'; readonly text: string; readonly at: number }[] | null;
    readonly login: { readonly epoch: { readonly state: 'ready' | 'missing' | 'unreadable'; readonly value: string | null }; readonly gate: { readonly state: 'ready' | 'missing' | 'unreadable' }; readonly discord: { readonly id: 'ready' | 'missing' | 'unreadable'; readonly secret: 'ready' | 'missing' | 'unreadable' };
      readonly admin: { readonly id: 'ready' | 'missing' | 'unreadable'; readonly passkeys: 'ready' | 'missing' | 'unreadable' };
    };
  }>();
  expect(body).toStrictEqual({ status: 'ok', commit: null, halt: { all: false, site: false, later: false, features: [], readable: true }, stopped: null, notices: null, login: { epoch: { state: 'missing', value: null }, gate: { state: 'missing' }, discord: { id: 'missing', secret: 'missing' }, admin: { id: 'missing', passkeys: 'missing' } } });
});
