// 管理者の操作の履歴（DK-0075）に残す、操作の名前。サーバーが書き、管理の画面が言葉にする。

/** 足すときは、終わりに足す（前からある名前は、変えない。前の行が、読めなくなる）。 */
export const ADMIN_ACTIONS = [
  'grant', 'refuse', 'revoke', 'invite', 'uninvite', 'suspend', 'lift', 'sign-out', 'device-unlink', 'copy-erase', 'copy-keep', 'sync-hold',
  'sync-release', 'withdrawal-cancel', 'recovery-apply', 'recovery-restore', 'copy-restore', 'catalog-approve', 'catalog-decline',
  'catalog-withdraw', 'catalog-cost', 'map-kinds', 'record-approve', 'record-decline', 'record-amend', 'record-fix', 'record-hide', 'record-show',
  'record-erase', 'runner-hide', 'runner-rename', 'post-limit-on', 'post-limit-off', 'record-place', 'seat-erase', 'number-detach', 'number-attach',
  'site-stop', 'site-resume', 'notice-set', 'notice-clear', 'src-place', 'src-seen', 'runner-link', 'runner-part',
] as const;
export type AdminAction = (typeof ADMIN_ACTIONS)[number];
