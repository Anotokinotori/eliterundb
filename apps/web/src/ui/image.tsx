import { type ReactNode, useState } from 'react';
import { cx } from './cx.ts';
import { NoImageIcon } from './icons.tsx';
import styles from './image.module.css';
import { WORDS } from './words.ts';

export type PictureProps = {
  /** 画像の場所。空のときは、届かなかったときと同じ形になる。 */
  src: string;
  /** 何の画像か。隣に同じ名前の文があるときは、空にする（読み上げが、2回にならないように）。 */
  alt: string;
  /** 縦横の比（例：'3 / 4'）。枠の大きさを、画像が届く前に決める。省くときは、className で大きさを決める。 */
  ratio?: string;
  fit?: 'cover' | 'contain';
  /** 画面の主役で、はじめから見える画像。先に取りに行く。ほかの画像は、見える所に近づいたら取りに行く。 */
  priority?: boolean;
  /** 届かなかったときに、枠に出す物。省くと、「画像なし」の印。別の Picture を渡すと、次の画像を試す。 */
  instead?: ReactNode;
  className?: string;
};

/** 画像。枠を先に取り、届いたら浮かべる。届かなかったときも、枠の大きさは変えない。 */
export function Picture(props: PictureProps) {
  // 別の画像に替わったら、届くまでを、はじめからやり直す。
  return <OnePicture key={props.src} {...props} />;
}

function OnePicture({ src, alt, ratio, fit = 'cover', priority, instead, className }: PictureProps) {
  const [state, setState] = useState<'waiting' | 'ready' | 'failed'>(src ? 'waiting' : 'failed');
  return (
    <span className={cx(styles.frame, fit === 'contain' && styles.contain, styles[state], className)} style={ratio ? { aspectRatio: ratio } : undefined}>
      <img
        // もう手元にある画像は、待たせずに出す（load の知らせが、つなぐ前に済んでいることがある）。
        ref={(img) => {
          if (img?.complete && img.naturalWidth > 0) setState('ready');
        }}
        src={src || undefined}
        alt={alt}
        loading={priority ? 'eager' : 'lazy'}
        fetchPriority={priority ? 'high' : undefined}
        decoding="async"
        draggable={false}
        onLoad={() => setState('ready')}
        onError={() => setState('failed')}
      />
      {state === 'failed' ? (
        <span className={styles.missing} role={alt ? 'img' : undefined} aria-label={alt || undefined} aria-hidden={alt ? undefined : true}>
          {instead ?? <NoImageIcon />}
        </span>
      ) : null}
    </span>
  );
}

export type SkeletonProps = {
  /** 文の行の数。字の大きさは、まわりの文と同じになる。 */
  lines?: number;
  /** 画像や面の、縦横の比。 */
  ratio?: string;
  className?: string;
};

/** 仮の表示の、1つの面か、文の数行。まわりの大きさは、本物と同じクラスで作る。 */
export function Skeleton({ lines, ratio, className }: SkeletonProps) {
  if (!lines) return <span className={cx(styles.bone, className)} style={ratio ? { aspectRatio: ratio } : undefined} aria-hidden="true" />;
  return (
    <span className={cx('block', className)} aria-hidden="true">
      {Array.from({ length: lines }, (_, i) => (
        <span key={i} className={cx(styles.bone, styles.line)} />
      ))}
    </span>
  );
}

export type PendingProps = {
  /** まだ届いていないか。 */
  pending: boolean;
  /** 仮の表示（Skeleton を、本物と同じ並びに置いたもの）。 */
  skeleton: ReactNode;
  children: ReactNode;
  className?: string;
};

/** 仮の表示から、本物へ入れ替わる所。読み上げには、読み込み中だと1回だけ伝える。 */
export function Pending({ pending, skeleton, children, className }: PendingProps) {
  return (
    <div className={className} aria-busy={pending}>
      {pending ? (
        <>
          <span role="status" className="sr-only">
            {WORDS.loading}
          </span>
          {skeleton}
        </>
      ) : (
        children
      )}
    </div>
  );
}
