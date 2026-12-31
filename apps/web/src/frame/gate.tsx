// 使おうとした、その場の案内（UI-DEC-0034・MOD-DEC-0014。DK-0165）。何を言うかは app/gate.ts。
import { addressOf } from '@eliterundb/domain';
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useEntrance, useMade, useSession, useSignIn, useStatus } from '../app/context.tsx';
import { gate } from '../app/gate.ts';
import { leaving as question } from '../navigation/leaving.ts';
import { Link } from '../navigation/link.tsx';
import { Button, buttonClass } from '../ui/button.tsx';
import { restSoon } from '../ui/hand-off.ts';
import { useTouchOnly } from '../ui/media.ts';
import { Modal } from '../ui/modal.tsx';

type Words = { title: string; body: ReactNode; foot?: ReactNode };

/** 窓は、いつも1つ。言うことが替わったら（ログインを押したら、止めてあった、など）、重ねずに、中身を替える。 */
export function GateWindow() {
  const now = useSyncExternalStore(gate.subscribe, gate.shown);
  const { session, askSession } = useSession();
  const { features } = useStatus();
  const inside = useEntrance().door === 'inside';
  const { start, leaving } = useSignIn(now);
  const made = useMade();
  const touchOnly = useTouchOnly();
  const [asking, setAsking] = useState(false);
  // 案内を出しているあいだに、ログインが済んだ（ほかのタブで）。
  const loggedIn = session.state === 'in';
  useEffect(() => {
    if (loggedIn && gate.shown()?.why === 'login') gate.drop();
  }, [loggedIn]);

  /** 案内から、画面を移った。 */
  const went = useRef(false);

  const later = (
    <Button tone="ghost" onClick={gate.close}>
      あとで
    </Button>
  );
  const shut = <Button onClick={gate.close}>閉じる</Button>;
  const words = (): Words => {
    if (now === null) return { title: '', body: null };
    const { why, what } = now;
    if (why === 'stopped') return { title: `${what}はメンテナンス中です`, body: inside ? 'ほかの機能は、ふだんどおり使えます。' : '時間をおいて、もう一度、押してください。' };
    if (why === 'login') {
      const title = `${what}には、ログインが要ります`;
      if (features.includes('login')) return { title, body: 'ログインは、いまメンテナンス中です。', foot: shut };
      if (session.state === 'unknown') {
        const ask = () => {
          setAsking(true);
          void askSession().finally(() => setAsking(false));
        };
        return {
          title,
          body: 'いまは、つながりません。',
          foot: (
            <>
              {later}
              <Button pending={asking} onClick={ask}>
                もう一度
              </Button>
            </>
          ),
        };
      }
      return {
        title,
        body: 'Discord でログインすると、この画面に戻ります。',
        foot: (
          <>
            {later}
            <Button tone="main" pending={leaving} onClick={() => void start()}>
              ログイン
            </Button>
          </>
        ),
      };
    }
    const title = `${what}は、PCのアプリで行います`;
    if (!made('app')) return { title, body: 'アプリは、まだ配っていません。', foot: shut };
    if (touchOnly) return { title, body: 'スマホとタブレットでは使えません。PCでこのサイトを開くと、アプリの入れ方を見られます。', foot: shut };
    return {
      title,
      body: 'PCにアプリを入れると、使えるようになります。',
      foot: (
        <>
          {later}
          {/* 先に閉じる：書きかけがあれば、消してよいかを尋ねる窓が、このあとに出る。 */}
          <Link to={addressOf('app')} onClick={gate.drop} went={() => (went.current = true)} className={buttonClass()}>
            入れ方を見る
          </Link>
        </>
      ),
    };
  };
  const { title, body, foot } = words();
  return (
    <Modal
      open={now !== null}
      onClose={gate.close}
      title={title}
      foot={foot}
      contentKey={now ? `${now.why} ${now.what}` : ''}
      focusAfter={() => {
        // 閉じる動きが終わってから呼ばれることがある（Firefox で起きた）。着いた画面・書きかけを尋ねる窓に置いた焦点を、奪わない。
        const placed = went.current || question.shown() !== null;
        went.current = false;
        if (placed) return false;
        const from = gate.from();
        if (from) return from;
        restSoon(); // 借りた部品に任せると、下に残っている入れ物の、後ろの物を選ぶことがある
        return false;
      }}
    >
      {body}
    </Modal>
  );
}
