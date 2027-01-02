import type { PageKey } from './pages.ts';

/**
 * 配った住所の一覧（DK-0137）。試験だけが読む。ここにある住所は、いつまでも、書いてある画面を開く。
 *
 * 画面・`?` の名前・`sheet` の名前と段（出せる枠ごとに）・Worker が先に受ける道・アプリの受け口・マニフェストの `start_url` を
 * 足したら、それを使った住所を、1つ足す。替えるときは、前の行を残し、pages.ts の ALIASES に、別名を足す。
 * 人に配り始めるまで（サイトを見せる前まで）は、行を直してよい。配り始めたら、行を消さない・書き替えない。
 */
export const ISSUED: Readonly<Record<string, PageKey | 'server' | 'procedure'>> = {
  '/': 'home',
  '/records': 'records',
  '/records/0123456789ab': 'record',
  '/routes': 'routes',
  '/routes/7b1c2d3e-4f50-4abc-8abc-0123456789ab': 'routes',
  '/submit': 'submit',
  '/hunt': 'hunt',
  '/hunt/history': 'huntHistory',
  '/hunt/routes': 'huntRoutes',
  '/hunt/routes/7b1c2d3e4f50': 'huntRoutes',
  '/hunt/routes/new': 'huntRouteNew',
  '/hunt/routes/new?draft=9a8b7c6d5e4f': 'huntRouteNew',
  '/hunt/routes/7b1c2d3e4f50/edit': 'huntRouteEdit',
  '/hunt/routes/7b1c2d3e4f50/edit?draft=9a8b7c6d5e4f': 'huntRouteEdit',
  '/hunt/compare': 'huntCompare',
  '/hunt/calendar': 'huntCalendar',
  '/characters': 'characters',
  '/bag': 'bag',
  '/wishes': 'wishes',
  '/wishes/plan': 'wishPlan',
  '/tsurumi': 'tsurumi',
  '/tsurumi/current': 'tsurumiCurrent',
  '/tsurumi/goal': 'tsurumiGoal',
  '/tsurumi/plan': 'tsurumiPlan',
  '/ai': 'ai',
  '/ai/setup': 'aiSetup',
  '/account': 'account',
  '/app': 'app',
  '/guide': 'guide',
  '/guide/first-run': 'guide',
  '/terms': 'terms',
  '/privacy': 'privacy',
  '/credits': 'credits',
  '/about': 'about',
  '/enter': 'enter',
  '/admin': 'adminQueue',
  '/admin/queue': 'adminQueue',
  '/admin/queue?request=0123456789ab': 'adminQueue',
  '/admin/reports': 'adminReports',
  '/admin/records': 'adminRecords',
  '/admin/records?list=hidden': 'adminRecords',
  '/admin/records?runner=0123456789ab&record=0123456789ab': 'adminRecords',
  '/admin/ops': 'adminOps',
  '/api/login/discord/callback': 'server',
};
