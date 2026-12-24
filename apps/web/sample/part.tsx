import { type ReactNode, useEffect } from 'react';

/** 見本の1つの節。撮る道具（scripts/look.mjs）が、名前で引く。 */
export function Part({ name, children }: { name: string; children: ReactNode }) {
  return (
    <section aria-label={name} data-part={name} className="border-t border-rule py-6">
      <h2 className="mb-4 text-ui font-black tracking-wide">{name}</h2>
      {children}
    </section>
  );
}

/**
 * 書体が届いたことを、撮る道具が見る印。字を並べる前に聞くと、取りに行く書体がまだ無いので、すぐに「届いた」と返る。並べ直して、
 * 次の書体を取りに行くこともある。並べさせてから聞き、続けて2コマ、取りに行くものが無くなるまで待つ。
 */
export function useSettledFonts() {
  useEffect(() => {
    const settle = async () => {
      for (let calm = 0; calm < 2; ) {
        document.body.getBoundingClientRect();
        await document.fonts.ready;
        await new Promise((done) => requestAnimationFrame(done));
        calm = document.fonts.status === 'loaded' ? calm + 1 : 0;
      }
      document.documentElement.setAttribute('data-fonts', 'ready');
    };
    void settle();
  }, []);
}
