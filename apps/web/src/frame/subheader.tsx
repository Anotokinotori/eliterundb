import type { Crumb } from '@eliterundb/domain';
import { Fragment } from 'react';
import { useFirsts } from '../app/context.tsx';
import { type Here, useGivenName } from '../navigation/here.ts';
import { Link } from '../navigation/link.tsx';
import { backOf } from '../navigation/site.tsx';
import { cx } from '../ui/cx.ts';
import { ReturnIcon } from '../ui/icons.tsx';
import { FirstNote } from './first.tsx';
import styles from './frame.module.css';

/** 「← 戻る」と、パンくず（UI-DEC-0038@r5）と、初めて開いた画面の吹き出し。追従させない。 */
export function Subheader({ here, crumbs, lost, names }: { here: Here; crumbs: readonly Crumb[]; lost: string; names: ReadonlyMap<string, string> }) {
  const back = backOf(here, names);
  const name = useGivenName();
  const { note, close } = useFirsts();
  const says = note?.page === here.page ? note.says : null;
  // 名前が中身で決まるのは、番号で選んだ所。その下の画面（編集など）では、1つ上の段。
  const at = crumbs.findIndex((crumb) => crumb.one);
  const named = at >= 0 ? at : here.id === null ? -1 : crumbs.length - 1;
  const steps = here.page === null ? [{ href: '', title: lost }] : crumbs.map((crumb, i) => ({ href: crumb.href, title: i === named ? (name ?? crumb.title) : crumb.title }));
  return (
    <div className={cx(styles.sub, says !== null && styles.saying)}>
      {back ? (
        <Link to={back.href} go={(site) => site.back(back.href)} className={styles.back}>
          <ReturnIcon size="s" />
          {back.name === null ? '戻る' : `${back.name}へ戻る`}
        </Link>
      ) : null}
      <nav aria-label="現在地" className={styles.where}>
        <ol className={styles.crumbs}>
          {steps.map((step, i) => {
            const last = i === steps.length - 1;
            // 狭い幅では、起点・1つ上・いまの所を残し、あいだを「…」1つにたたむ（押すと、たたんだ先頭の段へ）。
            const folded = i > 0 && i < steps.length - 2;
            return (
              <li key={step.href} className={folded ? (i === 1 ? styles.folded : styles.gone) : undefined}>
                {last ? (
                  <span aria-current="page">{step.title}</span>
                ) : (
                  <Link to={step.href}>
                    {folded && i === 1 ? (
                      <Fragment>
                        <span className={styles.word}>{step.title}</span>
                        <span className={styles.dots} aria-hidden="true">
                          …
                        </span>
                      </Fragment>
                    ) : (
                      step.title
                    )}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      {says === null ? null : <FirstNote says={says} onClose={close} />}
    </div>
  );
}
