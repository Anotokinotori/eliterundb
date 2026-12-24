/**
 * 名前を、語の切れ目で折れるようにする：ひらがなのあとの、漢字とカタカナの前（現在の｜配置）、漢字とカタカナの境目（調整｜スケジュール）、
 * かっこの前と、中点・ハイフンのあと（Traveler｜（Lumine・｜水）。keep-all の WebKit は、ここで折らずに、語の途中で折る）。
 * word-break: auto-phrase は、Chromium にしか無く、入りきらない語を、途中で折る。置く側の CSS に、word-break: keep-all と overflow-wrap: anywhere を付ける。
 */
export function NameBreaks({ children }: { children: string }) {
  const pieces = children.replace(/[ぁ-ん、](?=[一-龠ァ-ヶ])|[一-龠々](?=[ァ-ヶ])|[ァ-ヶー](?=[一-龠])|[^\s（](?=（)|[・-](?=[^\s・-])/g, '$&\n').split('\n');
  return pieces.flatMap((piece, i) => (i ? [<wbr key={i} />, piece] : piece));
}
