import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from './cx.ts';
import styles from './table.module.css';

export type Column<Row> = {
  key: string;
  /** 見出し。 */
  head: string;
  cell: (row: Row) => ReactNode;
  /** 行の見出し（何の行か）になる列。1つだけ。いちばん左に置く。 */
  rowHead?: boolean;
  /** end：数字など、右にそろえる列。 */
  align?: 'end';
  /** 見出しを、目には見せない（押せる物だけの列など）。 */
  quiet?: boolean;
  /** 狭い所では、出さない。同じことが、ほかの所（開いた中など）でも分かるときだけ。 */
  wideOnly?: boolean;
};

export type TableProps<Row> = {
  /** 何の表か。読み上げの名前になる。 */
  label: string;
  columns: readonly Column<Row>[];
  rows: readonly Row[];
  rowKey: (row: Row) => string;
  /**
   * 入りきらないとき。
   * - scroll：横に送る。行の見出しは、左に留まる（既定。数字を、縦に見比べる表）。
   * - stack：狭い所では、1行を、見出しと値の組に組み替える（文の多い表）。
   */
  narrow?: 'scroll' | 'stack';
  /** 印を付ける行（いま選んでいる・自分の行など）。 */
  marked?: (row: Row) => boolean;
  className?: string;
};

/** 表（DK-0109）。並べ方を替えても、見出しと値のつながりは、読み上げに残る。 */
export function Table<Row>({ label, columns, rows, rowKey, narrow = 'scroll', marked, className }: TableProps<Row>) {
  const scroller = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ start: false, end: false });
  useEffect(() => {
    const box = scroller.current;
    if (!box) return;
    const look = () => {
      const start = box.scrollLeft > 1;
      const end = box.scrollLeft + box.clientWidth < box.scrollWidth - 1;
      setMore((was) => (was.start === start && was.end === end ? was : { start, end }));
    };
    // キーで移った物が、左に留まる列の下に隠れていたら、右の端で切れていたら、見える所まで送る（scroll-padding だけでは、少しでも枠に入っている物は、送られない）。
    const show = ({ target }: FocusEvent) => {
      if (!(target instanceof Element) || target === box || target.closest('th') || !target.matches(':focus-visible')) return;
      requestAnimationFrame(() => {
        const at = target.getBoundingClientRect();
        // 左と右に、隠れている長さ（焦点の輪の分を足す）。枠に入り切らないほど大きい物は、左から見せる。
        const left = (box.querySelector('th')?.getBoundingClientRect().right ?? 0) + 4 - at.left;
        const right = at.right + 4 - box.getBoundingClientRect().right;
        if (left > 0) box.scrollLeft -= left;
        else if (right > 0) box.scrollLeft += Math.min(right, -left);
      });
    };
    look();
    box.addEventListener('scroll', look, { passive: true });
    box.addEventListener('focusin', show);
    // 規格外：端に続きがあるかの印だけを替える
    const size = new ResizeObserver(look);
    size.observe(box);
    if (box.firstElementChild) size.observe(box.firstElementChild);
    return () => {
      box.removeEventListener('scroll', look);
      box.removeEventListener('focusin', show);
      size.disconnect();
    };
  }, []);
  const moves = more.start || more.end;
  const look = (column: Column<Row>) => cx(column.align && styles.end, column.wideOnly && styles.wide, column.rowHead && styles.first);
  // display を替えると、表の意味を外すブラウザがあるので、role を書いておく。
  return (
    <div data-start={more.start || undefined} data-end={more.end || undefined} className={cx(styles.table, narrow === 'stack' && styles.stack, className)}>
      <div ref={scroller} className={styles.scroller} {...(moves && { role: 'group', 'aria-label': label })} tabIndex={moves ? 0 : -1}>
        <table role="table" aria-label={label}>
          <thead role="rowgroup">
            <tr role="row">
              {columns.map((column) => (
                <th key={column.key} role="columnheader" scope="col" className={look(column)}>
                  {column.quiet ? <span className="sr-only">{column.head}</span> : column.head}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {rows.map((row) => (
              <tr key={rowKey(row)} role="row" aria-current={marked?.(row) || undefined}>
                {columns.map((column) => {
                  const inner = (
                    <>
                      {column.rowHead || column.quiet ? null : (
                        <span aria-hidden="true" className={styles.label}>
                          {column.head}
                        </span>
                      )}
                      <div className={styles.value}>{column.cell(row)}</div>
                    </>
                  );
                  return column.rowHead ? (
                    <th key={column.key} role="rowheader" scope="row" className={look(column)}>
                      {inner}
                    </th>
                  ) : (
                    <td key={column.key} role="cell" className={look(column)}>
                      {inner}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
