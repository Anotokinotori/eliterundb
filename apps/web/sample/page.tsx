import { type ReactNode, useEffect, useState } from 'react';
import { Button, buttonClass } from '../src/ui/button.tsx';
import { DRAWER_PICK, Drawer } from '../src/ui/drawer.tsx';
import { SelectField, TextField } from '../src/ui/field.tsx';
import { IconButton } from '../src/ui/icon-button.tsx';
import { AddIcon, BackIcon, CheckIcon, CloseIcon, EditIcon, ForwardIcon, NoImageIcon, OpenBelowIcon, SearchIcon, SettingsIcon } from '../src/ui/icons.tsx';
import { Pending, Picture, Skeleton } from '../src/ui/image.tsx';
import { Popover } from '../src/ui/popover.tsx';
import { Checkbox, Segmented, Switch } from '../src/ui/toggle.tsx';
import four from './art/four.svg';
import one from './art/one.svg';
import three from './art/three.svg';
import two from './art/two.svg';
import { PrepSheet } from './prep.tsx';

const ART = [one, two, three, four];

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
  const [layout, setLayout] = useState('b');
  const [mode, setMode] = useState('solo');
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
      <div className="flex max-w-drawer-s flex-col items-start gap-5">
        <Segmented
          label="今日の鶴観"
          wide
          className="w-full"
          value={layout}
          onChange={setLayout}
          options={[
            { value: 'a', label: '配置A' },
            { value: 'b', label: '配置B' },
            { value: 'c', label: '配置C' },
          ]}
        />
        <Segmented
          label="人数"
          tone="strong"
          value={mode}
          onChange={setMode}
          options={[
            { value: 'solo', label: 'Solo' },
            { value: 'coop', label: 'Co-op' },
          ]}
        />
      </div>
    </div>
  );
}

const LONG = 'Abcdefghij'.repeat(6);

function LongWords() {
  return (
    <div className="flex flex-col items-start gap-5 md:max-w-drawer-s">
      <Button tone="quiet">{LONG}</Button>
      <TextField label="欄" value={LONG} onChange={() => {}} error={LONG} className="w-full" />
      <Segmented label="切替" value="a" onChange={() => {}} options={[{ value: 'a', label: LONG }, { value: 'b', label: 'B' }]} />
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

function Overlays() {
  // 撮る道具が、開いた形をじかに出せるように、はじめの状態を URL から読む。
  const [open, setOpen] = useState(() => new URLSearchParams(location.search).get('open'));
  const [picked, setPicked] = useState(0);
  const [wish, setWish] = useState('');
  const [other, setOther] = useState(0);
  const who = PEOPLE[picked] ?? '';
  return (
    <div className="flex flex-col items-start gap-5">
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => setOpen('prep')}>計測の準備</Button>
        <Button tone="quiet" onClick={() => setOpen('form')}>
          入力の途中がある
        </Button>
        <Popover trigger={<Button tone="quiet">吹き出し</Button>} title="並べ替え">
          <Segmented label="順" hideLabel value="new" onChange={() => {}} options={[{ value: 'new', label: '新しい' }, { value: 'fast', label: '速い' }]} />
          <p className="mt-3 text-sub text-mute">後ろの画面は、そのまま使えます。</p>
        </Popover>
        <Popover trigger={<IconButton label="設定" icon={SettingsIcon} />} title="表示の設定" align="end">
          <Switch label="地図を出す" checked onChange={() => {}} />
        </Popover>
        <Button tone="ghost" onClick={() => setOther((n) => n + 1)}>
          候補でないボタン {other}
        </Button>
      </div>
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

      <Drawer open={open === 'detail'} onClose={() => setOpen(null)} title={`${who} の詳細`} size="l" behind="swap" contentKey={who}>
        <p className="voice-name text-fig-l">{who}</p>
        <p className="mt-4">後ろの一覧の、別の候補を押すと、開いたまま中身が替わります。</p>
        <Button size="s" tone="quiet" className="mt-4" onClick={() => setPicked((i) => (i + 1) % PEOPLE.length)}>
          次の候補
        </Button>
        <div className="mt-6 flex flex-col">
          {Array.from({ length: 24 }, (_, i) => (
            <div key={i} className="flex justify-between border-b border-rule py-2">
              <span>項目 {i + 1}</span>
              <span className="voice-data">{(i + 1) * 100}</span>
            </div>
          ))}
        </div>
        <Button className="mt-6">いちばん下の操作</Button>
      </Drawer>
      <PrepSheet open={open === 'prep'} onClose={() => setOpen(null)} />
      <Drawer
        open={open === 'form'}
        onClose={() => setOpen(null)}
        title="祈願を足す"
        size="s"
        behind="stay"
        foot={
          <>
            <Button tone="ghost" onClick={() => setOpen(null)}>
              やめる
            </Button>
            <Button onClick={() => setOpen(null)}>保存する</Button>
          </>
        }
      >
        <TextField label="名前" value={wish} onChange={setWish} />
        <p className="mt-4 text-sub text-mute">後ろを押しても、閉じません。</p>
      </Drawer>
    </div>
  );
}

function Icons() {
  const all = { AddIcon, BackIcon, CheckIcon, CloseIcon, EditIcon, ForwardIcon, NoImageIcon, OpenBelowIcon, SearchIcon, SettingsIcon };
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
  // 書体が届いたことを、撮る道具が見る印。
  useEffect(() => {
    void document.fonts.ready.then(() => document.documentElement.setAttribute('data-fonts', 'ready'));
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
      </Part>
      <Part name="入力">
        <Fields />
      </Part>
      <Part name="選ぶ">
        <Toggles />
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
      <Part name="アイコン">
        <Icons />
      </Part>
    </main>
  );
}
