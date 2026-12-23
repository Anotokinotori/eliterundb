// 公開の一覧（取得元）を見に行く、入れ物（Durable Object。DK-0101）。Worker に、1つだけ（名前は、watch.ts の `CATALOG_WATCH_NAME`）。
//
// - 呼べるのは、この Worker の中のコードだけ。呼ぶ所は、watch.ts の関数。
// - ここには、何も置かない（置くのは、どれも、共有のデータ）。入れ物にするのは、一覧を読む計算が、道に許される時間を越えるから。
// - 落ちた訳は、決まった文だけを、外へ投げる（refuse.ts の `sealed`）。
import { DurableObject } from 'cloudflare:workers';
import { reportFailure, sealed } from '../refuse.ts';
import { shared } from '../shared/db.ts';
import { type CatalogFailure, isDue, look } from './watch.ts';

export class CatalogWatch extends DurableObject<Cloudflare.Env> {
  /** 見に行く時なら、見に行く。`force` なら、いつでも。返すのは、並べなかった訳（並べた・まだ見に行く時でない、なら、null）。 */
  async visit(now: number, force: boolean): Promise<CatalogFailure | null> {
    try {
      const db = await shared.open(this.env);
      if (!force && !(await isDue(db, now))) return null;
      return await look(db, (url, init) => fetch(url, init), now);
    } catch (error) {
      reportFailure(error, 'catalog failed');
      throw sealed(error);
    }
  }
}
