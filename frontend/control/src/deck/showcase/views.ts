// Role showcases read the real task outputs (live mission or the recorded demo) and turn them
// into small view models. Pure and defensive: a missing or partial output gives an empty view,
// never a crash, and nothing is invented to fill a gap.

export type Outputs = Record<string, Record<string, unknown> | undefined>; // task id -> outputs

const arr = <T = Record<string, unknown>>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
const str = (v: unknown): string => (typeof v === "string" ? v : "");

/** Stable colour per subject / category from a small palette. */
const PALETTE = ["#8b5cf6", "#3df5ff", "#ff3df0", "#34d399", "#ffb020", "#fb923c", "#3b82f6", "#f472b6"];
export function colourOf(key: string, keys: string[]): string {
  const i = keys.indexOf(key);
  return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}

// ---------------------------------------------------------------- scheduler (student)

export interface Session {
  date: string;
  start: string;
  end: string;
  subject: string;
  kind: string;
  topic: string;
}
export interface SchedulerView {
  subjects: { id: string; scheduled: number; required: number; colour: string }[];
  days: string[]; // ISO dates of the first week that has sessions
  sessions: Session[]; // in that week
  total: number; // all sessions
  solver: string;
  feasible: boolean | null;
  warnings: string[];
}

export function schedulerView(o: Outputs): SchedulerView | null {
  const tt = obj(o.timetable?.timetable);
  const all = arr(tt.sessions).map((s) => ({
    date: str(s.date),
    start: str(s.start).slice(0, 5),
    end: str(s.end).slice(0, 5),
    subject: str(s.subject_id),
    kind: str(s.kind),
    topic: str(s.topic),
  }));
  const priorities = arr(o.priority?.priorities);
  if (!all.length && !priorities.length) return null;
  const ids = [...new Set([...priorities.map((p) => str(p.subject_id)), ...all.map((s) => s.subject)])].filter(Boolean);
  const coverage = new Map(arr(tt.coverage).map((c) => [str(c.subject_id), c]));
  const first = all.map((s) => s.date).sort()[0];
  const days: string[] = [];
  if (first) {
    const d0 = new Date(`${first}T00:00:00Z`);
    for (let i = 0; i < 7; i++) days.push(new Date(d0.getTime() + i * 86_400_000).toISOString().slice(0, 10));
  }
  return {
    subjects: ids.map((id) => {
      const c = coverage.get(id);
      const p = priorities.find((x) => str(x.subject_id) === id);
      return { id, scheduled: num(c?.scheduled_hours) ?? 0, required: num(c?.required_hours) ?? num(p?.required_hours) ?? 0, colour: colourOf(id, ids) };
    }),
    days,
    sessions: all.filter((s) => days.includes(s.date)),
    total: all.length,
    solver: str(tt.solver_status),
    feasible: typeof tt.feasible === "boolean" ? tt.feasible : null,
    warnings: arr<string>(tt.warnings).map(String),
  };
}

// ---------------------------------------------------------------- mail

export type Lane = "urgent" | "reply" | "fyi" | "tasks";
export interface MailCard {
  id: string;
  subject: string;
  sender: string;
  note: string;
  flagged: boolean;
}
export interface MailView {
  lanes: Record<Lane, MailCard[]>;
  drafts: number;
  archive: number;
  total: number;
}

export function mailView(o: Outputs): MailView | null {
  const messages = arr(o.summarize?.messages);
  if (!messages.length) return null;
  const level = new Map(arr(o.priority?.priorities).map((p) => [str(p.email_id), p]));
  const reply = new Map(arr(o.followup?.followups).map((f) => [str(f.email_id), f]));
  const byId = new Map(messages.map((m) => [str(m.id), m]));
  const lanes: Record<Lane, MailCard[]> = { urgent: [], reply: [], fyi: [], tasks: [] };
  for (const m of messages) {
    const id = str(m.id);
    const p = level.get(id);
    const reasons = arr<string>(p?.reasons).map(String);
    const flagged = Boolean(m.suspicious) || reasons.some((r) => r.startsWith("Suspicious"));
    const card = { id, subject: str(m.subject) || "(no subject)", sender: str(m.sender_name) || str(m.sender), note: reasons[0] ?? "", flagged };
    // Prioritisation may not have run yet: then everything waits in FYI until it does.
    if (!flagged && str(p?.level) === "high") lanes.urgent.push(card);
    else if (!flagged && reply.has(id)) lanes.reply.push({ ...card, note: `Reply by ${str(reply.get(id)?.reply_by) || "soon"}` });
    else lanes.fyi.push(card);
  }
  for (const t of arr(o.tasks?.tasks)) {
    const m = byId.get(str(t.email_id));
    lanes.tasks.push({
      id: `${str(t.email_id)}:${lanes.tasks.length}`,
      subject: str(t.title),
      sender: m ? str(m.sender_name) || str(m.sender) : "",
      note: t.due ? `due ${str(t.due)}` : `${str(t.confidence)} confidence`,
      flagged: false,
    });
  }
  return { lanes, drafts: arr(o.draft?.drafts).length, archive: arr(o.draft?.archive_suggestions).length, total: messages.length };
}

// ---------------------------------------------------------------- shopping

export interface ProductCard {
  id: string;
  title: string;
  price: number;
  currency: string;
  rating: number | null;
  score: number | null;
  rank: number | null; // shortlist rank (1 = best pick)
  withinBudget: boolean | null;
  missing: string[];
  history: number[];
  trend: string;
  pros: string[];
  cons: string[];
}
export interface ShoppingView {
  cards: ProductCard[]; // ranked: shortlist first, then by score
  rejected: string[];
  budget: number | null;
  currency: string;
  notice: string;
}

export function shoppingView(o: Outputs): ShoppingView | null {
  const offers = arr(o.search?.offers);
  if (!offers.length) return null;
  const compared = new Map(arr(o.compare?.compared).map((c) => [str(c.offer_id), c]));
  const reviews = new Map(arr(o.reviews?.reviews).map((r) => [str(r.offer_id), r]));
  const ranks = new Map(arr(o.recommend?.shortlist).map((s) => [str(s.offer_id), num(s.rank)]));
  const req = obj(o.requirements?.requirements);
  const cards = offers
    .filter((f) => !f.suspicious)
    .map((f): ProductCard => {
      const id = str(f.id);
      const c = compared.get(id);
      const r = reviews.get(id);
      return {
        id,
        title: str(f.title),
        price: num(f.price) ?? 0,
        currency: str(f.currency) || "INR",
        rating: num(f.rating),
        score: num(c?.score),
        rank: ranks.get(id) ?? null,
        withinBudget: typeof c?.within_budget === "boolean" ? c.within_budget : null,
        missing: arr<string>(c?.must_have_missing).map(String),
        history: arr(c?.history).map((h) => num(obj(h).price) ?? num(h)).filter((x): x is number => x !== null),
        trend: str(c?.price_trend),
        pros: arr<string>(r?.pros).map(String),
        cons: arr<string>(r?.cons).map(String),
      };
    });
  const order = (c: ProductCard) => (c.rank !== null ? -1000 + c.rank : -(c.score ?? -1));
  cards.sort((a, b) => order(a) - order(b));
  return {
    cards,
    rejected: arr<string>(o.compare?.rejected).map(String),
    budget: num(req.budget_max),
    currency: str(req.currency) || "INR",
    notice: str(o.recommend?.confidence_note) || str(o.search?.data_notice),
  };
}

// ---------------------------------------------------------------- trip

export interface TripStop {
  id: string;
  name: string;
  arrive: string;
  lat: number;
  lon: number;
  /** The place's own site, when one is listed; "" otherwise. */
  website: string;
  map: string;
}
/** Only plain web addresses become links. */
const web = (v: unknown): string => (/^https?:\/\/[^\s<>"']+$/.test(str(v)) ? str(v) : "");
const mapLink = (name: string, lat: number, lon: number): string =>
  `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${name} @${lat.toFixed(5)},${lon.toFixed(5)}`)}`;
export interface TripView {
  centre: { name: string; lat: number; lon: number } | null;
  days: { date: string; stops: TripStop[]; notes: string[] }[];
  costs: { label: string; amount: number }[];
  total: number | null;
  budget: number | null;
  currency: string;
  verdict: string;
  /** What to book, with where to check it. Nothing is booked by AgentOS. */
  bookings: { what: string; url: string }[];
}

/** `budgetMax` is the budget you gave (a task input), if any; it is never guessed. */
export function tripView(o: Outputs, budgetMax: number | null = null): TripView | null {
  const research = o.research ?? {};
  const places = new Map(arr(research.attractions).map((a) => [str(a.id), a]));
  const centre = obj(research.center);
  const days = arr(o.itinerary?.days).map((d) => ({
    date: str(d.date),
    notes: arr<string>(d.notes).map(String),
    stops: arr(d.stops)
      .map((s) => {
        const p = places.get(str(s.attraction_id));
        const lat = num(p?.lat);
        const lon = num(p?.lon);
        if (lat === null || lon === null) return null;
        const name = str(s.name);
        return { id: str(s.attraction_id), name, arrive: str(s.arrive).slice(0, 5), lat, lon, website: web(s.website) || web(p?.website), map: web(s.map_url) || mapLink(name, lat, lon) };
      })
      .filter((s): s is TripStop => s !== null),
  }));
  if (!places.size && !days.length) return null;
  const budget = obj(o.budget?.budget);
  const costs = arr(o.review?.costs)
    .map((c) => ({ label: str(c.label) || str(c.item), amount: num(c.amount) ?? 0 }))
    .filter((c) => c.amount > 0);
  return {
    centre: num(centre.lat) !== null ? { name: str(centre.name), lat: centre.lat as number, lon: centre.lon as number } : null,
    days,
    costs,
    total: num(o.review?.total),
    budget: budgetMax,
    currency: str(budget.currency) || "INR",
    verdict: str(o.review?.verdict),
    bookings: arr(o.review?.checklist).map((c) => ({ what: str(c.what), url: web(c.url) })).filter((c) => c.what),
  };
}

/** Projects lat/lon into a [0,1] box with a margin, keeping the aspect honest. */
export function project(points: { lat: number; lon: number }[]): (p: { lat: number; lon: number }) => { x: number; y: number } {
  if (!points.length) return () => ({ x: 0.5, y: 0.5 });
  const lats = points.map((p) => p.lat);
  const lons = points.map((p) => p.lon);
  const [la0, la1, lo0, lo1] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
  const span = Math.max(la1 - la0, lo1 - lo0, 1e-6);
  const m = 0.1;
  return (p) => ({
    x: m + ((p.lon - lo0 + (span - (lo1 - lo0)) / 2) / span) * (1 - 2 * m),
    y: m + ((la1 - p.lat + (span - (la1 - la0)) / 2) / span) * (1 - 2 * m),
  });
}

// ---------------------------------------------------------------- home

export interface HomeDevice {
  id: string;
  name: string;
  domain: string;
  state: string;
  on: boolean;
  watts: number | null;
  proposal: string | null; // e.g. "turn_off"
  reason: string;
}
export interface HomeView {
  rooms: { name: string; devices: HomeDevice[] }[];
  findings: string[];
  kwh: number | null;
  cost: number | null;
  reminders: { title: string; due: string; overdue: boolean }[];
  maintenance: { title: string; due: string; overdue: boolean }[];
  source: string;
}

const ROOMS: [RegExp, string][] = [
  [/living/, "Living room"],
  [/bed/, "Bedroom"],
  [/kitchen/, "Kitchen"],
  [/bath|geyser/, "Bathroom"],
  [/garden|balcony|outdoor/, "Outdoors"],
];
export function roomOf(entityId: string, name: string): string {
  const key = `${entityId} ${name}`.toLowerCase();
  return ROOMS.find(([re]) => re.test(key))?.[1] ?? "Other";
}

export function homeView(o: Outputs): HomeView | null {
  const raw = arr(o.devices?.devices);
  const reminders = arr(o.tasks?.reminders);
  const items = arr(o.maintenance?.items);
  if (!raw.length && !reminders.length && !items.length) return null;
  const proposals = new Map(arr(o.energy?.proposals).map((p) => [str(p.entity_id), p]));
  const rooms = new Map<string, HomeDevice[]>();
  for (const d of raw) {
    const id = str(d.entity_id);
    const p = proposals.get(id);
    const state = str(d.state);
    const device: HomeDevice = {
      id,
      name: str(d.name) || id,
      domain: str(d.domain),
      state,
      on: !["off", "idle", "standby", "unavailable", "locked", "closed"].includes(state),
      watts: num(d.power_w),
      proposal: p ? str(p.service) : null,
      reason: p ? str(p.reason) : "",
    };
    const room = roomOf(id, device.name);
    rooms.set(room, [...(rooms.get(room) ?? []), device]);
  }
  return {
    rooms: [...rooms].map(([name, devices]) => ({ name, devices })),
    findings: arr<string>(o.energy?.findings).map(String),
    kwh: o.energy ? num(o.energy.estimated_daily_kwh) : null,
    cost: o.energy ? num(o.energy.estimated_daily_cost) : null,
    reminders: reminders.map((r) => ({ title: str(r.title), due: str(r.due), overdue: Boolean(r.overdue) })),
    maintenance: items.map((m) => ({ title: `${str(m.appliance)}: ${str(m.task)}`, due: str(m.due), overdue: Boolean(m.overdue) })),
    source: str(o.devices?.source_notice),
  };
}

export const SHOWCASE_ROLES = ["student", "mail", "shopping", "trip", "home"] as const;
export type ShowcaseRole = (typeof SHOWCASE_ROLES)[number];
export const isShowcaseRole = (role: string): role is ShowcaseRole => (SHOWCASE_ROLES as readonly string[]).includes(role);
