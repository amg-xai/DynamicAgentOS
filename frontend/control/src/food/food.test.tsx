// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Mission, Site } from "@/api";
import { ShoppingRun, StoreComparison } from "./FoodResult";
import { prepareStoreTab, safeStoreUrl } from "./shopping";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});

const sites = [
  { id: "zepto", name: "Zepto" },
  { id: "blinkit", name: "Blinkit" },
  { id: "instamart", name: "Swiggy Instamart" },
] as Site[];
const line = (display: string, url: string) => ({ name: display, display, quantity: 200, unit: "g", match_title: null, price: 90, handoff_url: url, searched: true });
const mission = (contract = "food_v1") =>
  ({
    id: "m1",
    status: "WAITING_APPROVAL",
    planning: { contract },
    tasks: [
      {
        id: "cart",
        outputs: {
          site: "zepto",
          data_source: "fixture",
          lines: [line("paneer", "https://www.zepto.com/search?query=paneer"), line("tomato", "https://www.zepto.com/search?query=tomato")],
          comparison: [
            { site: "zepto", priced: 2, needed: 2, total: 180, price_index: 1, rating: 4.67, ratings: 5067907, searchable: true, score: 0.95 },
            { site: "blinkit", priced: 1, needed: 2, total: 95, price_index: 1.06, rating: 4.59, ratings: 10716377, searchable: true, score: 0.8 },
            { site: "instamart", priced: 0, needed: 2, total: 0, price_index: null, rating: 4.51, ratings: 13923459, searchable: false, score: 0.33 },
          ],
        },
      },
    ],
  }) as unknown as Mission;

describe("food hand-off", () => {
  it("only opens https links", () => {
    expect(safeStoreUrl("https://www.zepto.com/search?query=x")).toBe("https://www.zepto.com/search?query=x");
    expect(safeStoreUrl("javascript:alert(1)")).toBeNull();
    expect(safeStoreUrl("http://www.zepto.com/")).toBeNull();
  });

  it("does nothing for other missions, and closes the tab if approval fails", () => {
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    prepareStoreTab(mission("trip_v1")).approved();
    expect(open).not.toHaveBeenCalled();
    const tab = { close: vi.fn(), opener: {}, location: { href: "" } };
    open.mockReturnValue(tab as unknown as Window);
    prepareStoreTab(mission()).failed();
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.href).toBe("");
  });

  it("sends the tab to the store with the first item once approved", () => {
    const tab = { close: vi.fn(), opener: {} as unknown, location: { href: "" } };
    vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    prepareStoreTab(mission()).approved();
    expect(tab.location.href).toBe("https://www.zepto.com/search?query=paneer");
    expect(tab.opener).toBeNull();
    expect(window.location.hash).toBe("#/missions/m1?shop=1");
  });

  it("shows the ranked stores and runs the checklist", () => {
    render(<StoreComparison mission={mission()} sites={sites} />);
    expect(screen.getByLabelText("Chosen")).toBeTruthy();
    expect(screen.getByText("no search link")).toBeTruthy();
    cleanup();
    const tab = { opener: {} as unknown, focus: vi.fn() };
    const open = vi.spyOn(window, "open").mockReturnValue(tab as unknown as Window);
    const saved = () => JSON.parse(localStorage.getItem("agentos.shopping.m1")!);
    render(<ShoppingRun mission={mission()} sites={sites} highlight />);
    // Start: the first item opens in the run's one store tab, with a big "add this" panel.
    fireEvent.click(screen.getByRole("button", { name: /Start on Zepto: paneer/ }));
    expect(open).toHaveBeenLastCalledWith("https://www.zepto.com/search?query=paneer", "agentos-store");
    expect(tab.opener).toBeNull();
    expect(screen.getByText("Now on Zepto")).toBeTruthy();
    expect(saved()).toEqual({ paneer: "opened" });
    // One press ticks what you added and moves the same tab to the next item.
    fireEvent.click(screen.getByRole("button", { name: /Added paneer → next: tomato/ }));
    expect(open).toHaveBeenLastCalledWith("https://www.zepto.com/search?query=tomato", "agentos-store");
    expect(saved()).toEqual({ paneer: "got", tomato: "opened" });
    fireEvent.click(screen.getByRole("button", { name: /Added tomato → done/ }));
    expect(saved()).toEqual({ paneer: "got", tomato: "got" });
    expect(screen.getByText(/All items ticked/)).toBeTruthy();
    // Unticking puts an item back on the list, to start again from.
    fireEvent.click(screen.getByRole("button", { name: "tomato: got it" }));
    expect(saved()).toEqual({ paneer: "got" });
    expect(screen.getByRole("button", { name: /Start on Zepto: tomato/ })).toBeTruthy();
  });

  it("shows the best pick to add, how many packs, and why", () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    const picked = mission();
    const cart = picked.tasks[0].outputs as { lines: object[] };
    cart.lines[0] = {
      ...line("paneer", "https://www.zepto.com/search?query=paneer"),
      match_title: "Paneer 100 g",
      price: 40,
      packs: 2,
      pick: { score: 0.9, pack: "100 g", unit_price: "₹400/kg", considered: 2, reasons: ["2 x 100 g covers 200 g for ₹80 (₹400/kg)"], missing: ["rating"] },
    };
    const copy = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText: copy } });
    render(<ShoppingRun mission={picked} sites={sites} highlight />);
    fireEvent.click(screen.getByRole("button", { name: /Start on Zepto: paneer/ }));
    expect(screen.getByText((_, el) => el?.tagName === "DIV" && el.textContent === "Add 2 × Paneer 100 g")).toBeTruthy();
    expect(screen.getByText(/Best pick for 200 g paneer · ≈ ₹80 · ₹400\/kg · score 90\/100/)).toBeTruthy();
    expect(screen.getAllByText("· 2 x 100 g covers 200 g for ₹80 (₹400/kg)").length).toBeGreaterThan(0);
    expect(screen.getAllByText(/not stated, so not scored: rating/).length).toBeGreaterThan(0);
    expect(copy).toHaveBeenCalledWith("2 x Paneer 100 g");
    // Tomato is priced by an older cart without a pick: no "nothing found" message for it.
    expect(screen.queryByText(/No listing named it/)).toBeNull();
  });

  it("skip passes over the open item and moves on", () => {
    vi.spyOn(window, "open").mockReturnValue(null);
    render(<ShoppingRun mission={mission()} sites={sites} highlight={false} />);
    fireEvent.click(screen.getByRole("button", { name: /Start on Zepto: paneer/ }));
    fireEvent.click(screen.getByRole("button", { name: "Skip" }));
    expect(JSON.parse(localStorage.getItem("agentos.shopping.m1")!)).toEqual({ paneer: "skipped", tomato: "opened" });
    expect(screen.getByText("skipped")).toBeTruthy();
  });
});
