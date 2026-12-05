import { describe, expect, it } from "vitest";
import recorded from "../demo-runs.json";
import { homeView, mailView, project, roomOf, schedulerView, shoppingView, tripView, type Outputs } from "./views";

type Run = { role: string; tasks: { id: string; outputs: Record<string, unknown> }[] };
const RUNS = recorded.runs as unknown as Run[];
const outputsOf = (role: string): Outputs => Object.fromEntries(RUNS.find((r) => r.role === role)!.tasks.map((t) => [t.id, t.outputs]));

describe("role showcases from real recorded outputs", () => {
  it("scheduler: a week grid with every subject and its coverage", () => {
    const v = schedulerView(outputsOf("student"))!;
    expect(v.subjects.map((s) => s.id).sort()).toEqual(["maths", "physics"]);
    expect(v.days).toHaveLength(7);
    expect(v.sessions.length).toBeGreaterThan(0);
    expect(v.sessions.every((s) => v.days.includes(s.date))).toBe(true);
    expect(v.solver).toBe("OPTIMAL");
    expect(v.subjects.every((s) => s.required > 0)).toBe(true);
  });

  it("mail: urgent, needs-reply, FYI and tasks lanes; flagged mail never lands in urgent", () => {
    const v = mailView(outputsOf("mail"))!;
    expect(v.lanes.urgent.map((c) => c.id)).toEqual(["m001", "m002"]);
    expect(v.lanes.reply.map((c) => c.id)).toEqual(["m003", "m006"]);
    const flagged = v.lanes.fyi.find((c) => c.id === "m005")!;
    expect(flagged.flagged).toBe(true);
    expect(v.lanes.tasks.length).toBeGreaterThan(0);
    expect(v.drafts).toBe(3);
  });

  it("mail before prioritisation: everything waits in FYI", () => {
    const o = outputsOf("mail");
    const v = mailView({ summarize: o.summarize })!;
    expect(v.lanes.urgent).toHaveLength(0);
    expect(v.lanes.fyi).toHaveLength(v.total);
  });

  it("shopping: shortlist first with the best pick at rank 1; flagged listings dropped", () => {
    const v = shoppingView(outputsOf("shopping"))!;
    expect(v.cards[0].rank).toBe(1);
    expect(v.cards.some((c) => c.title.startsWith("Totally Real Deal"))).toBe(false);
    expect(v.rejected.length).toBeGreaterThan(0);
    expect(v.budget).toBe(10000);
  });

  it("trip: day stops with coordinates, costs, and no invented budget", () => {
    const v = tripView(outputsOf("trip"))!;
    expect(v.days).toHaveLength(4);
    expect(v.days.flatMap((d) => d.stops).length).toBeGreaterThan(0);
    expect(v.budget).toBeNull();
    expect(v.total).toBeGreaterThan(0);
    expect(tripView(outputsOf("trip"), 20000)!.budget).toBe(20000);
    // Every stop links to a map (older runs included); bookings carry only web links.
    const stops = v.days.flatMap((d) => d.stops);
    expect(stops.every((s) => s.map.startsWith("https://www.google.com/maps/search/?api=1&query="))).toBe(true);
    expect(v.bookings.every((b) => b.url === "" || b.url.startsWith("https://"))).toBe(true);
    const withLinks = tripView({
      ...outputsOf("trip"),
      review: { checklist: [{ what: "Book stay", url: "https://www.booking.com/searchresults.html?ss=Jaipur" }, { what: "Bad", url: "javascript:alert(1)" }] },
    })!;
    expect(withLinks.bookings).toEqual([
      { what: "Book stay", url: "https://www.booking.com/searchresults.html?ss=Jaipur" },
      { what: "Bad", url: "" },
    ]);
    const at = project([{ lat: 0, lon: 0 }, { lat: 1, lon: 2 }]);
    const p = at({ lat: 1, lon: 2 });
    expect(p.x).toBeCloseTo(0.9);
    expect(p.y).toBeGreaterThanOrEqual(0.1);
  });

  it("home: rooms, proposals marked as proposals, nothing for sensitive domains", () => {
    const v = homeView(outputsOf("home"))!;
    const all = v.rooms.flatMap((r) => r.devices);
    expect(all.length).toBe(7);
    expect(all.find((d) => d.id === "light.living_room")!.proposal).toBe("turn_off");
    expect(all.some((d) => d.domain === "lock")).toBe(false);
    expect(v.rooms.map((r) => r.name)).toContain("Bedroom");
    expect(roomOf("switch.geyser", "Geyser")).toBe("Bathroom");
    expect(v.kwh).toBeGreaterThan(0);
  });

  it("partial or empty outputs give an empty view, never a crash", () => {
    expect(schedulerView({})).toBeNull();
    expect(mailView({ summarize: { messages: "nope" } })).toBeNull();
    expect(shoppingView({ search: { offers: [{ id: 1 }] } })!.cards[0].title).toBe("");
    expect(tripView({})).toBeNull();
    expect(homeView({ devices: { devices: [] } })).toBeNull();
  });
});
