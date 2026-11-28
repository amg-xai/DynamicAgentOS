// After you approve a mission, its result opens on the site where you act on it, with the
// details filled in from the reviewed outputs: trip -> Booking.com search (city, dates,
// guests); shopping -> the top pick's seller page; mail -> a Gmail reply draft; study plans ->
// Google Calendar on the first session's day; Creator script -> YouTube Studio; Student notes
// -> a new Google Doc (long text is copied to your clipboard to paste). Food keeps its
// store hand-off. AgentOS never books, buys, sends or posts: the site waits for you.
import type { Mission, Task } from "@/api";
import { prepareStoreTab, safeStoreUrl } from "@/food/shopping";

export interface SiteHandoff {
  url: string;
  label: string; // "Booking.com", shown on the approve button
  copy?: string; // text put on the clipboard at approval, to paste on the site
}

type Out = Record<string, unknown>;
const outputsOf = (mission: Mission, match: (t: Task) => boolean): Out | undefined =>
  mission.tasks.find(match)?.outputs as Out | undefined;
const byId = (id: string) => (t: Task) => t.id === id;
const byAgent = (id: string) => (t: Task) => t.agent_id === id;
const ALLOWED = ["booking.com", "mail.google.com", "calendar.google.com", "studio.youtube.com", "docs.google.com", "amazon.in", "flipkart.com", "croma.com", "reliancedigital.in", "vijaysales.com", "tatacliq.com"];

/** https only, no credentials, and on a site AgentOS knows (defence in depth). */
function safe(url: string | undefined | null): string | null {
  const ok = safeStoreUrl(url ?? undefined);
  if (!ok) return null;
  const host = new URL(ok).hostname.replace(/^www\./, "");
  return ALLOWED.some((d) => host === d || host.endsWith(`.${d}`)) ? ok : null;
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

function trip(mission: Mission): SiteHandoff | null {
  const research = mission.tasks.find((t) => t.id === "research");
  const destination = String((research?.inputs as Out | undefined)?.destination ?? "");
  const days = (outputsOf(mission, byId("itinerary"))?.days ?? []) as { date: string }[];
  const budget = (outputsOf(mission, byId("budget"))?.budget ?? {}) as { nights?: number; rooms?: number; travellers?: number };
  if (!destination) return null;
  const q = new URLSearchParams({ ss: destination });
  if (days[0]?.date && budget.nights) {
    const checkin = new Date(`${days[0].date}T00:00:00Z`);
    const checkout = new Date(checkin.getTime() + budget.nights * 86_400_000);
    q.set("checkin", ymd(checkin));
    q.set("checkout", ymd(checkout));
  }
  const travellers = Number((research?.inputs as Out | undefined)?.travellers ?? budget.travellers ?? 1) || 1;
  q.set("group_adults", String(travellers));
  q.set("no_rooms", String(budget.rooms ?? 1));
  return { url: `https://www.booking.com/searchresults.html?${q}`, label: "Booking.com" };
}

function shopping(mission: Mission): SiteHandoff | null {
  const top = ((outputsOf(mission, byId("recommend"))?.shortlist ?? []) as { offer_id: string }[])[0];
  const offers = (outputsOf(mission, byId("search"))?.offers ?? []) as { id: string; url?: string; seller?: string; title?: string }[];
  const offer = offers.find((o) => o.id === top?.offer_id);
  const url = safe(offer?.url);
  if (url) return { url, label: new URL(url).hostname.replace(/^www\./, "") };
  // No pick met your budget and must-haves (or its link is not a store page): open an Amazon
  // search for what you asked for, must-haves included, so you can keep looking there.
  const req = (outputsOf(mission, byId("requirements"))?.requirements ?? {}) as { query?: string; must_have?: string[]; budget_max?: number | null };
  const words = [req.query ?? "", ...(req.must_have ?? [])].join(" ").replace(/\s+/g, " ").trim();
  if (!words) return null;
  const q = new URLSearchParams({ k: words });
  if (req.budget_max) q.set("rh", `p_36:100-${Math.round(req.budget_max * 100)}`); // ₹1 to your budget, in paise
  return { url: `https://www.amazon.in/s?${q}`, label: "Amazon (search)" };
}

function mail(mission: Mission): SiteHandoff | null {
  const draft = ((outputsOf(mission, byId("draft"))?.drafts ?? []) as { email_id: string; subject: string; body: string }[])[0];
  if (!draft) return null;
  const messages = (outputsOf(mission, byId("summarize"))?.messages ?? []) as { id: string; sender: string }[];
  const to = messages.find((m) => m.id === draft.email_id)?.sender ?? "";
  // Gmail's compose window, filled in; it opens as a draft and sends only if you press Send.
  const q = new URLSearchParams({ view: "cm", fs: "1", to, su: draft.subject, body: draft.body });
  return { url: `https://mail.google.com/mail/?${q}`, label: "Gmail" };
}

function calendar(mission: Mission, taskId: string): SiteHandoff | null {
  const out = outputsOf(mission, byId(taskId));
  const sessions = ((out?.timetable as Out | undefined)?.sessions ?? []) as { date: string }[];
  const first = sessions.map((s) => s.date).sort()[0];
  if (!first) return null;
  const [y, m, d] = first.split("-").map(Number);
  return { url: `https://calendar.google.com/calendar/r/day/${y}/${m}/${d}`, label: "Google Calendar" };
}

function creator(mission: Mission): SiteHandoff | null {
  const script = outputsOf(mission, byAgent("creator_script"))?.script;
  return typeof script === "string" && script ? { url: "https://studio.youtube.com/", label: "YouTube Studio", copy: script } : null;
}

function student(mission: Mission): SiteHandoff | null {
  const notes = (outputsOf(mission, byAgent("student_notes")) ?? outputsOf(mission, byAgent("student_source_notes")))?.notes;
  return typeof notes === "string" && notes ? { url: "https://docs.google.com/document/create", label: "Google Docs", copy: notes } : null;
}

/** Where this mission's result opens once approved, or null (Developer, Home: stays here). */
export function siteFor(mission: Mission): SiteHandoff | null {
  const contract = mission.planning?.contract;
  if (contract === "trip_v1") return trip(mission);
  if (contract === "shopping_v1") return shopping(mission);
  if (contract === "mail_triage_v1") return mail(mission);
  if (contract === "exam_prep_v1") return calendar(mission, "schedule");
  if (contract === "study_schedule_v1") return calendar(mission, "timetable");
  if (mission.tasks.some(byAgent("creator_script"))) return creator(mission);
  if (mission.tasks.some(byAgent("student_notes")) || mission.tasks.some(byAgent("student_source_notes"))) return student(mission);
  return null;
}

/**
 * Call inside the press that approves: the tab must open while the browser still counts the
 * press. It is sent to the site only once the approval is recorded, and closed if it fails.
 */
export function prepareApprovalTab(mission: Mission) {
  if (mission.planning?.contract === "food_v1") return prepareStoreTab(mission);
  const site = siteFor(mission);
  const url = site ? safe(site.url) : null;
  if (!site || !url) return { approved: () => undefined, failed: () => undefined };
  if (site.copy) void navigator.clipboard?.writeText(site.copy).catch(() => undefined);
  const tab = window.open("", "_blank");
  return {
    approved: () => {
      if (!tab) return;
      tab.opener = null; // the site gets no handle on Mission Control
      tab.location.href = url;
    },
    failed: () => tab?.close(),
  };
}
