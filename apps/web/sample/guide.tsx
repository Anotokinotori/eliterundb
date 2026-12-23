// 見本：動く使い方の説明（DK-0116）。絵は作り物。本物の場面は、使う機能が描く。
import { useState } from 'react';
import { Button } from '../src/ui/button.tsx';
import { Act, ByClock, During, Guide, type Film, type Move, type Scene } from '../src/ui/guide.tsx';

const SCENES: readonly Scene[] = [
  { say: 'F1 で、計測を始める', lasts: 2.8 },
  { say: '次の区間に入ったら、もう一度 F1', lasts: 3.4 },
  { say: '終わったら、F2 で止める', lasts: 3 },
];
/** キーを押す時刻（場面の頭からの秒）。タイマーと行も、これに合わせる。 */
const PRESS = [0.9, 1.1, 0.9] as const;
const START = PRESS[0];
const SPLIT = 2.8 + PRESS[1];
const STOP = 6.2 + PRESS[2];

/** 絵の中の時間は、速く進める。 */
const time = (seconds: number) => {
  const shown = seconds * 23.7;
  return `${Math.floor(shown / 60)}:${(shown % 60).toFixed(1).padStart(4, '0')}`;
};
const timer = (at: number) => time(Math.min(Math.max(at, START), STOP) - START);
const press = (scene: 0 | 1 | 2): Move[] => [
  { scene, at: PRESS[scene] - 0.12, takes: 0.12, y: 4, scale: 0.94 },
  { scene, at: PRESS[scene] + 0.1, takes: 0.3, y: 0, scale: 1 },
];

function Key({ name, moves, seen }: { name: string; moves: Move[]; seen: Move[] }) {
  return (
    <div className="relative">
      {/* 押す番のキーを、輪で示す。 */}
      <Act from={{ opacity: 0 }} moves={seen} className="absolute -inset-1.5 rounded-plate-l border-2 border-on-ink" />
      <Act moves={moves} className="voice-figure grid size-12 place-items-center rounded-plate bg-sheet text-fig-m text-ink @drawer-s:size-22 @drawer-s:text-fig-xl">
        {name}
      </Act>
    </div>
  );
}
/** 行は、はじめから薄い線で見えていて、そこへ数字が入る。 */
const Row = ({ name, at, moves }: { name: string; at: number; moves: Move[] }) => (
  <div className="border-t border-ink-soft">
    <Act from={{ x: -16, opacity: 0 }} moves={moves} className="flex items-baseline justify-between gap-2 py-1 text-note font-bold @drawer-s:py-2 @drawer-s:text-ui">
      <span>{name}</span>
      <span className="voice-data">{time(at)}</span>
    </Act>
  </div>
);

/** 場面が1つのもの・多いもの。使う側が、開いたまま差し替えるときの形も見る（?film=one のときだけ）。 */
const ONE: readonly Scene[] = [{ say: '1つだけの場面', lasts: 1.5 }];
const MANY: readonly Scene[] = Array.from({ length: 12 }, (_, i) => ({ say: `場面 ${i + 1}`, lasts: 1 }));
export function GuideSwap({ film }: { film: Film | undefined }) {
  const [many, setMany] = useState(false);
  const [word, setWord] = useState('前の字');
  return (
    <>
      <Guide label="差し替わる説明" scenes={many ? MANY : ONE} film={film}>
        <ByClock of={() => word} className="p-4" />
      </Guide>
      <div className="mt-3 flex gap-3">
        <Button onClick={() => setMany(!many)}>場面を替える</Button>
        <Button onClick={() => setWord('後の字')}>字を替える</Button>
      </div>
    </>
  );
}

export function GuideSample({ film }: { film?: Film | undefined }) {
  return (
    <Guide label="計測のキーの使い方" scenes={SCENES} film={film}>
      <div className="grid h-full grid-cols-2 items-center gap-6 px-4 pt-4 @drawer-s:gap-14 @drawer-s:px-8">
        <div>
          <div className="voice-figure mb-2 text-fig-l @drawer-s:mb-3 @drawer-s:text-fig-2xl">
            <ByClock of={timer} />
          </div>
          <Row name="区間 1" at={SPLIT - START} moves={[{ scene: 1, at: PRESS[1], x: 0, opacity: 1 }]} />
          <Row name="区間 2" at={STOP - SPLIT} moves={[{ scene: 2, at: PRESS[2], x: 0, opacity: 1 }]} />
        </div>
        <div className="flex justify-end gap-3 @drawer-s:gap-5">
          <Key
            name="F1"
            moves={[...press(0), ...press(1)]}
            seen={[
              { at: 0.2, opacity: 1 },
              { scene: 2, at: 0, takes: 0, opacity: 0 },
            ]}
          />
          <Key name="F2" moves={press(2)} seen={[{ scene: 2, at: 0, opacity: 1 }]} />
        </div>
      </div>
      <During scene={0} through={1}>
        <Act from={{ opacity: 0 }} moves={[{ at: PRESS[0] + 0.1, opacity: 1 }]} className="absolute top-3 left-4 flex items-center gap-2 text-note font-bold @drawer-s:top-5 @drawer-s:left-8">
          <span className="size-2 rounded-full bg-on-ink" />
          計測中
        </Act>
      </During>
    </Guide>
  );
}
