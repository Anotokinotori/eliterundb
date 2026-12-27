import type { WeaponKey, WeaponType } from '@eliterundb/domain';
import { useMemo, useState } from 'react';
import { Chip, ChipGroup } from '../ui/chip.tsx';
import { cx } from '../ui/cx.ts';
import { OpenBelowIcon } from '../ui/icons.tsx';
import type { Choice } from '../ui/picker-choice.ts';
import { Picker } from '../ui/picker.tsx';
import { Popover } from '../ui/popover.tsx';
import { Press } from '../ui/press.tsx';
import { useGame } from './context.tsx';
import { SAYS, WEAPON_TYPE_NAMES, WEAPON_TYPES } from './labels.ts';
import { weaponName } from './names.ts';
import { type Arm, armsOf } from './people.ts';
import { WeaponPicture } from './pictures.tsx';
import styles from './weapon-picker.module.css';

type Keys = readonly WeaponKey[];
type Sides = { in: Keys; out: Keys };
/** 選び方。Picker と同じ3つを、武器の名前（鍵）で受け渡す。 */
export type WeaponChoice =
  | { pick: 'one'; value: WeaponKey | null; onChange: (key: WeaponKey | null) => void }
  | { pick: 'many'; value: Keys; onChange: (keys: Keys) => void; max?: number }
  | { pick: 'sides'; value: Sides; onChange: (value: Sides) => void; sides: { in: string; out: string }; max?: number };

type Limits = {
  /** この種類だけ（持つキャラが、決まっているとき）。種類で絞る札は、出ない。 */
  type?: WeaponType | null | undefined;
  /** 候補を、この武器だけにする（公開記録に出てくる武器だけ、など）。 */
  among?: ReadonlySet<WeaponKey>;
};
export type WeaponPickerProps = WeaponChoice & Limits & { label?: string; opens?: boolean; seats?: false; className?: string };

const picture = (arm: Arm) => <WeaponPicture of={arm.id} />;

/** 武器を選ぶ（DK-0131）。絵が主役の格子。★ごとのまとまり。 */
export function WeaponPicker(props: WeaponPickerProps) {
  const { label = SAYS.weapon, type = null, among, opens, seats, className } = props;
  const { catalog } = useGame();
  const [types, setTypes] = useState<readonly WeaponType[]>([]);
  const groups = useMemo(
    () =>
      armsOf(catalog)
        .map((group) => ({ ...group, items: group.items.filter((arm) => (type === null || arm.type === type) && (!among || among.has(arm.id))) }))
        .filter((group) => group.items.length > 0),
    [catalog, type, among],
  );
  // 今の候補に無くても（種類の違うキャラに替えた、など）、選んである武器は、席に出して、外せるように。
  const find = useMemo(() => {
    const all = new Map(armsOf(catalog).flatMap((group) => group.items.map((arm) => [arm.id as string, arm])));
    return (id: string) => all.get(id);
  }, [catalog]);
  const only = useMemo(() => (type === null && types.length ? (arm: Arm) => types.includes(arm.type) : undefined), [type, types]);
  return (
    <Picker
      {...(props as Choice)}
      label={label}
      groups={groups}
      find={find}
      cell="wide"
      picture={picture}
      only={only}
      onClearOnly={() => setTypes([])}
      opens={opens}
      seats={seats}
      className={className}
      filters={
        type === null ? (
          <ChipGroup label={SAYS.byType}>
            {WEAPON_TYPES.map((one) => (
              <Chip key={one} checked={types.includes(one)} onChange={(on) => setTypes((all) => (on ? [...all, one] : all.filter((other) => other !== one)))}>
                {WEAPON_TYPE_NAMES[one]}
              </Chip>
            ))}
          </ChipGroup>
        ) : undefined
      }
    />
  );
}

export type WeaponSelectProps = Limits & {
  /** 欄の名前（「Furina の武器」など）。見せずに、読み上げに伝える。 */
  label: string;
  value: WeaponKey | null;
  onChange: (key: WeaponKey | null) => void;
  /** 選んでいないときの文。 */
  none?: string;
  className?: string;
};

/** 1本を選ぶ欄。押すと、武器を選ぶ一覧が開き、選ぶと閉じる。 */
export function WeaponSelect({ label, value, onChange, none = SAYS.chooseWeapon, type, among, className }: WeaponSelectProps) {
  const { catalog } = useGame();
  const [open, setOpen] = useState(false);
  return (
    <Popover
      wide
      title={label}
      hideTitle
      open={open}
      onOpenChange={setOpen}
      trigger={
        <Press className={cx(styles.select, className)}>
          <span className="sr-only">{label}：</span>
          {value ? <WeaponPicture of={value} size={32} className={styles.held} /> : null}
          <span className={styles.name}>{value ? weaponName(catalog, value) : none}</span>
          <OpenBelowIcon size="s" />
        </Press>
      }
    >
      <WeaponPicker
        pick="one"
        label={label}
        type={type}
        {...(among ? { among } : {})}
        value={value}
        onChange={(key) => {
          onChange(key);
          if (key) setOpen(false);
        }}
      />
    </Popover>
  );
}
