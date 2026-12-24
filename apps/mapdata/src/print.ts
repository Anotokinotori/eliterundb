// 道具が、記録に出す行（DK-0114）。敵の種類や地図の名前は、公式の答えのままなので、出す前に、ここを通す。
import { createHash } from 'node:crypto';

/**
 * 1行にする：行を分ける字と、目に見えない字を、空白にする。GitHub Actions が、行の中にあっても命令と読む印（`##[`）は、離す。
 * 行の頭の命令（`::`）は、名前が行の頭に来ないので、行を分けさせなければ、読まれない。
 */
export const oneLine = (line: string): string => line.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ').replaceAll('##[', '## [');

/** 名前の集まりの、短い印（並びには、よらない）。数が同じでも、中身が替わったことが、分かる。無ければ、空の文字。 */
export const markOf = (names: readonly string[]): string => (names.length === 0 ? '' : createHash('sha256').update(names.toSorted().join('\n')).digest('hex').slice(0, 6));
