# 試し（main に入れない）：出かける要求が、知らされないときの、ブラウザとのやりとりを残す。
for i in 1 2 3 4 5 6 7 8; do
  DEBUG=pw:protocol OLD=$2 npm run -s look -w @eliterundb/web -- webkit $1 --only 入口：鍵の > "$RUNNER_TEMP/one.txt" 2> "$RUNNER_TEMP/all.txt" || true
  grep -a "合わない\|確かめ [0-9]" "$RUNNER_TEMP/one.txt" | sed "s/^/OLD=$2 /"
  if grep -qa "合わない" "$RUNNER_TEMP/one.txt"; then
    grep -a "\"Target\.\|discord\|interceptWithRequest\|setInterceptionEnabled\|setBootstrapScript\|resourceTree\|getResourceTree\|loadingFailed\|navigatedWithinDocument\|frameNavigated\|goBack\|willRequestOpenWindow\|decidePolicy\|provisionalLoad\|loadingFinished" "$RUNNER_TEMP/all.txt" | cut -c1-420 > "$RUNNER_TEMP/few.txt"
    echo "FEW $(wc -l < "$RUNNER_TEMP/few.txt")"
    n=$(grep -na "login/discord" "$RUNNER_TEMP/all.txt" | head -1 | cut -d: -f1)
    echo "LOGIN at $n of $(wc -l < "$RUNNER_TEMP/all.txt")"
    sed -n "$((n > 60 ? n - 60 : 1)),$((n + 140))p" "$RUNNER_TEMP/all.txt" | cut -c1-600 | sed 's/^/PROTO /'
  fi
done
