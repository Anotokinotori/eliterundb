// 見本：ゲームの物の部品（src/game/）。表は、本物のはじめの表。絵は、自作の図形（公式の絵を、リポジトリに入れない）。
//
//   ?game                 自作の図形の絵。後ろが透けている絵と、背景まで塗ってある絵が、人ごとに混ざる
//   ?game&pictures=halt   配信を止めているとき（場所が、どれも空）
//   ?game&pictures=lost   届かないとき
//   ?game&pictures=real   本物の絵（手元の、絵の置き場所を動かしているときだけ。画面に写った物を、外に出さない）
//   ?game=all             キャラの全部の札。切り方と、名前が入り切ることを、いちどに見る
import { type CharacterBuild, catalogOf, type CharacterKey, type ArtifactSetKey, ARTIFACT_SLOTS, neighborOriginOf, pictureFileOf, picturePath, type WeaponKey } from '@eliterundb/domain';
import { CATALOG_BASE } from '@eliterundb/domain/catalogBase';
import { type ReactNode, useState } from 'react';
import { CharacterPicker } from '../src/game/character-picker.tsx';
import { type Game, GameProvider } from '../src/game/context.tsx';
import { DIVISION_NAMES, ELEMENT_NAMES, ELEMENTS } from '../src/game/labels.ts';
import { Faces, Lineup } from '../src/game/lineup.tsx';
import { peopleOf } from '../src/game/people.ts';
import { ArtifactPicture, CharacterFace, WeaponPicture } from '../src/game/pictures.tsx';
import { Plate, WeaponPlate } from '../src/game/plate.tsx';
import { blank, type Members } from '../src/game/team.ts';
import { TeamPicker } from '../src/game/team-picker.tsx';
import { elementHue, hue, toneHue } from '../src/game/tone.ts';
import { WeaponPicker, WeaponSelect } from '../src/game/weapon-picker.tsx';
import { Drawer } from '../src/ui/drawer.tsx';
import { IconButton } from '../src/ui/icon-button.tsx';
import { AddIcon } from '../src/ui/icons.tsx';
import artifact from './art/artifact.svg';
import face from './art/face.svg';
import tallClear from './art/tall-clear.svg';
import tallFull from './art/tall-full.svg';
import weapon from './art/weapon.svg';
import { Part, useSettledFonts } from './part.tsx';

const ASKED = new URLSearchParams(location.search);
const PICTURES = ASKED.get('pictures');
const CATALOG = catalogOf(CATALOG_BASE);

/** 絵の場所。画面では、sync/pictures.ts の shown().src を渡す。 */
const src: Game['src'] = (of, form, slot) => {
  const entry = of.kind === 'character' ? CATALOG.character(of.key) : of.kind === 'weapon' ? CATALOG.weapon(of.key) : CATALOG.artifactSet(of.key);
  const file = entry && pictureFileOf(entry.icon, form, slot);
  if (!file || PICTURES === 'halt') return '';
  if (PICTURES === 'lost') return `/lost${picturePath(file)}`;
  if (PICTURES === 'real') return neighborOriginOf('localhost', 'pictures') + picturePath(file);
  const drawn = of.kind === 'weapon' ? weapon : of.kind === 'artifactSet' ? artifact : form !== 'tall' ? face : Number(of.key) % 3 ? tallClear : tallFull;
  return `${drawn}?${form}-${file.name}`;
};

const person = (key: string) => key as CharacterKey;
const arm = (key: string) => key as WeaponKey;
const FURINA = person('10000089');
const RAIDEN = person('10000052');
const WRIOTHESLEY = person('10000086');
const KOKOMI = person('10000054');
const TRAVELER = person('10000007');
const HYDRO_TRAVELER = person('10000007-703');
/** 表に無いもの（承認の前の、新しい人など）。 */
const NOBODY = person('10009999');
const NOTHING = arm('19999');
const LONGEST = CATALOG.weapons.reduce((a, b) => (b.name.en.length > a.name.en.length ? b : a)).key;
const HOMA = arm('13501');
const build = (character: CharacterKey, constellation: number | null, level: number | null, held: WeaponKey | null, refinement: number | null = 1): CharacterBuild => ({ ...blank(character), constellation, level, weapon: held && { weapon: held, level: 90, refinement } });

const OWNED = new Map([build(FURINA, 2, 90, arm('11512')), build(RAIDEN, 0, 90, arm('13509')), build(WRIOTHESLEY, 1, 80, arm('14513')), build(HYDRO_TRAVELER, 6, 70, arm('11401'), 5), build(KOKOMI, null, 90, null)].map((one) => [one.character, one]));
const TEAM = [FURINA, RAIDEN, WRIOTHESLEY, KOKOMI];
const EIGHT = CATALOG.characters.filter((entry) => !entry.key.includes('-')).slice(20, 31).map((entry) => entry.key);

const Row = ({ children, label }: { children: ReactNode; label?: string }) => (
  <div className="mb-5">
    {label ? <p className="mb-2 text-note text-mute">{label}</p> : null}
    <div className="flex flex-wrap items-end gap-4">{children}</div>
  </div>
);
const Grid = ({ children }: { children: ReactNode }) => <div className="grid grid-cols-3 gap-3 md:grid-cols-5 lg:grid-cols-7">{children}</div>;

function Hues() {
  return (
    <>
      <Row label="元素">
        {ELEMENTS.map((element) => (
          <span key={element} className="grid h-control-l w-20 place-items-center rounded-in bg-(--hue) text-ui font-bold" style={hue(elementHue(element))}>
            {ELEMENT_NAMES[element]}
          </span>
        ))}
      </Row>
      <Row label="コスト階級（ランキングだけ）">
        {(['low', 'middle', 'high', 'unlimited'] as const).map((tier) => (
          <span key={tier} className="grid h-control-l w-24 place-items-center rounded-in bg-(--hue) text-ui font-bold" style={hue(toneHue(tier, CATALOG, null))}>
            {DIVISION_NAMES[tier]}
          </span>
        ))}
      </Row>
    </>
  );
}

const SIZES = [22, 32, 44, 72, 140];
const SET = '15032' as ArtifactSetKey;

function Pictures() {
  return (
    <>
      <Row label="顔">
        {SIZES.map((size) => (
          <CharacterFace key={size} of={KOKOMI} size={size} named />
        ))}
        {SIZES.slice(0, 4).map((size) => (
          <CharacterFace key={`round${size}`} of={WRIOTHESLEY} size={size} round named />
        ))}
        <CharacterFace of={NOBODY} size={72} named />
      </Row>
      <Row label="武器">
        {SIZES.map((size) => (
          <WeaponPicture key={size} of={HOMA} size={size} named />
        ))}
        <WeaponPicture of={NOTHING} size={72} named />
      </Row>
      <Row label="聖遺物の部位">
        {ARTIFACT_SLOTS.map((slot) => (
          <ArtifactPicture key={slot} of={SET} slot={slot} size={72} named />
        ))}
        {ARTIFACT_SLOTS.map((slot) => (
          <ArtifactPicture key={slot} of={SET} slot={slot} size={32} named />
        ))}
        <ArtifactPicture of={SET} size={72} named />
      </Row>
    </>
  );
}

function Plates() {
  const [picked, setPicked] = useState<readonly CharacterKey[]>([FURINA]);
  const [seen, setSeen] = useState<CharacterKey | null>(null);
  const toggle = (key: CharacterKey) => setPicked((all) => (all.includes(key) ? all.filter((one) => one !== key) : [...all, key]));
  return (
    <>
      <div data-testid="plates-pick">
        <Grid>
          <Plate build={build(FURINA, 2, 90, LONGEST)} picked={picked.includes(FURINA)} onPress={() => toggle(FURINA)} />
          <Plate build={build(RAIDEN, 0, 100, HOMA, 5)} picked={picked.includes(RAIDEN)} onPress={() => toggle(RAIDEN)} />
          <Plate build={{ character: WRIOTHESLEY }} picked={picked.includes(WRIOTHESLEY)} onPress={() => toggle(WRIOTHESLEY)} />
          <Plate build={blank(KOKOMI)} off="持っていない" picked={picked.includes(KOKOMI)} onPress={() => toggle(KOKOMI)} />
        </Grid>
      </div>
      <p className="mt-6 mb-2 text-note text-mute">押すと詳細が開く・右上に、別の操作</p>
      <div data-testid="plates-open">
        <Grid>
          {[build(HYDRO_TRAVELER, 6, 70, arm('11401'), 5), build(TRAVELER, null, null, null), build(NOBODY, 1, 90, NOTHING, null), build(KOKOMI, 1, 90, arm('14506'))].map((one) => (
            <Plate key={one.character} build={one} opens picked={seen === one.character} onPress={() => setSeen(one.character)} corner={<IconButton label="編成に入れる" icon={AddIcon} tone="ring" />} />
          ))}
          <WeaponPlate build={{ weapon: LONGEST, refinement: 1 }} onPress={() => {}} />
          <WeaponPlate build={{ weapon: HOMA, refinement: 5, level: 90 }} />
          <WeaponPlate build={{ weapon: NOTHING }} off="予定から外した" />
        </Grid>
      </div>
      <Drawer open={seen !== null} onClose={() => setSeen(null)} title="キャラの詳細" size="s" behind="swap" contentKey={seen ?? ''}>
        <p>詳細の中身。</p>
      </Drawer>
    </>
  );
}

function Lineups() {
  return (
    <div className="grid gap-8 lg:grid-cols-2">
      <div className="min-w-0">
        <Row label="帯：30・44・64">
          <Lineup who={TEAM} mode="solo" height={30} />
          <Lineup who={TEAM} mode="solo" />
          <Lineup who={TEAM} mode="solo" height={64} />
        </Row>
        <Row label="帯：104（縦長の絵）">
          <Lineup who={TEAM} mode="solo" height={104} />
        </Row>
        <Row label="足りない：Solo の3人・Co-op で1人だけ・記録なし・表に無い人">
          <Lineup who={TEAM.slice(0, 3)} mode="solo" />
          <Lineup who={TEAM.slice(0, 1)} mode="coop" />
          <Lineup who={[FURINA, NOBODY, TRAVELER, RAIDEN]} mode="coop" />
          <div className="w-60">
            <Lineup who={null} mode={null} />
          </div>
        </Row>
      </div>
      <div className="min-w-0">
        <Row label="一覧の行の四角">
          <Lineup who={TEAM} mode="solo" look="tiles" height={40} />
          <Lineup who={TEAM.slice(0, 2)} mode="solo" look="tiles" height={40} />
          <Lineup who={TEAM.slice(0, 2)} mode="coop" look="tiles" height={40} />
        </Row>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          {(['low', 'middle', 'high', 'unlimited'] as const).map((tier, i) => (
            <div key={tier} className="overflow-hidden rounded-plate bg-sheet shadow-rest">
              <Lineup who={i === 1 ? null : i === 2 ? TEAM.slice(0, 3) : TEAM} mode="solo" look="pillars" tone={tier} height={160} none="まだ記録がありません" />
              <p className="voice-figure p-3 text-fig-m">{DIVISION_NAMES[tier]}</p>
            </div>
          ))}
        </div>
        <Row label="顔の並び">
          <Faces who={TEAM} size={22} />
          <Faces who={TEAM} />
          <Faces who={[...TEAM, NOBODY, null]} size={40} />
          <Faces who={TEAM} size={34} off={{ who: new Set([RAIDEN, KOKOMI]), why: '持っていない' }} />
          <Faces who={EIGHT} size={48} />
        </Row>
      </div>
    </div>
  );
}

function Choosing() {
  const [party, setParty] = useState<readonly CharacterKey[]>([FURINA, HYDRO_TRAVELER]);
  const [sides, setSides] = useState<{ in: readonly CharacterKey[]; out: readonly CharacterKey[] }>({ in: [], out: [] });
  const [held, setHeld] = useState<WeaponKey | null>(LONGEST);
  const [gone, setGone] = useState<readonly WeaponKey[]>([]);
  return (
    <div className="grid gap-10 lg:grid-cols-2">
      <div data-testid="pick-people">
        <CharacterPicker pick="many" max={4} value={party} onChange={setParty} owned={new Set(OWNED.keys())} />
      </div>
      <div className="grid min-w-0 content-start gap-10">
        <div data-testid="pick-weapon" className="max-w-modal">
          <WeaponSelect label="武器" value={held} onChange={setHeld} type="sword" />
        </div>
        <div data-testid="pick-weapons">
          <WeaponPicker pick="many" value={gone} onChange={setGone} />
        </div>
        <div data-testid="pick-sides">
          <CharacterPicker pick="sides" whole label="編成のキャラ" sides={{ in: '入っている', out: '入っていない' }} value={sides} onChange={setSides} />
        </div>
      </div>
    </div>
  );
}

function Teams() {
  const [solo, setSolo] = useState<Members>([build(FURINA, 2, 90, arm('11512')), build(HYDRO_TRAVELER, null, null, LONGEST, null)]);
  const [coop, setCoop] = useState<Members>([build(RAIDEN, null, null, null)]);
  return (
    <div className="grid gap-12">
      <div data-testid="team-solo">
        <TeamPicker mode="solo" value={solo} onChange={setSolo} owned={OWNED} aside={<p className="text-sub text-mute">使う画面が出すもの（金数と部門など）</p>} />
      </div>
      <div data-testid="team-coop">
        <TeamPicker mode="coop" value={coop} onChange={setCoop} owned={OWNED} />
      </div>
    </div>
  );
}

const Everyone = () => (
  <div className="grid grid-cols-3 gap-3 md:grid-cols-5 lg:grid-cols-8">
    {peopleOf(CATALOG).persons.map((key) => (
      <Plate key={key} build={build(key, 6, 90, HOMA)} />
    ))}
  </div>
);

export function GamePage() {
  useSettledFonts();
  return (
    <GameProvider catalog={CATALOG} src={src}>
      <main className="wrap-page pt-8 pb-24">
        <h1 className="voice-figure mb-6 text-fig-2xl text-tint-strong">GAME PARTS</h1>
        {ASKED.get('game') === 'all' ? (
          <Part name="全部の札">
            <Everyone />
          </Part>
        ) : (
          <>
            <Part name="個性の色">
              <Hues />
            </Part>
            <Part name="小さい絵">
              <Pictures />
            </Part>
            <Part name="人の札">
              <Plates />
            </Part>
            <Part name="編成の帯と顔の並び">
              <Lineups />
            </Part>
            <Part name="キャラと武器を選ぶ">
              <Choosing />
            </Part>
            <Part name="編成を選ぶ">
              <Teams />
            </Part>
          </>
        )}
      </main>
    </GameProvider>
  );
}
