import { addressOf } from '@eliterundb/domain';
import { useState } from 'react';
import { useNeedLogin, useStatus } from '../../src/app/context.tsx';
import { tellApp, tellLogin, tellStopped } from '../../src/app/gate.ts';
import { Link } from '../../src/navigation/link.tsx';
import { useUnsaved } from '../../src/navigation/unsaved.tsx';
import { Button } from '../../src/ui/button.tsx';
import { TextField } from '../../src/ui/field.tsx';
import { notify } from '../../src/ui/notice-list.ts';
import { Popover } from '../../src/ui/popover.tsx';

/** いま知っていること（ログイン・止めている物）。答えが届いて、画面に入ったかを、確かめが見る。 */
function Known() {
  const { session, stops } = useStatus();
  return (
    <p data-known hidden>
      {session.state} {stops}
    </p>
  );
}

/** ログインや、PCのアプリの要ることを、押す画面。 */
export function Use() {
  const needLogin = useNeedLogin();
  const [saved, setSaved] = useState(0);
  const [memo, setMemo] = useState('');
  const [title, setTitle] = useState('');
  const [small, setSmall] = useState('');
  useUnsaved(memo !== '');
  return (
    <div>
      <h1>使う</h1>
      <div style={{ height: 1000 }} />
      <Button onClick={() => needLogin('ほかの端末との同期') && setSaved(saved + 1)}>同期する</Button>
      <Button onClick={() => tellLogin('ほかの端末との同期')}>断られた</Button>
      <Button onClick={() => tellApp('聖遺物のスキャン')}>スキャンする</Button>
      <Button onClick={() => tellStopped('比べる')}>比べる</Button>
      <p>
        <Link
          to={addressOf('submit')}
          onClick={(event) => {
            if (!needLogin('記録の申請')) event.preventDefault();
          }}
        >
          申請へ
        </Link>
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          needLogin('記録の申請');
        }}
      >
        <TextField label="題" value={title} onChange={setTitle} />
        <Button type="submit">送る</Button>
      </form>
      <p data-saved>{saved}</p>
      <Known />
      <TextField label="メモ" value={memo} onChange={setMemo} />
      <Popover trigger={<Button>小窓</Button>} title="小窓の題">
        <TextField label="小窓の欄" value={small} onChange={setSmall} />
      </Popover>
      <Button onClick={() => notify({ tone: 'fail', key: 'sample', text: '送れませんでした' })}>送れない</Button>
      <div style={{ height: 1000 }} />
    </div>
  );
}
