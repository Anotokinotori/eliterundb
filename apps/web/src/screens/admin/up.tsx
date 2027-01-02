// 1つ手前の面へ。
import { withoutHash } from '../../navigation/fresh.ts';
import { useHere } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import { BackIcon } from '../../ui/icons.tsx';
import styles from './admin.module.css';

/** 履歴の1つ前が、その面なら、そこへ戻る（見ていた位置も、前のまま）。違えば、ふつうのリンクと同じ。 */
export function Up({ to, name }: { to: string; name: string }) {
  const { depth, from } = useHere();
  const isBefore = depth > 0 && from !== null && withoutHash(from) === to;
  return (
    <p className={styles.up}>
      <Link to={to} go={(site) => (isBefore ? site.back(to) : site.go(to))}>
        <BackIcon size="s" />
        {name}
      </Link>
    </p>
  );
}
