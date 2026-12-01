// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mission } from "@/api";
import { prepareApprovalTab, siteFor } from "./approvalSites";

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

  it("only opens known https sites, and nothing for Developer", () => {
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
    const m = mission("study_schedule_v1", [{ id: "timetable", outputs: { timetable: { sessions: [{ date: "2026-11-28" }] } } }]);
    const pending = prepareApprovalTab(m);
    expect(open).not.toHaveBeenCalled(); // no blank tab: the desktop app would block it
    pending.approved();
    expect(open).toHaveBeenCalledWith("https://calendar.google.com/calendar/r/day/2026/11/28", "_blank", "noopener,noreferrer");
    delete (navigator as unknown as Record<string, unknown>).userAgent; // back to jsdom's own
  });

  it("sends the tab only after approval, and closes it on failure", () => {
    const tab = { close: vi.fn(), opener: {} as unknown, location: { href: "" } };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const m = mission("study_schedule_v1", [{ id: "timetable", outputs: { timetable: { sessions: [{ date: "2026-11-29" }, { date: "2026-11-28" }] } } }]);
    const pending = prepareApprovalTab(m);
    expect(tab.location.href).toBe("");
    pending.approved();
    expect(tab.location.href).toBe("https://calendar.google.com/calendar/r/day/2026/11/28");
    expect(tab.opener).toBeNull();
    prepareApprovalTab(m).failed();
    expect(tab.close).toHaveBeenCalled();
  });
});
