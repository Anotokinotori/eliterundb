// 記録の申請を断る訳と、その言葉。管理者が選ぶ画面と、本人が読む画面で、同じ言葉を使う。

/**
 * 管理者が選ぶ訳。
 * - `video`：動画が見られない・走りの全部が映っていない。`time`：タイムが、動画と合わない。`rules`：区分か決まりに、合わない。
 * - `team`：編成が、動画と合わない。`text`：説明か、ルートの言葉に、出せないものがある。`other`：そのほか。
 */
export const DECLINE_REASONS = ['video', 'time', 'rules', 'team', 'text', 'other'] as const;
export type DeclineReason = (typeof DECLINE_REASONS)[number];
/** 待っている直す申請を、管理者が、載っている記録のほうを直したので、断った訳（管理者は、選べない）。 */
export const FIXED_INSTEAD = 'fixed';

/** 本人に見せる言葉。 */
export const DECLINE_WORDS: Readonly<Record<DeclineReason | typeof FIXED_INSTEAD, string>> = {
  video: '動画が見られないか、走りの全部が映っていません',
  time: 'タイムが、動画と合いません',
  rules: '部門か決まりに、合いません',
  team: '編成が、動画と合いません',
  text: '説明かルートの言葉に、載せられないものがあります',
  other: 'そのほかの訳で、載せられません',
  fixed: '管理者が、載っている記録のほうを直しました',
};
