// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mission } from "@/api";
import type { ActionApproval } from "@/api";
import { calendarDayUrl, OFFLINE_CALENDAR, prepareActionTab, prepareApprovalTab, rememberRepository, siteFor } from "./approvalSites";

afterEach(() => vi.restoreAllMocks());

const mission = (contract: string | null, tasks: object[]) => ({ id: "m1", planning: contract ? { contract } : null, tasks }) as unknown as Mission;

describe("approval opens the result's site", () => {
  it("trip: Booking.com with city, dates and guests filled in", () => {
    const site = siteFor(
      mission("trip_v1", [
        { id: "research", inputs: { destination: "Jaipur" } },
        { id: "budget", inputs: { travellers: 2 }, outputs: { budget: { nights: 3, rooms: 1 } } },
        { id: "itinerary", outputs: { days: [{ date: "2026-12-10" }] } },
      ]),
    )!;
    const url = new URL(site.url);
    expect(url.hostname).toBe("www.booking.com");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ ss: "Jaipur", checkin: "2026-12-10", checkout: "2026-12-13", group_adults: "2", no_rooms: "1" });
  });

  it("mail: a Gmail reply draft to the sender; Creator: YouTube Studio with the script copied", () => {
    const reply = siteFor(
      mission("mail_triage_v1", [
        { id: "summarize", outputs: { messages: [{ id: "e1", sender: "asha@example.com" }] } },
        { id: "draft", outputs: { drafts: [{ email_id: "e1", subject: "Re: Hi", body: "Thanks!" }] } },
      ]),
    )!;
    expect(Object.fromEntries(new URL(reply.url).searchParams)).toMatchObject({ to: "asha@example.com", su: "Re: Hi", body: "Thanks!" });
    const script = siteFor(mission(null, [{ id: "t2", agent_id: "creator_script", outputs: { script: "Hook..." } }]))!;
    expect(script).toEqual({ url: "https://studio.youtube.com/", label: "YouTube Studio", copy: "Hook..." });
  });

  it("home: a filled-in Google Calendar event for the soonest task, overdue ones today", () => {
    vi.useFakeTimers({ now: new Date("2026-12-01T09:00:00Z") });
    const site = siteFor(
      mission("home_v1", [
        { id: "tasks", outputs: { reminders: [{ title: "Water plants", due: "2026-12-04", overdue: false }] } },
        { id: "maintenance", outputs: { items: [{ appliance: "AC", task: "Clean filters", due: "2026-03-31", overdue: true }] } },
      ]),
    )!;
    vi.useRealTimers();
    const url = new URL(site.url);
    expect(url.hostname).toBe("calendar.google.com");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ action: "TEMPLATE", text: "AC: Clean filters (+1 more home tasks)", dates: "20261201/20261202" });
    expect(site.copy).toBe("• 2026-12-01 AC: Clean filters (overdue since 2026-03-31)\n• 2026-12-04 Water plants");
    expect(siteFor(mission("home_v1", [{ id: "tasks", outputs: { reminders: [] } }]))).toBeNull();
  });

  it("developer: a filled-in GitHub issue on the workspace repository, diff copied", () => {
    const dev = (tasks: object[]) => ({ id: "m2", role_id: "developer", goal: "Fix add", planning: null, tasks }) as unknown as Mission;
    const tasks = [
      { id: "issue", outputs: { issue: { title: "add() subtracts", problem: "add returns left - right" } } },
      { id: "patch", outputs: { diff: "diff --git a/c.py b/c.py\n-    return a - b\n+    return a + b\n", summary: "Use +" } },
      { id: "verify", outputs: { passed: true } },
    ];
    rememberRepository(null);
    expect(siteFor(dev(tasks))).toBeNull(); // no GitHub remote: nowhere to go
    rememberRepository("https://evil.example/a/b");
    expect(siteFor(dev(tasks))).toBeNull();
    rememberRepository("https://github.com/amg-xai/DynamicAgentOS");
    const site = siteFor(dev(tasks))!;
    const url = new URL(site.url);
    expect(url.origin + url.pathname).toBe("https://github.com/amg-xai/DynamicAgentOS/issues/new");
    expect(url.searchParams.get("title")).toBe("add() subtracts");
    expect(url.searchParams.get("body")).toContain("Tests pass after the fix");
    expect(url.searchParams.get("body")).toContain("+    return a + b");
    expect(site.copy).toContain("+    return a + b");
    const huge = siteFor(dev([tasks[0], { id: "patch", outputs: { diff: "x".repeat(20_000), summary: "s" } }]))!;
    expect(huge.url.length).toBeLessThan(7000);
    expect(new URL(huge.url).searchParams.get("body")).toContain("clipboard");
    rememberRepository(null);
  });

  it("only opens known https sites", () => {
    const shop = (url: string) =>
      siteFor(mission("shopping_v1", [{ id: "recommend", outputs: { shortlist: [{ offer_id: "s1" }] } }, { id: "search", outputs: { offers: [{ id: "s1", url, seller: "Amazon" }] } }]));
    expect(shop("https://www.amazon.in/dp/X")?.url).toBe("https://www.amazon.in/dp/X");
    expect(shop("https://evil.example/dp/X")).toBeNull(); // and no request to search for
    expect(shop("javascript:alert(1)")).toBeNull();
    expect(siteFor(mission("developer_v1", [{ id: "patch", agent_id: "code_helper", outputs: {} }]))).toBeNull();
  });

  it("shopping with no pick: an Amazon search with the must-haves and budget", () => {
    const site = siteFor(
      mission("shopping_v1", [
        { id: "requirements", outputs: { requirements: { query: "laptop college", must_have: ["32GB"], budget_max: 100000 } } },
        { id: "recommend", outputs: { shortlist: [] } },
        { id: "search", outputs: { offers: [{ id: "s1", url: "https://www.youtube.com/watch?v=x" }] } },
      ]),
    )!;
    const url = new URL(site.url);
    expect(url.hostname).toBe("www.amazon.in");
    expect(url.searchParams.get("k")).toBe("laptop college 32GB");
    expect(url.searchParams.get("rh")).toBe("p_36:100-10000000");
  });

  it("desktop app: opens the link itself, and only after approval", () => {
    Object.defineProperty(navigator, "userAgent", { value: "Mozilla/5.0 AgentOS Electron/33.0.0", configurable: true });
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const m = mission(null, [{ id: "t2", agent_id: "creator_script", outputs: { script: "Hook..." } }]);
    const pending = prepareApprovalTab(m);
    expect(open).not.toHaveBeenCalled(); // no blank tab: the desktop app would block it
    pending.approved();
    expect(open).toHaveBeenCalledWith("https://studio.youtube.com/", "_blank", "noopener,noreferrer");
    delete (navigator as unknown as Record<string, unknown>).userAgent; // back to jsdom's own
  });

  it("sends the tab only after approval, and closes it on failure", () => {
    const tab = { close: vi.fn(), opener: {} as unknown, location: { href: "" } };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const m = mission(null, [{ id: "t2", agent_id: "creator_script", outputs: { script: "Hook..." } }]);
    const pending = prepareApprovalTab(m);
    expect(tab.location.href).toBe("");
    pending.approved();
    expect(tab.location.href).toBe("https://studio.youtube.com/");
    expect(tab.opener).toBeNull();
    prepareApprovalTab(m).failed();
    expect(tab.close).toHaveBeenCalled();
  });

  it("if the browser blocked the early tab, opens the site once approved", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    const m = mission(null, [{ id: "t2", agent_id: "creator_script", outputs: { script: "Hook..." } }]);
    const pending = prepareApprovalTab(m);
    expect(open).toHaveBeenCalledTimes(1);
    pending.approved();
    expect(open).toHaveBeenLastCalledWith("https://studio.youtube.com/", "_blank", "noopener,noreferrer");
  });

  it("study plans: approving stages the calendar write instead of opening an empty Calendar", async () => {
    const open = vi.spyOn(window, "open");
    const fetch = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 201 }));
    const timetable = { ...mission("study_schedule_v1", [{ id: "timetable", outputs: { timetable: { sessions: [{ date: "2026-12-09" }] } } }]), id: "s1" } as Mission;
    expect(siteFor(timetable)).toBeNull();
    prepareApprovalTab(timetable).approved();
    const exam = { ...mission("exam_prep_v1", []), id: "e1" } as Mission;
    prepareApprovalTab(exam).approved();
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
    expect(fetch.mock.calls.map((c) => c[0])).toEqual(["/workflows/scheduler/s1/calendar", "/workflows/exam-prep/e1/apply"]);
    expect(JSON.parse(String((fetch.mock.calls[1][1] as RequestInit).body))).toEqual({ reminders: true, calendar: true, emails: [] });
    expect(open).not.toHaveBeenCalled();
  });

  it("calendar action: opens Calendar on the first day only once events were really created", () => {
    const events = [{ start: "2026-12-10T17:00:00+05:30" }, { start: "2026-12-09T17:00:00+05:30" }];
    expect(calendarDayUrl(events)).toBe("https://calendar.google.com/calendar/r/day/2026/12/9");
    const action = (mode: string) => ({ tool_id: "calendar_create_events", provider_mode: mode, inputs: { events } }) as unknown as ActionApproval;
    const tab = { close: vi.fn(), opener: {} as unknown, location: { href: "" } };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    // Live: a tab now, sent to that day once Google reports the events created.
    const live = prepareActionTab(action("live"));
    expect(live.done({ status: "EXECUTED", result: { created: 2 } } as unknown as ActionApproval)).toBe("2 study sessions added to your Google Calendar.");
    expect(tab.location.href).toBe("https://calendar.google.com/calendar/r/day/2026/12/9");
    // Named account: the message says whose calendar, and Calendar opens as that account.
    const named = prepareActionTab(action("live")).done({ status: "EXECUTED", result: { created: 2, calendar: "me@uni.edu" } } as unknown as ActionApproval);
    expect(named).toMatch(/^2 study sessions added to the Google Calendar of me@uni.edu\./);
    expect(tab.location.href).toBe("https://calendar.google.com/calendar/r/day/2026/12/9?authuser=me%40uni.edu");
    // Live but nothing created: the tab closes.
    prepareActionTab(action("live")).done({ status: "EXECUTED", result: { created: 0 } } as unknown as ActionApproval);
    expect(tab.close).toHaveBeenCalled();
    // Offline demo: no tab, and the app says nothing reached your calendar.
    open.mockClear();
    expect(prepareActionTab(action("offline")).done({ status: "EXECUTED", result: { created: 0 } } as unknown as ActionApproval)).toBe(OFFLINE_CALENDAR);
    expect(open).not.toHaveBeenCalled();
  });
});
