// ゲームの物の部品：名前・絵の無いとき・選ぶ品・編成の替え方を、表の全部で見る（DK-0127〜DK-0132）。見た目と操作は、本物のブラウザで見る（scripts/look.mjs）。
import { type ArtifactSetKey, ARTIFACT_SLOTS, type CatalogEntry, catalogOf, type CharacterBuild, type CharacterKey, characterKeyOf, pictureFileOf, type WeaponKey } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, test, vi } from 'vitest';
import type { SelectFieldProps } from '../ui/field.tsx';
import { UiProvider } from '../ui/provider.tsx';
import { CharacterPicker } from './character-picker.tsx';
import { type Game, GameProvider } from './context.tsx';
import { ELEMENTS } from './labels.ts';
import { Faces, Lineup, sayTeam } from './lineup.tsx';
import { artifactLetters, fullName, personLetters, personOf, setName, shortName, weaponLetters } from './names.ts';
import { addPerson, armsOf, hasBranches, peopleOf } from './people.ts';
import { ArtifactPicture, CharacterFace, WeaponPicture } from './pictures.tsx';
import { Plate, WeaponPlate } from './plate.tsx';
import { again, blank, canFill, ownedOf, picked, sameAs, withCharacter, withConstellation, withOwned, withRefinement, withWeapon } from './team.ts';
import { TeamPicker } from './team-picker.tsx';
import { elementHue, toneHue } from './tone.ts';

/** 描いた欄。試験の中で、選んだことにして、使う側に渡る値を見る。 */
const fields = vi.hoisted((): Pick<SelectFieldProps<string>, 'label' | 'onChange'>[] => []);
vi.mock('../ui/field.tsx', async (load) => {
  const real = await load<typeof import('../ui/field.tsx')>();
  return {
    ...real,
    SelectField: (props: SelectFieldProps<string>) => {
      fields.push(props);
      return <real.SelectField {...props} />;
    },
  };
});

const CATALOG = catalogOf(CATALOG_BASE);
const { characters, weapons, artifactSets } = CATALOG;
const person = (key: string) => key as CharacterKey;
const arm = (key: string) => key as WeaponKey;
const [FURINA, RAIDEN, KOKOMI, LUMINE, HYDRO_LUMINE, PYRO_LUMINE, NOBODY] = ['10000089', '10000052', '10000054', '10000007', '10000007-703', '10000007-702', '10009999'].map(person) as [CharacterKey, CharacterKey, CharacterKey, CharacterKey, CharacterKey, CharacterKey, CharacterKey];
const NOTHING = arm('19999');

const halted: Game['src'] = () => '';
const served: Game['src'] = ({ kind, key }, form, slot) => `/${kind}/${form}/${key}${slot ?? ''}`;
const draw = (children: ReactNode, src = halted) =>
  renderToStaticMarkup(
    <UiProvider>
      <GameProvider catalog={CATALOG} src={src}>
        {children}
      </GameProvider>
    </UiProvider>,
  );
const said = (html: string) => [...html.matchAll(/aria-label="([^"]*)"/g)].map((m) => m[1]);
const seen = (html: string) => html.replace(/<[^>]+>/g, ' ');

describe('名前', () => {
  test('短い名前は、別の人と、同じにならない（旅人の2人を除く）', () => {
    const names = [...new Set(characters.map(({ key }) => personOf(key)))].map((key) => shortName(CATALOG, key));
    expect(names.filter((name, i) => names.indexOf(name) < i)).toEqual(['Traveler']);
  });
  test('短い名前は、どれも 11 字まで', () => {
    expect(characters.map(({ key }) => shortName(CATALOG, key)).filter((name) => name.length > 11)).toEqual([]);
  });
  test('2語の名前は、呼び名のほうを残す', () => {
    expect(['10000002', '10000052', '10000058', '10000046'].map((key) => shortName(CATALOG, person(key)))).toEqual(['Ayaka', 'Raiden', 'Yae Miko', 'Hu Tao']);
  });
  test('あとから足された人と、短い名前が重なったら、縮めない', () => {
    const twin: CatalogEntry = { kind: 'character', key: person('10000900'), name: { ja: '別の人', en: 'Somebodyelse Ayaka' }, rarity: 5, element: 'cryo', weaponType: 'sword', icon: 'UI_AvatarIcon_Twin', cost: 'limited5' };
    const more = catalogOf(CATALOG_BASE, [twin]);
    expect(['10000002', '10000900'].map((key) => shortName(more, person(key)))).toEqual(['Kamisato Ayaka', 'Somebodyelse Ayaka']);
  });
  test('旅人には、2人のどちらかと、決まっていれば元素を、添える', () => {
    expect([fullName(CATALOG, LUMINE), fullName(CATALOG, HYDRO_LUMINE), fullName(CATALOG, person('10000117-11702')), fullName(CATALOG, FURINA)]).toEqual(['Traveler（Lumine）', 'Traveler（Lumine・水）', 'Manekin（炎）', 'Furina']);
  });
  test('読み上げの名前は、表の全部で、1つずつ違う', () => {
    expect(new Set(characters.map(({ key }) => fullName(CATALOG, key))).size).toBe(characters.length);
  });
  test('絵の代わりの字は、全部の人・武器・セットで、枠に合う長さになる', () => {
    const all = [...characters.map(({ key }) => personLetters(CATALOG, key)), ...weapons.map(({ key }) => weaponLetters(CATALOG, key)), ...artifactSets.flatMap(({ key }) => [undefined, ...ARTIFACT_SLOTS].map((slot) => artifactLetters(CATALOG, key, slot)))];
    expect(all.length).toBe(characters.length + weapons.length + artifactSets.length * 6);
    expect(all.filter(([narrow, middle, wide]) => !narrow || narrow.length > 3 || !middle || middle.length > 7 || !wide || wide.length > 14 || wide.includes('？'))).toEqual([]);
  });
  test('絵の代わりの字の例', () => {
    expect(personLetters(CATALOG, KOKOMI)).toEqual(['Kok', 'Kokomi', 'Kokomi']);
    expect(personLetters(CATALOG, LUMINE)).toEqual(['Lum', 'Lumine', 'Lumine']);
    expect(weaponLetters(CATALOG, arm('13501'))).toEqual(['SoH', 'SoH', 'SoH']);
    expect(artifactLetters(CATALOG, '15032' as ArtifactSetKey, 'goblet')).toEqual(['杯', '杯', '杯']);
  });
});

describe('表の全部の絵', () => {
  test('顔・武器・聖遺物は、小さい形と大きい形の、両方がある', () => {
    const lost = [...characters, ...weapons, ...artifactSets].filter(({ icon }) => !pictureFileOf(icon, 'small') || !pictureFileOf(icon, 'large'));
    expect(lost).toEqual([]);
  });
  test('縦長の絵が無いのは、元素を選べる人だけ', () => {
    const without = new Set(characters.filter(({ icon }) => !pictureFileOf(icon, 'tall')).map(({ key }) => personOf(key)));
    expect([...without].every(hasBranches)).toBe(true);
    expect(without.size).toBe(4);
  });
  test('72px までは小さい絵、越えれば大きい絵を使う', () => {
    const html = draw([22, 72, 73, 140].map((size) => <CharacterFace key={size} of={FURINA} size={size} />), served);
    expect([...html.matchAll(/src="([^"]+)"/g)].map((m) => m[1]?.split('/')[2])).toEqual(['small', 'small', 'large', 'large']);
  });
});

describe('絵が無いとき・表に無いとき', () => {
  const everything = (key: CharacterKey, weapon: WeaponKey, set: ArtifactSetKey) => (
    <>
      <CharacterFace of={key} named />
      <WeaponPicture of={weapon} named />
      <ArtifactPicture of={set} named />
      <Plate build={{ character: key, constellation: null, level: null, weapon: { weapon, level: null, refinement: null } }} />
      <WeaponPlate build={{ weapon }} />
      <Lineup who={[key]} mode="solo" />
      <Faces who={[key]} />
    </>
  );
  test('絵が1枚も無くても、だれか・何かが、字で分かる', () => {
    const html = draw(everything(KOKOMI, arm('13501'), '15032' as ArtifactSetKey));
    expect(html).not.toContain('<img src');
    expect(seen(html).match(/Kokomi/g)?.length).toBeGreaterThanOrEqual(4);
    expect(seen(html)).toContain('SoH');
  });
  test('表に無いものは「不明」と出し、番号は、どこにも出さない', () => {
    const html = draw(everything(NOBODY, NOTHING, '19998' as ArtifactSetKey));
    expect(html).not.toMatch(/10009999|19999|19998/);
    expect(said(html)).toEqual(['不明なキャラ', '不明な武器', '不明なセット', '不明なキャラ、凸不明、レベル不明、不明な武器、精錬不明', '不明な武器', '不明なキャラ', '不明なキャラ']);
    expect(setName(CATALOG, '19998' as ArtifactSetKey)).toBe('不明なセット');
  });
});

test('色の面は、元素か階級の、その色から取る', () => {
  expect(ELEMENTS.map(elementHue)).toEqual(ELEMENTS.map((element) => `var(--color-${element})`));
  const tiers = ['unlimited', 'high', 'middle', 'low'] as const;
  expect(tiers.map((tier) => toneHue(tier, CATALOG, FURINA))).toEqual(tiers.map((tier) => `var(--color-tier-${tier})`));
  expect([FURINA, LUMINE, NOBODY, null].map((key) => toneHue('element', CATALOG, key))).toEqual(['var(--color-hydro)', ...Array(3).fill('var(--color-no-element)')]);
  expect(toneHue('plain', CATALOG, FURINA)).toBe('var(--color-wash)');
});

describe('人の札', () => {
  const build = { character: FURINA, constellation: 2, level: 90, weapon: { weapon: arm('11512'), level: 90, refinement: 1 } };
  test('読み上げは、1つの文になる', () => {
    expect(said(draw(<Plate build={build} />))).toEqual(['Furina、2凸、レベル90、Light of Foliar Incision、精錬1']);
    expect(said(draw(<Plate build={{ character: FURINA }} />))).toEqual(['Furina']);
  });
  test('縦長の絵が無い人の札は、大きい顔の絵を出す', () => {
    const noTall: Game['src'] = (of, form, slot) => (form === 'tall' && of.kind === 'character' && hasBranches(of.key) ? '' : served(of, form, slot));
    const pictures = (key: CharacterKey) => [...draw(<Plate build={{ character: key }} />, noTall).matchAll(/<img[^>]* src="([^"]*)"/g)].map((m) => m[1]);
    expect([pictures(FURINA), pictures(LUMINE)]).toEqual([[`/character/tall/${FURINA}`], [`/character/large/${LUMINE}`]]);
  });
  test('薄くした札は、訳を伝え、凸などは出さない', () => {
    const html = draw(<Plate build={build} off="持っていない" />);
    expect(said(html)).toEqual(['Furina、持っていない']);
    expect(seen(html)).not.toContain('凸');
  });
  test('分からない値は、0 とも、1 とも読めない「?」にする', () => {
    const plain = (weapon: CharacterBuild['weapon']) => seen(draw(<Plate build={{ character: FURINA, constellation: null, level: null, weapon }} />)).replace(/\s+/g, ' ');
    expect(plain(null)).toContain('?凸 Lv.? ?');
    // 武器は分かっていて、精錬だけが分からない。
    expect(plain({ weapon: arm('11512'), level: null, refinement: null })).toMatch(/\?凸 Lv\.\? .*R\? /);
  });
  test('押せない札はボタンにならず、選ぶ札・開く札・移る札で、伝える形が違う', () => {
    const press = () => {};
    expect(draw(<Plate build={build} />)).not.toContain('<button');
    expect(draw(<Plate build={build} onPress={press} picked />)).toContain('aria-pressed="true"');
    expect(draw(<Plate build={build} onPress={press} opens picked />)).toMatch(/aria-haspopup="dialog" aria-current="true" data-drawer-pick/);
    expect(draw(<Plate build={build} href="#x" />)).toMatch(/<a [^>]*href="#x"/);
  });
});

describe('編成の帯と、顔の並び', () => {
  test('4人に足りない席は、Solo では空き、ほかでは「分からない」', () => {
    const team = [FURINA, RAIDEN];
    expect((['solo', 'coop', null] as const).map((mode) => said(draw(<Lineup who={team} mode={mode} />))[0])).toEqual(['Furina・Raiden Shogun', 'Furina・Raiden Shogun・分からない人2人', 'Furina・Raiden Shogun・分からない人2人']);
  });
  test('編成の記録が無い所は、文になる', () => {
    expect(seen(draw(<Lineup who={null} mode={null} />))).toContain('編成の記録なし');
    expect(seen(draw(<Lineup who={null} mode="solo" look="pillars" tone="high" none="まだ記録がありません" />))).toContain('まだ記録がありません');
  });
  test('分からない人は、うしろに、人数でまとめて読む', () => {
    expect(sayTeam(CATALOG, [null, FURINA, null], 1)).toBe('Furina・分からない人3人');
  });
  test('薄くした人には、読み上げに、訳を添える', () => {
    expect(said(draw(<Faces who={[FURINA, RAIDEN]} off={{ who: new Set([RAIDEN]), why: '持っていない' }} />))).toEqual(['Furina・Raiden Shogun（持っていない）']);
  });
  test('だれもいない並びは、何も出さない', () => {
    expect(draw(<Faces who={[]} />)).not.toContain('role="img"');
  });
  test('並びきらない顔は、数で出す。読み上げには、全員を伝える', () => {
    const many = characters.slice(20, 31).map(({ key }) => key);
    const html = draw(<Faces who={many} most={8} />);
    expect(seen(html)).toContain(`+${many.length - 7}`);
    expect(said(html)[0]?.split('・')).toHaveLength(many.length);
  });
});

describe('キャラを選ぶ品', () => {
  const people = peopleOf(CATALOG);
  test('旅人とドールは、1人に1つ', () => {
    expect(people.persons).toHaveLength(new Set(characters.map(({ key }) => personOf(key))).size);
    expect(characters.filter(({ key }) => hasBranches(key))).toHaveLength(32);
  });
  test('元素を選べる人は、番号の決まり（表を作る側）と同じ', () => {
    for (const { key } of characters) if (!key.includes('-')) expect(hasBranches(key)).toBe(characterKeyOf(Number(key), 1) !== key);
  });
  test('元素から、その元素の旅人を引ける', () => {
    expect([people.as(LUMINE, 'hydro'), people.as(LUMINE, 'pyro'), people.as(FURINA, 'hydro'), people.as(FURINA, 'pyro')]).toEqual([HYDRO_LUMINE, PYRO_LUMINE, FURINA, null]);
  });
  test('元素の決まっていない旅人も、決まった旅人も、持てる武器の種類は分かる', () => {
    expect([people.arms(LUMINE), people.arms(HYDRO_LUMINE), people.arms(FURINA), people.arms(NOBODY)]).toEqual(['sword', 'sword', 'sword', null]);
  });
  test('元素の違う旅人を選んだら、同じ席のまま、入れ替わる', () => {
    expect(addPerson([HYDRO_LUMINE, FURINA], PYRO_LUMINE)).toEqual([PYRO_LUMINE, FURINA]);
    expect(addPerson([FURINA], PYRO_LUMINE)).toEqual([FURINA, PYRO_LUMINE]);
  });
  test('武器は、どれも、1つのまとまりに、1度だけ入る', () => {
    const ids = armsOf(CATALOG).flatMap(({ items }) => items.map(({ id }) => id));
    expect([ids.length, new Set(ids).size]).toEqual([weapons.length, weapons.length]);
  });
  const options = (html: string) => [...html.matchAll(/data-pick="([^"]+)"/g)].map((m) => m[1]);
  test('選んである、元素の決まった旅人は、その元素のまま並ぶ', () => {
    const at = options(draw(<CharacterPicker pick="one" value={HYDRO_LUMINE} onChange={() => {}} among={new Set([HYDRO_LUMINE, FURINA])} />));
    expect(at).toEqual([FURINA, HYDRO_LUMINE]);
  });
  test('持っているキャラと、候補の両方で絞ると、どちらにもいる人だけが並ぶ', () => {
    const at = options(draw(<CharacterPicker pick="one" value={null} onChange={() => {}} onlyOwned owned={new Set([FURINA, HYDRO_LUMINE])} among={new Set([RAIDEN, HYDRO_LUMINE, PYRO_LUMINE])} />));
    expect(at).toEqual([HYDRO_LUMINE]);
  });
  test('探す条件では、旅人を元素で分けない', () => {
    const at = options(draw(<CharacterPicker pick="sides" whole sides={{ in: '入', out: '出' }} value={{ in: [], out: [] }} onChange={() => {}} among={new Set([HYDRO_LUMINE, PYRO_LUMINE])} />));
    expect(at).toEqual([LUMINE]);
    // @ts-expect-error 含める・除く形では、whole を省けない（省くと、同じ旅人が、元素ごとに2人になる）。
    draw(<CharacterPicker pick="sides" sides={{ in: '入', out: '出' }} value={{ in: [], out: [] }} onChange={() => {}} />);
  });
});

describe('編成の替え方', () => {
  const stats = {} as CharacterBuild['stats'];
  const talents = { normal: 9, skill: 9, burst: 12 };
  const own: CharacterBuild = { ...blank(FURINA), level: 90, constellation: 2, talents, weapon: { weapon: arm('11512'), level: 90, refinement: 1 }, stats };
  const hydro: CharacterBuild = { ...blank(HYDRO_LUMINE), constellation: 6 };
  const owned = new Map([own, hydro].map((build) => [build.character, build]));

  test('格子で選ぶと、前からいる人の状態は残り、足した人だけが、新しく入る', () => {
    const team = picked([own], [FURINA, RAIDEN]);
    expect(team[0]).toBe(own);
    expect(team[1]).toEqual(blank(RAIDEN));
    expect(picked(team, [RAIDEN])).toEqual([blank(RAIDEN)]);
    expect(picked([blank(RAIDEN)], [RAIDEN, FURINA, LUMINE], owned)).toEqual([blank(RAIDEN), own, hydro]);
  });
  test('同じキャラが2人いて、格子で外したら、後ろの1人だけが外れる', () => {
    const twice = again([own, blank(RAIDEN)], FURINA);
    expect(picked(twice, [RAIDEN])).toEqual([own, blank(RAIDEN)]);
    expect(picked([own, blank(RAIDEN)], [RAIDEN])).toEqual([blank(RAIDEN)]);
  });
  test('格子で、旅人の元素を替えると、席の欄で替えたのと同じになる', () => {
    const was: CharacterBuild = { ...blank(HYDRO_LUMINE), level: 70, constellation: 4, talents, weapon: { weapon: arm('11501'), level: 80, refinement: 3 }, stats, artifacts: [] as unknown as CharacterBuild['artifacts'] };
    const pyro: CharacterBuild = { ...blank(PYRO_LUMINE), level: 70, constellation: 1, talents, weapon: own.weapon, stats };
    // 持っている状態を入れてよい所で、その元素の人を持っている・持っていない・入れてはいけない所（Co-op など）。
    const wants: [Parameters<typeof picked>[2], CharacterBuild][] = [
      [new Map([[PYRO_LUMINE, pyro]]), { ...pyro, weapon: was.weapon, stats: null }],
      [owned, { ...was, character: PYRO_LUMINE, constellation: null, talents: blank(LUMINE).talents, stats: null }],
      [undefined, { ...was, character: PYRO_LUMINE, constellation: null, talents: blank(LUMINE).talents, stats: null }],
    ];
    for (const [mine, want] of wants) {
      expect(picked([own, was], [FURINA, PYRO_LUMINE], mine)).toEqual([own, want]);
      expect(withCharacter([own, was], 1, PYRO_LUMINE, mine)).toEqual([own, want]);
    }
  });
  test('旅人が2人いるとき、格子で替わるのは、選んだ1人だけ', () => {
    const [first, second] = [0, 6].map((constellation) => ({ ...blank(HYDRO_LUMINE), constellation })) as [CharacterBuild, CharacterBuild];
    expect(picked([first, second], [PYRO_LUMINE, HYDRO_LUMINE])).toEqual([blank(PYRO_LUMINE), second]);
    const anemo = { ...blank(person('10000007-704')), constellation: 2 };
    expect(picked([first, anemo], [anemo.character])).toEqual([anemo]);
    expect(picked([anemo, first], [PYRO_LUMINE, HYDRO_LUMINE])).toEqual([blank(PYRO_LUMINE), first]);
  });
  test('手で値を替えたら、取り込んだ能力値を外す。替わっていなければ、何もしない', () => {
    const team = [own];
    expect([withConstellation(team, 0, 1)[0]?.stats, withRefinement(team, 0, 5)[0]?.stats, withWeapon(team, 0, arm('11401'))[0]?.stats]).toEqual([null, null, null]);
    expect([withConstellation(team, 0, 2), withRefinement(team, 0, 1), withWeapon(team, 0, arm('11512'))].every((same) => same === team)).toBe(true);
  });
  test('凸を、天賦が上がる境目（3・5）をまたいで替えたときだけ、天賦を「分からない」にする', () => {
    const after = [0, 1, 3, 5, null].map((n) => withConstellation([own], 0, n)[0]?.talents.skill);
    expect(after).toEqual([9, 9, null, null, null]);
    const kept = ([from, to]: readonly [number, number]) => withConstellation([{ ...own, constellation: from }], 0, to)[0]?.talents.skill;
    expect(([[3, 4], [4, 5], [5, 6], [5, 4], [3, 2]] as const).map(kept)).toEqual([9, null, 9, null, null]);
  });
  test('武器を替えたら、前の武器のレベルと精錬は、引き継がない', () => {
    expect(withWeapon([own], 0, arm('11401'))[0]?.weapon).toEqual({ weapon: '11401', level: null, refinement: null });
    expect(withWeapon([own], 0, null)[0]?.weapon).toBeNull();
    expect(withRefinement([blank(FURINA)], 0, 3)).toEqual([blank(FURINA)]);
  });
  test('旅人の元素を替えると、持っている旅人なら、その状態になる。持っていなければ、元素ごとに別な、凸と天賦だけを「分からない」にする', () => {
    expect(withCharacter([{ ...blank(LUMINE), constellation: 1 }], 0, HYDRO_LUMINE, owned)).toEqual([hydro]);
    const was: CharacterBuild = { ...own, character: LUMINE, artifacts: [] as unknown as CharacterBuild['artifacts'] };
    expect(withCharacter([was], 0, PYRO_LUMINE, owned)).toEqual([{ ...was, character: PYRO_LUMINE, constellation: null, talents: blank(LUMINE).talents, stats: null }]);
  });
  test('旅人の元素を替えても、手で替えた武器と精錬は残り、合わなくなる能力値は外れる', () => {
    const held = (weapon: string, refinement: number) => ({ weapon: arm(weapon), level: 90, refinement });
    const was: CharacterBuild = { ...hydro, weapon: held('11401', 5), stats };
    const next: CharacterBuild = { ...blank(PYRO_LUMINE), constellation: 3, talents, weapon: held('11512', 1), stats };
    const both = new Map([was, next].map((build) => [build.character, build]));
    const turned = (team: readonly CharacterBuild[]) => withCharacter(team, 0, PYRO_LUMINE, both)[0];
    // 持っている状態のまま。
    expect(turned([was])).toBe(next);
    // 武器・精錬を替えた・武器を外した。
    for (const team of [withWeapon([was], 0, arm('11501')), withRefinement([was], 0, 2), withWeapon([was], 0, null)]) expect(turned(team)).toEqual({ ...next, weapon: team[0]?.weapon, stats: null });
    // 席が、だれか、だけのときは、手で替えた物が無い（場面を Solo に替えたとき・あとから「持っているキャラから」にしたとき）。
    expect(withCharacter([blank(LUMINE)], 0, HYDRO_LUMINE, new Map([[HYDRO_LUMINE, was]]))).toEqual([was]);
    expect(turned([blank(LUMINE)])).toBe(next);
    // 手で選んだ武器が、持っている状態と同じなら、能力値も合っている。
    expect(turned([{ ...blank(LUMINE), weapon: next.weapon }])).toEqual(next);
  });
  test('席の欄で元素を決めたとき、持っている状態が入るのは、Solo だけ。Co-op と、分からないときは、「分からない」のまま', () => {
    const turned = (mode: 'solo' | 'coop' | null, start: CharacterBuild) => {
      const onChange = vi.fn();
      fields.length = 0;
      draw(<TeamPicker mode={mode} value={[start]} onChange={onChange} owned={owned} />);
      fields.find(({ label }) => label.endsWith('：元素'))?.onChange('hydro');
      return onChange.mock.lastCall?.[0];
    };
    expect(turned('solo', blank(LUMINE))).toEqual([hydro]);
    for (const mode of ['coop', null] as const) {
      expect(turned(mode, blank(LUMINE))).toEqual([blank(HYDRO_LUMINE)]);
      expect(turned(mode, { ...blank(LUMINE), weapon: own.weapon })).toEqual([{ ...blank(HYDRO_LUMINE), weapon: own.weapon }]);
    }
  });
  test('同じキャラの席が2つあっても、読み上げの名前は、どれも違う', () => {
    fields.length = 0;
    const html = draw(<TeamPicker mode="coop" value={[own, blank(RAIDEN), blank(FURINA)]} onChange={() => {}} />);
    const seats = [...html.matchAll(/role="group" aria-label="([^"]*)" class/g)].map((m) => m[1]).filter((name) => /^(?:Furina|Raiden)/.test(name ?? ''));
    expect(seats).toEqual(['Furina', 'Raiden Shogun', 'Furina（2人め）']);
    const labels = fields.map(({ label }) => label);
    expect([labels.length, new Set(labels).size]).toEqual([6, 6]);
  });
  test('表に無い人の席は、名前の書体（かなが無い）を使わない', () => {
    const html = draw(<TeamPicker mode="coop" value={[blank(NOBODY), blank(FURINA)]} onChange={() => {}} />);
    expect([html.match(/voice-name[^>]*>Furina/g)?.length, /voice-name[^>]*>不明/.test(html)]).toEqual([1, false]);
  });
  test('元素の決まっていない旅人を選んだら、持っている旅人の状態を引く', () => {
    expect([ownedOf(owned, LUMINE), ownedOf(owned, PYRO_LUMINE), ownedOf(owned, FURINA), ownedOf(undefined, FURINA)]).toEqual([hydro, undefined, own, undefined]);
  });
  test('持っている状態と、同じかどうか', () => {
    expect([sameAs(own, { ...own, level: 80 }), sameAs(withOwned([blank(FURINA)], 0, own)[0] ?? own, own)]).toEqual([true, true]);
    expect([withConstellation, withRefinement].map((change) => sameAs(change([own], 0, null)[0] ?? own, own))).toEqual([false, false]);
    expect(sameAs(withWeapon([own], 0, arm('11401'))[0] ?? own, own)).toBe(false);
  });
  test('凸・武器・精錬が同じでも、分からなくなった所を、持っている状態で埋められるなら、入れるボタンが出る', () => {
    const fills = (mode: 'solo' | 'coop', team: readonly CharacterBuild[]) => draw(<TeamPicker mode={mode} value={team} onChange={() => {}} owned={owned} />).includes('持っている状態を入れる');
    const turned = (...steps: number[]) => steps.reduce<readonly CharacterBuild[]>((team, n) => withConstellation(team, 0, n), [own]);
    const byHand = [{ ...blank(FURINA), constellation: 2, weapon: { weapon: arm('11512'), level: null, refinement: 1 } }];
    // 凸を替えて戻す（能力値だけ／天賦も、分からなくなる）・手で、同じ値にする。
    expect([fills('solo', turned(1, 2)), fills('solo', turned(3, 2)), fills('coop', byHand)]).toEqual([true, true, true]);
    expect([fills('solo', [own]), fills('solo', withOwned(turned(3, 2), 0, own)), fills('coop', withOwned(byHand, 0, own))]).toEqual([false, false, false]);
    // 1つずつ。分からない所があるときだけで、値が違うだけのときは出ない（前の記録では、そのあと育っていることがある）。
    const lost: Partial<CharacterBuild>[] = [{ level: null }, { talents: { ...talents, burst: null } }, { weapon: { weapon: arm('11512'), level: null, refinement: 1 } }, { stats: null }, { artifacts: null }];
    const whole = { ...own, artifacts: [] as unknown as CharacterBuild['artifacts'] };
    const shows = (part: Partial<CharacterBuild>) => canFill({ ...whole, ...part }, whole);
    expect(lost.map(shows)).toEqual([true, true, true, true, true]);
    const older: Partial<CharacterBuild>[] = [{ level: 80 }, { talents: { ...talents, burst: 6 } }, { weapon: { weapon: arm('11512'), level: 80, refinement: 1 } }];
    expect(older.map(shows)).toEqual([false, false, false]);
    // 持っている状態でも分からない所は、埋められない。
    expect(canFill(blank(FURINA), blank(FURINA))).toBe(false);
  });
  test('Solo で、持っているキャラと違う席にだけ、入れるボタンが出る。もう1人のボタンは、Co-op だけ', () => {
    const at = (mode: 'solo' | 'coop', build: CharacterBuild) => draw(<TeamPicker mode={mode} value={[build]} onChange={() => {}} owned={owned} />);
    const fill = '持っている状態を入れる';
    expect([at('solo', own).includes(fill), at('solo', blank(FURINA)).includes(fill), at('solo', blank(RAIDEN)).includes(fill)]).toEqual([false, true, false]);
    expect([at('solo', own).includes('もう1人'), at('coop', own).includes('もう1人')]).toEqual([false, true]);
  });
});
