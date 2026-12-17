# 開発を担当するAIへ

- **正本**：設計の判断は Knowledge（`Knowledge/` のサブモジュール。非公開）が正です。作業の前に新しい版を取りに行き、決定が増えたり変わったりしていたら、対応する非公開コミットで決定の追跡と決め事を直します（[Dev_knowledge/traceability/README.md](https://github.com/Anotokinotori/elite-run-db-2/blob/main/Dev_knowledge/traceability/README.md)）。
- **記録**：作りながら決めたことと、分かった事実は、対応する非公開コミットの [Dev_knowledge](https://github.com/Anotokinotori/elite-run-db-2/blob/main/Dev_knowledge/README.md) に書きます。作る順番と Issue の立て方も、そこにあります。コードのPRと一緒にレビューし、非公開側を確定してから参照版・生成済み公開用記録を合わせます。未マージの作業は非公開の作業ブランチで管理します。
- **公開のリポジトリです**：
  - 写しを作ったら、`npm install`（フックが入る）→ `npm run guard:doctor`。
  - Author・Committer は、GitHub の noreply のアドレスにします。
  - 送るのは `git push` だけにします。`--no-verify` を使いません。GitHub の画面・API・連携の道具から、ファイルやコミットを直接書きません（確かめを通らないため）。
  - Issue・PR・リリースの本文と、画面でまとめるマージのメッセージは、`node tools/guard/scan.mjs --text <ファイル>` で確かめてから出します。
  - 公開してはいけないものは、[Dev_knowledge/README.md](https://github.com/Anotokinotori/elite-run-db-2/blob/main/Dev_knowledge/README.md#書かないもの) にあります。
- **任された範囲**：どこまでをオーナーに尋ねずに進め、どこでオーナーに確かめるかは、Knowledge の DEV-DEC-0081 と DEV-DEC-0054 が正です。
- **確かめ**：`npm run check`（非公開の正本を含む決定の追跡・Dev_knowledge の整合・公開できない情報・ライセンスの境目・CI の形）。Rust のコードを変えたら、`npm run check:rust`（整形・lint・試験・WebAssembly）も走らせます。JavaScript・TypeScript のコードを変えたら、`npm run check:js`（型・lint・試験・組み立て）も走らせます。

- **記録の参照**：非公開コミットを確定し、`npm run sync:records:public` で公開用の番号・対応表を生成し、`git add Knowledge tools/traceability/public-records.json`。push 前に `npm run check` を通す。公開側を送る前に、参照する非公開コミットを非公開側へ送っておく。公開CIには非公開側の認証や本文を渡さない。
