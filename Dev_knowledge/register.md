# 決め事の台帳

<!-- 自動で作るファイルです。直すときは、元の文書を直してから `npm run check:dev-knowledge -- --write` を実行します。 -->

全部の決め事（DK）の一覧です。中身は、それぞれの文書が正です。最後の列は、その決め事が根拠や前提として指している Knowledge の決定で、Knowledge が変わったときに、読み直す決め事を逆に引くために使います（Knowledge abb3a47 の時点）。

| 番号 | 状態 | 決めた日 | 改めた日・やめた日 | 題 | 文書 | 指している Knowledge の決定 |
|---|---|---|---|---|---|---|
| DK-0001 | 今の決め事 | 2026-12-11 | 2026-12-14 | サイトと PC のアプリを、1つのリポジトリに置く | [architecture/repo-layout.md](architecture/repo-layout.md) | DEV-DEC-0043 DEV-DEC-0047 EXP-DEC-0004 MEAS-DEC-0014 SEC-DEC-0019 |
| DK-0002 | 今の決め事 | 2026-12-11 |  | 画面は、React の SPA（サーバーで描かない） | [architecture/stack.md](architecture/stack.md) | OPS-DEC-0009 |
| DK-0003 | 今の決め事 | 2026-12-11 |  | ルーターは TanStack Router（SPA として使う） | [architecture/stack.md](architecture/stack.md) | UI-DEC-0038@r5 UI-DEC-0052 UI-DEC-0128 UI-DEC-0129 |
| DK-0004 | 今の決め事 | 2026-12-11 |  | 見た目の土台は Tailwind 4 と CSS。フォントと画像は自分の所から配る | [architecture/stack.md](architecture/stack.md) | DATA-DEC-0030 DEV-DEC-0036@r4 DEV-DEC-0040 |
| DK-0005 | 今の決め事 | 2026-12-11 | 2026-12-12 | 端末の保存は IndexedDB（Dexie 4） | [architecture/stack.md](architecture/stack.md) | AUTH-DEC-0004 |
| DK-0006 | 今の決め事 | 2026-12-11 | 2026-12-12 | 端末をまたぐ同期は、自作の変更の記録の方式 | [architecture/stack.md](architecture/stack.md) | DATA-DEC-0003@r2 DATA-DEC-0008@r2 DATA-DEC-0036 DATA-DEC-0037 |
| DK-0007 | 今の決め事 | 2026-12-11 | 2026-12-12 | 通信がなくても開ける形と、版の入れ替え | [architecture/stack.md](architecture/stack.md) | SEC-DEC-0019 |
| DK-0008 | 今の決め事 | 2026-12-11 |  | サーバーは Worker 1つ（画面の静的なファイルと API） | [architecture/stack.md](architecture/stack.md) | OPS-DEC-0022 SEC-DEC-0018 |
| DK-0009 | 今の決め事 | 2026-12-11 |  | サーバーのデータは、利用者ごとの Durable Object と、共有の D1。KV は使わない | [architecture/stack.md](architecture/stack.md) | MOD-DEC-0013 SEC-DEC-0014 SEC-DEC-0018 |
| DK-0010 | 今の決め事 | 2026-12-11 |  | ログインは、Discord とのやりとりを自分で書く。パスキーは SimpleWebAuthn | [architecture/stack.md](architecture/stack.md) | AUTH-DEC-0001 MOD-DEC-0007 SEC-DEC-0018 |
| DK-0011@r2 | 今の決め事 | 2026-12-11 | 2026-12-13 | AIとの接続は、MCP の公式の SDK（v2）を状態なしで使う | [architecture/stack.md](architecture/stack.md) | AI-DEC-0009@r2 DATA-DEC-0008@r2 SEC-DEC-0014 SEC-DEC-0018 |
| DK-0012 | 今の決め事 | 2026-12-11 | 2026-12-12 | 地図は自作の Canvas。地図のデータは別の Worker から配る | [architecture/stack.md](architecture/stack.md) | MOD-DEC-0015 OPS-DEC-0028 SEC-DEC-0018 TIME-DEC-0025@r2 TIME-DEC-0028 |
| DK-0013 | 今の決め事 | 2026-12-11 | 2026-12-14 | 録画の解析は、ブラウザの WebCodecs と、Rust で書いた判定の芯 | [architecture/stack.md](architecture/stack.md) | DATA-DEC-0011@r3 DEV-DEC-0056@r2 DEV-DEC-0080 MEAS-DEC-0014 |
| DK-0014@r2 | 今の決め事 | 2026-12-11 | 2026-12-13 | PC のアプリは Tauri 2 と Rust。画面は、サイトと同じものをサーバーから読み込む | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0056@r2 DEV-DEC-0076 DEV-DEC-0078 DEV-DEC-0080 EXP-DEC-0004 GA-DEC-0019@r2 MEAS-DEC-0007 MEAS-DEC-0009 MEAS-DEC-0015 MEAS-DEC-0016 MEAS-DEC-0017 MEAS-DEC-0020 MEAS-DEC-0024 SEC-DEC-0010@r3 SEC-DEC-0011 SEC-DEC-0017 SEC-DEC-0018 SEC-DEC-0019 SEC-DEC-0020@r2 SEC-DEC-0021 UI-DEC-0045 UI-DEC-0144 UI-DEC-0145 |
| DK-0015 | 今の決め事 | 2026-12-11 | 2026-12-15 | 作る道具 | [architecture/stack.md](architecture/stack.md) |  |
| DK-0016 | 今の決め事 | 2026-12-11 | 2026-12-15 | 確かめる道具 | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0036@r4 DEV-DEC-0042 DEV-DEC-0055 |
| DK-0017 | 今の決め事 | 2026-12-11 | 2026-12-14 | 作って配る道は、GitHub Actions と、承認つきの環境 | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0081 OPS-DEC-0028 SEC-DEC-0009 SEC-DEC-0011 SEC-DEC-0015 SEC-DEC-0016 SEC-DEC-0023 |
| DK-0018@r2 | 今の決め事 | 2026-12-11 | 2026-12-15 | 外の部品の入れ方 | [architecture/stack.md](architecture/stack.md) | SEC-DEC-0001 SEC-DEC-0003 |
| DK-0019 | 今の決め事 | 2026-12-11 | 2026-12-14 | ライセンスは、署名する PC のアプリのファイルに入る部分だけ MIT | [architecture/repo-layout.md](architecture/repo-layout.md) | DEV-DEC-0056@r2 MEAS-DEC-0014 MEAS-DEC-0017 SEC-DEC-0019 |
| DK-0020 | 今の決め事 | 2026-12-11 | 2026-12-13 | Knowledge は、サブモジュールの版を名指しして読む | [architecture/repo-layout.md](architecture/repo-layout.md) | DEV-DEC-0043 DEV-DEC-0047 |
| DK-0021 | 今の決め事 | 2026-12-13 | 2026-12-14 | 公開のリポジトリへ出す前に、公開できない情報を自動で確かめる | [process/public-repo-guard.md](process/public-repo-guard.md) | DEV-DEC-0047 DEV-DEC-0053@r2 DEV-DEC-0081 SEC-DEC-0015 SEC-DEC-0022 |
| DK-0022 | 今の決め事 | 2026-12-13 | 2026-12-14 | 作る順番は、共通の部分 → 機能 → 機能をまたぐ確かめ。最初の確かめは、結果を使う作業の前に済ませる | [process/work-order.md](process/work-order.md) | DEV-DEC-0025@r3 DEV-DEC-0035@r3 DEV-DEC-0051@r3 DEV-DEC-0055 DEV-DEC-0057@r2 DEV-DEC-0062 DEV-DEC-0082 |
| DK-0023 | 今の決め事 | 2026-12-13 | 2026-12-14 | Issue には、目的・効く決定の番号・接点・書く役を書く。下書きは道具で出す | [process/work-order.md](process/work-order.md) | DEV-DEC-0043 DEV-DEC-0051@r3 DEV-DEC-0054 DEV-DEC-0081 |
| DK-0024 | 今の決め事 | 2026-12-14 |  | 任せる作業は、リポジトリに置いた定義から始め、戻った結果を主担当のAIが確かめてから入れる | [process/work-order.md](process/work-order.md) | DEV-DEC-0042 DEV-DEC-0051@r3 DEV-DEC-0052 DEV-DEC-0054 DEV-DEC-0055 DEV-DEC-0062 SEC-DEC-0016 SEC-DEC-0022 |
| DK-0025@r2 | 今の決め事 | 2026-12-14 | 2026-12-15 | 判定の芯は、縮めた画面の明るさと整数の時刻を受け、整数で計算する。縮める決まりも、芯のクレートに持つ | [architecture/load-detect.md](architecture/load-detect.md) | DEV-DEC-0048 DEV-DEC-0056@r2 DEV-DEC-0080 MEAS-DEC-0009 MEAS-DEC-0012 MEAS-DEC-0013 MEAS-DEC-0014 MEAS-DEC-0023 |
| DK-0026 | 今の決め事 | 2026-12-14 | 2026-12-15 | CI は、変わった場所で絞らずに毎回全部を走らせる。Rust は rust-toolchain.toml の版で確かめる | [architecture/stack.md](architecture/stack.md) | SEC-DEC-0001 SEC-DEC-0014 |
| DK-0027 | 今の決め事 | 2026-12-14 |  | ライセンスの境目は、道具で確かめる。道具が読めない種類のファイルは通さない | [architecture/repo-layout.md](architecture/repo-layout.md) | DEV-DEC-0056@r2 MEAS-DEC-0014 SEC-DEC-0011 |
| DK-0028 | 今の決め事 | 2026-12-14 |  | main の保護が必須にする確かめは、まとめのジョブ。ジョブを足しても、GitHub の設定は変えない | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0081 SEC-DEC-0014 SEC-DEC-0015 SEC-DEC-0023 |
| DK-0029 | 今の決め事 | 2026-12-14 | 2026-12-15 | JavaScript の確かめは、ワークスペースごとに書き、根の1つの命令で全部に走らせる | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0036@r4 DEV-DEC-0042 |
| DK-0030 | 今の決め事 | 2026-12-15 |  | 録画の解析は、読んだコマの面を芯へ写して縮め、時刻はデコーダに渡したマイクロ秒をそのまま使う | [architecture/load-detect.md](architecture/load-detect.md) | DATA-DEC-0011@r3 DEV-DEC-0048 DEV-DEC-0080 DEV-DEC-0081 MEAS-DEC-0013 MEAS-DEC-0014 MEAS-DEC-0020 MEAS-DEC-0021 SEC-DEC-0014 |
| DK-0031 | 今の決め事 | 2026-12-15 |  | 本体の Worker の形：Worker が先に受けるのは /api だけ。wrangler は、設定を名指しし、使い方の情報を送らずに走らせる | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0050@r2 OPS-DEC-0009 OPS-DEC-0010@r2 OPS-DEC-0022 OPS-DEC-0025 SEC-DEC-0014 SEC-DEC-0018 |
| DK-0032 | 今の決め事 | 2026-12-15 |  | 載せる道：main に入ったものを検証用の環境へ載せる。本番は、合図のファイルと、オーナーの承認で出す | [architecture/stack.md](architecture/stack.md) | DEV-DEC-0050@r2 DEV-DEC-0053@r2 DEV-DEC-0081 OPS-DEC-0022 OPS-DEC-0025 SEC-DEC-0009 SEC-DEC-0014 SEC-DEC-0015 SEC-DEC-0016 |
