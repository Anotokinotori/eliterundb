// 選んだ物の持ち方（DK-0111）。選び方は3つ。値は、使う側が持つ。

/** in：選んだ（含める）。out：除く。 */
export type Mark = 'in' | 'out';
export type Marked = { id: string; mark: Mark };

export type PickOne = {
  pick: 'one';
  value: string | null;
  /** 選んだ物を、もう1度押しても呼ぶ（入れ物を閉じられるように）。null は、席から外したとき。 */
  onChange: (id: string | null) => void;
};
export type PickMany = {
  pick: 'many';
  /** 選んだ順。 */
  value: readonly string[];
  onChange: (ids: readonly string[]) => void;
  /** 選べる数。 */
  max?: number;
};
export type Sides = { in: readonly string[]; out: readonly string[] };
export type PickSides = {
  pick: 'sides';
  value: Sides;
  onChange: (value: Sides) => void;
  /** 2つの側の名前（「入っている」「入っていない」など）。 */
  sides: { in: string; out: string };
  /** 含めるほうに、選べる数。 */
  max?: number;
};
export type Choice = PickOne | PickMany | PickSides;

const marked = (ids: readonly string[], mark: Mark): Marked[] => ids.map((id) => ({ id, mark }));
export function chosenOf(choice: Choice): Marked[] {
  if (choice.pick === 'one') return choice.value === null ? [] : marked([choice.value], 'in');
  if (choice.pick === 'many') return marked(choice.value, 'in');
  return [...marked(choice.value.in, 'in'), ...marked(choice.value.out, 'out')];
}

const without = (ids: readonly string[], id: string) => ids.filter((other) => other !== id);

/** 外す。 */
export function remove(choice: Choice, id: string) {
  if (choice.pick === 'one') choice.onChange(null);
  else if (choice.pick === 'many') choice.onChange(without(choice.value, id));
  else choice.onChange({ in: without(choice.value.in, id), out: without(choice.value.out, id) });
}

/** 押した。選んでいれば外し、別の側にあれば移す。もう選べないときは、何も替えずに false を返す。 */
export function press(choice: Choice, id: string, side: Mark): boolean {
  if (choice.pick === 'one') {
    choice.onChange(id);
    return true;
  }
  const was = chosenOf(choice).find((one) => one.id === id)?.mark;
  if (was === side) {
    remove(choice, id);
    return true;
  }
  if (side === 'in' && isFull(choice)) return false;
  if (choice.pick === 'many') choice.onChange([...choice.value, id]);
  else {
    const rest = { in: without(choice.value.in, id), out: without(choice.value.out, id) };
    choice.onChange({ ...rest, [side]: [...rest[side], id] });
  }
  return true;
}

/** 含めるほうに、もう選べないか。 */
export function isFull(choice: Choice) {
  return choice.pick !== 'one' && choice.max !== undefined && chosenOf(choice).filter((one) => one.mark === 'in').length >= choice.max;
}
