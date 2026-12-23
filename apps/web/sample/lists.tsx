// 見本：並べて見せる物（DK-0109）。
import { type ReactNode, useState } from 'react';
import { BigWord } from '../src/ui/big-word.tsx';
import { Board } from '../src/ui/board.tsx';
import { Button } from '../src/ui/button.tsx';
import { Tag } from '../src/ui/chip.tsx';
import { IconButton } from '../src/ui/icon-button.tsx';
import { EditIcon, ForwardIcon } from '../src/ui/icons.tsx';
import { Section } from '../src/ui/section.tsx';
import { Segmented } from '../src/ui/segmented.tsx';
import { Steps } from '../src/ui/steps.tsx';
import { type Column, Table } from '../src/ui/table.tsx';
import { Time, TimeDiff } from '../src/ui/time.tsx';

type Run = { id: string; day: string; route: string; set: string; ms: number | null; from: number; state: string };
const RUNS: Run[] = [
  { id: '1115', day: '11/15', route: 'メインルート', set: 'C', ms: 1_902_080, from: 1_947_400, state: '掲載済み' },
  { id: '1112', day: '11/12', route: 'ナタ入り別案', set: 'C', ms: 1_928_310, from: 1_947_400, state: '確認中' },
  { id: '1109', day: '11/9', route: 'メインルート', set: 'B', ms: 1_947_400, from: 1_902_080, state: '差し戻し' },
  { id: '1106', day: '11/6', route: 'メインルート', set: 'A', ms: null, from: 0, state: '中断' },
];
const RUN_COLUMNS: Column<Run>[] = [
  { key: 'day', head: '日付', rowHead: true, cell: (r) => <span className="voice-data">{r.day}</span> },
  { key: 'route', head: 'ルート', cell: (r) => <a href="#route">{r.route}</a> },
  { key: 'set', head: '鶴観', wideOnly: true, cell: (r) => r.set },
  { key: 'time', head: 'タイム', align: 'end', cell: (r) => <Time ms={r.ms} className="text-fig-s" /> },
  { key: 'diff', head: '自己ベストとの差', align: 'end', cell: (r) => (r.ms === null ? null : <TimeDiff ms={r.ms} from={r.from} />) },
  { key: 'state', head: '記録', cell: (r) => <Tag tone={r.state === '差し戻し' ? 'fix' : 'plain'}>{r.state}</Tag> },
  { key: 'act', head: 'できること', quiet: true, align: 'end', cell: (r) => <IconButton label={`${r.day} を直す`} icon={EditIcon} /> },
];

type Rule = { id: string; pick: string; stop: string };
const RULES: Rule[] = [
  { id: 'A', pick: '拾わなくてよい', stop: '最後の1体の体力が無くなった瞬間' },
  { id: 'B', pick: '精鋭が落とした聖遺物', stop: '最後の1体が落とした、はじめのアイテムが、地面に着いた瞬間' },
  { id: 'C', pick: '精鋭が落としたアイテムの全部', stop: '最後の1体が落としたものを、拾い終えた瞬間' },
];
const RULE_COLUMNS: Column<Rule>[] = [
  { key: 'id', head: '分類', rowHead: true, cell: (r) => <span className="voice-figure text-fig-s">{r.id}</span> },
  { key: 'pick', head: '途中で拾うもの', cell: (r) => r.pick },
  { key: 'stop', head: '時計を止める瞬間', cell: (r) => r.stop },
];

export function TableSamples() {
  return (
    <div className="grid gap-6">
      <Table label="狩りの一覧" columns={RUN_COLUMNS} rows={RUNS} rowKey={(r) => r.id} marked={(r) => r.id === '1112'} />
      <Table label="分類のちがい" columns={RULE_COLUMNS} rows={RULES} rowKey={(r) => r.id} narrow="stack" marked={(r) => r.id === 'B'} className="max-w-read" />
      <div className="max-w-90">
        <Table label="細い所の表" columns={RULE_COLUMNS} rows={RULES} rowKey={(r) => r.id} narrow="stack" />
      </div>
    </div>
  );
}

export function SectionSamples() {
  const [kind, setKind] = useState('all');
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <Section title="直近30日の本番" side={<Segmented label="見せるもの" hideLabel size="s" value={kind} onChange={setKind} options={[{ value: 'all', label: '全部' }, { value: 'best', label: '自己ベスト' }]} />}>
        <p>中身</p>
      </Section>
      <Section title="ホームに載っている記録" note="400EE・Solo">
        <Section level={3} title="節の中の節" side={<Button size="s" tone="quiet">足す</Button>}>
          <p>中身</p>
        </Section>
      </Section>
      <Section title="線で区切った並び" lined>
        {['公開記録とヘルプ', '狩り履歴と区間', 'ルート'].map((name) => (
          <p key={name} className="border-b border-rule py-3 text-ui font-bold">
            {name}
          </p>
        ))}
      </Section>
    </div>
  );
}

export function TimeSamples() {
  return (
    <div className="flex flex-col gap-4">
      <p className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <Time ms={1_902_080} className="text-fig-3xl" />
        <Time ms={1_902_080} digits={2} className="text-fig-2xl" />
        <Time ms={3_723_456} digits={2} className="text-fig-xl" />
        <Time ms={121_430} digits={1} className="text-fig-m" />
        <Time ms={-2000} digits={2} className="text-fig-l" />
        <Time ms={null} className="text-fig-l" />
      </p>
      <p className="flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <Time ms={1_669_000} voice="rank" className="text-fig-s font-bold" />
        <TimeDiff ms={1_902_080} from={1_947_400} />
        <TimeDiff ms={1_947_400} from={1_902_080} digits={1} />
        <TimeDiff ms={1_902_080} from={1_902_900} />
      </p>
    </div>
  );
}

export function WordSamples() {
  return (
    <div className="flex flex-col gap-8">
      <BigWord word="WISHES" title="見本：祈願" size="l">
        <Button size="s">取り込む</Button>
      </BigWord>
      <BigWord word="MY HUNT" title="見本：自分の狩り">
        <Button tone="ghost">ホーム</Button>
        <Button tone="ghost">狩り履歴</Button>
      </BigWord>
      <div>
        <BigWord word="ROUTE" title="見本：ルート" edge="covered" />
        <div className="h-16 rounded-plate bg-ink-soft" />
      </div>
      <BigWord word="LEADERBOARD" title="見本：記録" edge="whole" />
    </div>
  );
}

function Panel({ children }: { children?: ReactNode }) {
  return (
    <Board label="板" className="flex w-full max-w-90 flex-col gap-4 p-5">
      <Steps label="板の中の手順" steps={['現在の配置', '理想の配置', '調整スケジュール']} at={1} onBack={() => {}} />
      <p className="text-sub text-mute">補助の文字 メインルート</p>
      <Time ms={1_902_080} className="text-fig-2xl" />
      <Segmented label="配置" size="s" value="B" onChange={() => {}} options={[{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }, { value: 'C', label: 'C' }]} />
      <Button tone="main">計測開始</Button>
      {children}
    </Board>
  );
}

export function BoardSamples() {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      {/* 地図の代わりの、いちばん暗い所と、明るい模様。本物の地図の絵は、見本に入れない。 */}
      <div data-ground="dark" className="rounded-plate bg-ink p-4">
        <Panel>
          <a href="#board" className="flex w-fit items-center gap-1 text-sub font-bold underline underline-offset-4">
            計測の設定 <ForwardIcon size="s" />
          </a>
        </Panel>
      </div>
      <div data-ground="light" className="rounded-plate bg-sheet p-4" style={{ backgroundImage: 'repeating-linear-gradient(45deg, var(--color-edge) 0 12px, var(--color-sheet) 12px 40px)' }}>
        <Panel />
      </div>
    </div>
  );
}
