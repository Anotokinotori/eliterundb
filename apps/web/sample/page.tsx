import { type ReactNode, useEffect, useState } from 'react';
import { BigWord } from '../src/ui/big-word.tsx';
import { BottomSheet } from '../src/ui/bottom-sheet.tsx';
import { Button, buttonClass } from '../src/ui/button.tsx';
import { Callout } from '../src/ui/callout.tsx';
import { Chip, ChipGroup, OpenChip, RemoveChip, Tag } from '../src/ui/chip.tsx';
import { DRAWER_PICK, Drawer, DrawerLayer } from '../src/ui/drawer.tsx';
import { Empty } from '../src/ui/empty.tsx';
import { SelectField, TextField } from '../src/ui/field.tsx';
import { IconButton } from '../src/ui/icon-button.tsx';
import { AddIcon, BackIcon, CheckIcon, CloseIcon, EditIcon, ExcludeIcon, ForwardIcon, NoImageIcon, OpenBelowIcon, PauseIcon, PlayIcon, SearchIcon, SettingsIcon } from '../src/ui/icons.tsx';
import { Pending, Picture, Skeleton } from '../src/ui/image.tsx';
import { Modal } from '../src/ui/modal.tsx';
import { Popover } from '../src/ui/popover.tsx';
import { Section } from '../src/ui/section.tsx';
import { Segmented, type SegmentedProps } from '../src/ui/segmented.tsx';
import { Steps } from '../src/ui/steps.tsx';
import { type Column, Table } from '../src/ui/table.tsx';
import { Tabs } from '../src/ui/tabs.tsx';
import { Checkbox, Switch } from '../src/ui/toggle.tsx';
import four from './art/four.svg';
import one from './art/one.svg';
import three from './art/three.svg';
import two from './art/two.svg';
import { BoardSamples, SectionSamples, TableSamples, TimeSamples, WordSamples } from './lists.tsx';
import { GuideSample, GuideSwap } from './guide.tsx';
import { PickerSamples } from './picker.tsx';
import { PrepSheet } from './prep.tsx';
import { EmptySamples, NoticeSamples, PendingSamples, StepSamples } from './states.tsx';

const ART = [one, two, three, four];
/** 使い方の説明の下に敷く映像（?film のときだけ。?film=one なら、場面が1つの説明にする）。映像そのものは、撮る道具が、その場で作って返す。 */
const ASKED = new URLSearchParams(location.search).get('film');
const FILM = ASKED === null ? undefined : { src: '/sample/film.webm', stills: [one, two, three] };

function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} data-part={name} className="border-t border-rule py-6">
      <h2 className="mb-4 text-ui font-black tracking-wide">{name}</h2>
      {children}
    </section>
  );
}

function Colors() {
  const grounds = ['bg-paper', 'bg-wash', 'bg-sheet', 'on-ink'];
  return (
    <div className="grid gap-2 md:grid-cols-2 lg:grid-cols-4">
      {grounds.map((ground) => (
        <div key={ground} className={`${ground} flex flex-col gap-1 rounded-part border border-rule p-4`}>
          <b className="text-ui">{ground}</b>
          <span className={ground === 'on-ink' ? 'text-on-ink-soft' : 'text-ink-soft'}>少し引いた文字</span>
          <span className={ground === 'on-ink' ? 'text-on-ink-mute' : 'text-mute'}>補助の文字</span>
          <a href="#focus" className="w-fit text-sub underline underline-offset-4">
            焦点の輪を見る所
          </a>
        </div>
      ))}
    </div>
  );
}

function Letters() {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-head font-black">見出し 自分の狩り Aa 123</p>
      <p className="text-title font-black">題 直近30日の本番 Aa 123</p>
      <p className="text-lead font-bold">主の操作 計測を始める Aa 123</p>
      <p className="max-w-read">本文 画面の文は、この大きさと行の高さで組みます。数字は 0123456789、英字は Aa。</p>
      <p className="text-ui font-bold">部品 条件から探す Aa 123</p>
      <p className="text-sub text-mute">補助 前回より 0:45 速い Aa 123</p>
      <p className="text-note text-mute">いちばん小さい字 2026.12.22 Aa 123</p>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <span className="voice-figure text-fig-3xl">31:42</span>
        <span className="voice-figure text-fig-2xl">31:42</span>
        <span className="voice-figure text-fig-xl">31:42</span>
        <span className="voice-figure text-fig-l">KANADE</span>
        <span className="voice-figure text-fig-m">NPuI</span>
        <span className="voice-figure text-fig-s">C6</span>
      </div>
      <div className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <span className="voice-rank text-fig-l font-bold">27:49</span>
        <span className="voice-name text-fig-m">Sample Name</span>
        <span className="voice-data text-title">19,400</span>
        <span className="voice-data">+0:12</span>
        <span className="voice-label text-mute">Runner</span>
      </div>
    </div>
  );
}

function Shapes() {
  return (
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <div className="rounded-part bg-sheet p-4 shadow-rest">置く rounded-part</div>
      <div className="rounded-plate bg-sheet p-4 shadow-lift">持ち上げる rounded-plate</div>
      <div className="rounded-plate-l bg-sheet p-4 shadow-float">浮く rounded-plate-l</div>
      <div className="rounded-plate-s border border-rule bg-sheet p-4">線だけ rounded-plate-s</div>
    </div>
  );
}

function Buttons() {
  const [count, setCount] = useState(0);
  const press = () => setCount((n) => n + 1);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button tone="main" onClick={press}>
          計測開始
        </Button>
        <Button tone="main" size="s" onClick={press}>
          <AddIcon />
          記録申請
        </Button>
        <Button onClick={press}>この狩りを開く</Button>
        <Button tone="quiet" onClick={press}>
          <SearchIcon size="s" />
          条件から探す
        </Button>
        <Button tone="ghost" onClick={press}>
          録画から取り込む
        </Button>
        <a href="#moved" className={buttonClass({ tone: 'quiet' })}>
          画面を移るリンク
        </a>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button size="s" onClick={press}>
          小さい
        </Button>
        <Button size="s" tone="quiet" onClick={press}>
          バックアップする
        </Button>
        <Button tone="main" disabled>
          計測開始
        </Button>
        <Button disabled>押せない</Button>
        <Button tone="quiet" disabled>
          押せない
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <IconButton label="直す" icon={EditIcon} onClick={press} />
        <IconButton label="設定" icon={SettingsIcon} onClick={press} />
        <IconButton label="名前を直す" icon={EditIcon} tone="ring" onClick={press} />
        <IconButton label="予定を足す" icon={AddIcon} tone="ring" onClick={press} />
        <IconButton label="押せない" icon={EditIcon} disabled />
        <span className="on-ink inline-flex rounded-part p-2">
          <IconButton label="黒い面の上" icon={SettingsIcon} onClick={press} />
        </span>
        <output className="voice-data" data-testid="pressed">
          {count}
        </output>
      </div>
    </div>
  );
}

function Fields() {
  const [name, setName] = useState('かなで');
  const [uid, setUid] = useState('12a');
  const [memo, setMemo] = useState('');
  const [find, setFind] = useState('');
  const [entered, setEntered] = useState('');
  const [version, setVersion] = useState('all');
  return (
    <div className="grid gap-5 md:grid-cols-2 lg:grid-cols-3">
      <TextField label="名前" hint="公開した記録に出ます" value={name} onChange={setName} autoComplete="nickname" />
      <TextField label="UID" value={uid} onChange={setUid} inputMode="numeric" error="9桁か10桁の数字で入れます" />
      <div>
        <TextField label="探す（Enter で決める）" value={find} onChange={setFind} onEnter={() => setEntered(find)} placeholder="名前" />
        <output className="text-note text-mute" data-testid="entered">
          {entered}
        </output>
      </div>
      <SelectField
        label="バージョン"
        value={version}
        onChange={setVersion}
        options={[
          { value: 'all', label: 'すべて' },
          { value: '6.2', label: '6.2' },
          { value: '6.1', label: '6.1' },
        ]}
      />
      <SelectField label="小さい欄" size="s" value={version} onChange={setVersion} options={[{ value: 'all', label: 'すべて' }, { value: '6.2', label: '6.2' }]} />
      <TextField label="押せない欄" value="変えられません" onChange={() => {}} disabled />
      <TextField label="伝えること" rows={3} value={memo} onChange={setMemo} placeholder="無ければ空のまま" />
    </div>
  );
}

function Toggles() {
  const [parts, setParts] = useState({ team: true, video: false });
  const [record, setRecord] = useState(true);
  const [map, setMap] = useState(false);
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="flex max-w-drawer-s flex-col">
        <Checkbox label="編成を公開する" checked={parts.team} onChange={(team) => setParts((p) => ({ ...p, team }))} />
        <Checkbox label="動画を公開する" hint="あとから変えられます" checked={parts.video} onChange={(video) => setParts((p) => ({ ...p, video }))} />
        <Checkbox label="選べない" checked onChange={() => {}} disabled />
        <div className="flex items-center rounded-part bg-sheet">
          <Checkbox label="11月15日の狩りを選ぶ" hideLabel checked={parts.team} onChange={(team) => setParts((p) => ({ ...p, team }))} />
          <span>11月15日</span>
        </div>
        <Switch label="録画する" hint="タイマー開始前の待機中から録画" checked={record} onChange={setRecord} />
        <Switch label="地図を出す" checked={map} onChange={setMap} />
      </div>
    </div>
  );
}

const of = (...names: string[]) => names.map((name) => ({ value: name, label: name }));

/** 1つを選んで、覚えておくだけの切替。 */
function Switcher({ names, ...rest }: { names: string[]; label: string } & Partial<Pick<SegmentedProps<string>, 'hideLabel' | 'size' | 'figure' | 'wide' | 'className'>>) {
  const [value, setValue] = useState(names[0] ?? '');
  return <Segmented {...rest} value={value} onChange={setValue} options={of(...names)} />;
}

function Switchers() {
  const [uid, setUid] = useState('');
  return (
    <div className="grid gap-8 md:grid-cols-2">
      <div className="flex min-w-0 max-w-drawer-s flex-col gap-5">
        <div className="grid grid-cols-2 items-end gap-3">
          <TextField label="タイム" value={uid} onChange={setUid} />
          <Switcher label="人数" names={['Solo', 'Co-op']} wide />
        </div>
        <Switcher label="競技" names={['NPuI', 'PuA', 'PuI', '淵下宮']} wide />
        <div className="grid grid-cols-2 gap-3">
          <Switcher label="機種" names={['PC', 'PS5', 'スマホ']} wide />
        </div>
        <Switcher label="この日の種類" names={['調整日', '本番候補', '練習', 'ルート改善']} wide />
        <div className="flex flex-col">
          {['炎アビス', '雷アビス'].map((name) => (
            <div key={name} className="flex items-center justify-between py-1">
              <span className="text-ui font-bold">{name}</span>
              <Switcher label={`${name}の配置`} hideLabel names={['A', 'B', 'C']} size="s" figure />
            </div>
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-5">
        <div data-testid="white" className="flex flex-col items-start gap-5 rounded-plate bg-sheet p-4">
          <Switcher label="凸" names={['無凸', '1凸', '2凸', '3凸', '4凸', '5凸', '6凸']} wide />
          <div className="flex w-full flex-wrap items-center gap-3">
            <TextField label="名前で絞る" hideLabel size="s" value={uid} onChange={setUid} />
            <Switcher label="祈願" hideLabel names={['すべて', 'キャラ', '武器', '通常']} size="s" />
            <Switcher label="レア度" hideLabel names={['★すべて', '★5', '★4']} size="s" />
          </div>
          <Switcher label="並び" names={['新しい順', '速い順']} />
        </div>
        {/* 地図の代わりの、暗い絵。 */}
        <div data-testid="map" className="on-map relative overflow-hidden rounded-plate bg-ink p-5">
          <Switcher label="地図" hideLabel names={['テイワット', '淵下宮']} size="s" />
        </div>
        <Segmented label="選べないものがある切替" value="a" onChange={() => {}} options={[{ value: 'a', label: '選べる' }, { value: 'b', label: '選べない', disabled: true }]} />
      </div>
    </div>
  );
}

function TabLists() {
  const [way, setWay] = useState('enka');
  const [filter, setFilter] = useState('char');
  const [from, setFrom] = useState('mine');
  const [uid, setUid] = useState('');
  return (
    <div className="grid gap-8 md:grid-cols-2">
      <Tabs
        label="キャラの登録のしかた"
        wide
        value={way}
        onChange={setWay}
        items={[
          { value: 'enka', label: 'Enkaで読み込む' },
          { value: 'manual', label: '手入力' },
        ]}
        panelClassName="pt-5"
      >
        {way === 'enka' ? <TextField label="UID を入れる" value={uid} onChange={setUid} inputMode="numeric" /> : <p>1人ずつ選びます。</p>}
      </Tabs>
      <Tabs
        label="条件の種類"
        wide
        value={filter}
        onChange={setFilter}
        items={[
          { value: 'char', label: 'キャラ' },
          { value: 'weapon', label: '武器' },
          { value: 'cons', label: '凸・精錬' },
          { value: 'category', label: 'カテゴリ' },
          { value: 'tag', label: 'タグ' },
        ]}
        panelClassName="pt-5"
      >
        <p>「{filter}」の中身。</p>
      </Tabs>
      <Tabs
        label="取り込み元"
        value={from}
        onChange={setFrom}
        items={[
          { value: 'mine', label: '自分のルート' },
          { value: 'public', label: '公開ルート' },
          { value: 'study', label: '参考区間' },
        ]}
        panelClassName="pt-5"
      >
        <p>「{from}」の中身。</p>
      </Tabs>
    </div>
  );
}

const TAGS = ['OffMeta', 'No Mavuika', '低コスト', 'New', 'ミドル帯', '参考用', 'Budget', 'Raiden', 'PC+PC', 'Ayaka'];

/** 通信のあとで、遅れて外れる札。さいごの1つは、外せない。 */
function LateChips({ label }: { label: string }) {
  const [sent, setSent] = useState<readonly string[]>(['低凸', 'Budget', 'PC+PC']);
  return (
    <ChipGroup label={label}>
      {sent.map((tag) => (
        <RemoveChip key={tag} disabled={sent.length === 1} onRemove={() => setTimeout(() => setSent((all) => all.filter((t) => t !== tag)), 300)}>
          {tag}
        </RemoveChip>
      ))}
    </ChipGroup>
  );
}

function Chips() {
  const [picked, setPicked] = useState<readonly string[]>(['No Mavuika', 'ミドル帯']);
  const [aborted, setAborted] = useState(true);
  const [version, setVersion] = useState(true);
  return (
    <div className="grid gap-6 md:grid-cols-2">
      <div className="flex flex-col items-start gap-5">
        <ChipGroup label="タグ">
          {TAGS.map((tag) => (
            <Chip key={tag} checked={picked.includes(tag)} onChange={(on) => setPicked((all) => (on ? [...all, tag] : all.filter((t) => t !== tag)))}>
              {tag}
            </Chip>
          ))}
        </ChipGroup>
        <ChipGroup label="効いている条件">
          <Chip checked={aborted} onChange={setAborted}>
            中断も表示
          </Chip>
          {version ? <RemoveChip onRemove={() => setVersion(false)}>v2</RemoveChip> : null}
          <Popover trigger={<OpenChip>タグ: ミドル帯</OpenChip>} title="タグを選び直す">
            <p className="text-sub">タグの一覧</p>
            <LateChips label="吹き出しの中の条件" />
          </Popover>
          <Chip checked={false} onChange={() => {}} disabled>
            選べない
          </Chip>
        </ChipGroup>
        <LateChips label="遅れて外れる条件" />
      </div>
      <div className="flex flex-wrap content-start items-center gap-3">
        <Tag>400EE PuA</Tag>
        <Tag>低凸</Tag>
        <Tag>記録詳細・動画から引き継ぎ</Tag>
        <Tag tone="fix">差し戻し</Tag>
        <Tag tone="none">未確認</Tag>
      </div>
    </div>
  );
}

const LONG = 'Abcdefghij'.repeat(6);
const LONG_COLUMNS: Column<string>[] = [
  { key: 'name', head: '名前', rowHead: true, cell: (row) => row },
  { key: 'text', head: LONG.slice(0, 20), cell: (row) => row },
  { key: 'count', head: '数', align: 'end', cell: () => 1 },
];

function LongWords() {
  return (
    <div className="flex flex-col items-start gap-5 md:max-w-drawer-s">
      <Button tone="quiet">{LONG}</Button>
      <TextField label="欄" value={LONG} onChange={() => {}} error={LONG} className="w-full" />
      <Segmented label="切替" value="a" onChange={() => {}} options={[{ value: 'a', label: LONG }, { value: 'b', label: 'B' }]} />
      <Tabs label="長い名前のタブ" value="a" onChange={() => {}} items={[{ value: 'a', label: LONG }, { value: 'b', label: '武器' }]} className="w-full">
        中身
      </Tabs>
      <Chip checked onChange={() => {}}>
        {LONG}
      </Chip>
      <Tag>{LONG}</Tag>
      <Callout tone="fix" title={LONG} action={<Button size="s">直す</Button>} onClose={() => {}} className="w-full">
        {LONG}
      </Callout>
      <Steps label="長い名前の手順" steps={[LONG, '編成', '確認']} at={1} onBack={() => {}} />
      <Empty className="w-full" action={<Button size="s">選ぶ</Button>}>
        {LONG}
      </Empty>
      <Section title={LONG} note={LONG} side={<Button size="s">足す</Button>} className="w-full">
        <Table label="長い名前の表" columns={LONG_COLUMNS} rows={[LONG]} rowKey={(row) => row} />
        <Table label="長い名前の、組み替える表" columns={LONG_COLUMNS} rows={[LONG]} rowKey={(row) => row} narrow="stack" />
      </Section>
      <BigWord word="CHARACTERBUILDS" title="見本：長い英字" size="l" className="w-full" />
      {/* 横並びを折り返さない所と、表の中。名前は、語の途中で折れない。 */}
      <div data-testid="tight" className="flex w-full items-center gap-3">
        <p>横に長い説明の文が、隣にあります。文のほうが、先に折り返します。</p>
        <Button size="s">Download</Button>
        <Button size="s">保存する</Button>
      </div>
      <table data-testid="tight-table" className="w-full">
        <tbody>
          <tr>
            <td>表の中の、長い説明の文。文のほうが、先に折り返します。</td>
            <td className="pl-3">
              <Button size="s">Download</Button>
            </td>
            <td className="pl-3">
              <Button size="s">保存する</Button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  );
}

function Images() {
  const [pending, setPending] = useState(true);
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-4 gap-3 md:max-w-read">
        <Picture src={ART[0] ?? ''} alt="届いた画像" ratio="3 / 4" className="rounded-plate" priority />
        <Picture src={`${ART[1] ?? ''}?slow`} alt="遅い画像" ratio="3 / 4" className="rounded-plate" priority />
        <Picture src="/sample/art/none.svg" alt="届かない画像" ratio="3 / 4" className="rounded-plate" priority />
        <Skeleton ratio="3 / 4" className="rounded-plate" />
      </div>
      <Button size="s" tone="quiet" className="self-start" onClick={() => setPending((p) => !p)}>
        仮の表示と入れ替える
      </Button>
      <Pending
        pending={pending}
        className="max-w-drawer-s"
        skeleton={
          <div className="flex gap-3">
            <Skeleton className="size-16 rounded-plate-s" />
            <div className="flex-1">
              <Skeleton lines={2} />
            </div>
          </div>
        }
      >
        <div className="flex gap-3">
          <Picture src={ART[2] ?? ''} alt="" className="size-16 rounded-plate-s" />
          <p className="flex-1">
            本物の文の1行め。
            <br />
            2行め。
          </p>
        </div>
      </Pending>
    </div>
  );
}

const PEOPLE = ['Alpha', 'Bravo', 'Charlie', 'Delta'];

/** 部品が、閉じると知らせた回数。撮る道具が、余分に知らせないかを見る。 */
function countClose(name: 'closes' | 'layerCloses') {
  const { dataset } = document.documentElement;
  dataset[name] = String(Number(dataset[name] ?? 0) + 1);
}

/** 開いている入れ物の名前を、URL に持つ（戻る操作で閉じる形の見本。撮る道具も、?open= で開く）。 */
function useOpen() {
  const read = () => new URLSearchParams(location.search).get('open');
  const [open, set] = useState(read);
  useEffect(() => {
    const back = () => set(read());
    addEventListener('popstate', back);
    return () => removeEventListener('popstate', back);
  }, []);
  const setOpen = (name: string | null) => {
    const pushed = (history.state as { pushed?: true } | null)?.pushed === true;
    if (!name && pushed) return history.back();
    if (!name || read()) history.replaceState(history.state, '', name ? `?open=${name}` : location.pathname);
    else history.pushState({ pushed: true }, '', `?open=${name}`);
    set(name);
  };
  return [open, setOpen] as const;
}

function Detail({ who, onNext }: { who: string; onNext: () => void }) {
  const [runs, setRuns] = useState(() => new URLSearchParams(location.search).has('layer'));
  return (
    <>
      <p className="voice-name text-fig-l">{who}</p>
      <p className="mt-4">後ろの一覧の、別の候補を押すと、開いたまま中身が替わります。</p>
      <div className="mt-4 flex flex-wrap gap-3">
        <Button size="s" tone="quiet" onClick={onNext}>
          次の候補
        </Button>
        <Button size="s" tone="quiet" onClick={() => setRuns(true)}>
          走った狩りを見る
        </Button>
      </div>
      <div className="mt-6 flex flex-col">
        {Array.from({ length: 24 }, (_, i) => (
          <div key={i} className="flex justify-between border-b border-rule py-2">
            <span>項目 {i + 1}</span>
            <span className="voice-data">{(i + 1) * 100}</span>
          </div>
        ))}
      </div>
      <Button className="mt-6">いちばん下の操作</Button>
      <DrawerLayer
        open={runs}
        onClose={() => {
          countClose('layerCloses');
          setRuns(false);
        }}
        title="11月15日の狩り"
        foot={
          <a href="#runs" className={buttonClass()}>
            狩り履歴で開く
          </a>
        }
      >
        <p className="voice-figure text-fig-xl">31:42</p>
        {Array.from({ length: 12 }, (_, i) => (
          <p key={i} className="border-b border-rule py-2">
            区間 {i + 1}
          </p>
        ))}
      </DrawerLayer>
    </>
  );
}

/** 後ろを押しても閉じない入れ物に、面を重ねる形。 */
function WishForm({ wish, onWish, onSave }: { wish: string; onWish: (wish: string) => void; onSave: () => void }) {
  const [party, setParty] = useState(false);
  return (
    <>
      <TextField label="祈願の名前" value={wish} onChange={onWish} onEnter={onSave} />
      <p className="mt-4 text-sub text-mute">後ろを押しても、閉じません。</p>
      <Button size="s" tone="quiet" className="mt-4" onClick={() => setParty(true)}>
        編成から選ぶ
      </Button>
      <DrawerLayer open={party} onClose={() => setParty(false)} title="使う編成">
        <div className="flex flex-col items-start gap-3">
          <Button tone="quiet">Raiden と Bennett</Button>
          <Button tone="quiet">Ayaka と Shenhe</Button>
        </div>
      </DrawerLayer>
    </>
  );
}

const GUIDES = [
  { title: '走る道を、先に決める', text: '後ろの画面は、少しぼけて、見えたままです。' },
  { title: '走って、計る', text: '案内が替わると、頭から見せます。' },
  { title: '記録を見直す', text: '次を押すと、はじめの案内に戻ります。' },
];

/** 中身を1つずつ替える形と、入れ物の中から別の入れ物を開く形。 */
function Intro({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [at, setAt] = useState(0);
  const [route, setRoute] = useState(false);
  const guide = GUIDES[at];
  return (
    <BottomSheet
      open={open}
      onClose={onClose}
      title="自分の狩り"
      closeWord="スキップ"
      contentKey={String(at)}
      foot={
        <>
          <Button tone="ghost" onClick={() => setAt((n) => (n + 1) % GUIDES.length)}>
            次の案内へ
          </Button>
          <Button tone="main" onClick={() => setRoute(true)}>
            ルートを決める
          </Button>
          <Drawer open={route} onClose={() => setRoute(false)} title="使うルート" size="s" behind={at === 0 ? 'close' : 'swap'}>
            <p>この入れ物の後ろを押すと、これだけが閉じます。</p>
            <LateChips label="入れ物の中の条件" />
          </Drawer>
        </>
      }
    >
      <div className="grid items-center gap-6 md:grid-cols-2">
        <Picture src={ART[at + 1] ?? ''} alt="" ratio="16 / 9" className="rounded-plate" />
        <div>
          <h3 className="text-title font-black">{guide?.title}</h3>
          <p className="mt-2 max-w-read">{guide?.text}</p>
        </div>
      </div>
    </BottomSheet>
  );
}

function Overlays() {
  const [open, setOpen] = useOpen();
  const [picked, setPicked] = useState(0);
  const [wish, setWish] = useState('');
  const [other, setOther] = useState(0);
  const close = () => {
    countClose('closes');
    setOpen(null);
  };
  const who = PEOPLE[picked] ?? '';
  return (
    <div className="flex flex-col items-start gap-5">
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => setOpen('prep')}>計測の準備</Button>
        <Button tone="quiet" onClick={() => setOpen('form')}>
          入力の途中がある
        </Button>
        <Button tone="quiet" onClick={() => setOpen('peek')}>
          面を重ねられる
        </Button>
        <Button tone="quiet" onClick={() => setOpen('intro')}>
          下から出る
        </Button>
        <Button tone="quiet" onClick={() => setOpen('stopped')}>
          中央の知らせ
        </Button>
        <Button tone="quiet" onClick={() => setOpen('confirm')}>
          中央の確かめ
        </Button>
        <Popover trigger={<Button tone="quiet">吹き出し</Button>} title="並べ替え">
          <Segmented label="順" hideLabel value="new" onChange={() => {}} options={[{ value: 'new', label: '新しい' }, { value: 'fast', label: '速い' }]} />
          <p className="mt-3 text-sub text-mute">後ろの画面は、そのまま使えます。</p>
        </Popover>
        <Popover trigger={<IconButton label="設定" icon={SettingsIcon} />} title="表示の設定" align="end">
          <Switch label="地図を出す" checked onChange={() => {}} />
        </Popover>
      </div>
      {/* 横から出る入れ物に、隠れない所に置く。 */}
      <Button tone="ghost" onClick={() => setOther((n) => n + 1)}>
        候補でないボタン {other}
      </Button>
      <ul className="grid w-full grid-cols-4 gap-3 md:max-w-drawer-s">
        {PEOPLE.map((name, i) => (
          <li key={name}>
            <button
              type="button"
              {...DRAWER_PICK}
              aria-current={open === 'detail' && picked === i}
              onClick={() => {
                setPicked(i);
                setOpen('detail');
              }}
              className="block w-full rounded-plate text-left aria-[current=true]:outline-3 aria-[current=true]:outline-offset-3 aria-[current=true]:outline-ink"
            >
              <Picture src={ART[i] ?? ''} alt="" ratio="3 / 4" className="rounded-plate" />
              <span className="voice-name text-lead">{name}</span>
            </button>
          </li>
        ))}
      </ul>

      {/* 閉じるのと同時に、渡す物が無くなる（選んだ物を URL に持つ画面と同じ）。消え終わるまでは、部品が、前の中身を見せる（DK-0097）。 */}
      <Drawer open={open === 'detail'} onClose={close} title={open === 'detail' ? `${who} の詳細` : ''} size="l" behind="swap" contentKey={open === 'detail' ? who : ''}>
        {open === 'detail' ? <Detail who={who} onNext={() => setPicked((i) => (i + 1) % PEOPLE.length)} /> : null}
      </Drawer>
      <Drawer open={open === 'peek'} onClose={close} title="聖遺物の詳細">
        <Detail who="Echo" onNext={() => {}} />
      </Drawer>
      <PrepSheet open={open === 'prep'} onClose={close} />
      <Drawer
        open={open === 'form'}
        onClose={close}
        title="祈願を足す"
        size="s"
        behind="stay"
        foot={
          <>
            <Button tone="ghost" onClick={close}>
              やめる
            </Button>
            <Button onClick={close}>保存する</Button>
          </>
        }
      >
        <WishForm wish={wish} onWish={setWish} onSave={close} />
      </Drawer>
      <Intro open={open === 'intro'} onClose={close} />
      <Modal open={open === 'stopped'} onClose={close} title="この機能はメンテナンス中です" foot={<Button onClick={close}>閉じる</Button>}>
        <p>ほかの機能は、ふだんどおり使えます。</p>
      </Modal>
      <Modal
        open={open === 'confirm'}
        onClose={close}
        title="この狩りを消しますか"
        behind="stay"
        foot={
          <>
            <Button tone="ghost" onClick={close}>
              やめる
            </Button>
            <Button onClick={close}>消す</Button>
          </>
        }
      >
        <p>11月15日の狩りと、その区間が消えます。</p>
      </Modal>
    </div>
  );
}

function Icons() {
  const all = { AddIcon, BackIcon, CheckIcon, CloseIcon, EditIcon, ExcludeIcon, ForwardIcon, NoImageIcon, OpenBelowIcon, PauseIcon, PlayIcon, SearchIcon, SettingsIcon };
  return (
    <ul className="flex flex-wrap gap-4">
      {Object.entries(all).map(([name, One]) => (
        <li key={name} className="flex w-24 flex-col items-center gap-1 text-note text-mute">
          <span className="flex items-end gap-1 text-ink">
            <One size="s" />
            <One />
            <One size="l" />
          </span>
          {name.replace('Icon', '')}
        </li>
      ))}
    </ul>
  );
}

export function SamplePage() {
  // 書体が届いたことを、撮る道具が見る印。字を並べる前に聞くと、取りに行く書体がまだ無いので、すぐに「届いた」と返る。並べ直して、
  // 次の書体を取りに行くこともある。並べさせてから聞き、続けて2コマ、取りに行くものが無くなるまで待つ。
  useEffect(() => {
    const settle = async () => {
      for (let calm = 0; calm < 2; ) {
        document.body.getBoundingClientRect();
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(done));
        calm = document.fonts.status === 'loaded' ? calm + 1 : 0;
      }
      document.documentElement.setAttribute('data-fonts', 'ready');
    };
    void settle();
  }, []);
  return (
    <main className="wrap-page pt-8 pb-24">
      <h1 className="voice-figure mb-6 text-fig-2xl text-tint-strong">PARTS</h1>
      <Part name="地と文字">
        <Colors />
      </Part>
      <Part name="字">
        <Letters />
      </Part>
      <Part name="角と影">
        <Shapes />
      </Part>
      <Part name="ボタン">
        <Buttons />
        <PendingSamples />
      </Part>
      <Part name="入力">
        <Fields />
      </Part>
      <Part name="選ぶ">
        <Toggles />
      </Part>
      <Part name="切替">
        <Switchers />
      </Part>
      <Part name="タブ">
        <TabLists />
      </Part>
      <Part name="札">
        <Chips />
      </Part>
      <Part name="切れ目の無い長い語">
        <LongWords />
      </Part>
      <Part name="画像">
        <Images />
      </Part>
      <Part name="重ねる">
        <Overlays />
      </Part>
      <Part name="知らせ">
        <NoticeSamples />
      </Part>
      <Part name="一覧から選ぶ">
        <PickerSamples />
      </Part>
      <Part name="使い方の説明">
        <div className="max-w-drawer">
          {ASKED === 'one' ? <GuideSwap film={FILM} /> : <GuideSample film={FILM} />}
        </div>
      </Part>
      <Part name="手順">
        <StepSamples />
      </Part>
      <Part name="空">
        <EmptySamples />
      </Part>
      <Part name="表">
        <TableSamples />
      </Part>
      <Part name="節の頭">
        <SectionSamples />
      </Part>
      <Part name="タイム">
        <TimeSamples />
      </Part>
      <Part name="大きな薄い英字">
        <WordSamples />
      </Part>
      <Part name="すりガラスの板">
        <BoardSamples />
      </Part>
      <Part name="アイコン">
        <Icons />
      </Part>
    </main>
  );
}
