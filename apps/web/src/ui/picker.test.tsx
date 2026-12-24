// 一覧から選ぶ部品の、動き方の決まり・探し方・選び方と、読み上げに渡す形（DK-0120）。焦点とキーは、本物のブラウザで見る（scripts/look.mjs）。
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import type { KeyboardEvent } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import { NameBreaks } from './name-breaks.tsx';
import { type Choice, chosenOf, isFull, press, remove } from './picker-choice.ts';
import { nextAt } from './picker-move.ts';
import { Picker, type PickGroup, type PickItem } from './picker.tsx';
import { UiProvider } from './provider.tsx';
import { finds, searchable } from './search-text.ts';

const key = (name: string, more = {}) => ({ key: name, isComposing: false, keyCode: 0, ...more }) as unknown as KeyboardEvent;

describe('矢印の動き', () => {
  // 4列。1つめのまとまりは 6 個、2つめは 3 個。まとまりの間は、広く空く。
  const place = (column: number, top: number) => ({ left: column * 80, top, width: 80 });
  const places = [place(0, 0), place(1, 0), place(2, 0), place(3, 0), place(0, 100), place(1, 100), place(0, 260), place(1, 260), place(2, 260)];
  test.each([
    ['ArrowRight', 0, 1],
    ['ArrowRight', 3, 4],
    ['ArrowRight', 5, 6],
    ['ArrowRight', 8, undefined],
    ['ArrowLeft', 4, 3],
    ['ArrowLeft', 0, undefined],
    ['ArrowDown', 1, 5],
    ['ArrowDown', 3, 5],
    ['ArrowDown', 5, 7],
    ['ArrowDown', 7, undefined],
    ['ArrowUp', 8, 5],
    ['ArrowUp', 6, 4],
    ['ArrowUp', 4, 0],
    ['ArrowUp', 2, undefined],
    ['Home', 7, 0],
    ['End', 1, 8],
    ['a', 1, undefined],
  ])('%s：%d 番から %s 番へ', (name, from, to) => {
    expect(nextAt(key(name), from, places)).toBe(to);
  });
  test('1列の並びでは、左右では動かない', () => {
    const rows = [place(0, 0), place(0, 50), place(0, 100)];
    expect(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].map((name) => nextAt(key(name), 1, rows, true))).toEqual([undefined, undefined, 0, 2]);
  });
  test('段の上端が、端数でずれていても、同じ段とみる', () => {
    const uneven = [place(0, 0), place(1, 0.4), place(0, 100.3), place(1, 100)];
    expect([nextAt(key('ArrowDown'), 0, uneven), nextAt(key('ArrowDown'), 1, uneven), nextAt(key('ArrowUp'), 3, uneven)]).toEqual([2, 3, 1]);
  });
  test('日本語の変換の途中のキーでは、動かない', () => {
    expect(nextAt(key('ArrowDown', { isComposing: true }), 0, places)).toBeUndefined();
  });
});

describe('名前で探す', () => {
  const has = (typed: string, ...names: string[]) => finds(names.map(searchable), searchable(typed));
  test.each([
    ['ふり', 'フリーナ'],
    ['フリ', 'フリーナ'],
    ['ふりーな', 'フリーナ'],
    ['ﾌﾘ', 'フリーナ'],
    ['furi', 'Furina'],
    ['ＦＵＲＩ', 'Furina'],
    ['hu tao', 'Hu Tao'],
    ['アンバーの', 'アンバーのうさぎ'],
    ['なかった想', '遂げられなかった想い'],
  ])('%s で、%s が見つかる', (typed, name) => {
    expect(has(typed, 'ほかの名前', name)).toBe(true);
  });
  test('続いていない字・違う字では、見つからない', () => {
    expect([has('フナ', 'フリーナ'), has('フリン', 'フリーナ')]).toEqual([false, false]);
  });
  test('目録のどの名前も、どこから、どこまでを打っても、見つかる', () => {
    const missed: string[] = [];
    let seen = 0;
    for (const { name } of CATALOG_BASE) {
      for (const one of [name.ja, name.en]) {
        const chars = Array.from(one);
        const whole = [searchable(one)];
        for (let from = 0; from < chars.length; from++) {
          for (let to = from + 1; to <= chars.length; to++) {
            seen++;
            if (!finds(whole, searchable(chars.slice(from, to).join('')))) missed.push(`${one}：${chars.slice(from, to).join('')}`);
          }
        }
      }
    }
    expect(seen).toBeGreaterThan(10_000);
    expect(missed).toEqual([]);
  });
});

describe('選び方', () => {
  const onChange = vi.fn();
  const last = () => onChange.mock.lastCall?.[0] as unknown;
  test('1つだけ：押すたびに、その品になる。選んでいる品を押しても、外れずに、知らせる', () => {
    const one: Choice = { pick: 'one', value: 'a', onChange };
    press(one, 'b', 'in');
    expect(last()).toBe('b');
    press(one, 'a', 'in');
    expect(last()).toBe('a');
    remove(one, 'a');
    expect(last()).toBeNull();
    expect([chosenOf(one), chosenOf({ ...one, value: null }), isFull(one)]).toEqual([[{ id: 'a', mark: 'in' }], [], false]);
  });
  test('いくつでも：選んだ順に足し、もう1度押すと外れる', () => {
    const many: Choice = { pick: 'many', value: ['c', 'a'], onChange };
    press(many, 'b', 'in');
    expect(last()).toEqual(['c', 'a', 'b']);
    press(many, 'c', 'in');
    expect(last()).toEqual(['a']);
  });
  test('数に達したら、足さずに false を返す。選んでいる物は、外せる', () => {
    const many: Choice = { pick: 'many', value: ['a', 'b'], onChange, max: 2 };
    onChange.mockClear();
    expect([isFull(many), press(many, 'c', 'in'), onChange.mock.calls.length]).toEqual([true, false, 0]);
    expect(press(many, 'a', 'in')).toBe(true);
    expect(last()).toEqual(['b']);
  });
  test('含める・除く：反対の側の品を押すと、移る。同じ側なら、外れる', () => {
    const sides: Choice = { pick: 'sides', value: { in: ['a'], out: ['b'] }, onChange, sides: { in: '入', out: '除' }, max: 2 };
    press(sides, 'a', 'out');
    expect(last()).toEqual({ in: [], out: ['b', 'a'] });
    press(sides, 'b', 'in');
    expect(last()).toEqual({ in: ['a', 'b'], out: [] });
    press(sides, 'b', 'out');
    expect(last()).toEqual({ in: ['a'], out: [] });
    remove(sides, 'a');
    expect(last()).toEqual({ in: [], out: ['b'] });
  });
  test('数に達していても、除くほうには足せる', () => {
    const sides: Choice = { pick: 'sides', value: { in: ['a'], out: [] }, onChange, sides: { in: '入', out: '除' }, max: 1 };
    expect([press(sides, 'b', 'in'), press(sides, 'b', 'out')]).toEqual([false, true]);
    expect(last()).toEqual({ in: ['a'], out: ['b'] });
  });
});

describe('読み上げに渡す形', () => {
  const GROUPS: readonly PickGroup<PickItem>[] = [
    { name: '★5', items: [{ id: 'a', name: '白い剣' }, { id: 'b', name: '遠い弓' }] },
    { name: '★4', items: [{ id: 'c', name: '砂の書' }] },
  ];
  const draw = (more: Choice & { only?: (item: PickItem) => boolean; opens?: boolean; seats?: false; search?: false; onClearOnly?: () => void }) =>
    renderToStaticMarkup(
      <UiProvider>
        <Picker label="品" groups={GROUPS} picture={() => <i />} {...more} />
      </UiProvider>,
    );
  const options = (html: string) => [...html.matchAll(/<div role="(?:option|button)"[^>]*>/g)].map(([tag]) => tag);
  const none = vi.fn();

  test('一覧は listbox。Tab で入るのは1つだけで、選んでいる品', () => {
    const html = draw({ pick: 'many', value: ['b'], onChange: none, max: 4 });
    expect(html).toMatch(/role="listbox" aria-label="品" aria-multiselectable="true" aria-describedby/);
    expect(html).toContain('4つまで選べます');
    expect(options(html).map((tag) => [tag.includes('aria-selected="true"'), tag.includes('tabindex="0"')])).toEqual([[false, false], [true, true], [false, false]]);
  });
  test('何も選んでいなければ、Tab で、はじめの品に入る。1つだけ選ぶ一覧は、いくつも選べるとは言わない', () => {
    const html = draw({ pick: 'one', value: null, onChange: none });
    expect(options(html).map((tag) => tag.includes('tabindex="0"'))).toEqual([true, false, false]);
    expect(html).not.toContain('aria-multiselectable');
  });
  test('まとまりは、見出しで名前が付く', () => {
    const html = draw({ pick: 'one', value: null, onChange: none });
    const ids = [...html.matchAll(/role="group" aria-labelledby="([^"]+)"/g)].map((m) => m[1]);
    expect(ids.map((id) => html.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))?.[1])).toEqual(['★5', '★4']);
  });
  test('含める・除くは、品の名前に、言葉で添える', () => {
    const html = draw({ pick: 'sides', value: { in: ['a'], out: ['c'] }, onChange: none, sides: { in: '入っている', out: '入っていない' } });
    expect(html).toContain('、入っている</span>');
    expect(html).toContain('、入っていない</span>');
    expect(html).toContain('aria-label="砂の書（入っていない）を外す"');
  });
  test('絞って隠れた品も、席には残り、外せる', () => {
    const html = draw({ pick: 'many', value: ['c'], onChange: none, only: (item) => item.id === 'a' });
    expect(options(html)).toHaveLength(1);
    expect(html).toContain('aria-label="砂の書を外す"');
  });
  test('値に、一覧に無い品があれば、それも席に出て、外せる（数に入っているため）', () => {
    const html = draw({ pick: 'many', value: ['gone', 'a'], onChange: none, max: 2 });
    expect([...html.matchAll(/aria-label="([^"]*を外す)"/g)].map((m) => m[1])).toEqual(['一覧に無いものを外す', '白い剣を外す']);
    expect(html).toMatch(/>2(<!-- -->)?\/(<!-- -->)?2</);
  });
  test('はじめの分だけが出ている間も、Tab で入れる品がある（選んでいる品が、まだ出ていないとき）', () => {
    const items = Array.from({ length: 100 }, (_, i) => ({ id: `n${i}`, name: `${i} 番` }));
    const html = renderToStaticMarkup(
      <UiProvider>
        <Picker pick="one" label="品" groups={[{ items }]} value="n80" onChange={none} />
      </UiProvider>,
    );
    expect(options(html)).toHaveLength(60);
    expect(options(html).filter((tag) => tag.includes('tabindex="0"'))).toHaveLength(1);
  });
  test('絞ったせいで何も無いときは、外すと何件になるかを示す', () => {
    const html = draw({ pick: 'many', value: [], onChange: none, only: () => false, onClearOnly: none });
    expect(html).toContain('当てはまるものがありません');
    expect(html).toContain('絞り込みを外す（3件）');
  });
  test('使う側が、選んだ物を自分で並べるときは、席を出さず、数だけにする', () => {
    const html = draw({ pick: 'many', value: ['a', 'b'], onChange: none, max: 2, seats: false });
    expect(html).not.toContain('選んでいるもの');
    expect(html).toMatch(/>2(<!-- -->)?\/(<!-- -->)?2</);
    expect(draw({ pick: 'many', value: ['a'], onChange: none, seats: false })).not.toMatch(/>1(<!-- -->)?\//);
  });
  test('探す欄の要らない、数の少ない一覧では、席も出さない。上限があれば、数だけ出す', () => {
    const html = draw({ pick: 'one', value: 'a', onChange: none, search: false });
    expect(html).not.toMatch(/選んでいるもの|<input/);
    expect(draw({ pick: 'many', value: ['a'], onChange: none, max: 2, search: false })).toMatch(/>1(<!-- -->)?\/(<!-- -->)?2</);
  });
  test('詳細が開く一覧は、押しボタンの並びで、席は無い', () => {
    const html = draw({ pick: 'one', value: 'b', onChange: none, opens: true });
    expect(html).not.toContain('role="listbox"');
    expect(html).not.toContain('選んでいるもの');
    expect(options(html).map((tag) => [tag.includes('aria-current="true"'), tag.includes('data-drawer-pick')])).toEqual([[false, true], [true, true], [false, true]]);
  });
});

test('名前の、折れてよい所：かなと漢字の境目・かっこの前・中点とハイフンのあと', () => {
  const pieces = (name: string) => renderToStaticMarkup(<NameBreaks>{name}</NameBreaks>).split(/<wbr\/?>/);
  expect(pieces('現在の配置')).toEqual(['現在の', '配置']);
  expect(pieces('Traveler（Lumine・水）')).toEqual(['Traveler', '（Lumine・', '水）']);
  expect(pieces('Mountain-Bracing Bolt')).toEqual(['Mountain-', 'Bracing Bolt']);
  expect(pieces('Raiden Shogun')).toEqual(['Raiden Shogun']);
});
