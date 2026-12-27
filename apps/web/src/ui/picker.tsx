import { type KeyboardEvent, memo, type MouseEvent, type ReactNode, type Ref, type RefObject, useDeferredValue, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Button } from './button.tsx';
import { RemoveChip } from './chip.tsx';
import { cx } from './cx.ts';
import { DRAWER_PICK } from './drawer.tsx';
import { Empty, EmptySlot } from './empty.tsx';
import { SearchField } from './field.tsx';
import { useHandOff } from './hand-off.ts';
import { CheckIcon, CloseIcon, ExcludeIcon, NoImageIcon } from './icons.tsx';
import { isComposing } from './keys.ts';
import { motionOf } from './motion.ts';
import { NameBreaks } from './name-breaks.tsx';
import { announce } from './notice-list.ts';
import { type Choice, chosenOf, isFull, type Mark, type Marked, press, remove } from './picker-choice.ts';
import { nextAt } from './picker-move.ts';
import styles from './picker.module.css';
import { Press } from './press.tsx';
import { finds, searchable } from './search-text.ts';
import { Segmented } from './segmented.tsx';
import { WORDS } from './words.ts';

export type { Sides } from './picker-choice.ts';

export type PickItem = {
  id: string;
  name: string;
  /** ほかの名前（英語など）。探すときだけに使う。 */
  also?: readonly string[];
};
export type PickGroup<T extends PickItem> = {
  /** まとまりの見出し（★5 など）。1つだけなら、要らない。 */
  name?: string;
  items: readonly T[];
};
export type PickerProps<T extends PickItem> = Choice & {
  /** 何を選ぶか（「キャラ」など）。読み上げの名前になる。 */
  label: string;
  /** 品の全部。絞ったあとの物でなく、いつも全部を渡す（隠れていても、選んでいる物を席に出すため）。 */
  groups: readonly PickGroup<T>[];
  /** 並びに無くても、選んでいることのある品を引く（旅人のように、並びには1つだけ出して、値は何通りもある物）。席に出すため。 */
  find?: (id: string) => T | undefined;
  /** 1つの品の幅。wide は、名前の長い物（武器）。grid だけ。 */
  cell?: 'wide';
  /** grid：絵が主役（既定）。rows：名前が主役。 */
  look?: 'grid' | 'rows';
  /** 品の絵。読み上げには伝わらない（隣に名前がある）。picture・detail・end は、部品の外に書いた関数を渡す（描くたびに作ると、選ぶたびに、全部の品を描き直す）。 */
  picture?: (item: T) => ReactNode;
  /** 名前の下の、補いの1行。rows だけ。 */
  detail?: (item: T) => ReactNode;
  /** 右の端（タイムなど）。rows だけ。 */
  end?: (item: T) => ReactNode;
  /** 探す欄と席を出さない（品が、ひと目で見える数のとき）。上限があれば、選んだ数だけを出す。 */
  search?: false;
  /** 席を出さず、数だけにする。選んだ物を、使う側が、すぐ上に自分で並べている画面だけ（外すのも、そこで）。 */
  seats?: false;
  /** 絞る札（Chip の並び）。効かせ方は `only` に書く。 */
  filters?: ReactNode;
  /** 絞る札に当てはまるか。何も絞っていないときは、渡さない。 */
  only?: ((item: T) => boolean) | undefined;
  /** 絞る札を、全部外す。当てはまる物が無いときの、ボタンになる。 */
  onClearOnly?: () => void;
  /** 選ぶのではなく、押すと詳細が開く一覧（pick="one"）。value は、いま開いている物。開いた入れ物（behind="swap"）の後ろで、続けて押せる。 */
  opens?: boolean;
  className?: string;
};

/** 空いた席を並べるのは、この数まで。越えるときは、数字だけで示す。 */
const SEATS = 8;
/** 開いたとき、先に出す品の数。広い画面でも、はじめに見える所が埋まる数。 */
const FIRST = 60;
/** 絞ったあとの数を、読み上げるまでの間（ミリ秒）。打っている間は、読ませない。 */
const QUIET = 800;

const names = new WeakMap<PickItem, readonly string[]>();
function namesOf(item: PickItem) {
  let found = names.get(item);
  if (!found) {
    found = [item.name, ...(item.also ?? [])].map(searchable);
    names.set(item, found);
  }
  return found;
}
const sum = (groups: readonly PickGroup<PickItem>[]) => groups.reduce((n, g) => n + g.items.length, 0);

/** 一覧から選ぶ部品の骨（DK-0120）。何を選ぶかは知らない。絵と、絞る札は、使う側が渡す。 */
export function Picker<T extends PickItem>(props: PickerProps<T>) {
  const { label, groups, find, cell, look = 'grid', picture, detail, end, search, seats, filters, only, onClearOnly, opens = false, className } = props;
  const [text, setText] = useState('');
  const [side, setSide] = useState<Mark>('in');
  /** 絞っている間の、一覧のいちばん低い高さ。一覧が短くなっても、欄が、打っている手元から動かないように。 */
  const [least, setLeast] = useState<number>();
  /** Tab で入る品。 */
  const [stop, setStop] = useState<string>();
  const field = useRef<HTMLInputElement>(null);
  const bar = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const seated = useRef<HTMLDivElement>(null);

  // 打った字は、すぐ欄に出す。一覧を描き直すのは、そのあと（遅い端末で、続けて打つのを待たせない）。見つからないと言う文も、一覧と同じ字（sought）で書く。
  const sought = useDeferredValue(text);
  const typed = searchable(sought);
  const kept = useMemo(() => narrow(groups, (item) => (!typed || finds(namesOf(item), typed)) && (!only || only(item))), [groups, typed, only]);
  const count = sum(kept);
  // 開いたときは、はじめに見える分だけを先に出す（遅い端末で、入れ物が出るのを待たせない）。残りは、すぐあとに足す。
  const ready = useDeferredValue(true, false);
  const shown = useMemo(() => (ready ? kept : head(kept, FIRST)), [kept, ready]);
  const hidden = only && count === 0 ? sum(narrow(groups, (item) => !typed || finds(namesOf(item), typed))) : 0;

  const chosen = chosenOf(props);
  const marks = new Map(chosen.map((one) => [one.id, one.mark]));
  const full = isFull(props);
  const asks = props.pick === 'one' ? undefined : props.max;
  const bare = seats === false || search === false;
  const hint = useId();
  const all = shown.flatMap((g) => g.items); // いま出ている品から。残りを足す前でも、Tab で入れる
  const first = (all.find((i) => i.id === stop) ?? all.find((i) => marks.has(i.id)) ?? all[0])?.id;

  const sides = props.pick === 'sides' ? props.sides : undefined;
  const [into, outOf] = [sides?.in, sides?.out];
  const shape = useMemo<Shape<T>>(() => ({ look, picture, detail, end, opens, says: { in: into, out: outOf } }), [look, picture, detail, end, opens, into, outOf]);

  // 絞った数は、打ち終わってから、1度だけ伝える。
  const told = useRef(`${typed}/${count}`);
  useEffect(() => {
    const now = `${typed}/${count}`;
    if (told.current === now) return;
    const wait = setTimeout(() => {
      told.current = now;
      announce(count ? count + WORDS.found : WORDS.noMatch);
    }, QUIET);
    return () => clearTimeout(wait);
  }, [typed, count]);
  // 下のほうを見ているときに打ったら、見つかった物の頭を見せる。
  useLayoutEffect(() => {
    const [at, under] = [results.current, bar.current].map((el) => el?.getBoundingClientRect());
    if (typed && at && under && at.top < under.bottom - 1) results.current?.scrollIntoView({ block: 'start' });
  }, [typed]);

  const options = () => [...(results.current?.querySelectorAll<HTMLElement>('[data-pick]') ?? [])];
  /** 探す欄から、一覧に入る。打った字が、まだ一覧に効いていなければ、効くのを待つ（古い一覧の品に入って、焦点ごと消えないように）。 */
  const waiting = useRef(false);
  const enter = () => {
    waiting.current = searchable(text) !== typed;
    const at = waiting.current ? undefined : options().find((el) => el.tabIndex === 0);
    if (at) focusOn(at);
  };
  /** 一覧の中に、焦点があったか。 */
  const inside = useRef(false);
  useLayoutEffect(() => {
    // 焦点のあった品が、使う側の都合で一覧から無くなったら、残った品に移す。
    const lost = inside.current && document.activeElement === document.body;
    if (lost || (waiting.current && searchable(text) === typed)) enter();
    if (lost && document.activeElement === document.body) results.current?.focus({ preventScroll: true });
  });
  const choose = (id: string) => {
    if (press(props, id, side)) return;
    // 席が埋まっている：席を揺らして、訳を示す。
    announce(asks + WORDS.upTo);
    const el = seated.current;
    const { move, ease } = motionOf(document.documentElement);
    el?.animate([{ translate: '0' }, { translate: '-6px' }, { translate: '5px' }, { translate: '-3px' }, { translate: '0' }], { duration: move * 1000, easing: ease });
  };
  const keyDown = (event: KeyboardEvent) => {
    if (isComposing(event) || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    const places = options();
    const at = places.findIndex((el) => el === event.target);
    const id = places[at]?.dataset['pick'];
    if (id === undefined) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (!event.repeat) choose(id);
      return;
    }
    const next = nextAt(event, at, places.map((el) => el.getBoundingClientRect()), look === 'rows');
    const to = next === undefined ? undefined : places[next];
    if (to) focusOn(to);
    else if (event.key === 'ArrowUp' && field.current) field.current.focus();
    else return; // 端では、画面を送るのに使える
    event.preventDefault();
  };

  return (
    <div className={cx(styles.picker, className)}>
      {sides ? <Segmented label={label} hideLabel value={side} onChange={setSide} options={[{ value: 'in', label: sides.in }, { value: 'out', label: sides.out }]} /> : null}
      {filters}
      {search === false && (opens || asks === undefined) ? null : (
        <div ref={bar} className={styles.bar}>
          {search === false ? null : (
            <SearchField
              ref={field}
              label={WORDS.search}
              value={text}
              onChange={(next) => {
                if (!text && next) setLeast(Math.min(results.current?.offsetHeight ?? 0, window.innerHeight * 0.6));
                if (!next) setLeast(undefined);
                setText(next);
              }}
              // 見ないまま決まらないように、Enter では、見つかった品に移るだけにする。もう1度押すと選ぶ。
              onEnter={enter}
              onKeyDown={(event) => {
                if (event.key !== 'ArrowDown' || isComposing(event)) return;
                event.preventDefault();
                enter();
              }}
              className={styles.find}
            />
          )}
          {opens ? null : bare ? <Count ref={seated} of={chosen.filter((one) => one.mark === 'in').length} max={asks} /> : <Seats ref={seated} choice={props} chosen={chosen} groups={groups} find={find} picture={look === 'grid' ? picture : undefined} />}
        </div>
      )}
      <div ref={results} tabIndex={-1} className={styles.results} style={{ minHeight: least }}>
        {count ? (
          <div
            role={opens ? 'group' : 'listbox'}
            aria-label={label}
            aria-multiselectable={props.pick === 'one' ? undefined : true}
            aria-describedby={asks === undefined ? undefined : hint}
            className={cx(styles[look], cell && styles[cell], full && side === 'in' && styles.full)}
            onKeyDown={keyDown}
            onFocus={(event) => {
              inside.current = true;
              setStop((event.target as HTMLElement).dataset['pick']);
            }}
            onBlur={() => {
              inside.current = false;
            }}
            onClick={(event: MouseEvent) => {
              const id = (event.target as Element).closest<HTMLElement>('[data-pick]')?.dataset['pick'];
              if (id !== undefined) choose(id);
            }}
          >
            {shown.map((group, i) => (
              <Group key={group.name ?? i} name={group.name} of={kept[i]?.items.length ?? 0}>
                {group.items.map((item) => (
                  <Option key={item.id} item={item} shape={shape} mark={marks.get(item.id)} tab={item.id === first} />
                ))}
              </Group>
            ))}
          </div>
        ) : (
          <Empty
            action={
              hidden && onClearOnly ? (
                <Button
                  size="s"
                  onClick={() => {
                    onClearOnly();
                    results.current?.focus({ preventScroll: true });
                  }}
                >
                  {WORDS.clearFilters}（{hidden + WORDS.found}）
                </Button>
              ) : null
            }
          >
            {sought && !hidden ? `「${sought}」${WORDS.notFound}` : WORDS.noMatch}
          </Empty>
        )}
        {asks === undefined ? null : (
          <span id={hint} hidden>
            {asks + WORDS.upTo}
          </span>
        )}
      </div>
    </div>
  );
}

function narrow<T extends PickItem>(groups: readonly PickGroup<T>[], keep: (item: T) => boolean) {
  return groups.map((g) => ({ ...g, items: g.items.filter(keep) })).filter((g) => g.items.length > 0);
}

function head<T extends PickItem>(groups: readonly PickGroup<T>[], most: number) {
  let room = most;
  return groups
    .map((g) => {
      const items = g.items.slice(0, room);
      room -= items.length;
      return { ...g, items };
    })
    .filter((g) => g.items.length > 0);
}

/** 焦点を移し、留まっている欄に隠れない所まで送る（focus の送り方は、上下の余りを見ないブラウザがある）。 */
function focusOn(el: HTMLElement) {
  el.focus({ preventScroll: true });
  el.scrollIntoView({ block: 'nearest' });
}

function Group({ name, of, children }: { name: string | undefined; of: number; children: ReactNode }) {
  const id = useId();
  if (name === undefined) return <div className={styles.items}>{children}</div>;
  return (
    <div role="group" aria-labelledby={id} className={styles.group}>
      <div id={id} role="presentation" className={styles.heading}>
        {name}
        <span className="voice-figure" aria-hidden="true">
          {of}
        </span>
      </div>
      <div className={styles.items}>{children}</div>
    </div>
  );
}

type Shape<T> = {
  look: 'grid' | 'rows';
  picture: ((item: T) => ReactNode) | undefined;
  detail: ((item: T) => ReactNode) | undefined;
  end: ((item: T) => ReactNode) | undefined;
  opens: boolean;
  /** 3つの状態のとき、読み上げに添える言葉。 */
  says: { in: string | undefined; out: string | undefined };
};
type OptionProps<T> = { item: T; shape: Shape<T>; mark: Mark | undefined; tab: boolean };

/** 1つの品。印と、Tab の番が替わったものだけを、描き直す。 */
const Option = memo(function Option<T extends PickItem>({ item, shape, mark, tab }: OptionProps<T>) {
  const { look, picture, detail, end, opens, says } = shape;
  const state = opens ? ({ role: 'button', 'aria-haspopup': 'dialog', 'aria-current': mark ? 'true' : undefined, ...DRAWER_PICK } as const) : ({ role: 'option', 'aria-selected': mark !== undefined } as const);
  const said = mark && says[mark];
  const rows = look === 'rows';
  const sign = <span className={styles.mark}>{mark === 'in' ? <CheckIcon size="s" /> : mark === 'out' ? <ExcludeIcon size="s" /> : null}</span>;
  return (
    <div {...state} data-pick={item.id} tabIndex={tab ? 0 : -1} className={cx(styles.option, mark && styles[mark])}>
      {picture ? (
        <span className={styles.face} aria-hidden="true">
          {picture(item)}
          {rows ? null : sign}
        </span>
      ) : null}
      <span className={styles.name}>
        <NameBreaks>{item.name}</NameBreaks>
        {said ? <span className="sr-only">、{said}</span> : null}
        {rows && detail ? <span className={styles.detail}>{detail(item)}</span> : null}
      </span>
      {rows && end ? <span>{end(item)}</span> : null}
      {rows ? sign : null}
    </div>
  );
}) as <T extends PickItem>(props: OptionProps<T>) => ReactNode;

/** いくつ選んだか（3/4）。上限が無ければ、出さない。読み上げには、選べる数を一覧が、選んだ数を席が伝える。 */
function Count({ ref, of, max }: { ref?: Ref<HTMLDivElement>; of: number; max: number | undefined }) {
  return max === undefined ? null : (
    <div ref={ref} className={cx('voice-figure', styles.count, of >= max && styles.done)} aria-hidden="true">
      {of}/{max}
    </div>
  );
}

type SeatsProps<T extends PickItem> = {
  ref: RefObject<HTMLDivElement | null>;
  choice: Choice;
  chosen: readonly Marked[];
  groups: readonly PickGroup<T>[];
  find: ((id: string) => T | undefined) | undefined;
  picture: ((item: T) => ReactNode) | undefined;
};

/** 選んだ物の席。一覧のどこにあっても、絞って隠れていても、ここに見えていて、押すと外れる。空いた席の数が、あと選べる数。 */
function Seats<T extends PickItem>({ ref, choice, chosen, groups, find, picture }: SeatsProps<T>) {
  const items = useMemo(() => new Map(groups.flatMap((g) => g.items.map((item) => [item.id, item]))), [groups]);
  const max = choice.pick === 'one' ? 1 : choice.max;
  const ins = chosen.filter((one) => one.mark === 'in');
  const outs = chosen.filter((one) => one.mark === 'out');
  // 横に送るほど並んだら、いま入った席を見せる。
  const was = useRef(chosen);
  useLayoutEffect(() => {
    const added = chosen.find((one) => !was.current.some((old) => old.id === one.id));
    was.current = chosen;
    const row = ref.current;
    const at = added && row?.querySelector<HTMLElement>(`[data-seat="${CSS.escape(added.id)}"]`);
    if (row && at) row.scrollLeft = Math.min(Math.max(row.scrollLeft, at.offsetLeft + at.offsetWidth - row.clientWidth), at.offsetLeft);
  }, [chosen, ref]);
  const empty = max !== undefined && max <= SEATS ? Math.max(0, max - ins.length) : ins.length ? 0 : 1;
  // 選ぶたびに幅が変わる並びは、はじめから欄の下の段に置く（途中で段が折れて、下の一覧が動かないように）。
  const steady = picture !== undefined && choice.pick !== 'sides' && max !== undefined && max <= SEATS;
  const seat = ({ id, mark }: Marked) => {
    // 一覧から消えた品（取り下げられた物など）も、数には入っているので、席に出して、外せるようにする。使う側の値は、勝手に替えない。
    const item = items.get(id) ?? find?.(id);
    const called = item?.name ?? WORDS.unlisted;
    const name = mark === 'out' && choice.pick === 'sides' ? `${called}（${choice.sides.out}）` : called;
    return picture ? (
      <Seat key={id} data-seat={id} name={name} mark={mark} onRemove={() => remove(choice, id)}>
        {item ? (
          picture(item)
        ) : (
          <span className={styles.unlisted}>
            <NoImageIcon size="s" />
          </span>
        )}
      </Seat>
    ) : (
      <RemoveChip key={id} data-seat={id} onRemove={() => remove(choice, id)}>
        {name}
      </RemoveChip>
    );
  };
  return (
    <div ref={ref} role="group" aria-label={WORDS.chosen} tabIndex={-1} className={cx(styles.seats, !picture && styles.chips, !steady && styles.below)}>
      {ins.map(seat)}
      {Array.from({ length: empty }, (_, i) => (
        <EmptySlot key={i} className={styles.seat} />
      ))}
      <Count of={ins.length} max={choice.pick === 'one' ? undefined : max} />
      {outs.map(seat)}
    </div>
  );
}

function Seat({ name, mark, onRemove, children, ...rest }: { name: string; mark: Mark; onRemove: () => void; children: ReactNode; 'data-seat': string }) {
  const self = useRef<HTMLButtonElement>(null);
  useHandOff(self, '[role=group]');
  return (
    <Press {...rest} ref={self} aria-label={name + WORDS.remove} className={cx(styles.seat, styles[mark])} onClick={onRemove}>
      <span className={styles.face} aria-hidden="true">
        {children}
        <span className={styles.mark}>
          <CloseIcon size="s" />
        </span>
      </span>
    </Press>
  );
}
