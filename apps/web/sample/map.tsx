// 地図の見本（DK-0174）：/sample/?map
//
// 絵は、その場で作った模様（段と、マスの番号が読める）。ゲームの絵は使わない。大きさの違う7つの地図と、階がある。
// - `?map=real`：手元の、本物の置き場所（apps/mapdata。http://localhost:8282）から引く。
// - `&marks`：本物の印の層（map-marks.tsx。敵の印 5,000・ワープ 822・採用率。`&only=waypoint,uses` で、はじめに出すものを選ぶ）。`&glass`：大きなすりガラスの板を重ねる。`&page`：ページの一部として置く。
// - `&route`：ルートの線と地点（map-route.tsx。`&range=0-1`：選んだ区間・`&mode=edit`：直す・`&other`：くらべる線）。`&pictures`：ルートの絵を、1枚ずつ、並べる。
// - `&slow=ミリ秒`：絵を遅らせる。`&at=地図の番号`：はじめの地図。`&waits`：言われるまで、何も出さない。
// 動きと重さを見る道具（scripts/look-map.mjs）は、`window.sampleMap` から触る。
import { mapGridOf, type MapEntry, type MapFloors, MAP_CELL, MAP_COLOR_CELLS, MAP_TILE_SIDE } from '@eliterundb/domain';
import { Suspense, use, useEffect, useState } from 'react';
import { MapFloors as FloorSwitch, type MapLayer, MapMarks, MapPin, type MapPress, MapRoute, MapSelect, MapStage, MapView, MapZoom, RoutePictures, useCover } from '../src/map/index.ts';
import type { MarkSource } from '../src/map/map-marks.ts';
import type { MapSource } from '../src/map/stage.ts';
import type { MapGot, MapsShown } from '../src/sync/maps.ts';
import { Board } from '../src/ui/board.tsx';
import { Button } from '../src/ui/button.tsx';
import { enemiesOf, iconOf, MarkPanel, warpsOf } from './map-marks.tsx';
import { RoutePanel, RoutePicturesPage } from './map-route.tsx';
import { useSettledFonts } from './part.tsx';

const HASH = '0123456789abcdef';
const COLORS = ['#1c2b33', '#24424a']; /* 規格外：1色のマスの、見本の色 */
const SIZES = [[16384, 14336], [4096, 4096], [6144, 3072], [2048, 6144], [3000, 2000], [1024, 1024], [600, 400]] as const;

/** `version`：印のデータの版。道に入る。 */
function mapOf([width, height]: readonly [number, number], at: number, version: number): MapEntry {
  const zooms = [width > 5000 ? -4 : -2, at === 0 ? 1 : 0] as const;
  const size = [width, height] as const;
  const cells = Array.from({ length: zooms[1] - zooms[0] + 1 }, (_, i) => {
    const [columns, rows] = mapGridOf({ size: [...size], zooms: [...zooms] }, zooms[0] + i) ?? [0, 0];
    // まわりの2マス分（段 0 で数えて）は、1色の海。角は、何も無い。
    const edge = (n: number, count: number): boolean => Math.min(n, count - 1 - n) < Math.floor(2 ** (i + zooms[0]) * 2);
    return Array.from({ length: columns * rows }, (_cell, n) => {
      const [x, y] = [edge(n % columns, columns), edge(Math.floor(n / columns), rows)];
      return x && y ? MAP_CELL.nothing : x || y ? MAP_COLOR_CELLS.charAt(at % 2) : MAP_CELL.picture;
    }).join('');
  });
  const file = `${at + 1}-${HASH}`;
  const marks = `${at + 1}-${version}${HASH.slice(1)}.json`;
  return { id: String(at + 1), name: `見本の地図${at + 1}`, tiles: { set: file, origin: [width / 2, height / 4], size, zooms, colors: COLORS, cells }, floors: `/floors/${file}.json`, warps: `/warps/${marks}`, enemies: at === 0 ? `/enemies/${marks}` : null } as unknown as MapEntry;
}
/** 階のある場所。1つめは、絵の無い階を含み、`version` が上がると、階が増える。2つめは、名前が無い。あとの2つは、階が多いか、名前が長い。 */
const floorsOf = (version: number) =>
  ({
    groups: [
      { id: '1', floors: ['B1', 'B2', 'B3', 'B4'].slice(0, 2 + version).map((short, i) => ({ id: `1${i}`, name: `試験の遺跡_${short}`, short, picture: i > 1 ? null : `/pictures/${i}-${HASH}.webp`, box: i > 1 ? null : [-300, 100, 100 + i * 50, 400] })) },
      { id: '2', floors: [{ id: '20', name: '', short: '', picture: null, box: [900, 900, 1100, 1100] }] },
      { id: '3', floors: Array.from({ length: 12 }, (_, i) => ({ id: `3${i}`, name: `試験の塔_${12 - i}F`, short: `${12 - i}F`, picture: null, box: [3000, 3000, 3600, 3400] })) },
      { id: '4', floors: Array.from({ length: 6 }, (_, i) => ({ id: `4${i}`, name: `短い名前の無い、試験の洞窟の${i + 1}つめの階`, short: '', picture: null, box: [3000, 5000, 3600, 5400] })) },
    ],
  }) as unknown as MapFloors;

/** 段と番号の読める、模様の絵。 */
async function drawing(path: string): Promise<Blob> {
  const canvas = document.createElement('canvas');
  const [level = '', cell = ''] = path.split('/').slice(-2);
  const isTile = path.startsWith('/tiles/');
  [canvas.width, canvas.height] = isTile ? [MAP_TILE_SIDE, MAP_TILE_SIDE] : [1200, 900];
  const pen = canvas.getContext('2d') as CanvasRenderingContext2D;
  const blob = (): Promise<Blob> => new Promise((done, fail) => canvas.toBlob((made) => (made === null ? fail(new Error('絵を作れない')) : done(made)), 'image/png'));
  const icon = iconOf(path);
  if (icon !== null) {
    icon(pen);
    return blob();
  }
  const [x = 0, y = 0] = cell.split(/[_.]/).map(Number);
  pen.fillStyle = isTile ? `hsl(${190 + Number(level) * 25} 30% ${(x + y) % 2 ? 34 : 40}%)` : 'hsl(30 45% 55%)'; /* 規格外：見本の絵 */
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.fillStyle = 'white'; /* 規格外：見本の絵 */
  pen.font = '28px sans-serif';
  pen.fillText(isTile ? `${level} / ${x}, ${y}` : `階の絵 ${cell.slice(0, 1)}`, 20, 48);
  return blob();
}

/** にせの、地図のデータ。止まる・届かない・遅い・欠けるを、外から替える。 */
export class SampleMaps implements MapSource, MarkSource {
  state: MapsShown['state'] = 'ready';
  slow: number;
  /** 取れないものか。`nth`：その道を頼んだのが、何度めか（1から）。 */
  loses: (path: string, nth: number) => boolean = () => false;
  /** 答えを、いつまで握っておくか（省けば、`slow` のとおり）。 */
  waits: (path: string, nth: number) => Promise<unknown> | null = () => null;
  readonly asked: string[] = [];
  /** まだ答えていない絵の数。 */
  flying = 0;
  cancelled = 0;
  #version = 1;
  #maps = SIZES.map((size, at) => mapOf(size, at, this.#version));
  #shown: MapsShown = { state: 'ready', maps: this.#maps };
  readonly #heard = new Set<() => void>();
  constructor(slow: number) {
    this.slow = slow;
  }
  readonly open = (): Promise<void> => new Promise((done) => setTimeout(done, 200));
  readonly shown = (): MapsShown => {
    if (this.#shown.state !== this.state) this.#shown = this.state === 'ready' ? { state: 'ready', maps: this.#maps } : { state: this.state };
    return this.#shown;
  };
  readonly subscribe = (heard: () => void): (() => void) => {
    this.#heard.add(heard);
    return () => void this.#heard.delete(heard);
  };
  tell(state = this.state): void {
    this.state = state;
    for (const heard of this.#heard) heard();
  }
  /** 新しい版の一覧が届いた。 */
  renew(): void {
    this.#version++;
    this.#maps = SIZES.map((size, at) => mapOf(size, at, this.#version));
    this.#shown = { state: 'ready', maps: this.#maps };
    this.tell();
  }
  readonly floors = async (map: MapEntry): Promise<MapGot<MapFloors>> => {
    await this.waits(map.floors, 1);
    return this.loses(map.floors, 1) ? { type: 'offline' } : { type: 'ok', value: map.id === '1' ? floorsOf(this.#version) : { groups: [] } };
  };
  readonly warps = (map: MapEntry) => this.#data(map.warps, () => warpsOf(map.id));
  readonly enemies = (map: MapEntry) => this.#data(map.enemies ?? '', () => enemiesOf(this.#version));
  /** 1つ頼む。やめたら、すぐ終わる（本物の要求と、同じ）。返すもの：取れなかったか。 */
  async #ask(path: string, signal?: AbortSignal): Promise<boolean> {
    this.asked.push(path);
    const nth = this.asked.filter((one) => one === path).length;
    const over = new Promise((done) => signal?.addEventListener('abort', done));
    if (this.slow > 0) await Promise.race([new Promise((done) => setTimeout(done, this.slow)), over]);
    await Promise.race([this.waits(path, nth), over]);
    return this.loses(path, nth);
  }
  async #data<T>(path: string, make: () => T): Promise<MapGot<T>> {
    const isLost = await this.#ask(path);
    if (this.state !== 'ready') return { type: 'stopped' };
    return isLost ? { type: 'offline' } : { type: 'ok', value: make() };
  }
  readonly picture = async (path: string, signal?: AbortSignal): Promise<MapGot<Blob>> => {
    this.flying++;
    try {
      return await this.#drawn(path, signal);
    } finally {
      this.flying--;
    }
  };
  async #drawn(path: string, signal?: AbortSignal): Promise<MapGot<Blob>> {
    const isLost = await this.#ask(path, signal);
    if (signal?.aborted === true) this.cancelled++;
    if (signal?.aborted === true) return { type: 'cancelled' };
    if (this.state !== 'ready') return { type: 'stopped' };
    return isLost ? { type: 'offline' } : { type: 'ok', value: await drawing(path) };
  }
}

/** 作り物の層：印（`count` 個）と、線。層の口の確かめに使う。 */
function dots(count: number, [left, top, right, bottom]: readonly [number, number, number, number]): MapLayer {
  const spots = Array.from({ length: count }, (_, i) => ({ x: left + ((i * 0.618034) % 1) * (right - left), y: top + ((i * 0.754878) % 1) * (bottom - top) }));
  const dot = document.createElement('canvas');
  dot.width = dot.height = 48;
  const ink = dot.getContext('2d') as CanvasRenderingContext2D;
  ink.fillStyle = 'white'; /* 規格外：見本の印 */
  ink.arc(24, 24, 22, 0, 7);
  ink.fill();
  ink.fillStyle = 'crimson'; /* 規格外：見本の印 */
  ink.beginPath();
  ink.arc(24, 24, 16, 0, 7);
  ink.fill();
  return {
    order: 1,
    draw: (pen, { place, size }) => {
      pen.lineWidth = 3;
      pen.strokeStyle = 'white'; /* 規格外：見本の線 */
      pen.beginPath();
      for (const spot of spots.slice(0, 60)) pen.lineTo(place(spot).x, place(spot).y);
      pen.stroke();
      for (const spot of spots) {
        const { x, y } = place(spot);
        if (x > -12 && y > -12 && x < size.width + 12 && y < size.height + 12) pen.drawImage(dot, x - 12, y - 12, 24, 24);
      }
    },
    at: (point, { place }) => {
      const found = spots.findLastIndex((spot) => Math.hypot(place(spot).x - point.x, place(spot).y - point.y) <= 12);
      return found < 0 ? null : found;
    },
  };
}

const QUERY = new URLSearchParams(location.search);
/** 本物の置き場所を引く口。値を確かめる部品（zod）が付いてくるので、使うときだけ読む。 */
async function realMaps(): Promise<MapSource & MarkSource> {
  const { Maps } = await import('../src/sync/maps.ts');
  const after = (ms: number, act: () => void) => {
    const id = setTimeout(act, ms);
    return () => clearTimeout(id);
  };
  return new Maps({ materials: { on: () => true, subscribe: () => () => undefined }, clock: { now: () => Date.now(), after }, memory: sessionStorage, origin: 'http://localhost:8282' });
}
let source: Promise<MapSource & MarkSource> | null = null;
const sourceOf = (): Promise<MapSource & MarkSource> => (source ??= QUERY.get('map') === 'real' ? realMaps() : Promise.resolve(new SampleMaps(Number(QUERY.get('slow') ?? 0))));

function marksOn(stage: MapStage, maps: MarkSource): MapMarks {
  const only = QUERY.get('only')?.split(',');
  const isOn = (what: string): boolean => only === undefined || only.includes(what);
  return new MapMarks(stage, maps, { waypoint: isOn('waypoint'), statue: isOn('statue'), domain: isOn('domain'), enemies: isOn('enemies'), places: isOn('places'), uses: isOn('uses') });
}

export const MapPage = () => (
  <Suspense>{QUERY.has('pictures') ? <Pictures /> : <Page />}</Suspense>
);

function Pictures() {
  useSettledFonts();
  const maps = use(sourceOf());
  const [pictures] = useState(() => new RoutePictures(maps));
  const [isShown, setShown] = useState(true);
  useEffect(() => void Object.assign(window, { sampleMap: { maps, pictures, show: setShown } }), [maps, pictures]);
  return isShown ? <RoutePicturesPage pictures={pictures} /> : <p>絵を外した</p>;
}

function Page() {
  useSettledFonts();
  const maps = use(sourceOf());
  const [stage] = useState(() => new MapStage(maps, { ...(QUERY.has('at') && { map: QUERY.get('at') ?? '' }), waits: QUERY.has('waits') }));
  const [marks] = useState(() => (QUERY.has('marks') ? marksOn(stage, maps) : null));
  const [route] = useState(() => (QUERY.has('route') ? new MapRoute(stage, maps) : null));
  const [isOpen, setOpen] = useState(QUERY.has('glass'));
  const [isShown, setShown] = useState(true);
  const [hasRoute, setRoute] = useState(true);
  const [press, setPress] = useState<MapPress | null>(null);
  const [turns, setTurns] = useState(0);
  const cover = useCover(stage, 'left');
  useEffect(() => stage.onPress(setPress), [stage]);
  useEffect(() => (QUERY.has('marks') || QUERY.has('route') ? undefined : stage.add(dots(12, [-400, -200, 800, 700]))), [stage]);
  useEffect(() => void Object.assign(window, { sampleMap: { stage, maps, marks, route, again: () => setTurns((n) => n + 1), show: setShown, showRoute: setRoute } }), [stage, maps, marks, route]);
  const map = (
    <MapView stage={stage} inPage={QUERY.has('page')}>
      {route === null ? (
        <MapPin stage={stage} x={0} y={0}>
          <Button size="s" data-testid="pin" className="bg-sheet">
            原点 {turns || null}
          </Button>
        </MapPin>
      ) : null}
      {isOpen ? (
        <div ref={cover} data-testid="board" className="absolute inset-y-3 left-3 w-3/5 md:w-85">
          <Board label="見本の板" className="flex h-full flex-col gap-3 overflow-y-auto p-5">
            <p data-testid="press">{press === null ? 'まだ押していない' : press.hit === null ? `地面 ${Math.round(press.spot.x)}, ${Math.round(press.spot.y)}` : `印 ${String(press.hit.what)}`}</p>
            <div className="h-400 shrink-0" />
          </Board>
        </div>
      ) : null}
      {marks === null ? null : <MarkPanel stage={stage} maps={maps} marks={marks} />}
      {route === null || !hasRoute ? null : <RoutePanel stage={stage} route={route} />}
      <div className="absolute right-0 top-0 flex max-w-full flex-col items-end gap-3 p-3">
        <MapSelect stage={stage} />
        <MapZoom stage={stage} />
        <FloorSwitch stage={stage} />
      </div>
      <Button size="s" data-testid="toggle" className="absolute bottom-3 right-3 bg-sheet" onClick={() => setOpen(!isOpen)}>
        板
      </Button>
    </MapView>
  );
  if (!isShown) return <p>地図を外した</p>;
  if (!QUERY.has('page')) return <div className="h-dvh">{map}</div>;
  return (
    <main className="wrap-page flex flex-col gap-6 py-6">
      <div className="h-100" />
      <div data-testid="box" className="h-120">
        {map}
      </div>
      <div className="h-400" />
    </main>
  );
}
