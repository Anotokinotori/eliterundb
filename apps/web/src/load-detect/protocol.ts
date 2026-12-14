// 画面と、解析のスレッド（worker.ts）の間で、やりとりする形。
import type { AnalysisResult, Progress } from './analyze.ts';
import type { RecordingError } from './reader.ts';

export type ToWorker = { type: 'start'; file: Blob } | { type: 'abort' };

export type FromWorker =
  | { type: 'progress'; progress: Progress }
  | { type: 'done'; result: AnalysisResult }
  | { type: 'error'; name: string; message: string; code: RecordingError['code'] | null; cause: string | null };
