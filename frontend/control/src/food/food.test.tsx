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
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    render(<ShoppingRun mission={mission()} sites={sites} highlight />);
    fireEvent.click(screen.getByRole("button", { name: /Start on Zepto/ }));
    expect(open).toHaveBeenCalledWith("https://www.zepto.com/search?query=paneer", "_blank", "noopener,noreferrer");
    fireEvent.click(screen.getByRole("button", { name: "paneer: not yet" }));
    expect(screen.getByRole("button", { name: /Next: tomato/ })).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("agentos.shopping.m1")!)).toEqual({ paneer: "got" });
  });
});
