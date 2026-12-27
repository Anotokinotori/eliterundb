import { addressOf } from '@eliterundb/domain';
import { Link } from '../../src/navigation/link.tsx';

/** 分けた束の中身。「狩りの詳細」と同じ所へのリンクを持つ（この上に「狩りの詳細」を重ねて、中身があとから届く場面で使う）。 */
export const LateSheet = () => (
  <>
    <p data-late-sheet>分けた束の中身</p>
    <p>
      <Link to={addressOf('huntHistory')}>こちらからも履歴へ</Link>
    </p>
  </>
);
