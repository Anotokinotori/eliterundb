// この端末のデータを消して、開き直す（DK-0061・DK-0195）。消すと、枠が画面の中身を外すので、終わりまでの順を、画面ではなく、ここが持つ。
import type { Fresh, TabMemory } from '../navigation/fresh.ts';
import type { DeviceSync } from '../sync/device-sync.ts';
import { deviceMemory } from './memory.ts';

export const ERASED = 'この端末のデータを消しました';
/** つないだ端末の一覧から、外せなかった。other：いま入っているのと、別のアカウントの一覧。 */
const listedWords = (other: boolean) => `${ERASED}。${other ? '前のアカウントの、つないだ端末の一覧には、まだ残っています。' : 'つないだ端末の一覧には、まだ残っています。「ほかの端末」から外せます。'}`;

/** 開き直したあとに、1度だけ言うことの、タブの覚え。 */
const KEY = 'erd:said';
/** 開き直したあとに言うことを、取り出す（覚えからは、消す）。無ければ、null。 */
export function takeSaid(memory: TabMemory): string | null {
  try {
    const said = memory?.getItem(KEY) ?? null;
    if (said !== null) memory?.removeItem(KEY);
    return said;
  } catch {
    return null;
  }
}

/** この端末で、端末の保存を開いたことがあるか。入口の画面は、保存を開かずに、これだけを見て、消す・受け取る操作を出す。 */
const HELD = 'erd:held';
export const isHeld = () => deviceMemory.get(HELD) !== null;
export const hold = () => deviceMemory.set(HELD, '1');

let going = false;
const watchers = new Set<() => void>();
const set = (next: boolean) => {
  going = next;
  for (const tell of watchers) tell();
};
/** このタブが消していて、開き直すところか（枠は、消したことの知らせを、まだ出さない）。 */
export const erasing = {
  subscribe: (tell: () => void) => {
    watchers.add(tell);
    return () => void watchers.delete(tell);
  },
  shown: () => going,
};

type EraseOptions = {
  sync: Pick<DeviceSync, 'status' | 'disconnect' | 'erase'>;
  fresh: Pick<Fresh, 'look' | 'reload'>;
  memory: TabMemory;
  /** いま入っている人。入っていなければ、null。 */
  account: string | null;
  /** ほかのタブが、保存を閉じないので、終わらない。 */
  blocked: () => void;
};

/** erased：消した。failed：消せなかった（保存が、もう使えなくなっていたときも）。unlinked：消せなかったが、一覧からは、もう外れた（同期は、止まっている）。 */
export type Erasing = 'erased' | 'failed' | 'unlinked';

/**
 * 消す。投げない。
 * - 先に、つないだ端末の一覧から外す（消すと、この端末は、別の端末になる。外せるのは、つないだ人だけ）。外せなくても、消す。
 * - 消せたら、開き直す。つながらないあいだは、開き直さない（画面が、もう出せなくなる）：枠が、消したことと、読み込み直す操作を出す。
 *   一覧に残っていることは、本人が読み込み直したあとに、言う。
 */
export async function eraseDevice({ sync, fresh, memory, account, blocked }: EraseOptions): Promise<Erasing> {
  set(true);
  let away = false;
  let failed: Erasing = 'failed';
  try {
    const { link, account: owner } = sync.status();
    if (link === 'on' && owner === account && (await sync.disconnect()).type === 'unlinked') failed = 'unlinked';
    const listed = link === 'on' && failed !== 'unlinked';
    if (!(await sync.erase(blocked))) return failed;
    deviceMemory.set(HELD, null);
    const said = listed ? listedWords(account !== null && owner !== account) : ERASED;
    if ((await fresh.look(true)) !== 'unknown') away = keep(memory, said);
    else if (listed) keep(memory, said);
    if (away) fresh.reload();
    return 'erased';
  } catch (error) {
    console.error(error);
    return failed;
  } finally {
    if (!away) set(false);
  }
}
function keep(memory: TabMemory, said: string): boolean {
  try {
    memory?.setItem(KEY, said);
    return memory !== null;
  } catch {
    return false;
  }
}
