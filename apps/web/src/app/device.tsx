// 端末の側（保存・同期・ゲームの表と画像。device-side.ts）を、1回だけ組み立てて、画面に渡す（DK-0140）。
//
// 束が大きい（端末の保存・値の確かめ・ゲームの表）ので、枠とは別の束にし、枠が先に出る。画面は、届くのを待つ（枠は、待たない）。
import type { PageKey } from '@eliterundb/domain';
import { createContext, createElement, type ReactNode, Suspense, use, useContext, useSyncExternalStore } from 'react';
import { createApiClient } from '../api/client.ts';
import { GameProvider } from '../game/context.tsx';
import type { Site } from '../navigation/site.tsx';
import type { Device } from '../sync/assemble.ts';
import { recheck } from '../ui/notice-list.ts';
import { useFirstArrival } from './context.tsx';
import { freeToRead, isDesk } from './entrance.ts';
import { hold } from './erase.ts';
import type { Firsts } from './firsts.ts';
import { Keeping } from './keep.ts';
import { deviceMemory } from './memory.ts';
import type { SiteStatus } from './status.ts';

/** 端末の側を、1つだけ開いておく物。 */
export class DeviceDoor {
  readonly #status: SiteStatus;
  readonly #part: Site['part'];
  readonly #firsts: Firsts;
  /** 本人が書いたあとの、残すための手当て。 */
  readonly keeping: Keeping;
  #device: Promise<Device> | null = null;
  #failed = false;

  constructor(status: SiteStatus, part: Site['part'], firsts: Firsts) {
    this.#status = status;
    this.#part = part;
    this.#firsts = firsts;
    this.keeping = new Keeping({ memory: deviceMemory, browser: navigator, load: async () => (await import('../screens/account/keep-advice.tsx')).KeepAdvice }); // 届かなくても、ページを読み込み直さない（part を通さない）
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
    const { assembleDevice, connectFirsts, connectSession } = await this.#part('device', () => import('./device-side.ts'));
    const status = this.#status;
    const device = assembleDevice({ client: createApiClient({ fetch: status.listening((input, init) => fetch(input, init)) }), wrote: (kind, only) => this.keeping.wrote(kind, only) });
    hold(); // 開けない保存でも、消すことはできる
    device.sync.subscribe(({ displaced }) => {
      if (displaced) status.storage(displaced);
      recheck();
    });
    device.sync.open().then(
      () => {
        connectFirsts(device, this.#firsts);
        connectSession(device, status);
        device.store.tidy(Date.now()).catch(() => {}); // 片付けは、次に開いたときに、やり直せる
      },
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

/** iPhone・iPad で、作った物の残し方を、1回だけ勧める（AUTH-DEC-0004）。枠が、1つだけ置く。clear：いま、上に出してよい所か。 */
export function Advice({ clear }: { clear: boolean }) {
  const { keeping } = useDoor();
  const advice = useSyncExternalStore(keeping.subscribe, keeping.shown);
  return advice === null ? null : <Suspense>{createElement(advice, { clear, due: keeping.due, told: keeping.told })}</Suspense>;
}

/** 端末の側を、開く口（入口の画面が、本人が押したときに使う。前に届かなかったなら、やり直す）。 */
export function useOpening() {
  const door = useDoor();
  return () => {
    door.begin();
    return door.open();
  };
}

/** 端末の側。届くまでは、待つ（使った画面のかわりに、枠が、待っている印を出す）。 */
export const useDevice = (): Device => use(useDoor().open());

/**
 * 画面の1つずつを包む：ゲームの物の部品に、いまの表と、絵の引き方を渡す。page：画面なら、その名前（重ねた入れ物の中身では、無い）。
 * 入室の前でも読める画面と、管理者の画面は、端末の側を待たない（読みに行かない）。
 */
export function Inside({ page, children }: { page?: PageKey; children: ReactNode }) {
  useFirstArrival(page);
  return freeToRead(page ?? null) || isDesk(page ?? null) ? children : <WithDevice>{children}</WithDevice>;
}
function WithDevice({ children }: { children: ReactNode }) {
  const { catalog, pictures } = useDevice();
  const shown = useSyncExternalStore(catalog.subscribe, catalog.shown);
  const { src } = useSyncExternalStore(pictures.subscribe, pictures.shown);
  return (
    <GameProvider catalog={shown.catalog} src={src}>
      {children}
    </GameProvider>
  );
}
