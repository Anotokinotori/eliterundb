# EliteRunDB

原神の精鋭狩りRTAで、自分の狩りを効率化するためのサイトと、PCの計測アプリのコードです。開発中で、まだ公開していません。

公式とは関係のない、ファンが作っているものです。

## このリポジトリについて

- 外からの Issue と PR は、受け付けていません。
- 設計の判断の正本（Knowledge）は、非公開の別のリポジトリにあります。ここには参照（`Knowledge/` のサブモジュール）だけを置いています。外からは開けません。
- 開発を担当するAIが作りながら決めたことは、[Dev_knowledge/](Dev_knowledge/README.md) にあります。

## ライセンス

PCの計測アプリと、アプリに入る部分だけが MIT です。それ以外には、ライセンスを付けていません。範囲は [LICENSING.md](LICENSING.md) にあります。

## 開発

Node.js 24 以上が要ります。

```sh
git submodule update --init   # Knowledge を読める人だけ
npm run check:traceability    # Knowledge の決定と、作業の単位の対応に、漏れが無いかを確かめる
```
