// 利用者ごとの入れ物（Durable Object。SQLite。DK-0009）の、つないだ端末の一覧（DK-0077）。
//
// - 持つのは、端末の保存の名前（同期の要求の `device`。端末が、自分で作る）と、つないだ時刻と、端末が言った手がかり
//   （種類・動かしている物・ブラウザ。決めた言葉だけ。DK-0185）だけ。手がかりは、一覧に出すだけで、ほかに使わない。
// - 一覧にある名前の要求だけを、同期の受け口が受ける（見るのは、user-store.ts の `sync`）。
// - 足す・外すのは、呼ばれたときだけ（同期の要求では、足さない）。だれが呼べるかは、道（api.ts）と、入れ物への道（stores.ts）が決める。
// - 外しても、同期の中身（台帳・まとまり）には、触らない。
import { type DeviceTraits, deviceTraitsOf } from '@eliterundb/api-contract';
import { deviceNameSchema } from '@eliterundb/sync';
import type { DeviceListing, LinkedDevice } from './stores.ts';

/** 表の形（入れ物の表の形の、2つめの版。schema.ts）。 */
export const DEVICE_TABLES = [
  // つないだ端末。`name` は、端末の保存の名前。`linked_at` は、つないだ時刻（1970 年からのミリ秒）。
  `CREATE TABLE sync_devices (name TEXT PRIMARY KEY, linked_at INTEGER NOT NULL) STRICT, WITHOUT ROWID`,
] as const;

/** 表の形（入れ物の表の形の、6つめの版）。 */
export const DEVICE_TRAIT_TABLES = [
  // つないだ端末の、手がかり。`name` は、`sync_devices` と同じ名前。言わなかった端末の行は、無い。前の版のコードが外した端末の行が、
  // ここにだけ残ることがある（一覧には出ない。次に、端末を足すときに、片付ける）。
  `CREATE TABLE sync_device_traits (name TEXT PRIMARY KEY, kind TEXT, system TEXT, browser TEXT) STRICT, WITHOUT ROWID`,
] as const;

/**
 * 1人が、つないでおける端末の数（根拠の無い決め。DK-0077）。名前は、端末が決めて送ってくるので、数を限らないと、表が、いくらでも大きくなる。
 * 同期の台帳が、最後に受けた送りを覚えておく名前の数（@eliterundb/sync の `SYNC_LIMITS.receipts`）を、越えない数にする（試験が、比べる）。
 */
export const DEVICE_LIMIT = 32;

/** 利用者1人分の、つないだ端末の一覧。Durable Object の中で、1つ作って使う。 */
export class DeviceList {
  readonly #sql: SqlStorage;
  readonly #atomic: <T>(run: () => T) => T;
  readonly #limit: number;

  /** `limit` は、試験が、小さくするときにだけ渡す。 */
  constructor(storage: DurableObjectStorage, limit: number = DEVICE_LIMIT) {
    this.#sql = storage.sql;
    this.#atomic = (run) => storage.transactionSync(run);
    this.#limit = limit;
  }

  /** その名前の端末が、一覧にあるか（名前で引く。読む行は、1行まで）。 */
  has(name: string): boolean {
    return this.#sql.exec(`SELECT 1 FROM sync_devices WHERE name = ?`, name).toArray().length > 0;
  }

  /**
   * 端末を、一覧に足す。もう一覧にあれば、足さない（つないだ時刻も、そのまま）。どちらも、true。
   * `traits` は、端末が言った手がかり。言えば、いつも、それに合わせる。言わなければ（null）、前のまま。
   * 一覧が、いっぱいなら、足さずに、false。名前が、決めた形（`deviceNameSchema`）でなければ、投げる（道が、先に確かめている。呼ぶ側の誤り）。
   */
  link(name: string, now: number, traits: DeviceTraits | null = null): boolean {
    const device = deviceNameSchema.parse(name);
    return this.#atomic(() => {
      if (!this.has(device)) {
        const count = this.#sql.exec<{ n: number }>(`SELECT count(*) AS n FROM sync_devices`).one().n;
        if (count >= this.#limit) return false;
        this.#sql.exec(`DELETE FROM sync_device_traits WHERE name NOT IN (SELECT name FROM sync_devices)`);
        this.#sql.exec(`INSERT INTO sync_devices (name, linked_at) VALUES (?, ?)`, device, now);
      }
      if (traits !== null) {
        const { kind, system, browser } = traits;
        this.#sql.exec(
          `INSERT INTO sync_device_traits (name, kind, system, browser) VALUES (?, ?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET kind = excluded.kind, system = excluded.system, browser = excluded.browser`,
          device,
          kind,
          system,
          browser,
        );
      }
      return true;
    });
  }

  /** 端末を、一覧から外す。一覧にあって、外したら、true。無ければ、何も変えずに、false。 */
  unlink(name: string): boolean {
    return this.#atomic(() => {
      this.#sql.exec(`DELETE FROM sync_device_traits WHERE name = ?`, name);
      return this.#sql.exec(`DELETE FROM sync_devices WHERE name = ? RETURNING name`, name).toArray().length > 0;
    });
  }

  /** 端末を、全部、外す（この人の入れ物を、前の時点に戻したとき。DK-0094）。同期の中身には、触らない。 */
  clear(): void {
    this.#sql.exec(`DELETE FROM sync_device_traits`);
    this.#sql.exec(`DELETE FROM sync_devices`);
  }

  /**
   * 一覧（つないだ順。同じ時刻なら、名前の順）と、つないでおける数。手がかりは、分かっている端末にだけ、付く。
   * 並べるのは、ここ（保存に並べさせると、並べるために読む行も、読んだ行に数えられる。数は、つないでおける数まで）。
   */
  list(): Pick<DeviceListing, 'devices' | 'limit'> {
    const rows = this.#sql.exec<{ name: string; linked_at: number }>(`SELECT name, linked_at FROM sync_devices`).toArray();
    const told = new Map(this.#sql.exec<{ name: string }>(`SELECT name, kind, system, browser FROM sync_device_traits`).toArray().map((row) => [row.name, deviceTraitsOf(row)]));
    const devices: LinkedDevice[] = rows
      .map((row) => {
        const traits = told.get(row.name);
        return { device: row.name, linkedAt: row.linked_at, ...(traits && { traits }) };
      })
      .sort((a, b) => a.linkedAt - b.linkedAt || (a.device < b.device ? -1 : 1));
    return { devices, limit: this.#limit };
  }
}
