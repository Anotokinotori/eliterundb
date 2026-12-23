// 見本：一覧から選ぶ（DK-0111）。品は、数も名前の長さも本物に合わせた、作り物（絵の代わりに、色の面）。
import { type CSSProperties, useMemo, useState } from 'react';
import { BottomSheet } from '../src/ui/bottom-sheet.tsx';
import { Button } from '../src/ui/button.tsx';
import { Chip, ChipGroup } from '../src/ui/chip.tsx';
import { Drawer } from '../src/ui/drawer.tsx';
import { Picker, type PickGroup, type PickItem, type Sides } from '../src/ui/picker.tsx';
import { Popover } from '../src/ui/popover.tsx';

const KINDS = ['剣', '弓', '書', '槍', '杖'] as const;
type Kind = (typeof KINDS)[number];
type Thing = PickItem & { n: number; kind: Kind };

const HEADS: [string, string][] = [['夜明けの', 'Dawn '], ['白い', 'White '], ['遠い', 'Far '], ['ささやく', 'Whispering '], ['カラメル', 'Caramel '], ['灰の', 'Ashen '], ['ヴァーミリオン', 'Vermilion '], ['砂の', 'Sand '], ['静かな', 'Quiet '], ['', ''], ['雨上がりの', 'After Rain ']];
const TAILS: [string, string][] = [['剣', 'Sword'], ['弓', 'Bow'], ['書', 'Book'], ['槍', 'Spear'], ['杖', 'Staff'], ['灯火', 'Lantern'], ['コンパス', 'Compass'], ['歌', 'Song'], ['羽根', 'Feather'], ['シンフォニー', 'Symphony'], ['記憶', 'Memory'], ['砂時計', 'Hourglass'], ['約束', 'Promise'], ['クロニクル', 'Chronicle'], ['月明かり', 'Moonlight'], ['ノート', 'Note'], ['ランプ', 'Lamp'], ['設計図', 'Blueprint'], ['鍵', 'Key'], ['星', 'Star'], ['ペンダント', 'Pendant'], ['風車', 'Windmill'], ['手紙', 'Letter'], ['ティアラ', 'Tiara']];
const LONGEST = '「スーパーアルティメット見本大剣」';
/** 255 個。名前は、どれも違う。 */
const THINGS: readonly Thing[] = Array.from({ length: 255 }, (_, n) => {
  const [head, headEn] = HEADS[n % HEADS.length] ?? ['', ''];
  const [tail, tailEn] = TAILS[n % TAILS.length] ?? ['', ''];
  return { id: `t${n}`, n, kind: KINDS[n % KINDS.length] ?? '剣', name: n === 3 ? LONGEST : head + tail, also: [headEn + tailEn] };
});
const GROUPS: readonly PickGroup<Thing>[] = [
  { name: '★5', items: THINGS.slice(0, 107) },
  { name: '★4', items: THINGS.slice(107) },
];
const FEW: readonly PickGroup<Thing>[] = [{ items: THINGS.slice(0, 24) }];

/* 規格外：絵の代わりの、作り物の色 */
const paint = (item: Thing): CSSProperties => ({ backgroundColor: `hsl(${(item.n * 47) % 360} 42% 46%)` });
const swatch = (item: Thing) => (
  <span className="voice-figure grid place-items-center text-fig-l text-on-ink" style={paint(item)}>
    {item.kind}
  </span>
);

function useKinds() {
  const [kinds, setKinds] = useState<readonly Kind[]>([]);
  const only = useMemo(() => (kinds.length ? (item: Thing) => kinds.includes(item.kind) : undefined), [kinds]);
  const chips = (
    <ChipGroup label="種類で絞る">
      {KINDS.map((kind) => (
        <Chip key={kind} checked={kinds.includes(kind)} onChange={(on) => setKinds((all) => (on ? [...all, kind] : all.filter((k) => k !== kind)))}>
          {kind}
        </Chip>
      ))}
    </ChipGroup>
  );
  return { only, filters: chips, onClearOnly: () => setKinds([]) };
}

type Route = PickItem & { note: string; time: string };
const ROUTES: readonly PickGroup<Route>[] = [
  {
    name: '自分のルート',
    items: [
      { id: 'main', name: 'メインルート v2', note: '14区間・予定 400体', time: '31:42' },
      { id: 'other', name: '砂漠から入る別案 v1', note: '14区間・予定 407体', time: '32:08' },
      { id: 'short', name: '平日の短いルート', note: '6区間・予定 180体', time: '14:55' },
    ],
  },
  {
    name: '後で見る',
    items: [
      { id: 'saved', name: '雪山と層岩を続けて回る、前半だけのルート', note: '8区間・予定 212体', time: '17:20' },
      { id: 'sea', name: '海の区間', note: '3区間・予定 96体', time: '7:41' },
    ],
  },
];
const note = (route: Route) => route.note;
const time = (route: Route) => <span className="voice-data">{route.time}</span>;

export function PickerSamples() {
  const [party, setParty] = useState<readonly string[]>(['t1', 't14', 't180']);
  const kinds = useKinds();
  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <Picker pick="many" label="編成の品" groups={GROUPS} picture={swatch} value={party} onChange={setParty} max={4} {...kinds} />
      <PickerPlaces />
    </div>
  );
}

function PickerPlaces() {
  const [route, setRoute] = useState<string | null>('main');
  const [held, setHeld] = useState<string | null>(null);
  const [pop, setPop] = useState(false);
  const [open, setOpen] = useState<'sides' | 'owned' | 'one' | null>(null);
  const [sides, setSides] = useState<Sides>({ in: ['t2'], out: ['t7'] });
  const [owned, setOwned] = useState<readonly string[]>([]);
  const [seen, setSeen] = useState<string | null>(null);
  const kinds = useKinds();
  const name = THINGS.find((t) => t.id === held)?.name;
  /** 1つ選ぶと閉じる一覧。選んだと知らせた回数を、確かめ（scripts/look.mjs）が読む。 */
  const pickOne = (id: string | null) => {
    const { dataset } = document.documentElement;
    dataset['picks'] = String(Number(dataset['picks'] ?? 0) + 1);
    setHeld(id);
    if (!id) return;
    setPop(false);
    setOpen(null);
  };
  return (
    <div className="flex min-w-0 flex-col gap-8">
      <Picker pick="one" look="rows" label="比べるルート" groups={ROUTES} detail={note} end={time} value={route} onChange={setRoute} />
      <div className="flex flex-wrap gap-3">
        <Popover trigger={<Button>{name ?? '武器を選ぶ'}</Button>} title="武器" hideTitle wide open={pop} onOpenChange={setPop}>
          <Picker pick="one" label="武器" groups={GROUPS} picture={swatch} value={held} onChange={pickOne} />
        </Popover>
        <Button tone="quiet" onClick={() => setOpen('one')}>
          入れ物で1つ
        </Button>
        <Button tone="quiet" onClick={() => setOpen('sides')}>
          含める・除く
        </Button>
        <Button tone="quiet" onClick={() => setOpen('owned')}>
          いくつでも
        </Button>
      </div>
      <Picker pick="one" opens search={false} label="持っている品" groups={FEW} picture={swatch} value={seen} onChange={setSeen} />
      <Drawer open={open === 'one'} onClose={() => setOpen(null)} title="武器を選ぶ">
        <Picker pick="one" label="武器" groups={GROUPS} picture={swatch} value={held} onChange={pickOne} />
      </Drawer>
      <Drawer open={open === 'sides'} onClose={() => setOpen(null)} title="条件から探す" foot={<Button tone="main">12件を見る</Button>}>
        <Picker pick="sides" label="編成の品" sides={{ in: '入っている', out: '入っていない' }} max={4} groups={GROUPS} picture={swatch} value={sides} onChange={setSides} {...kinds} />
      </Drawer>
      <BottomSheet open={open === 'owned'} onClose={() => setOpen(null)} title="持っている品を選ぶ" foot={<Button tone="main">決める</Button>}>
        <Picker pick="many" label="持っている品" groups={GROUPS} picture={swatch} value={owned} onChange={setOwned} />
      </BottomSheet>
      <Drawer open={seen !== null} onClose={() => setSeen(null)} title="品の詳細" size="s" behind="swap" contentKey={seen ?? ''}>
        <p className="text-title font-black">{THINGS.find((t) => t.id === seen)?.name}</p>
      </Drawer>
    </div>
  );
}
