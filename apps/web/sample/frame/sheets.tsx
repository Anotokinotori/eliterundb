// 重ねて開く入れ物と、書きかけの守りの、確かめ用の中身（DK-0150・DK-0151）。表への足し方・中身の書き方の見本でもある。
// 表に足すのは、この見本の束の中だけ（サイトの表には、入らない）。
import { addressOf, SHEETS, thingKey, thingOf } from '@eliterundb/domain';
import { useState } from 'react';
import { useDevice } from '../../src/app/device.tsx';
import { tellLogin, tellStopped } from '../../src/app/gate.ts';
import { SheetGone } from '../../src/frame/says.tsx';
import { useHere, useName } from '../../src/navigation/here.ts';
import { Link, useGo } from '../../src/navigation/link.tsx';
import { SheetFoot, useOver, useSheet } from '../../src/navigation/sheet.tsx';
import type { SheetParts } from '../../src/navigation/site.tsx';
import { useUnsaved } from '../../src/navigation/unsaved.tsx';
import { Button, buttonClass } from '../../src/ui/button.tsx';
import { DRAWER_PICK } from '../../src/ui/drawer.tsx';
import { TextField } from '../../src/ui/field.tsx';
import { Segmented } from '../../src/ui/segmented.tsx';

Object.assign(SHEETS, {
  person: { title: '人の詳細', of: 'thing', steps: ['more'], side: 'right', size: 'l', behind: 'swap' },
  hunted: { title: '狩りの詳細', of: 'own', side: 'right' },
  intro: { title: 'はじめに', side: 'bottom' },
  write: { title: '書く', side: 'right', size: 's', behind: 'stay' },
  'write-below': { title: '下で書く', side: 'bottom' },
  firm: { title: '答えてから', side: 'bottom', behind: 'stay' },
  late: { title: '遅い物', side: 'right' },
  fallen: { title: '落ちる物', side: 'right' },
  gone: { title: '公開の物', of: 'public', side: 'right' },
} satisfies typeof SHEETS);

const TALL = { display: 'flex', alignItems: 'center', minHeight: 44 };
const RUN = '7b1c2d3e4f50';
const LOST = '000000000000';
const person = (n: number) => ({ name: 'person', id: thingOf(String(10000001 + n), 'Hito') });

/** 一覧と、いろいろな入れ物の入口。 */
export function People() {
  const over = useOver();
  const { sheets } = useHere();
  return (
    <>
      <h1 className="sr-only">AI相談</h1>
      <p style={{ height: 600 }}>
        <Link to={over({ name: 'write' })}>書く</Link>
      </p>
      <ol data-people style={{ maxWidth: 400 }}>
        {Array.from({ length: 30 }, (_, i) => (
          <li key={i} style={{ height: 56 }}>
            <Link to={over(person(i))} {...DRAWER_PICK} style={TALL} aria-current={sheets[0]?.id === person(i).id ? 'true' : undefined}>
              人 {i}
            </Link>
          </li>
        ))}
      </ol>
      <ul>
        {(['intro', 'write-below', 'late', 'fallen'] as const).map((name) => (
          <li key={name}>
            <Link to={over({ name })} style={TALL}>
              {SHEETS[name]?.title}
            </Link>
          </li>
        ))}
        <li>
          <Link to={over({ name: 'hunted', id: LOST })} style={TALL}>
            無い狩り
          </Link>
        </li>
        <li>
          <Link to={over({ name: 'gone', id: '0123456789ab' })} style={TALL}>
            無い公開
          </Link>
        </li>
      </ul>
      <p style={{ height: 900 }}>終わり</p>
    </>
  );
}

function Person() {
  const { id, step, stepTo, close } = useSheet();
  const over = useOver();
  const go = useGo();
  const n = Number(thingKey(id ?? '')) - 10000001;
  useName(`人 ${n} の詳細`);
  return (
    <>
      <Segmented label="面" value={step ?? 'plain'} onChange={(next) => go(stepTo(next === 'more' ? 'more' : null))} options={[{ value: 'plain', label: 'ふだん' }, { value: 'more', label: 'くわしく' }]} />
      <p data-step>{step ?? 'plain'}</p>
      <p style={{ height: 900 }}>中身 {n}</p>
      <p>
        <Link to={over({ name: 'hunted', id: RUN })}>この人の狩り</Link>
      </p>
      <p>
        <Link to={over({ name: 'intro' })}>この上に、はじめに</Link>
      </p>
      <p>
        <Link to={over({ name: 'write' })}>この上で書く</Link>
      </p>
      <Button onClick={() => tellStopped('比べる')}>止めている機能</Button>
      <Button onClick={() => tellLogin('ほかの端末との同期')}>入れ物の中の同期</Button>
      <Button
        onClick={() => {
          tellStopped('比べる');
          close();
        }}
      >
        断られたら閉じる
      </Button>
      <SheetFoot>
        <Button tone="ghost" onClick={close}>
          閉じておく
        </Button>
        <Link to={addressOf('huntHistory')} className={buttonClass()}>
          狩り履歴で開く
        </Link>
      </SheetFoot>
    </>
  );
}

function Hunted() {
  const { id } = useSheet();
  const over = useOver();
  const { catalog } = useDevice();
  if (id === LOST) return <SheetGone />;
  return (
    <>
      <p data-kept>{typeof catalog.shown()}</p>
      <p>
        <Link to={over({ name: 'write' })}>書き直す</Link>
      </p>
      <p>
        <Link to={addressOf('huntHistory')}>履歴へ</Link>
      </p>
      <Button onClick={() => tellStopped('編成')}>止めている編成</Button>
    </>
  );
}

function Intro() {
  const over = useOver();
  return (
    <p>
      <Link to={over({ name: 'hunted', id: RUN })}>はじめの狩り</Link>
    </p>
  );
}

/** 書きかけのある中身。保存し終わったら、そう言ってから、閉じる。 */
function Write() {
  const [text, setText] = useState('');
  const { close } = useSheet();
  const over = useOver();
  const saved = useUnsaved(text !== '');
  return (
    <>
      <TextField label="メモ" value={text} onChange={setText} />
      <p>
        <Link to={over({ name: 'hunted', id: RUN })}>重ねて見る</Link>
      </p>
      <p>
        <Link to={addressOf('wishes')}>祈願へ</Link>
      </p>
      <SheetFoot>
        <Button
          onClick={() => {
            saved();
            close();
          }}
        >
          保存する
        </Button>
      </SheetFoot>
    </>
  );
}

function Fallen() {
  if (globalThis.look?.broken) throw new Error('描けない');
  return <p data-fine>描けた</p>;
}

/** 画面そのものに、書きかけがある。 */
export function Writing() {
  const [text, setText] = useState('');
  const over = useOver();
  useUnsaved(text !== '');
  return (
    <>
      <h1 className="sr-only">申請</h1>
      <TextField label="書く欄" value={text} onChange={setText} />
      <p>
        <Link to={over({ name: 'intro' })}>はじめに</Link>
      </p>
      <p>
        <Link to={addressOf('wishes')}>祈願へ</Link>
      </p>
      <p>
        <Link to={`${addressOf('submit')}#same`}>同じ画面</Link>
      </p>
      <p>
        <Link to={addressOf('huntRoutes', { id: RUN })}>別の道</Link>
      </p>
    </>
  );
}

export const PARTS: SheetParts = {
  person: async () => Person,
  hunted: async () => Hunted,
  intro: async () => Intro,
  firm: async () => Intro,
  write: async () => Write,
  'write-below': async () => Write,
  late: () => import('./late-sheet.tsx').then((m) => m.LateSheet), // 分けた束
  fallen: async () => Fallen,
  gone: async () => SheetGone,
};
