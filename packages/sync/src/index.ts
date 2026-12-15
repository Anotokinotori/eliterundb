// 端末をまたぐ同期の、約束事（DK-0052〜DK-0055）。端末（画面）とサーバーが、同じ形・同じ決まりを使う。
//
// ここにあるのは、保存・通信・時計に触れない、純粋な関数だけ。入れ物（端末の保存・サーバーの保存）は、ここを呼ぶ側が持つ。
export * from './device.ts';
export * from './json.ts';
export * from './kinds.ts';
export * from './memory.ts';
export * from './server.ts';
export * from './wire.ts';
