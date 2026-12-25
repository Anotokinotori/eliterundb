import { type FirstTable, loggedIn } from '../../src/app/firsts.ts';
import type { PageFeatures } from '../../src/app/status.ts';

/** 見本の画面の、初回発見の印。本物の表は src/screens/firsts.ts。 */
export const TOLD: FirstTable = {
  submit: { mark: 'look.submit', says: '残した記録を、確認に出せます', usable: (status) => loggedIn(status) && !status.features.includes('records') },
  routes: { mark: 'look.routes', says: 'ほかの人のルートを、地図で見られます' },
  bag: { mark: 'look.bag', says: '聖遺物を取り込むと、キャラの装備と評価が出ます' },
  characters: { mark: 'look.characters', says: '手持ちを登録すると、組める記録を探せます' },
  wishes: { mark: 'look.wishes', usable: () => false },
  hunt: { mark: 'look.hunt', says: '計測した走りと、自己ベストが並びます' },
  huntHistory: { mark: 'look.hunt-history' },
  huntRoutes: { mark: 'look.hunt-routes', says: 'ルートの版ごとに、タイムを比べられます' },
  tsurumi: { mark: 'look.tsurumi', says: 'いまの配置から、目標の配置までの日数を出します' },
  guide: { mark: 'look.guide' },
  account: { mark: 'look.account', says: '使っている端末と、ログインをまとめて見られます', usable: loggedIn },
  ai: { mark: 'look.ai', says: '手持ちと記録をもとに、相談できます' },
  aiSetup: { mark: 'look.ai-setup' },
  app: { mark: 'look.app' },
};

/** 見本の、まるごと1つの機能のものである画面。本物の表は src/screens/features.ts。 */
export const WHOLE: PageFeatures = { submit: { feature: 'records', what: '記録の申請' }, record: { feature: 'records', what: '記録の詳細' } };
