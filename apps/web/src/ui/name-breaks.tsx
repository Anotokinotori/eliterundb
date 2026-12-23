/**
 * 名前を、語の切れ目で折れるようにする：ひらがなのあとの、漢字とカタカナの前（現在の｜配置）と、漢字とカタカナの境目（調整｜スケジュール）。
 * word-break: auto-phrase は、Chromium にしか無く、入りきらない語を、途中で折る。置く側の CSS に、word-break: keep-all と overflow-wrap: anywhere を付ける。
 */
export function NameBreaks({ children }: { children: string }) {
  const pieces = children.replace(/[ぁ-ん、](?=[一-龠ァ-ヶ])|[一-龠々](?=[ァ-ヶ])|[ァ-ヶー](?=[一-龠])/g, '$&\n').split('\n');
  return pieces.flatMap((piece, i) => (i ? [<wbr key={i} />, piece] : piece));
}
