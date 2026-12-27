# 試し（main に入れない）：束を待たずに出かける形を、くり返す。
for i in 1 2 3 4 5 6 7 8; do
  OLD=1 npm run -s look -w @eliterundb/web -- webkit $1 --only 入口：鍵の > "$RUNNER_TEMP/one.txt" 2>&1 || true
  grep -a "合わない\|確かめ [0-9]" "$RUNNER_TEMP/one.txt" | sed "s/^/OLD=1 /"
done
