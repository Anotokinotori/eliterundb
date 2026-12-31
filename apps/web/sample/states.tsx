// 見本：知らせと状態（DK-0107・DK-0108）。
import { type FormEvent, useState } from 'react';
import { Button } from '../src/ui/button.tsx';
import { Callout } from '../src/ui/callout.tsx';
import { Drawer } from '../src/ui/drawer.tsx';
import { Empty, EmptySlot } from '../src/ui/empty.tsx';
import { TextField } from '../src/ui/field.tsx';
import { notify } from '../src/ui/notice-list.ts';
import { Steps } from '../src/ui/steps.tsx';
import { Switch } from '../src/ui/toggle.tsx';

// 開いている入れ物の上に出すために、確かめの道具（look.mjs）が呼ぶ。
Object.assign(window, { notify });

/** 押した回数を、画面に出さずに数える（look.mjs が見る）。 */
const count = (name: string) => {
  const { dataset } = document.documentElement;
  dataset[name] = String(Number(dataset[name] ?? 0) + 1);
};

export function NoticeSamples() {
  const [shown, setShown] = useState(true);
  const [late, setLate] = useState(false);
  return (
    <div className="flex flex-col items-start gap-5">
      <div className="flex flex-wrap gap-3">
        <Button onClick={() => notify({ text: 'ルートを複製しました' })}>済んだこと</Button>
        <Button onClick={() => notify({ text: '11月15日の狩りを消しました', action: { label: '取り消す', onClick: () => count('undone') } })}>取り消せること</Button>
        <Button onClick={() => notify({ tone: 'fail', key: 'send', text: '記録を送れませんでした。入力したものは、この端末に残っています', action: { label: 'もう一度送る', onClick: () => count('resent') } })}>
          うまくいかないこと
        </Button>
        <Button tone="quiet" onClick={() => setLate(true)}>
          あとから出る
        </Button>
      </div>
      <div className="grid w-full max-w-read gap-3">
        <Callout tone="fix" title="差し戻しの理由" action={<Button size="s">直す</Button>}>
          動画の冒頭に、計測開始が映っていません。開始から映っている動画に差し替えてください。
        </Callout>
        <Callout tone="done" title="申請を受け付けました">
          結果は、この画面と Discord に届きます。
        </Callout>
        {shown ? (
          <Callout onClose={() => setShown(false)}>
            配置の仕組みは、
            <a href="#guide" className="font-bold underline underline-offset-4">
              こちらの解説
            </a>
            にあります。
          </Callout>
        ) : null}
        {late ? (
          <Callout title="新しい版があります" say="新しい版があります" action={<Button size="s">読み直す</Button>} onClose={() => setLate(false)} />
        ) : null}
        <Callout title="題だけ" />
      </div>
      <Button tone="ghost">知らせのあとのボタン</Button>
    </div>
  );
}

const STEPS = ['記録', '編成', '確認'] as const;

function Walk({ label, steps = STEPS }: { label: string; steps?: readonly [string, string, string] }) {
  const [at, setAt] = useState(0);
  return (
    <div data-steps={label}>
      <Steps label={label} steps={steps} at={at} onBack={() => setAt((n) => n - 1)} />
      {/* 中身ごと替わる、次へのボタン。 */}
      <div key={at} className="mt-6 flex justify-center">
        {at < 2 ? (
          <Button tone="main" onClick={() => setAt((n) => n + 1)}>
            次へ
          </Button>
        ) : (
          <Button tone="main" onClick={() => setAt(0)}>
            はじめから
          </Button>
        )}
      </div>
    </div>
  );
}

export function StepSamples() {
  const [open, setOpen] = useState(false);
  return (
    <div className="flex flex-col gap-8">
      <Walk label="記録の申請" />
      <div className="flex flex-wrap items-start gap-6">
        <div className="w-full max-w-90 rounded-plate bg-sheet p-4 shadow-rest">
          <Walk label="配置の調整" steps={['現在の配置', '理想の配置', '調整スケジュール']} />
        </div>
        <div className="w-full max-w-90">
          <Steps label="戻るの無い手順" steps={['トークン', '申請']} at={1} />
        </div>
      </div>
      <Button className="self-start" onClick={() => setOpen(true)}>
        入れ物の中の手順
      </Button>
      <Drawer open={open} onClose={() => setOpen(false)} title="録画から取り込む">
        <Walk label="取り込み" />
      </Drawer>
    </div>
  );
}

export function EmptySamples() {
  return (
    <div className="grid gap-5 md:grid-cols-2">
      <Empty className="min-h-40">「かな」に当てはまる項目はありません</Empty>
      <Empty className="min-h-40" action={<Button tone="main">祈願履歴を取り込む</Button>} />
      <div className="grid grid-cols-4 gap-3">
        <Empty className="aspect-3/4" action={<Button size="s">選ぶ</Button>} />
        <EmptySlot className="aspect-3/4" />
        <EmptySlot className="aspect-3/4" />
        <EmptySlot className="aspect-3/4" />
      </div>
      <div className="grid content-start gap-2">
        <EmptySlot className="h-12" />
        <EmptySlot className="h-12" />
        <EmptySlot className="h-12" />
      </div>
    </div>
  );
}

export function PendingSamples() {
  const [wait, setWait] = useState(false);
  const [sending, setSending] = useState(false);
  const [name, setName] = useState('');
  const send = (event: FormEvent) => {
    event.preventDefault();
    count('sent');
    setSending(true);
    setTimeout(() => setSending(false), 1500);
  };
  return (
    <div className="mt-6 flex flex-col items-start gap-4">
      <Switch label="終わるのを待っている形にする" checked={wait} onChange={setWait} />
      <div className="flex flex-wrap items-center gap-3">
        <Button tone="main" pending={wait} onClick={() => count('pressed')}>
          記録を送る
        </Button>
        <Button pending={wait} onClick={() => count('pressed')}>
          保存する
        </Button>
        <Button tone="quiet" size="s" pending={wait} onClick={() => count('pressed')}>
          もう一度
        </Button>
        <Button tone="ghost" pending={wait} onClick={() => count('pressed')}>
          控えめ
        </Button>
        <Button tone="text" pending={wait} onClick={() => count('pressed')}>
          字だけ
        </Button>
        <span className="rounded-part on-ink p-2">
          <Button tone="quiet" pending={wait} onClick={() => count('pressed')}>
            黒い面で待つ
          </Button>
        </span>
      </div>
      <form className="flex flex-wrap items-end gap-3" onSubmit={send}>
        <TextField label="送る名前" value={name} onChange={setName} />
        <Button type="submit" pending={sending}>
          送る
        </Button>
      </form>
    </div>
  );
}
