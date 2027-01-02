// 画面の住所の表（DK-0137）。どの画面が、どの住所・題・枠で、どこの下にあるか。画面もサーバーも、ここから引く。
//
// 画面を足すときは、ここに1行足し、配った住所の一覧（pagesIssued.ts）にも書く。人が貼った住所・AI の答え・知らせは残るので、
// 道や `?` の名前を替えるときは、前の道を ALIASES に足して、開けるままにする。やめた名前を、別の意味で使い直さない。
import { type Address, addresses, oneOf, ownId, publicId, type Row, type SheetForm } from './address.ts';

/** 枠の種類。none：枠なし。public：公開側。hunt：自分の狩り（公開側の枠の中に、4つの領域の切り替え）。admin：管理者。 */
export type Frame = 'none' | 'public' | 'hunt' | 'admin';
/** 中身の組み方。page：ふつうに流れる。full：横いっぱい。work：画面の高さに収める、作業の場所。 */
export type Layout = 'page' | 'full' | 'work';

type PageRow = Row & {
  readonly title: string;
  /** その領域の外で見せる名前（ブラウザのタブ・「← 戻る」）。省くと title。 */
  readonly alone?: string;
  /** 1つを選んだときの題（名前が、まだ分からないとき）。番号が、無くてもよい道だけ。 */
  readonly one?: string;
  /** 意味の上の親（パンくず・来た所が分からないときの「← 戻る」）。 */
  readonly up?: string;
  readonly frame: Frame;
  readonly layout?: Layout;
  /**
   * 画面が替わっても残る、外側（地図と板）の名前（DK-0200）。同じ名前の画面のあいだは、1つの場所：地図・板・焦点を、そのままにして、本文だけを替える。
   * 枠・組み方・機能・読める条件は、同じ名前の画面どうしで、同じにする（試験が見る）。
   */
  readonly shell?: string;
  /** サブヘッダーを出さない（UI-DEC-0038@r5）。 */
  readonly bare?: true;
  /** ログインの前にも、サイトを止めているあいだも、読める。端末のデータ（`useDevice`）は、使えない。 */
  readonly open?: true;
  /** 入室の前でも読める（GTM-DEC-0006）。サイトを止めているあいだは、出さない。端末のデータは、使えない。 */
  readonly guest?: true;
};

const TABLE = {
  home: { path: '/', title: 'ホーム', frame: 'public', bare: true },
  records: { path: '/records', title: '条件から探した記録', frame: 'public', bare: true },
  record: { path: '/records/$public', title: '記録の詳細', up: 'home', frame: 'public' },
  routes: { path: '/routes/$route?', title: 'ルート', one: 'ルートの詳細', up: 'home', frame: 'public', layout: 'work', shell: 'routes' },
  submit: { path: '/submit', title: '記録の申請', up: 'home', frame: 'public' },

  hunt: { path: '/hunt', title: '自分の狩り', up: 'home', frame: 'hunt', layout: 'full' },
  huntHistory: { path: '/hunt/history', title: '狩り履歴', up: 'hunt', frame: 'hunt' },
  huntRoutes: { path: '/hunt/routes/$own?', title: 'ルート', alone: '自分のルート', one: 'ルートの詳細', up: 'hunt', frame: 'hunt', layout: 'work', shell: 'ownRoutes' },
  huntRouteNew: { path: '/hunt/routes/new', query: { draft: ownId }, title: '新しく作る', alone: 'ルートを新しく作る', up: 'huntRoutes', frame: 'hunt', layout: 'work', shell: 'ownRoutes' },
  huntRouteEdit: { path: '/hunt/routes/$own/edit', query: { draft: ownId }, title: '編集', alone: 'ルートの編集', up: 'huntRoutes', frame: 'hunt', layout: 'work', shell: 'ownRoutes' },
  huntCompare: { path: '/hunt/compare', title: '動画比較', up: 'hunt', frame: 'hunt', layout: 'full' },
  huntCalendar: { path: '/hunt/calendar', title: 'カレンダー', up: 'hunt', frame: 'hunt' },

  characters: { path: '/characters', title: 'キャラ', up: 'home', frame: 'public' },
  bag: { path: '/bag', title: 'バッグ', up: 'home', frame: 'public' },
  wishes: { path: '/wishes', title: '祈願', up: 'home', frame: 'public' },
  wishPlan: { path: '/wishes/plan', title: '計画', alone: '祈願の計画', up: 'wishes', frame: 'public' },
  tsurumi: { path: '/tsurumi', title: '鶴観調整プランナー', up: 'routes', frame: 'public', layout: 'work', shell: 'tsurumi' },
  tsurumiCurrent: { path: '/tsurumi/current', title: 'いまの配置', alone: '鶴観のいまの配置', up: 'tsurumi', frame: 'public', layout: 'work', shell: 'tsurumi' },
  tsurumiGoal: { path: '/tsurumi/goal', title: '目標の配置', alone: '鶴観の目標の配置', up: 'tsurumi', frame: 'public', layout: 'work', shell: 'tsurumi' },
  tsurumiPlan: { path: '/tsurumi/plan', title: '調整の計画', alone: '鶴観の調整の計画', up: 'tsurumi', frame: 'public', layout: 'work', shell: 'tsurumi' },

  ai: { path: '/ai', title: 'AI相談', up: 'home', frame: 'public' },
  aiSetup: { path: '/ai/setup', title: '準備', alone: 'AI相談の準備', up: 'ai', frame: 'public' },
  account: { path: '/account', title: 'アカウント', up: 'home', frame: 'public' },
  app: { path: '/app', title: 'PCのアプリ', up: 'home', frame: 'public' },
  guide: { path: '/guide/$item?', title: 'ガイド', one: 'ガイドの項目', up: 'home', frame: 'public' },
  terms: { path: '/terms', title: '利用規約', up: 'home', frame: 'public', open: true },
  privacy: { path: '/privacy', title: 'プライバシーポリシー', up: 'home', frame: 'public', open: true },
  credits: { path: '/credits', title: '権利の表示', up: 'home', frame: 'public', open: true },

  about: { path: '/about', title: 'EliteRunDB の紹介', frame: 'none', guest: true },
  enter: { path: '/enter', title: '入口', frame: 'none', open: true },

  adminQueue: { path: '/admin/queue', query: { request: publicId }, title: '確認待ち', alone: '管理者の確認待ち', frame: 'admin' },
  adminReports: { path: '/admin/reports', title: '通報', alone: '管理者の通報', frame: 'admin' },
  adminRecords: { path: '/admin/records', query: { list: oneOf('hidden'), runner: publicId, record: publicId }, title: '記録・利用者', alone: '管理者の記録・利用者', frame: 'admin' },
  adminOps: { path: '/admin/ops', title: '運用', alone: '管理者の運用', frame: 'admin' },
} as const satisfies Record<string, PageRow>;

export type PageKey = keyof typeof TABLE;
/** 画面の表。 */
export const PAGES: { readonly [Page in PageKey]: PageRow } = TABLE;
export const PAGE_KEYS = Object.keys(TABLE) as readonly PageKey[];
export type PageAddress = Address<PageKey>;

/** 前に配った道 → 今の道。 */
export const ALIASES: Readonly<Record<string, string>> = { '/admin': '/admin/queue' };

/** 手続きの道の頭（AI のつなぎ・PC アプリの受け口）。相手の付けた `?` を持つので、1字も変えない。 */
export const PROCEDURES = ['/oauth/', '/app/'] as const;

/** Worker が、画面より先に受ける道（apps/server/wrangler.jsonc と同じ。試験が見る）。サービスワーカーも、ここは素通しにする。 */
export const SERVER_PATHS = ['/api/*'] as const;
/** 画面に使わない道の頭。 */
export const RESERVED = ['/api', '/assets', '/mcp', '/oauth', '/.well-known', '/sw.js', '/manifest.webmanifest', '/robots.txt'] as const;

type SheetRow = SheetForm & {
  /** 見出し（指した物の名前が分かるまでの、代わり）。画面の題と、「← 戻る」にも使う。 */
  readonly title: string;
  /** 出る所と、大きさ（下から出る物の大きさは、1つ。DK-0097）。 */
  readonly side: 'right' | 'bottom';
  readonly size?: 's' | 'm' | 'l';
  /** 後ろを押したとき。close：閉じる（省いたとき）。swap：後ろの一覧から、続けて選べる（UI-DEC-0128）。stay：何もしない（入力の途中がある物）。 */
  readonly behind?: 'close' | 'swap' | 'stay';
  /** 出せる枠。省くと、公開側と自分の狩り。 */
  readonly on?: readonly Frame[];
};
const SHEETS_ON: readonly Frame[] = ['public', 'hunt'];
/**
 * 重ねて開く入れ物の表（`?sheet=`。DK-0150）。どのページの上でも、同じ住所で、同じ物が開く。
 * 足すときは、ここに1行・配った住所の一覧（pagesIssued.ts）に名前と段の例・中身の束（apps/web の screens/screens.ts）に1行。
 */
export const SHEETS: Record<string, SheetRow> = {};

export const { readAddress, addressOf, changeQuery, changeSheets } = addresses(TABLE, {
  aliases: ALIASES,
  untouched: PROCEDURES,
  sheets: SHEETS,
  over: (page, sheet) => ((sheet === null ? undefined : SHEETS[sheet]?.on) ?? SHEETS_ON).includes(PAGES[page].frame),
});

export type Crumb = {
  readonly page: PageKey;
  readonly href: string;
  readonly title: string;
  /** 番号で1つを選んだ所。題は、その物の名前が分かるまでの、代わり。 */
  readonly one: boolean;
};

/** 起点から、その画面までの道のり。終わりが、いまいる所。 */
export function crumbsOf(page: PageKey, id: string | null): Crumb[] {
  const row = PAGES[page];
  const up = row.up as PageKey | undefined;
  const numbered = row.path.includes('$');
  const above = up ? crumbsOf(up, numbered && PAGES[up].path.startsWith(row.path.split('/$')[0] ?? '') ? id : null) : [];
  const optional = row.path.endsWith('?');
  const to = (with_: string | null) => addressOf(page as 'routes', { id: with_ });
  if (!optional) return [...above, { page, href: to(id), title: row.title, one: false }];
  const all: Crumb = { page, href: to(null), title: row.title, one: false };
  return id === null ? [...above, all] : [...above, all, { page, href: to(id), title: row.one ?? row.title, one: true }];
}

/** 単独で出すときの、画面の名前。 */
export const nameOf = (page: PageKey, id: string | null = null) => (id === null ? undefined : PAGES[page].one) ?? PAGES[page].alone ?? PAGES[page].title;
