// アイコン（DK-0088）。絵は Lucide から借りる。画面と部品は、ここの名前で使い、lucide-react をじかに読まない（design-rules.ts が止める）。
//
// - 名前は、絵の形ではなく、することや物の名前にする（鉛筆ではなく EditIcon）。同じことには、どの画面でも同じアイコンを使う。
// - 足すときは、同じ意味のものが無いかを見てから、ここに1行足す。使わないアイコンは、束に入らない。
// - 絵は、いつも読み上げない（aria-hidden）。名前は、アイコンだけのボタン（IconButton）か、隣の文が持つ。
// - Lucide に無い絵は、own() で、同じ 24×24 の線画として書く。ゲームの物の絵は、アイコンではなく素材（BS07）。
import type { ReactNode } from 'react';
import { Ban, Check, ChevronDown, ChevronLeft, ChevronRight, CircleAlert, ImageOff, type LucideIcon, Pause, Pencil, Play, Plus, Search, Settings, X } from 'lucide-react';

/** s：小さな字の横（16）・m：ボタンの中（20）・l：大きなボタンや、アイコンが主役の所（24）。 */
type IconSize = 's' | 'm' | 'l';
export type IconProps = { size?: IconSize; className?: string };
export type Icon = (props: IconProps) => ReactNode;

const PX: Record<IconSize, number> = { s: 16, m: 20, l: 24 };

function icon(Of: LucideIcon): Icon {
  return function ErdIcon({ size = 'm', className }) {
    return <Of size={PX[size]} strokeWidth={1.9} aria-hidden="true" focusable="false" className={className} />;
  };
}

export const AddIcon = /* @__PURE__ */ icon(Plus);
export const AlertIcon = /* @__PURE__ */ icon(CircleAlert);
export const BackIcon = /* @__PURE__ */ icon(ChevronLeft);
export const CheckIcon = /* @__PURE__ */ icon(Check);
export const CloseIcon = /* @__PURE__ */ icon(X);
export const EditIcon = /* @__PURE__ */ icon(Pencil);
export const ExcludeIcon = /* @__PURE__ */ icon(Ban);
export const ForwardIcon = /* @__PURE__ */ icon(ChevronRight);
export const NoImageIcon = /* @__PURE__ */ icon(ImageOff);
export const OpenBelowIcon = /* @__PURE__ */ icon(ChevronDown);
export const PauseIcon = /* @__PURE__ */ icon(Pause);
export const PlayIcon = /* @__PURE__ */ icon(Play);
export const SearchIcon = /* @__PURE__ */ icon(Search);
export const SettingsIcon = /* @__PURE__ */ icon(Settings);
