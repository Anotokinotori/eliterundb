import { BUILD_LIMITS, type CharacterBuild, type RecordMode } from '@eliterundb/domain';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Button } from '../ui/button.tsx';
import { cx } from '../ui/cx.ts';
import { EmptySlot } from '../ui/empty.tsx';
import { SelectField } from '../ui/field.tsx';
import { useHandOff } from '../ui/hand-off.ts';
import { IconButton } from '../ui/icon-button.tsx';
import { AddIcon, CloseIcon } from '../ui/icons.tsx';
import { CharacterPicker } from './character-picker.tsx';
import { useGame } from './context.tsx';
import { ELEMENT_NAMES, ELEMENTS, refinementMark, SAYS } from './labels.ts';
import { fullName, personOf, shortName } from './names.ts';
import { hasBranches, peopleOf } from './people.ts';
import { CharacterFace } from './pictures.tsx';
import { again, autoOwned, canFill, type Members, type OwnedBuilds, ownedOf, picked, withCharacter, withConstellation, without, withOwned, withRefinement, withWeapon } from './team.ts';
import styles from './team-picker.module.css';
import { WeaponSelect } from './weapon-picker.tsx';

export type TeamPickerProps = {
  /** 編成（0人から4人）。分からない値は null のまま。 */
  value: Members;
  onChange: (team: Members) => void;
  /** solo なら、4人とも本人のキャラなので、選んだときと、旅人の元素を決めたときに、持っている状態を入れる。残した席は、solo では空き、ほかでは「分からない」。 */
  mode: RecordMode | null;
  /** 持っているキャラの、今の状態。 */
  owned?: OwnedBuilds;
  /** 席のすぐ下（金数と部門など。出すかは、使う画面が決める）。 */
  aside?: ReactNode;
  className?: string;
};

const MOST = BUILD_LIMITS.teamMembers;
const none = '';
const numbers = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
/** 「?」は、分からない（札の「?凸」と同じ）。狭い席でも、欠けない字数にする。 */
const CONSTELLATIONS = [{ value: none, label: `?${SAYS.constellation}` }, ...numbers(0, BUILD_LIMITS.constellation).map((n) => ({ value: String(n), label: n + SAYS.constellation }))];
const REFINEMENTS = [{ value: none, label: refinementMark('?') }, ...numbers(1, BUILD_LIMITS.refinement).map((n) => ({ value: String(n), label: refinementMark(n) }))];
const toNumber = (value: string) => (value === none ? null : Number(value));
const toText = (value: number | null | undefined) => (value === null || value === undefined ? none : String(value));

/** 編成を選ぶ（DK-0132）。上に4つの席（凸・武器・精錬）、下に、キャラを選ぶ格子。 */
export function TeamPicker({ value, onChange, mode, owned, aside, className }: TeamPickerProps) {
  const [onlyOwned, setOnlyOwned] = useState(false);
  const mine = useMemo(() => owned && new Set(owned.keys()), [owned]);
  const left = Math.max(0, MOST - value.length);
  const auto = autoOwned(owned, mode, onlyOwned);
  return (
    <div className={cx(styles.team, className)}>
      <div role="group" aria-label={SAYS.team} tabIndex={-1} data-seats="" className={styles.seats}>
        {value.map((build, at) => (
          <Seat key={at} build={build} at={at} team={value} onChange={onChange} owned={owned} auto={auto} double={mode !== 'solo' && left > 0} />
        ))}
        {Array.from({ length: left }, (_, i) =>
          mode === 'solo' ? (
            <EmptySlot key={`left${i}`} className={styles.vacant} />
          ) : (
            <div key={`left${i}`} className={cx(styles.vacant, styles.unknown)}>
              {SAYS.someone}
            </div>
          ),
        )}
      </div>
      {aside}
      <CharacterPicker
        pick="many"
        max={MOST}
        seats={false}
        value={value.map((build) => build.character)}
        onChange={(keys) => onChange(picked(value, keys, auto))}
        owned={mine}
        onlyOwned={onlyOwned}
        onOnlyOwned={setOnlyOwned}
      />
    </div>
  );
}

type SeatProps = { build: CharacterBuild; at: number; team: Members; onChange: (team: Members) => void; owned: OwnedBuilds | undefined; auto: OwnedBuilds | undefined; double: boolean };

function Seat({ build, at, team, onChange, owned, auto, double }: SeatProps) {
  const { catalog } = useGame();
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '[data-seats]');
  const { character, weapon, constellation } = build;
  const entry = catalog.character(character);
  /** 同じキャラの、何人めか。 */
  const nth = team.slice(0, at + 1).filter((one) => one.character === character).length;
  const name = fullName(catalog, character) + (nth > 1 ? `（${nth}${SAYS.nth}）` : '');
  const person = personOf(character);
  const people = peopleOf(catalog);
  const own = ownedOf(owned, character);
  const fills = own !== undefined && canFill(build, own);
  /** 欄の名前。だれの欄かが、読み上げで分かるように。 */
  const said = (what: string) => `${name}：${what}`;
  return (
    <div ref={self} role="group" aria-label={name} className={styles.seat}>
      <div className={styles.line}>
        <CharacterFace of={character} size={48} />
        <span className={cx(entry ? 'voice-name' : styles.plain, styles.name)}>{shortName(catalog, character)}</span>
        <SelectField size="s" hideLabel label={said(SAYS.constellation)} value={toText(constellation)} options={CONSTELLATIONS} onChange={(n) => onChange(withConstellation(team, at, toNumber(n)))} className={styles.number} />
        <IconButton label={name + SAYS.takeOut} icon={CloseIcon} onClick={() => onChange(without(team, at))} className={styles.out} />
      </div>
      {hasBranches(character) ? (
        <SelectField
          size="s"
          hideLabel
          label={said(SAYS.element)}
          value={entry?.element ?? none}
          options={[{ value: none, label: SAYS.element + SAYS.unknown }, ...ELEMENTS.filter((element) => people.as(person, element)).map((element) => ({ value: element as string, label: ELEMENT_NAMES[element] + SAYS.element }))]}
          onChange={(next) => {
            const element = ELEMENTS.find((one) => one === next);
            onChange(withCharacter(team, at, (element && people.as(person, element)) ?? person, auto));
          }}
        />
      ) : null}
      <div className={styles.line}>
        <WeaponSelect label={said(SAYS.weapon)} value={weapon?.weapon ?? null} type={people.arms(character)} onChange={(key) => onChange(withWeapon(team, at, key))} className={styles.weapon} />
        <SelectField size="s" hideLabel label={said(SAYS.refinement)} value={toText(weapon?.refinement)} options={REFINEMENTS} disabled={!weapon} onChange={(n) => onChange(withRefinement(team, at, toNumber(n)))} className={styles.number} />
      </div>
      {fills || double ? (
        <div className={styles.acts}>
          {fills ? (
            <Act>
              <Button tone="quiet" size="s" onClick={() => onChange(withOwned(team, at, own))}>
                {SAYS.fillOwned}
              </Button>
            </Act>
          ) : null}
          {double ? (
            <Act>
              <Button tone="ghost" size="s" onClick={() => onChange(again(team, character))}>
                <AddIcon size="s" />
                {SAYS.again}
              </Button>
            </Act>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 用が済むと消えるボタンの、置き場所。焦点を、同じ席の、隣の欄に渡す。 */
function Act({ children }: { children: ReactNode }) {
  const self = useRef<HTMLDivElement>(null);
  useHandOff(self, '[role=group]');
  return <div ref={self}>{children}</div>;
}
