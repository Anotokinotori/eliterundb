# EliteRunDB

原神の精鋭狩りRTAで、自分の狩りを効率化するためのサイトと、PCのアプリのコードです。PCのアプリは、サイトと同じ画面を全部持ち、そこに計測などPCでしかできない機能を加えたものです。開発中で、まだ公開していません。

公式とは関係のない、ファンが作っているものです。

## このリポジトリについて

- 外からの Issue と PR は、受け付けていません。
- 設計の判断の正本（Knowledge）は、非公開の別のリポジトリにあります。ここには参照（`Knowledge/` のサブモジュール）だけを置いています。外からは開けません。
- 開発を担当するAIが作りながら決めたことは、非公開の正本の `Knowledge/Dev_knowledge/` にあります。

## ライセンス

署名して配るPCのアプリのファイルに入る部分（アプリの殻・管理者権限で動く部分・ロードの判定の芯・計測中とスキャン中の小窓）だけが MIT です。サイトの画面・地図・サーバーなど、それ以外には、ライセンスを付けていません。範囲は [LICENSING.md](LICENSING.md) にあります。

## 開発

Node.js 24 以上が要ります。

```sh
git submodule update --init   # Knowledge を読める人だけ
npm install                   # 部品を入れ、push の前の確かめ（フック）を有効にする
npm run check                 # 決定の追跡・開発の記録の整合・公開できない情報・ライセンスの境目・CI の形・部品の入れ方
npm run check:js              # JavaScript の型・lint・試験・組み立て
npm run check:rust            # Rust の整形・lint・試験・WebAssembly（rust-toolchain.toml の版の Rust が要る）
npm run dev                   # サイトの画面を手元で開く（http://localhost:5280/）
npm run dev:server            # 画面を組み立て、本体の Worker（画面と API）を手元で動かす（http://localhost:8280/）
npm run dev --workspace=@eliterundb/pictures   # 画像の置き場所の Worker を手元で動かす（http://localhost:8281/。画像は Git に無い。作り方は apps/pictures/src/main.ts）
npm run dev --workspace=@eliterundb/mapdata    # 地図のデータの置き場所の Worker を手元で動かす（http://localhost:8282/。地図の絵は Git に無い。作り方は apps/mapdata/src/main.ts）
```
