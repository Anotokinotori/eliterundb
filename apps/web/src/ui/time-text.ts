// タイムの書き方（DK-0104）。見せる桁より下は切り捨てる（まだ届いていない秒を、届いたように見せない）。

export type Digits = 0 | 1 | 2;
/** 見せる字：大きい字の部分・小さい字の部分と、読み上げる文。 */
export type TimeText = { main: string; rest: string; said: string };

const unit = (digits: Digits) => 1000 / 10 ** digits;
const two = (n: number) => String(n).padStart(2, '0');

/** 見せる桁を1とした整数から、書く。 */
function write(count: number, digits: Digits): TimeText {
  const per = 10 ** digits;
  const seconds = Math.floor(count / per);
  const [h, m, s] = [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60];
  const rest = digits ? String(count % per).padStart(digits, '0') : '';
  return {
    main: h ? `${h}:${two(m)}:${two(s)}` : `${m}:${two(s)}`,
    rest: rest && `.${rest}`,
    said: `${h ? `${h}時間` : ''}${h || m ? `${m}分` : ''}${s}秒${rest}`,
  };
}

/** 長さ。負の値は、始まるまでの残り。 */
export function timeText(ms: number, digits: Digits = 0): TimeText {
  const count = Math.floor(ms / unit(digits));
  const text = write(Math.abs(count), digits);
  return count < 0 ? { ...text, main: `−${text.main}`, said: `マイナス${text.said}` } : text;
}

/** 比べる相手との差。見えている2つの数の引き算と、いつも同じになる（元の値の差を切り捨てると、1つずれることがある）。 */
export function diffText(ms: number, from: number, digits: Digits = 0): TimeText {
  const count = Math.floor(ms / unit(digits)) - Math.floor(from / unit(digits));
  const text = write(Math.abs(count), digits);
  if (count === 0) return { ...text, main: `±${text.main}`, said: '差なし' };
  const [sign, word] = count > 0 ? ['+', 'プラス'] : ['−', 'マイナス'];
  return { ...text, main: sign + text.main, said: word + text.said };
}
