// 部品が、名前・つながり・状態を、読み上げに渡しているか。動き（焦点・キー・重なり）は、本物のブラウザで見る（scripts/look.mjs。DK-0089）。
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { BigWord } from './big-word.tsx';
import { Board } from './board.tsx';
import { Button, buttonClass } from './button.tsx';
import { Callout } from './callout.tsx';
import { Chip, ChipGroup, OpenChip, RemoveChip, Tag } from './chip.tsx';
import { DrawerLayer } from './drawer.tsx';
import { Empty, EmptySlot } from './empty.tsx';
import { SelectField, TextField } from './field.tsx';
import { IconButton } from './icon-button.tsx';
import { EditIcon } from './icons.tsx';
import { Pending, Picture, Skeleton } from './image.tsx';
import { Popover } from './popover.tsx';
import { UiProvider } from './provider.tsx';
import { Section } from './section.tsx';
import { arrange, Segmented } from './segmented.tsx';
import { Steps } from './steps.tsx';
import { Table } from './table.tsx';
import { Tabs } from './tabs.tsx';
import { Time, TimeDiff } from './time.tsx';
import { Checkbox, Switch } from './toggle.tsx';

const render = (node: React.ReactNode) => renderToStaticMarkup(<UiProvider>{node}</UiProvider>);
const attribute = (html: string, name: string) => html.match(new RegExp(`\\s${name}="([^"]*)"`))?.[1];
const none = vi.fn();

test('ボタンは、書かなければ、入力をまとめて送らない', () => {
  expect(render(<Button>開く</Button>)).toMatch(/^<button type="button"/);
  expect(render(<Button type="submit">送る</Button>)).toMatch(/^<button type="submit"/);
});

test('リンクも、ボタンと同じ見た目のクラスになる', () => {
  expect(attribute(render(<Button tone="quiet">開く</Button>), 'class')).toBe(buttonClass({ tone: 'quiet' }));
});

test('アイコンだけのボタンは、名前を持ち、絵は読み上げない', () => {
  const html = render(<IconButton label="名前を直す" icon={EditIcon} />);
  expect(html).toContain('aria-label="名前を直す"');
  expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
});

test('吹き出しを開くボタンに、名前と、開くことが付く', () => {
  const html = render(
    <Popover trigger={<IconButton label="設定" icon={EditIcon} />} title="表示の設定">
      中身
    </Popover>,
  );
  expect(html).toContain('aria-label="設定"');
  expect(html).toContain('aria-haspopup="dialog"');
  expect(html).toContain('aria-expanded="false"');
});

test('入力の欄は、名前・助け・誤りとつながる', () => {
  const plain = render(<TextField label="名前" value="" onChange={none} />);
  expect(attribute(plain, 'for')).toBe(plain.match(/<input[^>]*\sid="([^"]+)"/)?.[1]);
  expect(plain).not.toContain('aria-invalid');
  expect(plain).not.toContain('aria-describedby');

  const wrong = render(<TextField label="UID" hint="数字だけ" error="9桁で入れます" value="1" onChange={none} />);
  expect(wrong).toMatch(/<input[^>]*aria-invalid="true"/);
  const ids = attribute(wrong, 'aria-describedby')?.split(' ') ?? [];
  expect(ids).toHaveLength(2);
  for (const id of ids) expect(wrong).toContain(`<p id="${id}"`);
});

test('名前を見せない欄も、読み上げの名前は持つ', () => {
  expect(render(<TextField label="探す" hideLabel value="" onChange={none} />)).toMatch(/<label for="[^"]+" class="sr-only">探す<\/label>/);
});

test('誤りを入れる場所は、誤りが無いときから置いておく', () => {
  expect(render(<TextField label="名前" value="" onChange={none} />)).toContain('role="alert"');
});

test('数行の欄と、選ぶ欄も、名前とつながる', () => {
  for (const html of [
    render(<TextField label="伝えること" rows={3} value="a" onChange={none} />),
    render(<SelectField label="バージョン" value="b" onChange={none} options={[{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }]} />),
  ]) {
    expect(attribute(html, 'for')).toBe(html.match(/<(?:textarea|select)[^>]*\sid="([^"]+)"/)?.[1]);
  }
});

test('渡したキーの受け手は、1行の欄でも、数行の欄でも呼ばれる', () => {
  for (const rows of [undefined, 3]) {
    const onKeyDown = vi.fn();
    // 作った形から、欄そのものを取り出す（ここには、画面が無いので、キーを打てない）。
    const field = TextField({ label: '伝えること', value: '', onChange: none, rows, onKeyDown });
    const control = (field.props as { children: (c: object) => React.ReactElement<{ onKeyDown: (e: object) => void }> }).children({});
    expect(control.type).toBe(rows ? 'textarea' : 'input');
    control.props.onKeyDown({ key: 'a' });
    expect(onKeyDown).toHaveBeenCalledOnce();
  }
});

test('入り切りは、ブラウザの部品のまま', () => {
  expect(render(<Checkbox label="公開する" checked onChange={none} />)).toMatch(/<label[^>]*><input type="checkbox"[^>]*checked=""/);
  expect(render(<Checkbox label="この狩りを選ぶ" hideLabel checked={false} onChange={none} />)).toContain('<span class="sr-only">この狩りを選ぶ</span>');
  expect(render(<Switch label="録画する" checked={false} onChange={none} />)).toMatch(/<input type="checkbox" role="switch"/);
});

test('切替は、題を持つ組で、選んでいる1つだけに印が付く', () => {
  const html = render(<Segmented label="人数" value="b" onChange={none} options={[{ value: 'a', label: 'Solo' }, { value: 'b', label: 'Co-op' }]} />);
  expect(html).toMatch(/<fieldset[^>]*><legend[^>]*>人数<\/legend>/);
  expect(html.match(/type="radio"/g)).toHaveLength(2);
  expect(html.match(/checked=""/g)).toHaveLength(1);
  expect(new Set([...html.matchAll(/\sname="([^"]+)"/g)].map((m) => m[1])).size).toBe(1);
});

test('切替は、名前を1回だけ読み上げる（幅を測る写しは、読み上げに出ない）', () => {
  const html = render(<Segmented label="配置" hideLabel value="a" onChange={none} options={[{ value: 'a', label: 'ア' }, { value: 'b', label: 'イ' }]} />);
  expect(html).toContain('<legend class="sr-only">配置</legend>');
  expect(html.match(/>[^<]*ア[^<]*</g)).toHaveLength(1);
});

test('タブは、並びの名前と、選んでいる1つと、その中身をつなぐ', () => {
  const html = render(
    <Tabs label="条件の種類" value="b" onChange={none} items={[{ value: 'a', label: 'キャラ' }, { value: 'b', label: '武器' }]}>
      中身
    </Tabs>,
  );
  expect(html).toMatch(/role="tablist"[^>]*aria-label="条件の種類"|aria-label="条件の種類"[^>]*role="tablist"/);
  expect(html.match(/role="tab"/g)).toHaveLength(2);
  expect(html.match(/aria-selected="true"/g)).toHaveLength(1);
  expect(html).toMatch(/role="tabpanel"[^>]*>中身</);
});

test('押せる札は、入り切りを読み上げに伝える。選んだ札だけに、✓ が付く', () => {
  const chip = (checked: boolean) => render(<Chip checked={checked} onChange={none}>低凸</Chip>);
  expect(chip(true)).toContain('aria-pressed="true"');
  expect(chip(true)).toContain('<svg');
  expect(chip(false)).toContain('aria-pressed="false"');
  expect(chip(false)).not.toContain('<svg');
  expect(render(<ChipGroup label="タグ">中</ChipGroup>)).toMatch(/role="group" aria-label="タグ"/);
});

test('外す札は、することを読み上げる。開く札は、入れ物が開くことを伝える。読むだけの札は、押せない', () => {
  expect(render(<RemoveChip onRemove={none}>v2</RemoveChip>)).toMatch(/v2<span class="sr-only">[^<]*を外す<\/span>/);
  expect(render(<OpenChip>タグ</OpenChip>)).toContain('aria-haspopup="dialog"');
  expect(render(<Tag tone="fix">差し戻し</Tag>)).not.toMatch(/<button|tabindex/);
});

test('中に重ねる面は、横から出る入れ物の外では使えない', () => {
  expect(() => render(<DrawerLayer open title="面" onClose={none}>中</DrawerLayer>)).toThrow('Drawer の中');
});

describe('切替の並べ方', () => {
  const sides = [28, 22, 14, 6];
  test.each([
    ['広ければ、1段で、余白も広い', [40, 40], 400, true, { columns: 2, side: 28 }],
    ['狭くなると、先に余白を減らす', [40, 40], 171, true, { columns: 2, side: 22 }],
    ['✓ が入らない広さでは、✓ の分を取らない', [40, 40], 140, true, { columns: 2, side: 14 }],
    ['余白を減らしても入らなければ、段を分ける（7つは 4 と 3）', [28, 28, 28, 28, 28, 28, 28], 290, true, { columns: 4, side: 14 }],
    ['3つは 2 と 1', [42, 42, 42], 140, true, { columns: 2, side: 6 }],
    ['1つも並ばなければ、縦に積む', [420, 10], 300, true, { columns: 1, side: 6 }],
  ])('%s', (_, words, room, wide, want) => {
    expect(arrange(words, room, wide, sides)).toEqual(want);
  });

  test('広げないときは、名前の長さの合計で決まる', () => {
    expect(arrange([80, 20], 160, false, sides)).toEqual({ columns: 2, side: 14 });
    expect(arrange([80, 20], 160, true, sides)).not.toEqual({ columns: 2, side: 14 });
  });
});

test('画像は、届く前から枠の大きさが決まっている。主役のほかは、近づいてから取りに行く', () => {
  const html = render(<Picture src="/a.webp" alt="地図" ratio="3 / 4" />);
  expect(html).toContain('aspect-ratio:3 / 4');
  expect(html).toContain('loading="lazy"');
  expect(render(<Picture src="/a.webp" alt="" ratio="1" priority />)).toContain('loading="eager"');
});

test('場所が空の画像は、待たずに、届かなかったときの形になる', () => {
  const html = render(<Picture src="" alt="地図" ratio="1" />);
  expect(html).toMatch(/role="img" aria-label="地図"/);
  expect(html).not.toContain('src=');
});

test('仮の表示は、読み上げに、読み込み中だと1回だけ伝える', () => {
  const html = render(
    <Pending pending skeleton={<Skeleton lines={3} />}>
      本物
    </Pending>,
  );
  expect(html).toContain('aria-busy="true"');
  expect(html.match(/読み込み中/g)).toHaveLength(1);
  expect(html).not.toContain('本物');
  expect(html.match(/aria-hidden="true"/g)?.length).toBeGreaterThan(0);
  const done = render(
    <Pending pending={false} skeleton={<Skeleton />}>
      本物
    </Pending>,
  );
  expect(done).toContain('本物');
  expect(done).not.toContain('読み込み中');
});

test('待っているボタンは、押せないことを伝えるが、焦点を受けたままにする', () => {
  const html = render(<Button pending>送る</Button>);
  expect(html).toContain('aria-disabled="true"');
  expect(html).not.toMatch(/\sdisabled/);
  expect(html).toMatch(/>送る<\/button>$/);
  expect(render(<Button>送る</Button>)).not.toContain('aria-disabled');
});

test('残る知らせは、渡したものだけを出す', () => {
  expect(render(<Callout title="題" />)).not.toContain('<button');
  expect(render(<Callout title="題" />)).not.toContain('<svg');
  const html = render(
    <Callout tone="fix" title="差し戻しの理由" action={<Button>直す</Button>} onClose={none}>
      動画を差し替えてください
    </Callout>,
  );
  expect(html).toMatch(/<svg[^>]*aria-hidden="true"/);
  expect(html.match(/<button/g)).toHaveLength(2);
  expect(html).toContain('aria-label="閉じる"');
});

test('手順は、順番と、いまの段階と、済んだ段階を伝える', () => {
  const html = render(<Steps label="記録の申請" steps={['記録', '編成', '確認']} at={1} onBack={none} />);
  expect(html).toContain('<ol aria-label="記録の申請"');
  expect(html.match(/aria-current="step"/g)).toHaveLength(1);
  expect(html).toMatch(/aria-current="step"[^>]*>.*02.*編成/);
  expect(html.match(/済み/g)).toHaveLength(1);
  expect(html).toContain('aria-label="記録に戻る"');
  expect(render(<Steps label="記録の申請" steps={['記録', '編成', '確認']} at={0} onBack={none} />)).not.toContain('<button');
});

test('空の枠は読み上げず、空の文は読み上げる', () => {
  expect(render(<EmptySlot />)).toContain('aria-hidden="true"');
  expect(render(<Empty>まだありません</Empty>)).toMatch(/<p>まだありません<\/p>/);
});

test('表は、並べ方によらず、見出しと値のつながりを持つ', () => {
  const columns = [
    { key: 'id', head: '分類', rowHead: true, cell: (row: string) => row },
    { key: 'text', head: '中身', cell: () => '文' },
    { key: 'act', head: 'できること', quiet: true, cell: () => '押す' },
  ];
  for (const narrow of ['scroll', 'stack'] as const) {
    const html = render(<Table label="分け方" columns={columns} rows={['A', 'B']} rowKey={(row) => row} narrow={narrow} marked={(row) => row === 'B'} />);
    expect(html).toContain('<table role="table" aria-label="分け方">');
    expect(html.match(/<th role="columnheader" scope="col"/g)).toHaveLength(3);
    expect(html.match(/<th role="rowheader" scope="row"/g)).toHaveLength(2);
    expect(html.match(/<td role="cell"/g)).toHaveLength(4);
    // 値の横に添える見出しは、目で見るだけのもの（読み上げは、列の見出しのほうで伝える）。
    expect(html.match(/<span aria-hidden="true"[^>]*>中身<\/span>/g)).toHaveLength(2);
    expect(html).not.toMatch(/<span aria-hidden="true"[^>]*>(分類|できること)/);
    expect(html.match(/<tr role="row" aria-current="true">/g)).toHaveLength(1);
  }
});

test('節は、見出しの名前を持ち、見出しの段を選べる', () => {
  const html = render(
    <Section title="記録" note="補助">
      <Section title="中の節" level={3}>
        中身
      </Section>
    </Section>,
  );
  const [outer, inner] = [...html.matchAll(/<section aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
  expect(html).toMatch(new RegExp(`<h2 id="${outer}"[^>]*>記録</h2>`));
  expect(html).toMatch(new RegExp(`<h3 id="${inner}"[^>]*>中の節</h3>`));
});

test('タイムは、見せる字と、読み上げる文を分ける', () => {
  const words = (html: string) => [html.replace(/<span class="sr-only.*$/, '').replace(/<[^>]+>/g, ''), html.match(/<span class="sr-only[^>]*>([^<]*)</)?.[1]];
  expect(words(render(<Time ms={1_902_080} digits={2} />))).toEqual(['31:42.08', '31分42秒08']);
  for (const ms of [null, Number.NaN, Number.POSITIVE_INFINITY]) expect(words(render(<Time ms={ms} />))).toEqual(['—', 'なし']);
  expect(words(render(<TimeDiff ms={1_902_080} from={1_947_400} />))).toEqual(['−0:45', 'マイナス45秒']);
  expect(words(render(<TimeDiff ms={1_902_080} from={Number.NaN} />))).toEqual(['—', 'なし']);
  expect(render(<Time ms={0} />)).toMatch(/<span aria-hidden="true">0:00/);
});

test('大きな英字は読み上げず、画面の名前を見出しにする', () => {
  const html = render(<BigWord word="WISHES" title="祈願" />);
  expect(html).toContain('<h1 class="sr-only">祈願</h1>');
  expect(html).toMatch(/<div aria-hidden="true"[^>]*><span[^>]*>WISHES<\/span><\/div>/);
});

test('板は、名前のある区画になる', () => {
  expect(render(<Board label="計測">中身</Board>)).toMatch(/^<section aria-label="計測"/);
});
