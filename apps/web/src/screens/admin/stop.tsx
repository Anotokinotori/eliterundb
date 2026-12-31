// 緊急停止（MOD-DEC-0004・MOD-DEC-0005・MOD-DEC-0013。DK-0203）。頭のボタンから、いっぱいに開く。
//
// - 答えが返るまで、止まったとは書かない。答えが来なければ、今を読み直して、それで決める。
// - 設定（HALT）で止めている物は、分けて見せる：ボタンでは戻せない。
import { type MouseEvent, useState } from 'react';
import type { StopName } from '@eliterundb/api-contract';
import type { ApiClient } from '../../api/client.ts';
import { useSession } from '../../app/context.tsx';
import { whenWord } from '../../frame/band-words.ts';
import { Button } from '../../ui/button.tsx';
import { cx } from '../../ui/cx.ts';
import { useFresh } from '../../ui/fresh.ts';
import { Modal } from '../../ui/modal.tsx';
import { notify } from '../../ui/notice-list.ts';
import { PageOverlay } from '../../ui/overlay.tsx';
import styles from './admin.module.css';
import { missWord, type Send, useCall, usePass, useRead } from './desk.ts';
import { HaltGuide } from './halt-guide.tsx';
import { Unread } from './parts.tsx';
import type { Miss } from './pass.ts';
import { GROUPS, heldIn, nameOf, WORDS } from './stop-words.ts';

const read = (client: ApiClient, options: Parameters<Send<never>>[1]) => client.api.admin.site.$get({}, options);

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
  const { body, miss, again, change } = useRead(read);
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
    if (reply.type === 'ok') {
      const others = (now: typeof stops) => now.filter((stop) => stop.name !== name);
      const { body: said } = reply;
      change((now) => ({ ...now, stops: 'stoppedAt' in said ? [...others(now.stops), { name, stoppedAt: said.stoppedAt }] : others(now.stops) }));
    } else if (reply.type !== 'refused') {
      const now = await again();
      done = now.type === 'ok' && now.body.stops.some((stop) => stop.name === name) === (act === 'stop');
    }
    setGoing(false);
    if (!done) return setAsked((last) => ({ ...last, miss: reply.type === 'ok' ? null : reply }));
    void askHealth(); // 頭の「停止中」と、枠も、同じ今を見る
    setAsked((last) => ({ ...last, open: false }));
    const what = `「${nameOf(name)}」を`;
    const already = reply.type === 'ok' && 'resumed' in reply.body && !reply.body.resumed;
    const kept = act === 'resume' && held.includes(name) ? '。設定の HALT でも止めているので、まだ止まったままです' : '';
    notify({ text: act === 'stop' ? `${what}止めました。次の操作から、効きます` : already ? `「${nameOf(name)}」は、もう戻してありました${kept}` : `${what}戻しました${kept}` });
  };
  const row = (name: string) => <Row key={name} name={name} at={stoppedAt(name)} held={held.includes(name)} ask={ask} />;
  // 確かめがまだか、読めないときは、ほかの止め方を、はじめから開いておく。
  const stuck = at === 'needed' || miss !== null;
  return (
    <div className={styles.board}>
      <p>止めると、次の操作から効きます。もう開いている画面は、そのまま残ります。</p>
      <ul className={styles.whole}>{row('site')}</ul>
      {miss === null ? null : <Unread what="いま止めている物" miss={miss} again={again} />}
      {held.length === 0 ? null : (
        <div className={styles.held}>
          <h3>設定（HALT）で止めている物</h3>
          <p>{held.map((name) => (name === 'later' ? 'あとでよい機能' : nameOf(name))).join('・')}</p>
          <p className={styles.note}>ここのボタンでは、戻せません。Cloudflare の画面で、Worker www の秘密 HALT から、名前を消すと、戻ります。</p>
        </div>
      )}
      {GROUPS.map(({ title, names }) => (
        <section key={title}>
          <h3 className={styles.kind}>{title}</h3>
          <ul className={styles.rows}>{names.map(row)}</ul>
        </section>
      ))}
      {lost.length === 0 ? null : <ul className={styles.rows}>{lost.map(({ name }) => row(name))}</ul>}
      <details key={String(stuck)} open={stuck} className={styles.fold}>
        <summary>ボタンで止められないとき</summary>
        <HaltGuide held={held} />
      </details>
      <Sure asked={asked} going={going} at={stoppedAt(asked.name)} held={held} close={() => going || setAsked((last) => ({ ...last, open: false }))} go={() => void go()} />
    </div>
  );
}

/** 止める物1つ。サイト全体だけは、大きく、赤く出す。 */
function Row({ name, at, held, ask }: { name: string; at: number | null; held: boolean; ask: (act: Asked['act'], name: string) => void }) {
  const fresh = useFresh(at === null ? 'stop' : 'resume');
  const press = (act: Asked['act']) => (event: MouseEvent) => fresh(event.timeStamp) || ask(act, name);
  const says = at !== null ? `${whenWord(at)} から停止中` : held ? '設定（HALT）で停止中' : null;
  return (
    <li className={cx(styles.row, says !== null && styles.off)}>
      <p className={styles.line}>
        <span className={styles.name}>{nameOf(name)}</span> {says === null ? null : <span className={styles.mark}>{says}</span>}
        {Object.hasOwn(WORDS, name) ? <span className={styles.about}>{WORDS[name as StopName].does}</span> : null}
      </p>
      <Button className={at === null && name === 'site' ? styles.stop : undefined} aria-label={`${nameOf(name)}を${at === null ? '止める' : '戻す'}`} onClick={press(at === null ? 'stop' : 'resume')}>
        {at === null ? '止める' : '戻す'}
      </Button>
    </li>
  );
}

function Sure({ asked: { open, act, name, miss }, going, at, held, close, go }: { asked: Asked; going: boolean; at: number | null; held: readonly string[]; close: () => void; go: () => void }) {
  const fresh = useFresh(open ? `${act} ${name}` : '閉じた');
  const stopping = act === 'stop';
  const why = miss === null ? null : missWord(miss);
  return (
    <Modal
      open={open}
      onClose={close}
      title={`${nameOf(name)}を${stopping ? '止めますか' : '戻しますか'}`}
      behind="stay"
      foot={
        <>
          <Button tone="ghost" aria-disabled={going} onClick={close}>
            やめる
          </Button>
          <Button className={stopping ? styles.stop : undefined} pending={going} onClick={({ timeStamp }) => fresh(timeStamp) || go()}>
            {stopping ? '止める' : '戻す'}
          </Button>
        </>
      }
    >
      <dl className={cx(styles.facts, styles.sure)}>
        <dt>何を</dt>
        <dd>{nameOf(name)}</dd>
        {stopping ? (
          <>
            <dt>だれに</dt>
            <dd>{name === 'site' ? '管理者のほかの、全員' : '使っている人の、全員'}</dd>
            <dt>どうなる</dt>
            <dd>{Object.hasOwn(WORDS, name) ? WORDS[name as StopName].does : ''}</dd>
          </>
        ) : (
          <>
            <dt>止めた時刻</dt>
            <dd>{at === null ? '' : whenWord(at)}</dd>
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
      <div role="alert">
        {why === null ? null : (
          <>
            <p className={styles.why}>{stopping ? `止まったと、確かめられませんでした。${why}` : `戻ったと、確かめられませんでした。${why}`}</p>
            {stopping ? (
              <>
                <p>急ぐときは、Cloudflare の画面で止めます。</p>
                <HaltGuide name={name} held={held} />
              </>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  );
}
