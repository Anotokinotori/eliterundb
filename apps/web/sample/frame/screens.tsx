import type { EntranceMode } from '@eliterundb/api-contract';
import { addressOf } from '@eliterundb/domain';
import { useState } from 'react';
import { useDevice } from '../../src/app/device.tsx';
import { useNews } from '../../src/app/context.tsx';
import { liftDock } from '../../src/frame/dock.tsx';
import { Resting } from '../../src/frame/resting.tsx';
import { useCame, useHere, useName } from '../../src/navigation/here.ts';
import { Link, useGo } from '../../src/navigation/link.tsx';
import type { Records } from '../../src/store/records.ts';
import type { DeviceSync } from '../../src/sync/device-sync.ts';
import { Button } from '../../src/ui/button.tsx';
import { TextField } from '../../src/ui/field.tsx';

/** 確かめが、ページを開く前に置く、仕掛け。 */
declare global {
  var look: { slow?: boolean; broken?: boolean; ai?: 'on' | 'off'; firsts?: boolean; app?: boolean; whole?: boolean; news?: boolean; admin?: boolean; about?: boolean; own?: boolean; work?: boolean; routes?: boolean; mode?: EntranceMode } | undefined;
  /** 確かめが、端末の保存に書く口。 */
  var records: Records | undefined;
  /** 確かめが、同期の今を見る口。 */
  var sync: DeviceSync | undefined;
  /** 確かめが、遅れていた中身を届ける口（look.slow。home.tsx）。 */
  var arrive: (() => void) | undefined;
}

/** 指で押せる高さ。クラスは、src/ にある物だけが効くので、ここには書かない。 */
export const TALL = { display: 'flex', alignItems: 'center', minHeight: 44 };

export const idOf = (n: number) => `r${String(n).padStart(11, '0')}`;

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

/** 自分の狩りの画面の代わり。どう着いたかを、字で出す。 */
export function Hunt() {
  const came = useCame();
  const { page } = useHere();
  return (
    <div style={{ minHeight: 1200 }}>
      <p data-came>{came}</p>
      <p>
        <Link to={`${addressOf(page as 'hunt')}?x=1`} replace>
          条件だけ
        </Link>
      </p>
      <Link to={addressOf('huntCalendar')}>カレンダーへ</Link>
    </div>
  );
}

/** 下の端に、いつも出ている操作のある画面。操作の面は、しまう・高い物に入れ替える・もう1つ重ねる。 */
export function Bottom() {
  const [bars, setBars] = useState([72]);
  return (
    <>
      <h1 className="sr-only">計画</h1>
      {Array.from({ length: 12 }, (_, i) => (
        <TextField key={i} label={`欄 ${i}`} value="" onChange={() => {}} />
      ))}
      <Button onClick={() => setBars(bars.length ? [] : [72])}>{bars.length ? '下の操作をしまう' : '下の操作を出す'}</Button>
      {[[72], [120], [72, 120], [120, 72]].map((next) => (
        <Button key={next.join('と')} onClick={() => setBars(next)}>
          下の操作を {next.join('と')} に
        </Button>
      ))}
      {bars.map((height) => (
        <div key={height} ref={liftDock} data-bar style={{ position: 'fixed', insetInline: 0, bottom: 0, height }}>
          <Button tone="main">計測を始める</Button>
        </div>
      ))}
    </>
  );
}

/** 一部だけが休んでいる画面。 */
export function Rests() {
  return (
    <div style={{ overflowY: 'auto' }}>
      <h1>一部が休んでいる</h1>
      <Resting what="公開記録の一覧" why="resting" />
      <Resting what="記録の申請" why="stopped" />
      <Resting what="みんなの使う編成" why="busy" />
      <p>ほかの中身</p>
    </div>
  );
}

/** 本人への知らせを見せる画面。 */
export function Told() {
  const { read } = useNews();
  return (
    <>
      <h1>申請の状況</h1>
      <Button onClick={() => read([{ at: 200 }, { at: 100 }])}>知らせを見た</Button>
    </>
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
