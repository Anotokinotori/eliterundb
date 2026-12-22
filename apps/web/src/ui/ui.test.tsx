// 部品が、名前・つながり・状態を、読み上げに渡しているか。動き（焦点・キー・重なり）は、本物のブラウザで見る（scripts/look.mjs。DK-0089）。
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, test, vi } from 'vitest';
import { Button, buttonClass } from './button.tsx';
import { SelectField, TextField } from './field.tsx';
import { IconButton } from './icon-button.tsx';
import { EditIcon } from './icons.tsx';
import { Pending, Picture, Skeleton } from './image.tsx';
import { Popover } from './popover.tsx';
import { UiProvider } from './provider.tsx';
import { Checkbox, Segmented, Switch } from './toggle.tsx';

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
