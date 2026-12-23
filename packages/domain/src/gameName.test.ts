// ゲームの中の名前を、読み取った文字から引く（DK-0100）。
import { describe, expect, it, test } from 'vitest';
import { catalogOf } from './catalog.ts';
import { CATALOG_BASE } from './catalogBase.ts';
import { matchName, NEAR_MAX, plainName, READ_NAME_MAX } from './gameName.ts';

const { characters, weapons, artifactSets } = catalogOf(CATALOG_BASE);
const LISTS = { characters, weapons, artifactSets };
const all = [...characters, ...weapons, ...artifactSets];
const matched = (text: string) => {
  const { type, entries } = matchName(text, all);
  return [type, ...entries.map(({ name }) => name.ja)];
};

describe('そろえて、同じになる', () => {
  it('幅・空白・中黒・記号・大文字と小文字・横棒の違いを、越えて引ける', () => {
    const same = [
      ['フリーナ', 'フリーナ'],
      ['ﾌﾘｰﾅ', 'フリーナ'],
      [' フ リ ー ナ ', 'フリーナ'],
      ['フリ一ナ', 'フリーナ'],
      ['フリ-ナ', 'フリーナ'],
      ['荒瀧一斗', '荒瀧一斗'],
      ['FURINA', 'フリーナ'],
      ['Ｋａｍｉｓａｔｏ　Ａｙａｋａ', '神里綾華'],
      ['ヴィヴィッドハート', 'ヴィヴィッド・ハート'],
      ['ヴィヴィッド･ハート', 'ヴィヴィッド・ハート'],
      ['Gladiators Finale', '剣闘士のフィナーレ'],
      ['Gladiator’s Finale', '剣闘士のフィナーレ'],
    ] as const;
    for (const [text, name] of same) expect(matched(text), text).toStrictEqual(['same', name]);
  });

  test('はじめの表の、どの名前も、日本語でも英語でも、自分を引く。同じ名前になるのは、元素か性別で分かれるキャラだけ', () => {
    for (const entries of Object.values(LISTS)) {
      for (const entry of entries) {
        for (const name of [entry.name.ja, entry.name.en]) {
          const found = matchName(name, entries as readonly (typeof entry)[]);
          expect(found.type, name).toBe('same');
          expect(found.entries, name).toContain(entry);
          if (found.entries.length > 1) expect(entry.key, name).toMatch(/^100000(05|07)|^100001(17|18)/);
        }
      }
    }
  });

  it('旅人は、全部を返す（男女と元素は、名前からは、分からない）', () => {
    const { type, entries } = matchName('旅人', characters);
    expect(type).toBe('same');
    expect(entries).toHaveLength(16);
  });
});

describe('同じにならない', () => {
  it('近いものを、候補として返す。1つしか無くても、決めつけない（near のまま）', () => {
    const near = [
      ['フリ丨ナ', 'フリーナ'],
      ['フリナ', 'フリーナ'],
      ['神里綾', '神里綾華'],
      ['胡挑', '胡桃'],
      ['アルハイゼソ', 'アルハイゼン'],
      ['千タ仁浮かぶ夢', '千夜に浮かぶ夢'],
    ] as const;
    for (const [text, name] of near) {
      const [type, ...names] = matched(text);
      expect(type, text).toBe('near');
      expect(names, text).toContain(name);
    }
  });

  it('見た目が、ほとんど同じ字（ニと二・ロと口・小さい字）は、違いに数えない：候補の、はじめに来る', () => {
    for (const [text, name] of [['二コ', 'ニコ'], ['シ口ネン', 'シロネン'], ['ヴイヴイツド・ハ一ト', 'ヴィヴィッド・ハート']] as const) expect(matched(text).slice(0, 2), text).toStrictEqual(['near', name]);
  });

  it('近いものから順に、上限まで。まったく違うもの・空・記号だけ・長すぎるものは、空', () => {
    const { entries } = matchName('天空の', weapons);
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.length).toBeLessThanOrEqual(NEAR_MAX);
    for (const text of ['', '　', '・・・', 'まったく関係のない長い文章です', 'あ'.repeat(READ_NAME_MAX + 1), 'フリーナ'.repeat(40)]) expect(matchName(text, all), text).toStrictEqual({ type: 'near', entries: [] });
  });

  /** 見本の並び（番号は、並べた順）。引いた結果は、日本語の名前で返す。 */
  const from = (text: string, names: readonly string[]) =>
    matchName(
      text,
      names.map((ja, i) => ({ key: String(i), name: { ja, en: `Sample ${i}` } })),
    ).entries.map(({ name }) => name.ja);

  it('近さは、違いの数で決まる。見た目が同じ字と、小さい字は、違いに数えない', () => {
    // 番号の順（同じ近さのときの順）なら、逆になる並び。
    expect(from('剣の歌声あり', ['剣の歌声', '剣の歌声あ'])).toStrictEqual(['剣の歌声あ', '剣の歌声']);
    expect(from('二コ', ['ミコ', 'ニコ'])).toStrictEqual(['ニコ', 'ミコ']);
    expect(from('キヤラ', ['キュラ', 'キャラ'])).toStrictEqual(['キャラ', 'キュラ']);
  });

  it('候補に入れる違いは、長いほうの字の数の、3 分の 1 まで。短い名前でも、1 字は許す', () => {
    const name = '一二三四五六七八九';
    expect([from('一二三四五六あいう', [name]), from('一二三四五あいうえ', [name])]).toStrictEqual([[name], []]);
    expect([from('一二三四五六', [name]), from('一二三四五', [name])]).toStrictEqual([[name], []]);
    expect([from('甲乙', ['甲丙']), from('甲乙', ['丙丁']), from('甲乙丙丁戊', ['甲乙丙己庚'])]).toStrictEqual([['甲丙'], [], []]);
  });

  it('候補は、上限の数まで。読む文字の長さも、上限まで', () => {
    expect(from('剣', ['い', 'ろ', 'は', 'に', 'ほ', 'へ', 'と'].map((one) => `剣${one}`))).toStrictEqual(['剣い', '剣ろ', '剣は', '剣に', '剣ほ']);
    const [longest, longer] = ['あ'.repeat(READ_NAME_MAX), 'あ'.repeat(READ_NAME_MAX + 1)];
    expect([from(longest, [longest]), from(longer, [longer])]).toStrictEqual([[longest], []]);
  });

  it('同じ近さなら、名前（番号）の順（答えが、毎回同じ）', () => {
    const list = ['c', 'a', 'b'].map((key) => ({ key, name: { ja: `剣${key}`, en: `Sword ${key}` } }));
    expect(matchName('剣x', list).entries.map(({ key }) => key)).toStrictEqual(['a', 'b', 'c']);
  });
});

test('そろえた形', () => {
  expect([plainName('Ａ b-Ｃ'), plainName('「春の水」'), plainName('コーヒ―')]).toStrictEqual(['abc', '春の水', 'コーヒー']);
});
