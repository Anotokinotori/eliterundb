// ホームの代わり。本物の画面と同じに、分けた束で届ける：固定のボタンは Dexie を読むので、入口の束に入れると、端末の側の束の届き方が、サイトと変わる。
import { addressOf } from '@eliterundb/domain';
import { useLayoutEffect, useState } from 'react';
import { useDevice } from '../../src/app/device.tsx';
import { HuntButton } from '../../src/frame/hunt-button.tsx';
import { Link } from '../../src/navigation/link.tsx';
import { idOf, TALL } from './screens.tsx';

/** 長い一覧。`slow` なら、中身は、globalThis.arrive() を呼ぶまで届かない（それまでは、少しだけ流れる、短いページ）。 */
export function Rows() {
  const [ready, setReady] = useState(!globalThis.look?.slow);
  const { records, sync } = useDevice();
  // 見えたら、もう呼べるように（useEffect だと、見えてから、少しあとになる）。
  useLayoutEffect(() => void Object.assign(globalThis, { records, sync }), [records, sync]);
  useLayoutEffect(() => void (globalThis.arrive = () => setReady(true)), []);
  return (
    <>
      <h1 className="sr-only">ホーム</h1>
      <HuntButton />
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
