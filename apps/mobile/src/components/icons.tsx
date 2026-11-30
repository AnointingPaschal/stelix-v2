/**
 * Icons — the app's ONE icon family: Bootstrap Icons.
 *
 * Every screen and component imports its icons from here, using the
 * same names the app used before (Home, Search, Lock, ...), so a file
 * only changes its import line. Each name is backed by the matching
 * Bootstrap glyph from `react-native-bootstrap-icons` (which renders
 * the official Bootstrap SVGs through react-native-svg — already a
 * dependency, so this works in Expo Go with no native change).
 *
 * Bootstrap glyphs are fill-based, not stroke-based: `size` sets the
 * width/height and `color` sets the fill. `strokeWidth` is accepted
 * and ignored so old call sites keep compiling unchanged; `style`
 * is passed through to the SVG (used for the details-chevron
 * rotation).
 *
 * Closest equivalents (the bundled Bootstrap set is 1.5, so a few
 * newer glyphs do not exist and are mapped to their nearest match):
 *   TrendingUp -> graph-up, Droplets -> droplet, Fingerprint ->
 *   shield-lock, Flame -> lightning-charge, Copy -> files,
 *   ShieldQuestion -> question-circle, BookUser -> person-lines-fill,
 *   Timer -> stopwatch, Trash2 -> trash, BadgeCheck -> patch-check,
 *   Target -> bullseye, Info -> info-circle, Wallet -> wallet2,
 *   ExternalLink -> box-arrow-up-right, RefreshCw -> arrow-clockwise,
 *   EyeOff -> eye-slash, CheckCircle2 -> check-circle, Settings ->
 *   gear, Home -> house, History -> clock-history, Users -> people,
 *   User -> person, Paintbrush -> brush, BarChart3 -> bar-chart.
 */
import type { ComponentType } from 'react';
import type { SvgProps } from 'react-native-svg';
import AlertTriangleIcon from 'react-native-bootstrap-icons/icons/exclamation-triangle';
import ArrowDownIcon from 'react-native-bootstrap-icons/icons/arrow-down';
import ArrowDownLeftIcon from 'react-native-bootstrap-icons/icons/arrow-down-left';
import ArrowDownUpIcon from 'react-native-bootstrap-icons/icons/arrow-down-up';
import ArrowLeftRightIcon from 'react-native-bootstrap-icons/icons/arrow-left-right';
import ArrowUpIcon from 'react-native-bootstrap-icons/icons/arrow-up';
import ArrowUpCircleIcon from 'react-native-bootstrap-icons/icons/arrow-up-circle';
import ArrowUpRightIcon from 'react-native-bootstrap-icons/icons/arrow-up-right';
import BadgeCheckIcon from 'react-native-bootstrap-icons/icons/patch-check';
import BarChart3Icon from 'react-native-bootstrap-icons/icons/bar-chart';
import BellIcon from 'react-native-bootstrap-icons/icons/bell';
import BookUserIcon from 'react-native-bootstrap-icons/icons/person-lines-fill';
import CheckIcon from 'react-native-bootstrap-icons/icons/check';
import CheckCircle2Icon from 'react-native-bootstrap-icons/icons/check-circle';
import ChevronDownIcon from 'react-native-bootstrap-icons/icons/chevron-down';
import ChevronLeftIcon from 'react-native-bootstrap-icons/icons/chevron-left';
import ChevronRightIcon from 'react-native-bootstrap-icons/icons/chevron-right';
import ClipboardIcon from 'react-native-bootstrap-icons/icons/clipboard';
import ClockIcon from 'react-native-bootstrap-icons/icons/clock';
import CompassIcon from 'react-native-bootstrap-icons/icons/compass';
import CopyIcon from 'react-native-bootstrap-icons/icons/files';
import DropletsIcon from 'react-native-bootstrap-icons/icons/droplet';
import ExternalLinkIcon from 'react-native-bootstrap-icons/icons/box-arrow-up-right';
import EyeIcon from 'react-native-bootstrap-icons/icons/eye';
import EyeOffIcon from 'react-native-bootstrap-icons/icons/eye-slash';
import FingerprintIcon from 'react-native-bootstrap-icons/icons/shield-lock';
import FlameIcon from 'react-native-bootstrap-icons/icons/lightning-charge';
import GlobeIcon from 'react-native-bootstrap-icons/icons/globe';
import HistoryIcon from 'react-native-bootstrap-icons/icons/clock-history';
import HomeIcon from 'react-native-bootstrap-icons/icons/house';
import InfoIcon from 'react-native-bootstrap-icons/icons/info-circle';
import KeyRoundIcon from 'react-native-bootstrap-icons/icons/key';
import LockIcon from 'react-native-bootstrap-icons/icons/lock';
import PaintbrushIcon from 'react-native-bootstrap-icons/icons/brush';
import PencilIcon from 'react-native-bootstrap-icons/icons/pencil';
import PieChartIcon from 'react-native-bootstrap-icons/icons/pie-chart';
import PlusIcon from 'react-native-bootstrap-icons/icons/plus';
import RefreshCwIcon from 'react-native-bootstrap-icons/icons/arrow-clockwise';
import SearchIcon from 'react-native-bootstrap-icons/icons/search';
import SettingsIcon from 'react-native-bootstrap-icons/icons/gear';
import ShieldAlertIcon from 'react-native-bootstrap-icons/icons/shield-exclamation';
import ShieldCheckIcon from 'react-native-bootstrap-icons/icons/shield-check';
import ShieldQuestionIcon from 'react-native-bootstrap-icons/icons/question-circle';
import SlidersHorizontalIcon from 'react-native-bootstrap-icons/icons/sliders';
import SparklesIcon from 'react-native-bootstrap-icons/icons/stars';
import StarIcon from 'react-native-bootstrap-icons/icons/star';
import TargetIcon from 'react-native-bootstrap-icons/icons/bullseye';
import TimerIcon from 'react-native-bootstrap-icons/icons/stopwatch';
import Trash2Icon from 'react-native-bootstrap-icons/icons/trash';
import TrendingUpIcon from 'react-native-bootstrap-icons/icons/graph-up';
import UnlockIcon from 'react-native-bootstrap-icons/icons/unlock';
import UserIcon from 'react-native-bootstrap-icons/icons/person';
import UsersIcon from 'react-native-bootstrap-icons/icons/people';
import WalletIcon from 'react-native-bootstrap-icons/icons/wallet2';
import WrenchIcon from 'react-native-bootstrap-icons/icons/wrench';
import XIcon from 'react-native-bootstrap-icons/icons/x';
import ZoomInIcon from 'react-native-bootstrap-icons/icons/zoom-in';
import ZoomOutIcon from 'react-native-bootstrap-icons/icons/zoom-out';

/** Props every app icon takes. `strokeWidth` is accepted and ignored. */
export type IconProps = { size?: number; color?: string; strokeWidth?: number; style?: SvgProps['style'] };

/** The type of an icon component (used for icon slots, e.g. TabIcon). */
export type AppIcon = ComponentType<IconProps>;

function make(Icon: ComponentType<SvgProps>): AppIcon {
  return function BootstrapIcon({ size = 24, color = '#0B1220', style }: IconProps) {
    return <Icon width={size} height={size} fill={color} style={style} />;
  };
}

export const AlertTriangle = make(AlertTriangleIcon);
export const ArrowDown = make(ArrowDownIcon);
export const ArrowDownLeft = make(ArrowDownLeftIcon);
export const ArrowDownUp = make(ArrowDownUpIcon);
export const ArrowLeftRight = make(ArrowLeftRightIcon);
export const ArrowUp = make(ArrowUpIcon);
export const ArrowUpCircle = make(ArrowUpCircleIcon);
export const ArrowUpRight = make(ArrowUpRightIcon);
export const BadgeCheck = make(BadgeCheckIcon);
export const BarChart3 = make(BarChart3Icon);
export const Bell = make(BellIcon);
export const BookUser = make(BookUserIcon);
export const Check = make(CheckIcon);
export const CheckCircle2 = make(CheckCircle2Icon);
export const ChevronDown = make(ChevronDownIcon);
export const ChevronLeft = make(ChevronLeftIcon);
export const ChevronRight = make(ChevronRightIcon);
export const Clipboard = make(ClipboardIcon);
export const Clock = make(ClockIcon);
export const Compass = make(CompassIcon);
export const Copy = make(CopyIcon);
export const Droplets = make(DropletsIcon);
export const ExternalLink = make(ExternalLinkIcon);
export const Eye = make(EyeIcon);
export const EyeOff = make(EyeOffIcon);
export const Fingerprint = make(FingerprintIcon);
export const Flame = make(FlameIcon);
export const Globe = make(GlobeIcon);
export const History = make(HistoryIcon);
export const Home = make(HomeIcon);
export const Info = make(InfoIcon);
export const KeyRound = make(KeyRoundIcon);
export const Lock = make(LockIcon);
export const Paintbrush = make(PaintbrushIcon);
export const Pencil = make(PencilIcon);
export const PieChart = make(PieChartIcon);
export const Plus = make(PlusIcon);
export const RefreshCw = make(RefreshCwIcon);
export const Search = make(SearchIcon);
export const Settings = make(SettingsIcon);
export const ShieldAlert = make(ShieldAlertIcon);
export const ShieldCheck = make(ShieldCheckIcon);
export const ShieldQuestion = make(ShieldQuestionIcon);
export const SlidersHorizontal = make(SlidersHorizontalIcon);
export const Sparkles = make(SparklesIcon);
export const Star = make(StarIcon);
export const Target = make(TargetIcon);
export const Timer = make(TimerIcon);
export const Trash2 = make(Trash2Icon);
export const TrendingUp = make(TrendingUpIcon);
export const Unlock = make(UnlockIcon);
export const User = make(UserIcon);
export const Users = make(UsersIcon);
export const Wallet = make(WalletIcon);
export const Wrench = make(WrenchIcon);
export const X = make(XIcon);
export const ZoomIn = make(ZoomInIcon);
export const ZoomOut = make(ZoomOutIcon);
