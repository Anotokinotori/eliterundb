// 画面から API を呼ぶ、型つきの窓口（DK-0008）。
//
// 道と、返る形の型は、サーバーの API の定義（apps/server/src/api.ts）から取る。サーバーの側で道や形を変えると、
// ここを使う画面のコードが、型の確かめで止まる。サーバーの中身は、画面に入らない（型だけを読み込む）。
//
// 画面と API は、同じ出どころから返る（同じ Worker。DK-0008）。窓口は、出どころを書かずに /api/… を呼ぶ。
import type { Api } from '@eliterundb/server/api';
import { hc } from 'hono/client';

/** API の窓口の型。 */
export type ApiClient = ReturnType<typeof hc<Api>>;

export type ApiClientOptions = {
  /** 呼ぶ先の出どころ。書かなければ、画面と同じ出どころ。 */
  baseUrl?: string;
  /** 要求を送る関数。書かなければ、ブラウザーの fetch。試験で差し替える。 */
  fetch?: (input: RequestInfo | URL, init?: RequestInit) => Response | Promise<Response>;
};

export function createApiClient(options: ApiClientOptions = {}): ApiClient {
  return hc<Api>(options.baseUrl ?? '/', options.fetch ? { fetch: options.fetch } : {});
}
