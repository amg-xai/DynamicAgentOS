// The backend's icon allowlist (domain/activity.py ACTIVITY_ICONS) mapped to lucide icons.
import {
  BellIcon, BookOpenIcon, BrainIcon, CalendarIcon, CalendarPlusIcon, CheckCircleIcon, ChefHatIcon, ClockIcon,
  ExternalLinkIcon, FileTextIcon, GlobeIcon, GraduationCapIcon, HandIcon, HotelIcon, HouseIcon, InboxIcon,
  LightbulbIcon, ListChecksIcon, MailIcon, MailOpenIcon, MapIcon, MapPinIcon, PenLineIcon, PlaneIcon, PlugIcon,
  RefrigeratorIcon, RouteIcon, ScaleIcon, SearchIcon, ShoppingBasketIcon, ShoppingCartIcon, SparklesIcon,
  StoreIcon, ThermometerIcon, TrainFrontIcon, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  brain: BrainIcon, search: SearchIcon, globe: GlobeIcon, "map-pin": MapPinIcon, map: MapIcon, route: RouteIcon,
  plane: PlaneIcon, hotel: HotelIcon, "train-front": TrainFrontIcon, mail: MailIcon, "mail-open": MailOpenIcon,
  inbox: InboxIcon, "pen-line": PenLineIcon, calendar: CalendarIcon, "calendar-plus": CalendarPlusIcon,
  clock: ClockIcon, house: HouseIcon, lightbulb: LightbulbIcon, plug: PlugIcon, thermometer: ThermometerIcon,
  "shopping-cart": ShoppingCartIcon, "shopping-basket": ShoppingBasketIcon, store: StoreIcon,
  "chef-hat": ChefHatIcon, refrigerator: RefrigeratorIcon, "list-checks": ListChecksIcon, scale: ScaleIcon,
  hand: HandIcon, bell: BellIcon, "book-open": BookOpenIcon, "graduation-cap": GraduationCapIcon,
  "file-text": FileTextIcon, "external-link": ExternalLinkIcon, "check-circle": CheckCircleIcon,
  sparkles: SparklesIcon,
};

/** Best guess for an agent that has not reported any activity yet, from its id. */
const BY_AGENT: [RegExp, string][] = [
  [/pantry/, "refrigerator"], [/chef|recipe/, "chef-hat"], [/cart/, "shopping-cart"],
  [/review|verify|check/, "list-checks"], [/research|search/, "search"], [/budget|compare|price/, "scale"],
  [/transport|stay|travel|flight/, "plane"], [/itinerary|route/, "map"], [/mail|inbox|triage/, "mail"],
  [/draft|reply/, "pen-line"], [/calendar|schedule|timetable/, "calendar"], [/remind/, "bell"],
  [/device|home|energy/, "house"], [/material|study|priorit/, "book-open"], [/requirement/, "file-text"],
];

export function agentIcon(agentId: string): string {
  return BY_AGENT.find(([pattern]) => pattern.test(agentId))?.[1] ?? "sparkles";
}

export default function ActivityIcon({ name, size = 16, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[name] ?? SparklesIcon;
  return <Icon size={size} className={className} aria-hidden strokeWidth={1.8} />;
}
