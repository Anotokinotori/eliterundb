import { describe, expect, it, vi } from 'vitest';
import type { Freshness } from '../navigation/fresh.ts';
import type { Disconnected } from '../sync/device-sync.ts';
import { ERASED, eraseDevice, type Erasing, erasing, hold, isHeld, takeSaid } from './erase.ts';

type Scene = { link?: 'none' | 'on' | 'off'; account?: string | null; unlinked?: Disconnected['type']; far?: boolean; full?: boolean; erase?: () => Promise<boolean> };
/** したことの順と、開き直したあとに言うこと。 */
async function run({ link = 'on', account = 'a1', unlinked = 'unlinked', far = false, full = false, erase = async () => true }: Scene) {
  const did: string[] = [];
  const kept = new Map<string, string>();
  const memory = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { if (full) throw new Error('いっぱい'); kept.set(key, value); }, removeItem: (key: string) => void kept.delete(key) };
  const done = await eraseDevice({
    sync: {
      status: () => ({ link, account: link === 'none' ? null : 'a1', sync: { state: 'stopped' }, displaced: null }),
      disconnect: async () => (did.push('外す'), { type: unlinked } as Disconnected),
      erase: async () => (did.push(`消す${erasing.shown() ? '（枠は待つ）' : ''}`), erase()),
    },
    // 前に見た答えでなく、いま見た答えで決める。
    fresh: { look: async (anew): Promise<Freshness> => (far === (anew === true) ? 'unknown' : 'same'), reload: () => void did.push('開き直す') },
    memory,
    account,
    blocked: () => {},
  });
  return { did, done, waits: erasing.shown(), said: [takeSaid(memory), takeSaid(memory)] };
}
const LEFT = `${ERASED}。つないだ端末の一覧には、まだ残っています。「ほかの端末」から外せます。`;

describe('この端末のデータを消して、開き直す', () => {
  it.each<[string, Scene, string[], string]>([
    ['つないである：先に、一覧から外す', {}, ['外す', '消す（枠は待つ）', '開き直す'], ERASED],
    ['外せなくても、消す。一覧に残っていることを言う', { unlinked: 'offline' }, ['外す', '消す（枠は待つ）', '開き直す'], LEFT],
    ['つないだ人で入っていない：外しに行かない', { account: null }, ['消す（枠は待つ）', '開き直す'], LEFT],
    ['別のアカウントの物：外せないことを、そう言う', { account: 'b2' }, ['消す（枠は待つ）', '開き直す'], `${ERASED}。前のアカウントの、つないだ端末の一覧には、まだ残っています。`],
    ['つないでいない', { link: 'none' }, ['消す（枠は待つ）', '開き直す'], ERASED],
    ['もう外してある', { link: 'off' }, ['消す（枠は待つ）', '開き直す'], ERASED],
  ])('%s', async (_what, scene, did, said) => {
    expect(await run(scene)).toEqual({ did, done: 'erased', waits: true, said: [said, null] }); // 開き直すまで、枠は待つ。言うのは、1度
  });

  const FAILS = { erase: async () => Promise.reject(new Error('消せない')) };
  it.each<[string, Scene, Erasing, boolean?]>([
    ['つながらないあいだは、開き直さない（枠が、消したことを出す）', { far: true }, 'erased'],
    ['覚えられなければ、開き直さない（言えなくなる）', { full: true }, 'erased'],
    ['もう使えない保存だった', { erase: async () => false }, 'failed'],
    ['消せなかった', FAILS, 'failed'],
    ['外したあとで、消せなかった：同期だけが、止まっている', { ...FAILS, link: 'on' }, 'unlinked', true],
    ['外せず、消せもしなかった', { ...FAILS, link: 'on', unlinked: 'offline' }, 'failed', true],
  ])('%s', async (_what, scene, done, tried = false) => {
    const told = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await run({ link: 'none', ...scene })).toEqual({ did: [...(tried ? ['外す'] : []), '消す（枠は待つ）'], done, waits: false, said: [null, null] });
    told.mockRestore();
  });

  it('つながらなくても、一覧に残っていることは、本人が読み込み直したあとに言う', async () => {
    expect(await run({ far: true, unlinked: 'offline' })).toEqual({ did: ['外す', '消す（枠は待つ）'], done: 'erased', waits: false, said: [LEFT, null] });
  });

  it('保存を開いた覚えは、消せたときだけ、無くなる', async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) });
    const before = isHeld();
    hold();
    await run({ erase: async () => false });
    const after = isHeld();
    await run({ far: true });
    expect([before, after, isHeld()]).toEqual([false, true, false]);
    vi.unstubAllGlobals();
  });

  it('タブの覚えを使えなくても、落ちない', () => expect(takeSaid(null)).toBeNull());
});
