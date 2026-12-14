// Workers の型に、この Worker の入口の形を教える（試験で使う exports の型が、これで決まる）。
// 縛り（D1 などのバインディング）を足すときは、Cloudflare.Env もここで書くか、wrangler types で作る形に替える。
declare namespace Cloudflare {
  interface GlobalProps {
    mainModule: typeof import('./index.ts');
  }
}
