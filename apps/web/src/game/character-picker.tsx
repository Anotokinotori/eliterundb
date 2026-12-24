import type { CharacterKey, Element } from '@eliterundb/domain';
import { useMemo, useState } from 'react';
import { Chip, ChipGroup } from '../ui/chip.tsx';
import { Picker } from '../ui/picker.tsx';
import type { Choice } from '../ui/picker-choice.ts';
import styles from './character-picker.module.css';
import { useGame } from './context.tsx';
import { ELEMENT_NAMES, ELEMENTS, SAYS } from './labels.ts';
import { personOf } from './names.ts';
import { addPerson, peopleOf, type Person } from './people.ts';
import { CharacterFace } from './pictures.tsx';
import { elementHue, hue } from './tone.ts';

type Keys = readonly CharacterKey[];
type Sides = { in: Keys; out: Keys };
/** 選び方。Picker と同じ3つを、キャラの名前（鍵）で受け渡す。含める・除くのは、探す条件なので、いつも、元素で分けない（whole）。 */
export type CharacterChoice =
  | { pick: 'one'; value: CharacterKey | null; onChange: (key: CharacterKey | null) => void }
  | { pick: 'many'; value: Keys; onChange: (keys: Keys) => void; max?: number }
  | { pick: 'sides'; whole: true; value: Sides; onChange: (value: Sides) => void; sides: { in: string; out: string }; max?: number };

export type CharacterPickerProps = CharacterChoice & {
  label?: string;
  /** 持っているキャラ。渡すと、「持っているキャラから」の札が出る。旅人は、持っている元素の名前（鍵）のまま渡す。 */
  owned?: ReadonlySet<CharacterKey> | undefined;
  /** 「持っているキャラから」を、使う側で持つとき。 */
  onlyOwned?: boolean;
  onOnlyOwned?: (on: boolean) => void;
  /** 候補を、この人たちだけにする。 */
  among?: ReadonlySet<CharacterKey>;
  /** 旅人とドールを、元素で分けない（探す条件など）。返す名前は枝番の無いもので、その人の、どの元素でも、を指す。 */
  whole?: boolean;
  /** 押すと、詳細が開く一覧（pick="one"）。 */
  opens?: boolean;
  /** 選んだ物を、使う側が、すぐ上に並べている。 */
  seats?: false;
  className?: string;
};

const face = (person: Person) => <CharacterFace of={person.id} />;

/** 渡された選び方を、Picker の形にする。1人は、1つだけ（元素の違う旅人を選んだら、入れ替える）。 */
function choiceOf(props: CharacterChoice): Choice {
  // Picker が返すのは、渡した品の id だけ。
  const as = (ids: readonly string[]) => ids as Keys;
  const settle = (was: Keys, now: Keys) => {
    const added = now.find((key) => !was.includes(key));
    return added ? addPerson(now.filter((key) => key !== added), added) : now;
  };
  if (props.pick === 'one') return { pick: 'one', value: props.value, onChange: (id) => props.onChange(id as CharacterKey | null) };
  if (props.pick === 'many') return { pick: 'many', value: props.value, onChange: (ids) => props.onChange(settle(props.value, as(ids))), ...(props.max === undefined ? {} : { max: props.max }) };
  return { pick: 'sides', value: props.value, onChange: (value) => props.onChange({ in: as(value.in), out: as(value.out) }), sides: props.sides, ...(props.max === undefined ? {} : { max: props.max }) };
}

/** キャラを選ぶ（DK-0128）。顔が主役の格子。元素・持っているか・名前で絞る。 */
export function CharacterPicker(props: CharacterPickerProps) {
  const { label = SAYS.character, owned, among, whole = false, opens, seats, className } = props;
  const { catalog } = useGame();
  const [elements, setElements] = useState<readonly Element[]>([]);
  const [own, setOwn] = useState(false);
  const mine = Boolean(owned) && (props.onlyOwned ?? own);
  const setMine = (on: boolean) => {
    setOwn(on);
    props.onOnlyOwned?.(on);
  };

  const people = peopleOf(catalog);
  const { value } = props;
  /** 選んである人。何も絞っていないとき、元素の決まった旅人は、その元素のまま並べる。 */
  const chosen = useMemo<Keys>(() => (value === null ? [] : typeof value === 'string' ? [value] : 'in' in value ? value.in : value), [value]);
  const items = useMemo(() => {
    const [element] = elements.length === 1 ? elements : [];
    const limits = [mine ? owned : undefined, among].filter((set) => set !== undefined);
    const allowed = (key: CharacterKey) => limits.every((set) => set.has(key));
    return people.persons.flatMap((person): Person[] => {
      if (whole) return limits.every((set) => [...set].some((key) => personOf(key) === person)) ? [people.item(person)] : [];
      // 絞った中に、元素の決まった旅人がいれば、いる分だけを、そのまま出す。
      if (limits.length) {
        const [first] = limits;
        return [...(first ?? [])].filter((key) => personOf(key) === person && allowed(key)).map((key) => people.item(key));
      }
      const here = (element && people.as(person, element)) ?? chosen.find((key) => personOf(key) === person) ?? person;
      return [people.item(here)];
    });
  }, [people, elements, chosen, owned, mine, among, whole]);
  const groups = useMemo(() => [{ items }], [items]);
  const only = useMemo(() => {
    if (!elements.length) return undefined;
    if (whole) return (person: Person) => elements.some((element) => person.element === element || people.as(person.id, element));
    // 元素を2つ以上で絞ると、旅人は、そのどれにもなれる。選んである旅人は、別の元素でも、外せるように残す。
    const open = (person: Person) => elements.length > 1 && (person.element === null || chosen.includes(person.id));
    return (person: Person) => elements.some((element) => person.element === element || (open(person) && people.as(personOf(person.id), element)));
  }, [elements, whole, people, chosen]);

  return (
    <Picker
      {...choiceOf(props)}
      label={label}
      groups={groups}
      find={people.item as (id: string) => Person}
      picture={face}
      only={only}
      onClearOnly={() => setElements([])}
      opens={opens}
      seats={seats}
      className={className}
      filters={
        <div className={styles.filters}>
          <ChipGroup label={SAYS.byElement} className={styles.elements}>
            {ELEMENTS.map((element) => (
              <span key={element} className={styles.element} style={hue(elementHue(element))}>
                <Chip checked={elements.includes(element)} onChange={(on) => setElements((all) => (on ? [...all, element] : all.filter((one) => one !== element)))}>
                  {ELEMENT_NAMES[element]}
                </Chip>
              </span>
            ))}
          </ChipGroup>
          {owned ? (
            <Chip checked={mine} onChange={setMine}>
              {SAYS.owned}
            </Chip>
          ) : null}
        </div>
      }
    />
  );
}
