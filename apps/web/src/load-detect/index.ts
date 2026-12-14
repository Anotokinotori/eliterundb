// 録画からロードの区間を出す機能の入口（MH04 の画面から呼ぶ。画面そのものは、まだ無い）。
//
//   const result = await analyzeRecording(file, { onProgress, signal });
//
// 解析は、画面とは別のスレッド（Web Worker）で動く。録画は端末の中で読み、どこにも送らない（DATA-DEC-0011@r3）。
import type { AnalysisResult, AnalyzeOptions } from './analyze.ts';
import type { FromWorker, ToWorker } from './protocol.ts';
import { RecordingError } from './reader.ts';

export type { AnalysisResult, AnalyzeOptions, Phase, Progress } from './analyze.ts';
export type { AreaResult, GridRect, LoadKind, LoadSegment } from './core.ts';
export { GRID_H, GRID_W } from './core.ts';
export { RecordingError } from './reader.ts';

/** 録画1本を解析する。`signal` で止めると、AbortError で終わる。 */
export function analyzeRecording(file: Blob, options: AnalyzeOptions = {}): Promise<AnalysisResult> {
  const { signal, onProgress } = options;
  if (signal?.aborted) return Promise.reject(signal.reason);
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module', name: 'load-detect' });
  return new Promise<AnalysisResult>((resolve, reject) => {
    const onAbort = () => worker.postMessage({ type: 'abort' } satisfies ToWorker);
    const end = () => {
      signal?.removeEventListener('abort', onAbort);
      worker.terminate();
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    worker.addEventListener('message', (e: MessageEvent<FromWorker>) => {
      const msg = e.data;
      if (msg.type === 'progress') {
        onProgress?.(msg.progress);
      } else if (msg.type === 'done') {
        end();
        resolve(msg.result);
      } else {
        end();
        if (msg.name === 'AbortError' && signal?.aborted) reject(signal.reason);
        else if (msg.code) reject(new RecordingError(msg.code, msg.message, msg.cause === null ? undefined : { cause: msg.cause }));
        else reject(Object.assign(new Error(msg.message), { name: msg.name }));
      }
    });
    worker.addEventListener('error', (e) => {
      end();
      reject(new Error(`解析のスレッドが止まりました（${e.message}）。`));
    });
    worker.postMessage({ type: 'start', file } satisfies ToWorker);
  });
}
