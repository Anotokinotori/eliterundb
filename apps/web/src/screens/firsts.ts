// まだ開いていない入口の印と、初めて開いた画面で出す短い文（UI-DEC-0008・0010。DK-0164）。
// 画面を作ったら、screens.ts の行と一緒に、ここに1行足す。使えるようになるのを待たせる機能（ログインが要る・まだ止めてある）は、usable に書く。
import { type FirstTable, loggedIn } from '../app/firsts.ts';

export const FIRSTS: FirstTable = {
  login: { mark: 'open.login', usable: ({ features }) => !features.includes('login') },
  account: { mark: 'open.account', says: '名前と、申請で公開するものを、ここで変えられます', usable: loggedIn },
  huntRoutes: { mark: 'open.hunt-routes', says: 'ルートを、地図の上で作って、ここに残せます' },
};
