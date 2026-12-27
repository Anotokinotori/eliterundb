import { addressOf } from '@eliterundb/domain';
import { generate } from 'lean-qr';
import { useState } from 'react';
import { Fold } from './fold.tsx';
import styles from './sync.module.css';

/** 四角の数で数えた、まわりの余白（読み取りに要る幅）。 */
const QUIET = 4;

/** 黒い四角の並びを、1つの線の形にする（横に続く分は、1本に）。 */
export function qrPath(text: string): { size: number; path: string } {
  const code = generate(text);
  let path = '';
  for (let y = 0; y < code.size; y++) {
    for (let x = 0; x < code.size; x++) {
      if (!code.get(x, y)) continue;
      const from = x;
      while (code.get(x + 1, y)) x++;
      path += `M${from + QUIET} ${y + QUIET}h${x + 1 - from}v1H${from + QUIET}z`;
    }
  }
  return { size: code.size + QUIET * 2, path };
}

/** PC で見ているとき：スマホを、同じアカウントにつなぐ手順（DATA-DEC-0004）。QR に入れるのは、サイトの住所だけ（鍵も、番号も、入れない。DK-0077）。 */
export function PhoneGuide({ linked }: { linked: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <Fold title="スマホでも使う" label="スマホをつなぐ" open={open} setOpen={setOpen}>
      <Steps linked={linked} />
    </Fold>
  );
}

function Steps({ linked }: { linked: boolean }) {
  const href = `${location.origin}${addressOf('account')}`;
  const { size, path } = qrPath(href);
  return (
    <div className={styles.guide}>
      <svg role="img" aria-label="このサイトの住所のQRコード" viewBox={`0 0 ${size} ${size}`} className={styles.qr}>
        <path d={path} />
      </svg>
      <ol className={styles.steps}>
        {linked ? null : <li>先に、このPCをつなぐ</li>}
        <li>
          スマホで、QRコードを読んで開く<span className={styles.address}>{href.replace(/^https?:\/\//, '')}</span>
        </li>
        <li>このPCと同じDiscordでログインする</li>
        <li>「このスマホをつなぐ」を押す</li>
      </ol>
    </div>
  );
}
