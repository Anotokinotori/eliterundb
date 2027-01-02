// 直している画面1つの、いまの姿（DK-0226）。React も、画面の部品も、知らない。
//
// - 1手ごとに、履歴（元に戻す）・下書き（`RouteKeeper`）・画面（`Stand.change`）を、同じ出来事の中で進める。続けて速く押しても、いつも、いちばん新しい姿から直す。
// - 選びを持っているのは、作業の場所（`Work`）。1手の前に写して、元に戻すときに、その選びへ戻す。
import { addStop, type EditedRoute, type EditHistory, type MapPosition, placeStop, recordEdit, redoEdit, removeStops, ROUTE_LIMITS, type RouteStop, sameStops, setPlannedCount, startHistory, startWork, type StopsEdit, undoEdit } from '@eliterundb/domain';
import type { Kept, RouteKeeper } from '../../routes/route-keeper.ts';
import { type RoutePick, WHOLE } from '../../workspace/route-pick.ts';
import type { Place } from '../../workspace/work.ts';
import { changedPlace, changeWord, pickOf, shortName, slotOf, spanOf, viasOf } from './edit-says.ts';

export interface EditorShown {
  readonly stops: readonly RouteStop[];
  /** 点の列が替わるたびに、別の印（`useRoute` に渡す）。 */
  readonly version: string;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  /** 直しはじめた形と、同じか。 */
  readonly isClean: boolean;
  /** この端末に残せたか。`lost`：書けなかった（画面にだけ、ある）。 */
  readonly kept: 'none' | 'kept' | 'lost';
}
/** 画面の側。 */
export interface Stand {
  /** いまの選び。 */
  readonly pick: () => RoutePick;
  /** 直した中身と、そのあとの選びを、地図と板へ渡す（`useRoute` の `change`）。 */
  readonly change: (next: Pick<EditorShown, 'version' | 'stops'>, pick: RoutePick) => void;
  /** したことを、ひとことで言う。`isBack`：「元に戻す」を、そばに出す。 */
  readonly say: (text: string, isBack?: boolean) => void;
  /** 見えていなければ、見える所へ。 */
  readonly see: (place: Place) => void;
  /** 下書きに書けた。 */
  readonly wrote: (kept: Kept) => void;
}
export interface EditorSetup {
  readonly keeper: Pick<RouteKeeper, 'keep'>;
  /** はじめの姿と、その印。 */
  readonly stops: readonly RouteStop[];
  readonly version: string;
  /** 直しはじめた形（新しいルートなら空。手元に無ければ null）。 */
  readonly base: readonly RouteStop[] | null;
  readonly clock?: () => number;
}

/** 画面が、まだ付いていない。 */
const NOBODY: Stand = { pick: () => WHOLE, change: () => {}, say: () => {}, see: () => {}, wrote: () => {} };
/** 同じ点の同じ直しが、これより間を空けずに続いたら、元に戻すときの1段にまとめる（ミリ秒）。 */
const RUN_MS = 1500;

export class RouteEditor {
  readonly #setup: EditorSetup;
  readonly #clock: () => number;
  readonly #watchers = new Set<() => void>();
  #stand = NOBODY;
  #history: EditHistory;
  #shown: EditorShown;
  #count = 0;
  #run = { at: -Infinity, n: 0 };

  constructor(setup: EditorSetup) {
    this.#setup = setup;
    this.#clock = setup.clock ?? (() => performance.now());
    this.#history = startHistory(startWork(setup.stops));
    this.#shown = { stops: setup.stops, version: setup.version, canUndo: false, canRedo: false, isClean: this.#isClean(setup.stops), kept: 'none' };
  }
  /** 画面の側を付ける。描き直すたびに、新しい口に替えてよい。 */
  attend(stand: Stand): void {
    this.#stand = stand;
  }
  readonly shown = (): EditorShown => this.#shown;
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#watchers.add(heard);
    return () => void this.#watchers.delete(heard);
  };

  /** 点を1つ、いま選んでいる所のつぎに置く。 */
  put(stop: RouteStop): void {
    this.insert(slotOf(this.#stand.pick(), this.#shown.stops), stop);
  }
  /** `before` 番めの点の、すぐ前に入れる。 */
  insert(before: number, stop: RouteStop): void {
    this.#did(addStop(this.#before(), before, stop), { kind: 'stop', at: before });
  }
  /** 消す。付いている通る所も、一緒に。そのあとは、前の点を選ぶ（続けて置けば、同じ所に入る）。 */
  erase(at: number): void {
    const { stops } = this.#shown;
    if (stops[at] === undefined) return;
    const [name, vias] = [shortName(stops, at), viasOf(stops, at)];
    const edited = removeStops(this.#before(), { first: at, last: at });
    const before = at - vias - 1;
    const left = stops.length - vias - 1;
    if (!this.#did(edited, left === 0 ? WHOLE : { kind: 'stop', at: Math.max(before, 0) })) return;
    const isJoined = edited.has && edited.value.seams.includes(before);
    this.#stand.say(`${name}${vias === 0 ? '' : `と、曲がり目${vias}つ`}を消しました${isJoined ? '。前後は、まっすぐつながります' : ''}`, true);
  }
  /** 場所を動かした。`pick`：そのあとの選び（省けば、動かした点）。 */
  move(at: number, place: MapPosition, pick: RoutePick = { kind: 'stop', at }): void {
    this.#did(placeStop(this.#before(), at, place), pick, this.#mark(`move:${at}`));
  }
  /** 予定の数を替えた。`pick`：そのあとの選び（省けば、その地点）。 */
  count(at: number, count: number, pick: RoutePick = { kind: 'stop', at }): void {
    this.#did(setPlannedCount(this.#before(), at, count), pick, this.#mark(`count:${at}`));
  }
  undo(): void {
    this.#turn(undoEdit, 'を、元に戻しました');
  }
  redo(): void {
    this.#turn(redoEdit, 'を、やり直しました');
  }
  /** 下書きに書く。書けなかったときに、もう1度。 */
  async keep(): Promise<void> {
    try {
      const kept = await this.#setup.keeper.keep(this.#shown.stops);
      this.#set({ kept: this.#shown.isClean ? 'none' : 'kept' });
      this.#stand.wrote(kept);
    } catch {
      this.#set({ kept: 'lost' });
    }
  }

  #isClean(stops: readonly RouteStop[]): boolean {
    return this.#setup.base !== null && sameStops(stops, this.#setup.base);
  }
  /** 1手の前の姿。いまの選びを、写しておく。 */
  #before() {
    const { now } = this.#history;
    const chosen = spanOf(this.#stand.pick(), now.stops);
    this.#history = { ...this.#history, now: { ...now, chosen } };
    return this.#history.now;
  }
  #mark(what: string): string {
    const now = this.#clock();
    this.#run = { at: now, n: this.#run.n + Number(now - this.#run.at >= RUN_MS) };
    return `${what}:${this.#run.n}`;
  }
  /** 直せたら、進めて true。 */
  #did(edited: StopsEdit, pick: RoutePick, mark: string | null = null): boolean {
    if (!edited.has) {
      if (edited.why === 'too-many') this.#stand.say(`地点は、${ROUTE_LIMITS.stops.toLocaleString('ja-JP')}か所までです`);
      else if (edited.why === 'bad-value') this.#stand.say('ここには、置けません');
      return false;
    }
    const next: EditedRoute = edited.value;
    this.#history = recordEdit(this.#history, next, mark);
    this.#show(pick);
    return true;
  }
  #turn(step: (history: EditHistory) => EditHistory, word: string): void {
    const was = (this.#before(), this.#history);
    const next = step(was);
    if (next === was) return;
    this.#history = next;
    const [from, to] = [was.now.stops, next.now.stops];
    this.#show(pickOf(next.now.chosen, to));
    const isUndo = step === undoEdit;
    this.#stand.say(`「${isUndo ? changeWord(to, from) : changeWord(from, to)}」${word}`);
    const place = changedPlace(from, to);
    if (place !== null) this.#stand.see(place);
  }
  #show(pick: RoutePick): void {
    const { past, now, future } = this.#history;
    this.#set({ stops: now.stops, version: `${this.#setup.version}~${(this.#count += 1)}`, canUndo: past.length > 0, canRedo: future.length > 0, isClean: this.#isClean(now.stops) });
    this.#stand.change(this.#shown, pick);
    void this.keep();
  }
  #set(change: Partial<EditorShown>): void {
    this.#shown = { ...this.#shown, ...change };
    for (const heard of this.#watchers) heard();
  }
}
