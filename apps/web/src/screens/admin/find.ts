// 載っている記録を、打った字で絞る。
import { youtubeIdOf } from '@eliterundb/domain';
import type { OkBody } from '../../api/ask.ts';
import type { ApiClient } from '../../api/client.ts';
import { finds, searchable } from '../../ui/search-text.ts';
import type { Did } from './record-words.ts';
import { exact } from './request-words.ts';

export type Page = Exclude<OkBody<Awaited<ReturnType<ApiClient['api']['records']['shown']['$get']>>>, { refused: unknown }>;
export type Listed = Page['records'][number];
/** 1件と、絞るための字（読んだときに、1度だけ作る）。 */
export type Entry = { readonly record: Listed; readonly names: readonly string[]; readonly time: string };
export const entryOf = (record: Listed): Entry => ({ record, names: record.runners.flatMap(({ name }) => [searchable(name.ja), searchable(name.romaji)]), time: exact(record.summary.totalMs) });

const wordsOf = (typed: string) => typed.split(/\s+/).filter((word) => word !== '');
/** 「20:」「20:01.3」「1:02:03」。`:` の無い数は、名前として探す。 */
const TIME = /^\d{1,2}:(?:\d{0,2}|\d{2}:\d{0,2})(?:\.\d{0,2})?$/;

/** 打った字に合う1件かを、答える関数。空なら、null。空白で分けた言葉の、どれにも合うもの。 */
export function sieveOf(typed: string): ((entry: Entry) => boolean) | null {
  const tests = wordsOf(typed).map((word) => {
    const [name, time, film, code] = [searchable(word), word.normalize('NFKC'), youtubeIdOf(word), word.toLowerCase()];
    const isTime = TIME.test(time);
    return ({ record, names, time: its }: Entry) =>
      (name !== '' && !isTime && finds(names, name)) ||
      (isTime && its.startsWith(time)) ||
      (film !== null && record.summary.video.kind === 'youtube' && record.summary.video.id === film) ||
      record.id === code ||
      record.runners.some(({ id }) => id === code);
  });
  return tests.length === 0 ? null : (entry) => tests.every((fits) => fits(entry));
}
/** YouTube でない動画の住所か。一覧には、住所が入っていないので、探せない。 */
export const isOtherFilm = (typed: string) => wordsOf(typed).some((word) => /^https?:/i.test(word) && youtubeIdOf(word) === null);

/** この画面で済んだことを、手元の一覧に映す。また見せた分は、一覧に無いので、足せない（読み直す）。 */
export function after(entries: readonly Entry[], did: Did): readonly Entry[] {
  if (did.what === 'named') {
    return entries.map((entry) => (entry.record.runners.some(({ id }) => id === did.runner) ? entryOf({ ...entry.record, runners: entry.record.runners.map((one) => (one.id === did.runner ? { ...one, name: did.name } : one)) }) : entry));
  }
  if (did.what === 'hidden' && !did.hidden) return entries;
  return entries.filter(({ record }) => (did.what === 'all-hidden' ? record.runners[0]?.id !== did.runner : record.id !== did.id));
}
