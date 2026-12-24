// 値を確かめる部品（zod）は、読み込みのときに、ヘッダーが止める書き方（new Function）を、1度試す。止まっても動くが、Firefox は、
// 止めたことをコンソールに出すので、部品のエラーと見分けられない。試させない（使わない設定は、部品のもの：jitless）。ほかの読み込みより、先に置く。
Object.assign(globalThis, { __zod_globalConfig: { jitless: true } });
