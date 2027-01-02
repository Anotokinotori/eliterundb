// 記録・利用者（MOD-DEC-0001・MOD-DEC-0006。DK-0231〜）。探す → 1人 → 1件と、奥へ進む。
//
// - どの面も、この1つの画面の `?` で、住所を持つ（spot.ts の recordsAt）。奥の面を出しているあいだ、手前の面は、隠して残す：戻ると、探した言葉・読み足した分・位置が、そのまま。
// - 1件で済んだことは、手前の面の、手元の分にも映す（dids.ts）。また前に出たときは、読み直す。
// - はじめの面の中は、切り替えで分ける（LISTS）。種類を足すときは、そこに足す。
import { type ReactNode, useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ApiClient } from '../../api/client.ts';
import { dayOver } from '../../app/status.ts';
import { Waiting } from '../../frame/says.tsx';
import { useHere } from '../../navigation/here.ts';
import { Link } from '../../navigation/link.tsx';
import { useUnsaved } from '../../navigation/unsaved.tsx';
import { Button } from '../../ui/button.tsx';
import { SearchField } from '../../ui/field.tsx';
import { useCatch } from '../../ui/hand-off.ts';
import { SteadyList } from '../../ui/steady-list.tsx';
import styles from './admin.module.css';
import { type Send, useRead } from './desk.ts';
import { type Dids, useDids, useReturn } from './dids.ts';
import { type Entry, isOtherFilm, sieveOf } from './find.ts';
import { WithGame } from './game.tsx';
import { dayWord } from './log-words.ts';
import { Desk, Unread } from './parts.tsx';
import { factsOf, momentWord } from './record-words.ts';
import { Single } from './record.tsx';
import { exact } from './request-words.ts';
import { type Draft, Person } from './runner.tsx';
import { type Lack, useShown } from './shown.ts';
import { codeIn, recordsAt } from './spot.ts';

export const Records = () => (
  <Desk>
    <WithGame>
      <All />
    </WithGame>
  </Desk>
);

/** はじめの面の、分け方。 */
const LISTS = [
  { list: undefined, name: '載っている記録を探す' },
  { list: 'hidden', name: '隠してある人' },
] as const;

function All() {
  const { query, href, depth } = useHere();
  const { list, runner, record } = query;
  const dids = useDids();
  /** 名前の書きかけ：走者の番号ごと。ほかの面へ行って、戻っても、残る。 */
  const [drafts, setDrafts] = useState<ReadonlyMap<string, Draft>>(new Map());
  const write = useCallback((id: string, draft: Draft | null) => setDrafts((was) => (draft === null ? new Map([...was].filter(([key]) => key !== id)) : new Map(was).set(id, draft))), []);
  useUnsaved([...drafts.values()].some(({ now, from }) => now.ja !== from.ja || now.romaji !== from.romaji));

  const face = record !== undefined ? `record.${record}` : runner !== undefined ? `runner.${runner}` : 'list';
  const page = useRef<HTMLDivElement>(null);
  /** いま前に出ている面。 */
  const front = useRef<HTMLElement | null>(null);
  useCatch(page, front);
  const last = useRef({ face, depth, href });
  useLayoutEffect(() => {
    front.current = page.current?.querySelector<HTMLElement>(':scope > section:not([hidden])') ?? null;
    const was = last.current;
    last.current = { face, depth, href };
    if (was.face === face) return;
    // 戻ったら、行った先へのリンクに（位置は、枠が戻す）。進んだら、新しい面の頭から。
    const from = depth < was.depth ? [...(front.current?.querySelectorAll<HTMLElement>('a[href]') ?? [])].find((link) => link.getAttribute('href') === was.href) : undefined;
    if (depth >= was.depth) window.scrollTo(0, 0);
    (from ?? front.current)?.focus({ preventScroll: true });
  }, [face, depth, href]);

  return (
    <div ref={page} className={styles.page}>
      <Face shown={face === 'list'} label="記録・利用者">
        <h1 className={styles.title}>記録・利用者</h1>
        <nav aria-label="一覧の種類" className={`${styles.tabs} ${styles.lists}`}>
          {LISTS.map((one) => (
            <Link key={one.name} to={recordsAt({ list: one.list })} replace className={styles.tab} aria-current={one.list === list ? 'true' : undefined}>
              {one.name}
            </Link>
          ))}
        </nav>
        <div hidden={list !== undefined}>
          <Find active={face === 'list' && list === undefined} dids={dids} />
        </div>
        {list === 'hidden' ? <Hidden active={face === 'list'} /> : null}
      </Face>
      {runner === undefined ? null : (
        <Face key={`runner.${runner}`} shown={record === undefined} label="走者の記録">
          <Person id={runner} spot={{ list }} active={record === undefined} dids={dids} draft={drafts.get(runner) ?? null} write={write} />
        </Face>
      )}
      {record === undefined ? null : (
        <Face key={`record.${record}`} shown label="1件の記録">
          <Single id={record} spot={{ list, runner }} dids={dids} />
        </Face>
      )}
    </div>
  );
}

/** 重ねて残す面の1つ。 */
const Face = ({ shown, label, children }: { shown: boolean; label: string; children: ReactNode }) => (
  <section hidden={!shown} tabIndex={-1} aria-label={label} className={styles.layer}>
    {children}
  </section>
);

// ---- 載っている記録を探す ----
/** 1度に出す行の数。 */
const ROWS = 50;
const lackWord = (lack: Lack): string => {
  if (lack.type === 'moving') return '読んでいるあいだに、一覧が替わり続けました。';
  if (lack.type === 'busy') return dayOver(lack.retryAfterMs) ? '1日の枠が尽きています。戻るのは、朝9時ごろです。' : '混んでいます。';
  if (lack.type === 'offline') return '答えが来ませんでした。';
  return { maintenance: 'サイトを止めているあいだは、読めません。', 'feature-stopped': '公開記録を止めているあいだは、読めません。', 'not-admitted': '入室の許可が無いアカウントでは、読めません。' }[lack.code as string] ?? '';
};

function Find({ active, dids }: { active: boolean; dids: Dids }) {
  const [typed, setTyped] = useState('');
  const sieve = useMemo(() => sieveOf(typed), [typed]);
  const { entries, whole, reading, miss, again } = useShown(active, sieve !== null, dids);
  const found = useMemo(() => (sieve === null ? entries : entries.filter(sieve)), [sieve, entries]);
  /** 出す行の数。言葉が替わったら、はじめから。 */
  const [room, setRoom] = useState({ typed, rows: ROWS });
  if (room.typed !== typed) setRoom({ typed, rows: ROWS });
  const code = codeIn(typed);
  const shown = found.slice(0, room.rows);
  const isOver = whole && !reading;
  const said = sieve === null ? `新しく載った順に、${shown.length}件を出しています` : found.length > 0 ? `${found.length}件${isOver ? '' : '。まだ、古い分を読んでいます'}` : isOver ? '載っている記録には、ありません。隠してある記録は「隠してある人」か、記録の番号から開けます' : '';
  return (
    <>
      <SearchField label="走者の名前・タイム・動画・記録の番号" value={typed} onChange={setTyped} className={styles.find ?? ''} />
      {code === null ? null : (
        <p className={styles.does}>
          <Link to={recordsAt({ record: code })} className={styles.link}>{`番号 ${code} の記録を開く`}</Link>
          <Link to={recordsAt({ runner: code })} className={styles.link}>{`番号 ${code} の走者を開く`}</Link>
        </p>
      )}
      {isOtherFilm(typed) ? <p className={styles.note}>YouTube でない動画は、住所では探せません。走者の名前か、タイムで探してください。</p> : null}
      {miss === null ? null : (
        <div className={styles.miss}>
          <p>{`載っている記録を、${entries.length > 0 ? '全部は' : ''}読めませんでした。${lackWord(miss)}記録と走者の番号・「隠してある人」・運用の「操作の履歴」からは、開けます。`}</p>
          <Button size="s" pending={reading} onClick={() => void again()}>
            もう一度
          </Button>
        </div>
      )}
      <p role="status" className={styles.note}>
        {miss === null || found.length > 0 ? said : ''}
      </p>
      {reading && found.length === 0 ? <Waiting /> : null}
      <SteadyList aria-label="載っている記録" className={styles.rows}>
        {shown.map(({ record }) => (
          <Listed key={record.id} record={record} />
        ))}
      </SteadyList>
      {found.length <= room.rows ? null : (
        <Button tone="quiet" onClick={() => setRoom({ typed, rows: room.rows + ROWS })}>
          {`続きを出す（あと ${found.length - room.rows}件）`}
        </Button>
      )}
    </>
  );
}
function Listed({ record: { id, runners, publishedAt, source, summary } }: { record: Entry['record'] }) {
  const [first] = runners;
  return (
    <li className={styles.row}>
      <p className={styles.line}>
        <Link to={recordsAt({ record: id })} className={`${styles.link} ${styles.name}`}>
          <bdi>{first?.name.ja ?? '名前なし'}</bdi>
          {`　${exact(summary.totalMs)}`}
        </Link>{' '}
        <span className={styles.about}>{[factsOf(summary), `${dayWord(publishedAt)}に載った`, source !== null && 'speedrun.com から'].filter((word) => word !== false).join('・')}</span>
      </p>
      {first === undefined ? null : (
        <Link to={recordsAt({ runner: first.id })} aria-label={`${first.name.ja}の全部の記録`} className={styles.link}>
          この人の全部
        </Link>
      )}
    </li>
  );
}

// ---- 隠してある人 ----
const readHidden = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.runners.hidden.$get({}, options);

function Hidden({ active }: { active: boolean }) {
  const { body, miss, again } = useRead(readHidden);
  useReturn(active, again);
  return (
    <>
      <p className={styles.note}>隠してある記録のある人です。最後に隠したのが新しい順に並びます。本人が取り下げた記録は、数えません。</p>
      {miss === null ? null : <Unread what="隠してある人の一覧" miss={miss} again={again} />}
      {body === null ? (
        miss === null ? <Waiting /> : null
      ) : body.runners.length === 0 ? (
        <p className={styles.none}>隠してある記録は、ありません</p>
      ) : (
        <>
          <p role="status" className={styles.note}>
            {body.total > body.runners.length ? `${body.total}人のうち、新しいほうから ${body.runners.length}人を出しています` : `${body.total}人`}
          </p>
          <SteadyList aria-label="隠してある人" className={styles.rows}>
            {body.runners.map(({ runner, accountId, hidden, latest, nameOutdated }) => (
              <li key={runner.id} className={styles.row}>
                <p className={styles.line}>
                  <Link to={recordsAt({ list: 'hidden', runner: runner.id })} className={`${styles.link} ${styles.name}`}>
                    <bdi>{runner.name.ja}</bdi>
                  </Link>{' '}
                  <span className={styles.about}>{[`隠してある記録 ${hidden}件`, `最後に隠したのは ${momentWord(latest)}`, accountId === null && 'アカウントなし'].filter((word) => word !== false).join('・')}</span>
                  {nameOutdated === false ? null : <span className={styles.mark}>{nameOutdated ? '　名前が、直す前のものに戻っています' : '　名前が、直す前のものに戻っているかは、分かりません'}</span>}
                </p>
              </li>
            ))}
          </SteadyList>
        </>
      )}
    </>
  );
}
