// 緊急停止（MOD-DEC-0004・MOD-DEC-0005・MOD-DEC-0013。DK-0206）。頭のボタンから、いっぱいに開く。
//
// - 答えが返るまで、止まったとは書かない。答えが来なければ、今を読み直して、それで決める。
// - 設定（HALT）で止めている物は、分けて見せる：ボタンでは戻せない。
import { useLayoutEffect, useRef, useState } from 'react';
import type { StopName } from '@eliterundb/api-contract';
import type { ApiClient } from '../../api/client.ts';
import { useSession } from '../../app/context.tsx';
import { LOOK, POLL } from '../../app/status.ts';
import { whenWord } from '../../frame/band-words.ts';
import { Button } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { useFresh } from '../../ui/fresh.ts';
import { notify } from '../../ui/notice-list.ts';
import { PageOverlay } from '../../ui/overlay.tsx';
import styles from './admin.module.css';
import { missWord, type Send, useCall, usePass, useRead } from './desk.ts';
import { HaltGuide } from './halt-guide.tsx';
import { Sure, Unread } from './parts.tsx';
import type { Miss } from './pass.ts';
import { doesOf, GROUPS, heldIn, isWhole, listed, nameOf, offIn, WORDS } from './stop-words.ts';

/** 止めている物と、全体への知らせを読む。 */
export const readSite = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.site.$get({}, options);

export function StopWindow({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <PageOverlay open={open} onClose={onClose} title="緊急停止" behind="stay" className={styles.full}>
      <Board />
    </PageOverlay>
  );
}

/** 確かめている操作1つ。miss：押して、できなかった訳。 */
type Asked = { open: boolean; act: 'stop' | 'resume'; name: string; miss: Miss | null };

function Board() {
  const { body, miss, doubt, again, change } = useRead(readSite);
  const { at } = usePass();
  const { askHealth } = useSession();
  const call = useCall();
  const [asked, setAsked] = useState<Asked>({ open: false, act: 'stop', name: 'site', miss: null });
  const [going, setGoing] = useState(false);
  const stops = body?.stops ?? [];
  const held = body === null ? [] : heldIn(body.halt);
  const stoppedAt = (name: string) => stops.find((stop) => stop.name === name)?.stoppedAt ?? null;
  const lost = stops.filter(({ name }) => !Object.hasOwn(WORDS, name));
  const ask = (act: Asked['act'], name: string) => setAsked({ open: true, act, name, miss: null });

  const go = async () => {
    const { act, name } = asked;
    setGoing(true);
    setAsked((last) => ({ ...last, miss: null }));
    const reply =
      act === 'stop'
        ? await call((client, options) => client.api.admin.site.stop.$post({ json: { name: name as StopName } }, options), true)
        : await call((client, options) => client.api.admin.site.resume.$post({ json: { name } }, options), true);
    let done = reply.type === 'ok';
    const others = (now: typeof stops) => now.filter((stop) => stop.name !== name);
    let rest = others(stops);
    if (reply.type === 'ok') {
      const { body: said } = reply;
      change((now) => ({ ...now, stops: 'stoppedAt' in said ? [...others(now.stops), { name, stoppedAt: said.stoppedAt }] : others(now.stops) }));
    } else if (reply.type !== 'refused') {
      setAsked((last) => ({ ...last, miss: reply })); // 読み直すあいだも、ほかの止め方を出しておく
      const now = await again(reply.type === 'offline');
      if (now.type === 'ok') {
        rest = others(now.body.stops);
        done = (rest.length < now.body.stops.length) === (act === 'stop');
      }
    }
    setGoing(false);
    if (!done) return setAsked((last) => ({ ...last, miss: reply.type === 'ok' ? null : reply }));
    void askHealth(); // 頭の「停止中」と、枠も、同じ今を見る
    setAsked((last) => ({ ...last, open: false }));
    const already = reply.type === 'ok' && 'resumed' in reply.body && !reply.body.resumed;
    const what = `「${nameOf(name)}」${act === 'stop' ? 'を止めました' : already ? 'は、もう戻してありました' : 'を戻しました'}`;
    const then =
      act === 'stop'
        ? '次の操作から、効きます'
        : held.includes(name)
          ? '設定の HALT でも止めているので、まだ止まったままです'
          : held.includes('site') || rest.some((stop) => isWhole(stop.name))
            ? 'サイト全体は、まだ止まったままです'
            : `開いたままの画面は、${(isWhole(name) ? POLL : LOOK) / 60_000}分以内に戻ります`;
    notify({ text: `${what}。${then}` });
  };
  const saysOf = (name: string) => {
    const at = stoppedAt(name);
    if (at !== null) return doubt ? '前に読んだときは、停止中' : `${whenWord(at)} から停止中`;
    return held.includes(name) ? '設定（HALT）で停止中' : name === 'site' && lost.length > 0 ? 'すぐ下の名前で停止中' : null;
  };
  const row = (name: string) => <Row key={name} name={name} on={stoppedAt(name) !== null} says={saysOf(name)} ask={ask} />;
  const close = () => {
    setAsked((last) => ({ ...last, open: false }));
    if (asked.miss !== null) void again(true); // 待ちきれなかった操作が、あとから効いたかもしれない
  };
  // 確かめがまだか、読めないときは、ほかの止め方を、はじめから開いておく。
  const stuck = at === 'needed' || miss !== null;
  const off = body === null ? '' : offIn(body);
  return (
    <div className={styles.board}>
      <div>
        <p role="status" className={styles.name}>
          {body !== null && !doubt ? `いま止めている物${off === '' ? 'は、ありません。' : `：${off}`}` : miss === null ? 'いま止めている物を、読んでいます。' : 'いま止めている物は、分かりません。'}
        </p>
        <p>止めると、次の操作から効きます。もう開いている画面は、そのまま残ります。</p>
      </div>
      <ul className={styles.whole}>{['site', ...lost.map(({ name }) => name)].map(row)}</ul>
      {miss === null ? null : <Unread what="いま止めている物" miss={miss} again={again} />}
      {held.length === 0 ? null : (
        <div className={styles.held}>
          <h3>設定（HALT）で止めている物</h3>
          <p>{listed(held)}</p>
          <p className={styles.note}>ここのボタンでは、戻せません。Cloudflare の画面で、Worker www の秘密 HALT から、名前を消すと、戻ります。</p>
        </div>
      )}
      {GROUPS.map(({ title, names }) => (
        <section key={title}>
          <h3 className={styles.kind}>{title}</h3>
          <ul className={styles.rows}>{names.map(row)}</ul>
        </section>
      ))}
      <details key={String(stuck)} open={stuck} className={styles.fold}>
        <summary>ボタンで止められないとき</summary>
        <HaltGuide held={held} />
      </details>
      <Ask asked={asked} going={going} at={stoppedAt(asked.name)} held={held} close={close} go={() => void go()} />
    </div>
  );
}

/** 止める物1つ。サイト全体だけは、大きく、赤く出す。on：ボタンで止めてある。says：いま止まっている訳。 */
function Row({ name, on, says, ask }: { name: string; on: boolean; says: string | null; ask: (act: Asked['act'], name: string) => void }) {
  const act = on ? 'resume' : 'stop';
  const fresh = useFresh(act);
  const word = on ? '戻す' : '止める';
  return (
    <li className={cx(styles.row, says !== null && styles.off)}>
      <p className={styles.line}>
        <span className={styles.name}>{nameOf(name)}</span> {says === null ? null : <span className={styles.mark}>{says}</span>}
        <span className={styles.about}>{doesOf(name)}</span>
      </p>
      <Button className={!on && name === 'site' ? styles.stop : undefined} aria-label={`${nameOf(name)}を${word}`} onClick={({ timeStamp }) => fresh(timeStamp) || ask(act, name)}>
        {word}
      </Button>
    </li>
  );
}

function Ask({ asked: { open, act, name, miss }, going, at, held, close, go }: { asked: Asked; going: boolean; at: number | null; held: readonly string[]; close: () => void; go: () => void }) {
  const stopping = act === 'stop';
  const why = miss === null ? null : going ? 'いまの様子を、見に行っています。' : missWord(miss);
  const told = why === null ? null : `${stopping ? '止まった' : '戻った'}${going ? 'か、まだ分かりません' : 'と、確かめられませんでした'}。${why}${stopping ? '急ぐときは、Cloudflare の画面でも止められます。' : ''}`;
  return (
    <Sure
      open={open}
      what={`${act} ${name}`}
      title={`${nameOf(name)}を${stopping ? '止めますか' : '戻しますか'}`}
      act={stopping ? '止める' : '戻す'}
      className={stopping ? styles.stop : undefined}
      told={told}
      going={going}
      close={close}
      go={go}
    >
      <dl className={cx(styles.facts, styles.sure)}>
        <dt>何を</dt>
        <dd>{nameOf(name)}</dd>
        {stopping ? (
          <>
            <dt>だれに</dt>
            <dd>{name === 'site' ? '全員' : '使っている人の、全員'}</dd>
            <dt>どうなる</dt>
            <dd>{doesOf(name)}</dd>
          </>
        ) : (
          <>
            <dt>止めた時刻</dt>
            <dd>{at === null ? 'いまは、止まっていません' : whenWord(at)}</dd>
            <dt>戻す前に</dt>
            <dd>
              <ul className={styles.checks}>
                <li>止めることになった訳は、もう直っていますか。</li>
                <li>直した版が要るなら、もう載っていますか。</li>
                <li>戻したあと、すぐに1度使って、確かめられますか。</li>
              </ul>
            </dd>
          </>
        )}
      </dl>
      {!stopping && held.includes(name) ? <p className={styles.note}>設定の HALT でも止めています。ボタンで戻しても、止まったままです。</p> : null}
      {stopping && told !== null ? <Instead name={name} held={held} /> : null}
    </Sure>
  );
}

/** ボタンで止まらなかったときの、ほかの止め方。低い画面でも気づくように、出たら、そこまで送る。 */
function Instead({ name, held }: { name: string; held: readonly string[] }) {
  const box = useRef<HTMLDivElement>(null);
  // 波かっこで囲む：いまの Chromium の scrollIntoView は、約束（Promise）を返す。返すと、後始末の関数だと読まれる。
  useLayoutEffect(() => {
    box.current?.scrollIntoView({ block: 'start' });
  }, []);
  return (
    <div ref={box} className={styles.instead}>
      <p className={styles.why}>Cloudflare の画面での止め方</p>
      <HaltGuide name={name} held={held} />
    </div>
  );
}
