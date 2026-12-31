import { describe, expect, it, test } from 'vitest';
import { hereWord, traitsOf, traitWords } from './traits.ts';

const MOZ = 'Mozilla/5.0';
const KIT = 'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0';
const APPLE = 'AppleWebKit/605.1.15 (KHTML, like Gecko)';
describe('ブラウザの名乗りから、端末の手がかりを読む', () => {
  it.each([
    ['Windows の Chrome', `${MOZ} (Windows NT 10.0; Win64; x64) ${KIT} Safari/537.36`, 0, 'PC · Windows · Chrome'],
    ['Windows の Edge（触れる画面）', `${MOZ} (Windows NT 10.0; Win64; x64) ${KIT} Safari/537.36 Edg/143.0.0.0`, 10, 'PC · Windows · Edge'],
    ['Windows の Opera', `${MOZ} (Windows NT 10.0; Win64; x64) ${KIT} Safari/537.36 OPR/120.0.0.0`, 0, 'PC · Windows · そのほかのブラウザ'],
    ['Mac の Safari', `${MOZ} (Macintosh; Intel Mac OS X 10_15_7) ${APPLE} Version/26.0 Safari/605.1.15`, 0, 'PC · Mac · Safari'],
    ['Mac の Firefox', `${MOZ} (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0`, 0, 'PC · Mac · Firefox'],
    ['Mac と名乗る iPad', `${MOZ} (Macintosh; Intel Mac OS X 10_15_7) ${APPLE} Version/26.0 Safari/605.1.15`, 5, 'タブレット · iPadOS · Safari'],
    ['iPad と名乗る iPad の Chrome', `${MOZ} (iPad; CPU OS 18_0 like Mac OS X) ${APPLE} CriOS/143.0 Mobile/15E148 Safari/604.1`, 5, 'タブレット · iPadOS · Chrome'],
    ['iPhone の Safari', `${MOZ} (iPhone; CPU iPhone OS 18_6 like Mac OS X) ${APPLE} Version/26.0 Mobile/15E148 Safari/604.1`, 5, 'スマホ · iOS · Safari'],
    ['iPhone の Firefox', `${MOZ} (iPhone; CPU iPhone OS 18_6 like Mac OS X) ${APPLE} FxiOS/146.0 Mobile/15E148 Safari/605.1.15`, 5, 'スマホ · iOS · Firefox'],
    ['Android の Chrome', `${MOZ} (Linux; Android 10; K) ${KIT} Mobile Safari/537.36`, 5, 'スマホ · Android · Chrome'],
    ['Android のタブレット', `${MOZ} (Linux; Android 10; K) ${KIT} Safari/537.36`, 5, 'タブレット · Android · Chrome'],
    ['Galaxy のブラウザ', `${MOZ} (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/29.0 Chrome/136.0.0.0 Mobile Safari/537.36`, 5, 'スマホ · Android · そのほかのブラウザ'],
    ['Linux の Firefox', `${MOZ} (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0`, 0, 'PC · Linux · Firefox'],
    ['Chromebook', `${MOZ} (X11; CrOS x86_64 14541.0.0) ${KIT} Safari/537.36`, 0, 'PC · ChromeOS · Chrome'],
    ['アプリの中の画面（Safari とは名乗らない）', `${MOZ} (iPhone; CPU iPhone OS 18_6 like Mac OS X) ${APPLE} Mobile/15E148`, 5, 'スマホ · iOS'],
    ['知らない物', 'curl/8.0', 0, '種類の分からない端末'],
  ])('%s', (_what, userAgent, maxTouchPoints, words) => {
    expect(traitWords(traitsOf({ userAgent, maxTouchPoints }))).toBe(words);
  });
});

test('手がかりの無い端末・一部だけ分かる端末・いまの端末の呼び方', () => {
  expect(traitWords(null)).toBe('種類の分からない端末');
  expect(traitWords({ kind: null, system: 'mac', browser: null })).toBe('Mac');
  expect([hereWord('phone'), hereWord('tablet'), hereWord('pc'), hereWord(null)]).toEqual(['このスマホ', 'このタブレット', 'このPC', 'この端末']);
});
