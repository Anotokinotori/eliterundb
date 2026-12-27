# 試し（main に入れない）：同じ節を、くり返す。
for i in 1 2 3 4 5 6 7 8 9 10 11 12; do
  npm run -s look -w @eliterundb/web -- webkit $1 --only "$2" > "$RUNNER_TEMP/one.txt" 2>&1 || true
  grep -a "PROBE\|合わない\|確かめ [0-9]" "$RUNNER_TEMP/one.txt" | sed "s/^/OUT /"
done
