// 規格の値で、入れ物1つ分の画面が組めるかを見るための、見本（モックの計測の準備の並び）。製品の画面ではない。
import { type ReactNode, useState } from 'react';
import { Button } from '../src/ui/button.tsx';
import { Drawer } from '../src/ui/drawer.tsx';
import { SelectField } from '../src/ui/field.tsx';
import { IconButton } from '../src/ui/icon-button.tsx';
import { AddIcon, EditIcon } from '../src/ui/icons.tsx';
import { Segmented } from '../src/ui/segmented.tsx';
import { Switch } from '../src/ui/toggle.tsx';

function Row({ name, children, action }: { name: string; children: ReactNode; action: ReactNode }) {
  return (
    <div className="flex min-h-control-l items-center border-t border-rule">
      <span className="w-16 text-ui font-bold text-mute">{name}</span>
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

export function PrepSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [route, setRoute] = useState('main');
  const [layout, setLayout] = useState('b');
  const [record, setRecord] = useState(true);
  return (
    <Drawer
      open={open}
      onClose={onClose}
      title="計測の準備"
      size="s"
      behind="stay"
      foot={
        <Button tone="main" className="w-full">
          計測開始
        </Button>
      }
    >
      <SelectField label="ルート" value={route} onChange={setRoute} options={[{ value: 'main', label: 'メインルート' }, { value: 'sub', label: 'サブルート' }]} />
      <div className="mt-6 flex min-h-16 items-center justify-between rounded-plate bg-wash px-4">
        <span className="text-ui font-bold">
          自己ベスト <span className="voice-data ml-1 text-sub text-mute">11.15</span>
        </span>
        <span className="voice-figure text-fig-xl">31:42</span>
      </div>
      <Segmented
        label="今日の鶴観"
        wide
        className="mt-6"
        value={layout}
        onChange={setLayout}
        options={[
          { value: 'a', label: '配置A' },
          { value: 'b', label: '配置B' },
          { value: 'c', label: '配置C' },
        ]}
      />
      <div className="mt-5 border-b border-rule">
        <Row name="条件" action={<IconButton label="条件を直す" icon={EditIcon} />}>
          <span className="voice-data text-ui">NPuI · Solo · PC</span>
        </Row>
        <Row name="編成" action={<IconButton label="編成を足す" icon={AddIcon} />}>
          <span className="rounded-in border border-dashed border-rule-strong px-2 py-1 text-note text-mute">不明</span>
        </Row>
      </div>
      <h3 className="mt-6 text-lead font-bold">PCのアプリ</h3>
      <p className="mt-1 text-sub text-mute">録画とタイマーの開始を分けられます。</p>
      <Switch className="mt-3" label="録画する" hint="タイマー開始前の待機中から録画" checked={record} onChange={setRecord} />
    </Drawer>
  );
}
