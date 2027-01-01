// 作業の場所の、中心（DK-0200）：いま出している物と、その中の選びと、地図の見ている所を、1つにして持つ。DOM を知らない。
//
// - 本文（一覧・ルート・研究・編集）は、出す物を `open` で渡し、選んだら `choose` を呼ぶ。物と版が同じなら、本文が替わっても、選びも地図も、いまのまま。
// - 選びの中身は、知らない（ルートの選びは route-pick.ts。鶴観など、ほかの物は、自分の形を渡す）。
// - 覚えるのは、履歴の1件ごと（navigation/spots.ts）：選びと、見ている所を、いつも一緒に書き、一緒に戻す。片方だけは、戻さない。
// - 地図は、あとから来る（`join`）。来なくても、選べる。来たら、そのとき見せるはずだった所から、始まる。
import type { MapStage } from '../map/stage.ts';
import type { Box } from '../map/view.ts';
import type { Spots } from '../navigation/spots.ts';

/** 覚えておく、見ている所。 */
export interface Look {
  readonly map: string;
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
  readonly floor: string | null;
}
/** 地図で見せたい所。`floor`：選ぶ階（地上なら null。省けば、いまのまま）。 */
export interface Place {
  readonly map: string;
  readonly box: Box;
  readonly floor?: string | null;
}
/** 本文が出す物。`id` と `version` が同じなら、同じ物。 */
export interface Thing<P> {
  readonly id: string;
  readonly version: string;
  /** はじめの選び。 */
  readonly start: P;
  /** 覚えにあった値を、読む。形が違う・いまの中身に合わないなら、undefined（null は、選びの1つ。選びの無い物は、いつも null を返す）。合うなら、もらった物を、そのまま返す（作り直すと、描くたびに、選びが替わったことになる）。 */
  readonly read: (kept: unknown) => P | undefined;
  /** その選びを、地図のどこに見せるか。null なら、地図は、いまのまま。 */
  readonly placeOf: (pick: P) => Place | null;
}
/** `by`：だれが選んだか。`start`：はじめの選び。`back`：覚えから戻した。 */
export interface Picked {
  readonly id: string | null;
  readonly version: string;
  readonly pick: unknown;
  readonly by: 'start' | 'back' | 'panel' | 'map';
}
/** 台の、使う口。 */
export type WorkStage = Pick<MapStage, 'show' | 'go' | 'whole' | 'pick' | 'look' | 'shown' | 'onRest'>;
export type Memory = Pick<Spots, 'keep' | 'kept' | 'onLeave'>;

/** はじめて見せるとき・別の地図へ行くときに、これより寄らない（0 で、ゲームの1が 1px）。 */
const NEAR = -1;
/** 端から、これより近い所（px）は、見えていないとみる。 */
const EDGE = 32;

/** いま見ている所（動いている途中なら、着く先）。 */
export function lookOf(stage: Pick<WorkStage, 'look'>): Look | null {
  const look = stage.look(true);
  return look && { map: look.map, x: look.x, y: look.y, zoom: look.zoom, floor: look.floor };
}
/** 覚えにあった、見ている所。形が違えば、null。 */
export function readLook(kept: unknown): Look | null {
  if (typeof kept !== 'object' || kept === null) return null;
  const { map, x, y, zoom, floor } = kept as Record<string, unknown>;
  const isRight = typeof map === 'string' && [x, y, zoom].every(Number.isFinite) && (floor === null || typeof floor === 'string');
  return isRight ? ({ map, x, y, zoom, floor } as Look) : null;
}
/** 見ていた所へ戻す。 */
export function putLook(stage: Pick<WorkStage, 'show' | 'pick'>, { map, floor, x, y, zoom }: Look): void {
  stage.show(map, { spot: { x, y }, zoom });
  stage.pick(floor);
}
/** 見せる。`isNew`：その物を、はじめて見せる。そうでなければ、見えているときは動かさず、見えていなければ、いまの寄り方のまま（入らなければ、引いて）寄る。 */
export function putPlace(stage: Pick<WorkStage, 'show' | 'pick' | 'look'>, { map, box, floor }: Place, isNew: boolean): void {
  const look = stage.look(true);
  const isHere = look?.map === map;
  if (isNew || !isHere) stage.show(map, { fit: box, zoom: NEAR });
  else {
    const edge = EDGE / 2 ** look.zoom;
    const [left, top, right, bottom] = look.box;
    const isSeen = box[0] >= left + edge && box[1] >= top + edge && box[2] <= right - edge && box[3] <= bottom - edge;
    if (!isSeen) stage.show(map, { fit: box, zoom: look.zoom });
  }
  if (floor !== undefined) stage.pick(floor);
}

type Owed = { readonly look: Look } | { readonly place: Place; readonly isNew: boolean } | 'whole';
const NOTHING: Picked = { id: null, version: '', pick: null, by: 'start' };

export class Work {
  /** 覚えの名前。2つ並べるときは、別の名前にする。 */
  readonly name: string;
  readonly #memory: Memory;
  readonly #watchers = new Set<() => void>();
  /** いまの1件。空なら、どこにも書かない。 */
  #key = '';
  #thing: Thing<unknown> | null = null;
  #picked: Picked = NOTHING;
  #stage: WorkStage | null = null;
  /** まだ見せていない、見せる所。地図が来て、そのデータも届いたら、見せる。 */
  #owed: Owed | null = null;
  /** さいごに見ていた所。地図が止まって、台が答えられなくなっても、覚えから消さない。 */
  #seen: Look | null = null;

  constructor(name: string, memory: Memory) {
    [this.name, this.#memory] = [`work.${name}`, memory];
  }

  readonly shown = (): Picked => this.#picked;
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#watchers.add(heard);
    return () => void this.#watchers.delete(heard);
  };

  /**
   * 本文が、出す物を渡す。履歴の1件（`key`）か、物か、版が替わったときに呼ぶ（塗る前に。枠が、覚えを写すより先）。
   * 物か版が違えば、選びも地図も、その1件の覚えから。覚えが無いか、合わなければ、はじめの選び。
   */
  open<P>(key: string, thing: Thing<P>): void {
    const [was, isMoved] = [this.#picked, key !== this.#key];
    if (isMoved) this.save(); // 出ていく1件に
    [this.#key, this.#thing] = [key, thing as Thing<unknown>];
    if (was.id === thing.id && was.version === thing.version) return;
    const kept = isMoved ? this.#kept(key, thing) : null;
    this.#set({ id: thing.id, version: thing.version, pick: kept === null ? thing.start : kept.pick, by: kept === null ? 'start' : 'back' });
    if (kept?.look) return this.#put({ look: kept.look });
    // 同じ物の、版だけが替わった（ほかの端末で直した、など）なら、地図は動かさない。
    if (was.id === thing.id) return;
    const place = thing.placeOf(kept === null ? thing.start : kept.pick);
    this.#put(place === null ? 'whole' : { place, isNew: true });
  }
  /** 履歴の1件は替わったが、中身が、まだ届いていない。出ていく1件は、いまの形で、書き終える（待つあいだに動かした地図を、そこへ書かない）。 */
  wait(key: string): void {
    if (key === this.#key) return;
    this.save();
    this.#key = '';
  }
  /** いまの中身を、渡し直す（描くたび）。選びと地図は、そのまま。直した中身を先に受けたあと、前の中身で描いた分は、受けない。 */
  renew<P>(thing: Thing<P>): void {
    if (this.#picked.id === thing.id && this.#picked.version === thing.version) this.#thing = thing as Thing<unknown>;
  }
  /**
   * 選ぶ。板で選んだときは、地図で見えていなければ、そこへ寄る。地図で選んだときは、動かさない。
   * `next`：選ぶのと一緒に、中身も直したとき（点を動かした・足した・外した）の、新しい中身。見せる所は、こちらで決める。
   */
  choose<P>(pick: P, by: 'panel' | 'map', next?: Thing<P>): void {
    if (this.#picked.id === null) return;
    if (next) this.#thing = next as Thing<unknown>;
    const { id, version } = next ?? this.#picked;
    this.#set({ id, version, pick, by });
    const place = by === 'panel' ? this.#thing?.placeOf(pick) : null;
    if (place) this.#put({ place, isNew: false });
    this.save();
  }
  /** 選びと、見ている所を、いまの1件に書く。着いたあと・選んだとき・地図が止まったとき・離れるとき。 */
  save(): void {
    const { id, version, pick } = this.#picked;
    if (this.#stage) this.#read(this.#stage);
    if (this.#key === '' || id === null) return;
    const owed = this.#owed;
    const look = owed === null ? this.#seen : owed !== 'whole' && 'look' in owed ? owed.look : null;
    this.#memory.keep(this.#key, this.name, { id, version, pick, look });
  }
  /** 地図が来た。返す関数で、外す。動いている途中で離れても、着く先を覚える。 */
  join(stage: WorkStage): () => void {
    this.#stage = stage;
    const owed = this.#owed;
    if (owed !== null) this.#put(owed);
    const save = () => this.save();
    const stops = [stage.onRest(save), this.#memory.onLeave(save)];
    return () => {
      for (const stop of stops) stop();
      save();
      // 載せ直したときは、見ていた所から。
      if (this.#owed === null && this.#seen !== null) this.#owed = { look: this.#seen };
      this.#stage = null;
    };
  }

  #kept<P>(key: string, thing: Thing<P>): { readonly pick: P; readonly look: Look | null } | null {
    const kept = this.#memory.kept(key, this.name);
    if (typeof kept !== 'object' || kept === null) return null;
    const { id, version, pick, look } = kept as Record<string, unknown>;
    if (id !== thing.id || version !== thing.version) return null;
    const read = thing.read(pick);
    return read === undefined ? null : { pick: read, look: readLook(look) };
  }
  #put(owed: Owed): void {
    const stage = this.#stage;
    this.#owed = owed;
    if (stage === null) return;
    if (owed === 'whole') {
      if (stage.shown().map === null) stage.whole(); // 見せる所の無い物（一覧など）では、いま見ている所のまま
    } else if ('look' in owed) putLook(stage, owed.look);
    else putPlace(stage, owed.place, owed.isNew);
    this.#read(stage);
  }
  /** 台が、いま見ている所を答えられるなら、もう、見せ終えている。 */
  #read(stage: WorkStage): void {
    const look = lookOf(stage);
    if (look !== null) [this.#owed, this.#seen] = [null, look];
  }
  #set(next: Picked): void {
    this.#picked = next;
    for (const heard of this.#watchers) heard();
  }
}
