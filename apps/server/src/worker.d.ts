// Workers の型に、この Worker の入口の形を教える（試験で使う exports の型が、これで決まる）。
// 縛り（D1 などのバインディング）を足すときは、Cloudflare.Env もここで書くか、wrangler types で作る形に替える。
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./index.ts');
    durableNamespaces: 'UserStore' | 'CutLog' | 'BackupStore' | 'CatalogWatch';
  }
  interface Env {
    /** 利用者ごとの入れ物（wrangler.jsonc の durable_objects）。 */
    USER: DurableObjectNamespace<import('./user/user-store.ts').UserStore>;
    /** 切ったもの・消したものの記録（wrangler.jsonc の durable_objects。DK-0083）。 */
    CUTS: DurableObjectNamespace<import('./recovery/cut-log.ts').CutLog>;
    /** 週ごとの写し（wrangler.jsonc の durable_objects。DK-0084）。 */
    BACKUPS: DurableObjectNamespace<import('./recovery/backup-store.ts').BackupStore>;
    /** ゲームの表の取得元を見に行く入れ物（wrangler.jsonc の durable_objects。DK-0099）。 */
    CATALOG: DurableObjectNamespace<import('./catalog/catalog-watch.ts').CatalogWatch>;
    /** 機能ごとに数える先（wrangler.jsonc の analytics_engine_datasets）。 */
    USAGE: AnalyticsEngineDataset;
    /** 続けて送られる要求の上限（wrangler.jsonc の ratelimits。DK-0096）。 */
    LIMIT: RateLimit;
    /** 共有のデータ（wrangler.jsonc の d1_databases）。 */
    DB: D1Database;
  }
}
