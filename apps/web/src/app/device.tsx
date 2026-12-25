// 端末の側（保存・同期・ゲームの表と画像。sync/assemble.ts）を、1回だけ組み立てて、画面に渡す（DK-0140）。
//
// 束が大きい（端末の保存・値の確かめ・ゲームの表）ので、枠とは別の束にし、枠が先に出る。画面は、届くのを待つ（枠は、待たない）。
import { createContext, type ReactNode, use, useContext, useSyncExternalStore } from 'react';
import { createApiClient } from '../api/client.ts';
import { GameProvider } from '../game/context.tsx';
import type { Site } from '../navigation/site.tsx';
import type { Device } from '../sync/assemble.ts';
import type { SiteStatus } from './status.ts';

/** 端末の側を、1つだけ開いておく物。 */
export class DeviceDoor {
  readonly #status: SiteStatus;
  readonly #part: Site['part'];
  #device: Promise<Device> | null = null;
  #failed = false;

  constructor(status: SiteStatus, part: Site['part']) {
    this.#status = status;
    this.#part = part;
  }

  /** 開き始める。前に届かなかったなら、始めからやり直す。画面に入るたびに呼ぶ。 */
  readonly begin = () => {
    if (this.#failed) this.#device = null;
    this.open().catch(() => {}); // 訳は、使う画面に出る
  };

  /** 届かなかったときは、同じ答えを返す（描くたびにやり直すと、待ち続けて、訳が出ない）。 */
  readonly open = (): Promise<Device> => {
    if (this.#device === null) {
      this.#failed = false;
      this.#device = this.#assemble();
      this.#device.catch(() => (this.#failed = true));
    }
    return this.#device;
  };

  async #assemble(): Promise<Device> {
    const { assembleDevice } = await this.#part('device', () => import('../sync/assemble.ts'));
    const status = this.#status;
    const device = assembleDevice({ client: createApiClient({ fetch: status.listening((input, init) => fetch(input, init)) }) });
    device.sync.subscribe(({ displaced }) => {
      if (displaced) status.storage(displaced);
    });
    device.sync.open().then(
      () => void device.store.tidy(Date.now()).catch(() => {}), // 片付けは、次に開いたときに、やり直せる
      () => status.storage('closed'),
    );
    void device.catalog.open();
    void device.materials.open();
    return device;
  }
}

const Context = createContext<DeviceDoor | null>(null);

export function DeviceProvider({ door, children }: { door: DeviceDoor; children: ReactNode }) {
  return <Context value={door}>{children}</Context>;
}

function useDoor() {
  const door = useContext(Context);
  if (!door) throw new Error('端末の側は、DeviceProvider の中で使います。');
  return door;
}

/** 端末の側。届くまでは、待つ（使った画面のかわりに、枠が、待っている印を出す）。 */
export const useDevice = (): Device => use(useDoor().open());

/** 画面の1つずつを包む：ゲームの物の部品に、いまの表と、絵の引き方を渡す。 */
export function Inside({ children }: { children: ReactNode }) {
  const { catalog, pictures } = useDevice();
  const shown = useSyncExternalStore(catalog.subscribe, catalog.shown);
  const { src } = useSyncExternalStore(pictures.subscribe, pictures.shown);
  return (
    <GameProvider catalog={shown.catalog} src={src}>
      {children}
    </GameProvider>
  );
}
