# 開発を担当するAIへ

- **正本**：設計の判断は Knowledge（`Knowledge/` のサブモジュール。非公開）が正です。作業の前に新しい版を取りに行き、決定が増えたり変わったりしていたら、同じ PR の中で、決定の追跡と決め事を直します（[Dev_knowledge/traceability/README.md](Dev_knowledge/traceability/README.md)）。
- **記録**：作りながら決めたことと、分かった事実は、同じ PR の中で [Dev_knowledge](Dev_knowledge/README.md) に書きます。作る順番と Issue の立て方も、そこにあります。
- **公開のリポジトリです**：
  - 写しを作ったら、`npm install`（フックが入る）→ `npm run guard:doctor`。
  - Author・Committer は、GitHub の noreply のアドレスにします。
  - 送るのは `git push` だけにします。`--no-verify` を使いません。GitHub の画面・API・連携の道具から、ファイルやコミットを直接書きません（確かめを通らないため）。
  - Issue・PR・リリースの本文と、画面でまとめるマージのメッセージは、`node tools/guard/scan.mjs --text <ファイル>` で確かめてから出します。
  - 書いてはいけないものは、[Dev_knowledge/README.md](Dev_knowledge/README.md#書かないもの) にあります。
- **任された範囲**：どこまでをオーナーに尋ねずに進め、どこでオーナーに確かめるかは、Knowledge の DEV-DEC-0081 と DEV-DEC-0054 が正です。
- **確かめ**：`npm run check`（決定の追跡・Dev_knowledge の整合・公開できない情報・ライセンスの境目・CI の形）。Rust のコードを変えたら、`npm run check:rust`（整形・lint・試験・WebAssembly）も走らせます。
