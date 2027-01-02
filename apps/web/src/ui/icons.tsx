// アイコン（DK-0088）。絵は Lucide から借りる。画面と部品は、ここの名前で使い、lucide-react をじかに読まない（design-rules.ts が止める）。
//
// - 名前は、絵の形ではなく、することや物の名前にする（鉛筆ではなく EditIcon）。同じことには、どの画面でも同じアイコンを使う。
// - 足すときは、同じ意味のものが無いかを見てから、ここに1行足す。使わないアイコンは、束に入らない。
// - 絵は、いつも読み上げない（aria-hidden）。名前は、アイコンだけのボタン（IconButton）か、隣の文が持つ。
// - Lucide に無い絵は、own() で、同じ 24×24 の線画として書く。ゲームの物の絵は、アイコンではなく素材（BS07）。
import type { ReactNode } from 'react';
import {
  ArrowLeft,
  Backpack,
  Ban,
  BookOpen,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  CircleAlert,
  Ellipsis,
  History,
  House,
  ImageOff,
  Layers,
  LogOut,
  type LucideIcon,
  Map as MapFold,
  MapPinPlus,
  Maximize,
  Menu,
  Minus,
  Monitor,
  Pause,
  Pencil,
  Play,
  Plus,
  Podium,
  Redo2,
  RefreshCcwDot,
  Route,
  Search,
  Settings,
  ShieldUser,
  Sparkle,
  Timer,
  Trash2,
  Undo2,
  UserRound,
  Video,
  X,
} from 'lucide-react';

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
export const AdminIcon = /* @__PURE__ */ icon(ShieldUser); // 管理者の画面
export const AlertIcon = /* @__PURE__ */ icon(CircleAlert);
export const AppIcon = /* @__PURE__ */ icon(Monitor); // PCのアプリ
export const BackIcon = /* @__PURE__ */ icon(ChevronLeft);
export const BagIcon = /* @__PURE__ */ icon(Backpack);
export const CharacterIcon = /* @__PURE__ */ icon(UserRound);
export const CheckIcon = /* @__PURE__ */ icon(Check);
export const CloseIcon = /* @__PURE__ */ icon(X);
export const CompareIcon = /* @__PURE__ */ icon(Video); // 動画比較
export const EditIcon = /* @__PURE__ */ icon(Pencil);
export const ExcludeIcon = /* @__PURE__ */ icon(Ban);
export const ForwardIcon = /* @__PURE__ */ icon(ChevronRight);
export const GuideIcon = /* @__PURE__ */ icon(BookOpen);
export const HistoryIcon = /* @__PURE__ */ icon(History); // 狩り履歴
export const HuntHomeIcon = /* @__PURE__ */ icon(House); // 自分の狩りのホーム（サイトのホームには使わない。UI-DEC-0098）
export const HuntIcon = /* @__PURE__ */ icon(Timer); // 自分の狩り
export const MenuIcon = /* @__PURE__ */ icon(Menu);
export const MoreIcon = /* @__PURE__ */ icon(Ellipsis); // まれな操作を開く
export const NoImageIcon = /* @__PURE__ */ icon(ImageOff);
export const OwnRouteIcon = /* @__PURE__ */ icon(Route); // 自分のルート
export const OpenBelowIcon = /* @__PURE__ */ icon(ChevronDown);
export const PauseIcon = /* @__PURE__ */ icon(Pause);
export const PlayIcon = /* @__PURE__ */ icon(Play);
export const RecordsIcon = /* @__PURE__ */ icon(Podium); // 公開記録（サイトのホーム）
export const ReturnIcon = /* @__PURE__ */ icon(ArrowLeft); // 直前までいた所へ戻る（BackIcon は、並びの前へ）
export const RouteIcon = /* @__PURE__ */ icon(MapFold);
export const SearchIcon = /* @__PURE__ */ icon(Search);
export const SettingsIcon = /* @__PURE__ */ icon(Settings);
export const SignOutIcon = /* @__PURE__ */ icon(LogOut);
export const TsurumiIcon = /* @__PURE__ */ icon(RefreshCcwDot); // 鶴観調整
export const WholeIcon = /* @__PURE__ */ icon(Maximize); // 地図の全体を見る
export const WishIcon = /* @__PURE__ */ icon(Sparkle);
export const ZoomInIcon = /* @__PURE__ */ icon(Plus); // 地図で寄る
export const ZoomOutIcon = /* @__PURE__ */ icon(Minus);
export const LayersIcon = /* @__PURE__ */ icon(Layers); // 地図に出す印を選ぶ
export const RaiseIcon = /* @__PURE__ */ icon(ChevronUp); // 下の板を、上へ広げる（たたむのは OpenBelowIcon）
export const LessIcon = /* @__PURE__ */ icon(Minus); // 数を減らす（増やすのは AddIcon）
export const PlaceIcon = /* @__PURE__ */ icon(MapPinPlus); // 地図に、地点を置く
export const UndoIcon = /* @__PURE__ */ icon(Undo2); // 直したことを、元に戻す
export const RedoIcon = /* @__PURE__ */ icon(Redo2);
export const EraseIcon = /* @__PURE__ */ icon(Trash2);
