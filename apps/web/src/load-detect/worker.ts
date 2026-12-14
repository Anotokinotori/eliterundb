// 録画の解析を、画面とは別のスレッド（Web Worker）で動かす。呼ぶ側は index.ts の analyzeRecording。
import initWasm from './generated/load-detect.wasm?init';
import { analyzeVideo } from './analyze.ts';
import { Core } from './core.ts';
import { RecordingError } from './reader.ts';
import type { FromWorker, ToWorker } from './protocol.ts';

let core: Promise<Core> | null = null;
let controller: AbortController | null = null;

const send = (msg: FromWorker) => postMessage(msg);

addEventListener('message', (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (msg.type === 'abort') {
    controller?.abort();
    return;
  }
  if (controller) {
    send({ type: 'error', name: 'Error', message: '解析は、1つずつ行います。', code: null, cause: null });
    return;
  }
  const c = new AbortController();
  controller = c;
  void (async () => {
    try {
      core ??= initWasm().then((i) => Core.fromExports(i.exports));
      const result = await analyzeVideo(await core, msg.file, {
        signal: c.signal,
        onProgress: (progress) => send({ type: 'progress', progress }),
      });
      send({ type: 'done', result });
    } catch (err) {
      const error = err instanceof Error ? err : new Error(String(err));
      send({
        type: 'error',
        name: c.signal.aborted ? 'AbortError' : error.name,
        message: error.message,
        code: error instanceof RecordingError ? error.code : null,
        // 元の例外（部品やデコーダのもの）は、スレッドをまたげないことがあるので、名前と文だけを運ぶ。
        cause: error.cause instanceof Error ? `${error.cause.name}: ${error.cause.message}` : null,
      });
    } finally {
      controller = null;
    }
  })();
});
