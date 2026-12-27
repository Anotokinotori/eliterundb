import type { PublishItem } from '@eliterundb/domain';

/** 申請で公開する項目の呼び名。 */
export const PUBLISH_NAMES: Readonly<Record<PublishItem, string>> = { splits: '区間タイム', route: 'ルート', tsurumi: '鶴観の配置', artifacts: '聖遺物' };
