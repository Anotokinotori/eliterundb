// 敵の種類の分けを、見くらべる面（MOD-DEC-0015。DK-0225）。左に、いまの地図に出ているもの。右に、決めたあと。同じ種類は、どの幅でも、同じ段に並ぶ。
import { memo, type MouseEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useClient } from '../../app/context.tsx';
import { whenWord } from '../../frame/band-words.ts';
import { Waiting } from '../../frame/says.tsx';
import { Button } from '../../ui/button.tsx';
import { useFresh } from '../../ui/fresh.ts';
import { OpenBelowIcon } from '../../ui/icons.tsx';
import { notify } from '../../ui/notice-list.ts';
import styles from './admin.module.css';
import { CARD, useStill } from './desk.ts';
import { KindMap, type NoMap } from './kind-map.ts';
import { fateOf, type Group, groupsOf, type Live, nameOf, type Row, SAID, type Said, totalsOf, wordOf } from './kind-rows.ts';
import type { KindsProps } from './kinds.tsx';

const NO_MAP: Record<NoMap, string> = { stopped: '地図の配信を止めているので、', nowhere: '地図のデータの置き場所が、まだ無いので、', unread: '地図のデータを読めなかったので、' };

/** いまの地図を読む。turn：届かなかった絵を、頼み直すたびに、増える。 */
function useMap() {
  const client = useClient();
  const [now, setNow] = useState<{ readonly live: Live | null; readonly why: NoMap | null; readonly map: KindMap } | null>(null);
  const [turn, setTurn] = useState(0);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let over = false;
    const map = new KindMap({ client });
    const quit = map.subscribe(() => setTurn((was) => was + 1));
    void map.read().then((got) => over || setNow(typeof got === 'string' ? { live: null, why: got, map } : { live: got, why: null, map }));
    return () => {
      over = true;
      quit();
      map.close();
    };
  }, [client, tries]);
  const again = () => {
    setNow(null);
    setTries((was) => was + 1);
  };
  return { now, turn, again };
}

export function KindsCard(props: KindsProps) {
  const { now, turn, again } = useMap();
  if (now !== null) return <Compare {...props} {...now} turn={turn} again={again} />;
  return (
    <div className={styles.reading}>
      <p>いまの地図を読んでいます</p>
      <Waiting />
    </div>
  );
}

type CompareProps = KindsProps & { live: Live | null; why: NoMap | null; map: KindMap; turn: number; again: () => void };
function Compare({ body, picks, setPicks, doing, decide, close, isChanged, live, why, map, turn, again }: CompareProps) {
  const { stamp } = body;
  const fresh = useFresh(stamp);
  const staying = useStill();
  // 前に出したときから替わっていれば、いつ替わっても（地図を読み直すあいだ・ほかの1件を開いているあいだも）、出したときに、そう言う。
  useEffect(() => {
    if (isChanged(body)) notify({ tone: 'fail', key: CARD, still: staying(), text: '敵の種類の案か、決めてあるものが、変わりました。もう1度見くらべてから、押してください。選び直した分は、残してあります。' });
  }, [isChanged, body, staying]);
  const groups = useMemo(() => groupsOf(body, live), [body, live]);
  const rows = groups.flatMap((group) => group.rows);
  const saidOf = (row: Row): Said => {
    const pick = picks.get(row.id);
    return pick?.name === row.name ? pick.said : (row.choice?.first ?? null); // 名前が替わっていれば、別の物かもしれないので、選び直した分は使わない
  };
  const totals = totalsOf(rows, saidOf);
  /** 全部を、選び直す。undefined：選び直した分にしない（あとで案が変わったら、変わった案になる）。 */
  const fill = (to: (id: string, choice: NonNullable<Row['choice']>) => Said | undefined) =>
    setPicks(() => new Map(rows.flatMap(({ id, name, choice }) => {
      const said = choice === null ? undefined : to(id, choice);
      return said === undefined ? [] : [[id, { name, said }] as const];
    })));
  const choose = useCallback((row: Row, said: Said) => setPicks((was) => new Map(was).set(row.id, { name: row.name, said })), [setPicks]);
  const press = ({ timeStamp }: MouseEvent) => {
    if (doing || fresh(timeStamp)) return;
    decide(stamp, Object.fromEntries(rows.flatMap((row) => (row.choice === null ? [] : [[row.id, saidOf(row)]]))));
  };
  const { before: earlier } = body;
  const shown = (i: 0 | 1) => live !== null && <p>{`${totals.kinds[i]}種類・印 ${totals.marks[i].toLocaleString('ja-JP')}${i === 1 && totals.returns > 0 ? ' 以上' : ''}`}</p>;
  const facts = [
    body.at === null ? 'まだ、1度も決めていません。' : `さいごに決めたのは、${whenWord(body.at)}。`,
    live !== null && live.record.used === null && '地図のデータを作る道具の記録が、読めませんでした。公式の区分と、さいごに決めたものが、もう地図に出ているかは、分かりません。',
    live?.record.used && body.at !== null && live.record.used.at !== body.at && 'さいごに決めたものは、まだ地図に出ていません（左は、その前の様子です）。',
    rows.some(({ isAbsent }) => isAbsent) && `「出ていない」は、いまの地図のデータに無い種類です。${live?.record.used === null ? '外してあるのかは、分かりません。' : '何を選んでも、いまの地図は変わりません。'}`,
  ].filter((fact) => fact !== false && fact !== null && fact !== undefined);
  return (
    <div className={styles.compare}>
      {why === null ? null : (
        <p className={styles.miss}>
          <span>{NO_MAP[why]}絵と印の数は、出ません。名前で見くらべて、決められます。</span>
          {why === 'nowhere' ? null : (
            <Button size="s" aria-disabled={doing} onClick={() => doing || again()}>
              地図を読み直す
            </Button>
          )}
        </p>
      )}
      <p className={styles.note}>{facts.join('')}</p>
      <div className={styles.seen}>
        <div className={styles.heads}>
          <div>
            <p>いまの地図</p>
            {shown(0)}
          </div>
          <div>
            <p>決めたあと</p>
            {shown(1)}
            <p>{`外れる ${totals.leaves}・また出る ${totals.returns}`}</p>
          </div>
        </div>
        {groups.map(({ title, rows }: Group) => (
          <section key={title} aria-label={title} className={styles.group}>
            <h2>
              {title} {rows.length}種類
            </h2>
            <ul>
              {rows.map((row) => (
                <Pair key={row.id} row={row} said={saidOf(row)} turn={turn} map={live && map} doing={doing} choose={choose} />
              ))}
            </ul>
          </section>
        ))}
      </div>
      <div className={styles.acts}>
        <Button className={styles.approve} pending={doing} onClick={press}>
          この分けに決める
        </Button>
        <p className={styles.note}>並んでいるものの全部が、右のとおりに決まります。地図に出るのは、次の更新（毎週）です。あとから、決め直せます。</p>
        <Button size="s" tone="quiet" aria-disabled={doing} onClick={() => doing || fill((_, { first, proposed }) => (first === proposed ? undefined : proposed))}>
          案のとおりに、選び直す
        </Button>
        {earlier === null ? null : (
          <Button size="s" tone="quiet" aria-disabled={doing} onClick={() => doing || fill((id) => earlier[id] ?? null)}>
            1つ前の決め方に、選び直す
          </Button>
        )}
        {close === null ? null : (
          <Button size="s" tone="quiet" aria-disabled={doing} onClick={() => doing || close()}>
            決め直すのをやめる
          </Button>
        )}
      </div>
    </div>
  );
}

const FATES = { leaves: '外れる', returns: 'また出る' } as const;
type PairProps = { row: Row; said: Said; turn: number; map: KindMap | null; doing: boolean; choose: (row: Row, said: Said) => void };
/** 1つの種類の、いまと、決めたあと。右は、面の全部が、分けを選ぶ欄。 */
const Pair = memo(function Pair({ row, said, turn, map, doing, choose }: PairProps) {
  const { on, choice, left, notes } = row;
  const fate = fateOf(row, said);
  const name = row.name === '' ? `名前なし（番号 ${row.id}）` : row.name;
  const isThere = choice === null || choice.shownAs(said);
  return (
    <li>
      <div className={styles.before}>
        {map === null ? null : <Face path={on?.picture ?? null} turn={turn} map={map} />}
        <div>
          <p className={styles.name}>{name}</p>
          <p className={styles.about}>{on === null ? left : `${left}・印 ${on.marks}`}</p>
          {notes.map((note) => (
            <p key={note} className={styles.hint}>
              {note}
            </p>
          ))}
        </div>
      </div>
      <div className={styles.after} data-fate={fate}>
        {map === null ? null : <Face path={on?.picture ?? null} turn={turn} map={map} isGone={!isThere} />}
        <div>
          <p aria-hidden="true" className={styles.name}>
            {name}
          </p>
          {choice === null ? (
            <p className={styles.about}>そのまま</p>
          ) : (
            <p aria-hidden="true" className={styles.choice}>
              {wordOf(said)}
              <OpenBelowIcon size="s" />
            </p>
          )}
          <p className={styles.fate}>
            {fate === 'stays' ? null : <b>{FATES[fate]}</b>}
            {choice === null || said === choice.proposed ? null : choice.proposed === null ? '案は、なし' : `案は、${nameOf(choice.proposed)}`}
          </p>
        </div>
        {choice === null ? null : (
          <select aria-label={`${name}の分け`} value={said ?? ''} disabled={doing} onChange={({ target }) => choose(row, SAID.find((one) => (one.said ?? '') === target.value)?.said ?? null)}>
            {SAID.map((one) => (
              <option key={one.name} value={one.said ?? ''}>
                {wordOf(one.said)}
              </option>
            ))}
          </select>
        )}
      </div>
    </li>
  );
});

/** 敵の絵。届くまでも、届かないときも、枠は同じ大きさ。 */
function Face({ path, turn, map, isGone = false }: { path: string | null; turn: number; map: KindMap; isGone?: boolean }) {
  const self = useRef<HTMLCanvasElement>(null);
  const [isLost, setLost] = useState(false);
  useEffect(() => {
    if (path === null) return undefined;
    let over = false;
    void map.picture(path).then((picture) => {
      const canvas = self.current;
      if (over || canvas === null) return;
      setLost(picture === null);
      if (picture === null) return;
      [canvas.width, canvas.height] = [picture.width, picture.height];
      canvas.getContext('2d')?.drawImage(picture, 0, 0);
    });
    return () => void (over = true);
  }, [path, turn, map]);
  return (
    <span className={styles.face} data-gone={isGone || undefined}>
      <canvas ref={self} width={1} height={1} aria-hidden="true" />
      {path === null || isLost ? <small>{path === null ? '絵なし' : '絵が届かず'}</small> : null}
    </span>
  );
}
