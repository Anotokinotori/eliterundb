// 地図の敵の種類の、区分と、追加の分類（DK-0112・DK-0116。TIME-DEC-0025@r2）。
//
// 地図に出すのは、精鋭と、区分の分からない種類。普通とボスは、出さない。公式の区分が付いた種類は、公式のとおり。付いていない種類だけ、管理者が
// 承認した、追加の分類を見る。番号が同じでも、公式の名前が、承認したときと違えば、その分類は、使わない（ほかの敵に、付け替わったかもしれない）。
import { z } from 'zod';

/** 敵の種類の区分（精鋭・普通・ボス）。 */
export const ENEMY_CLASSES = ['elite', 'normal', 'boss'] as const;
export const enemyClassSchema = z.enum(ENEMY_CLASSES);
export type EnemyClass = z.infer<typeof enemyClassSchema>;

/**
 * 管理者が承認した、追加の分類の全部（サーバーが、地図のデータを作る道具に答える形）。`kinds` は、公式の種類の番号 → 承認したときの公式の
 * 名前と、区分。`at` は、承認した時刻（ミリ秒。承認するたびに、大きくなる。まだ1度も無ければ、null）。
 */
export const approvedKindsSchema = z.object({ at: z.int().min(0).nullable().default(null), kinds: z.record(z.string(), z.object({ name: z.string(), class: enemyClassSchema })) });
export type ApprovedKinds = z.infer<typeof approvedKindsSchema>;
