# 試し用（main に入れない）：118番の直しを、1つずつ外して、足した確かめが気づくかを見る。
import os, subprocess, sys
part, parts = int(sys.argv[1]), int(sys.argv[2])
W = 'apps/web/'
A = 'src/screens/account/'
ROWS=[
 ('(そのまま) 戻す', None, None, None, 'アカウント：戻す'),
 ('(そのまま) 替わる', None, None, None, '途中で替わる'),
 ('(そのまま) ほかのタブで替わる', None, None, None, 'ほかのタブで替わる'),
 ('(そのまま) 退会', None, None, None, '退会の取り消し'),
 ('(そのまま) 答えが返らない', None, None, None, '答えの返らない要求'),
 ('外したあと、休まない', A+'fresh.ts', 'if (await act()) calm.current = performance.now() + FRESH;', 'await act();', '途中で替わる'),
 ('できなくても、休む', A+'fresh.ts', 'if (await act()) calm.current', 'await act(); calm.current', 'アカウント：戻す'),
 ('取り消したあとも、予約を言う', A+'sync-part.tsx', 'setFound((then) => (then === found ? null : then));', '', '途中で替わる'),
 ('取り消せたことを言わない', A+'sync-part.tsx', "await connect('予約は、取り消しました。');", 'await connect();', '途中で替わる'),
 ('外してあっても、続きから', A+'account.tsx', "phase === 'on' ? '続きから同期します' : 'もう一度つなげます'", "phase === 'on' ? '続きから同期します' : '続きから同期します'", '言い分ける'),
 ('描くたびに、新しい関数', 'src/app/context.tsx', '}), [status]);\n  return { session', '}), [{}]);\n  return { session', '途中で替わる'),
 ('日が替わったのを見ない', A+'sync-part.tsx', ' && sameDay(last.now, Date.now())', '', '2台で使う'),
 ('1分ごとに見ない', A+'sync-part.tsx', 'const timer = setInterval(tell, 60_000);', 'const timer = 0;', '2台で使う'),
 ('同期：押しても、下げない', A+'sync-part.tsx', "    if (fresh(at)) return;\n    clearFail('sync');", '    if (fresh(at)) return;', '途中で替わる'),
 ('同期：替わっても、下げない', A+'sync-part.tsx', "useEffect(() => clearFail('sync'), [status.link]);", '', '途中で替わる'),
 ('端末：下げない', A+'devices.tsx', "    clearFail('sync');\n", '', '途中で替わる'),
 ('戻す：下げない', A+'restore.tsx', "    clearFail('restore');\n", '', 'アカウント：戻す'),
 ('公開：下げない', A+'publish.tsx', "    clearFail('publish');\n", '', '最初から公開'),
 ('名前：下げない', A+'name-hero.tsx', "    clearFail('name');\n", '', 'ほかのタブで替わる'),
 ('退会：下げない', 'src/screens/enter/enter.tsx', "    clearFail('withdrawal');\n", '', '退会の取り消し'),
 ('ログアウト：下げない', 'src/frame/sign-out.ts', "    clearFail('sign-out');\n", '', '退会の取り消し'),
 ('ログイン：下げない', 'src/app/app.tsx', "      clearFail('login');\n", '', '答えの返らない要求'),
 ('押したままの Enter を、受ける', 'src/ui/button.tsx', "        if (event.repeat && event.key === 'Enter') event.preventDefault();\n", '', '待っているボタン'),
]

for at, (name, path, a, b, only) in enumerate(ROWS):
    if at % parts != part: continue
    old = None
    if path:
        s = open(W + path, encoding='utf-8').read()
        if s.count(a) != 1:
            print(f'!!!! {name}: {s.count(a)}', flush=True)
            continue
        old = s
        open(W + path, 'w', encoding='utf-8').write(s.replace(a, b))
    out = subprocess.run(['npm', 'run', '-s', 'look', '-w', '@eliterundb/web', '--', 'chromium', '--only', only], capture_output=True, text=True)
    if old is not None: open(W + path, 'w', encoding='utf-8').write(old)
    lines = [l[:330] for l in (out.stdout + out.stderr).split('\n') if l.startswith('合わない：') or l.startswith('確かめ ') or 'Error' in l]
    print(f'#### {name} [{only}]', flush=True)
    for one in lines[:6]: print('####   ' + one, flush=True)
