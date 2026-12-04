import { describe, expect, it } from "vitest";
import { budgetFromGoal, daysFromGoal, destinationFromGoal, dietFromGoal, peopleFromGoal, startFromGoal, storeFromGoal } from "./goalDetails";

const SITES = [
  { id: "blinkit", name: "Blinkit" },
  { id: "zepto", name: "Zepto" },
  { id: "bigbasket", name: "BigBasket" },
  { id: "instamart", name: "Swiggy Instamart" },
];

describe("details read from a typed goal", () => {
  it("reads budgets in rupees, k and lakh", () => {
    expect(budgetFromGoal("best phone under 20000")).toBe(20000);
    expect(budgetFromGoal("buy a laptop for college under 60k")).toBe(60000);
    expect(budgetFromGoal("manali 5 days budget 25000")).toBe(25000);
    expect(budgetFromGoal("gift for my mom under ₹1,500")).toBe(1500);
    expect(budgetFromGoal("car within 8 lakh")).toBe(800000);
    expect(budgetFromGoal("dal chawal for 4")).toBeNull();
  });

  it("reads how many people, not days or nights", () => {
    expect(peopleFromGoal("biryani for 6 people")).toBe(6);
    expect(peopleFromGoal("Plan a 3-day trip to Jaipur for 2 next weekend under 15000")).toBe(2);
    expect(peopleFromGoal("kuch khane ko banao 2 logo ke liye")).toBe(2);
    expect(peopleFromGoal("washing machine for family of 4")).toBe(4);
    expect(peopleFromGoal("plan a honeymoon in kerala")).toBe(2);
    expect(peopleFromGoal("book hotels in udaipur for 2 nights")).toBeNull();
    expect(peopleFromGoal("itinerary for 2 days in delhi")).toBeNull();
  });

  it("reads trip length", () => {
    expect(daysFromGoal("manali 5 days budget 25000")).toBe(5);
    expect(daysFromGoal("Plan a 3-day trip to Jaipur")).toBe(3);
    expect(daysFromGoal("book hotels in udaipur for 2 nights")).toBe(3);
    expect(daysFromGoal("weekend getaway near bangalore")).toBe(2);
    expect(daysFromGoal("goa trip in january")).toBeNull();
  });

  it("reads where to", () => {
    expect(destinationFromGoal("Plan a 3-day trip to Jaipur for 2 next weekend under 15000")).toBe("Jaipur");
    expect(destinationFromGoal("goa trip in january")).toBe("Goa");
    expect(destinationFromGoal("weekend getaway near bangalore")).toBe("Bangalore");
    expect(destinationFromGoal("plan a honeymoon in kerala")).toBe("Kerala");
    expect(destinationFromGoal("manali 5 days budget 25000")).toBe("Manali");
    expect(destinationFromGoal("itinerary for 2 days in delhi")).toBe("Delhi");
    expect(destinationFromGoal("vacation with family in december")).toBeNull();
  });

  it("reads the store and the diet", () => {
    expect(storeFromGoal("order atta and dal from zepto", SITES)).toBe("zepto");
    expect(storeFromGoal("get the rest from Blinkit", SITES)).toBe("blinkit");
    expect(storeFromGoal("groceries from big basket", SITES)).toBe("bigbasket");
    expect(storeFromGoal("on swiggy instamart", SITES)).toBe("instamart");
    expect(storeFromGoal("dal chawal for 4", SITES)).toBeNull();
    expect(dietFromGoal("chicken curry for 3")).toBe("non_veg");
    expect(dietFromGoal("paneer butter masala for 2")).toBe("veg");
    expect(dietFromGoal("vegan breakfast")).toBe("vegan");
    expect(dietFromGoal("dal chawal for 4")).toBeNull();
  });

  it("reads when a trip starts", () => {
    const friday = new Date(2026, 11, 4); // Fri 4 Dec 2026
    expect(startFromGoal("trip tomorrow", friday)).toBe("2026-12-05");
    expect(startFromGoal("this weekend", friday)).toBe("2026-12-05");
    expect(startFromGoal("next weekend", friday)).toBe("2026-12-12");
    expect(startFromGoal("goa trip in january", friday)).toBe("2027-01-01");
    expect(startFromGoal("manali 5 days", friday)).toBeNull();
  });
});
