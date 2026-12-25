// この端末の、小さな覚え（localStorage）。消えても困らない、見せ方の覚えだけを置く（本人のデータは、端末の保存に書く）。
// ブラウザが使わせなければ、覚えないだけ。

export type DeviceMemory = {
  get: (name: string) => string | null;
  /** null を書くと、消す。 */
  set: (name: string, value: string | null) => void;
};

export const deviceMemory: DeviceMemory = {
  get: (name) => {
    try {
      return globalThis.localStorage?.getItem(name) ?? null;
    } catch {
      return null;
    }
  },
  set: (name, value) => {
    try {
      if (value === null) globalThis.localStorage?.removeItem(name);
      else globalThis.localStorage?.setItem(name, value);
    } catch {
      // 覚えられなければ、次に開いたときに、はじめの見せ方になるだけ。
    }
  },
};
