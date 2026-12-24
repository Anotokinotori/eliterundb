import { addressOf } from '@eliterundb/domain';
import { useEffect, useState } from 'react';
import { useDevice } from '../../src/app/device.tsx';
import { useHere, useName } from '../../src/navigation/here.ts';
import { Link, useGo } from '../../src/navigation/link.tsx';
import { Button } from '../../src/ui/button.tsx';

/** 確かめが、ページを開く前に置く、仕掛け。 */
declare global {
  var look: { slow?: number; broken?: boolean } | undefined;
}

/** 指で押せる高さ。クラスは、src/ にある物だけが効くので、ここには書かない。 */
const TALL = { display: 'flex', alignItems: 'center', minHeight: 44 };

const idOf = (n: number) => `r${String(n).padStart(11, '0')}`;

/** 長い一覧。`slow` なら、中身が、あとから届く（はじめは、少しだけ流れる、短いページ）。 */
export function Rows() {
  const [ready, setReady] = useState(!globalThis.look?.slow);
  useEffect(() => {
    const timer = setTimeout(() => setReady(true), globalThis.look?.slow ?? 0);
    return () => clearTimeout(timer);
  }, []);
  return (
    <>
      <h1 className="sr-only">ホーム</h1>
      {ready ? (
        <ol data-rows>
          {Array.from({ length: 80 }, (_, i) => (
            <li key={idOf(i)}>
              <Link to={addressOf('record', { id: idOf(i) })} style={TALL}>
                記録 {i}
              </Link>
            </li>
          ))}
        </ol>
      ) : (
        <p style={{ height: 1400 }}>まだ</p>
      )}
    </>
  );
}

/** 名前が、中身で決まる画面。 */
export function Far() {
  const { id } = useHere();
  const go = useGo();
  const [first] = useState(id);
  const n = Number(id?.slice(1));
  useName(`記録 ${n}`);
  return (
    <div>
      <h1>記録 {n} の詳細</h1>
      <p data-first>{first}</p>
      <p>
        <Link to={addressOf('record', { id: idOf(n + 1) })}>次の記録</Link>
      </p>
      <p>
        <Link to={`${addressOf('record', { id: idOf(n + 1) })}#k=secret`}>鍵のある記録</Link>
      </p>
      <p>
        <Link to={addressOf('characters')}>キャラを見る</Link>
      </p>
      <Button onClick={() => go(addressOf('home'))}>終わる</Button>
      <div style={{ height: 2000 }} />
      <p>終わりの行</p>
    </div>
  );
}

export function Broken() {
  if (globalThis.look?.broken) throw new Error('描けない');
  return (
    <>
      <h1 className="sr-only">キャラ</h1>
      <p data-fine>描けた</p>
    </>
  );
}

const ITEMS = Array.from({ length: 60 }, (_, i) => `item-${i}`);
/** 一覧と、選んだ1つ（番号が、無くてもよい画面）。 */
export function Pick() {
  const { id } = useHere();
  const [count, setCount] = useState(0);
  return (
    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr' }}>
      <h1 className="sr-only">ガイド</h1>
      <ol>
        {ITEMS.map((item) => (
          <li key={item}>
            <Link to={addressOf('guide', { id: item })} replace={id !== null} style={TALL} aria-current={item === id ? 'true' : undefined}>
              {item}
            </Link>
          </li>
        ))}
      </ol>
      <div>
        <p data-picked>{id ?? 'なし'}</p>
        <Button onClick={() => setCount(count + 1)}>数える {count}</Button>
      </div>
    </div>
  );
}

/** 画面の高さに収める、作業の場所。中の一覧だけが流れる。 */
export function Work() {
  const { catalog } = useDevice();
  return (
    <div data-pane="list" style={{ flex: '1 1 0', minHeight: 0, overflowY: 'auto' }}>
      <h1 className="sr-only">鶴観</h1>
      <p data-kept>{typeof catalog.shown()}</p>
      <ol>
        {ITEMS.map((item) => (
          <li key={item}>
            <Link to={addressOf('wishes')} style={TALL}>
              {item}
            </Link>
          </li>
        ))}
      </ol>
    </div>
  );
}
