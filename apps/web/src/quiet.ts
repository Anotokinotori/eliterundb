// 値を確かめる部品（zod）は、読み込んだときに、ヘッダーが止める書き方（文字からの関数作り。DK-0034）が使えるかを1度試し、
// Firefox は、止めたことをコンソールに出す。試さない設定を、部品が読まれる前に置く。入口の、いちばん先に読む（DK-0136）。
Object.assign(globalThis, { __zod_globalConfig: { jitless: true } });
