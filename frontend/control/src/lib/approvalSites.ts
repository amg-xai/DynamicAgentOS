// After you approve a mission, its result opens on the site where you act on it, with the
// details filled in from the reviewed outputs: trip -> Booking.com search (city, dates,
// guests); shopping -> the top pick's seller page (an Amazon pick: Amazon's add-to-cart link); mail -> a Gmail reply draft; study plans ->
// your calendar (staged for approval, then Calendar opens on the first study day); Creator script -> YouTube Studio; Student notes
// -> a new Google Doc (long text is copied to your clipboard to paste); Home chores and
// appliance service -> a filled-in Google Calendar event; Developer -> a filled-in GitHub issue
// on the workspace repository (diff copied). Food keeps its
// store hand-off. AgentOS never books, buys, sends or posts: the site waits for you.
import { post, type ActionApproval, type Mission, type Task } from "@/api";
import {
  inDesktop,
  openAfterApproval,
  prepareStoreTab,
  safeStoreUrl,
} from "@/food/shopping";
import { amazonAsin, amazonCartLink } from "@/lib/amazonCart";
import {
  cartBotKnown,
  fillsCart,
  loadCartBot,
  startCartBot,
} from "@/lib/cartBot";

export interface SiteHandoff {
  url: string;
  label: string; // "Booking.com", shown on the approve button
  copy?: string; // text put on the clipboard at approval, to paste on the site
}

type Out = Record<string, unknown>;
const outputsOf = (
  mission: Mission,
  match: (t: Task) => boolean,
): Out | undefined => mission.tasks.find(match)?.outputs as Out | undefined;
const byId = (id: string) => (t: Task) => t.id === id;
const byAgent = (id: string) => (t: Task) => t.agent_id === id;
const ALLOWED = [
  "github.com",
  "booking.com",
  "mail.google.com",
  "calendar.google.com",
  "studio.youtube.com",
  "docs.google.com",
  "amazon.in",
  "flipkart.com",
  "croma.com",
  "reliancedigital.in",
  "vijaysales.com",
  "tatacliq.com",
];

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
  const destination = String(
    (research?.inputs as Out | undefined)?.destination ?? "",
  );
  const days = (outputsOf(mission, byId("itinerary"))?.days ?? []) as {
    date: string;
  }[];
  const budget = (outputsOf(mission, byId("budget"))?.budget ?? {}) as {
    nights?: number;
    rooms?: number;
  };
  if (!destination) return null;
  const q = new URLSearchParams({ ss: destination });
  if (days[0]?.date && budget.nights) {
    const checkin = new Date(`${days[0].date}T00:00:00Z`);
    const checkout = new Date(checkin.getTime() + budget.nights * 86_400_000);
    q.set("checkin", ymd(checkin));
    q.set("checkout", ymd(checkout));
  }
  // The traveller count is an input of the budget and itinerary tasks (not research's).
  const inputOf = (id: string) =>
    (mission.tasks.find((t) => t.id === id)?.inputs as Out | undefined)
      ?.travellers;
  const travellers = Math.min(
    30,
    Math.max(1, Number(inputOf("budget") ?? inputOf("itinerary") ?? 1) || 1),
  );
  q.set("group_adults", String(travellers));
  q.set("no_rooms", String(budget.rooms ?? 1));
  return {
    url: `https://www.booking.com/searchresults.html?${q}`,
    label: "Booking.com",
  };
}

function shopping(mission: Mission): SiteHandoff | null {
  const top = (
    (outputsOf(mission, byId("recommend"))?.shortlist ?? []) as {
      offer_id: string;
    }[]
  )[0];
  const offers = (outputsOf(mission, byId("search"))?.offers ?? []) as {
    id: string;
    url?: string;
    seller?: string;
    title?: string;
  }[];
  const offer = offers.find((o) => o.id === top?.offer_id);
  // An Amazon pick goes straight into your Amazon cart through Amazon's own add-to-cart link.
  const asin = amazonAsin(offer?.url);
  const cart = asin ? amazonCartLink([{ asin }]) : null;
  if (cart) return { url: cart, label: "your Amazon cart" };
  const url = safe(offer?.url);
  if (url) return { url, label: new URL(url).hostname.replace(/^www\./, "") };
  // No pick met your budget and must-haves (or its link is not a store page): open an Amazon
  // search for what you asked for, must-haves included, so you can keep looking there.
  const req = (outputsOf(mission, byId("requirements"))?.requirements ??
    {}) as { query?: string; must_have?: string[]; budget_max?: number | null };
  const words = [req.query ?? "", ...(req.must_have ?? [])]
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  if (!words) return null;
  const q = new URLSearchParams({ k: words });
  if (req.budget_max)
    q.set("rh", `p_36:100-${Math.round(req.budget_max * 100)}`); // ₹1 to your budget, in paise
  return { url: `https://www.amazon.in/s?${q}`, label: "Amazon (search)" };
}

function mail(mission: Mission): SiteHandoff | null {
  const draft = (
    (outputsOf(mission, byId("draft"))?.drafts ?? []) as {
      email_id: string;
      subject: string;
      body: string;
    }[]
  )[0];
  if (!draft) return null;
  const messages = (outputsOf(mission, byId("summarize"))?.messages ?? []) as {
    id: string;
    sender: string;
  }[];
  const to = messages.find((m) => m.id === draft.email_id)?.sender ?? "";
  // Gmail's compose window, filled in; it opens as a draft and sends only if you press Send.
  const q = new URLSearchParams({
    view: "cm",
    fs: "1",
    to,
    su: draft.subject,
    body: draft.body,
  });
  return { url: `https://mail.google.com/mail/?${q}`, label: "Gmail" };
}

// Home: a new Google Calendar event, filled in, for the soonest chore or appliance service
// (overdue ones are due today); the whole list goes in the details and on the clipboard.
// Calendar saves nothing until you press Save.
function home(mission: Mission): SiteHandoff | null {
  const today = ymd(new Date());
  const chores = (
    (outputsOf(mission, byId("tasks"))?.reminders ?? []) as {
      title: string;
      due: string;
      overdue?: boolean;
    }[]
  ).map((r) => ({
    title: r.title,
    due: r.overdue || r.due < today ? today : r.due,
    note: r.overdue ? "overdue" : "",
  }));
  const service = (
    (outputsOf(mission, byId("maintenance"))?.items ?? []) as {
      appliance: string;
      task: string;
      due: string;
      overdue?: boolean;
    }[]
  ).map((m) => ({
    title: `${m.appliance}: ${m.task}`,
    due: m.overdue || m.due < today ? today : m.due,
    note: m.overdue ? `overdue since ${m.due}` : "",
  }));
  const items = [...chores, ...service]
    .filter((i) => /^\d{4}-\d{2}-\d{2}$/.test(i.due))
    .sort((a, b) => a.due.localeCompare(b.due));
  const first = items[0];
  if (!first) return null;
  const day = first.due.replaceAll("-", "");
  const next = ymd(
    new Date(Date.parse(`${first.due}T00:00:00Z`) + 86_400_000),
  ).replaceAll("-", "");
  const list = items
    .map((i) => `• ${i.due} ${i.title}${i.note ? ` (${i.note})` : ""}`)
    .join("\n");
  const title =
    items.length > 1
      ? `${first.title} (+${items.length - 1} more home tasks)`
      : first.title;
  const q = new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    dates: `${day}/${next}`,
    details: `Planned by AgentOS Home Manager:\n${list}`,
  });
  return {
    url: `https://calendar.google.com/calendar/render?${q}`,
    label: "Google Calendar",
    copy: list,
  };
}

function creator(mission: Mission): SiteHandoff | null {
  const script = outputsOf(mission, byAgent("creator_script"))?.script;
  return typeof script === "string" && script
    ? {
        url: "https://studio.youtube.com/",
        label: "YouTube Studio",
        copy: script,
      }
    : null;
}

function student(mission: Mission): SiteHandoff | null {
  const notes = (
    outputsOf(mission, byAgent("student_notes")) ??
    outputsOf(mission, byAgent("student_source_notes"))
  )?.notes;
  return typeof notes === "string" && notes
    ? {
        url: "https://docs.google.com/document/create",
        label: "Google Docs",
        copy: notes,
      }
    : null;
}

// The workspace repository's GitHub page, from /status (set by the deck as it loads).
let repositoryUrl: string | null = null;
export function rememberRepository(url: string | null | undefined) {
  repositoryUrl =
    url && /^https:\/\/github\.com\/[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(url)
      ? url
      : null;
}

const GITHUB_URL_BUDGET = 7000; // keep the whole link well under browser and GitHub limits

// Developer: a new GitHub issue on the workspace's repository, filled in with the issue, the
// fix summary, the test result and the verified diff (the full diff is also copied to your
// clipboard). GitHub posts nothing until you press Submit.
function developer(mission: Mission): SiteHandoff | null {
  if (!repositoryUrl || mission.role_id !== "developer") return null;
  const find = (key: string) =>
    mission.tasks
      .map((t) => t.outputs as Out | undefined)
      .find((o) => o && key in o);
  const diff = find("diff")?.diff;
  if (typeof diff !== "string" || !diff) return null;
  const issue = (find("issue")?.issue ?? {}) as {
    title?: string;
    problem?: string;
  };
  const summary = String(find("diff")?.summary ?? "");
  const tests =
    find("passed")?.passed === true
      ? "Tests pass after the fix (verified locally by AgentOS)."
      : "";
  const title = (issue.title || summary || mission.goal).slice(0, 200);
  const head = [
    issue.problem && `**Problem**\n${issue.problem}`,
    summary && `**Fix**\n${summary}`,
    tests,
  ]
    .filter(Boolean)
    .join("\n\n");
  const fence = (text: string) => `\n\n\`\`\`diff\n${text}\n\`\`\``;
  const link = (body: string) =>
    `${repositoryUrl}/issues/new?${new URLSearchParams({ title, body })}`;
  let url = link(head + fence(diff));
  if (url.length > GITHUB_URL_BUDGET)
    url = link(
      `${head}\n\n_The full diff is on your clipboard: paste it here._`,
    );
  return { url, label: "GitHub (new issue)", copy: diff };
}

/** Where this mission's result opens once approved, or null if there is nowhere to go. */
export function siteFor(mission: Mission): SiteHandoff | null {
  if (mission.role_id === "developer") return developer(mission);
  const contract = mission.planning?.contract;
  if (contract === "trip_v1") return trip(mission);
  if (contract === "shopping_v1") return shopping(mission);
  if (contract === "mail_triage_v1") return mail(mission);
  if (contract === "home_v1") return home(mission);
  if (mission.tasks.some(byAgent("creator_script"))) return creator(mission);
  if (
    mission.tasks.some(byAgent("student_notes")) ||
    mission.tasks.some(byAgent("student_source_notes"))
  )
    return student(mission);
  return null;
}

/**
 * Call inside the press that approves: the tab must open while the browser still counts the
 * press. It is sent to the site only once the approval is recorded, and closed if it fails.
 */
export function prepareApprovalTab(mission: Mission) {
  // Food and Amazon picks: the cart bot puts the items in your store cart; you only check out.
  if (fillsCart(mission))
    return {
      approved: () => void startCartBot(mission),
      failed: () => undefined,
    };
  // Not known yet whether the bot can run (its status check failed or is still loading): ask
  // again once approved, and fill the carts if it can.
  const contract = mission.planning?.contract;
  if (!cartBotKnown() && (contract === "shopping_v1" || contract === "food_v1"))
    return {
      approved: () =>
        void loadCartBot().then(() => {
          if (fillsCart(mission)) void startCartBot(mission);
        }),
      failed: () => undefined,
    };
  if (mission.planning?.contract === "food_v1") return prepareStoreTab(mission);
  if (isStudyPlan(mission))
    return {
      approved: () => void stageStudyCalendar(mission),
      failed: () => undefined,
    };
  const site = siteFor(mission);
  const url = site ? safe(site.url) : null;
  if (!site || !url)
    return { approved: () => undefined, failed: () => undefined };
  if (site.copy)
    void navigator.clipboard?.writeText(site.copy).catch(() => undefined);
  return openAfterApproval(url);
}

// ---------------------------------------------------------------- study plans -> your calendar
//
// An approved study plan is not a calendar yet. Approving it stages the calendar write ("Add N
// study sessions to your calendar", plus exam reminders); that write is its own approval. Once
// it has run for real, Google Calendar opens on the first study day, where the sessions now
// are. In offline demo mode nothing reaches your calendar, and the app says so.

const STUDY_PLANS: Record<
  string,
  { path: (id: string) => string; body: unknown; task: string }
> = {
  exam_prep_v1: {
    path: (id) => `/workflows/exam-prep/${id}/apply`,
    body: { reminders: true, calendar: true, emails: [] },
    task: "schedule",
  },
  study_schedule_v1: {
    path: (id) => `/workflows/scheduler/${id}/calendar`,
    body: {},
    task: "timetable",
  },
};

export const isStudyPlan = (mission: Mission) =>
  Object.hasOwn(STUDY_PLANS, mission.planning?.contract ?? "");

/** Stage the plan's calendar write for approval. Already staged (409) is fine: nothing to do. */
export async function stageStudyCalendar(mission: Mission): Promise<boolean> {
  const plan = STUDY_PLANS[mission.planning?.contract ?? ""];
  if (!plan) return false;
  try {
    await post(plan.path(mission.id), plan.body);
    return true;
  } catch {
    return false;
  }
}

/**
 * The day view of the first event in a calendar batch, e.g. .../r/day/2026/12/9. With the
 * account the events were written to, Calendar opens as that account (authuser), not as
 * whichever Google account the browser happens to show.
 */
export function calendarDayUrl(
  events: { start?: string }[],
  account?: string | null,
): string | null {
  const first = events
    .map((e) => e.start ?? "")
    .filter((s) => /^\d{4}-\d{2}-\d{2}/.test(s))
    .sort()[0];
  if (!first) return null;
  const [y, m, d] = first.slice(0, 10).split("-").map(Number);
  const as =
    account && /^[^\s@]+@[^\s@]+$/.test(account)
      ? `?authuser=${encodeURIComponent(account)}`
      : "";
  return `https://calendar.google.com/calendar/r/day/${y}/${m}/${d}${as}`;
}

export const OFFLINE_CALENDAR =
  "Offline demo: nothing was added to your Google Calendar. Restart AgentOS in live mode to add the sessions for real, or import timetable.ics from the mission's evidence into Google Calendar.";

/**
 * Call inside the press that approves an action. A calendar batch that will run for real gets a
 * tab now (so it is not blocked as a popup); once Google reports the events created, the tab
 * shows that day in Google Calendar. Anything else (other tools, offline runs) opens nothing.
 */
export function prepareActionTab(action: ActionApproval) {
  const none = {
    done: (_: ActionApproval) => null as string | null,
    failed: () => undefined,
  };
  if (action.tool_id !== "calendar_create_events") return none;
  const events = (action.inputs.events ?? []) as { start?: string }[];
  if (action.provider_mode === "offline")
    return { ...none, done: () => OFFLINE_CALENDAR };
  if (!calendarDayUrl(events)) return none;
  const tab = inDesktop() ? null : window.open("", "_blank");
  return {
    done: (result: ActionApproval) => {
      const created = Number(result.result?.created ?? 0);
      if (result.status !== "EXECUTED" || !created) {
        tab?.close();
        return result.status === "EXECUTED"
          ? "Google reported no events created."
          : null;
      }
      const account =
        typeof result.result?.calendar === "string"
          ? result.result.calendar
          : null;
      const url = calendarDayUrl(events, account)!;
      if (tab) {
        tab.opener = null;
        tab.location.href = url;
      } else window.open(url, "_blank", "noopener,noreferrer");
      const sessions = `${created} study session${created === 1 ? "" : "s"}`;
      return account
        ? `${sessions} added to the Google Calendar of ${account}. Signed in to Google as someone else? Switch to that account to see them.`
        : `${sessions} added to your Google Calendar.`;
    },
    failed: () => tab?.close(),
  };
}
